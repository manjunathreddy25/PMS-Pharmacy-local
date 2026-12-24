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
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Backend.Tests;

public class StockTransferWorkflowTests
{
    private sealed class NoopEmailService : IEmailService
    {
        public Task SendPharmacySubscriptionPaymentLinkAsync(string recipientEmail, string recipientName, string paymentUrl) => Task.CompletedTask;
        public Task SendPharmacySubscriptionInvitationAsync(string recipientEmail, string recipientName, string inviteUrl) => Task.CompletedTask;
        public Task SendPasswordResetOtpAsync(string recipientEmail, string recipientName, string otp) => Task.CompletedTask;
        public Task SendPharmacyAdminWelcomeEmailAsync(string recipientEmail, string recipientName, string temporaryPassword, string loginUrl) => Task.CompletedTask;
        public Task SendPharmacistWelcomeEmailAsync(string recipientEmail, string recipientName, string temporaryPassword, string loginUrl) => Task.CompletedTask;
        public Task SendDemoVideoEmailAsync(string recipientEmail, string recipientName, string pharmacyName, string videoUrl) => Task.CompletedTask;
        public Task SendHtmlEmailAsync(string recipientEmail, string recipientName, string subject, string htmlBody) => Task.CompletedTask;
    }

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

    private static StockTransferController CreateTransferController(AppDbContext db, int userId = 10, int pharmacyId = 1, string role = "PharmacyAdmin")
    {
        var checker = new PharmacyPermissionChecker(db);
        var notif = new AdminNotificationService(db, new NoopEmailService(), new MedicineExpiryService(), NullLogger<AdminNotificationService>.Instance);
        var controller = new StockTransferController(db, checker, notif);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
                    new Claim(ClaimTypes.Name, "Admin One"),
                    new Claim(ClaimTypes.Role, role),
                    new Claim("PharmacyId", pharmacyId.ToString())
                }, "TestAuth"))
            }
        };
        return controller;
    }

    private static PharmacyController CreatePharmacyController(AppDbContext db, int userId = 10, int pharmacyId = 1)
    {
        var checker = new PharmacyPermissionChecker(db);
        var controller = new PharmacyController(null!, db, checker, null!, null);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
                    new Claim(ClaimTypes.Name, "Admin One"),
                    new Claim(ClaimTypes.Role, "PharmacyAdmin"),
                    new Claim("PharmacyId", pharmacyId.ToString())
                }, "TestAuth"))
            }
        };
        return controller;
    }

    private static async Task SeedAsync(AppDbContext db, bool grantPermissions = true)
    {
        db.Pharmacies.AddRange(
            new PharmacyTenant { Id = 1, Name = "RAJESH PHARMACY", IsActive = true },
            new PharmacyTenant { Id = 2, Name = "OTHER PHARMACY", IsActive = true });

        db.Branches.AddRange(
            new Branch { Id = 101, PharmacyId = 1, Name = "RAJESH PHARMACY - Main Branch", IsMainBranch = true, IsActive = true },
            new Branch { Id = 102, PharmacyId = 1, Name = "RAJESH PHARMACY Kondapur", IsMainBranch = false, IsActive = true },
            new Branch { Id = 103, PharmacyId = 1, Name = "RAJESH PHARMACY Closed", IsMainBranch = false, IsActive = false },
            new Branch { Id = 201, PharmacyId = 2, Name = "OTHER - Main Branch", IsMainBranch = true, IsActive = true });

        db.PharmacyBranchIdentities.AddRange(
            new PharmacyBranchIdentity { PharmacyId = 1, BranchId = 1, ExistingBranchId = 101 },
            new PharmacyBranchIdentity { PharmacyId = 1, BranchId = 2, ExistingBranchId = 102 },
            new PharmacyBranchIdentity { PharmacyId = 1, BranchId = 3, ExistingBranchId = 103 },
            new PharmacyBranchIdentity { PharmacyId = 2, BranchId = 1, ExistingBranchId = 201 });

        db.Users.AddRange(
            new User { Id = 10, Name = "Admin One", Email = "admin1@test.com", Role = "PharmacyAdmin", AccountStatus = "Active", IsActive = true, PharmacyId = 1, BranchId = 101 },
            new User { Id = 20, Name = "Admin Two", Email = "admin2@test.com", Role = "PharmacyAdmin", AccountStatus = "Active", IsActive = true, PharmacyId = 2, BranchId = 201 });

        if (grantPermissions)
        {
            db.UserPermissions.AddRange(
                new UserPermission { UserId = 10, Module = "Branches", CanView = true },
                new UserPermission { UserId = 10, Module = "Stock Transfers", CanView = true, CanCreate = true, CanEdit = true, CanDelete = true },
                new UserPermission { UserId = 20, Module = "Stock Transfers", CanView = true, CanCreate = true, CanEdit = true, CanDelete = true });
        }

        db.Medicines.Add(new Medicine { Id = 10, PharmacyId = 1, BranchId = 101, Name = "Aceclofenac 100 mg V5", MedicineCode = "MED-10", IsActive = true });
        db.Inventories.Add(new Inventory { Id = 50, PharmacyId = 1, BranchId = 101, MedicineId = 10, CurrentStock = 100, AvailableStock = 100 });
        db.MedicineBatches.AddRange(
            new MedicineBatch
            {
                Id = 20, InventoryId = 50, SupplierId = 1, BatchNumber = "BAT0325",
                ManufactureDate = DateTime.UtcNow.Date.AddMonths(-2),
                ExpiryDate = DateTime.UtcNow.Date.AddMonths(12),
                PurchasePrice = 10m, SellingPrice = 15m, GST = 12m,
                QuantityReceived = 100, RemainingQuantity = 100, IsQuarantined = false
            },
            new MedicineBatch
            {
                Id = 21, InventoryId = 50, SupplierId = 1, BatchNumber = "BAT-EXP",
                ExpiryDate = DateTime.UtcNow.Date.AddDays(-1),
                QuantityReceived = 50, RemainingQuantity = 50, IsQuarantined = false
            },
            new MedicineBatch
            {
                Id = 22, InventoryId = 50, SupplierId = 1, BatchNumber = "BAT-QUAR",
                ExpiryDate = DateTime.UtcNow.Date.AddMonths(6),
                QuantityReceived = 50, RemainingQuantity = 50, IsQuarantined = true
            });

        await db.SaveChangesAsync();
    }

    private static CreateStockTransferDto ValidDto(int from = 1, int to = 2, string batch = "BAT0325", int qty = 10) => new()
    {
        FromBranchId = from,
        ToBranchId = to,
        MedicineName = "Aceclofenac 100 mg V5",
        BatchNumber = batch,
        TransferQuantity = qty,
        RequestedBy = "Admin"
    };

    [Fact]
    public async Task GetBranches_ReturnsOnlyActiveBranches_WithPublicIdNameAndMainFlag()
    {
        await using var db = CreateDb(nameof(GetBranches_ReturnsOnlyActiveBranches_WithPublicIdNameAndMainFlag));
        await SeedAsync(db);
        var ctrl = CreatePharmacyController(db);

        var ok = Assert.IsType<OkObjectResult>(await ctrl.GetBranches(null, null));
        var json = ToJson(ok.Value);
        var branches = json.GetProperty("branches");
        Assert.Equal(2, branches.GetArrayLength());
        Assert.Equal(1, branches[0].GetProperty("id").GetInt32());
        Assert.Equal("RAJESH PHARMACY - Main Branch", branches[0].GetProperty("name").GetString());
        Assert.True(branches[0].GetProperty("isMainBranch").GetBoolean());
        Assert.True(branches[0].GetProperty("isActive").GetBoolean());
    }

    [Fact]
    public async Task CreateTransfer_Validations_CoverAllFailureCases()
    {
        await using var db = CreateDb(nameof(CreateTransfer_Validations_CoverAllFailureCases));
        await SeedAsync(db);
        var ctrl = CreateTransferController(db);

        // Invalid source branch (999)
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(from: 999, to: 2)));
        // Inactive destination branch (public id 3)
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(from: 1, to: 3)));
        // Invalid destination branch (999)
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(from: 1, to: 999)));
        // Same source & destination
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(from: 1, to: 1)));
        // Insufficient available stock (> 100)
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(qty: 150)));
        // Invalid batch
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(batch: "NO-SUCH-BATCH")));
        // Expired batch
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(batch: "BAT-EXP")));
        // Quarantined batch
        Assert.IsType<BadRequestObjectResult>(await ctrl.Create(ValidDto(batch: "BAT-QUAR")));

        // Cross-pharmacy isolation: Pharmacy 2 admin cannot use Pharmacy 1 branch id 2
        var otherCtrl = CreateTransferController(db, userId: 20, pharmacyId: 2);
        Assert.IsType<BadRequestObjectResult>(await otherCtrl.Create(ValidDto(from: 1, to: 2)));
    }

    [Fact]
    public async Task FullWorkflow_Create_Approve_Dispatch_Receive_UpdatesStockAndTransactionsAccurately()
    {
        await using var db = CreateDb(nameof(FullWorkflow_Create_Approve_Dispatch_Receive_UpdatesStockAndTransactionsAccurately));
        await SeedAsync(db);
        var ctrl = CreateTransferController(db);

        // 1. Create -> 201 Created, stock NOT deducted
        var createRes = Assert.IsType<CreatedAtActionResult>(await ctrl.Create(ValidDto(qty: 10)));
        var createJson = ToJson(createRes.Value);
        var transferId = createJson.GetProperty("transfer").GetProperty("id").GetInt32();
        Assert.Equal("Requested", createJson.GetProperty("transfer").GetProperty("status").GetString());
        Assert.Equal(100, (await db.Inventories.FindAsync(50))!.AvailableStock);

        // Cannot dispatch or receive a Requested transfer
        Assert.IsType<ConflictObjectResult>(await ctrl.Dispatch(transferId));
        Assert.IsType<ConflictObjectResult>(await ctrl.Receive(transferId));

        // 2. Approve -> 200 OK, stock NOT deducted
        var approveRes = Assert.IsType<OkObjectResult>(await ctrl.Status(transferId, new TransferStatusDto("Approved")));
        Assert.Equal("Approved", ToJson(approveRes.Value).GetProperty("status").GetString());
        Assert.Equal(100, (await db.Inventories.FindAsync(50))!.AvailableStock);

        // Reject re-approval of Approved transfer & reject receive of Approved transfer
        Assert.IsType<ConflictObjectResult>(await ctrl.Status(transferId, new TransferStatusDto("Approved")));
        Assert.IsType<ConflictObjectResult>(await ctrl.Receive(transferId));

        // 3. Dispatch -> 200 OK, source inventory & batch decrease, BranchTransferOut recorded
        var dispatchRes = Assert.IsType<OkObjectResult>(await ctrl.Dispatch(transferId));
        Assert.Equal("Dispatched", ToJson(dispatchRes.Value).GetProperty("transfer").GetProperty("status").GetString());
        var srcInv = await db.Inventories.FindAsync(50);
        var srcBatch = await db.MedicineBatches.FindAsync(20);
        Assert.Equal(90, srcInv!.CurrentStock);
        Assert.Equal(90, srcInv.AvailableStock);
        Assert.Equal(90, srcBatch!.RemainingQuantity);

        // Prevent duplicate dispatch
        Assert.IsType<ConflictObjectResult>(await ctrl.Dispatch(transferId));

        // Destination inventory must not exist before Receive
        Assert.Null(await db.Inventories.FirstOrDefaultAsync(x => x.BranchId == 102 && x.MedicineId == 10));

        // 4. Receive -> 200 OK, destination inventory & batch created/increased, BranchTransferIn recorded
        var receiveRes = Assert.IsType<OkObjectResult>(await ctrl.Receive(transferId));
        Assert.Equal("Received", ToJson(receiveRes.Value).GetProperty("transfer").GetProperty("status").GetString());
        var dstInv = await db.Inventories.FirstOrDefaultAsync(x => x.PharmacyId == 1 && x.BranchId == 102 && x.MedicineId == 10);
        Assert.NotNull(dstInv);
        Assert.Equal(10, dstInv!.CurrentStock);
        Assert.Equal(10, dstInv.AvailableStock);

        var dstBatch = await db.MedicineBatches.FirstOrDefaultAsync(b => b.InventoryId == dstInv.Id && b.BatchNumber == "BAT0325");
        Assert.NotNull(dstBatch);
        Assert.Equal(10, dstBatch!.QuantityReceived);
        Assert.Equal(10, dstBatch.RemainingQuantity);
        Assert.Equal(15m, dstBatch.SellingPrice);

        // Prevent duplicate receipt
        Assert.IsType<ConflictObjectResult>(await ctrl.Receive(transferId));

        // Verify StockTransaction records
        Assert.Equal(1, await db.StockTransactions.CountAsync(t => t.ReferenceType == "StockTransfer" && t.ReferenceId == transferId && t.TransactionType == "BranchTransferOut" && t.Quantity == 10));
        Assert.Equal(1, await db.StockTransactions.CountAsync(t => t.ReferenceType == "StockTransfer" && t.ReferenceId == transferId && t.TransactionType == "BranchTransferIn" && t.Quantity == 10));
    }

    [Fact]
    public async Task Cancel_DispatchInsufficientStock_Edit_Delete_AndPermissions_Enforced()
    {
        await using var db = CreateDb(nameof(Cancel_DispatchInsufficientStock_Edit_Delete_AndPermissions_Enforced));
        await SeedAsync(db);
        var ctrl = CreateTransferController(db);

        // Create & Cancel Requested transfer
        var c1 = ToJson(Assert.IsType<CreatedAtActionResult>(await ctrl.Create(ValidDto(qty: 10))).Value);
        var t1 = c1.GetProperty("transfer").GetProperty("id").GetInt32();
        Assert.IsType<OkObjectResult>(await ctrl.Status(t1, new TransferStatusDto("Cancelled")));
        Assert.Equal("Cancelled", (await db.StockTransfers.FindAsync(t1))!.Status);
        Assert.NotNull((await db.StockTransfers.FindAsync(t1))!.CompletedAt);

        // Create & Edit Requested transfer (rejects > available, accepts <= available)
        var c2 = ToJson(Assert.IsType<CreatedAtActionResult>(await ctrl.Create(ValidDto(qty: 10))).Value);
        var t2 = c2.GetProperty("transfer").GetProperty("id").GetInt32();
        Assert.IsType<BadRequestObjectResult>(await ctrl.UpdateDraft(t2, new StockTransferController.UpdateTransferDraftRequest { Quantity = 200, Notes = "Too much" }));
        Assert.IsType<OkObjectResult>(await ctrl.UpdateDraft(t2, new StockTransferController.UpdateTransferDraftRequest { Quantity = 15, Notes = "Updated" }));

        // Approve t2, then reduce stock below 15 -> Dispatch must fail with BadRequest
        Assert.IsType<OkObjectResult>(await ctrl.Status(t2, new TransferStatusDto("Approved")));
        Assert.IsType<ConflictObjectResult>(await ctrl.DeleteDraft(t2)); // Cannot delete after approval
        var srcInv = await db.Inventories.FindAsync(50);
        srcInv!.CurrentStock = 5;
        srcInv.AvailableStock = 5;
        await db.SaveChangesAsync();
        Assert.IsType<BadRequestObjectResult>(await ctrl.Dispatch(t2));

        // Cross-pharmacy admin cannot view, edit, approve, dispatch, receive, or delete t2
        var otherCtrl = CreateTransferController(db, userId: 20, pharmacyId: 2);
        Assert.IsType<NotFoundObjectResult>(await otherCtrl.Get(t2));
        Assert.IsType<NotFoundObjectResult>(await otherCtrl.Status(t2, new TransferStatusDto("Approved")));
        Assert.IsType<NotFoundObjectResult>(await otherCtrl.Dispatch(t2));
        Assert.IsType<NotFoundObjectResult>(await otherCtrl.Receive(t2));
        Assert.IsType<NotFoundResult>(await otherCtrl.DeleteDraft(t2));

        // Missing permissions -> 403 Forbidden
        var perms = await db.UserPermissions.FirstAsync(p => p.UserId == 10 && p.Module == "Stock Transfers");
        perms.CanCreate = false;
        perms.CanView = false;
        perms.CanEdit = false;
        perms.CanDelete = false;
        await db.SaveChangesAsync();

        Assert.Equal(403, Assert.IsType<ObjectResult>(await ctrl.Create(ValidDto())).StatusCode);
        Assert.Equal(403, Assert.IsType<ObjectResult>(await ctrl.List(null)).StatusCode);
        Assert.Equal(403, Assert.IsType<ObjectResult>(await ctrl.Dispatch(t2)).StatusCode);
        Assert.Equal(403, Assert.IsType<ObjectResult>(await ctrl.DeleteDraft(t2)).StatusCode);
    }
}
