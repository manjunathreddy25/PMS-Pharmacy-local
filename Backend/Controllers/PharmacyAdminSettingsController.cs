using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Models;
using AuthDemo.Helpers;
using AuthDemo.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Controllers;

[ApiController]
[Route("api/pharmacy/settings")]
[Authorize(Roles = "PharmacyAdmin,Pharmacist")]
public sealed class PharmacyAdminSettingsController : PharmacyApiControllerBase
{
    private readonly AppDbContext _db;
    private readonly PharmacyPermissionChecker _permissionChecker;
    private readonly IWebHostEnvironment _environment;
    private readonly IPharmacyRealtimeNotifier? _realtime;
    private readonly ILogger<PharmacyAdminSettingsController>? _logger;

    public PharmacyAdminSettingsController(
        AppDbContext db,
        PharmacyPermissionChecker permissionChecker,
        IWebHostEnvironment environment,
        IPharmacyRealtimeNotifier? realtime = null,
        ILogger<PharmacyAdminSettingsController>? logger = null)
    {
        _db = db;
        _permissionChecker = permissionChecker;
        _environment = environment;
        _realtime = realtime;
        _logger = logger;
    }

    private async Task<IActionResult?> CheckSettingsPermission(string action, string module = "Settings")
    {
        if (await _permissionChecker.HasPermissionAsync(UserId, module, action))
            return null;

        return StatusCode(StatusCodes.Status403Forbidden,
            new { Success = false, Message = $"You do not have {action} permission for {module}." });
    }

    // PATCH /api/pharmacy/settings/pharmacy-status
    // This endpoint deliberately does not require an active pharmacy, so its
    // authenticated admin can reactivate the pharmacy after deactivation.
    [HttpPatch("pharmacy-status")]
    [Authorize(Roles = "PharmacyAdmin")]
    public async Task<IActionResult> ChangeOwnPharmacyStatus(
        [FromBody] StatusDto dto, CancellationToken ct)
    {
        var isAssignedAdmin = await _db.Users.AsNoTracking().AnyAsync(u =>
            u.Id == UserId && u.Role == "PharmacyAdmin" && u.IsActive &&
            u.PharmacyId == PharmacyId, ct);
        if (!isAssignedAdmin)
            return StatusCode(StatusCodes.Status403Forbidden,
                new { Success = false, Message = "You are not assigned as an active admin of this pharmacy." });

        var pharmacy = await _db.Pharmacies.FirstOrDefaultAsync(p => p.Id == PharmacyId, ct);
        if (pharmacy == null)
            return NotFound(new { Success = false, Message = "Your pharmacy was not found." });

        if (pharmacy.IsDeleted)
            return Conflict(new { Success = false, Message = "A soft-deleted pharmacy cannot be reactivated through the normal status API." });

        pharmacy.IsActive = dto.IsActive;
        pharmacy.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        return Ok(new
        {
            Success = true,
            PharmacyId = pharmacy.Id,
            IsActive = pharmacy.IsActive,
            Message = dto.IsActive ? "Pharmacy activated successfully." : "Pharmacy deactivated successfully."
        });
    }

    // DELETE /api/pharmacy/settings/pharmacy - soft delete, preserve historical data.
    [HttpDelete("pharmacy")]
    [Authorize(Roles = "PharmacyAdmin")]
    public async Task<IActionResult> SoftDeleteOwnPharmacy(CancellationToken ct)
    {
        var isAssignedAdmin = await _db.Users.AsNoTracking().AnyAsync(u =>
            u.Id == UserId && u.Role == "PharmacyAdmin" && u.IsActive &&
            u.PharmacyId == PharmacyId, ct);
        if (!isAssignedAdmin)
            return StatusCode(StatusCodes.Status403Forbidden,
                new { Success = false, Message = "Only the assigned Pharmacy Admin may delete this pharmacy." });

        var pharmacy = await _db.Pharmacies.FirstOrDefaultAsync(p => p.Id == PharmacyId, ct);
        if (pharmacy == null)
            return NotFound(new { Success = false, Message = "Your pharmacy was not found." });
        if (pharmacy.IsDeleted)
            return Conflict(new { Success = false, Message = "Pharmacy is already soft-deleted." });

        pharmacy.IsActive = false;
        pharmacy.IsDeleted = true;
        pharmacy.DeletedAt = DateTime.UtcNow;
        pharmacy.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        return Ok(new { Success = true, PharmacyId = pharmacy.Id, IsActive = false,
            IsDeleted = true, pharmacy.DeletedAt, Message = "Pharmacy soft-deleted successfully." });
    }

