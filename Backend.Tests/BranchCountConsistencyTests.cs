using System.Security.Claims;
using System.Text.Json;
using AuthDemo.Controllers;
using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Xunit;

namespace Backend.Tests;

public class BranchCountConsistencyTests
{
    private static readonly JsonSerializerOptions CamelJson = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private static JsonElement ToJson(object? value) => JsonDocument.Parse(JsonSerializer.Serialize(value, CamelJson)).RootElement;

    private static AppDbContext CreateDb(string name)
    {
        var opts = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(name)
            .ConfigureWarnings(w => w.Ignore(InMemoryEventId.TransactionIgnoredWarning))
            .Options;
        return new AppDbContext(opts);
    }

    private static ClaimsPrincipal AdminPrincipal(int userId = 10, int pharmacyId = 1, int branchId = 101) =>
        new(new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
            new Claim(ClaimTypes.Role, "PharmacyAdmin"),
            new Claim("PharmacyId", pharmacyId.ToString()),
            new Claim("BranchId", branchId.ToString()),
            new Claim("IsPharmacyAssigned", "true")
        }, "TestAuth"));

    private static PharmacyController CreatePharmacyController(AppDbContext db)
    {
        var checker = new PharmacyPermissionChecker(db);
        var entitlements = new SubscriptionEntitlementService(db);
        var ctrl = new PharmacyController(null!, db, checker, entitlements, null);
        ctrl.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = AdminPrincipal() } };
        return ctrl;
    }

    private static PharmacyAdminDashboardController CreateDashboardController(AppDbContext db)
    {
        var checker = new PharmacyPermissionChecker(db);
        var ctrl = new PharmacyAdminDashboardController(db, checker);
        ctrl.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = AdminPrincipal() } };
        return ctrl;
    }

    private static async Task SeedAsync(AppDbContext db)
    {
        db.Pharmacies.AddRange(
            new PharmacyTenant { Id = 1, Name = "RAJESH PHARMACY", IsActive = true },
            new PharmacyTenant { Id = 2, Name = "OTHER PHARMACY", IsActive = true });

        // 2 active branches (1 main, 1 sub) + 1 inactive branch in Pharmacy 1, plus 1 active branch in Pharmacy 2
        db.Branches.AddRange(
            new Branch { Id = 101, PharmacyId = 1, Name = "RAJESH PHARMACY - Main Branch", IsMainBranch = true, IsActive = true },
            new Branch { Id = 102, PharmacyId = 1, Name = "RAJESH PHARMACY Kondapur", IsMainBranch = false, IsActive = true },
            new Branch { Id = 103, PharmacyId = 1, Name = "RAJESH PHARMACY Old Closed", IsMainBranch = false, IsActive = false },
            new Branch { Id = 201, PharmacyId = 2, Name = "OTHER - Main Branch", IsMainBranch = true, IsActive = true });

        db.PharmacyBranchIdentities.AddRange(
            new PharmacyBranchIdentity { PharmacyId = 1, BranchId = 1, ExistingBranchId = 101 },
            new PharmacyBranchIdentity { PharmacyId = 1, BranchId = 2, ExistingBranchId = 102 },
            new PharmacyBranchIdentity { PharmacyId = 1, BranchId = 3, ExistingBranchId = 103 },
            new PharmacyBranchIdentity { PharmacyId = 2, BranchId = 1, ExistingBranchId = 201 });

        db.Users.Add(new User
        {
            Id = 10, Name = "Admin One", Email = "admin@test.com",
            Role = "PharmacyAdmin", AccountStatus = "Active", IsActive = true,
            PharmacyId = 1, BranchId = 101
        });

        db.UserPermissions.AddRange(
            new UserPermission { UserId = 10, Module = "Dashboard", CanView = true },
            new UserPermission { UserId = 10, Module = "Branches", CanView = true, CanCreate = true, CanEdit = true, CanDelete = true });

        // Multiple paid bills on the same branch must not duplicate branch counts
        db.PharmacyBills.AddRange(
            new PharmacyBill { Id = 1, PharmacyId = 1, BranchId = 101, GrandTotal = 100m, PaymentStatus = "Paid", BillDate = DateTime.UtcNow },
            new PharmacyBill { Id = 2, PharmacyId = 1, BranchId = 101, GrandTotal = 200m, PaymentStatus = "Paid", BillDate = DateTime.UtcNow });

        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task DashboardAndBranchesApi_CountOnlyActiveBranchesConsistently_WithoutDuplicates()
    {
        await using var db = CreateDb(nameof(DashboardAndBranchesApi_CountOnlyActiveBranchesConsistently_WithoutDuplicates));
        await SeedAsync(db);

        var branchCtrl = CreatePharmacyController(db);
        var dashCtrl = CreateDashboardController(db);

        var branchesJson = ToJson(Assert.IsType<OkObjectResult>(await branchCtrl.GetBranches(null, null)).Value);
        var dashJson = ToJson(Assert.IsType<OkObjectResult>(await dashCtrl.Get(CancellationToken.None)).Value);

        // Both must report 2 active branches (excluding inactive branch 103 and other pharmacy's branch 201)
        Assert.Equal(2, branchesJson.GetProperty("branches").GetArrayLength());
        Assert.Equal(2, branchesJson.GetProperty("summary").GetProperty("activeBranches").GetInt32());
        Assert.Equal(2, dashJson.GetProperty("totalBranches").GetInt32());
        Assert.Equal(2, dashJson.GetProperty("branchPerformance").GetArrayLength());
    }

    [Fact]
    public async Task Create_Edit_DeleteBranch_KeepsBranchesAndDashboardCountsInSync()
    {
        await using var db = CreateDb(nameof(Create_Edit_DeleteBranch_KeepsBranchesAndDashboardCountsInSync));
        await SeedAsync(db);

        var branchCtrl = CreatePharmacyController(db);
        var dashCtrl = CreateDashboardController(db);

        // 1. Add a new active sub-branch -> count becomes 3
        db.Branches.Add(new Branch { Id = 104, PharmacyId = 1, Name = "RAJESH PHARMACY Madhapur", IsMainBranch = false, IsActive = true });
        db.PharmacyBranchIdentities.Add(new PharmacyBranchIdentity { PharmacyId = 1, BranchId = 4, ExistingBranchId = 104 });
        await db.SaveChangesAsync();
        var newPublicBranchId = 4;

        var branchesAfterCreate = ToJson(Assert.IsType<OkObjectResult>(await branchCtrl.GetBranches(null, null)).Value);
        var dashAfterCreate = ToJson(Assert.IsType<OkObjectResult>(await dashCtrl.Get(CancellationToken.None)).Value);
        Assert.Equal(3, branchesAfterCreate.GetProperty("branches").GetArrayLength());
        Assert.Equal(3, dashAfterCreate.GetProperty("totalBranches").GetInt32());

        // 2. Edit the branch -> count remains 3
        Assert.IsType<OkObjectResult>(await branchCtrl.UpdateBranch(newPublicBranchId,
            new UpdatePharmacyBranchDto("RAJESH PHARMACY Madhapur Updated", "9999999999", null, "Road 2", "Hyderabad", "TS", null, "India", "500081")));

        var branchesAfterEdit = ToJson(Assert.IsType<OkObjectResult>(await branchCtrl.GetBranches(null, null)).Value);
        var dashAfterEdit = ToJson(Assert.IsType<OkObjectResult>(await dashCtrl.Get(CancellationToken.None)).Value);
        Assert.Equal(3, branchesAfterEdit.GetProperty("branches").GetArrayLength());
        Assert.Equal(3, dashAfterEdit.GetProperty("totalBranches").GetInt32());

        // 3. Delete the branch -> count returns to 2
        Assert.IsType<OkObjectResult>(await branchCtrl.DeleteBranch(newPublicBranchId));

        var branchesAfterDelete = ToJson(Assert.IsType<OkObjectResult>(await branchCtrl.GetBranches(null, null)).Value);
        var dashAfterDelete = ToJson(Assert.IsType<OkObjectResult>(await dashCtrl.Get(CancellationToken.None)).Value);
        Assert.Equal(2, branchesAfterDelete.GetProperty("branches").GetArrayLength());
        Assert.Equal(2, dashAfterDelete.GetProperty("totalBranches").GetInt32());
    }
}
