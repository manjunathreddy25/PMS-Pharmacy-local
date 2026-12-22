using AuthDemo.Data;
using AuthDemo.DTOs;
using ClosedXML.Excel;
using QuestPDF.Fluent;
using QuestPDF.Helpers;
using QuestPDF.Infrastructure;
using AuthDemo.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using AuthDemo.Helpers;
using AuthDemo.Services;
using AuthDemo.Services.Interfaces;
using System.Security.Claims;

namespace AuthDemo.Controllers;

[ApiController]
[Route("api/pharmacy-super-admin")]
[Authorize(Roles = "PharmacySuperAdmin")]
public class PharmacySuperAdminController : ControllerBase
{
    private readonly AppDbContext _db;
    private readonly IEmailService _emailService;
    private readonly IConfiguration _configuration;
    private readonly PmsCashfreeSupport _cashfreeSupport;
    private readonly SubscriptionEntitlementService _entitlementService;
    private readonly IPharmacyRealtimeNotifier? _realtime;
    private readonly ILogger<PharmacySuperAdminController>? _logger;

    // Pharmacy Admin sidebar modules. Super Admin grants View/Create/Edit/Delete
    // only against these modules; no hidden/internal API module names are exposed.
    private static readonly string[] PermissionModules =
        AuthDemo.Constants.PermissionModules.PharmacyAdmin;

    private sealed record AssignableAdminRole(int RoleId, string RoleName, string Description);

    private static readonly AssignableAdminRole[] AssignableAdminRoles =
    {
        new(4, "Pharmacy Admin", "Full pharmacy administration access"),
        new(2, "Branch Manager", "Branch-level pharmacy operations and staff management"),
        new(3, "Inventory & Billing Admin", "Inventory, supplier, purchase order, and billing administration")
    };

    private static bool IsSuperAdminRoleName(string? roleName)
    {
        if (string.IsNullOrWhiteSpace(roleName))
            return false;
        var normalized = roleName.Trim().Replace(" ", string.Empty).ToLowerInvariant();
        return normalized.Contains("superadmin") || normalized == "platformadmin";
    }

    private static AssignableAdminRole? ResolveAssignableRole(int? roleId, string? roleName)
    {
        if (roleId.HasValue && roleName is not null)
        {
            return AssignableAdminRoles.FirstOrDefault(r =>
                r.RoleId == roleId.Value &&
                string.Equals(r.RoleName, roleName.Trim(), StringComparison.OrdinalIgnoreCase));
        }
        if (roleId.HasValue)
            return AssignableAdminRoles.FirstOrDefault(r => r.RoleId == roleId.Value);
        if (!string.IsNullOrWhiteSpace(roleName))
            return AssignableAdminRoles.FirstOrDefault(r =>
                string.Equals(r.RoleName, roleName.Trim(), StringComparison.OrdinalIgnoreCase));
        return null;
    }

    private void SetNoCacheHeaders()
    {
        Response.Headers["Cache-Control"] = "no-store, private";
        Response.Headers["Pragma"] = "no-cache";
        Response.Headers["Expires"] = "0";
    }

    public PharmacySuperAdminController(
        AppDbContext db,
        IEmailService emailService,
        IConfiguration configuration,
        PmsCashfreeSupport cashfreeSupport,
        SubscriptionEntitlementService entitlementService,
        IPharmacyRealtimeNotifier? realtime = null,
        ILogger<PharmacySuperAdminController>? logger = null)
    {
        _db = db;
        _emailService = emailService;
        _configuration = configuration;
        _cashfreeSupport = cashfreeSupport;
        _entitlementService = entitlementService;
        _realtime = realtime;
        _logger = logger;
    }

    // ============================================================
    // COMMON
    // ============================================================

    private int CurrentUserId()
    {
        var value =
            User.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        return int.TryParse(value, out var id)
            ? id
            : 0;
    }

    private string CurrentUserName()
    {
        return User.FindFirst(ClaimTypes.Name)?.Value
               ?? User.FindFirst(ClaimTypes.Email)?.Value
               ?? "Pharmacy Super Admin";
    }

    private string GetClientIpAddress()
    {
        // When the API is behind ngrok / reverse proxy, the original
        // client IP is normally forwarded in X-Forwarded-For.
        var forwardedFor =
            Request.Headers["X-Forwarded-For"]
                .FirstOrDefault();

        if (!string.IsNullOrWhiteSpace(forwardedFor))
        {
            var firstIp =
                forwardedFor
                    .Split(',')
                    .FirstOrDefault()?
                    .Trim();

            if (!string.IsNullOrWhiteSpace(firstIp))
                return firstIp;
        }

        // Some proxies provide X-Real-IP instead.
        var realIp =
            Request.Headers["X-Real-IP"]
                .FirstOrDefault();

        if (!string.IsNullOrWhiteSpace(realIp))
            return realIp.Trim();

        var remoteIp =
            HttpContext.Connection.RemoteIpAddress;

        if (remoteIp == null)
            return string.Empty;

        if (remoteIp.IsIPv4MappedToIPv6)
            remoteIp = remoteIp.MapToIPv4();

        var ip = remoteIp.ToString();

        // ::1 is IPv6 localhost. Show a familiar complete local IPv4
        // address in local development.
        if (ip == "::1")
            return "127.0.0.1";

        return ip;
    }

    private void AddAudit(
        string action,
        string? systemAction = null,
        int? branchId = null)
    {
        var userId = CurrentUserId();

        if (userId <= 0)
            return;

        _db.AuditLogs.Add(new AuditLog
        {
            UserId = userId,
            UserName = CurrentUserName(),
            Role = "PharmacySuperAdmin",

            BranchId = branchId,

            Action = action,
            SystemAction = systemAction ?? action,

            IsLoginActivity = false,

            IpAddress =
                GetClientIpAddress(),

            Browser =
                Request.Headers.UserAgent.ToString(),

            Device = "Unknown",

            LoginTime = DateTime.UtcNow,
            IsOnline = true,
            Timestamp = DateTime.UtcNow
        });
    }

    // Phase 2: legacy CMS hospital listing, status changes, and hospital-branch
    // routes were removed. Pharmacy and branch read APIs remain below.

    // ============================================================
    // ALL STANDALONE PHARMACY BRANCHES
    // GET /api/pharmacy-super-admin/branches
    // ============================================================

