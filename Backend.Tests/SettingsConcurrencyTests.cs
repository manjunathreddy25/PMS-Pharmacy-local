using System.Security.Claims;
using System.Text.Json;
using AuthDemo.Controllers;
using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services;
using AuthDemo.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Xunit;

namespace Backend.Tests;

public class SettingsConcurrencyTests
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

    private sealed class StubEnv : IWebHostEnvironment
    {
        public string WebRootPath { get; set; } = "";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string ApplicationName { get; set; } = "Test";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public string ContentRootPath { get; set; } = Path.GetTempPath();
        public string EnvironmentName { get; set; } = "Development";
    }

    private static PharmacySuperAdminController CreateSuperAdminController(AppDbContext db)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>()).Build();
        var cashfree = new PmsCashfreeSupport(config, new StubHttpClientFactory());
        var entitlement = new SubscriptionEntitlementService(db);
        var controller = new PharmacySuperAdminController(db, new StubEmailService(), config, cashfree, entitlement);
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

    private static PharmacyAdminSettingsController CreateAdminSettingsController(AppDbContext db)
    {
        var checker = new PharmacyPermissionChecker(db);
        var controller = new PharmacyAdminSettingsController(db, checker, new StubEnv());
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, "10"),
                    new Claim(ClaimTypes.Role, "PharmacyAdmin"),
                    new Claim("PharmacyId", "1"),
                    new Claim("BranchId", "1")
                }, "TestAuth"))
            }
        };
        return controller;
    }

    private static JsonElement ParseJson(object? value) =>
        JsonDocument.Parse(JsonSerializer.Serialize(value)).RootElement;

    [Fact]
    public async Task SuperAdminSettings_Update_MissingRecord_ConflictAndRetry()
    {
        await using var db = CreateDb(nameof(SuperAdminSettings_Update_MissingRecord_ConflictAndRetry));
        db.PharmacySystemSettings.Add(new PharmacySystemSetting
        {
            Id = 1,
            AppName = "Initial PMS",
            Timezone = "Asia/Kolkata",
            Currency = "INR",
            IsEnabled = true,
            UpdatedAt = new DateTime(2026, 12, 21, 10, 0, 0, DateTimeKind.Utc)
        });
        await db.SaveChangesAsync();

        var controller = CreateSuperAdminController(db);

        // Missing settings ID -> 404 SETTINGS_NOT_FOUND
        var notFound = Assert.IsType<NotFoundObjectResult>(await controller.SaveSettings(new SuperAdminSettingsDto(
            "App", "Asia/Kolkata", "INR", true, null, Id: 999)));
        Assert.Equal("SETTINGS_NOT_FOUND", ParseJson(notFound.Value).GetProperty("code").GetString());

        // Load latest
        var loaded = ParseJson(Assert.IsType<OkObjectResult>(await controller.GetSettings()).Value).GetProperty("Settings");
        var v1 = loaded.GetProperty("RowVersion").GetString();

        // First update succeeds & returns new RowVersion
        var updated1 = ParseJson(Assert.IsType<OkObjectResult>(await controller.SaveSettings(new SuperAdminSettingsDto(
            "Updated PMS", "Asia/Kolkata", "INR", true, "note", Id: 1, RowVersion: v1))).Value).GetProperty("Settings");
        var v2 = updated1.GetProperty("RowVersion").GetString();
        Assert.NotEqual(v1, v2);

        // Concurrent stale update with v1 -> 409 SETTINGS_CONCURRENCY_CONFLICT
        var conflict = Assert.IsType<ConflictObjectResult>(await controller.SaveSettings(new SuperAdminSettingsDto(
            "Stale PMS", "Asia/Kolkata", "INR", true, "stale", Id: 1, RowVersion: v1)));
        Assert.Equal("SETTINGS_CONCURRENCY_CONFLICT", ParseJson(conflict.Value).GetProperty("code").GetString());

        // Retry with latest v2 -> succeeds
        var retry = Assert.IsType<OkObjectResult>(await controller.SaveSettings(new SuperAdminSettingsDto(
            "Retry PMS", "Asia/Kolkata", "INR", true, "ok", Id: 1, RowVersion: v2)));
        Assert.Equal("Retry PMS", ParseJson(retry.Value).GetProperty("Settings").GetProperty("AppName").GetString());
    }

    [Fact]
    public async Task PharmacyAdminSettings_SaveAndConcurrencyConflict()
    {
        await using var db = CreateDb(nameof(PharmacyAdminSettings_SaveAndConcurrencyConflict));
        db.Pharmacies.Add(new PharmacyTenant { Id = 1, Name = "Rajesh Pharmacy", IsActive = true });
        db.Branches.Add(new Branch { Id = 1, PharmacyId = 1, Name = "Main Branch", IsActive = true });
        db.Users.Add(new User
        {
            Id = 10,
            Name = "Admin",
            Email = "admin@test.com",
            Role = "PharmacyAdmin",
            AccountStatus = "Active",
            IsActive = true,
            PharmacyId = 1,
            BranchId = 1,
            PasswordHash = "x"
        });
        db.UserPermissions.Add(new UserPermission
        {
            UserId = 10,
            Module = "Settings",
            CanView = true,
            CanCreate = true,
            CanEdit = true,
            CanDelete = true
        });
        db.PharmacyBranchSettings.Add(new PharmacyBranchSetting
        {
            Id = 1,
            PharmacyId = 1,
            BranchId = 1,
            PharmacyName = "Rajesh Pharmacy",
            RowVersion = new DateTime(2026, 12, 21, 10, 0, 0, DateTimeKind.Utc)
        });
        await db.SaveChangesAsync();

        var controller = CreateAdminSettingsController(db);
        var getRes = ParseJson(Assert.IsType<OkObjectResult>(await controller.Get(CancellationToken.None)).Value).GetProperty("Settings");
        var rv1 = getRes.GetProperty("RowVersion").GetString();

        var dto = new PharmacyAdminSettingsDto(
            "RAJESH PHARMACY", "6302427033", "penetirajesh123@gmail.com", "DL-20B-123456", "07AAAAA1111A1Z1",
            "Narayana Reddy Peta", true, "INR", 18m, "PHAR-", "Due on Receipt", "9:00 AM - 10:00 PM",
            10, 90, true, true, 10m, "Show Tax Details", 7, false, true, true, true, null, rv1);

        var ok = Assert.IsType<OkObjectResult>(await controller.Save(dto, CancellationToken.None));
        Assert.True(ParseJson(ok.Value).GetProperty("Success").GetBoolean());

        // Stale RowVersion conflict
        var staleDto = dto with { RowVersion = "2020-01-01T00:00:00.0000000Z" };
        var conflict = Assert.IsType<ConflictObjectResult>(await controller.Save(staleDto, CancellationToken.None));
        Assert.Equal("SETTINGS_CONCURRENCY_CONFLICT", ParseJson(conflict.Value).GetProperty("code").GetString());
    }

    [Fact]
    public void SettingsControllers_RequireAuthorizedRoles()
    {
        var superAttr = typeof(PharmacySuperAdminController)
            .GetCustomAttributes(typeof(AuthorizeAttribute), true)
            .Cast<AuthorizeAttribute>()
            .FirstOrDefault();
        Assert.Equal("PharmacySuperAdmin", superAttr?.Roles);

        var adminAttr = typeof(PharmacyAdminSettingsController)
            .GetCustomAttributes(typeof(AuthorizeAttribute), true)
            .Cast<AuthorizeAttribute>()
            .FirstOrDefault();
        Assert.Equal("PharmacyAdmin,Pharmacist", adminAttr?.Roles);
    }
}
