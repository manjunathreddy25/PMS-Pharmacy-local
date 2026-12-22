using System.Data;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Models;
using AuthDemo.Services;
using AuthDemo.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Controllers;

[ApiController]
[AllowAnonymous]
[Route("api/public")]
public sealed class PublicPharmacySubscriptionController(
    AppDbContext db,
    PharmacySubscriptionCashfree gateway,
    PharmacySubscriptionProvisioningService provisioning,
    SubscriptionEntitlementService entitlementService,
    IEmailService emailService,
    IConfiguration configuration,
    IWebHostEnvironment environment,
    ILogger<PublicPharmacySubscriptionController> logger) : ControllerBase
{
    [HttpGet("pharmacy-subscription-plans")]
    public async Task<IActionResult> Plans(CancellationToken ct)
    {
        var plans = await db.PharmacySubscriptionPlans.AsNoTracking()
            .Where(plan => plan.IsPublished).OrderBy(plan => plan.Id).ToListAsync(ct);
        return Ok(plans.Select(plan => new
        {
            plan.Id, plan.Code, plan.Name, plan.BranchLimit, Currency = "INR",
            MonthlyAmountPaise = PharmacyPublicPlanPricing.MonthlyAmountPaise(plan),
            AnnualAmountPaise = PharmacyPublicPlanPricing.AnnualQuote(plan)
        }));
    }

    [EnableRateLimiting("PublicSubscriptionWrites")]
    [HttpPost("pharmacy-subscription-requests")]
    public async Task<IActionResult> Submit(SubmitPharmacySubscriptionRequest input, CancellationToken ct)
    {
        var plan = await db.PharmacySubscriptionPlans.AsNoTracking()
            .SingleOrDefaultAsync(x => x.Id == input.PlanId && x.IsPublished, ct);
        if (plan is null)
            return NotFound(new { message = "This plan is unavailable." });

        var annual = input.BillingFrequency == "annual";
        var amount = annual ? PharmacyPublicPlanPricing.AnnualQuote(plan)
            : PharmacyPublicPlanPricing.MonthlyAmountPaise(plan);
        if (amount is null)
            return BadRequest(new { message = "This billing frequency is unavailable for the selected plan." });
        if (plan.BranchLimit is int limit && input.BranchCount > limit)
            return BadRequest(new { message = "The requested branch count exceeds the selected plan limit." });

        var reviewers = await db.Users.AsNoTracking()
            .Where(x => x.Role == "PharmacySuperAdmin" && x.IsActive)
            .Select(x => x.Id).ToListAsync(ct);
        if (reviewers.Count == 0)
            return StatusCode(503, new { message = "Subscription requests are temporarily unavailable." });

        var request = new PharmacySubscriptionRequest
        {
            PlanId = plan.Id, PlanName = plan.Name, BranchLimit = plan.BranchLimit,
            QuotedAmountPaise = amount.Value, BillingIntervalMonths = annual ? 12 : 1,
            FullName = input.FullName.Trim(), PharmacyName = input.PharmacyName.Trim(),
            Email = input.Email.Trim().ToLowerInvariant(), Phone = input.Phone.Trim(),
            City = input.City?.Trim(), BranchCount = input.BranchCount, Message = input.Message?.Trim(),
            CreatedAt = DateTime.UtcNow
        };
        if (request.PharmacyName.Length < 2)
            return BadRequest(new { message = "Enter a pharmacy name with at least two characters." });

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        db.PharmacySubscriptionRequests.Add(request);
        await db.SaveChangesAsync(ct);
        db.PharmacyNotifications.AddRange(reviewers.Select(reviewerId => new PharmacyNotification
        {
            Title = "New pharmacy subscription request",
            Message = $"Subscription request #{request.Id} is ready to review.",
            RecipientType = "User", UserId = reviewerId, CreatedByUserId = reviewerId
        }));
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return StatusCode(201, new { request.Id, request.Status });
    }

    [EnableRateLimiting("PublicSubscriptionWrites")]
    [HttpPost("pharmacy-subscription-invitations/accept")]
    public async Task<IActionResult> Accept(AcceptPharmacyInvitationRequest input, CancellationToken ct)
    {
        var hash = Convert.ToHexString(SHA256.HashData(Convert.FromHexString(input.Token)));
        var now = DateTime.UtcNow;
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var request = await db.PharmacySubscriptionRequests.SingleOrDefaultAsync(x =>
            x.InvitationHash == hash && x.Status == "Approved" && x.AdminId == null &&
            x.InvitationExpiresAt > now && (x.PaymentReference == null || x.PaidAt != null), ct);
        if (request is null)
            return BadRequest(new { message = "The invitation is invalid, expired or already used." });
        if (await db.Users.AnyAsync(x => x.Email != null && x.Email.ToLower() == request.Email, ct))
            return Conflict(new { message = "An account already exists. Contact the Pharmacy Super Admin." });

        var admin = new User
        {
            Name = request.FullName, Email = request.Email, City = request.City,
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(input.Password),
            Role = "PharmacyAdmin", AccountStatus = "Pending", IsActive = true, MustChangePassword = false,
            CreatedByUserId = request.ReviewedByUserId, CreatedAt = now
        };
        db.Users.Add(admin);
        if (request.PharmacyId.HasValue)
        {
            var limitErr = await entitlementService.CheckAdminLimitAsync(request.PharmacyId.Value, 1, ct);
            if (limitErr is not null)
                return limitErr;
        }

        await db.SaveChangesAsync(ct);
        var grantedModules = AuthDemo.Constants.PermissionModules.PharmacyAdmin
            .Distinct(StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrWhiteSpace(request.AllowedPermissionKeysJson))
        {
            var allowedKeys = SubscriptionEntitlementService.ParseAllowlisted(
                request.AllowedPermissionKeysJson,
                SubscriptionEntitlementService.ServerAllowlistedPermissions);
            grantedModules = grantedModules.Where(m => allowedKeys.Contains(m));
        }

        db.UserPermissions.AddRange(grantedModules.Select(module => new UserPermission
            {
                UserId = admin.Id, Module = module, CanView = true, CanCreate = true,
                CanEdit = true, CanDelete = true, AssignedByUserId = request.ReviewedByUserId!.Value,
                UpdatedAt = now
            }));
        request.AdminId = admin.Id;
        request.InvitationHash = null;
        request.InvitationExpiresAt = null;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Ok(new { status = "PendingPharmacySetup", admin.Email, request.PharmacyName, request.Phone, request.City });
    }

    [EnableRateLimiting("PublicSubscriptionWrites")]
    [HttpPost("pharmacy-subscriptions/checkout")]
    public async Task<IActionResult> Checkout(PublicPharmacyCheckoutRequest input, CancellationToken ct)
    {
        var correlationId = HttpContext.TraceIdentifier;

        var credResolution = await gateway.ResolveActiveCredentialsAsync(ct);
        if (!credResolution.IsSuccess)
        {
            logger.LogWarning("Subscription checkout blocked: {ErrorCode} CorrelationId={CorrelationId}",
                credResolution.ErrorCode, correlationId);
            return StatusCode(credResolution.HttpStatusCode, new
            {
                code = credResolution.ErrorCode,
                message = credResolution.ErrorMessage,
                correlationId,
                retryable = false
            });
        }

        if (!gateway.IsWebhookUrlConfigured())
        {
            logger.LogWarning("Subscription checkout blocked: {ErrorCode} CorrelationId={CorrelationId}",
                SubscriptionGatewayErrorCodes.WebhookUrlMissing, correlationId);
            return StatusCode(503, new
            {
                code = SubscriptionGatewayErrorCodes.WebhookUrlMissing,
                message = "Subscription payment webhook URL is not configured.",
                correlationId,
                retryable = false
            });
        }

        if (!IsAllowedReturnUrl(input.ReturnUrl.Trim()))
        {
            return BadRequest(new
            {
                code = SubscriptionGatewayErrorCodes.InvalidReturnUrl,
                message = "The return URL origin is not approved for subscription checkout.",
                correlationId,
                retryable = false
            });
        }

        var normalizedPlanCode = input.PlanCode?.Trim();
        var plan = await db.PharmacySubscriptionPlans.AsNoTracking()
            .SingleOrDefaultAsync(x => x.IsPublished &&
                (input.PlanId > 0 ? x.Id == input.PlanId : x.Code == normalizedPlanCode), ct);
        if (plan is null)
            return NotFound(new { message = "This plan is unavailable.", correlationId, retryable = false });

        var cycle = input.ResolveBillingCycle();
        var annual = cycle == "annual";
        var billingMonths = annual ? 12 : 1;
        var amountPaise = annual ? PharmacyPublicPlanPricing.AnnualQuote(plan)
            : PharmacyPublicPlanPricing.MonthlyAmountPaise(plan);
        if (amountPaise is null || amountPaise <= 0)
            return BadRequest(new { message = "This billing cycle is unavailable for the selected plan.", correlationId, retryable = false });

        var effectiveBranchLimit = plan.MaxBranches ?? plan.BranchLimit;
        if (effectiveBranchLimit is int limit && input.BranchCount > limit)
            return BadRequest(new { message = "The requested branch count exceeds the selected plan limit.", correlationId, retryable = false });

        var trimmedFullName = input.FullName.Trim();
        var trimmedPharmacyName = input.PharmacyName.Trim();
        var normalizedEmail = input.Email.Trim().ToLowerInvariant();
        var trimmedPhone = input.Phone.Trim();
        var trimmedCity = string.IsNullOrWhiteSpace(input.City) ? null : input.City.Trim();

        if (await db.Users.AsNoTracking().AnyAsync(u => u.Email != null && u.Email.ToLower() == normalizedEmail, ct))
            return Conflict(new { message = "An account with this email already exists. Please log in instead.", correlationId, retryable = false });

        var idempotencyKey = input.IdempotencyKey.Trim();
        var existingRequest = await db.PharmacySubscriptionRequests
            .SingleOrDefaultAsync(x => x.CashfreePaymentLinkId == idempotencyKey, ct);

        if (existingRequest is not null)
        {
            var sameParameters =
                existingRequest.PlanId == plan.Id &&
                existingRequest.BillingIntervalMonths == billingMonths &&
                existingRequest.QuotedAmountPaise == amountPaise.Value &&
                string.Equals(existingRequest.FullName, trimmedFullName, StringComparison.Ordinal) &&
                string.Equals(existingRequest.PharmacyName, trimmedPharmacyName, StringComparison.Ordinal) &&
                string.Equals(existingRequest.Email, normalizedEmail, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(existingRequest.Phone, trimmedPhone, StringComparison.Ordinal) &&
                string.Equals(existingRequest.City, trimmedCity, StringComparison.Ordinal) &&
                existingRequest.BranchCount == input.BranchCount;

            if (!sameParameters)
            {
                return Conflict(new
                {
                    code = SubscriptionGatewayErrorCodes.IdempotencyConflict,
                    message = "This checkout attempt already exists with different details.",
                    correlationId,
                    retryable = false
                });
            }

            if (existingRequest.Status == "Paid")
            {
                return Conflict(new
                {
                    code = SubscriptionGatewayErrorCodes.IdempotencyConflict,
                    message = "This checkout session has already been paid and provisioned.",
                    correlationId,
                    retryable = false
                });
            }

            if (existingRequest.Status == "AwaitingPayment" && !string.IsNullOrWhiteSpace(existingRequest.PaymentReference))
            {
                var boundResolution = await gateway.ResolveCredentialsForRequestAsync(existingRequest, ct);
                if (!boundResolution.IsSuccess)
                {
                    return StatusCode(boundResolution.HttpStatusCode, new
                    {
                        code = boundResolution.ErrorCode,
                        message = boundResolution.ErrorMessage,
                        correlationId,
                        retryable = false
                    });
                }

                try
                {
                    var existingOrder = await gateway.FindOrderAsync(existingRequest, ct);
                    if (existingOrder is not null)
                    {
                        if (string.Equals(existingOrder.Status, "PAID", StringComparison.OrdinalIgnoreCase))
                        {
                            return Conflict(new
                            {
                                code = SubscriptionGatewayErrorCodes.IdempotencyConflict,
                                message = "This checkout session has already been paid.",
                                correlationId,
                                retryable = false
                            });
                        }

                        if (string.Equals(existingOrder.Status, "EXPIRED", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(existingOrder.Status, "TERMINATED", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(existingOrder.Status, "CANCELLED", StringComparison.OrdinalIgnoreCase) ||
                            (existingOrder.ExpiresAt.HasValue && existingOrder.ExpiresAt.Value <= DateTimeOffset.UtcNow))
                        {
                            return Conflict(new
                            {
                                code = SubscriptionGatewayErrorCodes.OrderExpired,
                                message = "This checkout session has expired. Please start a new checkout.",
                                correlationId,
                                retryable = false
                            });
                        }

                        if (!string.IsNullOrWhiteSpace(existingOrder.SessionId) &&
                            existingOrder.Matches(existingRequest.PaymentReference, existingRequest.QuotedAmountPaise / 100m))
                        {
                            var retryToken = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
                            existingRequest.InvitationHash = Convert.ToHexString(SHA256.HashData(Convert.FromHexString(retryToken)));
                            existingRequest.InvitationExpiresAt = DateTime.UtcNow.AddHours(24);
                            await db.SaveChangesAsync(ct);

                            return Ok(new
                            {
                                orderId = existingOrder.Id,
                                paymentSessionId = existingOrder.SessionId,
                                returnToken = retryToken,
                                environment = PharmacySubscriptionCashfree.ToCheckoutMode(boundResolution.Credentials!.Environment)
                            });
                        }
                    }
                }
                catch (Exception ex) when (ex is HttpRequestException or JsonException || ex is TaskCanceledException && !ct.IsCancellationRequested)
                {
                    logger.LogWarning(ex,
                        "Failed to reconcile existing Cashfree order OrderId={OrderId} CorrelationId={CorrelationId}",
                        existingRequest.PaymentReference, correlationId);
                    return StatusCode(503, new
                    {
                        code = SubscriptionGatewayErrorCodes.ReconciliationPending,
                        message = "Secure checkout is temporarily unavailable. Please retry in a moment.",
                        correlationId,
                        retryable = true
                    });
                }
            }
        }

        var creds = credResolution.Credentials!;
        var now = DateTime.UtcNow;
        var orderId = existingRequest?.PaymentReference ?? $"{PharmacySubscriptionCashfree.ReferencePrefix}{Guid.NewGuid():N}"[..38];
        var returnToken = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        var returnTokenHash = Convert.ToHexString(SHA256.HashData(Convert.FromHexString(returnToken)));

        if (existingRequest is null)
        {
            existingRequest = new PharmacySubscriptionRequest
            {
                PlanId = plan.Id,
                PlanCode = plan.Code,
                PlanName = plan.Name,
                BranchLimit = effectiveBranchLimit,
                MaxAdmins = plan.MaxAdmins,
                MaxPharmacists = plan.MaxPharmacists,
                MaxBranches = effectiveBranchLimit,
                AllowedRolesJson = plan.AllowedRolesJson,
                AllowedPermissionKeysJson = plan.AllowedPermissionKeysJson,
                FeaturesJson = plan.FeaturesJson,
                EntitlementVersion = plan.EntitlementVersion,
                CorrelationId = correlationId,
                QuotedAmountPaise = amountPaise.Value,
                BillingIntervalMonths = billingMonths,
                FullName = trimmedFullName,
                PharmacyName = trimmedPharmacyName,
                Email = normalizedEmail,
                Phone = trimmedPhone,
                City = trimmedCity,
                BranchCount = input.BranchCount,
                Status = "AwaitingPayment",
                PaymentReference = orderId,
                CashfreePaymentLinkId = idempotencyKey,
                PlatformCredentialVersionId = creds.VersionId,
                InvitationHash = returnTokenHash,
                InvitationExpiresAt = now.AddHours(24),
                CreatedAt = now
            };
            db.PharmacySubscriptionRequests.Add(existingRequest);
        }
        else
        {
            existingRequest.PlatformCredentialVersionId ??= creds.VersionId;
            existingRequest.CorrelationId ??= correlationId;
            existingRequest.InvitationHash = returnTokenHash;
            existingRequest.InvitationExpiresAt = now.AddHours(24);
        }

        await db.SaveChangesAsync(ct);

        var returnUrl = AppendReturnParams(input.ReturnUrl.Trim(), orderId, returnToken);
        var customerId = $"sub_{Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(normalizedEmail))).ToLowerInvariant()[..20]}";
        var amountInr = amountPaise.Value / 100m;

        var prep = await gateway.PrepareCheckoutOrderAsync(
            creds,
            orderId,
            amountInr,
            customerId,
            trimmedFullName,
            normalizedEmail,
            trimmedPhone,
            returnUrl,
            idempotencyKey,
            correlationId,
            ct);

        if (!prep.Success)
        {
            return StatusCode(prep.HttpStatusCode, new
            {
                code = prep.ErrorCode,
                message = prep.ErrorMessage,
                correlationId,
                retryable = prep.Retryable
            });
        }

        var cashfreeOrder = prep.Order!;
        return Ok(new
        {
            orderId = cashfreeOrder.Id,
            paymentSessionId = cashfreeOrder.SessionId,
            returnToken,
            environment = prep.CheckoutMode
        });
    }

    [EnableRateLimiting("PublicSubscriptionWrites")]
    [HttpPost("pharmacy-subscriptions/checkout/verify")]
    public async Task<IActionResult> VerifyCheckout(VerifyPharmacyCheckoutRequest input, CancellationToken ct)
    {
        var request = await db.PharmacySubscriptionRequests.AsNoTracking()
            .SingleOrDefaultAsync(x => x.PaymentReference == input.OrderId.Trim(), ct);
        if (request is null || string.IsNullOrWhiteSpace(request.InvitationHash))
            return NotFound(new { message = "Checkout session not found." });

        var now = DateTime.UtcNow;
        if (request.InvitationExpiresAt <= now)
            return BadRequest(new { message = "Checkout verification token has expired." });

        var providedHash = SHA256.HashData(Convert.FromHexString(input.ReturnToken));
        var storedHash = Convert.FromHexString(request.InvitationHash);
        if (!CryptographicOperations.FixedTimeEquals(providedHash, storedHash))
            return Unauthorized(new { message = "Invalid checkout return token." });

        if (request.Status == "Paid" && request.PharmacyId.HasValue && request.AdminId.HasValue)
        {
            var provisioned = await provisioning.ProvisionFromPaidOrderAsync(request.Id, ct);
            return Ok(new
            {
                paymentStatus = "PAID",
                provisioned = true,
                alreadyProvisioned = provisioned.AlreadyProvisioned,
                pharmacyId = provisioned.PharmacyId,
                branchId = provisioned.BranchId,
                email = provisioned.Email,
                loginUrl = provisioned.LoginUrl,
                credentialsEmailed = provisioned.CredentialsEmailed
            });
        }

        var boundResolution = await gateway.ResolveCredentialsForRequestAsync(request, ct);
        if (!boundResolution.IsSuccess)
        {
            return StatusCode(boundResolution.HttpStatusCode, new
            {
                code = boundResolution.ErrorCode,
                message = boundResolution.ErrorMessage
            });
        }

        PharmacySubscriptionCashfree.VerifiedOrderPayment verified;
        try
        {
            verified = await gateway.FindOrderWithPaymentAsync(request, ct);
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException || ex is TaskCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "Cashfree verification failed for OrderId={OrderId} CorrelationId={CorrelationId}",
                request.PaymentReference, HttpContext.TraceIdentifier);
            return StatusCode(502, new { code = SubscriptionGatewayErrorCodes.Unavailable, message = "Could not verify payment with Cashfree. Please retry." });
        }

        var cashfreeOrder = verified.Order;
        if (cashfreeOrder is null || !cashfreeOrder.Matches(request.PaymentReference!, request.QuotedAmountPaise / 100m))
            return Conflict(new { message = "Cashfree order details do not match this subscription." });

        if (!string.Equals(cashfreeOrder.Status, "PAID", StringComparison.OrdinalIgnoreCase))
        {
            return Ok(new
            {
                paymentStatus = cashfreeOrder.Status,
                provisioned = false
            });
        }

        var result = await provisioning.ProvisionFromPaidOrderAsync(request.Id, ct, verified.Snapshot);
        return Ok(new
        {
            paymentStatus = "PAID",
            provisioned = true,
            alreadyProvisioned = result.AlreadyProvisioned,
            pharmacyId = result.PharmacyId,
            branchId = result.BranchId,
            email = result.Email,
            loginUrl = result.LoginUrl,
            credentialsEmailed = result.CredentialsEmailed
        });
    }

    [EnableRateLimiting("PublicSubscriptionWrites")]
    [HttpPost("demo-requests")]
    public async Task<IActionResult> SubmitDemoRequest(PublicDemoRequestDto input, CancellationToken ct)
    {
        var pharmacyName = input.PharmacyName.Trim();
        if (pharmacyName.Length < 2)
            return BadRequest(new { message = "Enter a pharmacy name with at least two characters." });

        var normalizedEmail = input.Email.Trim().ToLowerInvariant();
        var fullName = input.FullName.Trim();
        var videoUrl = (configuration["Demo:VideoUrl"] ?? configuration["DemoSettings:VideoUrl"] ?? string.Empty).Trim();

        var dedupeWindow = DateTime.UtcNow.AddHours(-24);
        var existing = await db.PharmacySubscriptionRequests.AsNoTracking()
            .Where(x => x.Status == "DemoRequest" && x.Email == normalizedEmail && x.CreatedAt >= dedupeWindow)
            .OrderByDescending(x => x.Id)
            .FirstOrDefaultAsync(ct);

        if (existing is not null)
        {
            return Ok(new
            {
                requestId = existing.Id,
                id = existing.Id,
                status = existing.Status,
                duplicate = true,
                deliveryStatus = string.IsNullOrWhiteSpace(videoUrl) ? "SkippedNoVideoUrl" : "AlreadySent",
                emailSent = !string.IsNullOrWhiteSpace(videoUrl),
                videoUrl
            });
        }

        var demoRequest = new PharmacySubscriptionRequest
        {
            PlanId = 0,
            PlanName = "Demo Request",
            QuotedAmountPaise = 0,
            BillingIntervalMonths = 0,
            FullName = fullName,
            PharmacyName = pharmacyName,
            Email = normalizedEmail,
            Phone = input.Phone.Trim(),
            City = input.City?.Trim(),
            BranchCount = input.BranchCount,
            Message = input.Message?.Trim(),
            Status = "DemoRequest",
            CreatedAt = DateTime.UtcNow
        };

        db.PharmacySubscriptionRequests.Add(demoRequest);
        await db.SaveChangesAsync(ct);

        var emailSent = false;
        var deliveryStatus = "SkippedNoVideoUrl";
        if (!string.IsNullOrWhiteSpace(videoUrl))
        {
            try
            {
                await emailService.SendDemoVideoEmailAsync(normalizedEmail, fullName, pharmacyName, videoUrl);
                emailSent = true;
                deliveryStatus = "Sent";
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Failed to send demo video email for request {RequestId} to {Email}", demoRequest.Id, normalizedEmail);
                deliveryStatus = "Failed";
            }
        }

        return StatusCode(201, new
        {
            requestId = demoRequest.Id,
            id = demoRequest.Id,
            status = demoRequest.Status,
            duplicate = false,
            deliveryStatus,
            emailSent,
            videoUrl
        });
    }

    private static string AppendReturnParams(string returnUrl, string orderId, string returnToken)
    {
        var separator = returnUrl.Contains('?') ? "&" : "?";
        return $"{returnUrl}{separator}orderId={Uri.EscapeDataString(orderId)}&returnToken={Uri.EscapeDataString(returnToken)}";
    }

    private bool IsAllowedReturnUrl(string returnUrl)
    {
        if (!Uri.TryCreate(returnUrl, UriKind.Absolute, out var uri))
            return false;

        if (environment.IsDevelopment() && uri.IsLoopback && uri.Scheme is "http" or "https")
            return true;

        if (uri.Scheme != Uri.UriSchemeHttps)
            return false;

        var allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void AddOrigin(string? url)
        {
            if (Uri.TryCreate(url, UriKind.Absolute, out var u))
                allowed.Add(u.GetLeftPart(UriPartial.Authority));
        }

        AddOrigin(configuration["PharmacyFrontend:LoginUrl"]);
        foreach (var origin in configuration.GetSection("PharmacyFrontend:AllowedReturnOrigins").Get<string[]>() ?? [])
            AddOrigin(origin);
        foreach (var origin in configuration.GetSection("Cors:AllowedOrigins").Get<string[]>() ?? [])
            AddOrigin(origin);

        return allowed.Contains(uri.GetLeftPart(UriPartial.Authority));
    }
}
