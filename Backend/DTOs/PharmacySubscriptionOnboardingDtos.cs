using System.ComponentModel.DataAnnotations;
using System.Text;
using AuthDemo.Models;

namespace AuthDemo.DTOs;

public sealed class SubmitPharmacySubscriptionRequest
{
    [Range(1, int.MaxValue)] public int PlanId { get; init; }
    [Required, RegularExpression("^(monthly|annual)$")]
    public string BillingFrequency { get; init; } = "";
    [Required, StringLength(150)] public string FullName { get; init; } = "";
    [Required, StringLength(200, MinimumLength = 2)] public string PharmacyName { get; init; } = "";
    [Required, EmailAddress, StringLength(256)] public string Email { get; init; } = "";
    [Required, Phone, StringLength(20)] public string Phone { get; init; } = "";
    [StringLength(100)] public string? City { get; init; }
    [Range(1, int.MaxValue)] public int? BranchCount { get; init; }
    [StringLength(2000)] public string? Message { get; init; }
}

public sealed class AcceptPharmacyInvitationRequest : IValidatableObject
{
    [Required, RegularExpression("^[A-Fa-f0-9]{64}$")] public string Token { get; init; } = "";
    [Required, StringLength(72, MinimumLength = 12)] public string Password { get; init; } = "";

    public IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        if (Password is not null && Encoding.UTF8.GetByteCount(Password) > 72)
            yield return new ValidationResult("Password must be at most 72 UTF-8 bytes.", new[] { nameof(Password) });
    }
}

public sealed class PublicPharmacyCheckoutRequest : IValidatableObject
{
    public int PlanId { get; init; }
    [StringLength(64)] public string? PlanCode { get; init; }
    public string? BillingCycle { get; init; }
    public string? BillingFrequency { get; init; }
    [Required, StringLength(150)] public string FullName { get; init; } = "";
    [Required, StringLength(200, MinimumLength = 2)] public string PharmacyName { get; init; } = "";
    [Required, EmailAddress, StringLength(256)] public string Email { get; init; } = "";
    [Required, Phone, StringLength(20)] public string Phone { get; init; } = "";
    [StringLength(100)] public string? City { get; init; }
    [Range(1, int.MaxValue)] public int? BranchCount { get; init; }
    [Required, StringLength(1000)] public string ReturnUrl { get; init; } = "";
    [Required, StringLength(100, MinimumLength = 8)] public string IdempotencyKey { get; init; } = "";

    public string ResolveBillingCycle() =>
        (!string.IsNullOrWhiteSpace(BillingCycle) ? BillingCycle : BillingFrequency ?? "")
            .Trim().ToLowerInvariant();

    public IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        if (PlanId <= 0 && string.IsNullOrWhiteSpace(PlanCode))
            yield return new ValidationResult("Either PlanId or PlanCode is required.", new[] { nameof(PlanId) });

        var cycle = ResolveBillingCycle();
        if (cycle is not ("monthly" or "annual"))
            yield return new ValidationResult("BillingCycle must be 'monthly' or 'annual'.", new[] { nameof(BillingCycle) });

        if (!Uri.TryCreate(ReturnUrl, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && !(uri.IsLoopback && uri.Scheme == Uri.UriSchemeHttp)))
        {
            yield return new ValidationResult("ReturnUrl must be a valid HTTPS URL (or loopback HTTP for local development).", new[] { nameof(ReturnUrl) });
        }

        var trimmedKey = (IdempotencyKey ?? "").Trim();
        if (trimmedKey.Length < 8 || trimmedKey.Length > 64 ||
            !System.Text.RegularExpressions.Regex.IsMatch(trimmedKey, "^[A-Za-z0-9_-]+$"))
        {
            yield return new ValidationResult("IdempotencyKey must be 8-64 alphanumeric, hyphen, or underscore characters.", new[] { nameof(IdempotencyKey) });
        }
    }
}

public sealed class VerifyPharmacyCheckoutRequest
{
    [Required, StringLength(40, MinimumLength = 8)] public string OrderId { get; init; } = "";
    [Required, RegularExpression("^[A-Fa-f0-9]{64}$")] public string ReturnToken { get; init; } = "";
}

public sealed class PublicDemoRequestDto
{
    [Required, StringLength(150)] public string FullName { get; init; } = "";
    [Required, StringLength(200, MinimumLength = 2)] public string PharmacyName { get; init; } = "";
    [Required, EmailAddress, StringLength(256)] public string Email { get; init; } = "";
    [Required, Phone, StringLength(20)] public string Phone { get; init; } = "";
    [StringLength(100)] public string? City { get; init; }
    [Range(1, int.MaxValue)] public int? BranchCount { get; init; }
    [StringLength(2000)] public string? Message { get; init; }
}

internal static class PharmacyPublicPlanPricing
{
    public static long? AnnualAmountPaise(PharmacySubscriptionPlan plan) =>
        plan.BillingIntervalMonths == 1 && plan.AmountPaise is int monthly
            ? (long)Math.Round(monthly * 12m * 0.8m, MidpointRounding.AwayFromZero)
            : null;

    public static long? MonthlyAmountPaise(PharmacySubscriptionPlan plan) =>
        plan.BillingIntervalMonths == 1 && plan.AmountPaise is int monthly ? monthly : null;

    public static long? AnnualQuote(PharmacySubscriptionPlan plan) =>
        plan.BillingIntervalMonths == 12 ? plan.AmountPaise : AnnualAmountPaise(plan);
}
