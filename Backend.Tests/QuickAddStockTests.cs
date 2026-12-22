using System.Security.Claims;
using System.Text.Json;
using AuthDemo.Controllers;
using AuthDemo.Data;
using AuthDemo.Helpers;
using AuthDemo.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Backend.Tests;

public class QuickAddStockTests
{
    private static AppDbContext CreateDb(string name)
    {
        var opts = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(name)
            .Options;
        return new AppDbContext(opts);
    }

    private static InventoryOperationsController CreateController(AppDbContext db, int userId = 10, int pharmacyId = 1, int branchId = 1, string role = "PharmacyAdmin")
    {
        var checker = new PharmacyPermissionChecker(db);
        var controller = new InventoryOperationsController(db, checker);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
                    new Claim(ClaimTypes.Role, role),
                    new Claim("PharmacyId", pharmacyId.ToString()),
                    new Claim("BranchId", branchId.ToString())
                }, "TestAuth"))
            }
        };
        return controller;
    }

    private static async Task SeedBaseAsync(AppDbContext db)
    {
        db.Pharmacies.Add(new PharmacyTenant { Id = 1, Name = "Test Pharmacy", IsActive = true });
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
            Module = "Stock",
            CanView = true,
            CanCreate = true,
            CanEdit = true,
            CanDelete = true
        });
        db.Medicines.Add(new Medicine
        {
            Id = 101,
            PharmacyId = 1,
            BranchId = 1,
            MedicineCode = "MED101",
            Name = "Acyclovir",
            Strength = "100 mg",
            PurchasePrice = 10m,
            SellingPrice = 15m,
            StockQuantity = 50,
            IsActive = true
        });
        db.Inventories.Add(new Inventory
        {
            Id = 1,
            PharmacyId = 1,
            BranchId = 1,
            MedicineId = 101,
            CurrentStock = 50,
            ReservedStock = 0,
            AvailableStock = 50
        });
        db.MedicineBatches.Add(new MedicineBatch
        {
            Id = 1,
            InventoryId = 1,
            BatchNumber = "B101",
            ExpiryDate = DateTime.UtcNow.Date.AddMonths(12),
            PurchasePrice = 10m,
            SellingPrice = 15m,
            QuantityReceived = 50,
            RemainingQuantity = 50
        });
        await db.SaveChangesAsync();
    }

    private static JsonElement ParseOk(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        return JsonDocument.Parse(JsonSerializer.Serialize(ok.Value)).RootElement;
    }

    [Fact]
    public async Task GetMedicineAvailableStock_ReturnsCurrentStockAndUnitPrice()
    {
        await using var db = CreateDb(nameof(GetMedicineAvailableStock_ReturnsCurrentStockAndUnitPrice));
        await SeedBaseAsync(db);
        var controller = CreateController(db);

        var root = ParseOk(await controller.GetMedicineAvailableStock(101));
        Assert.Equal(101, root.GetProperty("medicineId").GetInt32());
        Assert.Equal("Acyclovir", root.GetProperty("medicineName").GetString());
        Assert.Equal("100 mg", root.GetProperty("strength").GetString());
        Assert.Equal(50, root.GetProperty("availableStock").GetInt32());
        Assert.Equal(10m, root.GetProperty("unitPrice").GetDecimal());
    }

    [Fact]
    public async Task QuickAddStock_RejectsZeroOrNegativeQuantity()
    {
        await using var db = CreateDb(nameof(QuickAddStock_RejectsZeroOrNegativeQuantity));
        await SeedBaseAsync(db);
        var controller = CreateController(db);

        Assert.IsType<BadRequestObjectResult>(await controller.QuickAddStock(new InventoryOperationsController.QuickAddStockDto
        {
            MedicineId = 101,
            Quantity = 0,
            UnitPrice = 10m
        }));
        Assert.IsType<BadRequestObjectResult>(await controller.QuickAddStock(new InventoryOperationsController.QuickAddStockDto
        {
            MedicineId = 101,
            Quantity = -5,
            UnitPrice = 10m
        }));
    }

    [Fact]
    public async Task QuickAddStock_AllowsLargerAdditionThanAvailable_UpdatesInventoryBatchAndTransaction()
    {
        await using var db = CreateDb(nameof(QuickAddStock_AllowsLargerAdditionThanAvailable_UpdatesInventoryBatchAndTransaction));
        await SeedBaseAsync(db);
        var controller = CreateController(db);

        // Adding 80 units when available stock is 50 must succeed (130 total, amount 800)
        var root = ParseOk(await controller.QuickAddStock(new InventoryOperationsController.QuickAddStockDto
        {
            MedicineId = 101,
            Quantity = 80,
            UnitPrice = 10m
        }));

        Assert.True(root.GetProperty("success").GetBoolean());
        Assert.Equal(50, root.GetProperty("previousStock").GetInt32());
        Assert.Equal(80, root.GetProperty("addedStock").GetInt32());
        Assert.Equal(130, root.GetProperty("availableStock").GetInt32());
        Assert.Equal(800m, root.GetProperty("amount").GetDecimal());

        var inv = await db.Inventories.FirstAsync(i => i.MedicineId == 101);
        Assert.Equal(130, inv.AvailableStock);
        Assert.Equal(130, inv.CurrentStock);

        var batch = await db.MedicineBatches.FirstAsync(b => b.InventoryId == inv.Id);
        Assert.Equal(130, batch.RemainingQuantity);

        var tx = await db.StockTransactions.SingleAsync(t => t.MedicineId == 101);
        Assert.Equal(80, tx.Quantity);
        Assert.Equal(130, tx.BalanceStock);
        Assert.Equal("StockAdded", tx.TransactionType);
    }

    [Fact]
    public async Task QuickAddStock_RespectsBranchIsolation()
    {
        await using var db = CreateDb(nameof(QuickAddStock_RespectsBranchIsolation));
        await SeedBaseAsync(db);
        db.Medicines.Add(new Medicine
        {
            Id = 202,
            PharmacyId = 1,
            BranchId = 2,
            MedicineCode = "MED202",
            Name = "Other Branch Med",
            IsActive = true
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, branchId: 1);
        var res = await controller.QuickAddStock(new InventoryOperationsController.QuickAddStockDto
        {
            MedicineId = 202,
            Quantity = 10,
            UnitPrice = 5m
        });

        Assert.IsType<NotFoundObjectResult>(res);
    }
}
