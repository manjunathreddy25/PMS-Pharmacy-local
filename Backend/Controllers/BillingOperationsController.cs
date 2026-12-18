using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services;

using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Controllers;

[ApiController]
[Route("api/pharmacy")]
[Authorize(Roles = "PharmacyAdmin,Pharmacist")]
public class BillingOperationsController : PharmacyApiControllerBase
{
    private readonly AppDbContext _db;
    private readonly PharmacyPermissionChecker _permissionChecker;
    private readonly ReturnBillEligibilityService _eligibility;

    public BillingOperationsController(
        AppDbContext db,
        PharmacyPermissionChecker permissionChecker,
        ReturnBillEligibilityService eligibility)
    {
        _db = db;
        _permissionChecker = permissionChecker;
        _eligibility = eligibility;
    }

    // =====================================================
    // CHECK SALES PERMISSION
    //
    // PharmacyAdmin
    // -> PharmacyPermissionRole
    //
    // Pharmacist
    // -> UserPermission
    // =====================================================

    private async Task<IActionResult?> CheckSalesPermission(
        string action)
    {
        // =================================================
        // PHARMACY ADMIN
        // =================================================

        if (User.IsInRole("PharmacyAdmin"))
        {
            var allowed =
                await _permissionChecker.HasPermissionAsync(
                    UserId,
                    "Sales",
                    action);

            if (!allowed)
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    new
                    {
                        Success = false,
                        Message =
                            $"You do not have {action} permission for Bills."
                    });
            }

