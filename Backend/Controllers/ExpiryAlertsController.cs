using AuthDemo.Data;
using AuthDemo.Helpers;
using AuthDemo.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Controllers;

[ApiController]
[Authorize(Roles = "PharmacyAdmin,Pharmacist")]
public sealed class ExpiryAlertsController : PharmacyApiControllerBase
{
    private readonly AppDbContext _db;
    private readonly MedicineExpiryService _expiryService;
    private readonly PharmacyPermissionChecker _permissionChecker;

    public ExpiryAlertsController(
        AppDbContext db,
        MedicineExpiryService expiryService,
        PharmacyPermissionChecker permissionChecker)
    {
        _db = db;
        _expiryService = expiryService;
        _permissionChecker = permissionChecker;
    }

    [HttpGet("api/expiry-alerts")]
    public async Task<IActionResult> List(
        [FromQuery] int? branchId = null,
        [FromQuery] string? status = null,
        [FromQuery] int warningDays = 30,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken ct = default)
    {
        Response.Headers.CacheControl = "no-store, private";
        Response.Headers.Pragma = "no-cache";

        if (!await HasViewPermissionAsync(ct))
            return StatusCode(403, new { success = false, message = "You do not have View permission for Inventory or Reports." });

        var scope = await ResolveBranchScopeAsync(branchId, ct);
        if (scope.Error != null) return scope.Error;

        warningDays = Math.Clamp(warningDays, 1, 365);
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);
        var today = _expiryService.GetTodayInTimeZone();
        var todayDateTime = today.ToDateTime(TimeOnly.MinValue);
        var horizonDateTime = today.AddDays(warningDays).ToDateTime(TimeOnly.MaxValue);

        var query = _db.MedicineBatches.AsNoTracking()
            .Where(b => b.Inventory.PharmacyId == PharmacyId &&
                        (!scope.InternalBranchId.HasValue || b.Inventory.BranchId == scope.InternalBranchId.Value) &&
                        b.RemainingQuantity > 0 &&
                        b.ExpiryDate <= horizonDateTime)
            .Select(b => new
            {
                b.Id,
                b.Inventory.MedicineId,
                MedicineName = b.Inventory.Medicine.Name,
                MedicineIsRecalled = b.Inventory.Medicine.IsRecalled,
                b.BatchNumber,
                b.Inventory.PharmacyId,
                b.Inventory.BranchId,
                b.ExpiryDate,
                b.RemainingQuantity,
                b.IsQuarantined,
                b.IsRecalled
            });

        var raw = await query.OrderBy(x => x.ExpiryDate).ThenBy(x => x.Id).ToListAsync(ct);

        var branchIds = raw.Select(x => x.BranchId).Distinct().ToList();
        var branchNames = branchIds.Count == 0
            ? new Dictionary<int, string>()
            : await _db.Branches.AsNoTracking()
                .Where(b => branchIds.Contains(b.Id))
                .ToDictionaryAsync(b => b.Id, b => b.Name, ct);

        var publicBranchMap = branchIds.Count == 0
            ? new Dictionary<int, int>()
            : await _db.PharmacyBranchIdentities.AsNoTracking()
                .Where(x => x.PharmacyId == PharmacyId && branchIds.Contains(x.ExistingBranchId))
                .ToDictionaryAsync(x => x.ExistingBranchId, x => x.BranchId, ct);

        var batchIds = raw.Select(x => x.Id).ToList();
        var alertMap = batchIds.Count == 0
            ? new Dictionary<int, (int Id, bool IsResolved)>()
            : (await _db.PharmacyAlerts.AsNoTracking()
                .Where(a => a.PharmacyId == PharmacyId && a.MedicineBatchId.HasValue && batchIds.Contains(a.MedicineBatchId.Value) &&
                            (a.AlertType == "NearExpiry" || a.AlertType == "ExpiredStock"))
                .OrderByDescending(a => a.Id)
                .Select(a => new { a.Id, BatchId = a.MedicineBatchId!.Value, a.IsResolved })
                .ToListAsync(ct))
                .GroupBy(a => a.BatchId)
                .ToDictionary(g => g.Key, g => (g.First().Id, g.First().IsResolved));

