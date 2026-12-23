using System.Net;
using System.Text.Json;
using AuthDemo.Data;
using AuthDemo.Models;
using AuthDemo.Services.Interfaces;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Services;

public sealed class AdminNotificationService(
    AppDbContext db,
    IEmailService emailService,
    MedicineExpiryService expiryService,
    ILogger<AdminNotificationService> logger)
{
    private const int MaxEmailAttempts = 10;

    public async Task ScanInventoryAndOrdersAsync(CancellationToken ct)
    {
        var today = PharmacyReportQueryHelper.TodayInTimeZone();
        var now = DateTime.UtcNow;

        var activeBranches = await (
            from b in db.Branches.AsNoTracking()
            join p in db.Pharmacies.AsNoTracking() on b.PharmacyId equals p.Id
            where b.IsActive && p.IsActive && !p.IsDeleted && b.PharmacyId.HasValue
            select new { PharmacyId = p.Id, PharmacyName = p.Name, BranchId = b.Id, BranchName = b.Name }
        ).ToListAsync(ct);

        if (activeBranches.Count == 0)
            return;

        var pharmacyIds = activeBranches.Select(x => x.PharmacyId).Distinct().ToList();
        var admins = await db.Users.AsNoTracking()
            .Where(u => u.Role == "PharmacyAdmin" && u.IsActive && u.AccountStatus == "Active" &&
                        u.PharmacyId.HasValue && pharmacyIds.Contains(u.PharmacyId.Value))
            .ToListAsync(ct);

        var pharmacists = await db.Users.AsNoTracking()
            .Where(u => u.Role == "Pharmacist" && u.IsActive && u.AccountStatus == "Active" &&
                        u.PharmacyId.HasValue && u.BranchId.HasValue && pharmacyIds.Contains(u.PharmacyId.Value))
            .ToListAsync(ct);

        var adminIds = admins.Select(a => a.Id).ToList();
        var adminSettings = adminIds.Count == 0
            ? new Dictionary<int, AdminNotificationSetting>()
            : await db.AdminNotificationSettings.AsNoTracking()
                .Where(s => adminIds.Contains(s.AdminId))
                .ToDictionaryAsync(s => s.AdminId, ct);

        var pharmacistIds = pharmacists.Select(p => p.Id).ToList();
        var pharmacistPrefs = pharmacistIds.Count == 0
            ? new Dictionary<int, PharmacistNotificationPreference>()
            : await db.PharmacistNotificationPreferences.AsNoTracking()
                .Where(p => pharmacistIds.Contains(p.UserId))
                .ToDictionaryAsync(p => p.UserId, ct);

        var branchSettings = await db.PharmacyBranchSettings.AsNoTracking()
            .Where(s => pharmacyIds.Contains(s.PharmacyId))
            .ToListAsync(ct);

        foreach (var br in activeBranches)
        {
            if (ct.IsCancellationRequested) break;

            var branchAdmins = admins
                .Where(a => a.PharmacyId == br.PharmacyId && (!a.BranchId.HasValue || a.BranchId.Value == br.BranchId))
                .ToList();
            var branchPharmacists = pharmacists
                .Where(p => p.PharmacyId == br.PharmacyId && p.BranchId == br.BranchId)
                .ToList();
            if (branchAdmins.Count == 0 && branchPharmacists.Count == 0)
                continue;

            var branchSetting = branchSettings.FirstOrDefault(s => s.PharmacyId == br.PharmacyId && s.BranchId == br.BranchId);

            // Exclude expired batch quantities from saleable stock when evaluating stock alerts.
            var expiredQuantitiesByMedicine = await db.MedicineBatches.AsNoTracking()
                .Where(b => b.Inventory.PharmacyId == br.PharmacyId && b.Inventory.BranchId == br.BranchId &&
                            b.RemainingQuantity > 0 && !b.IsQuarantined && !b.IsRecalled &&
                            b.ExpiryDate < today)
                .GroupBy(b => b.Inventory.MedicineId)
                .Select(g => new { MedicineId = g.Key, Qty = g.Sum(x => x.RemainingQuantity) })
                .ToDictionaryAsync(x => x.MedicineId, x => x.Qty, ct);

            // 1. Inventory LowStock / OutOfStock
            var inventories = await db.Inventories.AsNoTracking()
                .Where(i => i.PharmacyId == br.PharmacyId && i.BranchId == br.BranchId)
                .Select(i => new { i.Id, i.MedicineId, MedicineName = i.Medicine.Name, i.AvailableStock, i.ReorderLevel })
                .ToListAsync(ct);

            var activeStockAlerts = await db.PharmacyAlerts
                .Where(a => a.PharmacyId == br.PharmacyId && a.BranchId == br.BranchId &&
                            !a.IsResolved && (a.AlertType == "LowStock" || a.AlertType == "OutOfStock"))
                .ToListAsync(ct);

            foreach (var inv in inventories)
            {
                var expiredQty = expiredQuantitiesByMedicine.TryGetValue(inv.MedicineId, out var eq) ? eq : 0;
                var effectiveAvailable = Math.Max(0, inv.AvailableStock - expiredQty);

                if (effectiveAvailable <= 0)
                {
                    foreach (var oldLow in activeStockAlerts.Where(a => a.MedicineId == inv.MedicineId && a.AlertType == "LowStock"))
                    {
                        oldLow.IsResolved = true;
                    }

                    var alert = activeStockAlerts.FirstOrDefault(a => a.MedicineId == inv.MedicineId && a.AlertType == "OutOfStock");
                    if (alert == null)
                    {
                        alert = new PharmacyAlert
                        {
                            PharmacyId = br.PharmacyId,
                            BranchId = br.BranchId,
                            MedicineId = inv.MedicineId,
                            AlertType = "OutOfStock",
                            Message = $"{inv.MedicineName} is out of stock (saleable: {effectiveAvailable}, physical: {inv.AvailableStock}).",
                            CreatedAt = now
                        };
                        db.PharmacyAlerts.Add(alert);
                        await db.SaveChangesAsync(ct);
                    }

                    var metadata = JsonSerializer.Serialize(new
                    {
                        medicineId = inv.MedicineId,
                        medicineName = inv.MedicineName,
                        availableQuantity = effectiveAvailable,
                        physicalAvailableQuantity = inv.AvailableStock,
                        expiredQuantity = expiredQty,
                        reorderLevel = inv.ReorderLevel,
                        pharmacyName = br.PharmacyName,
                        branchName = br.BranchName
                    });

                    var oosMessage = expiredQty > 0 && inv.AvailableStock > 0
                        ? $"{inv.MedicineName} has 0 saleable units at {br.BranchName} ({expiredQty} expired unit(s) excluded from {inv.AvailableStock} on hand)."
                        : $"{inv.MedicineName} is out of stock at {br.BranchName} (available: {effectiveAvailable}).";

                    await DispatchToBranchRecipientsAsync(
                        branchAdmins, adminSettings, branchPharmacists, pharmacistPrefs,
                        br.PharmacyId, br.PharmacyName, br.BranchId, br.BranchName,
                        type: "OutOfStock",
                        severity: "Critical",
                        refType: "Inventory",
                        refId: inv.Id,
                        dedupeKey: $"inv:oos:{br.PharmacyId}:{br.BranchId}:{inv.MedicineId}:a{alert.Id}",
                        title: $"Out of Stock: {inv.MedicineName}",
                        message: oosMessage,
                        emailSubject: $"Critical Alert: {inv.MedicineName} is out of stock",
                        metadataJson: metadata,
                        now: now,
                        ct: ct);
                }
                else if (effectiveAvailable <= inv.ReorderLevel)
                {
                    foreach (var oldOos in activeStockAlerts.Where(a => a.MedicineId == inv.MedicineId && a.AlertType == "OutOfStock"))
                    {
                        oldOos.IsResolved = true;
                    }

                    var alert = activeStockAlerts.FirstOrDefault(a => a.MedicineId == inv.MedicineId && a.AlertType == "LowStock");
                    if (alert == null)
                    {
                        alert = new PharmacyAlert
                        {
                            PharmacyId = br.PharmacyId,
                            BranchId = br.BranchId,
                            MedicineId = inv.MedicineId,
                            AlertType = "LowStock",
                            Message = $"Available saleable stock is {effectiveAvailable} (minimum: {inv.ReorderLevel}).",
                            CreatedAt = now
                        };
                        db.PharmacyAlerts.Add(alert);
                        await db.SaveChangesAsync(ct);
                    }

                    var metadata = JsonSerializer.Serialize(new
                    {
                        medicineId = inv.MedicineId,
                        medicineName = inv.MedicineName,
                        availableQuantity = effectiveAvailable,
                        physicalAvailableQuantity = inv.AvailableStock,
                        expiredQuantity = expiredQty,
                        reorderLevel = inv.ReorderLevel,
                        pharmacyName = br.PharmacyName,
                        branchName = br.BranchName
                    });

                    await DispatchToBranchRecipientsAsync(
                        branchAdmins, adminSettings, branchPharmacists, pharmacistPrefs,
                        br.PharmacyId, br.PharmacyName, br.BranchId, br.BranchName,
                        type: "LowStock",
                        severity: "High",
                        refType: "Inventory",
                        refId: inv.Id,
                        dedupeKey: $"inv:low:{br.PharmacyId}:{br.BranchId}:{inv.MedicineId}:a{alert.Id}",
                        title: $"Low Stock: {inv.MedicineName}",
                        message: $"{inv.MedicineName} is low on stock at {br.BranchName} ({effectiveAvailable} remaining, minimum {inv.ReorderLevel}).",
                        emailSubject: $"PMS Alert: {inv.MedicineName} stock below minimum level",
                        metadataJson: metadata,
                        now: now,
                        ct: ct);
                }
                else
                {
                    foreach (var resolved in activeStockAlerts.Where(a => a.MedicineId == inv.MedicineId))
                    {
                        resolved.IsResolved = true;
                    }
                }
            }

            // 2. Batch Near-Expiry & ExpiredStock
            var defaultBranchWarningDays = Math.Clamp(branchSetting?.ExpiryAlertHorizonDays ?? 30, 1, 365);
            var maxWarningDays = branchAdmins
                .Select(a => adminSettings.TryGetValue(a.Id, out var s) ? Math.Clamp(s.ExpiryWarningDays, 1, 365) : defaultBranchWarningDays)
                .DefaultIfEmpty(defaultBranchWarningDays)
                .Max();
            var horizonLimit = today.AddDays(maxWarningDays);

            var batches = await db.MedicineBatches.AsNoTracking()
                .Where(b => b.Inventory.PharmacyId == br.PharmacyId && b.Inventory.BranchId == br.BranchId &&
                            b.RemainingQuantity > 0 && !b.IsQuarantined && !b.IsRecalled &&
                            b.ExpiryDate <= horizonLimit)
                .Select(b => new
                {
                    b.Id,
                    b.Inventory.MedicineId,
                    MedicineName = b.Inventory.Medicine.Name,
                    b.BatchNumber,
                    b.ExpiryDate,
                    b.RemainingQuantity
                })
                .ToListAsync(ct);

            var activeExpiryAlerts = await db.PharmacyAlerts
                .Where(a => a.PharmacyId == br.PharmacyId && a.BranchId == br.BranchId &&
                            !a.IsResolved && (a.AlertType == "NearExpiry" || a.AlertType == "ExpiredStock"))
                .ToListAsync(ct);

            var activeBatchIds = batches.Select(b => b.Id).ToHashSet();
            foreach (var depleted in activeExpiryAlerts.Where(a => a.MedicineBatchId.HasValue && !activeBatchIds.Contains(a.MedicineBatchId.Value)))
            {
                depleted.IsResolved = true;
            }

            foreach (var b in batches)
            {
                if (b.ExpiryDate.Year < 1900)
                    continue;
                var daysToExpiry = (b.ExpiryDate.Date - today).Days;
                if (b.ExpiryDate.Date < today)
                {
                    foreach (var oldNear in activeExpiryAlerts.Where(a => a.MedicineBatchId == b.Id && a.AlertType == "NearExpiry"))
                    {
                        oldNear.IsResolved = true;
                    }

                    var alert = activeExpiryAlerts.FirstOrDefault(a => a.MedicineBatchId == b.Id && a.AlertType == "ExpiredStock");
                    if (alert == null)
                    {
                        alert = new PharmacyAlert
                        {
                            PharmacyId = br.PharmacyId,
                            BranchId = br.BranchId,
                            MedicineId = b.MedicineId,
                            MedicineBatchId = b.Id,
                            AlertType = "ExpiredStock",
                            Message = $"Batch {b.BatchNumber} expired on {b.ExpiryDate:yyyy-MM-dd} ({b.RemainingQuantity} units remaining).",
                            CreatedAt = now
                        };
                        db.PharmacyAlerts.Add(alert);
                        await db.SaveChangesAsync(ct);
                    }

                    var metadata = JsonSerializer.Serialize(new
                    {
                        medicineId = b.MedicineId,
                        medicineName = b.MedicineName,
                        batchNumber = b.BatchNumber,
                        availableQuantity = b.RemainingQuantity,
                        expiryDate = b.ExpiryDate.ToString("yyyy-MM-dd"),
                        daysToExpiry,
                        pharmacyName = br.PharmacyName,
                        branchName = br.BranchName
                    });

                    await DispatchToBranchRecipientsAsync(
                        branchAdmins, adminSettings, branchPharmacists, pharmacistPrefs,
                        br.PharmacyId, br.PharmacyName, br.BranchId, br.BranchName,
                        type: "ExpiredStock",
                        severity: "Critical",
                        refType: "InventoryBatch",
                        refId: b.Id,
                        dedupeKey: $"inv:exp:{br.PharmacyId}:{br.BranchId}:{b.Id}:a{alert.Id}",
                        title: $"Medicine Expired: {b.MedicineName}",
                        message: $"{b.MedicineName} batch {b.BatchNumber} expired on {b.ExpiryDate:yyyy-MM-dd} with {b.RemainingQuantity} units remaining at {br.BranchName}.",
                        emailSubject: $"Critical Alert: {b.MedicineName} batch {b.BatchNumber} has expired",
                        metadataJson: metadata,
                        now: now,
                        ct: ct);
                }
                else
                {
                    var alert = activeExpiryAlerts.FirstOrDefault(a => a.MedicineBatchId == b.Id && a.AlertType == "NearExpiry");
                    if (alert == null)
                    {
                        alert = new PharmacyAlert
                        {
                            PharmacyId = br.PharmacyId,
                            BranchId = br.BranchId,
                            MedicineId = b.MedicineId,
                            MedicineBatchId = b.Id,
                            AlertType = "NearExpiry",
                            Message = $"Batch {b.BatchNumber} expires on {b.ExpiryDate:yyyy-MM-dd}.",
                            CreatedAt = now
                        };
                        db.PharmacyAlerts.Add(alert);
                        await db.SaveChangesAsync(ct);
                    }

                    var metadata = JsonSerializer.Serialize(new
                    {
                        medicineId = b.MedicineId,
                        medicineName = b.MedicineName,
                        batchNumber = b.BatchNumber,
                        availableQuantity = b.RemainingQuantity,
                        expiryDate = b.ExpiryDate.ToString("yyyy-MM-dd"),
                        daysToExpiry,
                        pharmacyName = br.PharmacyName,
                        branchName = br.BranchName
                    });

                    var expDateOnly = DateOnly.FromDateTime(b.ExpiryDate.Date);
                    var todayDateOnly = DateOnly.FromDateTime(today);
                    var threshold = expiryService.ClassifyAlertThreshold(expDateOnly, todayDateOnly, maxWarningDays);
                    var thresholdKey = threshold?.ThresholdKey ?? "30d";
                    var severity = threshold?.Severity ?? "Normal";
                    var title = daysToExpiry == 0
                        ? $"Medicine Expires Today: {b.MedicineName}"
                        : daysToExpiry <= 7
                            ? $"Urgent Expiry ({daysToExpiry}d): {b.MedicineName}"
                            : "Medicine Approaching Expiry";

                    var eligibleAdmins = branchAdmins.Where(a =>
                    {
                        var warnDays = adminSettings.TryGetValue(a.Id, out var s)
                            ? Math.Clamp(s.ExpiryWarningDays, 1, 365)
                            : defaultBranchWarningDays;
                        return daysToExpiry <= warnDays;
                    }).ToList();

                    var eligiblePharmacists = daysToExpiry <= maxWarningDays
                        ? branchPharmacists
                        : new List<User>();

                    if (eligibleAdmins.Count > 0 || eligiblePharmacists.Count > 0)
                    {
                        await DispatchToBranchRecipientsAsync(
                            eligibleAdmins, adminSettings, eligiblePharmacists, pharmacistPrefs,
                            br.PharmacyId, br.PharmacyName, br.BranchId, br.BranchName,
                            type: "NearExpiry",
                            severity: severity,
                            refType: "InventoryBatch",
                            refId: b.Id,
                            dedupeKey: $"inv:nearexp:{thresholdKey}:{br.PharmacyId}:{br.BranchId}:{b.Id}:{b.ExpiryDate:yyyyMMdd}",
                            title: title,
                            message: daysToExpiry == 0
                                ? $"{b.MedicineName} batch {b.BatchNumber} expires TODAY ({b.ExpiryDate:yyyy-MM-dd}) at {br.BranchName}."
                                : $"{b.MedicineName} batch {b.BatchNumber} expires in {daysToExpiry} day(s) ({b.ExpiryDate:yyyy-MM-dd}) at {br.BranchName}.",
                            emailSubject: daysToExpiry == 0
                                ? $"High Alert: {b.MedicineName} batch {b.BatchNumber} expires today"
                                : $"Expiry Warning: {b.MedicineName} batch {b.BatchNumber} expires in {daysToExpiry} day(s)",
                            metadataJson: metadata,
                            now: now,
                            ct: ct);
                    }
                }
            }

            // 3. Overdue Purchase Orders
            var overduePos = await db.PurchaseOrders.AsNoTracking()
                .Where(po => po.PharmacyId == br.PharmacyId && po.BranchId == br.BranchId &&
                             po.ExpectedDate.HasValue && po.ExpectedDate.Value.Year >= 1900 && po.ExpectedDate.Value.Date < today &&
                             po.Status != "Received" && po.Status != "Cancelled")
                .Select(po => new { po.Id, po.OrderNumber, po.ExpectedDate })
                .ToListAsync(ct);

            foreach (var po in overduePos)
            {
                var metadata = JsonSerializer.Serialize(new
                {
                    orderNumber = po.OrderNumber,
                    expectedDeliveryDate = po.ExpectedDate?.ToString("yyyy-MM-dd"),
                    pharmacyName = br.PharmacyName,
                    branchName = br.BranchName
                });

                await DispatchToAdminsAsync(
                    branchAdmins, adminSettings, br.PharmacyId, br.PharmacyName, br.BranchId, br.BranchName,
                    type: "PurchaseOrder",
                    severity: "High",
                    refType: "PurchaseOrder",
                    refId: po.Id,
                    dedupeKey: $"po:overdue:{po.Id}",
                    title: $"Purchase Order Overdue: {po.OrderNumber}",
                    message: $"Purchase Order {po.OrderNumber} expected delivery date ({po.ExpectedDate:yyyy-MM-dd}) has passed at {br.BranchName}.",
                    emailSubject: $"Purchase Order {po.OrderNumber} - Delivery Overdue",
                    metadataJson: metadata,
                    now: now,
                    ct: ct);
            }
        }

        await db.SaveChangesAsync(ct);
    }

    public async Task NotifyPurchaseOrderEventAsync(int purchaseOrderId, string eventStatus, CancellationToken ct = default)
    {
        var po = await db.PurchaseOrders.AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == purchaseOrderId, ct);
        if (po == null) return;

        var pharmacyName = await db.Pharmacies.AsNoTracking().Where(p => p.Id == po.PharmacyId).Select(p => p.Name).FirstOrDefaultAsync(ct) ?? "Pharmacy";
        var branchName = await db.Branches.AsNoTracking().Where(b => b.Id == po.BranchId).Select(b => b.Name).FirstOrDefaultAsync(ct) ?? "Branch";

        var admins = await db.Users.AsNoTracking()
            .Where(u => u.Role == "PharmacyAdmin" && u.IsActive && u.AccountStatus == "Active" &&
                        u.PharmacyId == po.PharmacyId && (!u.BranchId.HasValue || u.BranchId.Value == po.BranchId))
            .ToListAsync(ct);
        if (admins.Count == 0) return;

        var adminIds = admins.Select(a => a.Id).ToList();
        var adminSettings = await db.AdminNotificationSettings.AsNoTracking()
            .Where(s => adminIds.Contains(s.AdminId))
            .ToDictionaryAsync(s => s.AdminId, ct);

        var normalized = eventStatus.Trim();
        var msg = normalized.ToLowerInvariant() switch
        {
            "created" => $"A new purchase order ({po.OrderNumber}) has been created at {branchName}.",
            "approved" => $"Purchase order {po.OrderNumber} has been approved at {branchName}.",
            "received" => $"Medicines for purchase order {po.OrderNumber} have been received at {branchName}.",
            "cancelled" => $"Purchase order {po.OrderNumber} has been cancelled at {branchName}.",
            _ => $"Purchase order {po.OrderNumber} status changed to {normalized} at {branchName}."
        };

        var metadata = JsonSerializer.Serialize(new { orderNumber = po.OrderNumber, status = normalized, pharmacyName, branchName });

        await DispatchToAdminsAsync(
            admins, adminSettings, po.PharmacyId, pharmacyName, po.BranchId, branchName,
            type: "PurchaseOrder",
            severity: normalized.Equals("Cancelled", StringComparison.OrdinalIgnoreCase) ? "High" : "Normal",
            refType: "PurchaseOrder",
            refId: po.Id,
            dedupeKey: $"po:{normalized.ToLowerInvariant()}:{po.Id}",
            title: $"Purchase Order {normalized}: {po.OrderNumber}",
            message: msg,
            emailSubject: $"Purchase Order {po.OrderNumber} - {normalized}",
            metadataJson: metadata,
            now: DateTime.UtcNow,
            ct: ct);

        await db.SaveChangesAsync(ct);
    }

    public async Task NotifyStockTransferEventAsync(int transferId, string eventStatus, CancellationToken ct = default)
    {
        var st = await db.StockTransfers.AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == transferId, ct);
        if (st == null) return;

        var pharmacyName = await db.Pharmacies.AsNoTracking().Where(p => p.Id == st.PharmacyId).Select(p => p.Name).FirstOrDefaultAsync(ct) ?? "Pharmacy";
        var branchName = await db.Branches.AsNoTracking().Where(b => b.Id == st.FromBranchId).Select(b => b.Name).FirstOrDefaultAsync(ct) ?? "Branch";

        var admins = await db.Users.AsNoTracking()
            .Where(u => u.Role == "PharmacyAdmin" && u.IsActive && u.AccountStatus == "Active" &&
                        u.PharmacyId == st.PharmacyId &&
                        (!u.BranchId.HasValue || u.BranchId.Value == st.FromBranchId || u.BranchId.Value == st.ToBranchId))
            .ToListAsync(ct);
        if (admins.Count == 0) return;

        var adminIds = admins.Select(a => a.Id).ToList();
        var adminSettings = await db.AdminNotificationSettings.AsNoTracking()
            .Where(s => adminIds.Contains(s.AdminId))
            .ToDictionaryAsync(s => s.AdminId, ct);

        var normalized = eventStatus.Trim();
        var refCode = $"ST-{st.Id}";
        var msg = normalized.ToLowerInvariant() switch
        {
            "requested" => $"New stock transfer request ({refCode}) received.",
            "approved" => $"Stock transfer {refCode} has been approved.",
            "dispatched" => $"Medicines dispatched to destination branch ({refCode}).",
            "completed" or "received" => $"Medicines received by destination branch ({refCode}).",
            "rejected" => $"Stock transfer request {refCode} rejected.",
            _ => $"Stock transfer {refCode} status updated to {normalized}."
        };

        var metadata = JsonSerializer.Serialize(new { transferNumber = refCode, status = normalized, pharmacyName, branchName });

        await DispatchToAdminsAsync(
            admins, adminSettings, st.PharmacyId, pharmacyName, st.FromBranchId, branchName,
            type: "StockTransfer",
            severity: normalized.Equals("Rejected", StringComparison.OrdinalIgnoreCase) ? "High" : "Normal",
            refType: "StockTransfer",
            refId: st.Id,
            dedupeKey: $"st:{normalized.ToLowerInvariant()}:{st.Id}",
            title: $"Stock Transfer {normalized}: {refCode}",
            message: msg,
            emailSubject: $"Stock Transfer {refCode} - {normalized}",
            metadataJson: metadata,
            now: DateTime.UtcNow,
            ct: ct);

        await db.SaveChangesAsync(ct);
    }

    public async Task<int> QueueTestEmailAsync(User admin, CancellationToken ct)
    {
        var pharmacyName = admin.PharmacyId.HasValue
            ? await db.Pharmacies.AsNoTracking().Where(p => p.Id == admin.PharmacyId.Value).Select(p => p.Name).FirstOrDefaultAsync(ct) ?? "PMS Pharmacy"
            : "PMS Pharmacy";

        var html = BuildHtmlEmail(
            pharmacyName,
            "Notifications Test Email",
            "Normal",
            $"Hello {admin.Name ?? "Admin"}, this is a controlled test email confirming automated notification delivery is active for {pharmacyName}.",
            null);

        var outbox = new NotificationEmailOutbox
        {
            DeduplicationKey = $"test:{admin.Id}:{Guid.NewGuid():N}",
            RecipientUserId = admin.Id,
            RecipientEmail = admin.Email!,
            PharmacyId = admin.PharmacyId ?? 0,
            BranchId = admin.BranchId,
            NotificationType = "TestEmail",
            Severity = "Normal",
            Subject = $"{pharmacyName} - Test Notification Email",
            HtmlBody = html,
            Status = NotificationEmailOutbox.StatusPending,
            NextAttemptAt = DateTime.UtcNow,
            CreatedAt = DateTime.UtcNow
        };
        db.NotificationEmailOutboxes.Add(outbox);
        await db.SaveChangesAsync(ct);
        return outbox.Id;
    }

    public async Task<bool> TryDeliverEmailOutboxAsync(int outboxId, CancellationToken ct)
    {
        var outbox = await db.NotificationEmailOutboxes.SingleOrDefaultAsync(x => x.Id == outboxId, ct);
        if (outbox == null || outbox.Status == NotificationEmailOutbox.StatusSent)
            return true;
        if (outbox.Status == NotificationEmailOutbox.StatusDeadLetter || outbox.AttemptCount >= MaxEmailAttempts)
            return false;

        try
        {
            var recipientName = await db.Users.AsNoTracking()
                .Where(u => u.Id == outbox.RecipientUserId)
                .Select(u => u.Name)
                .FirstOrDefaultAsync(ct) ?? "Pharmacy Staff";

            await emailService.SendHtmlEmailAsync(outbox.RecipientEmail, recipientName, outbox.Subject, outbox.HtmlBody);
            outbox.Status = NotificationEmailOutbox.StatusSent;
            outbox.SentAt = DateTime.UtcNow;
            outbox.AttemptCount += 1;
            outbox.LastError = null;
            await db.SaveChangesAsync(ct);
            return true;
        }
        catch (Exception ex) when (!(ex is OperationCanceledException && ct.IsCancellationRequested))
        {
            outbox.AttemptCount += 1;
            outbox.LastError = ex.Message.Length > 500 ? ex.Message[..500] : ex.Message;
            if (outbox.AttemptCount >= MaxEmailAttempts)
            {
                outbox.Status = NotificationEmailOutbox.StatusDeadLetter;
            }
            else
            {
                var delayMinutes = Math.Min(60, (int)Math.Pow(2, outbox.AttemptCount - 1));
                outbox.NextAttemptAt = DateTime.UtcNow.AddMinutes(delayMinutes);
            }
            await db.SaveChangesAsync(ct);
            logger.LogWarning("Deferred admin notification email {OutboxId} (attempt {Attempt}/{Max}).",
                outbox.Id, outbox.AttemptCount, MaxEmailAttempts);
            return false;
        }
    }

    private async Task DispatchToBranchRecipientsAsync(
        List<User> admins,
        Dictionary<int, AdminNotificationSetting> adminSettingsMap,
        List<User> pharmacists,
        Dictionary<int, PharmacistNotificationPreference> pharmacistPrefsMap,
        int pharmacyId,
        string pharmacyName,
        int branchId,
        string branchName,
        string type,
        string severity,
        string refType,
        int refId,
        string dedupeKey,
        string title,
        string message,
        string emailSubject,
        string metadataJson,
        DateTime now,
        CancellationToken ct)
    {
        if (admins.Count > 0)
        {
            await DispatchToUsersAsync(
                admins,
                userId =>
                {
                    adminSettingsMap.TryGetValue(userId, out var pref);
                    return IsEnabled(pref, type);
                },
                pharmacyId, pharmacyName, branchId, branchName,
                type, severity, refType, refId, dedupeKey,
                title, message, emailSubject, metadataJson, now, ct);
        }

        if (pharmacists.Count > 0)
        {
            await DispatchToUsersAsync(
                pharmacists,
                userId =>
                {
                    pharmacistPrefsMap.TryGetValue(userId, out var pref);
                    return IsPharmacistEnabled(pref, type);
                },
                pharmacyId, pharmacyName, branchId, branchName,
                type, severity, refType, refId, dedupeKey,
                title, message, emailSubject, metadataJson, now, ct);
        }
    }

    private Task DispatchToAdminsAsync(
        List<User> admins,
        Dictionary<int, AdminNotificationSetting> settingsMap,
        int pharmacyId,
        string pharmacyName,
        int branchId,
        string branchName,
        string type,
        string severity,
        string refType,
        int refId,
        string dedupeKey,
        string title,
        string message,
        string emailSubject,
        string metadataJson,
        DateTime now,
        CancellationToken ct) =>
        DispatchToUsersAsync(
            admins,
            userId =>
            {
                settingsMap.TryGetValue(userId, out var pref);
                return IsEnabled(pref, type);
            },
            pharmacyId, pharmacyName, branchId, branchName,
            type, severity, refType, refId, dedupeKey,
            title, message, emailSubject, metadataJson, now, ct);

    private async Task DispatchToUsersAsync(
        List<User> recipients,
        Func<int, (bool InApp, bool Email)> getChannelFlags,
        int pharmacyId,
        string pharmacyName,
        int branchId,
        string branchName,
        string type,
        string severity,
        string refType,
        int refId,
        string dedupeKey,
        string title,
        string message,
        string emailSubject,
        string metadataJson,
        DateTime now,
        CancellationToken ct)
    {
        foreach (var recipient in recipients)
        {
            var (inAppEnabled, emailEnabled) = getChannelFlags(recipient.Id);

            if (inAppEnabled)
            {
                var exists = await db.PharmacyNotifications.AsNoTracking()
                    .AnyAsync(n => n.DeduplicationKey == dedupeKey && n.UserId == recipient.Id, ct);
                if (!exists)
                {
                    db.PharmacyNotifications.Add(new PharmacyNotification
                    {
                        Title = title,
                        Message = message,
                        RecipientType = "User",
                        RecipientRole = recipient.Role,
                        PharmacyId = pharmacyId,
                        BranchId = branchId,
                        UserId = recipient.Id,
                        CreatedByUserId = 0,
                        SenderLabel = "System",
                        Category = type,
                        NotificationType = type,
                        Severity = severity,
                        ReferenceType = refType,
                        ReferenceId = refId,
                        DeduplicationKey = dedupeKey,
                        MetadataJson = metadataJson,
                        IsRead = false,
                        IsSent = true,
                        CreatedAt = now
                    });
                }
            }

            if (emailEnabled && !string.IsNullOrWhiteSpace(recipient.Email))
            {
                var emailDedupe = $"{dedupeKey}:u{recipient.Id}";
                var emailExists = await db.NotificationEmailOutboxes.AsNoTracking()
                    .AnyAsync(o => o.DeduplicationKey == emailDedupe, ct);
                if (!emailExists)
                {
                    var html = BuildHtmlEmail(pharmacyName, title, severity, message, branchName);
                    db.NotificationEmailOutboxes.Add(new NotificationEmailOutbox
                    {
                        DeduplicationKey = emailDedupe,
                        RecipientUserId = recipient.Id,
                        RecipientEmail = recipient.Email,
                        PharmacyId = pharmacyId,
                        BranchId = branchId,
                        NotificationType = type,
                        Severity = severity,
                        Subject = emailSubject,
                        HtmlBody = html,
                        Status = NotificationEmailOutbox.StatusPending,
                        NextAttemptAt = now,
                        CreatedAt = now
                    });
                }
            }
        }
    }

    private static (bool InApp, bool Email) IsPharmacistEnabled(PharmacistNotificationPreference? p, string type) =>
        type switch
        {
            "LowStock" or "OutOfStock" => ((p?.LowStock ?? true) && (p?.MedicineStock ?? true), (p?.LowStock ?? true) && (p?.MedicineStock ?? true)),
            "NearExpiry" or "ExpiredStock" => (p?.ExpiryAlerts ?? true, p?.ExpiryAlerts ?? true),
            _ => (true, false)
        };

    private static (bool InApp, bool Email) IsEnabled(AdminNotificationSetting? s, string type) =>
        type switch
        {
            "LowStock" => (s?.LowStockInApp ?? true, s?.LowStockEmail ?? true),
            "OutOfStock" => (s?.OutOfStockInApp ?? true, s?.OutOfStockEmail ?? true),
            "NearExpiry" => (s?.NearExpiryInApp ?? true, s?.NearExpiryEmail ?? true),
            "ExpiredStock" => (s?.ExpiredStockInApp ?? true, s?.ExpiredStockEmail ?? true),
            "PurchaseOrder" => (s?.PurchaseOrderInApp ?? true, s?.PurchaseOrderEmail ?? true),
            "StockTransfer" => (s?.StockTransferInApp ?? true, s?.StockTransferEmail ?? true),
            _ => (true, false)
        };

    private static string BuildHtmlEmail(string pharmacyName, string title, string severity, string message, string? branchName)
    {
        var safePharmacy = WebUtility.HtmlEncode(pharmacyName);
        var safeTitle = WebUtility.HtmlEncode(title);
        var safeSeverity = WebUtility.HtmlEncode(severity);
        var safeMessage = WebUtility.HtmlEncode(message);
        var safeBranch = WebUtility.HtmlEncode(branchName ?? "All Branches");
        var badgeColor = severity == "Critical" ? "#dc2626" : severity == "High" ? "#d97706" : "#0f766e";

        return $$"""
            <!DOCTYPE html>
            <html lang="en">
            <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
            <body style="margin:0;padding:24px;background-color:#f3f4f6;font-family:Arial,sans-serif;color:#111827;">
                <div style="max-width:600px;margin:0 auto;padding:28px;background-color:#ffffff;border-radius:10px;border:1px solid #e5e7eb;">
                    <div style="margin-bottom:14px;">
                        <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:{{badgeColor}};color:#ffffff;font-size:12px;font-weight:bold;">{{safeSeverity}}</span>
                    </div>
                    <h2 style="margin:0 0 8px;color:#0f172a;">{{safeTitle}}</h2>
                    <p style="margin:0 0 16px;font-size:14px;color:#475569;"><strong>Pharmacy:</strong> {{safePharmacy}} &nbsp;|&nbsp; <strong>Branch:</strong> {{safeBranch}}</p>
                    <p style="margin:0 0 20px;line-height:1.6;font-size:15px;">{{safeMessage}}</p>
                    <p style="margin:0;font-size:12px;color:#64748b;">Automated alert from {{safePharmacy}} Pharmacy Management System.</p>
                </div>
            </body>
            </html>
            """;
    }
}
