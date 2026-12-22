using System.Security.Claims;
using System.Text.Json;
using AuthDemo.Controllers;
using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services;
using AuthDemo.Services.Interfaces;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace Backend.Tests;

public class AdminRolesPermissionEnforcementTests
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

    private static PharmacistAdminController CreatePharmacistAdminController(AppDbContext db, int adminId = 10, int pharmacyId = 1, int branchId = 1)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>()).Build();
        var checker = new PharmacyPermissionChecker(db);
        var entitlement = new SubscriptionEntitlementService(db);
        var controller = new PharmacistAdminController(db, new StubEmailService(), config, checker, entitlement);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, adminId.ToString()),
                    new Claim(ClaimTypes.Role, "PharmacyAdmin"),
                    new Claim("PharmacyId", pharmacyId.ToString()),
                    new Claim("BranchId", branchId.ToString()),
                    new Claim("IsPharmacyAssigned", "True")
                }, "TestAuth"))
            }
        };
        return controller;
    }

    private static PharmacyAdminAuthController CreateAuthController(AppDbContext db, int adminId = 10)
    {
        var controller = new PharmacyAdminAuthController(db);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, adminId.ToString()),
                    new Claim(ClaimTypes.Role, "PharmacyAdmin")
                }, "TestAuth"))
            }
        };
        return controller;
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

    private static JsonElement ParseJson(object? value) =>
        JsonDocument.Parse(JsonSerializer.Serialize(value)).RootElement;

    private static async Task SeedAdminAndPharmacistAsync(AppDbContext db, bool adminCanEditRoles)
    {
        db.Pharmacies.AddRange(
            new PharmacyTenant { Id = 1, Name = "Pharmacy One", IsActive = true },
            new PharmacyTenant { Id = 2, Name = "Pharmacy Two", IsActive = true }
        );
        db.Branches.AddRange(
            new Branch { Id = 1, PharmacyId = 1, Name = "Branch 1", IsActive = true },
            new Branch { Id = 2, PharmacyId = 2, Name = "Branch 2", IsActive = true }
        );
        db.Users.AddRange(
            new User
            {
                Id = 10,
                Name = "Admin One",
                Email = "admin1@test.com",
                Role = "PharmacyAdmin",
                AccountStatus = "Active",
                IsActive = true,
                PharmacyId = 1,
                BranchId = 1,
                PasswordHash = "x"
            },
            new User
            {
                Id = 20,
                Name = "Pharmacist One",
                Email = "pharm1@test.com",
                Role = "Pharmacist",
                AccountStatus = "Active",
                IsActive = true,
                PharmacyId = 1,
                BranchId = 1,
                PasswordHash = "x"
            },
            new User
            {
                Id = 21,
                Name = "Pharmacist Other",
                Email = "pharm2@test.com",
                Role = "Pharmacist",
                AccountStatus = "Active",
                IsActive = true,
                PharmacyId = 2,
                BranchId = 2,
                PasswordHash = "x"
            }
        );
        db.PharmacyPharmacistIdentities.AddRange(
            new PharmacyPharmacistIdentity { PharmacyId = 1, PharmacistId = 1, ExistingUserId = 20 },
            new PharmacyPharmacistIdentity { PharmacyId = 2, PharmacistId = 1, ExistingUserId = 21 }
        );
        db.UserPermissions.AddRange(
            new UserPermission { UserId = 10, Module = "Roles & Permissions", CanView = true, CanCreate = false, CanEdit = adminCanEditRoles, CanDelete = false },
            new UserPermission { UserId = 10, Module = "Bills", CanView = true, CanCreate = true, CanEdit = true, CanDelete = false }
        );
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task AdminWithRolesAndPermissionsEdit_CanUpdatePharmacistPermissions()
    {
        await using var db = CreateDb(nameof(AdminWithRolesAndPermissionsEdit_CanUpdatePharmacistPermissions));
        await SeedAdminAndPharmacistAsync(db, adminCanEditRoles: true);

        var controller = CreatePharmacistAdminController(db);
        var res = await controller.Permissions(1, new List<PharmacyPermissionDto>
        {
            new() { Module = "Bills", CanView = true, CanCreate = true, CanEdit = false, CanDelete = false }
        });

        var ok = Assert.IsType<OkObjectResult>(res);
        Assert.True(ParseJson(ok.Value).GetProperty("Success").GetBoolean());
    }

    [Fact]
    public async Task AdminWithOnlyView_CannotUpdatePharmacistPermissions_Returns403WithCode()
    {
        await using var db = CreateDb(nameof(AdminWithOnlyView_CannotUpdatePharmacistPermissions_Returns403WithCode));
        await SeedAdminAndPharmacistAsync(db, adminCanEditRoles: false);

        var controller = CreatePharmacistAdminController(db);
        var res = await controller.Permissions(1, new List<PharmacyPermissionDto>
        {
            new() { Module = "Bills", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false }
        });

        var obj = Assert.IsType<ObjectResult>(res);
        Assert.Equal(403, obj.StatusCode);
        var json = ParseJson(obj.Value);
        Assert.Equal("ROLE_PERMISSION_EDIT_REQUIRED", json.GetProperty("code").GetString());
    }

    [Fact]
    public async Task PharmacistOutsideAdminPharmacy_CannotBeUpdated()
    {
        await using var db = CreateDb(nameof(PharmacistOutsideAdminPharmacy_CannotBeUpdated));
        await SeedAdminAndPharmacistAsync(db, adminCanEditRoles: true);

        // Route ID 2 does not exist in Pharmacy 1 (User 21 belongs to Pharmacy 2)
        var controller = CreatePharmacistAdminController(db, adminId: 10, pharmacyId: 1, branchId: 1);
        var res = await controller.Permissions(2, new List<PharmacyPermissionDto>
        {
            new() { Module = "Bills", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false }
        });

        Assert.IsType<NotFoundObjectResult>(res);
    }

    [Fact]
    public async Task SuperAdminPermissionChange_ReflectedImmediatelyInAuthPermissionsAndEnforcement()
    {
        await using var db = CreateDb(nameof(SuperAdminPermissionChange_ReflectedImmediatelyInAuthPermissionsAndEnforcement));
        await SeedAdminAndPharmacistAsync(db, adminCanEditRoles: false);

        var authCtrl = CreateAuthController(db, adminId: 10);
        var pharmCtrl = CreatePharmacistAdminController(db, adminId: 10);
        var superCtrl = CreateSuperAdminController(db);

        // Initially denied
        var denied = Assert.IsType<ObjectResult>(await pharmCtrl.Permissions(1, new List<PharmacyPermissionDto>
        {
            new() { Module = "Bills", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false }
        }));
        Assert.Equal(403, denied.StatusCode);

        // Super Admin grants Roles & Permissions Edit
        Assert.IsType<OkObjectResult>(await superCtrl.SaveAdminPermissions(10, new List<UserPermissionUpdateDto>
        {
            new() { Module = "Roles & Permissions", CanView = true, CanCreate = false, CanEdit = true, CanDelete = false }
        }));

        // Auth permissions endpoint reflects full CRUD and no-store headers immediately
        var authRes = Assert.IsType<OkObjectResult>(await authCtrl.GetPermissions());
        Assert.Equal("no-store, private", authCtrl.Response.Headers["Cache-Control"].ToString());
        var rp = ParseJson(authRes.Value).GetProperty("Permissions").EnumerateArray()
            .First(p => p.GetProperty("Module").GetString() == "Roles & Permissions");
        Assert.True(rp.GetProperty("CanView").GetBoolean());
        Assert.True(rp.GetProperty("CanEdit").GetBoolean());
        Assert.False(rp.GetProperty("CanCreate").GetBoolean());

        // Now pharmacist permission update succeeds
        Assert.IsType<OkObjectResult>(await pharmCtrl.Permissions(1, new List<PharmacyPermissionDto>
        {
            new() { Module = "Bills", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false }
        }));
    }

    [Fact]
    public async Task MissingAdminPermissionRows_Returns403WithClearCode()
    {
        await using var db = CreateDb(nameof(MissingAdminPermissionRows_Returns403WithClearCode));
        await SeedAdminAndPharmacistAsync(db, adminCanEditRoles: false);
        db.UserPermissions.RemoveRange(db.UserPermissions.Where(p => p.UserId == 10));
        await db.SaveChangesAsync();

        var controller = CreatePharmacistAdminController(db, adminId: 10);
        var res = await controller.Permissions(1, new List<PharmacyPermissionDto>
        {
            new() { Module = "Bills", CanView = true, CanCreate = false, CanEdit = false, CanDelete = false }
        });

        var obj = Assert.IsType<ObjectResult>(res);
        Assert.Equal(403, obj.StatusCode);
        Assert.Equal("ROLE_PERMISSION_EDIT_REQUIRED", ParseJson(obj.Value).GetProperty("code").GetString());
    }
}
