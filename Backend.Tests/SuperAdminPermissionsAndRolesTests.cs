using System.Security.Claims;
using System.Text.Json;
using AuthDemo.Constants;
using AuthDemo.Controllers;
using AuthDemo.Data;
using AuthDemo.DTOs;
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

public class SuperAdminPermissionsAndRolesTests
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

    private static JsonElement ParseOk(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        return JsonDocument.Parse(JsonSerializer.Serialize(ok.Value)).RootElement;
    }

    [Fact]
    public void PermissionAllowlist_IncludesRolesAndPermissions_AndPharmacies()
    {
        Assert.Contains("Roles & Permissions", PermissionModules.PharmacyAdmin);
        Assert.Contains("Pharmacies", PermissionModules.PharmacyAdmin);
        Assert.Contains("Roles & Permissions", PermissionModules.All);
    }

    [Fact]
    public async Task CreateAdmin_SeedsAllDefaultPermissionsIncludingRolesAndPermissions()
    {
        await using var db = CreateDb(nameof(CreateAdmin_SeedsAllDefaultPermissionsIncludingRolesAndPermissions));
        var controller = CreateController(db);

        var created = await controller.CreateAdmin(new CreatePharmacyAdminDto(
            "New Admin",
            "newadmin@pharmacy.test",
            null,
            null,
            null,
            null,
            null,
            null));

        Assert.IsType<CreatedAtActionResult>(created);
        var admin = await db.Users.SingleAsync(u => u.Email == "newadmin@pharmacy.test");
        var seeded = await db.UserPermissions.Where(p => p.UserId == admin.Id).ToListAsync();

        Assert.Equal(PermissionModules.PharmacyAdmin.Length, seeded.Count);
        Assert.Contains(seeded, p => p.Module == "Roles & Permissions" && p.CanView && p.CanCreate && p.CanEdit && p.CanDelete);
        Assert.Equal(4, admin.AssignedRoleId);
        Assert.Equal("Pharmacy Admin", admin.AssignedRoleName);
    }

    [Fact]
    public async Task GetAdminPermissions_ReturnsSavedValuesAndNoCacheHeaders()
    {
        await using var db = CreateDb(nameof(GetAdminPermissions_ReturnsSavedValuesAndNoCacheHeaders));
        db.Users.Add(new User { Id = 4, Name = "Admin Four", Email = "a4@test.com", Role = "PharmacyAdmin", IsActive = true, PasswordHash = "x" });
        db.UserPermissions.Add(new UserPermission { UserId = 4, Module = "Roles & Permissions", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false });
        await db.SaveChangesAsync();

        var controller = CreateController(db);
        var root = ParseOk(await controller.GetAdminPermissions(4));

        Assert.Equal("no-store, private", controller.Response.Headers["Cache-Control"].ToString());
        Assert.Equal("no-cache", controller.Response.Headers["Pragma"].ToString());
        Assert.Equal("0", controller.Response.Headers["Expires"].ToString());

        Assert.Equal(4, root.GetProperty("UserId").GetInt32());
        Assert.Equal(4, root.GetProperty("RoleId").GetInt32());
        Assert.Equal("Pharmacy Admin", root.GetProperty("RoleName").GetString());

        var rp = root.GetProperty("Permissions").EnumerateArray()
            .First(x => x.GetProperty("Module").GetString() == "Roles & Permissions");
        Assert.True(rp.GetProperty("CanView").GetBoolean());
        Assert.False(rp.GetProperty("CanCreate").GetBoolean());
        Assert.False(rp.GetProperty("CanEdit").GetBoolean());
        Assert.False(rp.GetProperty("CanDelete").GetBoolean());
    }

    [Fact]
    public async Task SaveAdminPermissions_ValidatesRejectsUnknownAndDuplicates_AndPreservesExplicitFalseAndAudit()
    {
        await using var db = CreateDb(nameof(SaveAdminPermissions_ValidatesRejectsUnknownAndDuplicates_AndPreservesExplicitFalseAndAudit));
        db.Users.Add(new User { Id = 4, Name = "Admin Four", Email = "a4@test.com", Role = "PharmacyAdmin", IsActive = true, PasswordHash = "x" });
        db.UserPermissions.Add(new UserPermission { UserId = 4, Module = "Bills", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false });
        await db.SaveChangesAsync();

        var controller = CreateController(db);

        // Unknown module rejected
        var badUnknown = await controller.SaveAdminPermissions(4, new List<UserPermissionUpdateDto>
        {
            new() { Module = "HackModule", CanView = true }
        });
        Assert.IsType<BadRequestObjectResult>(badUnknown);

        // Duplicate module rejected
        var badDup = await controller.SaveAdminPermissions(4, new List<UserPermissionUpdateDto>
        {
            new() { Module = "Roles & Permissions", CanView = true },
            new() { Module = "roles & permissions", CanView = false }
        });
        Assert.IsType<BadRequestObjectResult>(badDup);

        // Valid update: explicit false remains false; omitted existing ("Bills") retains its false flags
        var ok = await controller.SaveAdminPermissions(4, new List<UserPermissionUpdateDto>
        {
            new() { Module = "Roles & Permissions", CanView = true, CanCreate = false, CanEdit = true, CanDelete = false }
        });
        Assert.IsType<OkObjectResult>(ok);

        var savedRp = await db.UserPermissions.FirstAsync(p => p.UserId == 4 && p.Module == "Roles & Permissions");
        Assert.True(savedRp.CanView);
        Assert.False(savedRp.CanCreate);
        Assert.True(savedRp.CanEdit);
        Assert.False(savedRp.CanDelete);

        var savedBills = await db.UserPermissions.FirstAsync(p => p.UserId == 4 && p.Module == "Bills");
        Assert.True(savedBills.CanView);
        Assert.False(savedBills.CanCreate);

        // Audit logged
        Assert.True(await db.AuditLogs.AnyAsync(a => a.Action == "Update Admin Permissions"));
    }

    [Fact]
    public async Task RoleAssignment_PreventsSuperAdminRole_SavesValidRoleAndAccessEndpointMatches()
    {
        await using var db = CreateDb(nameof(RoleAssignment_PreventsSuperAdminRole_SavesValidRoleAndAccessEndpointMatches));
        db.Users.Add(new User { Id = 4, Name = "Admin Four", Email = "a4@test.com", Role = "PharmacyAdmin", IsActive = true, PasswordHash = "x" });
        await db.SaveChangesAsync();

        var controller = CreateController(db);

        // Super Admin role rejected with 403
        var forbidden = await controller.AssignAdminRole(4, new AssignAdminRoleDto { RoleId = 1, RoleName = "PharmacySuperAdmin" });
        var obj = Assert.IsType<ObjectResult>(forbidden);
        Assert.Equal(403, obj.StatusCode);

        // Valid role assignment saved immediately
        var assigned = ParseOk(await controller.AssignAdminRole(4, new AssignAdminRoleDto { RoleId = 2, RoleName = "Branch Manager" }));
        Assert.Equal(2, assigned.GetProperty("RoleId").GetInt32());
        Assert.Equal("Branch Manager", assigned.GetProperty("RoleName").GetString());

        // Combined access endpoint returns updated role + permissions with no-store
        var access = ParseOk(await controller.GetAdminAccess(4));
        Assert.Equal("no-store, private", controller.Response.Headers["Cache-Control"].ToString());
        Assert.Equal(2, access.GetProperty("Admin").GetProperty("RoleId").GetInt32());
        Assert.Equal("Branch Manager", access.GetProperty("Admin").GetProperty("RoleName").GetString());
        Assert.Contains(access.GetProperty("Permissions").EnumerateArray(), p => p.GetProperty("Module").GetString() == "Roles & Permissions");

        // Checker reflects updated DB permission immediately
        db.Pharmacies.Add(new PharmacyTenant { Id = 1, Name = "Test Pharmacy", IsActive = true });
        db.UserPermissions.Add(new UserPermission { UserId = 4, Module = "Roles & Permissions", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false });
        var user = await db.Users.FirstAsync(u => u.Id == 4);
        user.PharmacyId = 1;
        user.BranchId = 1;
        user.AccountStatus = "Active";
        await db.SaveChangesAsync();

        var checker = new PharmacyPermissionChecker(db);
        Assert.True(await checker.HasPermissionAsync(4, "Roles & Permissions", "View"));
        Assert.False(await checker.HasPermissionAsync(4, "Roles & Permissions", "Create"));
    }

    [Fact]
    public void SuperAdminController_EnforcesRoleAuthorization()
    {
        var attr = typeof(PharmacySuperAdminController)
            .GetCustomAttributes(typeof(AuthorizeAttribute), inherit: true)
            .Cast<AuthorizeAttribute>()
            .FirstOrDefault();

        Assert.NotNull(attr);
        Assert.Equal("PharmacySuperAdmin", attr!.Roles);
    }
}