            return null;
        }

        // =================================================
        // PHARMACIST
        // =================================================

        if (User.IsInRole("Pharmacist"))
        {
            var permission =
                await _db.UserPermissions
                    .AsNoTracking()
                    .FirstOrDefaultAsync(x =>
                        x.UserId == UserId &&
                        x.Module == "Bills");

            if (permission == null)
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    new
                    {
                        Success = false,
                        Message =
                            "You do not have access to Bills."
                    });
            }

            var allowed =
                action.Trim()
                    .ToLowerInvariant() switch
                {
                    "view" =>
                        permission.CanView,

                    "create" =>
                        permission.CanCreate,

                    "edit" =>
                        permission.CanEdit,

                    "delete" =>
                        permission.CanDelete,

                    _ =>
                        false
                };

            if (!allowed)
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    new
                    {
                        Success = false,
                        Message =
                            $"You do not have {action} permission for Bills."
                    });
            }

            return null;
        }

        return StatusCode(
            StatusCodes.Status403Forbidden,
            new
            {
                Success = false,
                Message =
                    "You do not have permission to access Sales."
            });
    }

    // =====================================================
    // BILL LIST
    // GET /api/pharmacy/bills
    //
    // Sales -> View
    // =====================================================

    [HttpGet("bills")]
    public async Task<IActionResult> Bills(
        [FromQuery] string? status,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] string? search = null)
    {
        var permissionError =
            await CheckSalesPermission("View");

        if (permissionError != null)
            return permissionError;

        if (from.HasValue &&
            to.HasValue &&
            to.Value.Date < from.Value.Date)
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "End date cannot be earlier than start date."
            });
        }

        var query =
            _db.PharmacyBills
                .AsNoTracking()
                .Where(x =>
                    x.PharmacyId == PharmacyId &&
                    x.BranchId == BranchId);

        if (!string.IsNullOrWhiteSpace(status))
        {
            var statusValue =
                status.Trim();

            query =
                query.Where(x =>
                    x.PaymentStatus ==
                    statusValue);
        }

        if (from.HasValue)
        {
            query =
                query.Where(x =>
                    x.BillDate >=
                    from.Value);
        }

        if (to.HasValue)
        {
            var endDate =
                to.Value.Date.AddDays(1);

            query =
                query.Where(x =>
                    x.BillDate <
                    endDate);
        }

        if (!string.IsNullOrWhiteSpace(search))
        {
            var term = search.Trim();
            var hasBillId = int.TryParse(term, out var billId);
            query = query.Where(bill =>
                (hasBillId && bill.Id == billId) ||
                _db.Patients.Any(patient =>
                    patient.Id == bill.PatientId &&
                    patient.PharmacyId == bill.PharmacyId &&
                    (patient.Name.Contains(term) || patient.Phone.Contains(term))));
        }

        var rawBills =
            await query
                .OrderByDescending(x =>
                    x.BillDate)
                .Select(x => new
                {
                    x.Id,
                    x.PatientId,
                    x.PrescriptionId,
                    x.BillDate,
                    x.SubTotal,
                    x.GSTAmount,
                    x.Discount,
                    x.GrandTotal,
                    x.PaymentStatus,
                    PaidAmount = _db.PharmacyPayments
                        .Where(p => p.PharmacyBillId == x.Id && p.PharmacyId == PharmacyId && p.BranchId == BranchId)
                        .Sum(p => (decimal?)(p.PaidAmount - p.RefundedAmount)) ?? 0m
                })
                .ToListAsync();

        var bills = rawBills.Select(x => new
        {
            x.Id,
            x.PatientId,
            x.PrescriptionId,
            x.BillDate,
            x.SubTotal,
            x.GSTAmount,
            x.Discount,
            x.GrandTotal,
            PaidAmount = x.PaidAmount,
            BalanceDue = Math.Max(0m, x.GrandTotal - x.PaidAmount),
            x.PaymentStatus
        }).ToList();

        return Ok(new
        {
            Success = true,
            Total = bills.Count,
            Items = bills
        });
    }

    // =====================================================
    // BILL DETAILS
    // GET /api/pharmacy/bills/{id}
    //
    // Sales -> View
    // =====================================================

    [HttpGet("bills/{id:int}")]
    public async Task<IActionResult> Bill(
        int id)
    {
        Response.Headers.CacheControl = "no-store, private";
        Response.Headers.Pragma = "no-cache";
        var permissionError =
            await CheckSalesPermission("View");

        if (permissionError != null)
            return permissionError;

        if (id <= 0)
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "A valid bill id is required."
            });
        }

        var bill =
            await _db.PharmacyBills
                .AsNoTracking()
                .Where(x =>
                    x.Id == id &&
                    x.PharmacyId ==
                    PharmacyId &&
                    x.BranchId ==
                    BranchId)
                .Select(x => new
                {
                    x.Id,
                    x.PatientId,
                    x.PrescriptionId,
                    x.BillDate,
                    x.SubTotal,
                    x.GSTAmount,
                    x.Discount,
                    x.GrandTotal,
                    PaidAmount =
                        _db.PharmacyPayments
                            .Where(p =>
                                p.PharmacyBillId == x.Id &&
                                p.PharmacyId == PharmacyId &&
                                p.BranchId == BranchId)
                            .Sum(p => (decimal?)(p.PaidAmount - p.RefundedAmount)) ?? 0m,
                    BalanceDue = Math.Max(
                        0m,
                        x.GrandTotal - (_db.PharmacyPayments
                            .Where(p =>
                                p.PharmacyBillId == x.Id &&
                                p.PharmacyId == PharmacyId &&
                                p.BranchId == BranchId)
                            .Sum(p => (decimal?)(p.PaidAmount - p.RefundedAmount)) ?? 0m)),
                    x.PaymentStatus,

                    Items =
                        x.BillItems
                            .Select(i => new
                            {
                                i.Id,
                                i.MedicineId,
                                i.MedicineName,
                                i.Quantity,
                                i.Rate,
                                i.GST,
                                i.Total
                            })
                            .ToList(),

                    Payments =
                        _db.PharmacyPayments
                            .Where(p =>
                                p.PharmacyBillId ==
                                x.Id &&
                                p.PharmacyId ==
                                PharmacyId &&
                                p.BranchId ==
                                BranchId)
                            .Select(p => new
                            {
                                p.Id,
                                p.PaymentMode,
                                p.TransactionId,
                                p.PaidAmount,
                                p.RefundedAmount,
                                p.Status,
                                p.PaymentDate
                            })
                            .ToList()
                })
                .FirstOrDefaultAsync();

        if (bill == null)
        {
            return NotFound(new
            {
                Success = false,
                Message =
                    "Bill not found."
            });
        }

        var snapshot = await _db.PharmacyInvoiceSnapshots.AsNoTracking()
            .FirstOrDefaultAsync(x => x.BillId == id && x.PharmacyId == PharmacyId && x.BranchId == BranchId);

        PharmacyInvoiceFinalizationService.InvoiceSnapshotDto? invoice = null;
        if (snapshot != null)
        {
            invoice = System.Text.Json.JsonSerializer.Deserialize<PharmacyInvoiceFinalizationService.InvoiceSnapshotDto>(
                snapshot.SnapshotJson,
                new System.Text.Json.JsonSerializerOptions { PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase });
        }

        var elig = await _eligibility.EvaluateAsync(PharmacyId, BranchId, id);

        return Ok(new
        {
            Success = true,
            Bill = new
            {
                bill.Id,
                bill.PatientId,
                bill.PrescriptionId,
                bill.BillDate,
                bill.SubTotal,
                bill.GSTAmount,
                bill.Discount,
                bill.GrandTotal,
                bill.PaidAmount,
                bill.BalanceDue,
                bill.PaymentStatus,
                isFullySettled = elig.IsFullySettled,
                returnEligible = elig.ReturnEligible,
                outstandingAmount = elig.OutstandingAmount,
                ineligibilityCode = elig.IneligibilityCode,
                bill.Items,
                bill.Payments,
                invoice
            }
        });
    }

    // =====================================================
    // REFUND PAYMENT
    [HttpPost("payments/{id:int}/refund")]
    [Authorize(Roles = "PharmacyAdmin")]
    public async Task<IActionResult> Refund(int id, [FromBody] RefundPaymentDto dto,
        [FromHeader(Name = "Idempotency-Key")] string? requestKey,
        [FromServices] PharmacyRefundService refunds, CancellationToken ct)
    {
        if (!await CanManageRefund("Edit", ct)) return Forbid();
        if (id <= 0 || dto.Amount <= 0 || decimal.Round(dto.Amount, 2) != dto.Amount)
            return BadRequest(new { message = "A valid payment ID and a positive amount in rupees with at most two decimal places are required." });
        var reason = dto.Reason?.Trim() ?? "";
        if (reason.Length > 500)
            return BadRequest(new { message = "Refund reason cannot exceed 500 characters." });
        var key = requestKey?.Trim();
        if (key is { Length: 0 or > 128 } || key?.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('-' or '_' or '.')) == true)
            return BadRequest(new { message = "Idempotency-Key must contain 1 to 128 letters, digits, dots, hyphens or underscores." });

        var payment = await _db.PharmacyPayments.AsNoTracking()
            .SingleOrDefaultAsync(x => x.Id == id && x.PharmacyId == PharmacyId, ct);
        if (payment == null) return NotFound();
        if (payment.PaymentMode.Equals("Cashfree", StringComparison.OrdinalIgnoreCase) && key == null)
            return BadRequest(new { message = "Idempotency-Key is required for Cashfree refunds." });

        var (refund, error) = await refunds.ReserveAsync(payment, key, dto.Amount, reason, UserId, ct);
        if (refund == null) return Conflict(new { success = false, message = error });

        if (refund.NextCheckAt.HasValue)
            return AcceptedAtAction(nameof(RefundStatus), new { id, refundId = refund.Id }, new { data = DescribeRefund(refund) });
        if (refund.Status == PharmacyPaymentRefund.Failed)
            return Conflict(new { success = false, message = "Cashfree did not complete the refund.", data = DescribeRefund(refund) });
        var updated = await _db.PharmacyPayments.AsNoTracking().SingleAsync(x => x.Id == id, ct);
        return Ok(new
        {
            success = true,
            message = "Payment refunded successfully.",
            payment = new { updated.Id, updated.Status, updated.PaidAmount, updated.RefundedAmount, refund.Reason },
            data = DescribeRefund(refund)
        });
    }

    [HttpGet("payments/{id:int}/refunds/{refundId:guid}")]
    [Authorize(Roles = "PharmacyAdmin")]
    public async Task<IActionResult> RefundStatus(int id, Guid refundId, CancellationToken ct)
    {
        if (!await CanManageRefund("View", ct)) return Forbid();
        var refund = await _db.PharmacyPaymentRefunds.AsNoTracking().SingleOrDefaultAsync(x =>
            x.Id == refundId && x.PaymentId == id && x.PharmacyId == PharmacyId, ct);
        return refund == null ? NotFound() : Ok(new { data = DescribeRefund(refund) });
    }

    private async Task<bool> CanManageRefund(string action, CancellationToken ct) =>
        OptionalPharmacyId is int pharmacy && await _db.Users.AsNoTracking().AnyAsync(x =>
            x.Id == UserId && x.PharmacyId == pharmacy && x.IsActive &&
            x.Role == "PharmacyAdmin" && x.AccountStatus == "Active", ct) &&
        await _permissionChecker.HasPermissionAsync(UserId, "Bills", action);

    private static object DescribeRefund(PharmacyPaymentRefund refund) => new
    {
        refundId = refund.Id, refund.PaymentId, refund.BillId, refund.Amount, refund.Status, refund.ProviderStatus,
        cashfreeRefundId = refund.GatewaySettingsId.HasValue ? refund.CashfreeRefundId : null,
        refund.CreatedAt, refund.CompletedAt, refund.LastIssue
    };

    // =====================================================
    // CANCEL BILL
    // POST /api/pharmacy/bills/{id}/cancel
    //
    // Sales -> Delete
    //
    // Pharmacy Admin only
    // =====================================================

    [HttpPost("bills/{id:int}/cancel")]
    [Authorize(Roles = "PharmacyAdmin")]
    public async Task<IActionResult> CancelBill(
        int id)
    {
        var permissionError =
            await CheckSalesPermission("Delete");

        if (permissionError != null)
            return permissionError;

        if (id <= 0)
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "A valid bill id is required."
            });
        }

        var bill =
            await _db.PharmacyBills
                .FirstOrDefaultAsync(x =>
                    x.Id == id &&
                    x.PharmacyId ==
                    PharmacyId &&
                    x.BranchId ==
                    BranchId);

        if (bill == null)
        {
            return NotFound(new
            {
                Success = false,
                Message =
                    "Bill not found."
            });
        }

        if (bill.PaymentStatus == "Paid")
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "Refund a paid bill before cancellation."
            });
        }

        if (bill.PaymentStatus ==
            "PartiallyRefunded")
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "Complete the refund before cancelling the bill."
            });
        }

        if (bill.PaymentStatus ==
            "Cancelled")
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "Bill is already cancelled."
            });
        }

        bill.PaymentStatus =
            "Cancelled";

        await _db.SaveChangesAsync();

        return Ok(new
        {
            Success = true,
            Message =
                "Bill cancelled successfully."
        });
    }
}