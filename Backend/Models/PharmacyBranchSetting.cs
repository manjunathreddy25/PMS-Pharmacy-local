using System.ComponentModel.DataAnnotations;

namespace AuthDemo.Models;

public class PharmacyBranchSetting
{
    public int Id { get; set; }
    public int PharmacyId { get; set; }
    public int BranchId { get; set; }

    public string PharmacyName { get; set; } = "Pharmacy Console";
    public string? LicenseNumber { get; set; }
    public string? GSTNumber { get; set; }

    public string Currency { get; set; } = "INR";
    public decimal TaxGSTRate { get; set; } = 18m;
    public string InvoicePrefix { get; set; } = "PHAR-";
    public string PaymentTerms { get; set; } = "Due on Receipt";
    public string BusinessHours { get; set; } = "9:00 AM - 10:00 PM";

    public int LowStockThreshold { get; set; } = 10;
    public int ExpiryAlertHorizonDays { get; set; } = 90;
    public bool StockManagementEnabled { get; set; } = true;
    public bool BatchExpiryTrackingEnabled { get; set; } = true;

    public decimal MaximumAllowedDiscount { get; set; } = 10m;
    public string SalesInvoiceDetails { get; set; } = "Show Tax Details";
    public int ReturnWindowDays { get; set; } = 7;
    public bool AutomaticReorderingEnabled { get; set; }

    public bool LowStockNotificationsEnabled { get; set; } = true;
    public bool ExpiryWarningAlertsEnabled { get; set; } = true;
    public bool OrderTransferWarningsEnabled { get; set; } = true;

    [MaxLength(16)] public string BillTemplateType { get; set; } = "classic";
    [MaxLength(80)] public string BillTemplateTitle { get; set; } = "Medicine Bill";
    [MaxLength(500)] public string? BillTemplateLogoUrl { get; set; }
    [MaxLength(200)] public string BillTemplateFooter { get; set; } = "Thank you for choosing our pharmacy.";
    [MaxLength(1000)] public string? BillTemplateTerms { get; set; }
    public bool BillTemplateShowPatientContact { get; set; } = true;
    public bool BillTemplateShowGender { get; set; } = true;
    public bool BillTemplateShowBatch { get; set; } = true;
    public bool BillTemplateShowGst { get; set; } = true;
    public int BillTemplateRevision { get; set; } = 1;
    public DateTime? RowVersion { get; set; }

    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
    public int UpdatedByUserId { get; set; }
}