    [HttpGet]
    public async Task<IActionResult> Get(CancellationToken ct)
    {
        if (User.IsInRole("PharmacyAdmin"))
        {
            var permissionError = await CheckSettingsPermission("View");
            if (permissionError != null) return permissionError;
        }
        else
        {
            var isAssignedPharmacist = await _db.Users.AsNoTracking().AnyAsync(u =>
                u.Id == UserId && u.Role == "Pharmacist" && u.IsActive &&
                u.AccountStatus == "Active" && u.PharmacyId == PharmacyId && u.BranchId == BranchId, ct);
            if (!isAssignedPharmacist)
                return StatusCode(StatusCodes.Status403Forbidden,
                    new { Success = false, Message = "You do not have access to this branch settings." });
        }

        var pharmacy = await _db.Pharmacies.AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == PharmacyId, ct);

        if (pharmacy == null)
            return NotFound(new { Success = false, Message = "Pharmacy tenant was not found." });

        var branch = await _db.Branches.AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == BranchId && x.PharmacyId == PharmacyId, ct);

        if (branch == null)
            return NotFound(new { Success = false, Message = "Pharmacy branch was not found." });

        var setting = await _db.PharmacyBranchSettings.AsNoTracking()
            .FirstOrDefaultAsync(x => x.PharmacyId == PharmacyId && x.BranchId == BranchId, ct);

        return Ok(new
        {
            Success = true,
            Settings = new
            {
                PharmacyName = pharmacy.Name,
                BranchLocation = branch.Name,
                PhoneNumber = branch.Phone,
                EmailAddress = branch.Email,
                LicenseNumber = setting?.LicenseNumber,
                GSTNumber = setting?.GSTNumber,
                Address = branch.Address,
                PharmacyStatus = branch.IsActive ? "Active" : "Inactive",
                IsActive = branch.IsActive,
                Currency = setting?.Currency ?? "INR",
                TaxGSTRate = setting?.TaxGSTRate ?? 18m,
                InvoicePrefix = setting?.InvoicePrefix ?? "PHAR-",
                PaymentTerms = setting?.PaymentTerms ?? "Due on Receipt",
                BusinessHours = setting?.BusinessHours ?? "9:00 AM - 10:00 PM",
                LowStockThreshold = setting?.LowStockThreshold ?? 10,
                ExpiryAlertHorizonDays = setting?.ExpiryAlertHorizonDays ?? 90,
                StockManagementEnabled = setting?.StockManagementEnabled ?? true,
                BatchExpiryTrackingEnabled = setting?.BatchExpiryTrackingEnabled ?? true,
                MaximumAllowedDiscount = setting?.MaximumAllowedDiscount ?? 10m,
                SalesInvoiceDetails = setting?.SalesInvoiceDetails ?? "Show Tax Details",
                ReturnWindowDays = setting?.ReturnWindowDays ?? 7,
                AutomaticReorderingEnabled = setting?.AutomaticReorderingEnabled ?? false,
                LowStockNotificationsEnabled = setting?.LowStockNotificationsEnabled ?? true,
                ExpiryWarningAlertsEnabled = setting?.ExpiryWarningAlertsEnabled ?? true,
                OrderTransferWarningsEnabled = setting?.OrderTransferWarningsEnabled ?? true,
                PharmacyId = pharmacy.Id,
                OperationMode = "Standalone",
                RowVersion = setting?.RowVersion?.ToString("O"),
                LastUpdatedAt = setting?.UpdatedAt,
                billTemplate = DescribeBillTemplate(setting)
                // Only standalone pharmacy settings are returned.
            }
        });
    }

    [HttpPut]
    [Authorize(Roles = "PharmacyAdmin")]
    public async Task<IActionResult> Save([FromBody] PharmacyAdminSettingsDto dto, CancellationToken ct)
    {
        var permissionError = await CheckSettingsPermission("Edit");
        if (permissionError != null) return permissionError;

        if (dto.TaxGSTRate < 0 || dto.TaxGSTRate > 100 ||
            dto.MaximumAllowedDiscount < 0 || dto.MaximumAllowedDiscount > 100 ||
            dto.LowStockThreshold < 0 || dto.ExpiryAlertHorizonDays < 1 || dto.ReturnWindowDays < 0)
        {
            return BadRequest(new { Success = false, Message = "One or more settings values are invalid." });
        }

        var branch = await _db.Branches
            .FirstOrDefaultAsync(x => x.Id == BranchId && x.PharmacyId == PharmacyId, ct);

        if (branch == null)
            return NotFound(new { Success = false, Message = "Pharmacy branch was not found." });

        branch.Phone = dto.PhoneNumber?.Trim();
        branch.Email = dto.EmailAddress?.Trim();
        branch.Address = dto.Address?.Trim();
        branch.IsActive = dto.IsActive;

        var setting = await _db.PharmacyBranchSettings
            .FirstOrDefaultAsync(x => x.PharmacyId == PharmacyId && x.BranchId == BranchId, ct);

        if (setting == null)
        {
            setting = new PharmacyBranchSetting
            {
                PharmacyId = PharmacyId,
                BranchId = BranchId,
            };
            _db.PharmacyBranchSettings.Add(setting);
        }
        else if (!string.IsNullOrWhiteSpace(dto.RowVersion))
        {
            var currentVersion = setting.RowVersion?.ToString("O");
            if (!string.Equals(dto.RowVersion.Trim(), currentVersion, StringComparison.Ordinal))
            {
                _logger?.LogWarning(
                    "Settings concurrency conflict UserId={UserId} PharmacyId={PharmacyId} BranchId={BranchId} RequestId={RequestId} FailedAt={FailedAt}",
                    UserId, PharmacyId, BranchId, HttpContext.TraceIdentifier, DateTime.UtcNow);
                return Conflict(new
                {
                    code = "SETTINGS_CONCURRENCY_CONFLICT",
                    message = "System settings were modified by another request. Reload the latest settings and try again."
                });
            }
        }

        // Pharmacy settings are managed by the assigned Pharmacy Admin.
        var pharmacy = await _db.Pharmacies.FirstOrDefaultAsync(x => x.Id == PharmacyId, ct);
        if (pharmacy == null)
            return NotFound(new { Success = false, Message = "Pharmacy tenant was not found." });

        {
            if (string.IsNullOrWhiteSpace(dto.PharmacyName))
                return BadRequest(new { Success = false, Message = "PharmacyName is required in standalone mode." });

            pharmacy.Name = dto.PharmacyName.Trim();
            pharmacy.UpdatedAt = TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, PharmacyReportQueryHelper.ResolveTimeZone());
            setting.PharmacyName = pharmacy.Name;
        }
        setting.LicenseNumber = dto.LicenseNumber?.Trim();
        setting.GSTNumber = dto.GSTNumber?.Trim();
        setting.Currency = dto.Currency.Trim();
        setting.TaxGSTRate = dto.TaxGSTRate;
        setting.InvoicePrefix = dto.InvoicePrefix.Trim();
        setting.PaymentTerms = dto.PaymentTerms.Trim();
        setting.BusinessHours = dto.BusinessHours.Trim();
        setting.LowStockThreshold = dto.LowStockThreshold;
        setting.ExpiryAlertHorizonDays = dto.ExpiryAlertHorizonDays;
        setting.StockManagementEnabled = dto.StockManagementEnabled;
        setting.BatchExpiryTrackingEnabled = dto.BatchExpiryTrackingEnabled;
        setting.MaximumAllowedDiscount = dto.MaximumAllowedDiscount;
        setting.SalesInvoiceDetails = dto.SalesInvoiceDetails.Trim();
        setting.ReturnWindowDays = dto.ReturnWindowDays;
        setting.AutomaticReorderingEnabled = dto.AutomaticReorderingEnabled;
        setting.LowStockNotificationsEnabled = dto.LowStockNotificationsEnabled;
        setting.ExpiryWarningAlertsEnabled = dto.ExpiryWarningAlertsEnabled;
        setting.OrderTransferWarningsEnabled = dto.OrderTransferWarningsEnabled;

        if (dto.BillTemplate is not null)
        {
            var btError = ApplyBillTemplate(setting, dto.BillTemplate);
            if (btError is not null)
                return BadRequest(new { Success = false, Message = btError });
        }

        setting.UpdatedAt = DateTime.UtcNow;
        setting.UpdatedByUserId = UserId;

        try
        {
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException ex)
        {
            _logger?.LogWarning(ex,
                "Settings concurrency exception UserId={UserId} PharmacyId={PharmacyId} BranchId={BranchId} RequestId={RequestId} FailedAt={FailedAt}",
                UserId, PharmacyId, BranchId, HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

        if (_realtime != null)
            try { await _realtime.PublishBrandingUpdatedAsync(PharmacyId, "pharmacy", pharmacy.Name, ct); } catch { }

        return Ok(new
        {
            Success = true,
            Message = "Pharmacy settings saved successfully.",
            RowVersion = setting.RowVersion?.ToString("O"),
            LastUpdatedAt = setting.UpdatedAt,
            billTemplate = DescribeBillTemplate(setting)
        });
    }

    [HttpGet("/api/pharmacy/branding")]
    [Authorize(Roles = "PharmacyAdmin,Pharmacist")]
    public async Task<IActionResult> GetPharmacyBranding(CancellationToken ct)
    {
        Response.Headers["Cache-Control"] = "no-store, private";
        Response.Headers["Pragma"] = "no-cache";
        Response.Headers["Expires"] = "0";

        var pharmacy = await _db.Pharmacies.AsNoTracking()
            .Where(x => x.Id == PharmacyId && !x.IsDeleted)
            .Select(x => new
            {
                x.Id,
                x.Name,
                HasLogo = x.LogoData != null && x.LogoData.Length > 0,
                x.LogoUpdatedAt,
                x.UpdatedAt
            })
            .FirstOrDefaultAsync(ct);

        if (pharmacy == null)
            return NotFound(new { Success = false, Message = "Pharmacy not found." });

        var versionTicks = pharmacy.LogoUpdatedAt?.Ticks ?? pharmacy.UpdatedAt.Ticks;
        return Ok(new
        {
            Success = true,
            PharmacyId = pharmacy.Id,
            PharmacyName = pharmacy.Name,
            HasLogo = pharmacy.HasLogo,
            LogoUrl = pharmacy.HasLogo ? $"/api/pharmacy/branding/logo?v={versionTicks}" : null,
            UpdatedAt = pharmacy.LogoUpdatedAt ?? pharmacy.UpdatedAt
        });
    }

    [HttpGet("/api/pharmacy/branding/logo")]
    [Authorize(Roles = "PharmacyAdmin,Pharmacist")]
    public async Task<IActionResult> GetPharmacyBrandingLogo(CancellationToken ct)
    {
        var logo = await _db.Pharmacies.AsNoTracking()
            .Where(x => x.Id == PharmacyId && !x.IsDeleted)
            .Select(x => new { x.LogoData, x.LogoContentType })
            .FirstOrDefaultAsync(ct);

        if (logo?.LogoData == null || logo.LogoData.Length == 0 || string.IsNullOrWhiteSpace(logo.LogoContentType))
            return NotFound();

        Response.Headers["Cache-Control"] = "no-store, private";
        Response.Headers["Pragma"] = "no-cache";
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        return File(logo.LogoData, logo.LogoContentType);
    }

    [HttpPost("logo")]
    [Authorize(Roles = "PharmacyAdmin")]
    [RequestSizeLimit(2 * 1024 * 1024)]
    public async Task<IActionResult> UploadPharmacyLogo(IFormFile file, CancellationToken ct)
    {
        var permissionError = await CheckSettingsPermission("Edit");
        if (permissionError != null) return permissionError;

        if (file == null || file.Length == 0)
            return BadRequest(new { Success = false, Message = "Please select a logo image to upload." });

        const long maxLogoBytes = 2 * 1024 * 1024;
        if (file.Length > maxLogoBytes)
            return BadRequest(new { Success = false, Message = "Logo file must be 2 MB or smaller." });

        using var ms = new MemoryStream((int)file.Length);
        await file.CopyToAsync(ms, ct);
        var bytes = ms.ToArray();

        var detectedMime = DetectPharmacyLogoMime(bytes);
        if (detectedMime is null)
            return BadRequest(new { Success = false, Message = "Unsupported or invalid image file. Supported formats: PNG, JPG, JPEG, WEBP, SVG." });

        var pharmacy = await _db.Pharmacies.FirstOrDefaultAsync(x => x.Id == PharmacyId && !x.IsDeleted, ct);
        if (pharmacy == null)
            return NotFound(new { Success = false, Message = "Pharmacy not found." });

        var now = TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, PharmacyReportQueryHelper.ResolveTimeZone());
        var safeFileName = Path.GetFileName(file.FileName ?? "pharmacy-logo");
        if (safeFileName.Length > 255) safeFileName = safeFileName[..255];

        pharmacy.LogoData = bytes;
        pharmacy.LogoContentType = detectedMime;
        pharmacy.LogoFileName = safeFileName;
        pharmacy.LogoUpdatedAt = now;
        pharmacy.UpdatedAt = now;

        await _db.SaveChangesAsync(ct);

        if (_realtime != null)
            try { await _realtime.PublishBrandingUpdatedAsync(PharmacyId, "pharmacy", pharmacy.Name, ct); } catch { }

        return Ok(new
        {
            Success = true,
            Message = "Pharmacy logo saved successfully.",
            FileName = pharmacy.LogoFileName,
            MimeType = pharmacy.LogoContentType,
            Size = bytes.Length,
            UpdatedAt = now,
            LogoUrl = $"/api/pharmacy/branding/logo?v={now.Ticks}"
        });
    }

    [HttpDelete("logo")]
    [Authorize(Roles = "PharmacyAdmin")]
    public async Task<IActionResult> RemovePharmacyLogo(CancellationToken ct)
    {
        var permissionError = await CheckSettingsPermission("Edit");
        if (permissionError != null) return permissionError;

        var pharmacy = await _db.Pharmacies.FirstOrDefaultAsync(x => x.Id == PharmacyId && !x.IsDeleted, ct);
        if (pharmacy != null && (pharmacy.LogoData != null || pharmacy.LogoFileName != null))
        {
            pharmacy.LogoData = null;
            pharmacy.LogoContentType = null;
            pharmacy.LogoFileName = null;
            pharmacy.LogoUpdatedAt = null;
            pharmacy.UpdatedAt = TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, PharmacyReportQueryHelper.ResolveTimeZone());
            await _db.SaveChangesAsync(ct);

            if (_realtime != null)
                try { await _realtime.PublishBrandingUpdatedAsync(PharmacyId, "pharmacy", pharmacy.Name, ct); } catch { }
        }

        return Ok(new { Success = true, Message = "Pharmacy logo removed." });
    }

    private static string? DetectPharmacyLogoMime(byte[] bytes)
    {
        if (bytes.Length >= 8 &&
            bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
            bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A)
            return "image/png";

        if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
            return "image/jpeg";

        if (bytes.Length >= 12 &&
            bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
            bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50)
            return "image/webp";

        var text = System.Text.Encoding.UTF8.GetString(bytes, 0, Math.Min(bytes.Length, 2048)).TrimStart();
        if (text.StartsWith("<svg", StringComparison.OrdinalIgnoreCase) ||
            (text.StartsWith("<?xml", StringComparison.OrdinalIgnoreCase) && text.Contains("<svg", StringComparison.OrdinalIgnoreCase)))
        {
            var full = System.Text.Encoding.UTF8.GetString(bytes);
            if (!full.Contains("<script", StringComparison.OrdinalIgnoreCase) &&
                !full.Contains("onload=", StringComparison.OrdinalIgnoreCase) &&
                !full.Contains("onerror=", StringComparison.OrdinalIgnoreCase))
                return "image/svg+xml";
        }

        return null;
    }

    [HttpPost("bill-template/logo")]
    [Authorize(Roles = "PharmacyAdmin")]
    [RequestSizeLimit(2 * 1024 * 1024)]
    public async Task<IActionResult> UploadBillTemplateLogo(IFormFile file, CancellationToken ct)
    {
        var permissionError = await CheckSettingsPermission("Edit");
        if (permissionError != null) return permissionError;

        if (file == null || file.Length == 0 || file.Length > 2 * 1024 * 1024)
            return BadRequest(new { Success = false, Message = "Upload a PNG or JPEG logo up to 2 MB." });

        using var ms = new MemoryStream();
        await file.CopyToAsync(ms, ct);
        var bytes = ms.ToArray();

        string? ext = null;
        if (bytes.Length >= 8 &&
            bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
            bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A)
        {
            ext = ".png";
        }
        else if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
        {
            ext = ".jpg";
        }

        if (ext == null)
            return BadRequest(new { Success = false, Message = "Only PNG and JPEG images are supported for bill logos." });

        var dir = Path.Combine(_environment.ContentRootPath, "wwwroot", "uploads", "pharmacy-logos", PharmacyId.ToString());
        Directory.CreateDirectory(dir);
        var fileName = $"logo-{Guid.NewGuid():N}{ext}";
        var fullPath = Path.Combine(dir, fileName);
        await System.IO.File.WriteAllBytesAsync(fullPath, bytes, ct);

        var logoUrl = $"/uploads/pharmacy-logos/{PharmacyId}/{fileName}";
        return Ok(new { Success = true, logoUrl });
    }

    private static object DescribeBillTemplate(PharmacyBranchSetting? setting) => new
    {
        template = setting?.BillTemplateType is "compact" ? "compact" : "classic",
        title = !string.IsNullOrWhiteSpace(setting?.BillTemplateTitle) ? setting.BillTemplateTitle : "Medicine Bill",
        logoUrl = setting?.BillTemplateLogoUrl ?? "",
        footer = !string.IsNullOrWhiteSpace(setting?.BillTemplateFooter) ? setting.BillTemplateFooter : "Thank you for choosing our pharmacy.",
        terms = setting?.BillTemplateTerms ?? "",
        showPatientContact = setting?.BillTemplateShowPatientContact ?? true,
        showGender = setting?.BillTemplateShowGender ?? true,
        showBatch = setting?.BillTemplateShowBatch ?? true,
        showGst = setting?.BillTemplateShowGst ?? true,
        revision = setting?.BillTemplateRevision ?? 1
    };

    private static string? ApplyBillTemplate(PharmacyBranchSetting setting, BillTemplateDto bt)
    {
        var template = (bt.Template ?? "classic").Trim().ToLowerInvariant();
        if (template is not ("classic" or "compact"))
            return "Bill template must be 'classic' or 'compact'.";

        var title = (bt.Title ?? "Medicine Bill").Trim();
        if (title.Length == 0 || title.Length > 80 || ContainsMarkup(title))
            return "Bill title must be 1–80 plain-text characters.";

        var footer = (bt.Footer ?? "Thank you for choosing our pharmacy.").Trim();
        if (footer.Length > 200 || ContainsMarkup(footer))
            return "Bill footer must be at most 200 plain-text characters.";

        var terms = (bt.Terms ?? string.Empty).Trim();
        if (terms.Length > 1000 || ContainsMarkup(terms))
            return "Bill terms must be at most 1000 plain-text characters.";

        var logoUrl = string.IsNullOrWhiteSpace(bt.LogoUrl) ? null : bt.LogoUrl.Trim();
        if (logoUrl is not null)
        {
            if (logoUrl.Length > 500)
                return "Logo URL is too long.";

            var isControlledUpload = logoUrl.StartsWith($"/uploads/pharmacy-logos/{setting.PharmacyId}/", StringComparison.OrdinalIgnoreCase);
            var isHttps = Uri.TryCreate(logoUrl, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps;
            if (!isControlledUpload && !isHttps)
                return "Logo URL must be an HTTPS URL or an uploaded pharmacy logo.";
        }

        var changed =
            setting.BillTemplateType != template ||
            setting.BillTemplateTitle != title ||
            setting.BillTemplateLogoUrl != logoUrl ||
            setting.BillTemplateFooter != footer ||
            setting.BillTemplateTerms != (terms.Length == 0 ? null : terms) ||
            setting.BillTemplateShowPatientContact != bt.ShowPatientContact ||
            setting.BillTemplateShowGender != bt.ShowGender ||
            setting.BillTemplateShowBatch != bt.ShowBatch ||
            setting.BillTemplateShowGst != bt.ShowGst;

        setting.BillTemplateType = template;
        setting.BillTemplateTitle = title;
        setting.BillTemplateLogoUrl = logoUrl;
        setting.BillTemplateFooter = footer;
        setting.BillTemplateTerms = terms.Length == 0 ? null : terms;
        setting.BillTemplateShowPatientContact = bt.ShowPatientContact;
        setting.BillTemplateShowGender = bt.ShowGender;
        setting.BillTemplateShowBatch = bt.ShowBatch;
        setting.BillTemplateShowGst = bt.ShowGst;

        if (changed)
            setting.BillTemplateRevision = Math.Max(1, setting.BillTemplateRevision) + 1;

        return null;
    }

    private static bool ContainsMarkup(string value) =>
        value.Contains('<') || value.Contains('>');
}
