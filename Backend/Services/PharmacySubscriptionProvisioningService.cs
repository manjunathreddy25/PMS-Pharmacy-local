using System.Data;
using AuthDemo.Constants;
using AuthDemo.Data;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services.Interfaces;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Services;

public sealed record ConfirmedPaymentSnapshot(
    string ConfirmedPaymentId,
    long PaidAmountPaise,
    string Currency,
    string? PaymentMethod,
    string Provider,
    string Environment,
    DateTime PaidAt,
    string ReconciliationStatus);

public sealed record ProvisionedPharmacyResult(
    bool AlreadyProvisioned,
    int PharmacyId,
    int BranchId,
    int AdminId,
    string Email,
    string LoginUrl,
    bool CredentialsEmailed);

public sealed class PharmacySubscriptionProvisioningService(
    AppDbContext db,
    IEmailService emailService,
    PmsCashfreeSupport cashfreeSupport,
    IConfiguration configuration,
    ILogger<PharmacySubscriptionProvisioningService> logger)
{
    private const int MaxEmailAttempts = 10;

    public string ResolveLoginUrl()
    {
        var configured = configuration["PharmacyFrontend:LoginUrl"];
        return !string.IsNullOrWhiteSpace(configured)
            ? configured.Trim()
            : "http://localhost:5000/pharmacy/login";
    }

    public async Task<ProvisionedPharmacyResult> ProvisionFromPaidOrderAsync(
        int subscriptionRequestId,
        CancellationToken ct,
        ConfirmedPaymentSnapshot? payment = null)
    {
        var now = DateTime.UtcNow;
        var loginUrl = ResolveLoginUrl();
        int? outboxIdToSend = null;
        int? purchaseOutboxIdToSend = null;

        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);

        var request = await db.PharmacySubscriptionRequests
            .SingleAsync(x => x.Id == subscriptionRequestId, ct);

        if (request.Status == "Paid" && request.PharmacyId.HasValue && request.AdminId.HasValue)
        {
            ApplyPaymentSnapshot(request, payment, now);
            purchaseOutboxIdToSend = await EnsurePurchaseOutboxAndAuditAsync(request, payment, now, false, ct);
            await db.SaveChangesAsync(ct);

            var existingBranchId = await db.Branches.AsNoTracking()
                .Where(b => b.PharmacyId == request.PharmacyId.Value && b.IsMainBranch)
                .Select(b => (int?)b.Id)
                .FirstOrDefaultAsync(ct) ?? 0;

            var alreadySent = await db.PharmacySubscriptionEmailOutboxes.AsNoTracking()
                .AnyAsync(o => o.SubscriptionRequestId == request.Id &&
                               o.Status == PharmacySubscriptionEmailOutbox.StatusSent, ct);

            await tx.CommitAsync(ct);
            if (purchaseOutboxIdToSend.HasValue)
                await TryDeliverPurchaseOutboxAsync(purchaseOutboxIdToSend.Value, ct);

            return new ProvisionedPharmacyResult(
                AlreadyProvisioned: true,
                PharmacyId: request.PharmacyId.Value,
                BranchId: existingBranchId,
                AdminId: request.AdminId.Value,
                Email: request.Email,
                LoginUrl: loginUrl,
                CredentialsEmailed: alreadySent);
        }

        var normalizedEmail = request.Email.Trim().ToLowerInvariant();
        var existingUser = await db.Users
            .SingleOrDefaultAsync(u => u.Email != null && u.Email.ToLower() == normalizedEmail, ct);

        if (existingUser is not null)
        {
            if (existingUser.PharmacyId.HasValue && existingUser.BranchId.HasValue)
            {
                request.Status = "Paid";
                request.PaidAt ??= payment?.PaidAt ?? now;
                request.ActivatedAt ??= now;
                request.ExpiresAt ??= now.AddMonths(Math.Max(1, request.BillingIntervalMonths));
                request.AdminId = existingUser.Id;
                request.PharmacyId = existingUser.PharmacyId.Value;
                ApplyPaymentSnapshot(request, payment, now);
                purchaseOutboxIdToSend = await EnsurePurchaseOutboxAndAuditAsync(request, payment, now, false, ct);
                await db.SaveChangesAsync(ct);
                await tx.CommitAsync(ct);
                if (purchaseOutboxIdToSend.HasValue)
                    await TryDeliverPurchaseOutboxAsync(purchaseOutboxIdToSend.Value, ct);

                return new ProvisionedPharmacyResult(
                    AlreadyProvisioned: true,
                    PharmacyId: existingUser.PharmacyId.Value,
                    BranchId: existingUser.BranchId.Value,
                    AdminId: existingUser.Id,
                    Email: existingUser.Email ?? request.Email,
                    LoginUrl: loginUrl,
                    CredentialsEmailed: false);
            }

            throw new InvalidOperationException("An account with this email already exists.");
        }

        var pharmacy = new PharmacyTenant
        {
            Name = request.PharmacyName.Trim(),
            Phone = request.Phone.Trim(),
            Email = normalizedEmail,
            City = request.City?.Trim(),
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now
        };
        db.Pharmacies.Add(pharmacy);
        await db.SaveChangesAsync(ct);

        var mainBranch = new Branch
        {
            PharmacyId = pharmacy.Id,
            Name = $"{pharmacy.Name} - Main Branch",
            IsMainBranch = true,
            IsActive = true,
            Phone = pharmacy.Phone,
            Email = pharmacy.Email,
            City = pharmacy.City
        };
        db.Branches.Add(mainBranch);
        await db.SaveChangesAsync(ct);

        db.PharmacyBranchIdentities.Add(new PharmacyBranchIdentity
        {
            PharmacyId = pharmacy.Id,
            BranchId = 1,
            ExistingBranchId = mainBranch.Id
        });

        var temporaryPassword = PasswordGenerator.Generate(14);
        var admin = new User
        {
            Name = request.FullName.Trim(),
            Email = normalizedEmail,
            MobileNumber = request.Phone.Trim(),
            City = request.City?.Trim(),
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(temporaryPassword),
            Role = "PharmacyAdmin",
            AccountStatus = "Active",
            IsActive = true,
            MustChangePassword = true,
            PharmacyId = pharmacy.Id,
            BranchId = mainBranch.Id,
            PharmacyAssignedAt = now,
            CreatedAt = now
        };
        db.Users.Add(admin);
        await db.SaveChangesAsync(ct);

        var adminModules = PermissionModules.PharmacyAdmin
            .Distinct(StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrWhiteSpace(request.AllowedPermissionKeysJson))
        {
            var allowedKeys = SubscriptionEntitlementService.ParseAllowlisted(
                request.AllowedPermissionKeysJson,
                SubscriptionEntitlementService.ServerAllowlistedPermissions);
            adminModules = adminModules.Where(m => allowedKeys.Contains(m));
        }

        db.UserPermissions.AddRange(adminModules
            .Select(module => new UserPermission
            {
                UserId = admin.Id,
                Module = module,
                CanView = true,
                CanCreate = true,
                CanEdit = true,
                CanDelete = true,
                AssignedByUserId = admin.Id,
                UpdatedAt = now
            }));

        request.Status = "Paid";
        request.PaidAt ??= payment?.PaidAt ?? now;
        request.ActivatedAt ??= now;
        request.ExpiresAt ??= now.AddMonths(Math.Max(1, request.BillingIntervalMonths));
        request.AdminId = admin.Id;
        request.PharmacyId = pharmacy.Id;
        ApplyPaymentSnapshot(request, payment, now);

        var outbox = new PharmacySubscriptionEmailOutbox
        {
            SubscriptionRequestId = request.Id,
            RecipientEmail = admin.Email!,
            RecipientName = admin.Name ?? request.FullName,
            PharmacyName = pharmacy.Name,
            EncryptedTemporaryPassword = cashfreeSupport.Encrypt(temporaryPassword),
            LoginUrl = loginUrl,
            Status = PharmacySubscriptionEmailOutbox.StatusPending,
            NextAttemptAt = now,
            CreatedAt = now
        };
        db.PharmacySubscriptionEmailOutboxes.Add(outbox);

        purchaseOutboxIdToSend = await EnsurePurchaseOutboxAndAuditAsync(request, payment, now, false, ct);

        await db.SaveChangesAsync(ct);
        outboxIdToSend = outbox.Id;
        await tx.CommitAsync(ct);

        var emailed = outboxIdToSend.HasValue && await TryDeliverOutboxAsync(outboxIdToSend.Value, ct);
        if (purchaseOutboxIdToSend.HasValue)
            await TryDeliverPurchaseOutboxAsync(purchaseOutboxIdToSend.Value, ct);

        return new ProvisionedPharmacyResult(
            AlreadyProvisioned: false,
            PharmacyId: pharmacy.Id,
            BranchId: mainBranch.Id,
            AdminId: admin.Id,
            Email: admin.Email!,
            LoginUrl: loginUrl,
            CredentialsEmailed: emailed);
    }

    public async Task<bool> TryDeliverOutboxAsync(int outboxId, CancellationToken ct)
    {
        var outbox = await db.PharmacySubscriptionEmailOutboxes
            .SingleOrDefaultAsync(x => x.Id == outboxId, ct);

        if (outbox is null)
            return false;

        if (outbox.Status == PharmacySubscriptionEmailOutbox.StatusSent)
            return true;

        if (outbox.Status == PharmacySubscriptionEmailOutbox.StatusFailed || outbox.AttemptCount >= MaxEmailAttempts)
            return false;

        try
        {
            var temporaryPassword = cashfreeSupport.Decrypt(outbox.EncryptedTemporaryPassword);
            await emailService.SendPharmacyAdminWelcomeEmailAsync(
                outbox.RecipientEmail,
                outbox.RecipientName,
                temporaryPassword,
                outbox.LoginUrl);

            outbox.Status = PharmacySubscriptionEmailOutbox.StatusSent;
            outbox.SentAt = DateTime.UtcNow;
            outbox.AttemptCount += 1;
            outbox.LastError = null;
            outbox.EncryptedTemporaryPassword = string.Empty;
            await db.SaveChangesAsync(ct);
            return true;
        }
        catch (Exception ex) when (!(ex is OperationCanceledException && ct.IsCancellationRequested))
        {
            outbox.AttemptCount += 1;
            var msg = ex.Message;
            outbox.LastError = msg.Length > 500 ? msg[..500] : msg;

            if (outbox.AttemptCount >= MaxEmailAttempts)
            {
                outbox.Status = PharmacySubscriptionEmailOutbox.StatusFailed;
            }
            else
            {
                var delayMinutes = Math.Min(60, (int)Math.Pow(2, outbox.AttemptCount - 1));
                outbox.NextAttemptAt = DateTime.UtcNow.AddMinutes(delayMinutes);
            }

            await db.SaveChangesAsync(ct);
            logger.LogWarning(
                "Deferred welcome email delivery for subscription {RequestId} (attempt {Attempt}/{Max}).",
                outbox.SubscriptionRequestId, outbox.AttemptCount, MaxEmailAttempts);
            return false;
        }
    }

    public async Task<int?> EnsurePurchaseEventForPaidRequestAsync(
        int subscriptionRequestId,
        ConfirmedPaymentSnapshot? payment,
        bool isHistoricalBackfill,
        CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var request = await db.PharmacySubscriptionRequests
            .SingleAsync(x => x.Id == subscriptionRequestId, ct);

        ApplyPaymentSnapshot(request, payment, now);
        var outboxId = await EnsurePurchaseOutboxAndAuditAsync(request, payment, now, isHistoricalBackfill, ct);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        if (outboxId.HasValue)
            await TryDeliverPurchaseOutboxAsync(outboxId.Value, ct);
        return outboxId;
    }

    private static void ApplyPaymentSnapshot(
        PharmacySubscriptionRequest request,
        ConfirmedPaymentSnapshot? payment,
        DateTime now)
    {
        if (payment is null)
            return;

        request.PaidAmountPaise ??= payment.PaidAmountPaise;
        request.PaymentCurrency ??= payment.Currency;
        request.GatewayPaymentId ??= payment.ConfirmedPaymentId;
        request.PaymentMethod ??= payment.PaymentMethod;
        request.PaymentProvider ??= payment.Provider;
        request.PaymentEnvironment ??= payment.Environment;
        request.ProviderPaymentStatus ??= "Captured";
        request.ReconciliationStatus = payment.ReconciliationStatus;
        request.PaidAt ??= payment.PaidAt == default ? now : payment.PaidAt;
    }

    private async Task<int?> EnsurePurchaseOutboxAndAuditAsync(
        PharmacySubscriptionRequest request,
        ConfirmedPaymentSnapshot? payment,
        DateTime now,
        bool isHistoricalBackfill,
        CancellationToken ct)
    {
        var confirmedPaymentId = !string.IsNullOrWhiteSpace(payment?.ConfirmedPaymentId)
            ? payment.ConfirmedPaymentId
            : (!string.IsNullOrWhiteSpace(request.GatewayPaymentId)
                ? request.GatewayPaymentId
                : (!string.IsNullOrWhiteSpace(request.PaymentReference) ? request.PaymentReference : $"req-{request.Id}"));

        var eventKey = $"subscription-purchased:{request.Id}:{confirmedPaymentId}";

        var existingOutbox = await db.SubscriptionPurchaseEventOutboxes
            .SingleOrDefaultAsync(x =>
                x.EventKey == eventKey ||
                (x.SubscriptionRequestId == request.Id && x.EventType == "SubscriptionPurchased"), ct);

        if (existingOutbox is not null)
        {
            return existingOutbox.Status == SubscriptionPurchaseEventOutbox.StatusPending
                ? existingOutbox.Id
                : null;
        }

        var paidAmountPaise = payment?.PaidAmountPaise ?? request.PaidAmountPaise ?? request.QuotedAmountPaise;
        var currency = !string.IsNullOrWhiteSpace(payment?.Currency)
            ? payment.Currency
            : (!string.IsNullOrWhiteSpace(request.PaymentCurrency) ? request.PaymentCurrency : "INR");
        var provider = !string.IsNullOrWhiteSpace(payment?.Provider)
            ? payment.Provider
            : (!string.IsNullOrWhiteSpace(request.PaymentProvider) ? request.PaymentProvider : "Cashfree");
        var environment = !string.IsNullOrWhiteSpace(payment?.Environment)
            ? payment.Environment
            : (!string.IsNullOrWhiteSpace(request.PaymentEnvironment) ? request.PaymentEnvironment : "sandbox");
        var paidAt = payment?.PaidAt ?? request.PaidAt ?? now;

        var outbox = new SubscriptionPurchaseEventOutbox
        {
            EventKey = eventKey,
            SubscriptionRequestId = request.Id,
            EventType = "SubscriptionPurchased",
            ConfirmedPaymentId = confirmedPaymentId,
            PaidAmountPaise = paidAmountPaise,
            Currency = currency,
            PaymentMethod = payment?.PaymentMethod ?? request.PaymentMethod,
            PaymentProvider = provider,
            PaymentEnvironment = environment,
            PaidAt = paidAt,
            IsHistoricalBackfill = isHistoricalBackfill,
            Status = SubscriptionPurchaseEventOutbox.StatusPending,
            NextAttemptAt = now,
            CreatedAt = now
        };
        db.SubscriptionPurchaseEventOutboxes.Add(outbox);

        var auditTag = $"[req:{request.Id}]";
        var hasAudit = await db.AuditLogs.AsNoTracking()
            .AnyAsync(a => a.Action == "SubscriptionPurchased" && a.SystemAction != null && a.SystemAction.Contains(auditTag), ct);
        if (!hasAudit)
        {
            var paidInr = paidAmountPaise / 100m;
            db.AuditLogs.Add(new AuditLog
            {
                UserId = 0,
                UserName = "System",
                Role = "PharmacySuperAdmin",
                Action = "SubscriptionPurchased",
                SystemAction = $"{auditTag} {request.PharmacyName} purchased {request.PlanName} ({(request.BillingIntervalMonths == 12 ? "annual" : "monthly")}) for {currency} {paidInr:0.00}",
                IsLoginActivity = false,
                LoginTime = paidAt
            });
        }

        await db.SaveChangesAsync(ct);
        return outbox.Id;
    }

    public async Task<bool> TryDeliverPurchaseOutboxAsync(int outboxId, CancellationToken ct)
    {
        var outbox = await db.SubscriptionPurchaseEventOutboxes
            .SingleOrDefaultAsync(x => x.Id == outboxId, ct);

        if (outbox is null)
            return false;

        if (outbox.Status == SubscriptionPurchaseEventOutbox.StatusDelivered)
            return true;

        if (outbox.Status == SubscriptionPurchaseEventOutbox.StatusDeadLetter || outbox.AttemptCount >= MaxEmailAttempts)
            return false;

        try
        {
            var request = await db.PharmacySubscriptionRequests.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == outbox.SubscriptionRequestId, ct);

            if (request is null)
            {
                outbox.Status = SubscriptionPurchaseEventOutbox.StatusDeadLetter;
                outbox.LastError = "SubscriptionRequest not found.";
                await db.SaveChangesAsync(ct);
                return false;
            }

            var recipientIds = await db.Users.AsNoTracking()
                .Where(u => u.Role == "PharmacySuperAdmin" && u.IsActive && u.AccountStatus == "Active")
                .Select(u => u.Id)
                .ToListAsync(ct);

            if (recipientIds.Count == 0)
                throw new InvalidOperationException("No active PharmacySuperAdmin recipients available.");

            var existingRecipients = await db.PharmacyNotifications.AsNoTracking()
                .Where(n => n.EventKey == outbox.EventKey && n.UserId.HasValue)
                .Select(n => n.UserId!.Value)
                .ToListAsync(ct);

            var existingSet = existingRecipients.ToHashSet();
            var billingLabel = request.BillingIntervalMonths == 12 ? "annual" : "monthly";
            var paidInr = outbox.PaidAmountPaise / 100m;
            var title = outbox.IsHistoricalBackfill
                ? "Subscription purchased (backfilled)"
                : "Subscription purchased";
            var message = $"{request.PharmacyName} purchased {request.PlanName} ({billingLabel}) for {outbox.Currency} {paidInr:0.00}.";

            foreach (var recipientId in recipientIds)
            {
                if (existingSet.Contains(recipientId))
                    continue;

                db.PharmacyNotifications.Add(new PharmacyNotification
                {
                    Category = "subscription_purchased",
                    SubscriptionRequestId = request.Id,
                    EventKey = outbox.EventKey,
                    SenderLabel = "System",
                    Title = title,
                    Message = message,
                    RecipientType = "User",
                    RecipientRole = "PharmacySuperAdmin",
                    UserId = recipientId,
                    CreatedByUserId = 0,
                    IsRead = false,
                    IsSent = true,
                    CreatedAt = outbox.PaidAt
                });
            }

            outbox.Status = SubscriptionPurchaseEventOutbox.StatusDelivered;
            outbox.DeliveredAt = DateTime.UtcNow;
            outbox.AttemptCount += 1;
            outbox.LastError = null;
            await db.SaveChangesAsync(ct);
            return true;
        }
        catch (Exception ex) when (!(ex is OperationCanceledException && ct.IsCancellationRequested))
        {
            outbox.AttemptCount += 1;
            var msg = ex.Message;
            outbox.LastError = msg.Length > 500 ? msg[..500] : msg;

            if (outbox.AttemptCount >= MaxEmailAttempts)
            {
                outbox.Status = SubscriptionPurchaseEventOutbox.StatusDeadLetter;
            }
            else
            {
                var delayMinutes = Math.Min(60, (int)Math.Pow(2, outbox.AttemptCount - 1));
                outbox.NextAttemptAt = DateTime.UtcNow.AddMinutes(delayMinutes);
            }

            await db.SaveChangesAsync(ct);
            logger.LogWarning(
                "Deferred Super Admin purchase notification delivery for subscription {RequestId} (attempt {Attempt}/{Max}).",
                outbox.SubscriptionRequestId, outbox.AttemptCount, MaxEmailAttempts);
            return false;
        }
    }
}
