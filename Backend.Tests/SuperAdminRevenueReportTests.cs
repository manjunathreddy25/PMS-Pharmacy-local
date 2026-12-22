using System.Security.Claims;
using System.Text.Json;
using AuthDemo.Controllers;
using AuthDemo.Data;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services;
using AuthDemo.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace Backend.Tests;

public class SuperAdminRevenueReportTests
{
    private static AppDbContext CreateDb(string name)
    {
        var opts = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(name)
            .Options;
        return new AppDbContext(opts);
    }

    private sealed class StubEmailService : IEmailService
    {
        public Task SendPharmacySubscriptionPaymentLinkAsync(string recipientEmail, string recipientName, string paymentUrl) => Task.CompletedTask;
        public Task SendPharmacySubscriptionInvitationAsync(string recipientEmail, string recipientName, string inviteUrl) => Task.CompletedTask;
        public Task SendPasswordResetOtpAsync(string recipientEmail, string recipientName, string otp) => Task.CompletedTask;
        public Task SendPharmacyAdminWelcomeEmailAsync(string recipientEmail, string recipientName, string temporaryPassword, string loginUrl) => Task.CompletedTask;
        public Task SendPharmacistWelcomeEmailAsync(string recipientEmail, string recipientName, string temporaryPassword, string loginUrl) => Task.CompletedTask;
        public Task SendDemoVideoEmailAsync(string recipientEmail, string recipientName, string pharmacyName, string videoUrl) => Task.CompletedTask;
        public Task SendHtmlEmailAsync(string recipientEmail, string recipientName, string subject, string htmlBody) => Task.CompletedTask;
    }