        var normalizedStatus = status?.Trim().ToLowerInvariant();
        var computed = raw.Select(b =>
        {
            var exp = DateOnly.FromDateTime(b.ExpiryDate.Date);
            var daysRemaining = exp.DayNumber - today.DayNumber;
            var expiryStatus = _expiryService.GetExpiryStatus(exp, today, warningDays);
            var threshold = _expiryService.ClassifyAlertThreshold(exp, today, warningDays);
            var priority = threshold?.Priority ?? "Normal";
            var isSaleable = _expiryService.IsSaleable(exp, today, b.IsQuarantined, b.IsRecalled, b.MedicineIsRecalled);
            var alertInfo = alertMap.GetValueOrDefault(b.Id);

            return new
            {
                id = alertInfo.Id > 0 ? alertInfo.Id : b.Id,
                medicineId = b.MedicineId,
                medicineName = b.MedicineName,
                batchId = b.Id,
                batchNumber = b.BatchNumber,
                pharmacyId = b.PharmacyId,
                branchId = publicBranchMap.GetValueOrDefault(b.BranchId, b.BranchId),
                branchName = branchNames.GetValueOrDefault(b.BranchId, ""),
                expiryDate = exp.ToString("yyyy-MM-dd"),
                availableQuantity = b.RemainingQuantity,
                daysRemaining,
                expiryStatus,
                priority,
                isSaleable,
                isQuarantined = b.IsQuarantined,
                isRecalled = b.IsRecalled || b.MedicineIsRecalled,
                isResolved = alertInfo.Id > 0 && alertInfo.IsResolved
            };
        });

        if (!string.IsNullOrWhiteSpace(normalizedStatus) && normalizedStatus != "all")
        {
            computed = normalizedStatus switch
            {
                "expired" => computed.Where(x => x.expiryStatus == "Expired"),
                "today" or "expiringtoday" => computed.Where(x => x.expiryStatus == "ExpiringToday"),
                "soon" or "expiringsoon" => computed.Where(x => x.expiryStatus == "ExpiringSoon"),
                "7d" => computed.Where(x => x.daysRemaining >= 0 && x.daysRemaining <= 7),
                _ => computed.Where(x => x.expiryStatus.Equals(status!.Trim(), StringComparison.OrdinalIgnoreCase))
            };
        }

        var filtered = computed.ToList();
        var totalCount = filtered.Count;
        var items = filtered.Skip((page - 1) * pageSize).Take(pageSize).ToList();

