using System.ComponentModel.DataAnnotations;

namespace AuthDemo.Models;

public sealed class PharmacySubscriptionPlan
{
    public int Id { get; set; }
    [MaxLength(50)] public string Code { get; set; } = string.Empty;
    [MaxLength(120)] public string Name { get; set; } = string.Empty;
    public int? AmountPaise { get; set; }
    public int BillingIntervalMonths { get; set; }
    public int? BranchLimit { get; set; }
    public int? PharmacistLimit { get; set; }
    public string? Tagline { get; set; }
    public string? Badge { get; set; }
    public bool Popular { get; set; }
    public bool IsPublished { get; set; }
    public int? MaxAdmins { get; set; }
    public int? MaxPharmacists { get; set; }
    public int? MaxBranches { get; set; }
    [MaxLength(500)] public string? AllowedRolesJson { get; set; }
    [MaxLength(2000)] public string? AllowedPermissionKeysJson { get; set; }
    [MaxLength(2000)] public string? FeaturesJson { get; set; }
    public int EntitlementVersion { get; set; } = 1;
}
