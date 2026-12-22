using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Models;
using AuthDemo.Services.Interfaces;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Services;

public class PharmacyService : IPharmacyService
{
    private readonly AppDbContext _context;
    private readonly IPharmacyRealtimeNotifier _realtime;
    private readonly ILogger<PharmacyService> _logger;

    public PharmacyService(AppDbContext context, IPharmacyRealtimeNotifier realtime, ILogger<PharmacyService> logger)
    {
        _context = context; _realtime = realtime; _logger = logger;
    }

    // =====================================================
    // PHARMACY / BRANCH SCOPE
    // =====================================================

    private async Task<Branch> GetActiveBranchAsync(
        int pharmacyId,
        int branchId)
    {
        if (pharmacyId <= 0)
            throw new UnauthorizedAccessException(
                "A valid pharmacy assignment is required.");

        if (branchId <= 0)
            throw new UnauthorizedAccessException(
                "A valid branch selection is required.");

        var branch =
            await _context.Branches
                .AsNoTracking()
                .FirstOrDefaultAsync(x =>
                    x.Id == branchId &&
                    x.PharmacyId == pharmacyId &&
                    x.IsActive);

        if (branch == null)
        {
            throw new UnauthorizedAccessException(
                "The selected branch is inactive, invalid, or does not belong to the assigned pharmacy.");
        }

        return branch;
    }

    // =====================================================
    // DISPENSE PRESCRIPTION
    // =====================================================

