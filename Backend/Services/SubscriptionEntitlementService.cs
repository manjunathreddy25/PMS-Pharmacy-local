using System.Text.Json;
using AuthDemo.Constants;
using AuthDemo.Data;
using AuthDemo.Helpers;
using AuthDemo.Models;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Services;

public sealed record ResolvedEntitlement(
    bool HasSubscriptionRecord,
    bool IsActive,
    string PlanCode,
    int? MaxAdmins,
    int? MaxPharmacists,
    int? MaxBranches,
    IReadOnlySet<string> AllowedRoles,
    IReadOnlySet<string> AllowedPermissionKeys,
    int Version);

public sealed class SubscriptionEntitlementService
{
    public static readonly IReadOnlySet<string> ServerAllowlistedRoles =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "PharmacyAdmin", "Pharmacist" };

    public static readonly IReadOnlySet<string> ServerAllowlistedPermissions =
        new HashSet<string>(PermissionModules.All, StringComparer.OrdinalIgnoreCase);

    private readonly AppDbContext _db;
    public SubscriptionEntitlementService(AppDbContext db) => _db = db;

    public async Task<ResolvedEntitlement> ResolvePharmacyEntitlementAsync(int pharmacyId, CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;
        var latestPaid = await _db.PharmacySubscriptionRequests.AsNoTracking()
            .Where(r => r.PharmacyId == pharmacyId && r.Status == "Paid")
            .OrderByDescending(r => r.ActivatedAt ?? r.PaidAt ?? r.CreatedAt)
            .ThenByDescending(r => r.Id)
            .FirstOrDefaultAsync(ct);

        if (latestPaid == null)
        {
            var anySub = await _db.PharmacySubscriptionRequests.AsNoTracking()
                .AnyAsync(r => r.PharmacyId == pharmacyId, ct);

            if (!anySub)
            {
                // Legacy manually-created pharmacy without a self-service subscription record.
                return new ResolvedEntitlement(
                    HasSubscriptionRecord: false,
                    IsActive: true,
                    PlanCode: "LEGACY",
                    MaxAdmins: null,
                    MaxPharmacists: null,
                    MaxBranches: null,
                    AllowedRoles: ServerAllowlistedRoles,
                    AllowedPermissionKeys: ServerAllowlistedPermissions,
                    Version: 1);
            }

            return new ResolvedEntitlement(
                HasSubscriptionRecord: true,
                IsActive: false,
                PlanCode: "NONE",
                MaxAdmins: 0,
                MaxPharmacists: 0,
                MaxBranches: 0,
                AllowedRoles: new HashSet<string>(StringComparer.OrdinalIgnoreCase),
                AllowedPermissionKeys: new HashSet<string>(StringComparer.OrdinalIgnoreCase),
                Version: 1);
        }

        if (latestPaid.ExpiresAt.HasValue && latestPaid.ExpiresAt.Value <= now)
        {
            return new ResolvedEntitlement(
                HasSubscriptionRecord: true,
                IsActive: false,
                PlanCode: latestPaid.PlanCode ?? latestPaid.PlanName,
                MaxAdmins: 0,
                MaxPharmacists: 0,
                MaxBranches: 0,
                AllowedRoles: new HashSet<string>(StringComparer.OrdinalIgnoreCase),
                AllowedPermissionKeys: new HashSet<string>(StringComparer.OrdinalIgnoreCase),
                Version: latestPaid.EntitlementVersion);
        }

        var plan = await _db.PharmacySubscriptionPlans.AsNoTracking()
            .FirstOrDefaultAsync(p => p.Id == latestPaid.PlanId, ct);

        var maxBranches = latestPaid.MaxBranches ?? latestPaid.BranchLimit ?? plan?.MaxBranches ?? plan?.BranchLimit;
        var maxAdmins = latestPaid.MaxAdmins ?? plan?.MaxAdmins;
        var maxPharmacists = latestPaid.MaxPharmacists ?? plan?.MaxPharmacists;
        var allowedRoles = ParseAllowlisted(latestPaid.AllowedRolesJson ?? plan?.AllowedRolesJson, ServerAllowlistedRoles);
        var allowedPerms = ParseAllowlisted(latestPaid.AllowedPermissionKeysJson ?? plan?.AllowedPermissionKeysJson, ServerAllowlistedPermissions);
        var planCode = !string.IsNullOrWhiteSpace(latestPaid.PlanCode) ? latestPaid.PlanCode! : (plan?.Code ?? latestPaid.PlanName);

        return new ResolvedEntitlement(
            HasSubscriptionRecord: true,
            IsActive: true,
            PlanCode: planCode,
            MaxAdmins: maxAdmins,
            MaxPharmacists: maxPharmacists,
            MaxBranches: maxBranches,
            AllowedRoles: allowedRoles,
            AllowedPermissionKeys: allowedPerms,
            Version: latestPaid.EntitlementVersion);
    }

    public async Task<IActionResult?> CheckAdminLimitAsync(int pharmacyId, int addingCount = 1, CancellationToken ct = default)
    {
        var ent = await ResolvePharmacyEntitlementAsync(pharmacyId, ct);
        if (!ent.IsActive)
            return InactiveError(ent.PlanCode);
        if (!ent.AllowedRoles.Contains("PharmacyAdmin"))
            return FeatureNotIncludedError("role", "PharmacyAdmin", ent.PlanCode);
        if (ent.MaxAdmins.HasValue)
        {
            var current = await _db.Users.AsNoTracking()
                .CountAsync(u => u.PharmacyId == pharmacyId && u.Role == "PharmacyAdmin" && u.IsActive, ct);
            if (current + addingCount > ent.MaxAdmins.Value)
                return LimitReachedError("admins", current, ent.MaxAdmins.Value, ent.PlanCode);
        }
        return null;
    }

    public async Task<IActionResult?> CheckPharmacistLimitAsync(int pharmacyId, int addingCount = 1, CancellationToken ct = default)
    {
        var ent = await ResolvePharmacyEntitlementAsync(pharmacyId, ct);
        if (!ent.IsActive)
            return InactiveError(ent.PlanCode);
        if (!ent.AllowedRoles.Contains("Pharmacist"))
            return FeatureNotIncludedError("role", "Pharmacist", ent.PlanCode);
        if (ent.MaxPharmacists.HasValue)
        {
            var current = await _db.Users.AsNoTracking()
                .CountAsync(u => u.PharmacyId == pharmacyId && u.Role == "Pharmacist" && u.IsActive, ct);
            if (current + addingCount > ent.MaxPharmacists.Value)
                return LimitReachedError("pharmacists", current, ent.MaxPharmacists.Value, ent.PlanCode);
        }
        return null;
    }

    public async Task<IActionResult?> CheckBranchLimitAsync(int pharmacyId, int addingCount = 1, CancellationToken ct = default)
    {
        var ent = await ResolvePharmacyEntitlementAsync(pharmacyId, ct);
        if (!ent.IsActive)
            return InactiveError(ent.PlanCode);
        if (ent.MaxBranches.HasValue)
        {
            var current = await _db.Branches.AsNoTracking()
                .CountAsync(b => b.PharmacyId == pharmacyId && b.IsActive, ct);
            if (current + addingCount > ent.MaxBranches.Value)
                return LimitReachedError("branches", current, ent.MaxBranches.Value, ent.PlanCode);
        }
        return null;
    }

    public async Task<IActionResult?> CheckRoleAndPermissionsAsync(
        int pharmacyId,
        string role,
        IEnumerable<string> modules,
        CancellationToken ct = default)
    {
        var ent = await ResolvePharmacyEntitlementAsync(pharmacyId, ct);
        if (!ent.IsActive)
            return InactiveError(ent.PlanCode);

        if (!ServerAllowlistedRoles.Contains(role) || !ent.AllowedRoles.Contains(role))
            return FeatureNotIncludedError("role", role, ent.PlanCode);

        foreach (var raw in modules)
        {
            var canonical = PharmacyPermissionChecker.ResolveAdminSidebarModule(raw);
            if (string.IsNullOrWhiteSpace(canonical) ||
                !ServerAllowlistedPermissions.Contains(canonical) ||
                !ent.AllowedPermissionKeys.Contains(canonical))
            {
                return FeatureNotIncludedError("permission", raw, ent.PlanCode);
            }
        }

        return null;
    }

    public async Task<List<string>> FilterAllowedModulesAsync(
        int pharmacyId,
        IEnumerable<string> candidateModules,
        CancellationToken ct = default)
    {
        var ent = await ResolvePharmacyEntitlementAsync(pharmacyId, ct);
        if (!ent.IsActive) return new List<string>();
        return candidateModules
            .Select(m => PharmacyPermissionChecker.ResolveAdminSidebarModule(m))
            .Where(m => !string.IsNullOrWhiteSpace(m) && ent.AllowedPermissionKeys.Contains(m!))
            .Select(m => m!)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    public static IReadOnlySet<string> ParseAllowlisted(string? json, IReadOnlySet<string> allowlist)
    {
        if (string.IsNullOrWhiteSpace(json))
            return new HashSet<string>(allowlist, StringComparer.OrdinalIgnoreCase);

        try
        {
            var list = JsonSerializer.Deserialize<string[]>(json);
            if (list == null)
                return new HashSet<string>(allowlist, StringComparer.OrdinalIgnoreCase);

            var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in list)
            {
                var trimmed = item?.Trim();
                if (!string.IsNullOrEmpty(trimmed) && allowlist.Contains(trimmed))
                    set.Add(trimmed);
            }
            return set;
        }
        catch
        {
            return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        }
    }

    private static IActionResult LimitReachedError(string resource, int currentCount, int limit, string planCode) =>
        new ObjectResult(new
        {
            success = false,
            code = "SUBSCRIPTION_LIMIT_REACHED",
            message = $"Your {planCode} plan limit for {resource} ({limit}) has been reached.",
            resource,
            currentCount,
            limit,
            planCode
        })
        { StatusCode = StatusCodes.Status403Forbidden };

    private static IActionResult FeatureNotIncludedError(string kind, string feature, string planCode) =>
        new ObjectResult(new
        {
            success = false,
            code = "PLAN_FEATURE_NOT_INCLUDED",
            message = $"The requested {kind} '{feature}' is not included in your {planCode} plan.",
            feature,
            planCode
        })
        { StatusCode = StatusCodes.Status403Forbidden };

    private static IActionResult InactiveError(string planCode) =>
        new ObjectResult(new
        {
            success = false,
            code = "PLAN_FEATURE_NOT_INCLUDED",
            message = "Active pharmacy subscription is required for this operation.",
            planCode
        })
        { StatusCode = StatusCodes.Status403Forbidden };
}
