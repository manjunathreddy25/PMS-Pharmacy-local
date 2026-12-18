using AuthDemo.Data;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Services;

public sealed record ReturnBillEligibilityResult(
    bool Found,
    int BillId,
    int PatientId,
    string PaymentStatus,
    decimal GrandTotal,
    decimal ConfirmedPaidAmount,
    decimal RefundedAmount,
    decimal OutstandingAmount,
    bool IsFullySettled,
    bool ReturnEligible,
    string? IneligibilityCode,
    string? Message);

public sealed class ReturnBillEligibilityService
{
    private readonly AppDbContext _db;
    public ReturnBillEligibilityService(AppDbContext db) => _db = db;

    public async Task<ReturnBillEligibilityResult> EvaluateAsync(
        int pharmacyId,
        int branchId,
        int billId,
        CancellationToken ct = default)
    {
        var bill = await _db.PharmacyBills.AsNoTracking()
            .Where(x => x.Id == billId && x.PharmacyId == pharmacyId && x.BranchId == branchId)
            .Select(x => new { x.Id, x.PatientId, x.GrandTotal, x.PaymentStatus })
            .FirstOrDefaultAsync(ct);

        if (bill == null)
        {
            return new ReturnBillEligibilityResult(
                Found: false,
                BillId: billId,
                PatientId: 0,
                PaymentStatus: "Unknown",
                GrandTotal: 0m,
                ConfirmedPaidAmount: 0m,
                RefundedAmount: 0m,
                OutstandingAmount: 0m,
                IsFullySettled: false,
                ReturnEligible: false,
                IneligibilityCode: "BILL_NOT_FOUND",
                Message: "Original bill not found in this branch.");
        }

        var payments = await _db.PharmacyPayments.AsNoTracking()
            .Where(p => p.PharmacyBillId == bill.Id && p.PharmacyId == pharmacyId && p.BranchId == branchId)
            .Select(p => new { p.Status, p.PaidAmount, p.RefundedAmount })
            .ToListAsync(ct);

        decimal confirmedGrossPaid = 0m;
        decimal confirmedRefunded = 0m;
        foreach (var p in payments)
        {
            var status = (p.Status ?? "").Trim();
            if (string.Equals(status, "Paid", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(status, "Completed", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(status, "Settled", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(status, "Refunded", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(status, "PartiallyRefunded", StringComparison.OrdinalIgnoreCase))
            {
                confirmedGrossPaid += p.PaidAmount;
                confirmedRefunded += p.RefundedAmount;
            }
        }

        var grandTotalPaise = ToPaise(bill.GrandTotal);
        var confirmedPaidPaise = ToPaise(confirmedGrossPaid);
        var outstandingPaise = Math.Max(0L, grandTotalPaise - confirmedPaidPaise);
        var outstandingAmount = outstandingPaise / 100m;

        var billStatus = (bill.PaymentStatus ?? "").Trim();
        if (string.Equals(billStatus, "Cancelled", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(billStatus, "Void", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(billStatus, "Voided", StringComparison.OrdinalIgnoreCase))
        {
            return new ReturnBillEligibilityResult(
                Found: true,
                BillId: bill.Id,
                PatientId: bill.PatientId,
                PaymentStatus: billStatus,
                GrandTotal: bill.GrandTotal,
                ConfirmedPaidAmount: confirmedGrossPaid,
                RefundedAmount: confirmedRefunded,
                OutstandingAmount: outstandingAmount,
                IsFullySettled: false,
                ReturnEligible: false,
                IneligibilityCode: "BILL_CANCELLED",
                Message: "Cancelled bills cannot be returned or restocked.");
        }

        var statusIndicatesPaid =
            string.Equals(billStatus, "Paid", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(billStatus, "Settled", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(billStatus, "FullyPaid", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(billStatus, "Refunded", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(billStatus, "PartiallyRefunded", StringComparison.OrdinalIgnoreCase);

        var isFullySettled = statusIndicatesPaid && outstandingPaise == 0L;

        return new ReturnBillEligibilityResult(
            Found: true,
            BillId: bill.Id,
            PatientId: bill.PatientId,
            PaymentStatus: string.IsNullOrEmpty(billStatus) ? "Pending" : billStatus,
            GrandTotal: bill.GrandTotal,
            ConfirmedPaidAmount: confirmedGrossPaid,
            RefundedAmount: confirmedRefunded,
            OutstandingAmount: outstandingAmount,
            IsFullySettled: isFullySettled,
            ReturnEligible: isFullySettled,
            IneligibilityCode: isFullySettled ? null : "BILL_NOT_SETTLED",
            Message: isFullySettled ? null : "Settle the purchase bill before returning or restocking medicines.");
    }

    private static long ToPaise(decimal amount) =>
        (long)decimal.Round(amount * 100m, 0, MidpointRounding.AwayFromZero);
}