        return Ok(new
        {
            totalCount,
            page,
            pageSize,
            items
        });
    }

    [HttpGet("api/expiry-alerts/summary")]
    public async Task<IActionResult> Summary([FromQuery] int? branchId = null, [FromQuery] int warningDays = 30, CancellationToken ct = default)
    {
        Response.Headers.CacheControl = "no-store, private";
        Response.Headers.Pragma = "no-cache";

        if (!await HasViewPermissionAsync(ct))
            return StatusCode(403, new { success = false, message = "You do not have View permission for Inventory or Reports." });

        var scope = await ResolveBranchScopeAsync(branchId, ct);
        if (scope.Error != null) return scope.Error;

        warningDays = Math.Clamp(warningDays, 1, 365);
        var today = _expiryService.GetTodayInTimeZone();

        var batches = await _db.MedicineBatches.AsNoTracking()
            .Where(b => b.Inventory.PharmacyId == PharmacyId &&
                        (!scope.InternalBranchId.HasValue || b.Inventory.BranchId == scope.InternalBranchId.Value) &&
                        b.RemainingQuantity > 0)
            .Select(b => new
            {
                b.ExpiryDate,
                b.RemainingQuantity,
                b.IsQuarantined,
                b.IsRecalled,
                MedicineIsRecalled = b.Inventory.Medicine.IsRecalled
            })
            .ToListAsync(ct);

        int expiredCount = 0, expiringTodayCount = 0, expiring7DaysCount = 0, expiring30DaysCount = 0;
        int physicalStock = 0, saleableStock = 0, expiredStock = 0;

        foreach (var b in batches)
        {
            physicalStock += b.RemainingQuantity;
            var exp = DateOnly.FromDateTime(b.ExpiryDate.Date);
            var days = exp.DayNumber - today.DayNumber;
            if (days < 0)
            {
                expiredCount++;
                expiredStock += b.RemainingQuantity;
            }
            else
            {
                if (!b.IsQuarantined && !b.IsRecalled && !b.MedicineIsRecalled)
                    saleableStock += b.RemainingQuantity;

                if (days == 0) expiringTodayCount++;
                if (days <= 7) expiring7DaysCount++;
                if (days <= warningDays) expiring30DaysCount++;
            }
        }

        return Ok(new
        {
            expiredBatches = expiredCount,
            expiringTodayBatches = expiringTodayCount,
            expiringWithin7Days = expiring7DaysCount,
            expiringWithin30Days = expiring30DaysCount,
            physicalStock,
            saleableStock,
            expiredStock
        });
    }

    [HttpGet("api/expiry-alerts/{id:int}")]
    public async Task<IActionResult> Detail(int id, CancellationToken ct = default)
    {
        Response.Headers.CacheControl = "no-store, private";
        if (!await HasViewPermissionAsync(ct))
            return StatusCode(403, new { success = false, message = "You do not have View permission for Inventory or Reports." });

        var scope = await ResolveBranchScopeAsync(null, ct);
        if (scope.Error != null) return scope.Error;

        var alert = await _db.PharmacyAlerts.AsNoTracking()
            .FirstOrDefaultAsync(a => a.Id == id && a.PharmacyId == PharmacyId &&
                                      (!scope.InternalBranchId.HasValue || a.BranchId == scope.InternalBranchId.Value), ct);

        int batchId = alert?.MedicineBatchId ?? id;
        var batch = await _db.MedicineBatches.AsNoTracking()
            .Where(b => b.Id == batchId && b.Inventory.PharmacyId == PharmacyId &&
                        (!scope.InternalBranchId.HasValue || b.Inventory.BranchId == scope.InternalBranchId.Value))
            .Select(b => new
            {
                b.Id,
                b.Inventory.MedicineId,
                MedicineName = b.Inventory.Medicine.Name,
                MedicineIsRecalled = b.Inventory.Medicine.IsRecalled,
                b.BatchNumber,
                b.Inventory.PharmacyId,
                b.Inventory.BranchId,
                b.ManufactureDate,
                b.ExpiryDate,
                b.RemainingQuantity,
                b.PurchasePrice,
                b.IsQuarantined,
                b.IsRecalled
            })
            .FirstOrDefaultAsync(ct);

        if (batch == null)
            return NotFound(new { success = false, message = "Expiry alert or batch not found." });

        var today = _expiryService.GetTodayInTimeZone();
        var exp = DateOnly.FromDateTime(batch.ExpiryDate.Date);
        var daysRemaining = exp.DayNumber - today.DayNumber;
        var expiryStatus = _expiryService.GetExpiryStatus(exp, today);
        var threshold = _expiryService.ClassifyAlertThreshold(exp, today);
        var branchName = await _db.Branches.AsNoTracking()
            .Where(br => br.Id == batch.BranchId).Select(br => br.Name).FirstOrDefaultAsync(ct) ?? "";
        var publicBranchId = await PharmacyPublicBranchMapper.GetPublicBranchIdAsync(_db, PharmacyId, batch.BranchId, ct);

        return Ok(new
        {
            id = alert?.Id ?? batch.Id,
            medicineId = batch.MedicineId,
            medicineName = batch.MedicineName,
            batchId = batch.Id,
            batchNumber = batch.BatchNumber,
            pharmacyId = batch.PharmacyId,
            branchId = publicBranchId,
            branchName,
            manufactureDate = DateOnly.FromDateTime(batch.ManufactureDate.Date).ToString("yyyy-MM-dd"),
            expiryDate = exp.ToString("yyyy-MM-dd"),
            availableQuantity = batch.RemainingQuantity,
            purchasePrice = batch.PurchasePrice,
            daysRemaining,
            expiryStatus,
            priority = threshold?.Priority ?? "Normal",
            isSaleable = _expiryService.IsSaleable(exp, today, batch.IsQuarantined, batch.IsRecalled, batch.MedicineIsRecalled),
            isQuarantined = batch.IsQuarantined,
            isRecalled = batch.IsRecalled || batch.MedicineIsRecalled,
            isResolved = alert?.IsResolved ?? false
        });
    }

    [HttpGet("api/medicines/{id:int}/batches")]
    public async Task<IActionResult> MedicineBatches(int id, [FromQuery] int? branchId = null, CancellationToken ct = default)
    {
        Response.Headers.CacheControl = "no-store, private";
        if (!await HasViewPermissionAsync(ct))
            return StatusCode(403, new { success = false, message = "You do not have View permission for Inventory or Reports." });

        var scope = await ResolveBranchScopeAsync(branchId, ct);
        if (scope.Error != null) return scope.Error;

        var batches = await _db.MedicineBatches.AsNoTracking()
            .Where(b => b.Inventory.PharmacyId == PharmacyId &&
                        b.Inventory.MedicineId == id &&
                        (!scope.InternalBranchId.HasValue || b.Inventory.BranchId == scope.InternalBranchId.Value))
            .OrderBy(b => b.ExpiryDate)
            .ThenBy(b => b.Id)
            .Select(b => new
            {
                b.Id,
                b.BatchNumber,
                b.ManufactureDate,
                b.ExpiryDate,
                b.RemainingQuantity,
                b.PurchasePrice,
                b.SellingPrice,
                b.IsQuarantined,
                b.IsRecalled,
                MedicineIsRecalled = b.Inventory.Medicine.IsRecalled
            })
            .ToListAsync(ct);

        var today = _expiryService.GetTodayInTimeZone();
        int physicalStock = 0, saleableStock = 0, expiredStock = 0;

        var items = batches.Select(b =>
        {
            physicalStock += b.RemainingQuantity;
            var exp = DateOnly.FromDateTime(b.ExpiryDate.Date);
            var daysRemaining = exp.DayNumber - today.DayNumber;
            var expiryStatus = _expiryService.GetExpiryStatus(exp, today);
            var isSaleable = _expiryService.IsSaleable(exp, today, b.IsQuarantined, b.IsRecalled, b.MedicineIsRecalled);
            if (daysRemaining < 0)
                expiredStock += b.RemainingQuantity;
            else if (isSaleable)
                saleableStock += b.RemainingQuantity;

            return new
            {
                batchId = b.Id,
                batchNumber = b.BatchNumber,
                manufactureDate = DateOnly.FromDateTime(b.ManufactureDate.Date).ToString("yyyy-MM-dd"),
                expiryDate = exp.ToString("yyyy-MM-dd"),
                availableQuantity = b.RemainingQuantity,
                purchasePrice = b.PurchasePrice,
                sellingPrice = b.SellingPrice,
                daysRemaining,
                expiryStatus,
                isSaleable,
                isQuarantined = b.IsQuarantined,
                isRecalled = b.IsRecalled || b.MedicineIsRecalled
            };
        }).ToList();

        return Ok(new
        {
            medicineId = id,
            physicalStock,
            saleableStock,
            expiredStock,
            total = items.Count,
            items
        });
    }

    private async Task<bool> HasViewPermissionAsync(CancellationToken ct)
    {
        if (User.IsInRole("Pharmacist"))
        {
            var assigned = await _db.Users.AsNoTracking().AnyAsync(u =>
                u.Id == UserId && u.Role == "Pharmacist" && u.IsActive &&
                u.PharmacyId == PharmacyId && u.BranchId == BranchId &&
                u.Branch != null && u.Branch.PharmacyId == PharmacyId && u.Branch.IsActive, ct);
            if (!assigned) return false;
            return await _permissionChecker.HasPermissionAsync(UserId, "Inventory", "View") ||
                   await _permissionChecker.HasPermissionAsync(UserId, "Reports", "View");
        }

        return await _permissionChecker.HasPermissionAsync(UserId, "Inventory", "View") ||
               await _permissionChecker.HasPermissionAsync(UserId, "Reports", "View");
    }

    private async Task<(int? InternalBranchId, IActionResult? Error)> ResolveBranchScopeAsync(int? publicBranchId, CancellationToken ct)
    {
        if (User.IsInRole("Pharmacist"))
        {
            if (publicBranchId.HasValue)
            {
                var mapped = await _db.PharmacyBranchIdentities.AsNoTracking()
                    .Where(x => x.PharmacyId == PharmacyId && x.BranchId == publicBranchId.Value)
                    .Select(x => (int?)x.ExistingBranchId)
                    .FirstOrDefaultAsync(ct);
                if (!mapped.HasValue || mapped.Value != BranchId)
                    return (null, StatusCode(403, new { success = false, message = "Branch is outside your assignment." }));
            }
            return (BranchId, null);
        }

        if (!publicBranchId.HasValue)
            return (null, null);

        var internalId = await _db.PharmacyBranchIdentities.AsNoTracking()
            .Where(x => x.PharmacyId == PharmacyId && x.BranchId == publicBranchId.Value)
            .Select(x => (int?)x.ExistingBranchId)
            .FirstOrDefaultAsync(ct);
        if (!internalId.HasValue)
            return (null, NotFound(new { success = false, message = "Branch not found in this pharmacy." }));

        return (internalId.Value, null);
    }
}
