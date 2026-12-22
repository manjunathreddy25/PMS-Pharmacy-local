using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using AuthDemo.Constants;
using AuthDemo.Data;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using MySqlConnector;

namespace AuthDemo.Controllers;

[ApiController]
[Authorize(Roles = "PharmacyAdmin")]
[Route("api/roles")]
public sealed class RolesController(
    AppDbContext db,
    PharmacyPermissionChecker permissions,
    SubscriptionEntitlementService entitlementService) : PharmacyApiControllerBase
{
    public sealed record ModulePermission(string Module, bool CanView, bool CanCreate, bool CanEdit, bool CanDelete);

    public sealed record TemplateRequest(
        [Required, StringLength(100)] string Name,
        [StringLength(500)] string? Description,
        [Required, MaxLength(16)] ModulePermission[] Permissions);

    public sealed record AssignmentRequest([Range(1, int.MaxValue)] int PharmacistId);

    private IQueryable<PharmacistPermissionTemplate> Templates =>
        db.PharmacistPermissionTemplates.Where(x => x.PharmacyId == PharmacyId);

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct)
    {
        if (!await Allowed("View", ct)) return Forbid();
        var templates = await Templates.AsNoTracking().OrderBy(x => x.Name).ToListAsync(ct);
        return Ok(new { data = templates.Select(Describe), allowedModules = PermissionModules.Pharmacist });
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> Get(int id, CancellationToken ct)
    {
        if (!await Allowed("View", ct)) return Forbid();
        var template = await Templates.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id, ct);
        return template == null ? NotFound() : Ok(new { data = Describe(template) });
    }

    [HttpPost]
    public Task<IActionResult> Create(TemplateRequest request, CancellationToken ct) => Save(null, request, ct);

    [HttpPut("{id:int}")]
    public Task<IActionResult> Update(int id, TemplateRequest request, CancellationToken ct) => Save(id, request, ct);

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> Delete(int id, CancellationToken ct)
    {
        if (!await Allowed("Delete", ct)) return Forbid();
        var deleted = await Templates.Where(x => x.Id == id).ExecuteDeleteAsync(ct);
        return deleted == 0 ? NotFound() : NoContent();
    }

    [HttpPost("{id:int}/assign")]
    public async Task<IActionResult> Assign(int id, AssignmentRequest request, CancellationToken ct)
    {
        if (!await Allowed("Edit", ct)) return Forbid();
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, ct);
        var template = await Templates.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id, ct);
        if (template == null) return NotFound();
        var internalId = await db.PharmacyPharmacistIdentities.AsNoTracking()
            .Where(x => x.PharmacyId == PharmacyId && x.PharmacistId == request.PharmacistId)
            .Select(x => (int?)x.ExistingUserId).SingleOrDefaultAsync(ct);
        if (internalId == null) return NotFound();
        var pharmacist = await db.Users
            .FromSqlInterpolated($"SELECT * FROM `Users` WHERE `Id` = {internalId.Value} FOR UPDATE")
            .AsNoTracking().SingleOrDefaultAsync(x =>
                x.PharmacyId == PharmacyId && x.Role == "Pharmacist" && x.IsActive && x.AccountStatus == "Active", ct);
        if (pharmacist == null) return NotFound();

        var rules = ReadRules(template);
        if (!await CanDelegate(rules)) return Forbid();
        var entitlementError = await entitlementService.CheckRoleAndPermissionsAsync(
            PharmacyId,
            "Pharmacist",
            rules.Where(r => r.CanView || r.CanCreate || r.CanEdit || r.CanDelete).Select(r => r.Module),
            ct);
        if (entitlementError is not null) return entitlementError;
        var existing = await db.UserPermissions.Where(x => x.UserId == pharmacist.Id).ToListAsync(ct);
        var now = DateTime.UtcNow;
        foreach (var rule in rules)
        {
            var matches = existing.Where(x =>
                string.Equals(PharmacyPermissionChecker.ResolveAdminSidebarModule(x.Module), rule.Module,
                    StringComparison.OrdinalIgnoreCase)).ToList();
            var permission = matches.FirstOrDefault(x => x.Module == rule.Module) ?? matches.FirstOrDefault();
            if (permission == null)
            {
                permission = new UserPermission { UserId = pharmacist.Id };
                db.UserPermissions.Add(permission);
            }
            db.UserPermissions.RemoveRange(matches.Where(x => x != permission));
            permission.Module = rule.Module;
            permission.CanView = rule.CanView;
            permission.CanCreate = rule.CanCreate;
            permission.CanEdit = rule.CanEdit;
            permission.CanDelete = rule.CanDelete;
            permission.AssignedByUserId = UserId;
            permission.UpdatedAt = now;
        }
        db.UserPermissions.RemoveRange(existing.Where(x => !PermissionModules.Pharmacist.Contains(
            PharmacyPermissionChecker.ResolveAdminSidebarModule(x.Module), StringComparer.OrdinalIgnoreCase)));
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Ok(new { data = new { roleId = id, pharmacistId = request.PharmacistId, permissions = rules } });
    }

    private async Task<IActionResult> Save(int? id, TemplateRequest request, CancellationToken ct)
    {
        if (!await Allowed(id.HasValue ? "Edit" : "Create", ct)) return Forbid();
        var modules = new Dictionary<string, ModulePermission>(StringComparer.OrdinalIgnoreCase);
        foreach (var rule in request.Permissions)
        {
            var module = PharmacyPermissionChecker.ResolveAdminSidebarModule(rule?.Module);
            if (rule == null || !PermissionModules.Pharmacist.Contains(module) ||
                !modules.TryAdd(module, rule with { Module = module }))
                return BadRequest(new { message = "Each permission must use a distinct pharmacist module." });
        }
        var rules = PermissionModules.Pharmacist.Select(module =>
            modules.GetValueOrDefault(module) ?? new ModulePermission(module, false, false, false, false)).ToArray();
        if (!await CanDelegate(rules)) return Forbid();

        var template = id.HasValue
            ? await Templates.SingleOrDefaultAsync(x => x.Id == id, ct)
            : new PharmacistPermissionTemplate { PharmacyId = PharmacyId, CreatedByUserId = UserId };
        if (template == null) return NotFound();
        template.Name = request.Name.Trim();
        template.Description = request.Description?.Trim();
        template.PermissionsJson = JsonSerializer.Serialize(rules);
        template.UpdatedAt = DateTime.UtcNow;
        if (!id.HasValue) db.PharmacistPermissionTemplates.Add(template);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException exception) when (exception.InnerException is MySqlException { Number: 1062 })
        {
            return Conflict(new { message = "A role template with this name already exists." });
        }
        return id.HasValue ? Ok(new { data = Describe(template) })
            : CreatedAtAction(nameof(Get), new { id = template.Id }, new { data = Describe(template) });
    }

    private async Task<bool> Allowed(string action, CancellationToken ct) =>
        OptionalPharmacyId is int pharmacy && await db.Users.AsNoTracking().AnyAsync(x =>
            x.Id == UserId && x.PharmacyId == pharmacy && x.IsActive &&
            x.Role == "PharmacyAdmin" && x.AccountStatus == "Active", ct) &&
        await permissions.HasPermissionAsync(UserId, "Roles & Permissions", action);

    private async Task<bool> CanDelegate(IEnumerable<ModulePermission> rules)
    {
        foreach (var rule in rules)
        {
            var module = PharmacyPermissionChecker.ParentAdminModuleForPharmacist(rule.Module);
            if ((rule.CanView && !await permissions.HasPermissionAsync(UserId, module, "View")) ||
                (rule.CanCreate && !await permissions.HasPermissionAsync(UserId, module, "Create")) ||
                (rule.CanEdit && !await permissions.HasPermissionAsync(UserId, module, "Edit")) ||
                (rule.CanDelete && !await permissions.HasPermissionAsync(UserId, module, "Delete")))
                return false;
        }
        return true;
    }

    private static ModulePermission[] ReadRules(PharmacistPermissionTemplate template) =>
        JsonSerializer.Deserialize<ModulePermission[]>(template.PermissionsJson)!;

    private static object Describe(PharmacistPermissionTemplate template) =>
        new { template.Id, template.Name, template.Description, permissions = ReadRules(template), template.UpdatedAt };
}