    [HttpGet("branches")]
    public async Task<IActionResult> AllBranches(
        [FromQuery] string? search,
        [FromQuery] int? pharmacyId,
        [FromQuery] bool? isActive,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 10)
    {
        page = Math.Max(page, 1);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var query =
            _db.Branches
                .AsNoTracking()
                .Where(x => x.PharmacyId.HasValue)
                .AsQueryable();

        if (pharmacyId.HasValue)
            query = query.Where(x => x.PharmacyId == pharmacyId.Value);

        if (isActive.HasValue)
            query = query.Where(x => x.IsActive == isActive.Value);

        if (!string.IsNullOrWhiteSpace(search))
        {
            var keyword = search.Trim();

            query = query.Where(x =>
                (x.Name ?? "").Contains(keyword) ||
                (x.Address ?? "").Contains(keyword) ||
                (x.City ?? "").Contains(keyword) ||
                (x.State ?? "").Contains(keyword) ||
                (x.District ?? "").Contains(keyword) ||
                (x.Country ?? "").Contains(keyword) ||
                (x.PostalCode ?? "").Contains(keyword) ||
                (x.Email ?? "").Contains(keyword) ||
                (x.Phone ?? "").Contains(keyword) ||
                (x.Pharmacy != null
                    ? (x.Pharmacy.Name ?? "")
                    : "").Contains(keyword));
        }

        var total = await query.CountAsync();

        var rows = await query
            .OrderBy(x => x.PharmacyId)
            .ThenBy(x => x.Name)
            .ThenBy(x => x.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(x => new
            {
                x.Id,
                x.PharmacyId,
                BranchNumber = _db.PharmacyBranchIdentities
                    .Where(identity => identity.ExistingBranchId == x.Id &&
                                       identity.PharmacyId == x.PharmacyId)
                    .Select(identity => (int?)identity.BranchId)
                    .FirstOrDefault(),
                PharmacyName = x.Pharmacy != null
                    ? x.Pharmacy.Name
                    : string.Empty,
                BranchName = x.Name,
                x.Address,
                x.City,
                x.State,
                x.District,
                x.Country,
                x.PostalCode,
                x.Phone,
                x.Email,
                x.IsActive,
                x.CreatedAt
            })
            .ToListAsync();

        var branches = rows.Select(x => new
        {
            x.Id,
            x.PharmacyId,
            x.BranchNumber,
            x.PharmacyName,
            x.BranchName,

            Location = string.Join(
                ", ",
                new[]
                {
                    x.Address,
                    x.City,
                    x.District,
                    x.State,
                    x.Country,
                    x.PostalCode
                }
                .Where(v => !string.IsNullOrWhiteSpace(v))),

            Contact = x.Phone ?? string.Empty,
            Email = x.Email ?? string.Empty,
            Status = x.IsActive ? "Active" : "Inactive",
            x.IsActive,
            x.CreatedAt
        }).ToList();

        return Ok(new
        {
            Success = true,
            Total = total,
            Page = page,
            PageSize = pageSize,
            Branches = branches
        });
    }


    // ============================================================
    // CREATE STANDALONE PHARMACY BRANCH
    // POST /api/pharmacy-super-admin/branches
    //
    // Super Admin version. The Pharmacy Admin controller should
    // derive PharmacyId from the authenticated Admin instead.
    // ============================================================

    // Super Admin cannot create branches. Pharmacy Admin owns branch creation.

    // ============================================================
    // UPDATE STANDALONE PHARMACY BRANCH
    // PUT /api/pharmacy-super-admin/branches/{id}
    // ============================================================




    // ============================================================
    // BRANCH STATUS
    // PATCH /api/pharmacy-super-admin/branches/{id}/status
    // ============================================================




    // ============================================================
    // DELETE STANDALONE PHARMACY BRANCH
    // DELETE /api/pharmacy-super-admin/branches/{id}
    // ============================================================






    // ============================================================
    // MEDICINES FOR SUPER ADMIN
    // GET /api/pharmacy-super-admin/medicines
    //
    // This endpoint avoids the scoped MedicineController
    // permission problem shown in the frontend.
    // ============================================================



    // ============================================================
    // MEDICINE STATUS
    // PATCH /api/pharmacy-super-admin/medicines/{id}/status
    // ============================================================



    // ============================================================
    // PHARMACY + BRANCH OVERVIEW
    // GET /api/pharmacy-super-admin/pharmacies/overview
    // ============================================================

    [HttpGet("pharmacies/overview")]
    public async Task<IActionResult> PharmacyOverview()
    {
        var pharmacies = await _db.Pharmacies
            .AsNoTracking()
            .OrderBy(x => x.Name)
            .Select(x => new
            {
                x.Id,
                PharmacyName = x.Name,
                x.Name,
                x.Email,
                x.Phone,
                x.Address,
                x.City,
                x.State,
                x.District,
                x.Country,
                x.PostalCode,
                x.IsActive,
                x.CreatedAt,

                Branches = x.Branches
                    .OrderBy(b => b.Name)
                    .Select(b => new
                    {
                        b.Id,
                        BranchName = b.Name,
                        b.Phone,
                        b.Email,
                        b.Address,
                        b.City,
                        b.State,
                        b.District,
                        b.Country,
                        b.PostalCode,
                        b.IsActive,
                        Status = b.IsActive ? "Active" : "Inactive",
                        b.CreatedAt
                    })
                    .ToList(),

                Admins = _db.Users
                    .Where(u =>
                        u.Role == "PharmacyAdmin" &&
                        u.PharmacyId == x.Id)
                    .OrderBy(u => u.Name)
                    .Select(u => new
                    {
                        u.Id,
                        u.Name,
                        u.Email,
                        u.MobileNumber,
                        u.IsActive,
                        u.AccountStatus,
                        Status = u.IsActive ? "Active" : "Inactive"
                    })
                    .ToList()
            })
            .ToListAsync();

        var result = pharmacies.Select(x => new
        {
            x.Id,
            x.PharmacyName,
            x.Name,
            x.Email,
            x.Phone,
            x.Address,
            x.City,
            x.State,
            x.District,
            x.Country,
            x.PostalCode,
            x.IsActive,
            x.CreatedAt,

            TotalBranches = x.Branches.Count,
            ActiveBranches = x.Branches.Count(b => b.IsActive),
            InactiveBranches = x.Branches.Count(b => !b.IsActive),

            TotalAdmins = x.Admins.Count,
            x.Admins,
            x.Branches
        }).ToList();

        return Ok(new
        {
            Success = true,
            TotalPharmacies = result.Count,
            TotalBranches = result.Sum(x => x.TotalBranches),
            Pharmacies = result
        });
    }


    // ============================================================
    // CREATE PHARMACY ADMIN
    // POST /api/pharmacy-super-admin/admins
    //
    // Creates the standalone PharmacyTenant and its Admin.
    // It does NOT create a Hospital or Branch.
    // ============================================================

    [HttpPost("admins")]
    public async Task<IActionResult> CreateAdmin([FromBody] CreatePharmacyAdminDto dto)
    {
        if (dto == null) return BadRequest(new { Success = false, Message = "Request body is required." });
        var name = dto.Name?.Trim() ?? string.Empty;
        var email = dto.Email?.Trim().ToLowerInvariant() ?? string.Empty;
        var mobile = string.IsNullOrWhiteSpace(dto.MobileNumber) ? null : dto.MobileNumber.Trim();
        if (string.IsNullOrWhiteSpace(name) || string.IsNullOrWhiteSpace(email)) return BadRequest(new { Success = false, Message = "Admin name and email are required." });
        if (await _db.Users.AnyAsync(x => x.Email != null && x.Email.ToLower() == email)) return Conflict(new { Success = false, Message = "Email already exists." });
        if (mobile != null && await _db.Users.AnyAsync(x => x.MobileNumber == mobile)) return Conflict(new { Success = false, Message = "Mobile number already exists." });

        // Permissions are user-specific in this PMS.
        // No permission role/template is required for authorization.
        var temporaryPassword = PasswordGenerator.Generate(16);

        var admin = new User
        {
            Name = name,
            Email = email,
            MobileNumber = mobile,

            // Pharmacy Admin personal address
            Address = dto.Address?.Trim(),
            City = dto.City?.Trim(),
            State = dto.State?.Trim(),
            Country = dto.Country?.Trim(),
            PostalCode = dto.PostalCode?.Trim(),

            PasswordHash = BCrypt.Net.BCrypt.HashPassword(temporaryPassword),
            Role = "PharmacyAdmin",
            AssignedRoleId = 4,
            AssignedRoleName = "Pharmacy Admin",

            // Pharmacy will be assigned separately
            PharmacyId = null,

            BranchId = null,

            AccountStatus = "Pending",
            CreatedByUserId = CurrentUserId(),
            IsActive = true,
            MustChangePassword = true,
            CreatedAt = DateTime.UtcNow
        };

        await using var tx = _db.Database.IsRelational()
            ? await _db.Database.BeginTransactionAsync()
            : null;

        _db.Users.Add(admin);
        AddAudit("Create Pharmacy Admin", $"Unassigned Pharmacy Admin '{email}' created.");
        await _db.SaveChangesAsync();

        // Every new Pharmacy Admin starts with all applicable user permissions TRUE.
        // Super Admin can change these later per user.
        var adminDefaultPermissions = PermissionModules
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Select(module => new UserPermission
            {
                UserId = admin.Id,

                Module = module,
                CanView = true,
                CanCreate = true,
                CanEdit = true,
                CanDelete = true,
                AssignedByUserId = CurrentUserId(),
                UpdatedAt = DateTime.UtcNow
            })
            .ToList();

        _db.UserPermissions.AddRange(adminDefaultPermissions);
        await _db.SaveChangesAsync();

        if (tx != null)
            await tx.CommitAsync();

        if (_realtime != null)
            try { await _realtime.PublishSuperAdminReportsChangedAsync(new[] { "admins", "reports" }, admin.PharmacyId); } catch { }

        var loginUrl = _configuration["PharmacyFrontend:LoginUrl"];
        var emailSent = false; string? emailWarning = null;
        if (string.IsNullOrWhiteSpace(loginUrl)) emailWarning = "Admin created, but frontend login URL is not configured.";
        else try { await _emailService.SendPharmacyAdminWelcomeEmailAsync(admin.Email!, admin.Name ?? "Pharmacy Admin", temporaryPassword, loginUrl); emailSent = true; }

            catch (Exception ex)
            {
                Console.WriteLine(
                    "EMAIL SENDING FAILED: " + ex.ToString());

                emailWarning =
                    "Admin created, but welcome email could not be sent.";
            }

        return CreatedAtAction(nameof(GetAdmin), new { id = admin.Id }, new
        {
            Success = true,
            Message = emailSent ? "Pharmacy Admin created. Temporary login credentials were emailed. Assign a pharmacy to activate pharmacy access." : "Pharmacy Admin created. Assign a pharmacy to activate pharmacy access. " + emailWarning,
            EmailSent = emailSent,
            Admin = new { admin.Id, AdminName = admin.Name, admin.Email, admin.MobileNumber, admin.Role, admin.PharmacyId, admin.AccountStatus, admin.MustChangePassword }
        });
    }

    // ============================================================
    // GET ALL PHARMACY ADMINS
    // GET /api/pharmacy-super-admin/admins
    // ============================================================

    [HttpGet("admins")]
    public async Task<IActionResult> GetAdmins()
    {
        SetNoCacheHeaders();
        var admins = await _db.Users
            .AsNoTracking()
            .Where(x => x.Role == "PharmacyAdmin")
            .OrderByDescending(x => x.CreatedAt)
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Email,
                x.MobileNumber,
                x.Role,
                RoleId = x.AssignedRoleId ?? 4,
                RoleName = x.AssignedRoleName ?? "Pharmacy Admin",
                x.PharmacyId,
                PharmacyName = x.Pharmacy != null ? x.Pharmacy.Name : string.Empty,
                Pharmacy = x.Pharmacy == null ? null : new
                {
                    x.Pharmacy.Id,
                    x.Pharmacy.Name,
                    x.Pharmacy.Email,
                    x.Pharmacy.Phone,
                    x.Pharmacy.Address,
                    x.Pharmacy.City,
                    x.Pharmacy.State,
                    x.Pharmacy.District,
                    x.Pharmacy.Country,
                    x.Pharmacy.PostalCode,
                    x.Pharmacy.IsActive,
                    x.Pharmacy.CreatedAt,
                    x.Pharmacy.UpdatedAt
                },
                BranchId = x.BranchId.HasValue && x.PharmacyId.HasValue
                    ? _db.PharmacyBranchIdentities
                        .Where(m => m.PharmacyId == x.PharmacyId.Value && m.ExistingBranchId == x.BranchId.Value)
                        .Select(m => (int?)m.BranchId).SingleOrDefault()
                    : null,
                BranchName = x.Branch != null ? x.Branch.Name : string.Empty,
                Branch = x.Branch == null ? null : new
                {
                    Id = _db.PharmacyBranchIdentities
                        .Where(m => m.PharmacyId == x.Branch.PharmacyId && m.ExistingBranchId == x.Branch.Id)
                        .Select(m => (int?)m.BranchId).SingleOrDefault(),
                    x.Branch.Name,
                    x.Branch.Phone,
                    x.Branch.Email,
                    x.Branch.Address,
                    x.Branch.City,
                    x.Branch.State,
                    x.Branch.District,
                    x.Branch.Country,
                    x.Branch.PostalCode,
                    x.Branch.IsMainBranch,
                    x.Branch.IsActive
                },
                x.IsActive,
                x.MustChangePassword,
                x.AccountStatus,
                IsPharmacyAssigned = x.PharmacyId.HasValue && x.AccountStatus == "Active" && x.IsActive,
                PermissionCount = _db.UserPermissions.Count(p => p.UserId == x.Id),
                x.CreatedAt
            })
            .ToListAsync();

        if (admins.Any(x => x.BranchId == null && x.Branch != null || x.Branch?.Id == null && x.Branch != null))
            return StatusCode(500, new { Success = false, Message = "A branch identity mapping is missing. Contact the administrator." });