    private sealed class StubHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new HttpClient();
    }

    private static PharmacySuperAdminController CreateController(AppDbContext db)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>()).Build();
        var cashfree = new PmsCashfreeSupport(config, new StubHttpClientFactory());
        var entitlement = new SubscriptionEntitlementService(db);
        var controller = new PharmacySuperAdminController(
            db,
            new StubEmailService(),
            config,
            cashfree,
            entitlement);

        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, "999"),
                    new Claim(ClaimTypes.Role, "PharmacySuperAdmin")
                }, "TestAuth"))
            }
        };
        return controller;
    }

    private static JsonElement ParseResult(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        var json = JsonSerializer.Serialize(ok.Value);
        return JsonDocument.Parse(json).RootElement;
    }

    [Fact]
    public async Task RevenueReport_UsesActiveAdminAssignments_ExcludesUnassignedInactiveAndDeleted()
    {
        await using var db = CreateDb(nameof(RevenueReport_UsesActiveAdminAssignments_ExcludesUnassignedInactiveAndDeleted));

        // 4 active pharmacies + 1 unassigned active pharmacy + 1 deleted/inactive pharmacy
        var p1 = new PharmacyTenant { Id = 1, Name = "Alpha Pharmacy", IsActive = true };
        var p2 = new PharmacyTenant { Id = 2, Name = "Beta Pharmacy", IsActive = true };
        var p3 = new PharmacyTenant { Id = 3, Name = "Gamma Pharmacy", IsActive = true };
        var p4 = new PharmacyTenant { Id = 4, Name = "Delta Pharmacy", IsActive = true };
        var pUnassigned = new PharmacyTenant { Id = 5, Name = "Unassigned Pharmacy", IsActive = true };
        var pDeleted = new PharmacyTenant { Id = 6, Name = "Deleted Pharmacy", IsActive = false };
        db.Pharmacies.AddRange(p1, p2, p3, p4, pUnassigned, pDeleted);

        // 4 active admins + 1 inactive admin + 1 active admin on deleted pharmacy
        db.Users.AddRange(
            new User { Id = 11, Name = "Admin 1", Email = "a1@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 1, PasswordHash = "x" },
            new User { Id = 12, Name = "Admin 2", Email = "a2@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 2, PasswordHash = "x" },
            new User { Id = 13, Name = "Admin 3", Email = "a3@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 3, PasswordHash = "x" },
            new User { Id = 14, Name = "Admin 4", Email = "a4@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 4, PasswordHash = "x" },
            new User { Id = 15, Name = "Inactive Admin", Email = "a5@test.com", Role = "PharmacyAdmin", IsActive = false, PharmacyId = 5, PasswordHash = "x" },
            new User { Id = 16, Name = "Deleted Pharm Admin", Email = "a6@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 6, PasswordHash = "x" }
        );

        var billDate = new DateTime(2026, 12, 15, 10, 0, 0, DateTimeKind.Utc);
        db.PharmacyBills.AddRange(
            new PharmacyBill { Id = 101, PharmacyId = 1, BranchId = 1, PatientId = 1, PrescriptionId = 1, SubTotal = 1000m, GSTAmount = 120m, GrandTotal = 1120m, PaymentStatus = "Paid", BillDate = billDate },
            new PharmacyBill { Id = 102, PharmacyId = 1, BranchId = 1, PatientId = 1, PrescriptionId = 2, SubTotal = 500m, GSTAmount = 60m, GrandTotal = 560m, PaymentStatus = "Cancelled", BillDate = billDate },
            new PharmacyBill { Id = 103, PharmacyId = 5, BranchId = 5, PatientId = 1, PrescriptionId = 3, SubTotal = 999m, GSTAmount = 0m, GrandTotal = 999m, PaymentStatus = "Paid", BillDate = billDate }
        );
        await db.SaveChangesAsync();

        var controller = CreateController(db);
        var result = await controller.PharmacyWiseRevenueReport(
            new DateTime(2026, 12, 1),
            new DateTime(2026, 12, 21),
            null,
            null);

        var root = ParseResult(result);
        Assert.True(root.GetProperty("success").GetBoolean());

        // Cache headers check
        Assert.Equal("no-store, private", controller.Response.Headers["Cache-Control"].ToString());
        Assert.Equal("no-cache", controller.Response.Headers["Pragma"].ToString());
        Assert.Equal("0", controller.Response.Headers["Expires"].ToString());

        var data = root.GetProperty("data");
        Assert.Equal(4, data.GetArrayLength());

        var pharmacyIds = data.EnumerateArray().Select(x => x.GetProperty("pharmacyId").GetInt32()).ToList();
        Assert.DoesNotContain(5, pharmacyIds); // Unassigned pharmacy excluded
        Assert.DoesNotContain(6, pharmacyIds); // Deleted pharmacy excluded

        var adminIds = data.EnumerateArray().Select(x => x.GetProperty("adminId").GetInt32()).ToList();
        Assert.DoesNotContain(15, adminIds); // Inactive admin excluded
        Assert.DoesNotContain(16, adminIds); // Deleted pharmacy admin excluded

        var summary = root.GetProperty("summary");
        Assert.Equal(4, summary.GetProperty("totalAdmins").GetInt32());
        Assert.Equal(4, summary.GetProperty("totalPharmacies").GetInt32());
        Assert.Equal(1120m, summary.GetProperty("totalRevenue").GetDecimal());
        Assert.Equal(1000m, summary.GetProperty("totalSales").GetDecimal());
    }

    [Fact]
    public async Task RevenueReport_DateFilteringAndInvalidRange_ReturnsExpectedResults()
    {
        await using var db = CreateDb(nameof(RevenueReport_DateFilteringAndInvalidRange_ReturnsExpectedResults));
        db.Pharmacies.Add(new PharmacyTenant { Id = 1, Name = "Alpha Pharmacy", IsActive = true });
        db.Users.Add(new User { Id = 11, Name = "Admin 1", Email = "a1@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 1, PasswordHash = "x" });

        db.PharmacyBills.AddRange(
            new PharmacyBill { Id = 1, PharmacyId = 1, BranchId = 1, PatientId = 1, PrescriptionId = 1, SubTotal = 100m, GSTAmount = 10m, GrandTotal = 110m, PaymentStatus = "Paid", BillDate = new DateTime(2026, 12, 10, 10, 0, 0, DateTimeKind.Utc) },
            new PharmacyBill { Id = 2, PharmacyId = 1, BranchId = 1, PatientId = 1, PrescriptionId = 2, SubTotal = 300m, GSTAmount = 30m, GrandTotal = 330m, PaymentStatus = "Paid", BillDate = new DateTime(2026, 11, 20, 10, 0, 0, DateTimeKind.Utc) }
        );
        await db.SaveChangesAsync();

        var controller = CreateController(db);

        // Invalid range -> 400
        var bad = await controller.PharmacyWiseRevenueReport(new DateTime(2026, 12, 20), new DateTime(2026, 12, 10), null, null);
        Assert.IsType<BadRequestObjectResult>(bad);

        // Valid December range excludes November bill
        var dec = ParseResult(await controller.PharmacyWiseRevenueReport(new DateTime(2026, 12, 1), new DateTime(2026, 12, 21), null, null));
        Assert.Equal(110m, dec.GetProperty("summary").GetProperty("totalRevenue").GetDecimal());
    }

    [Fact]
    public async Task RevenueReport_ReflectsNewAdminAndAssignmentChangesImmediately_WithoutCaching()
    {
        await using var db = CreateDb(nameof(RevenueReport_ReflectsNewAdminAndAssignmentChangesImmediately_WithoutCaching));
        db.Pharmacies.AddRange(
            new PharmacyTenant { Id = 1, Name = "Alpha", IsActive = true },
            new PharmacyTenant { Id = 2, Name = "Beta", IsActive = true }
        );
        db.Users.Add(new User { Id = 11, Name = "Admin 1", Email = "a1@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 1, PasswordHash = "x" });
        await db.SaveChangesAsync();

        var controller = CreateController(db);
        var first = ParseResult(await controller.PharmacyWiseRevenueReport(new DateTime(2026, 12, 1), new DateTime(2026, 12, 21), null, null));
        Assert.Equal(1, first.GetProperty("data").GetArrayLength());

        // Add new active admin for Pharmacy 2
        db.Users.Add(new User { Id = 12, Name = "Admin 2", Email = "a2@test.com", Role = "PharmacyAdmin", IsActive = true, PharmacyId = 2, PasswordHash = "x" });
        await db.SaveChangesAsync();

        var second = ParseResult(await controller.PharmacyWiseRevenueReport(new DateTime(2026, 12, 1), new DateTime(2026, 12, 21), null, null));
        Assert.Equal(2, second.GetProperty("data").GetArrayLength());

        // Reassign Admin 2 to Pharmacy 1 -> Beta becomes unassigned and disappears, totalAdmins remains 2
        var admin2 = await db.Users.FirstAsync(u => u.Id == 12);
        admin2.PharmacyId = 1;
        await db.SaveChangesAsync();

        var third = ParseResult(await controller.PharmacyWiseRevenueReport(new DateTime(2026, 12, 1), new DateTime(2026, 12, 21), null, null));
        Assert.Equal(1, third.GetProperty("summary").GetProperty("totalPharmacies").GetInt32());
    }

    [Fact]
    public void SuperAdminController_RequiresPharmacySuperAdminRole_Returns403ForOthers()
    {
        var attr = typeof(PharmacySuperAdminController)
            .GetCustomAttributes(typeof(AuthorizeAttribute), inherit: true)
            .Cast<AuthorizeAttribute>()
            .FirstOrDefault();

        Assert.NotNull(attr);
        Assert.Equal("PharmacySuperAdmin", attr!.Roles);
    }
}