    public async Task<string> DispensePrescriptionAsync(
        DispensePrescriptionDto dto,
        int pharmacyId,
        int branchId,
        int userId,
        string? idempotencyKey = null,
        string? correlationId = null)
    {
        // Retry only a confirmed, rolled-back concurrency failure. Never retry
        // an unknown commit result or a completed dispense operation.
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                return await DispensePrescriptionAttemptAsync(dto, pharmacyId, branchId, userId);
            }
            catch (DbUpdateConcurrencyException) when (attempt < 2)
            {
                // The failed attempt rolled back both stock and ledger entries.
                // Re-read prescription status, reservations and usable batches.
                _context.ChangeTracker.Clear();
            }
            catch (DbUpdateConcurrencyException exception)
            {
                throw new InvalidOperationException(
                    "Inventory is being updated by another operation. Please retry dispensing. This attempt did not deduct stock.", exception);
            }
        }
    }

    private async Task<string> DispensePrescriptionAttemptAsync(
        DispensePrescriptionDto dto,
        int pharmacyId,
        int branchId,
        int userId,
        string? idempotencyKey = null)
    {
        var correlationId = Guid.NewGuid().ToString("N")[..12];
        var scopedBranch =
            await GetActiveBranchAsync(
                pharmacyId,
                branchId);

        if (dto.Medicines == null ||
            dto.Medicines.Count == 0)
        {
            throw new PharmacyOperationException(
                400, "INVALID_DISPENSE_REQUEST", "At least one medicine is required.", "dispense", dto.PrescriptionId);
        }

        if (dto.Medicines.Any(x =>
                x.Quantity <= 0))
        {
            throw new PharmacyOperationException(
                422, "INVALID_DISPENSE_QUANTITY", "Dispense quantity must be greater than zero.", "dispense", dto.PrescriptionId);
        }

        var duplicateItems =
            dto.Medicines
                .GroupBy(x =>
                    x.PrescriptionItemId)
                .Where(x =>
                    x.Count() > 1)
                .Select(x =>
                    x.Key)
                .ToList();

        if (duplicateItems.Count > 0)
        {
            throw new PharmacyOperationException(
                400, "DUPLICATE_PRESCRIPTION_ITEMS", "Duplicate prescription items are not allowed.", "dispense", dto.PrescriptionId);
        }

        var normalizedKey = string.IsNullOrWhiteSpace(idempotencyKey) ? null : idempotencyKey.Trim();
        if (normalizedKey != null && normalizedKey.Length > 100)
            throw new PharmacyOperationException(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key must be at most 100 characters.", "dispense", dto.PrescriptionId);

        var canonicalRequestHash = ComputeHash(
            $"{dto.PrescriptionId}:" +
            string.Join(",", dto.Medicines.OrderBy(m => m.PrescriptionItemId).Select(m => $"{m.PrescriptionItemId}={m.Quantity}")));

        if (normalizedKey != null)
        {
            var existingIdem = await _context.PharmacyOperationIdempotencies.AsNoTracking()
                .FirstOrDefaultAsync(x =>
                    x.Operation == "dispense" && x.PharmacyId == pharmacyId && x.BranchId == branchId &&
                    x.UserId == userId && x.IdempotencyKey == normalizedKey);
            if (existingIdem != null)
            {
                if (!string.Equals(existingIdem.RequestHash, canonicalRequestHash, StringComparison.Ordinal))
                    throw new PharmacyOperationException(409, "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with different dispensing parameters.", "dispense", dto.PrescriptionId);
                return "Medicines dispensed successfully.";
            }
        }

        const int maxAttempts = 3;
        for (int attempt = 1; attempt <= maxAttempts; attempt++)
        {
            await using var transaction = await _context.Database.BeginTransactionAsync();
            try
            {
                if (normalizedKey != null)
                {
                    var existingInTx = await _context.PharmacyOperationIdempotencies.AsNoTracking()
                        .FirstOrDefaultAsync(x =>
                            x.Operation == "dispense" && x.PharmacyId == pharmacyId && x.BranchId == branchId &&
                            x.UserId == userId && x.IdempotencyKey == normalizedKey);
                    if (existingInTx != null)
                    {
                        if (!string.Equals(existingInTx.RequestHash, canonicalRequestHash, StringComparison.Ordinal))
                            throw new PharmacyOperationException(409, "IDEMPOTENCY_KEY_REUSED",
                                "Idempotency-Key was already used with different dispensing parameters.", "dispense", dto.PrescriptionId);
                        await transaction.CommitAsync();
                        return "Medicines dispensed successfully.";
                    }
                }

                var prescription =
                    await _context.Prescriptions
                        .Include(x => x.Medicines)
                        .ThenInclude(x => x.Medicine)
                        .FirstOrDefaultAsync(x =>
                            x.Id == dto.PrescriptionId &&
                            x.PharmacyId == pharmacyId &&
                            x.BranchId == branchId);

                if (prescription == null)
                {
                    throw new PharmacyOperationException(404, "PRESCRIPTION_NOT_FOUND",
                        "Prescription not found.", "dispense", dto.PrescriptionId);
                }

                if (prescription.ValidUntil.HasValue && prescription.ValidUntil.Value.Date < DateTime.UtcNow.Date)
                    throw new PharmacyOperationException(409, "PRESCRIPTION_EXPIRED",
                        "Prescription has expired and cannot be dispensed.", "dispense", dto.PrescriptionId);

                if (prescription.Status == Prescription.StatusDispensed)
                {
                    throw new PharmacyOperationException(409, "PRESCRIPTION_ALREADY_DISPENSED",
                        "Prescription already dispensed.", "dispense", dto.PrescriptionId);
                }

                if (prescription.Status == Prescription.StatusCancelled)
                {
                    throw new PharmacyOperationException(409, "PRESCRIPTION_CANCELLED",
                        "Cancelled prescription cannot be dispensed.", "dispense", dto.PrescriptionId);
                }

                foreach (var item in dto.Medicines)
                {
                    var prescriptionItem =
                        prescription.Medicines.FirstOrDefault(x => x.Id == item.PrescriptionItemId);

                    if (prescriptionItem == null)
                        throw new PharmacyOperationException(404, "PRESCRIPTION_ITEM_NOT_FOUND",
                            "Prescription item not found.", "dispense", dto.PrescriptionId);

                    if (prescriptionItem.Status == "Dispensed")
                        throw new PharmacyOperationException(409, "PRESCRIPTION_ALREADY_DISPENSED",
                            $"{prescriptionItem.Medicine.Name} has already been dispensed.", "dispense", dto.PrescriptionId);

                    var remainingPrescribed = prescriptionItem.Quantity - prescriptionItem.DispensedQuantity;
                    if (item.Quantity > remainingPrescribed)
                        throw new PharmacyOperationException(422, "DISPENSE_QUANTITY_EXCEEDED",
                            $"Dispense quantity cannot exceed remaining prescribed quantity ({remainingPrescribed}) for {prescriptionItem.Medicine.Name}.",
                            "dispense", dto.PrescriptionId);

                    var inventory =
                        await _context.Inventories.FirstOrDefaultAsync(x =>
                            x.PharmacyId == pharmacyId &&
                            x.BranchId == branchId &&
                            x.MedicineId == prescriptionItem.MedicineId);

                    if (inventory == null)
                        throw new PharmacyOperationException(409, "INVENTORY_NOT_FOUND",
                            $"Inventory not found for Medicine Id {prescriptionItem.MedicineId}.", "dispense", dto.PrescriptionId);

                    var reservedForItem = Math.Min(prescriptionItem.ReservedQuantity, item.Quantity);
                    if (reservedForItem > 0)
                    {
                        inventory.ReservedStock = Math.Max(0, inventory.ReservedStock - reservedForItem);
                        inventory.AvailableStock += reservedForItem;
                        prescriptionItem.ReservedQuantity -= reservedForItem;
                    }

                    if (inventory.AvailableStock < item.Quantity)
                        throw new PharmacyOperationException(409, "INSUFFICIENT_AVAILABLE_STOCK",
                            $"Insufficient available stock for {prescriptionItem.Medicine.Name}.", "dispense", dto.PrescriptionId);

                    var today = DateTime.UtcNow.Date;

                    var batches =
                        await _context.MedicineBatches
                            .Where(x =>
                                x.InventoryId == inventory.Id &&
                                x.RemainingQuantity > 0 &&
                                !x.IsQuarantined &&
                                !x.IsRecalled &&
                                !x.Inventory.Medicine.IsRecalled &&
                                x.ExpiryDate >= today)
                            .OrderBy(x => x.ExpiryDate)
                            .ThenBy(x => x.Id)
                            .ToListAsync();

                    if (batches.Sum(x => x.RemainingQuantity) < item.Quantity)
                        throw new PharmacyOperationException(409, "INSUFFICIENT_USABLE_BATCH_STOCK",
                            $"Insufficient usable batch stock for {prescriptionItem.Medicine.Name}.", "dispense", dto.PrescriptionId);

                    var remainingToDispense = item.Quantity;
                    var runningBalance = inventory.CurrentStock;

                    foreach (var batch in batches)
                    {
                        if (remainingToDispense <= 0)
                            break;

                        var issued = Math.Min(batch.RemainingQuantity, remainingToDispense);
                        batch.RemainingQuantity -= issued;
                        remainingToDispense -= issued;
                        runningBalance -= issued;

                        _context.StockTransactions.Add(new StockTransaction
                        {
                            PharmacyId = pharmacyId,
                            BranchId = branchId,
                            MedicineId = prescriptionItem.MedicineId,
                            MedicineBatchId = batch.Id,
                            TransactionType = "Dispense",
                            Quantity = issued,
                            BalanceStock = runningBalance,
                            Remarks = $"Prescription #{prescription.Id}; Batch {batch.BatchNumber}",
                            ReferenceType = "Prescription",
                            ReferenceId = prescription.Id,
                            CreatedByUserId = userId,
                            TransactionDate = DateTime.UtcNow
                        });
                    }

                    inventory.AvailableStock -= item.Quantity;
                    inventory.CurrentStock -= item.Quantity;
                    inventory.LastUpdated = DateTime.UtcNow;

                    prescriptionItem.DispensedQuantity += item.Quantity;
                    prescriptionItem.Status = prescriptionItem.DispensedQuantity >= prescriptionItem.Quantity
                        ? "Dispensed" : "PartiallyDispensed";
                }

                prescription.Status =
                    prescription.Medicines.All(x => x.Status == "Dispensed")
                        ? Prescription.StatusDispensed
                        : Prescription.StatusPartiallyDispensed;

                if (normalizedKey != null)
                {
                    _context.PharmacyOperationIdempotencies.Add(new PharmacyOperationIdempotency
                    {
                        Operation = "dispense",
                        PharmacyId = pharmacyId,
                        BranchId = branchId,
                        UserId = userId,
                        TargetId = prescription.Id,
                        IdempotencyKey = normalizedKey,
                        RequestHash = canonicalRequestHash,
                        ResultJson = JsonSerializer.Serialize(new { prescriptionId = prescription.Id, status = prescription.Status }),
                        CreatedAt = DateTime.UtcNow
                    });
                }

                await _context.SaveChangesAsync();
                await transaction.CommitAsync();

                try
                {
                    await _realtime.PublishAsync(pharmacyId, branchId, "InventoryChanged", new { PrescriptionId = prescription.Id });
                    await _realtime.PublishAsync(pharmacyId, branchId, "PrescriptionUpdated", new { PrescriptionId = prescription.Id, prescription.Status });
                    await _realtime.PublishPharmacistDashboardChangedAsync(pharmacyId, branchId, new[] { "dispensing", "prescriptions", "inventory" });
                    await _realtime.PublishPrescriptionQueueChangedAsync(pharmacyId, branchId, "prescription", prescription.Id, prescription.Status);
                }
                catch (Exception rtEx)
                {
                    _logger.LogWarning(rtEx, "Post-commit realtime notification failed for PrescriptionId={PrescriptionId} CorrelationId={CorrelationId}",
                        prescription.Id, correlationId);
                }

                return "Medicines dispensed successfully.";
            }
            catch (DbUpdateConcurrencyException ex)
            {
                await transaction.RollbackAsync();
                await LogConcurrencyDiagnosticsAsync(ex, dto.PrescriptionId, pharmacyId, branchId, attempt, maxAttempts, correlationId);
                _context.ChangeTracker.Clear();

                if (attempt == maxAttempts)
                {
                    throw new PharmacyOperationException(
                        409,
                        "STOCK_CONCURRENCY_CONFLICT",
                        "Inventory was updated by another operation. Retry this saved prescription.",
                        "dispense",
                        dto.PrescriptionId,
                        retryable: true,
                        committed: false,
                        innerException: ex);
                }
            }
            catch
            {
                await transaction.RollbackAsync();
                throw;
            }
        }

        throw new PharmacyOperationException(
            409,
            "STOCK_CONCURRENCY_CONFLICT",
            "Inventory was updated by another operation. Retry this saved prescription.",
            "dispense",
            dto.PrescriptionId,
            retryable: true,
            committed: false);
    }

    private async Task LogConcurrencyDiagnosticsAsync(
        DbUpdateConcurrencyException ex,
        int prescriptionId,
        int pharmacyId,
        int branchId,
        int attempt,
        int maxAttempts,
        string? correlationId)
    {
        foreach (var entry in ex.Entries)
        {
            var entityType = entry.Metadata.ClrType.Name;
            var keyValues = string.Join(",", entry.Properties.Where(p => p.Metadata.IsPrimaryKey()).Select(p => $"{p.Metadata.Name}={p.CurrentValue}"));
            var origToken = entry.Property("RowVersion").OriginalValue;
            var currToken = entry.Property("RowVersion").CurrentValue;
            string dbTokenState = "unknown";

            try
            {
                if (entry.Entity is Inventory inv)
                {
                    var dbRow = await _context.Inventories.AsNoTracking()
                        .Where(x => x.Id == inv.Id)
                        .Select(x => (DateTime?)x.RowVersion)
                        .FirstOrDefaultAsync();
                    dbTokenState = dbRow.HasValue ? dbRow.Value.ToString("O") : "DELETED";
                }
                else if (entry.Entity is MedicineBatch batch)
                {
                    var dbRow = await _context.MedicineBatches.AsNoTracking()
                        .Where(x => x.Id == batch.Id)
                        .Select(x => (DateTime?)x.RowVersion)
                        .FirstOrDefaultAsync();
                    dbTokenState = dbRow.HasValue ? dbRow.Value.ToString("O") : "DELETED";
                }
            }
            catch
            {
                dbTokenState = "read_failed";
            }

            _logger.LogWarning(
                "Dispense concurrency conflict attempt={Attempt}/{MaxAttempts} correlationId={CorrelationId} pharmacy={PharmacyId} branch={BranchId} rx={PrescriptionId} entity={EntityType} key={Key} originalToken={OriginalToken} currentToken={CurrentToken} dbToken={DbToken}",
                attempt, maxAttempts, correlationId, pharmacyId, branchId, prescriptionId, entityType, keyValues, origToken, currToken, dbTokenState);
        }
    }

    private static string ComputeHash(string raw) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw)));

    // =====================================================
    // PENDING PRESCRIPTIONS
    // =====================================================

    public async Task<List<PendingPrescriptionDto>>
        GetPendingPrescriptionsAsync(
            int pharmacyId,
            int branchId)
    {
        var scopedBranch =
            await GetActiveBranchAsync(
                pharmacyId,
                branchId);

        return await _context.Prescriptions
            .AsNoTracking()
            .Include(x =>
                x.Patient)
            .Include(x =>
                x.Appointment)
            .ThenInclude(x =>
                x.Doctor)
            .Include(x =>
                x.Medicines)
            .Where(x =>
                x.PharmacyId == pharmacyId &&
                x.BranchId == branchId &&
                x.Status == Prescription.StatusPending)
            .OrderByDescending(x =>
                x.PrescriptionDate)
            .Select(x =>
                new PendingPrescriptionDto
                {
                    PrescriptionId =
                        x.Id,

                    AppointmentId =
                        x.AppointmentId,

                    PatientId =
                        x.PatientId,

                    PatientName =
                        x.Patient.Name,

                    PatientMobile =
                        x.Patient.Phone,

                    DoctorName =
                        x.Appointment.Doctor.Name,

                    PrescriptionDate =
                        x.PrescriptionDate,

                    TotalMedicines =
                        x.Medicines.Count,

                    Status =
                        x.Status
                })
            .ToListAsync();
    }

    // =====================================================
    // GET PRESCRIPTION DETAILS
    // =====================================================

    public async Task<PharmacyPrescriptionDto?>
        GetPrescriptionAsync(
            int prescriptionId,
            int pharmacyId,
            int branchId)
    {
        var scopedBranch =
            await GetActiveBranchAsync(
                pharmacyId,
                branchId);

        var prescription =
            await _context.Prescriptions
                .AsNoTracking()
                .Include(x =>
                    x.Patient)
                .Include(x =>
                    x.Doctor)
                .Include(x =>
                    x.Medicines)
                .ThenInclude(x =>
                    x.Medicine)
                .FirstOrDefaultAsync(x =>
                    x.Id ==
                    prescriptionId &&
                    x.PharmacyId == pharmacyId &&
                    x.BranchId ==
                    branchId);

        if (prescription == null)
            return null;

        var result =
            new PharmacyPrescriptionDto
            {
                PrescriptionId =
                    prescription.Id,

                PatientName =
                    prescription.Patient.Name,

                PatientMobile =
                    prescription.Patient.Phone,

                DoctorName =
                    prescription.Doctor.Name,

                Diagnosis =
                    prescription.Diagnosis,

                Instructions =
                    prescription.Instructions,

                PrescriptionDate =
                    prescription.PrescriptionDate,

                Status =
                    prescription.Status
            };

        foreach (var item in
                 prescription.Medicines)
        {
            var inventory =
                await _context.Inventories
                    .AsNoTracking()
                    .FirstOrDefaultAsync(x =>
                        x.MedicineId ==
                        item.MedicineId &&
                        x.BranchId ==
                        branchId);

            result.Medicines.Add(
                new PharmacyPrescriptionItemDto
                {
                    PrescriptionItemId =
                        item.Id,

                    MedicineId =
                        item.MedicineId,

                    MedicineName =
                        item.Medicine.Name,

                    Dosage =
                        item.Dosage,

                    Instructions =
                        item.Instructions,

                    Morning =
                        item.Morning,

                    Afternoon =
                        item.Afternoon,

                    Night =
                        item.Night,

                    Days =
                        item.Days,

                    Quantity =
                        item.Quantity,

                    AvailableStock =
                        inventory?.AvailableStock ??
                        0,

                    Status =
                        item.Status,

                    Notes =
                        item.Notes
                });
        }

        return result;
    }

    // =====================================================
    // GENERATE PHARMACY BILL
    // =====================================================

    public async Task<int> GenerateBillAsync(
        GeneratePharmacyBillDto dto,
        int pharmacyId,
        int branchId,
        string? idempotencyKey = null,
        int? userId = null)
    {
        var scopedBranch =
            await GetActiveBranchAsync(
                pharmacyId,
                branchId);

        if (dto.PrescriptionId <= 0)
        {
            throw new PharmacyOperationException(
                400, "INVALID_BILL_REQUEST", "A valid prescription is required.", "generate-bill", dto.PrescriptionId);
        }

        if (dto.Discount < 0)
        {
            throw new PharmacyOperationException(
                422, "INVALID_DISCOUNT", "Discount cannot be negative.", "generate-bill", dto.PrescriptionId);
        }

        var normalizedKey = string.IsNullOrWhiteSpace(idempotencyKey) ? null : idempotencyKey.Trim();
        if (normalizedKey != null && normalizedKey.Length > 100)
            throw new PharmacyOperationException(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key must be at most 100 characters.", "generate-bill", dto.PrescriptionId);

        var actorUserId = userId ?? 0;
        var canonicalHash = ComputeHash($"{dto.PrescriptionId}:{dto.Discount:0.00}");
        if (normalizedKey != null)
        {
            var existingIdem = await _context.PharmacyOperationIdempotencies.AsNoTracking()
                .FirstOrDefaultAsync(x =>
                    x.Operation == "generate-bill" && x.PharmacyId == pharmacyId && x.BranchId == branchId &&
                    x.UserId == actorUserId && x.IdempotencyKey == normalizedKey);
            if (existingIdem != null)
            {
                if (!string.Equals(existingIdem.RequestHash, canonicalHash, StringComparison.Ordinal))
                    throw new PharmacyOperationException(409, "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with different bill parameters.", "generate-bill", dto.PrescriptionId);
                using var doc = JsonDocument.Parse(existingIdem.ResultJson);
                return doc.RootElement.GetProperty("billId").GetInt32();
            }
        }

        await using var transaction =
            await _context.Database
                .BeginTransactionAsync();

        try
        {
            var existingActiveBillId = await _context.PharmacyBills.AsNoTracking()
                .Where(b => b.PharmacyId == pharmacyId && b.BranchId == branchId &&
                            b.PrescriptionId == dto.PrescriptionId && b.PaymentStatus != "Cancelled")
                .Select(b => (int?)b.Id)
                .FirstOrDefaultAsync();
            if (existingActiveBillId.HasValue)
            {
                if (normalizedKey != null)
                {
                    _context.PharmacyOperationIdempotencies.Add(new PharmacyOperationIdempotency
                    {
                        Operation = "generate-bill",
                        PharmacyId = pharmacyId,
                        BranchId = branchId,
                        UserId = actorUserId,
                        TargetId = dto.PrescriptionId,
                        IdempotencyKey = normalizedKey,
                        RequestHash = canonicalHash,
                        ResultJson = JsonSerializer.Serialize(new { billId = existingActiveBillId.Value }),
                        CreatedAt = DateTime.UtcNow
                    });
                    await _context.SaveChangesAsync();
                    await transaction.CommitAsync();
                }
                return existingActiveBillId.Value;
            }
            var prescription =
                await _context.Prescriptions
                    .Include(x =>
                        x.Medicines)
                    .ThenInclude(x =>
                        x.Medicine)
                    .FirstOrDefaultAsync(x =>
                        x.Id ==
                        dto.PrescriptionId &&
                        x.PharmacyId == pharmacyId &&
                        x.BranchId ==
                        branchId);

            if (prescription == null)
            {
                throw new Exception(
                    "Prescription not found.");
            }

            if (prescription.Status !=
                Prescription.StatusDispensed)
            {
                throw new Exception(
                    "Prescription must be fully dispensed before billing.");
            }

            // Prevent duplicate bill creation.
            var existingBillId =
                await _context.PharmacyBills
                    .AsNoTracking()
                    .Where(x =>
                        x.PrescriptionId ==
                        prescription.Id &&
                        x.BranchId ==
                        branchId &&
                        x.PaymentStatus !=
                        "Cancelled")
                    .Select(x =>
                        (int?)x.Id)
                    .FirstOrDefaultAsync();

            if (existingBillId.HasValue)
            {
                throw new Exception(
                    $"A bill already exists for this prescription. Bill Id: {existingBillId.Value}.");
            }

            decimal subTotal = 0m;
            decimal gstAmount = 0m;

            var bill =
                new PharmacyBill
                {
                    PharmacyId =
                        pharmacyId,

                    BranchId =
                        branchId,

                    PatientId =
                        prescription.PatientId,

                    PrescriptionId =
                        prescription.Id,

                    Discount =
                        dto.Discount,

                    PaymentStatus =
                        "Pending",

                    BillDate =
                        DateTime.UtcNow
                };

            foreach (var item in
                     prescription.Medicines)
            {
                var unitPrice =
                    item.Medicine.SellingPrice;

                if (unitPrice < 0)
                {
                    throw new Exception(
                        $"Invalid selling price for {item.Medicine.Name}.");
                }

                var total =
                    unitPrice *
                    item.Quantity;

                var gst =
                    total *
                    item.Medicine.GST /
                    100m;

                subTotal +=
                    total;

                gstAmount +=
                    gst;

                bill.BillItems.Add(
                    new PharmacyBillItem
                    {
                        MedicineId =
                            item.MedicineId,

                        MedicineName =
                            item.Medicine.Name,

                        Quantity =
                            item.Quantity,

                        Rate =
                            unitPrice,

                        GST =
                            gst,

                        Total =
                            total + gst
                    });
            }

            var beforeDiscount =
                subTotal +
                gstAmount;

            if (dto.Discount >
                beforeDiscount)
            {
                throw new Exception(
                    "Discount cannot exceed the bill amount.");
            }

            bill.SubTotal =
                subTotal;

            bill.GSTAmount =
                gstAmount;

            bill.GrandTotal =
                beforeDiscount -
                dto.Discount;

            _context.PharmacyBills.Add(
                bill);

            await _context.SaveChangesAsync();

            if (normalizedKey != null)
            {
                _context.PharmacyOperationIdempotencies.Add(new PharmacyOperationIdempotency
                {
                    Operation = "generate-bill",
                    PharmacyId = pharmacyId,
                    BranchId = branchId,
                    UserId = actorUserId,
                    TargetId = dto.PrescriptionId,
                    IdempotencyKey = normalizedKey,
                    RequestHash = canonicalHash,
                    ResultJson = JsonSerializer.Serialize(new { billId = bill.Id }),
                    CreatedAt = DateTime.UtcNow
                });
                await _context.SaveChangesAsync();
            }

            await transaction.CommitAsync();

            return bill.Id;
        }
        catch (DbUpdateConcurrencyException ex)
        {
            await transaction.RollbackAsync();
            throw new InvalidOperationException("The bill changed while it was being generated. Reload the prescription and retry billing.");
            throw new PharmacyOperationException(
                409,
                "BILL_CONCURRENCY_CONFLICT",
                "Bill state changed while generating the bill. Refresh and retry.",
                "generate-bill",
                dto.PrescriptionId,
                retryable: true,
                committed: false,
                innerException: ex);
        }
        catch
        {
            await transaction.RollbackAsync();
            throw;
        }
    }

    // =====================================================
    // PAY PHARMACY BILL
    // =====================================================

    public async Task<string> PayBillAsync(
        PayPharmacyBillDto dto,
        int pharmacyId,
        int branchId)
    {
        var scopedBranch =
            await GetActiveBranchAsync(
                pharmacyId,
                branchId);

        if (dto.BillId <= 0)
        {
            throw new Exception(
                "A valid BillId is required.");
        }

        if (dto.PaidAmount <= 0)
        {
            throw new Exception(
                "Paid amount must be greater than zero.");
        }

        if (string.IsNullOrWhiteSpace(
                dto.PaymentMode))
        {
            throw new Exception(
                "Payment mode is required.");
        }

        await using var transaction =
            await _context.Database
                .BeginTransactionAsync();

        try
        {
            var bill =
                await _context.PharmacyBills
                    .FirstOrDefaultAsync(x =>
                        x.Id ==
                        dto.BillId &&
                        x.BranchId ==
                        branchId);

            if (bill == null)
            {
                throw new Exception(
                    "Bill not found.");
            }

            if (bill.PaymentStatus ==
                "Paid")
            {
                throw new Exception(
                    "Bill already paid.");
            }

            if (bill.PaymentStatus ==
                "Cancelled")
            {
                throw new Exception(
                    "Cancelled bill cannot be paid.");
            }

            if (bill.PaymentStatus ==
                    "Refunded" ||
                bill.PaymentStatus ==
                    "PartiallyRefunded")
            {
                throw new Exception(
                    "Refunded bill cannot be paid again.");
            }

            if (dto.PaidAmount !=
                bill.GrandTotal)
            {
                throw new Exception(
                    "Paid amount must equal the bill total.");
            }

            var existingPaidPayment =
                await _context.PharmacyPayments
                    .AsNoTracking()
                    .AnyAsync(x =>
                        x.PharmacyBillId ==
                        bill.Id &&
                        x.BranchId ==
                        branchId &&
                        x.Status ==
                        "Paid");

            if (existingPaidPayment)
            {
                throw new Exception(
                    "A successful payment already exists for this bill.");
            }

            _context.PharmacyPayments.Add(
                new PharmacyPayment
                {
                    PharmacyId =
                        pharmacyId,

                    BranchId =
                        branchId,

                    PharmacyBillId =
                        bill.Id,

                    PaymentMode =
                        dto.PaymentMode.Trim(),

                    TransactionId =
                        dto.TransactionId?.Trim(),

                    PaidAmount =
                        dto.PaidAmount,

                    Status =
                        "Paid",

                    PaymentDate =
                        DateTime.UtcNow
                });

            bill.PaymentStatus =
                "Paid";

            await _context.SaveChangesAsync();

            await transaction.CommitAsync();

            return
                "Payment completed successfully.";
        }
        catch (DbUpdateConcurrencyException ex)
        {
            await transaction.RollbackAsync();
            throw new InvalidOperationException("The bill or payment changed while recording payment. Refresh the bill and check its payment status before trying again.");
            throw new PharmacyOperationException(
                409,
                "PAYMENT_CONCURRENCY_CONFLICT",
                "Bill payment state changed concurrently. Refresh bill status and retry.",
                "payment",
                null,
                retryable: true,
                committed: false,
                innerException: ex);
        }
        catch
        {
            await transaction.RollbackAsync();
            throw;
        }
    }

    // =====================================================
    // GET PHARMACY INVOICE
    // =====================================================

    public async Task<PharmacyInvoiceDto?>
        GetInvoiceAsync(
            int billId,
            int pharmacyId,
            int branchId)
    {
        var scopedBranch =
            await GetActiveBranchAsync(
                pharmacyId,
                branchId);

        return await _context.PharmacyBills
            .AsNoTracking()
            .Where(x =>
                x.Id ==
                billId &&
                x.BranchId ==
                branchId)
            .Select(x =>
                new PharmacyInvoiceDto
                {
                    BillId =
                        x.Id,

                    InvoiceNumber =
                        $"PH-{x.Id:D6}",

                    BillDate =
                        x.BillDate,

                    PatientName =
                        x.Prescription!.Patient.Name,

                    DoctorName =
                        x.Prescription.Doctor.Name ??
                        string.Empty,

                    PaymentStatus =
                        x.PaymentStatus,

                    SubTotal =
                        x.SubTotal,

                    GST =
                        x.GSTAmount,

                    Discount =
                        x.Discount,

                    GrandTotal =
                        x.GrandTotal,

                    Medicines =
                        x.BillItems
                            .Select(i =>
                                new PharmacyInvoiceItemDto
                                {
                                    MedicineName =
                                        i.MedicineName,

                                    Quantity =
                                        i.Quantity,

                                    Rate =
                                        i.Rate,

                                    GST =
                                        i.GST,

                                    Total =
                                        i.Total
                                })
                            .ToList()
                })
            .FirstOrDefaultAsync();
    }

    // =====================================================
    // GET DAILY SALES REPORT
    // =====================================================

    public async Task<DailySalesReportDto>
        GetDailySalesReportAsync(
            DateTime date,
            int pharmacyId,
            int branchId)
    {
        var scopedBranch =
            await GetActiveBranchAsync(
                pharmacyId,
                branchId);

        var startDate =
            date.Date;

        var endDate =
            startDate.AddDays(1);

        // Revenue/sales should use successful paid bills.
        var bills =
            await _context.PharmacyBills
                .AsNoTracking()
                .Where(x =>
                    x.BranchId ==
                    branchId &&
                    x.BillDate >=
                    startDate &&
                    x.BillDate <
                    endDate &&
                    x.PaymentStatus ==
                    "Paid")
                .ToListAsync();

        return new DailySalesReportDto
        {
            Date =
                startDate,

            TotalBills =
                bills.Count,

            TotalSales =
                bills.Sum(x =>
                    x.SubTotal),

            TotalGST =
                bills.Sum(x =>
                    x.GSTAmount),

            TotalDiscount =
                bills.Sum(x =>
                    x.Discount),

            NetSales =
                bills.Sum(x =>
                    x.GrandTotal)
        };
    }
}