        return Ok(new { Success = true, Total = admins.Count, Admins = admins });
    }

    // ============================================================
    // GET PHARMACY ADMIN
    // GET /api/pharmacy-super-admin/admins/{id}
    // ============================================================

    [HttpGet("admins/{id:int}")]
    public async Task<IActionResult> GetAdmin(int id)
    {
        var admin = await _db.Users
            .AsNoTracking()
            .Where(x => x.Id == id && x.Role == "PharmacyAdmin")
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Email,
                x.MobileNumber,
                x.Role,
                x.PharmacyId,
                PharmacyName = x.Pharmacy != null ? x.Pharmacy.Name : string.Empty,
                Pharmacy = x.Pharmacy == null ? null : new
                {
                    x.Pharmacy.Id,
                    x.Pharmacy.Name,
                    x.Pharmacy.Email,
                    x.Pharmacy.Phone,
                    x.Pharmacy.Address,
                    x.Pharmacy.City,
                    x.Pharmacy.State,
                    x.Pharmacy.District,
                    x.Pharmacy.Country,
                    x.Pharmacy.PostalCode,
                    x.Pharmacy.IsActive,
                    x.Pharmacy.CreatedAt,
                    x.Pharmacy.UpdatedAt
                },
                BranchId = x.BranchId.HasValue && x.PharmacyId.HasValue
                    ? _db.PharmacyBranchIdentities
                        .Where(m => m.PharmacyId == x.PharmacyId.Value && m.ExistingBranchId == x.BranchId.Value)
                        .Select(m => (int?)m.BranchId).SingleOrDefault()
                    : null,
                BranchName = x.Branch != null ? x.Branch.Name : string.Empty,
                Branch = x.Branch == null ? null : new
                {
                    Id = _db.PharmacyBranchIdentities
                        .Where(m => m.PharmacyId == x.Branch.PharmacyId && m.ExistingBranchId == x.Branch.Id)
                        .Select(m => (int?)m.BranchId).SingleOrDefault(),
                    x.Branch.Name,
                    x.Branch.Phone,
                    x.Branch.Email,
                    x.Branch.Address,
                    x.Branch.City,
                    x.Branch.State,
                    x.Branch.District,
                    x.Branch.Country,
                    x.Branch.PostalCode,
                    x.Branch.IsMainBranch,
                    x.Branch.IsActive
                },
                x.IsActive,
                x.MustChangePassword,
                x.AccountStatus,
                IsPharmacyAssigned = x.PharmacyId.HasValue && x.AccountStatus == "Active" && x.IsActive,
                Permissions = _db.UserPermissions
                    .Where(p => p.UserId == x.Id)
                    .OrderBy(p => p.Module)
                    .Select(p => new { p.Module, p.CanView, p.CanCreate, p.CanEdit, p.CanDelete, p.UpdatedAt })
                    .ToList(),
                x.CreatedAt
            })
            .FirstOrDefaultAsync();

        if (admin == null)
            return NotFound(new { Success = false, Message = "Pharmacy Admin was not found." });

        if (admin.Branch != null && (admin.BranchId == null || admin.Branch.Id == null))
            return StatusCode(500, new { Success = false, Message = "A branch identity mapping is missing. Contact the administrator." });

        return Ok(new { Success = true, Admin = admin });
    }

    // ============================================================
    // USER-SPECIFIC PHARMACY ADMIN PERMISSIONS
    // Super Admin controls exactly what this Admin can access.
    // ============================================================
    [HttpGet("admins/{id:int}/permissions")]
    public async Task<IActionResult> GetAdminPermissions(int id)
    {
        SetNoCacheHeaders();
        var admin = await _db.Users.AsNoTracking()
            .Where(x => x.Id == id && x.Role == "PharmacyAdmin")
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Email,
                x.MobileNumber,
                x.Role,
                RoleId = x.AssignedRoleId ?? 4,
                RoleName = x.AssignedRoleName ?? "Pharmacy Admin",
                x.PharmacyId,
                PharmacyName = x.Pharmacy != null ? x.Pharmacy.Name : string.Empty
            })
            .FirstOrDefaultAsync();

        if (admin == null)
            return NotFound(new { Success = false, Message = "Pharmacy Admin was not found." });

        var saved = await _db.UserPermissions.AsNoTracking()
            .Where(x => x.UserId == id).ToListAsync();

        var permissions = PermissionModules.Select(module =>
        {
            var p = saved.FirstOrDefault(x => string.Equals(x.Module, module, StringComparison.OrdinalIgnoreCase));
            return new
            {
                Module = module,
                CanView = p?.CanView ?? true,
                CanCreate = p?.CanCreate ?? true,
                CanEdit = p?.CanEdit ?? true,
                CanDelete = p?.CanDelete ?? true,
                UpdatedAt = p?.UpdatedAt
            };
        }).ToList();

        return Ok(new
        {
            Success = true,
            UserId = admin.Id,
            Name = admin.Name,
            Email = admin.Email,
            MobileNumber = admin.MobileNumber,
            Role = admin.Role,
            RoleId = admin.RoleId,
            RoleName = admin.RoleName,
            PharmacyId = admin.PharmacyId,
            PharmacyName = admin.PharmacyName,
            Permissions = permissions
        });
    }

    [HttpPut("admins/{id:int}/permissions")]
    public async Task<IActionResult> SaveAdminPermissions(int id, [FromBody] List<UserPermissionUpdateDto> dto)
    {
        var admin = await _db.Users.FirstOrDefaultAsync(x => x.Id == id && x.Role == "PharmacyAdmin");
        if (admin == null) return NotFound(new { Success = false, Message = "Pharmacy Admin was not found." });
        if (dto == null) return BadRequest(new { Success = false, Message = "Permissions are required." });

        var invalid = dto.Where(x => string.IsNullOrWhiteSpace(x.Module) ||
            !PermissionModules.Contains(x.Module.Trim(), StringComparer.OrdinalIgnoreCase))
            .Select(x => x.Module).ToList();
        if (invalid.Count > 0) return BadRequest(new { Success = false, Message = "Invalid permission module.", Modules = invalid });

        var duplicates = dto.Where(x => !string.IsNullOrWhiteSpace(x.Module))
            .GroupBy(x => x.Module.Trim(), StringComparer.OrdinalIgnoreCase)
            .Where(g => g.Count() > 1).Select(g => g.Key).ToList();
        if (duplicates.Count > 0) return BadRequest(new { Success = false, Message = "Duplicate permission modules are not allowed.", Modules = duplicates });

        await using var tx = _db.Database.IsRelational()
            ? await _db.Database.BeginTransactionAsync()
            : null;

        var existing = await _db.UserPermissions.Where(x => x.UserId == id).ToListAsync();
        var byModule = existing.ToDictionary(x => x.Module, StringComparer.OrdinalIgnoreCase);
        var requested = dto.ToDictionary(x => x.Module.Trim(), StringComparer.OrdinalIgnoreCase);

        foreach (var module in PermissionModules)
        {
            var values = requested.TryGetValue(module, out var supplied) ? supplied : null;
            if (!byModule.TryGetValue(module, out var permission))
            {
                permission = new UserPermission { UserId = id, Module = module };
                _db.UserPermissions.Add(permission);
            }
            // Missing module in the request must NOT become false.
            // New/missing rows start TRUE; existing omitted rows keep their values.
            if (values != null)
            {
                permission.CanView = values.CanView;
                permission.CanCreate = values.CanCreate;
                permission.CanEdit = values.CanEdit;
                permission.CanDelete = values.CanDelete;
            }
            else if (!byModule.ContainsKey(module))
            {
                permission.CanView = true;
                permission.CanCreate = true;
                permission.CanEdit = true;
                permission.CanDelete = true;
            }
            permission.AssignedByUserId = CurrentUserId();
            permission.UpdatedAt = DateTime.UtcNow;
        }

        AddAudit(
            "Update Admin Permissions",
            $"Updated permissions for Pharmacy Admin ID {id} ({admin.Email}).",
            branchId: admin.BranchId);

        await _db.SaveChangesAsync();
        if (tx != null)
            await tx.CommitAsync();

        if (_realtime != null)
            try { await _realtime.PublishPermissionsUpdatedAsync(admin.Id, admin.PharmacyId, admin.AssignedRoleId ?? 4, admin.AssignedRoleName ?? "Pharmacy Admin"); } catch { }

        return Ok(new
        {
            Success = true,
            Message = "Pharmacy Admin user permissions updated successfully.",
            UserId = admin.Id,
            Name = admin.Name,
            RoleId = admin.AssignedRoleId ?? 4,
            RoleName = admin.AssignedRoleName ?? "Pharmacy Admin"
        });
    }

    [HttpGet("admins/{id:int}/role")]
    public async Task<IActionResult> GetAdminRole(int id)
    {
        SetNoCacheHeaders();
        var admin = await _db.Users.AsNoTracking()
            .Where(x => x.Id == id && x.Role == "PharmacyAdmin")
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Email,
                RoleId = x.AssignedRoleId ?? 4,
                RoleName = x.AssignedRoleName ?? "Pharmacy Admin",
                x.PharmacyId
            })
            .FirstOrDefaultAsync();

        if (admin == null)
            return NotFound(new { Success = false, Message = "Pharmacy Admin was not found." });

        return Ok(new
        {
            Success = true,
            UserId = admin.Id,
            Name = admin.Name,
            Email = admin.Email,
            RoleId = admin.RoleId,
            RoleName = admin.RoleName,
            PharmacyId = admin.PharmacyId,
            AvailableRoles = AssignableAdminRoles
        });
    }

    [HttpPut("admins/{id:int}/role")]
    public async Task<IActionResult> AssignAdminRole(int id, [FromBody] AssignAdminRoleDto dto)
    {
        if (dto == null || (!dto.RoleId.HasValue && string.IsNullOrWhiteSpace(dto.RoleName)))
            return BadRequest(new { Success = false, Message = "RoleId or RoleName is required." });

        if (IsSuperAdminRoleName(dto.RoleName) || dto.RoleId == 1)
            return StatusCode(StatusCodes.Status403Forbidden, new
            {
                Success = false,
                Message = "Super Admin roles cannot be assigned to Pharmacy Admin users."
            });

        var resolvedRole = ResolveAssignableRole(dto.RoleId, dto.RoleName);
        if (resolvedRole == null)
            return BadRequest(new
            {
                Success = false,
                Message = "Invalid or unsupported Pharmacy Admin role.",
                AvailableRoles = AssignableAdminRoles
            });

        var admin = await _db.Users.FirstOrDefaultAsync(x => x.Id == id && x.Role == "PharmacyAdmin");
        if (admin == null)
            return NotFound(new { Success = false, Message = "Pharmacy Admin was not found." });

        await using var tx = _db.Database.IsRelational()
            ? await _db.Database.BeginTransactionAsync()
            : null;

        admin.AssignedRoleId = resolvedRole.RoleId;
        admin.AssignedRoleName = resolvedRole.RoleName;

        AddAudit(
            "Assign Admin Role",
            $"Assigned role '{resolvedRole.RoleName}' (ID {resolvedRole.RoleId}) to Pharmacy Admin ID {id}.",
            branchId: admin.BranchId);

        await _db.SaveChangesAsync();
        if (tx != null)
            await tx.CommitAsync();

        if (_realtime != null)
            try { await _realtime.PublishPermissionsUpdatedAsync(admin.Id, admin.PharmacyId, resolvedRole.RoleId, resolvedRole.RoleName); } catch { }

        return Ok(new
        {
            Success = true,
            Message = "Pharmacy Admin role updated successfully.",
            UserId = admin.Id,
            Name = admin.Name,
            RoleId = resolvedRole.RoleId,
            RoleName = resolvedRole.RoleName
        });
    }

    [HttpGet("admins/{id:int}/access")]
    public async Task<IActionResult> GetAdminAccess(int id)
    {
        SetNoCacheHeaders();
        var admin = await _db.Users.AsNoTracking()
            .Where(x => x.Id == id && x.Role == "PharmacyAdmin")
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Email,
                x.MobileNumber,
                RoleId = x.AssignedRoleId ?? 4,
                RoleName = x.AssignedRoleName ?? "Pharmacy Admin",
                x.PharmacyId,
                PharmacyName = x.Pharmacy != null ? x.Pharmacy.Name : string.Empty
            })
            .FirstOrDefaultAsync();

        if (admin == null)
            return NotFound(new { Success = false, Message = "Pharmacy Admin was not found." });

        var saved = await _db.UserPermissions.AsNoTracking()
            .Where(x => x.UserId == id)
            .ToListAsync();

        var permissions = PermissionModules.Select(module =>
        {
            var p = saved.FirstOrDefault(x => string.Equals(x.Module, module, StringComparison.OrdinalIgnoreCase));
            return new
            {
                Module = module,
                CanView = p?.CanView ?? true,
                CanCreate = p?.CanCreate ?? true,
                CanEdit = p?.CanEdit ?? true,
                CanDelete = p?.CanDelete ?? true,
                UpdatedAt = p?.UpdatedAt
            };
        }).ToList();

        return Ok(new
        {
            Success = true,
            Admin = new
            {
                admin.Id,
                admin.Name,
                admin.Email,
                admin.MobileNumber,
                admin.RoleId,
                admin.RoleName,
                admin.PharmacyId,
                admin.PharmacyName
            },
            Permissions = permissions
        });
    }

    // ============================================================
    // UPDATE PHARMACY ADMIN
    // PUT /api/pharmacy-super-admin/admins/{id}
    // ============================================================

    [HttpPut("admins/{id:int}")]
    public async Task<IActionResult> UpdateAdmin(
      int id,
      [FromBody] UpdatePharmacyAdminDto dto)
    {
        var admin =
            await _db.Users.FirstOrDefaultAsync(x =>
                x.Id == id &&
                x.Role == "PharmacyAdmin");

        if (admin == null)
        {
            return NotFound(new
            {
                Success = false,
                Message = "Pharmacy Admin was not found."
            });
        }

        // These fields are nullable in the shared update DTO; reject missing
        // values instead of throwing and returning HTTP 500.
        if (string.IsNullOrWhiteSpace(dto.Name) ||
            string.IsNullOrWhiteSpace(dto.Email))
        {
            return BadRequest(new
            {
                Success = false,
                Message = "Name and email are required when updating a Pharmacy Admin."
            });
        }

        var normalizedEmail =
            dto.Email.Trim().ToLowerInvariant();

        var normalizedMobile =
            dto.MobileNumber?.Trim();

        var emailExists =
            await _db.Users.AnyAsync(x =>
                x.Id != id &&
                x.Email != null &&
                x.Email.ToLower() == normalizedEmail);

        if (emailExists)
        {
            return Conflict(new
            {
                Success = false,
                Message = "Email already exists."
            });
        }

        if (!string.IsNullOrWhiteSpace(normalizedMobile))
        {
            var mobileExists =
                await _db.Users.AnyAsync(x =>
                    x.Id != id &&
                    x.MobileNumber == normalizedMobile);

            if (mobileExists)
            {
                return Conflict(new
                {
                    Success = false,
                    Message = "Mobile number already exists."
                });
            }
        }

        admin.Name = dto.Name.Trim();
        admin.Email = normalizedEmail;
        admin.MobileNumber = normalizedMobile;
        admin.IsActive = dto.IsActive ?? admin.IsActive;

        AddAudit(
            "Update Pharmacy Admin",
            $"Pharmacy Admin ID {id} updated",
            branchId: admin.BranchId);

        await _db.SaveChangesAsync();

        if (_realtime != null)
            try { await _realtime.PublishSuperAdminReportsChangedAsync(new[] { "admins", "reports" }, admin.PharmacyId); } catch { }

        return Ok(new
        {
            Success = true,
            Message = "Pharmacy Admin updated successfully."
        });
    }

    // ============================================================
    // PERMANENTLY DELETE PHARMACY ADMIN
    // DELETE /api/pharmacy-super-admin/admins/{id}
    // ============================================================

    [HttpDelete("admins/{id:int}")]
    public async Task<IActionResult> DeleteAdmin(
        int id)
    {
        var admin =
            await _db.Users.FirstOrDefaultAsync(x =>
                x.Id == id &&
                x.Role == "PharmacyAdmin");

        if (admin == null)
        {
            return NotFound(new
            {
                Success = false,
                Message =
                    "Pharmacy Admin was not found."
            });
        }

        var permissions = await _db.UserPermissions
            .Where(x => x.UserId == id)
            .ToListAsync();
        _db.UserPermissions.RemoveRange(permissions);

        var notificationStates = await _db.PharmacyNotificationUserStates
            .Where(x => x.UserId == id)
            .ToListAsync();
        _db.PharmacyNotificationUserStates.RemoveRange(notificationStates);

        _db.Users.Remove(admin);

        AddAudit(
            "Delete Pharmacy Admin",
            $"Pharmacy Admin ID {id} permanently deleted",
            branchId: admin.BranchId);

        await _db.SaveChangesAsync();

        return NoContent();
    }

    // ============================================================
    // ASSIGN PHARMACY + BRANCH TO PHARMACY ADMIN
    // PUT /api/pharmacy-super-admin/admins/{id}/pharmacy-assignment
    // ============================================================

    // Manual assignment removed: registration assigns the logged-in Admin automatically.

    [HttpPatch("admins/{id:int}/status")]
    public async Task<IActionResult> ChangeStatus(
        int id,
        [FromBody] StatusDto dto)
    {
        var admin =
            await _db.Users.FirstOrDefaultAsync(x =>
                x.Id == id &&
                x.Role == "PharmacyAdmin");

        if (admin == null)
        {
            return NotFound(new
            {
                Success = false,
                Message =
                    "Pharmacy Admin was not found."
            });
        }

        if (dto.IsActive &&
            !admin.IsActive &&
            admin.PharmacyId.HasValue)
        {
            var limitError = await _entitlementService.CheckAdminLimitAsync(admin.PharmacyId.Value);
            if (limitError != null)
                return limitError;
        }

        if (dto.IsActive &&
            admin.PharmacyId.HasValue &&
            admin.BranchId.HasValue)
        {
            var anotherActiveAdmin =
                await _db.Users.AnyAsync(x =>
                    x.Id != id &&
                    x.Role ==
                    "PharmacyAdmin" &&
                    x.PharmacyId ==
                    admin.PharmacyId &&
                    x.BranchId ==
                    admin.BranchId &&
                    x.IsActive);

            if (anotherActiveAdmin)
            {
                return Conflict(new
                {
                    Success = false,

                    Message =
                        "Another active Pharmacy Admin already exists for this branch."
                });
            }
        }

        admin.IsActive = dto.IsActive;

        AddAudit(
            "Change Admin Status",
            $"Pharmacy Admin ID {id} changed to {(dto.IsActive ? "Active" : "Inactive")}",
            branchId: admin.BranchId);

        await _db.SaveChangesAsync();

        if (_realtime != null)
            try { await _realtime.PublishSuperAdminReportsChangedAsync(new[] { "admins", "reports" }, admin.PharmacyId); } catch { }

        return Ok(new
        {
            Success = true,

            Message = dto.IsActive
                ? "Pharmacy Admin activated successfully."
                : "Pharmacy Admin deactivated successfully."
        });
    }

    // ============================================================
    // RESET ADMIN PASSWORD
    // POST /api/pharmacy-super-admin/admins/{id}/reset-password
    // ============================================================

    [HttpPost(
        "admins/{id:int}/reset-password")]
    public async Task<IActionResult> ResetPassword(
        int id,
        [FromBody] ResetPasswordDto dto)
    {
        var admin =
            await _db.Users.FirstOrDefaultAsync(x =>
                x.Id == id &&
                x.Role == "PharmacyAdmin");

        if (admin == null)
        {
            return NotFound(new
            {
                Success = false,
                Message =
                    "Pharmacy Admin was not found."
            });
        }

        if (!IsStrongPassword(dto.NewPassword))
        {
            return BadRequest(new
            {
                Success = false,

                Message =
                    "Password must contain at least 8 characters, one uppercase letter, one lowercase letter, one number and one special character."
            });
        }

        admin.PasswordHash =
            BCrypt.Net.BCrypt.HashPassword(
                dto.NewPassword);

        admin.MustChangePassword = true;

        admin.PasswordResetOtpHash = null;
        admin.PasswordResetOtpExpiresAt = null;
        admin.PasswordResetOtpLastSentAt = null;
        admin.PasswordResetOtpAttempts = 0;
        admin.PasswordResetTokenHash = null;
        admin.PasswordResetTokenExpiresAt = null;

        AddAudit(
            "Reset Admin Password",
            $"Password reset for Pharmacy Admin ID {id}",
            branchId: admin.BranchId);

        await _db.SaveChangesAsync();

        if (_realtime != null)
            try { await _realtime.PublishSuperAdminReportsChangedAsync(new[] { "admins", "reports" }, admin.PharmacyId); } catch { }

        return Ok(new
        {
            Success = true,

            Message =
                "Pharmacy Admin password reset successfully."
        });
    }

    // ============================================================
    // SYSTEM SETTINGS
    // GET /api/pharmacy-super-admin/settings
    // ============================================================

    [HttpGet("settings")]
    public async Task<IActionResult> GetSettings()
    {
        var settings =
            await _db.PharmacySystemSettings
                .AsNoTracking()
                .OrderBy(x => x.Id)
                .FirstOrDefaultAsync();

        if (settings == null)
        {
            return Ok(new
            {
                Success = true,

                Settings = new
                {
                    AppName = "PMS",

                    Timezone =
                        "Asia/Kolkata",

                    Currency = "INR",

                    IsEnabled = true,

                    Status = "Enabled",

                    ConfigurationNotes =
                        string.Empty
                }
            });
        }

        return Ok(new
        {
            Success = true,

            Settings = new
            {
                settings.Id,

                settings.AppName,

                settings.Timezone,

                settings.Currency,

                settings.IsEnabled,

                Status = settings.IsEnabled
                    ? "Enabled"
                    : "Disabled",

                settings.ConfigurationNotes,

                HasCustomLogo = settings.LogoData != null && settings.LogoData.Length > 0,

                LogoFileName = settings.LogoFileName,

                LogoContentType = settings.LogoContentType,

                LogoUpdatedAt = settings.LogoUpdatedAt,

                LogoUrl = settings.LogoData != null && settings.LogoData.Length > 0
                    ? $"/api/public/branding/logo?v={settings.LogoUpdatedAt?.Ticks ?? settings.UpdatedAt.Ticks}"
                    : null,

                settings.UpdatedAt,

                LastUpdatedAt = settings.UpdatedAt,

                RowVersion = settings.UpdatedAt.Ticks.ToString(),

                settings.UpdatedByUserId
            }
        });
    }

    // ============================================================
    // SAVE SYSTEM SETTINGS
    // PUT /api/pharmacy-super-admin/settings
    // ============================================================

    [HttpPut("settings")]
    public async Task<IActionResult> SaveSettings(
        [FromBody] SuperAdminSettingsDto dto)
    {
        if (string.IsNullOrWhiteSpace(
                dto.AppName))
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "Application name is required."
            });
        }

        if (string.IsNullOrWhiteSpace(
                dto.Timezone))
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "Timezone is required."
            });
        }

        if (string.IsNullOrWhiteSpace(
                dto.Currency))
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "Currency is required."
            });
        }

        var settings = dto.Id.HasValue && dto.Id.Value > 0
            ? await _db.PharmacySystemSettings.FirstOrDefaultAsync(x => x.Id == dto.Id.Value)
            : await _db.PharmacySystemSettings.OrderBy(x => x.Id).FirstOrDefaultAsync();

        if (dto.Id.HasValue && dto.Id.Value > 0 && settings == null)
        {
            return NotFound(new
            {
                code = "SETTINGS_NOT_FOUND",
                message = "System settings were not found."
            });
        }

        if (settings == null)
        {
            settings =
                new PharmacySystemSetting();

            _db.PharmacySystemSettings
                .Add(settings);
        }
        else if (!string.IsNullOrWhiteSpace(dto.RowVersion))
        {
            var currentVersion = settings.UpdatedAt.Ticks.ToString();
            if (!string.Equals(dto.RowVersion.Trim(), currentVersion, StringComparison.Ordinal))
            {
                _logger?.LogWarning(
                    "System settings concurrency conflict SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                    CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
                return Conflict(new
                {
                    code = "SETTINGS_CONCURRENCY_CONFLICT",
                    message = "System settings were modified by another request. Reload the latest settings and try again."
                });
            }
        }
        else if (dto.LastUpdatedAt.HasValue && dto.LastUpdatedAt.Value.Ticks != settings.UpdatedAt.Ticks)
        {
            _logger?.LogWarning(
                "System settings timestamp conflict SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

        settings.AppName =
            dto.AppName.Trim();

        settings.Timezone =
            dto.Timezone.Trim();

        settings.Currency =
            dto.Currency
                .Trim()
                .ToUpperInvariant();

        settings.IsEnabled =
            dto.IsEnabled;

        settings.ConfigurationNotes =
            dto.ConfigurationNotes?.Trim();

        settings.UpdatedByUserId =
            CurrentUserId();

        settings.UpdatedAt =
            TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, PharmacyReportQueryHelper.ResolveTimeZone());

        AddAudit(
            "Update System Settings",
            "Pharmacy Super Admin updated system settings");

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException ex)
        {
            _logger?.LogWarning(ex,
                "System settings concurrency exception SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

        if (_realtime != null)
            try { await _realtime.PublishBrandingUpdatedAsync(null, "system", settings.AppName); } catch { }

        return Ok(new
        {
            Success = true,

            Message =
                "System settings saved successfully.",

            Settings = new
            {
                settings.Id,
                settings.AppName,
                settings.Timezone,
                settings.Currency,
                settings.IsEnabled,

                Status = settings.IsEnabled
                    ? "Enabled"
                    : "Disabled",

                settings.ConfigurationNotes,
                settings.UpdatedAt,
                LastUpdatedAt = settings.UpdatedAt,
                RowVersion = settings.UpdatedAt.Ticks.ToString()
            }
        });
    }

    // ============================================================
    // APPLICATION BRANDING LOGO
    // POST   /api/pharmacy-super-admin/settings/logo
    // DELETE /api/pharmacy-super-admin/settings/logo
    // GET    /api/public/branding/logo  (AllowAnonymous)
    // ============================================================

    [HttpPost("settings/logo")]
    [RequestSizeLimit(2 * 1024 * 1024 + 16 * 1024)]
    public async Task<IActionResult> UploadLogo(IFormFile? file, CancellationToken cancellationToken)
    {
        if (file == null || file.Length == 0)
            return BadRequest(new { Success = false, Message = "Please select a logo image to upload." });

        const long maxLogoBytes = 2 * 1024 * 1024;
        if (file.Length > maxLogoBytes)
            return BadRequest(new { Success = false, Message = "Logo file must be 2 MB or smaller." });

        using var ms = new MemoryStream((int)file.Length);
        await file.CopyToAsync(ms, cancellationToken);
        var bytes = ms.ToArray();

        var detectedMime = DetectLogoMime(bytes);
        if (detectedMime is null)
        {
            return BadRequest(new
            {
                Success = false,
                Message = "Unsupported or invalid image file. Supported formats: PNG, JPG, JPEG, WEBP, SVG."
            });
        }

        var now = TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, PharmacyReportQueryHelper.ResolveTimeZone());
        var settings = await _db.PharmacySystemSettings.OrderBy(x => x.Id).FirstOrDefaultAsync(cancellationToken);
        if (settings == null)
        {
            settings = new PharmacySystemSetting();
            _db.PharmacySystemSettings.Add(settings);
        }

        var safeFileName = Path.GetFileName(file.FileName ?? "logo");
        if (safeFileName.Length > 255) safeFileName = safeFileName[..255];

        settings.LogoData = bytes;
        settings.LogoContentType = detectedMime;
        settings.LogoFileName = safeFileName;
        settings.LogoUpdatedAt = now;
        settings.UpdatedAt = now;
        settings.UpdatedByUserId = CurrentUserId();

        AddAudit("Update Application Logo", $"Pharmacy Super Admin updated application logo ({safeFileName})");
        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException ex)
        {
            _logger?.LogWarning(ex,
                "Platform payment settings concurrency exception SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

        if (_realtime != null)
            try { await _realtime.PublishBrandingUpdatedAsync(null, "system", settings.AppName, cancellationToken); } catch { }

        return Ok(new
        {
            Success = true,
            Message = "Application logo saved successfully.",
            FileName = settings.LogoFileName,
            MimeType = settings.LogoContentType,
            Size = bytes.Length,
            UpdatedAt = now,
            LogoUrl = $"/api/public/branding/logo?v={now.Ticks}"
        });
    }

    [HttpDelete("settings/logo")]
    public async Task<IActionResult> RemoveLogo(CancellationToken cancellationToken)
    {
        var settings = await _db.PharmacySystemSettings.OrderBy(x => x.Id).FirstOrDefaultAsync(cancellationToken);
        if (settings != null && (settings.LogoData != null || settings.LogoFileName != null))
        {
            settings.LogoData = null;
            settings.LogoContentType = null;
            settings.LogoFileName = null;
            settings.LogoUpdatedAt = null;
            settings.UpdatedAt = TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, PharmacyReportQueryHelper.ResolveTimeZone());
            settings.UpdatedByUserId = CurrentUserId();

            AddAudit("Remove Application Logo", "Pharmacy Super Admin removed custom application logo");
            try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException ex)
        {
            _logger?.LogWarning(ex,
                "Platform payment settings concurrency exception SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

            if (_realtime != null)
                try { await _realtime.PublishBrandingUpdatedAsync(null, "system", settings.AppName, cancellationToken); } catch { }
        }

        return Ok(new { Success = true, Message = "Application logo removed." });
    }

    [AllowAnonymous]
    [HttpGet("/api/public/branding")]
    public async Task<IActionResult> GetPublicBranding(CancellationToken cancellationToken)
    {
        SetNoCacheHeaders();
        var settings = await _db.PharmacySystemSettings.AsNoTracking()
            .OrderBy(x => x.Id)
            .Select(x => new
            {
                x.AppName,
                HasLogo = x.LogoData != null && x.LogoData.Length > 0,
                x.LogoUpdatedAt,
                x.UpdatedAt
            })
            .FirstOrDefaultAsync(cancellationToken);

        var appName = string.IsNullOrWhiteSpace(settings?.AppName) ? "PMS" : settings.AppName.Trim();
        var hasLogo = settings?.HasLogo ?? false;
        var versionTicks = settings?.LogoUpdatedAt?.Ticks ?? settings?.UpdatedAt.Ticks ?? 0;

        return Ok(new
        {
            Success = true,
            AppName = appName,
            HasLogo = hasLogo,
            LogoUrl = hasLogo ? $"/api/public/branding/logo?v={versionTicks}" : null,
            UpdatedAt = settings?.LogoUpdatedAt ?? settings?.UpdatedAt
        });
    }

    [AllowAnonymous]
    [HttpGet("/api/public/branding/logo")]
    public async Task<IActionResult> GetPublicBrandingLogo(CancellationToken cancellationToken)
    {
        var logo = await _db.PharmacySystemSettings.AsNoTracking()
            .OrderBy(x => x.Id)
            .Select(x => new { x.LogoData, x.LogoContentType, x.LogoFileName, x.LogoUpdatedAt })
            .FirstOrDefaultAsync(cancellationToken);

        if (logo?.LogoData == null || logo.LogoData.Length == 0 || string.IsNullOrWhiteSpace(logo.LogoContentType))
            return NotFound();

        Response.Headers.CacheControl = "public, max-age=300";
        Response.Headers.XContentTypeOptions = "nosniff";
        return File(logo.LogoData, logo.LogoContentType);
    }

    // ============================================================
    // PLATFORM CASHFREE PAYMENT PROFILE (PharmacyId = 0, BranchId = 0)
    // GET /api/pharmacy-super-admin/settings/payment
    // PUT /api/pharmacy-super-admin/settings/payment
    // ============================================================

    public sealed record PlatformPaymentSettingsDto(
        string? MerchantName,
        string Environment,
        string KeyId,
        string? KeySecret,
        string? WebhookSecret,
        string? RowVersion = null,
        DateTime? LastUpdatedAt = null);

    [HttpGet("settings/payment")]
    public async Task<IActionResult> GetPlatformPaymentSettings(CancellationToken cancellationToken)
    {
        var profile = await _db.PharmacyPaymentProfiles.AsNoTracking()
            .SingleOrDefaultAsync(x => x.PharmacyId == PharmacySubscriptionCashfree.PlatformProfileId, cancellationToken);

        if (profile == null)
        {
            var cfgAppId = _configuration["SubscriptionCashfree:AppId"] ?? "";
            var cfgEnv = _configuration["SubscriptionCashfree:Environment"] ?? "Test";
            var hasCfgSecret = !string.IsNullOrWhiteSpace(_configuration["SubscriptionCashfree:SecretKey"]);

            return Ok(new
            {
                Success = true,
                Settings = new
                {
                    MerchantName = "Platform Subscriptions",
                    Environment = cfgEnv,
                    KeyId = cfgAppId,
                    HasKeySecret = hasCfgSecret,
                    HasWebhookSecret = hasCfgSecret,
                    Source = !string.IsNullOrWhiteSpace(cfgAppId) && hasCfgSecret ? "Configuration" : "Unconfigured"
                }
            });
        }

        var hasValidSecret = false;
        if (!string.IsNullOrWhiteSpace(profile.EncryptedPlatformSecret))
        {
            try
            {
                _ = _cashfreeSupport.Decrypt(profile.EncryptedPlatformSecret);
                hasValidSecret = true;
            }
            catch
            {
                hasValidSecret = false;
            }
        }

        return Ok(new
        {
            Success = true,
            Settings = new
            {
                Id = profile.PharmacyId,
                MerchantName = "Platform Subscriptions",
                Environment = profile.PlatformEnvironment ?? "Test",
                KeyId = profile.PlatformAppId ?? "",
                HasKeySecret = hasValidSecret,
                HasWebhookSecret = hasValidSecret,
                profile.UpdatedAt,
                LastUpdatedAt = profile.UpdatedAt,
                RowVersion = profile.UpdatedAt.Ticks.ToString(),
                Source = "Database"
            }
        });
    }

    [HttpPut("settings/payment")]
    public async Task<IActionResult> SavePlatformPaymentSettings(
        [FromBody] PlatformPaymentSettingsDto dto,
        CancellationToken cancellationToken)
    {
        var env = (dto.Environment ?? "Test").Trim();
        if (env is not ("Test" or "Live"))
            return BadRequest(new { Success = false, Message = "Environment must be 'Test' or 'Live'." });

        var keyId = (dto.KeyId ?? "").Trim();
        if (string.IsNullOrWhiteSpace(keyId) || keyId.Any(char.IsWhiteSpace))
            return BadRequest(new { Success = false, Message = "A valid Cashfree App ID / KeyId is required." });

        var existing = await _db.PharmacyPaymentProfiles
            .SingleOrDefaultAsync(x => x.PharmacyId == PharmacySubscriptionCashfree.PlatformProfileId, cancellationToken);

        if (existing != null && !string.IsNullOrWhiteSpace(dto.RowVersion))
        {
            var currentVersion = existing.UpdatedAt.Ticks.ToString();
            if (!string.Equals(dto.RowVersion.Trim(), currentVersion, StringComparison.Ordinal))
            {
                _logger?.LogWarning(
                    "Platform payment settings concurrency conflict SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                    CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
                return Conflict(new
                {
                    code = "SETTINGS_CONCURRENCY_CONFLICT",
                    message = "System settings were modified by another request. Reload the latest settings and try again."
                });
            }
        }
        else if (existing != null && dto.LastUpdatedAt.HasValue && dto.LastUpdatedAt.Value.Ticks != existing.UpdatedAt.Ticks)
        {
            _logger?.LogWarning(
                "Platform payment settings timestamp conflict SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

        var identityOrEnvChanged = existing == null ||
            !string.Equals(existing.PlatformAppId, keyId, StringComparison.Ordinal) ||
            !string.Equals(existing.PlatformEnvironment, env, StringComparison.Ordinal);

        if (string.IsNullOrWhiteSpace(dto.KeySecret) &&
            (existing == null || string.IsNullOrWhiteSpace(existing.EncryptedPlatformSecret) || identityOrEnvChanged))
        {
            return BadRequest(new { Success = false, Message = "Cashfree Secret Key is required when setting or changing the platform account or environment." });
        }

        var now = DateTime.UtcNow;
        var encryptedSecret = !string.IsNullOrWhiteSpace(dto.KeySecret)
            ? _cashfreeSupport.Encrypt(dto.KeySecret.Trim())
            : existing!.EncryptedPlatformSecret!;

        if (existing == null)
        {
            existing = new Models.PharmacyPaymentProfile
            {
                PharmacyId = PharmacySubscriptionCashfree.PlatformProfileId,
                PlatformEnvironment = env,
                PlatformAppId = keyId,
                EncryptedPlatformSecret = encryptedSecret,
                UpdatedAt = now
            };
            _db.PharmacyPaymentProfiles.Add(existing);
        }
        else
        {
            existing.PlatformEnvironment = env;
            existing.PlatformAppId = keyId;
            existing.EncryptedPlatformSecret = encryptedSecret;
            existing.UpdatedAt = now;
        }

        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException ex)
        {
            _logger?.LogWarning(ex,
                "Platform payment settings concurrency exception SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

        if (identityOrEnvChanged || !string.IsNullOrWhiteSpace(dto.KeySecret) || !existing.ActivePlatformCredentialVersionId.HasValue)
        {
            await _db.PlatformCashfreeCredentialVersions
                .Where(v => v.IsActive)
                .ExecuteUpdateAsync(s => s.SetProperty(v => v.IsActive, false), cancellationToken);

            var version = new Models.PlatformCashfreeCredentialVersion
            {
                Environment = env,
                AppId = keyId,
                EncryptedSecret = encryptedSecret,
                IsActive = true,
                CreatedAt = now
            };
            _db.PlatformCashfreeCredentialVersions.Add(version);
            try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException ex)
        {
            _logger?.LogWarning(ex,
                "Platform payment settings concurrency exception SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }
            existing.ActivePlatformCredentialVersionId = version.Id;
        }

        AddAudit("Update Platform Payment Settings", $"Pharmacy Super Admin updated platform Cashfree profile ({env})");
        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException ex)
        {
            _logger?.LogWarning(ex,
                "Platform payment settings concurrency exception SuperAdminId={SuperAdminId} RequestId={RequestId} FailedAt={FailedAt}",
                CurrentUserId(), HttpContext.TraceIdentifier, DateTime.UtcNow);
            return Conflict(new
            {
                code = "SETTINGS_CONCURRENCY_CONFLICT",
                message = "System settings were modified by another request. Reload the latest settings and try again."
            });
        }

        return Ok(new
        {
            Success = true,
            Message = "Platform Cashfree settings saved successfully.",
            Settings = new
            {
                Id = existing.PharmacyId,
                MerchantName = "Platform Subscriptions",
                Environment = existing.PlatformEnvironment,
                KeyId = existing.PlatformAppId,
                HasKeySecret = true,
                HasWebhookSecret = true,
                existing.UpdatedAt
            }
        });
    }

    private static string? DetectLogoMime(byte[] bytes)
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

        var sampleLen = Math.Min(bytes.Length, 4096);
        var text = System.Text.Encoding.UTF8.GetString(bytes, 0, sampleLen).TrimStart('\uFEFF').TrimStart();
        if (text.Contains("<svg", StringComparison.OrdinalIgnoreCase) &&
            !text.Contains("<script", StringComparison.OrdinalIgnoreCase) &&
            !text.Contains("javascript:", StringComparison.OrdinalIgnoreCase))
            return "image/svg+xml";

        return null;
    }

    // ============================================================
    // NOTIFICATIONS
    // GET /api/pharmacy-super-admin/notifications
    // ============================================================

    private IQueryable<PharmacyNotification> SuperAdminInboxQuery(int currentUserId) =>
        _db.PharmacyNotifications.Where(x =>
            (x.RecipientType == "User" && x.UserId == currentUserId &&
             (x.RecipientRole == null || x.RecipientRole == "PharmacySuperAdmin")) ||
            (x.PharmacyId == null && x.RecipientType == "All" &&
             (x.RecipientRole == null || x.RecipientRole == "PharmacySuperAdmin")));

    [HttpGet("notifications")]
    public async Task<IActionResult> Notifications(
        [FromQuery] string status = "all",
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20)
    {
        var currentUserId = CurrentUserId();
        if (currentUserId <= 0)
            return Unauthorized();

        page = Math.Max(page, 1);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var normalizedStatus =
            string.IsNullOrWhiteSpace(status)
                ? "all"
                : status.Trim().ToLowerInvariant();

        var validStatuses =
            new[]
            {
            "all",
            "unread",
            "read",
            "sent"
            };

        if (!validStatuses.Contains(normalizedStatus))
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "Status must be all, unread, read or sent."
            });
        }

        var scopedBase = SuperAdminInboxQuery(currentUserId).AsNoTracking();
        var query = scopedBase;

        switch (normalizedStatus)
        {
            case "unread":
                query = query.Where(x => !x.IsRead);
                break;

            case "read":
                query = query.Where(x => x.IsRead);
                break;

            case "sent":
                query = query.Where(x => x.IsSent);
                break;
        }

        var total = await query.CountAsync();

        var rawNotifications = await query
            .OrderByDescending(x => x.CreatedAt)
            .ThenByDescending(x => x.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(x => new
            {
                x.Id,
                x.Category,
                x.Title,
                x.Message,
                x.RecipientType,
                x.BranchId,
                BranchName = x.BranchId.HasValue
                    ? _db.Branches.Where(b => b.Id == x.BranchId.Value).Select(b => b.Name).FirstOrDefault()
                    : null,
                x.UserId,
                UserName = x.UserId.HasValue
                    ? _db.Users.Where(u => u.Id == x.UserId.Value).Select(u => u.Name).FirstOrDefault()
                    : null,
                SenderName = x.SenderLabel ?? (x.CreatedByUserId > 0
                    ? _db.Users.Where(u => u.Id == x.CreatedByUserId).Select(u => u.Name).FirstOrDefault()
                    : "System"),
                x.SubscriptionRequestId,
                x.IsRead,
                x.IsSent,
                x.CreatedAt,
                x.ReadAt
            })
            .ToListAsync();

        var subIds = rawNotifications
            .Where(n => n.SubscriptionRequestId.HasValue)
            .Select(n => n.SubscriptionRequestId!.Value)
            .Distinct()
            .ToList();

        var subLookup = subIds.Count == 0
            ? new Dictionary<int, PharmacySubscriptionRequest>()
            : await _db.PharmacySubscriptionRequests.AsNoTracking()
                .Where(r => subIds.Contains(r.Id))
                .ToDictionaryAsync(r => r.Id);

        var notifications = rawNotifications.Select(x =>
        {
            object? subscription = null;
            if (x.SubscriptionRequestId.HasValue && subLookup.TryGetValue(x.SubscriptionRequestId.Value, out var req))
            {
                subscription = new
                {
                    id = req.Id,
                    pharmacyName = req.PharmacyName,
                    planName = req.PlanName,
                    billingCycle = req.BillingIntervalMonths == 12 ? "annual" : "monthly",
                    quotedAmountPaise = req.QuotedAmountPaise,
                    paidAmount = req.PaidAmountPaise.HasValue ? req.PaidAmountPaise.Value / 100m : (decimal?)null,
                    currency = req.PaymentCurrency ?? "INR",
                    status = req.Status,
                    paymentStatus = req.ProviderPaymentStatus ?? (req.Status == "Paid" ? "Captured" : req.Status),
                    paidAt = req.PaidAt.HasValue ? DateTime.SpecifyKind(req.PaidAt.Value, DateTimeKind.Utc) : (DateTime?)null,
                    payment = new
                    {
                        provider = req.PaymentProvider,
                        environment = req.PaymentEnvironment,
                        orderId = req.PaymentReference,
                        paymentId = req.GatewayPaymentId,
                        method = req.PaymentMethod
                    }
                };
            }

            return new
            {
                x.Id,
                Category = x.Category ?? "general",
                x.Title,
                x.Message,
                x.RecipientType,
                x.BranchId,
                x.BranchName,
                x.UserId,
                x.UserName,
                SenderName = x.SenderName ?? "System",
                x.SubscriptionRequestId,
                Subscription = subscription,
                x.IsRead,
                x.IsSent,
                CreatedAt = DateTime.SpecifyKind(x.CreatedAt, DateTimeKind.Utc),
                ReadAt = x.ReadAt.HasValue ? DateTime.SpecifyKind(x.ReadAt.Value, DateTimeKind.Utc) : (DateTime?)null
            };
        }).ToList();

        var allCount = await scopedBase.CountAsync();
        var unreadCount = await scopedBase.CountAsync(x => !x.IsRead);
        var readCount = await scopedBase.CountAsync(x => x.IsRead);
        var sentCount = await scopedBase.CountAsync(x => x.IsSent);

        return Ok(new
        {
            Success = true,

            Counts = new
            {
                All = allCount,
                Unread = unreadCount,
                Read = readCount,
                Sent = sentCount
            },

            Total = total,

            Page = page,

            PageSize = pageSize,

            TotalPages =
                total == 0
                    ? 0
                    : (int)Math.Ceiling(
                        total /
                        (double)pageSize),

            Notifications =
                notifications
        });
    }

    // ============================================================
    // SEND NOTIFICATION
    // POST /api/pharmacy-super-admin/notifications
    // ============================================================

    [HttpPost("notifications")]
    public async Task<IActionResult> SendNotification([FromBody] SendPharmacyNotificationDto dto)
    {
        // Preserve the existing single-transaction behavior for notification + audit.
        await using var transaction = await _db.Database.BeginTransactionAsync();
        var result = await AuthDemo.Services.PharmacyNotificationSender.SendAsync(
            _db, dto, CurrentUserId(), senderPharmacyId: null, pharmacistOnly: false);
        if (result.Error != null)
            return BadRequest(new { Success = false, Message = result.Error });

        var notification = result.Notification!;
        AddAudit("Send Notification", $"Notification sent: {notification.Title}",
            branchId: notification.BranchId);
        await _db.SaveChangesAsync();
        await transaction.CommitAsync();
        return Ok(new
        {
            Success = true,
            Message = "Notification sent successfully.",
            Notification = new
            {
                notification.Id, notification.Title, notification.Message,
                notification.RecipientType, notification.PharmacyId,
                notification.BranchId, notification.UserId, notification.IsSent,
                notification.IsRead, notification.CreatedAt
            }
        });
    }

    // ============================================================
    // MARK ONE NOTIFICATION AS READ
    // PATCH /api/pharmacy-super-admin/notifications/{id}/read
    // ============================================================

    [HttpPatch("notifications/{id:int}/read")]
    public async Task<IActionResult> MarkNotificationRead(
        int id)
    {
        var currentUserId = CurrentUserId();
        if (currentUserId <= 0)
            return Unauthorized();

        var notification =
            await SuperAdminInboxQuery(currentUserId)
                .FirstOrDefaultAsync(x =>
                    x.Id == id);

        if (notification == null)
        {
            return NotFound(new
            {
                Success = false,
                Message =
                    "Notification was not found."
            });
        }

        if (!notification.IsRead)
        {
            notification.IsRead =
                true;

            notification.ReadAt =
                DateTime.UtcNow;

            AddAudit(
                "Read Notification",
                $"Notification ID {id} marked as read",
                branchId: notification.BranchId);

            await _db.SaveChangesAsync();
        }

        return Ok(new
        {
            Success = true,

            Message =
                "Notification marked as read.",

            Notification = new
            {
                notification.Id,
                notification.IsRead,
                notification.ReadAt
            }
        });
    }

    // ============================================================
    // MARK ALL NOTIFICATIONS AS READ
    // PATCH /api/pharmacy-super-admin/notifications/mark-all-read
    // ============================================================

    [HttpPatch("notifications/mark-all-read")]
    public async Task<IActionResult> MarkAllNotificationsRead()
    {
        var currentUserId = CurrentUserId();
        if (currentUserId <= 0)
            return Unauthorized();

        var unreadNotifications =
            await SuperAdminInboxQuery(currentUserId)
                .Where(x =>
                    !x.IsRead)
                .ToListAsync();

        if (unreadNotifications.Count == 0)
        {
            return Ok(new
            {
                Success = true,
                Message =
                    "There are no unread notifications.",
                UpdatedCount = 0
            });
        }

        var readAt =
            DateTime.UtcNow;

        foreach (var notification in
                 unreadNotifications)
        {
            notification.IsRead =
                true;

            notification.ReadAt =
                readAt;
        }

        AddAudit(
            "Read Notifications",
            $"{unreadNotifications.Count} notifications marked as read");

        await _db.SaveChangesAsync();

        return Ok(new
        {
            Success = true,

            Message =
                "All notifications marked as read.",

            UpdatedCount =
                unreadNotifications.Count
        });
    }

    // ============================================================
    // DELETE NOTIFICATION
    // DELETE /api/pharmacy-super-admin/notifications/{id}
    // ============================================================

    [HttpDelete("notifications/{id:int}")]
    public async Task<IActionResult> DeleteNotification(
        int id)
    {
        var currentUserId = CurrentUserId();
        if (currentUserId <= 0)
            return Unauthorized();

        var notification =
            await SuperAdminInboxQuery(currentUserId)
                .FirstOrDefaultAsync(x =>
                    x.Id == id);

        if (notification == null)
        {
            return NotFound(new
            {
                Success = false,

                Message =
                    "Notification was not found."
            });
        }

        var branchId =
            notification.BranchId;

        _db.PharmacyNotifications.Remove(
            notification);

        AddAudit(
            "Delete Notification",
            $"Notification ID {id} deleted",
            branchId: branchId);

        await _db.SaveChangesAsync();

        return Ok(new
        {
            Success = true,

            Message =
                "Notification deleted successfully."
        });
    }

    // ============================================================
    // AUDIT LOG SUMMARY
    // GET /api/pharmacy-super-admin/audit-logs/summary
    // ============================================================

    [HttpGet("audit-logs/summary")]
    public async Task<IActionResult> AuditLogSummary(
        [FromQuery] string? search,
        [FromQuery] DateTime? startDate,
        [FromQuery] DateTime? endDate,
        [FromQuery] int? branchId,
        [FromQuery] string? activityType,
        [FromQuery] string? role,
        [FromQuery] string? action,
        [FromQuery] bool? isOnline)
    {
        var validationError =
            await ValidateAuditFilters(
                startDate,
                endDate,
                branchId,
                activityType);

        if (validationError != null)
            return validationError;

        var query =
            BuildAuditLogQuery(
                search,
                startDate,
                endDate,
                branchId,
                activityType,
                role,
                action,
                isOnline);

        var total =
            await query.CountAsync();

        var logins =
            await query.CountAsync(x =>
                x.IsLoginActivity);

        var dataChanges =
            await query.CountAsync(x =>
                !x.IsLoginActivity);

        var onlineSessions =
            await query.CountAsync(x =>
                x.IsLoginActivity &&
                x.IsOnline);

        return Ok(new
        {
            Success = true,

            PharmacyAuditRecords =
                total,

            StaffLoginActivities =
                logins,

            InventoryAndDataChanges =
                dataChanges,

            OnlineSessions =
                onlineSessions
        });
    }

    // ============================================================
    // AUDIT LOG LIST
    // GET /api/pharmacy-super-admin/audit-logs
    //
    // activityType:
    // all   -> all audit records
    // login -> login history only
    // data  -> non-login / system changes only
    //
    // loginOnly is kept for backward compatibility with existing
    // frontend/API calls.
    // ============================================================

    [HttpGet("audit-logs")]
    public async Task<IActionResult> AuditLogs(
        [FromQuery] string? search,
        [FromQuery] DateTime? startDate,
        [FromQuery] DateTime? endDate,
        [FromQuery] int? branchId,
        [FromQuery] bool? loginOnly,
        [FromQuery] string? activityType,
        [FromQuery] string? role,
        [FromQuery] string? action,
        [FromQuery] bool? isOnline,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20)
    {
        page = Math.Max(page, 1);
        pageSize = Math.Clamp(pageSize, 1, 100);

        // Backward compatibility:
        // ?loginOnly=true behaves the same as ?activityType=login.
        var normalizedActivityType =
            loginOnly == true
                ? "login"
                : activityType;

        var validationError =
            await ValidateAuditFilters(
                startDate,
                endDate,
                branchId,
                normalizedActivityType);

        if (validationError != null)
            return validationError;

        var query =
            BuildAuditLogQuery(
                search,
                startDate,
                endDate,
                branchId,
                normalizedActivityType,
                role,
                action,
                isOnline);

        var cancellationToken = HttpContext.RequestAborted;
        var total = await query.CountAsync(cancellationToken);
        var offset = ((long)page - 1) * pageSize;

        // Read only the requested audit page before looking up current user details.
        var auditPage = await query
            .OrderByDescending(x => x.Timestamp)
            .ThenBy(x => x.Id)
            .Skip(offset >= total ? total : (int)offset)
            .Take(pageSize)
            .Select(x => new
            {
                x.Id,
                x.UserId,
                x.UserName,
                x.Action,
                x.IpAddress,
                x.Timestamp,
                x.Role
            })
            .ToListAsync(cancellationToken);

        var userIds = auditPage.Select(x => x.UserId).Distinct().ToArray();
        var usersById = await _db.Users
            .Where(user => userIds.Contains(user.Id))
            .Select(user => new { user.Id, user.Name, user.Email })
            .ToDictionaryAsync(user => user.Id, cancellationToken);

        var records = auditPage.Select(x =>
        {
            usersById.TryGetValue(x.UserId, out var user);
            return new
            {
                x.Id,
                x.UserId,
                UserName = user?.Name ?? x.UserName ?? "Unknown User",
                Email = user?.Email ?? string.Empty,
                Action = x.Action ?? string.Empty,
                IpAddress = x.IpAddress ?? string.Empty,
                x.Timestamp,
                Role = x.Role ?? string.Empty
            };
        }).ToList();

        return Ok(new
        {
            Success = true,

            Total = total,

            Page = page,

            PageSize = pageSize,

            TotalPages =
                total == 0
                    ? 0
                    : (int)Math.Ceiling(
                        total /
                        (double)pageSize),

            Records = records
        });
    }

    // ============================================================
    // AUDIT LOG FILTER HELPERS
    // ============================================================

    private IQueryable<AuditLog> BuildAuditLogQuery(
        string? search,
        DateTime? startDate,
        DateTime? endDate,
        int? branchId,
        string? activityType,
        string? role,
        string? action,
        bool? isOnline)
    {
        var query =
            _db.AuditLogs
                .AsNoTracking()
                .AsQueryable();

        if (startDate.HasValue)
        {
            var from =
                startDate.Value.Date;

            query = query.Where(x =>
                x.Timestamp >= from);
        }

        if (endDate.HasValue)
        {
            var until =
                endDate.Value.Date.AddDays(1);

            query = query.Where(x =>
                x.Timestamp < until);
        }

        if (branchId.HasValue)
        {
            query = query.Where(x =>
                x.BranchId ==
                branchId.Value);
        }

        if (!string.IsNullOrWhiteSpace(activityType))
        {
            var type =
                activityType.Trim()
                    .ToLowerInvariant();

            if (type == "login")
            {
                query = query.Where(x =>
                    x.IsLoginActivity);
            }
            else if (type == "data")
            {
                query = query.Where(x =>
                    !x.IsLoginActivity);
            }
        }

        if (!string.IsNullOrWhiteSpace(role))
        {
            var roleValue =
                role.Trim();

            query = query.Where(x =>
                x.Role ==
                roleValue);
        }

        if (!string.IsNullOrWhiteSpace(action))
        {
            var actionValue =
                action.Trim();

            query = query.Where(x =>
                x.Action.Contains(actionValue) ||
                (x.SystemAction ?? "")
                    .Contains(actionValue));
        }

        if (isOnline.HasValue)
        {
            query = query.Where(x =>
                x.IsLoginActivity &&
                x.IsOnline ==
                isOnline.Value);
        }

        if (!string.IsNullOrWhiteSpace(search))
        {
            var keyword =
                search.Trim();

            query = query.Where(x =>
                x.UserName.Contains(keyword) ||
                x.Action.Contains(keyword) ||
                (x.SystemAction ?? "")
                    .Contains(keyword) ||
                (x.IpAddress ?? "")
                    .Contains(keyword) ||
                (x.Role ?? "")
                    .Contains(keyword) ||
                (x.Branch != null
                    ? x.Branch.Name
                    : "")
                    .Contains(keyword) ||
                _db.Users.Any(u =>
                    u.Id == x.UserId &&
                    (u.Email ?? "")
                        .Contains(keyword)));
        }

        return query;
    }

    private async Task<IActionResult?> ValidateAuditFilters(
        DateTime? startDate,
        DateTime? endDate,
        int? branchId,
        string? activityType)
    {
        if (startDate.HasValue &&
            endDate.HasValue &&
            endDate.Value.Date <
            startDate.Value.Date)
        {
            return BadRequest(new
            {
                Success = false,
                Message =
                    "End date cannot be earlier than start date."
            });
        }

        if (!string.IsNullOrWhiteSpace(activityType))
        {
            var type =
                activityType.Trim()
                    .ToLowerInvariant();

            if (type != "all" &&
                type != "login" &&
                type != "data")
            {
                return BadRequest(new
                {
                    Success = false,
                    Message =
                        "ActivityType must be all, login or data."
                });
            }
        }

        if (branchId.HasValue)
        {
            var branchExists =
                await _db.Branches
                    .AsNoTracking()
                    .AnyAsync(x =>
                        x.Id == branchId.Value &&
                        x.PharmacyId.HasValue);

            if (!branchExists)
            {
                return BadRequest(new
                {
                    Success = false,
                    Message =
                        "Pharmacy branch was not found."
                });
            }
        }

        return null;
    }

    // Standalone pharmacy-wide revenue. No branch details are exposed to Super Admin.
    // Revenue is based on paid pharmacy bills, grouped by owning pharmacy.
    [HttpGet("reports/revenue")]
    public async Task<IActionResult> PharmacyWiseRevenueReport(
        [FromQuery] DateTime? startDate,
        [FromQuery] DateTime? endDate,
        [FromQuery] int? pharmacyId,
        [FromQuery] int? adminId,
        CancellationToken ct = default)
    {
        Response.Headers["Cache-Control"] = "no-store, private";
        Response.Headers["Pragma"] = "no-cache";
        Response.Headers["Expires"] = "0";

        var tz = PharmacyReportQueryHelper.ResolveTimeZone();
        var todayLocal = PharmacyReportQueryHelper.TodayInTimeZone(tz);
        var from = (startDate ?? new DateTime(todayLocal.Year, todayLocal.Month, 1)).Date;
        var through = (endDate ?? todayLocal).Date;
        if (through < from)
            return BadRequest(new { success = false, message = "End date must be on or after start date." });
        if ((through - from).TotalDays > 366)
            return BadRequest(new { success = false, message = "Date range cannot exceed 366 days." });

        if (pharmacyId.HasValue && pharmacyId.Value <= 0)
            return BadRequest(new { success = false, message = "pharmacyId must be positive." });
        if (adminId.HasValue && adminId.Value <= 0)
            return BadRequest(new { success = false, message = "adminId must be positive." });

        var (startUtc, exclusiveEndUtc) = PharmacyReportQueryHelper.ToUtcRange(from, through, tz);

        var assignmentsQuery =
            from u in _db.Users.AsNoTracking()
            join p in _db.Pharmacies.AsNoTracking() on u.PharmacyId equals p.Id
            where u.Role == "PharmacyAdmin"
                  && u.IsActive
                  && u.PharmacyId != null
                  && p.IsActive
            select new
            {
                AdminId = u.Id,
                AdminName = u.Name ?? u.Email ?? "Admin",
                PharmacyId = p.Id,
                PharmacyName = p.Name,
                IsActive = p.IsActive
            };

        if (pharmacyId.HasValue)
            assignmentsQuery = assignmentsQuery.Where(x => x.PharmacyId == pharmacyId.Value);
        if (adminId.HasValue)
            assignmentsQuery = assignmentsQuery.Where(x => x.AdminId == adminId.Value);

        var assignments = await assignmentsQuery
            .OrderBy(x => x.AdminName)
            .ThenBy(x => x.AdminId)
            .ToListAsync(ct);

        var pharmacyIds = assignments.Select(x => x.PharmacyId).Distinct().ToList();

        var billTotals = pharmacyIds.Count == 0
            ? new()
            : await _db.PharmacyBills.AsNoTracking()
                .Where(b => pharmacyIds.Contains(b.PharmacyId)
                            && b.BillDate >= startUtc && b.BillDate < exclusiveEndUtc
                            && b.PaymentStatus == "Paid")
                .GroupBy(b => b.PharmacyId)
                .Select(g => new
                {
                    PharmacyId = g.Key,
                    Sales = g.Sum(b => b.SubTotal),
                    Gst = g.Sum(b => b.GSTAmount),
                    Revenue = g.Sum(b => b.GrandTotal),
                    PaidBillCount = g.Count(),
                    LastBillDate = g.Max(b => (DateTime?)b.BillDate)
                })
                .ToListAsync(ct);
        var billsByPharmacy = billTotals.ToDictionary(x => x.PharmacyId);

        var purchaseTotals = pharmacyIds.Count == 0
            ? new()
            : await _db.PurchaseOrderItems.AsNoTracking()
                .Where(i => pharmacyIds.Contains(i.PurchaseOrder.PharmacyId)
                            && i.PurchaseOrder.OrderDate >= startUtc && i.PurchaseOrder.OrderDate < exclusiveEndUtc
                            && i.PurchaseOrder.Status != "Cancelled")
                .GroupBy(i => i.PurchaseOrder.PharmacyId)
                .Select(g => new
                {
                    PharmacyId = g.Key,
                    Purchases = g.Sum(i => (i.ReceivedQuantity > 0 ? i.ReceivedQuantity : i.OrderedQuantity) * i.UnitCost)
                })
                .ToListAsync(ct);
        var purchasesByPharmacy = purchaseTotals.ToDictionary(x => x.PharmacyId);

        var prescriptionCounts = pharmacyIds.Count == 0
            ? new()
            : await _db.Prescriptions.AsNoTracking()
                .Where(pr => pharmacyIds.Contains(pr.PharmacyId)
                             && pr.PrescriptionDate >= startUtc && pr.PrescriptionDate < exclusiveEndUtc)
                .GroupBy(pr => pr.PharmacyId)
                .Select(g => new { PharmacyId = g.Key, Count = g.Count() })
                .ToListAsync(ct);
        var prescriptionsByPharmacy = prescriptionCounts.ToDictionary(x => x.PharmacyId, x => x.Count);

        var branchNames = pharmacyIds.Count == 0
            ? new()
            : await _db.Branches.AsNoTracking()
                .Where(b => b.PharmacyId != null && pharmacyIds.Contains(b.PharmacyId.Value))
                .OrderByDescending(b => b.IsActive)
                .ThenBy(b => b.Id)
                .Select(b => new { PharmacyId = b.PharmacyId!.Value, b.Name })
                .ToListAsync(ct);
        var branchByPharmacy = branchNames
            .GroupBy(b => b.PharmacyId)
            .ToDictionary(g => g.Key, g => g.First().Name);

        var maxRevenue = billTotals.Count > 0 ? billTotals.Max(x => x.Revenue) : 0m;

        var rows = assignments.Select(a =>
        {
            billsByPharmacy.TryGetValue(a.PharmacyId, out var bill);
            purchasesByPharmacy.TryGetValue(a.PharmacyId, out var purchase);
            prescriptionsByPharmacy.TryGetValue(a.PharmacyId, out var rxCount);
            branchByPharmacy.TryGetValue(a.PharmacyId, out var primaryBranch);

            var revenue = bill?.Revenue ?? 0m;
            var paidBillCount = bill?.PaidBillCount ?? 0;
            var performance = maxRevenue > 0m
                ? Math.Round((double)(revenue / maxRevenue * 100m), 1)
                : 0d;
            double? branchPerformance = maxRevenue > 0m ? performance : null;
            decimal? averagePaidBillValue = paidBillCount > 0
                ? Math.Round(revenue / paidBillCount, 2)
                : null;
            var status = paidBillCount > 0 || (purchase?.Purchases ?? 0m) > 0m
                ? "Completed"
                : "Pending";
            var lastDateLocal = bill?.LastBillDate is DateTime lastUtc
                ? TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(lastUtc, DateTimeKind.Utc), tz).Date
                : through;

            return new
            {
                adminId = a.AdminId,
                adminName = a.AdminName,
                pharmacyId = a.PharmacyId,
                pharmacyName = a.PharmacyName,
                isActive = a.IsActive,
                branchName = string.IsNullOrWhiteSpace(primaryBranch) ? a.PharmacyName : primaryBranch,
                sales = bill?.Sales ?? 0m,
                purchases = purchase?.Purchases ?? 0m,
                gst = bill?.Gst ?? 0m,
                prescriptions = rxCount,
                totalRevenue = revenue,
                revenue,
                paidBillCount,
                averagePaidBillValue,
                performance,
                branchPerformance,
                status,
                date = lastDateLocal.ToString("yyyy-MM-dd")
            };
        }).ToList();

        return Ok(new
        {
            success = true,
            startDate = from.ToString("yyyy-MM-dd"),
            endDate = through.ToString("yyyy-MM-dd"),
            generatedAt = DateTime.UtcNow,
            timezone = PharmacyReportQueryHelper.DefaultTimeZoneId,
            currency = "INR",
            scope = "pharmacy_admin",
            revenueBasis = "Paid pharmacy bills by bill date in Asia/Kolkata (gross billed revenue including GST; refunds not netted)",
            summary = new
            {
                totalAdmins = rows.Count,
                totalPharmacies = rows.Select(x => x.pharmacyId).Distinct().Count(),
                totalRevenue = rows.Sum(x => x.totalRevenue),
                totalSales = rows.Sum(x => x.sales),
                totalPurchases = rows.Sum(x => x.purchases),
                totalPrescriptions = rows.Sum(x => x.prescriptions),
                totalGst = rows.Sum(x => x.gst),
                pharmaciesWithRevenue = rows.Count(x => x.paidBillCount > 0)
            },
            data = rows,
            pharmacyRevenue = rows
        });
    }


    // DASHBOARD DATA
    // GET /api/pharmacy-super-admin/dashboard
    //
    // Use this only if your separate dashboard controller
    // has not already been updated.
    // ============================================================

    [HttpGet("dashboard")]
    public async Task<IActionResult> Dashboard()
    {
        // Super Admin sees operational counts and platform subscription metrics only, never branch sales.
        var now = DateTime.UtcNow;
        var monthStart = new DateTime(now.Year, now.Month, 1);
        var pharmacies = _db.Pharmacies.AsNoTracking();
        var branches = _db.Branches.AsNoTracking().Where(b => b.PharmacyId.HasValue);
        var admins = _db.Users.AsNoTracking().Where(u => u.Role == "PharmacyAdmin");

        var totalPharmacies = await pharmacies.CountAsync();

        var allPlans = await _db.PharmacySubscriptionPlans.AsNoTracking()
            .OrderBy(p => p.Id)
            .ToListAsync();
        var publishedPlans = allPlans.Where(p => p.IsPublished).ToList();
        var displayPlans = publishedPlans.Count > 0 ? publishedPlans : allPlans;

        var rawActiveSubs = await _db.PharmacySubscriptionRequests.AsNoTracking()
            .Where(r => (r.Status == "Paid" || r.Status == "Approved" || r.Status == "Active")
                        && (r.ExpiresAt == null || r.ExpiresAt > now))
            .ToListAsync();

        var uniqueActiveSubs = rawActiveSubs
            .GroupBy(r => r.PharmacyId.HasValue ? $"p:{r.PharmacyId.Value}" : $"r:{r.Id}")
            .Select(g => g.OrderByDescending(x => x.Id).First())
            .ToList();

        var planBreakdown = displayPlans.Select(plan =>
        {
            var interval = Math.Max(1, plan.BillingIntervalMonths);
            var monthlyPrice = Math.Round(((plan.AmountPaise ?? 0) / 100m) / interval, 2);
            var subs = uniqueActiveSubs.Where(s => s.PlanId == plan.Id).ToList();
            var revenueGenerated = Math.Round(subs.Sum(s =>
            {
                var subInterval = Math.Max(1, s.BillingIntervalMonths > 0 ? s.BillingIntervalMonths : interval);
                var amountInr = s.QuotedAmountPaise > 0
                    ? s.QuotedAmountPaise / 100m
                    : (plan.AmountPaise ?? 0) / 100m;
                return amountInr / subInterval;
            }), 2);

            return new
            {
                plan.Id,
                plan.Code,
                plan.Name,
                plan.IsPublished,
                BillingIntervalMonths = interval,
                MonthlyPrice = monthlyPrice,
                SubscriberCount = subs.Count,
                RevenueGenerated = revenueGenerated
            };
        }).ToList();

        var totalActiveSubs = uniqueActiveSubs.Count;
        var subscribedPercentage = totalPharmacies > 0
            ? Math.Round(Math.Min(100.0, (double)totalActiveSubs / totalPharmacies * 100.0), 0)
            : 0.0;
        var monthlyTotal = planBreakdown.Sum(p => p.RevenueGenerated);
        var annualTotal = monthlyTotal * 12m;

        return Ok(new
        {
            Success = true,
            Summary = new
            {
                TotalPharmacies = totalPharmacies,
                ActivePharmacies = await pharmacies.CountAsync(p => p.IsActive && !p.IsDeleted),
                InactivePharmacies = await pharmacies.CountAsync(p => !p.IsActive || p.IsDeleted),
                TotalBranches = await branches.CountAsync(),
                ActiveBranches = await branches.CountAsync(b => b.IsActive),
                InactiveBranches = await branches.CountAsync(b => !b.IsActive),
                TotalAdmins = await admins.CountAsync(),
                ActiveAdmins = await admins.CountAsync(u => u.IsActive),
                InactiveAdmins = await admins.CountAsync(u => !u.IsActive),
                NewPharmaciesThisMonth = await pharmacies.CountAsync(p => p.CreatedAt >= monthStart)
            },
            SubscriptionSummary = new
            {
                TotalActiveSubscriptions = totalActiveSubs,
                ActivePlansCount = displayPlans.Count,
                SubscribedPercentage = subscribedPercentage,
                MonthlyRecurringRevenue = monthlyTotal,
                ProjectedAnnualRevenue = annualTotal,
                Plans = planBreakdown
            },
            Message = "Platform administration overview. Pharmacy financial information is restricted to pharmacy administrators."
        });
    }

    // Read-only pharmacy directory for the Super Admin dashboard.
    [HttpGet("dashboard/pharmacies")]
    public async Task<IActionResult> DashboardPharmacies(
        [FromQuery] string? search,
        [FromQuery] bool? isActive,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 10)
    {
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);
        var query = _db.Pharmacies.AsNoTracking().AsQueryable();
        if (!string.IsNullOrWhiteSpace(search))
        {
            var keyword = search.Trim();
            query = query.Where(p => p.Name.Contains(keyword) ||
                (p.Email != null && p.Email.Contains(keyword)) ||
                (p.City != null && p.City.Contains(keyword)) ||
                _db.Users.Any(u => u.Role == "PharmacyAdmin" &&
                    u.PharmacyId == p.Id && u.Name != null && u.Name.Contains(keyword)));
        }
        if (isActive.HasValue)
            query = query.Where(p => (p.IsActive && !p.IsDeleted) == isActive.Value);

        var total = await query.CountAsync();
        var rows = await query.OrderBy(p => p.Name).ThenBy(p => p.Id)
            .Skip((page - 1) * pageSize).Take(pageSize)
            .Select(p => new { p.Id, p.Name, p.City, p.State, p.CreatedAt, p.IsActive, p.IsDeleted })
            .ToListAsync();
        var ids = rows.Select(p => p.Id).ToList();
        var branchCounts = await _db.Branches.AsNoTracking()
            .Where(b => b.PharmacyId.HasValue && ids.Contains(b.PharmacyId.Value))
            .GroupBy(b => b.PharmacyId!.Value)
            .Select(g => new { PharmacyId = g.Key, Total = g.Count(), Active = g.Count(b => b.IsActive) })
            .ToListAsync();
        var assignedAdmins = await _db.Users.AsNoTracking()
            .Where(u => u.Role == "PharmacyAdmin" && u.PharmacyId.HasValue && ids.Contains(u.PharmacyId.Value))
            .Select(u => new { PharmacyId = u.PharmacyId!.Value, AdminName = u.Name, u.IsActive })
            .ToListAsync();
        var result = rows.Select(p => new
        {
            PharmacyId = p.Id,
            PharmacyName = p.Name,
            p.City,
            p.State,
            p.CreatedAt,
            IsActive = p.IsActive && !p.IsDeleted,
            Status = p.IsActive && !p.IsDeleted ? "Active" : "Inactive",
            TotalBranches = branchCounts.FirstOrDefault(b => b.PharmacyId == p.Id)?.Total ?? 0,
            ActiveBranches = branchCounts.FirstOrDefault(b => b.PharmacyId == p.Id)?.Active ?? 0,
            Admins = assignedAdmins.Where(a => a.PharmacyId == p.Id)
                .Select(a => new { a.AdminName, a.IsActive }).ToList()
        }).ToList();
        return Ok(new
        {
            Success = true,
            Total = total,
            Page = page,
            PageSize = pageSize,
            TotalPages = (int)Math.Ceiling(total / (double)pageSize),
            Pharmacies = result
        });
    }

    // ============================================================
    // PASSWORD VALIDATION
    // Matches frontend password rules
    // ============================================================

    private static bool IsStrongPassword(
        string? password)
    {
        if (string.IsNullOrWhiteSpace(password))
            return false;

        if (password.Length < 8)
            return false;

        if (!password.Any(char.IsUpper))
            return false;

        if (!password.Any(char.IsLower))
            return false;

        if (!password.Any(char.IsDigit))
            return false;

        if (!password.Any(x =>
                !char.IsLetterOrDigit(x)))
            return false;

        return true;
    }
}

/// <summary>
/// Request model for updating direct per-user permissions.
/// This replaces the old role-permission DTO naming.
/// </summary>
public sealed class UserPermissionUpdateDto
{
    public string Module { get; set; } = string.Empty;
    public bool CanView { get; set; }
    public bool CanCreate { get; set; }
    public bool CanEdit { get; set; }
    public bool CanDelete { get; set; }
}

public sealed class AssignPharmacyDto
{
    public int PharmacyId { get; set; }
    public int BranchId { get; set; }
}

public sealed class AssignAdminRoleDto
{
    public int? RoleId { get; set; }
    public string? RoleName { get; set; }
}


