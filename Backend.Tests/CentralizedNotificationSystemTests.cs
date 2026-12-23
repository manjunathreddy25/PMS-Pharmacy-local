using System.Security.Claims;
using System.Text.Json;
using AuthDemo.Controllers;
using AuthDemo.Data;
using AuthDemo.Helpers;
using AuthDemo.Models;
using AuthDemo.Services;
using AuthDemo.Services.Interfaces;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Backend.Tests;

public class CentralizedNotificationSystemTests
{
    private sealed class FakeEmailService : IEmailService
    {
        public bool ShouldFail { get; set; }
        public List<(string Email, string Name, string Subject, string HtmlBody)> SentHtmlEmails { get; } = [];

        public Task SendPharmacySubscriptionPaymentLinkAsync(string recipientEmail, string recipientName, string paymentUrl) => Task.CompletedTask;
        public Task SendPharmacySubscriptionInvitationAsync(string recipientEmail, string recipientName, string inviteUrl) => Task.CompletedTask;
        public Task SendPasswordResetOtpAsync(string recipientEmail, string recipientName, string otp) => Task.CompletedTask;
        public Task SendPharmacyAdminWelcomeEmailAsync(string recipientEmail, string recipientName, string temporaryPassword, string loginUrl) => Task.CompletedTask;
        public Task SendPharmacistWelcomeEmailAsync(string recipientEmail, string recipientName, string temporaryPassword, string loginUrl) => Task.CompletedTask;
        public Task SendDemoVideoEmailAsync(string recipientEmail, string recipientName, string pharmacyName, string videoUrl) => Task.CompletedTask;

        public Task SendHtmlEmailAsync(string recipientEmail, string recipientName, string subject, string htmlBody)
        {
            if (ShouldFail)
                throw new InvalidOperationException("SMTP provider rejected message.");

            SentHtmlEmails.Add((recipientEmail, recipientName, subject, htmlBody));
            return Task.CompletedTask;
        }
    }

    private static AppDbContext CreateDb(string name)
    {
        var opts = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(name)
            .Options;
        return new AppDbContext(opts);
    }

    private static AdminNotificationService CreateService(AppDbContext db, FakeEmailService emailService)
        => new(db, emailService, new MedicineExpiryService(), NullLogger<AdminNotificationService>.Instance);

    private static readonly JsonSerializerOptions CamelJson = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private static JsonElement ToJson(object? value) => JsonDocument.Parse(JsonSerializer.Serialize(value, CamelJson)).RootElement;

    private static T CreateController<T>(AppDbContext db, User user) where T : ControllerBase
    {
        var controller = (T)Activator.CreateInstance(typeof(T), db)!;
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new(ClaimTypes.Role, user.Role ?? string.Empty)
        };
        if (user.PharmacyId.HasValue) claims.Add(new("PharmacyId", user.PharmacyId.Value.ToString()));
        if (user.BranchId.HasValue) claims.Add(new("BranchId", user.BranchId.Value.ToString()));

        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(claims, "TestAuth"))
            }
        };
        return controller;
    }

    private static async Task<(User Admin1, User Pharm1, User Pharm2, User OtherPharm)> SeedTwoBranchAsync(AppDbContext db)
    {
        db.Pharmacies.AddRange(
            new PharmacyTenant { Id = 1, Name = "Alpha Pharmacy", IsActive = true },
            new PharmacyTenant { Id = 2, Name = "Beta Pharmacy", IsActive = true });

        db.Branches.AddRange(
            new Branch { Id = 10, PharmacyId = 1, Name = "Madhapur", IsActive = true },
            new Branch { Id = 11, PharmacyId = 1, Name = "Gachibowli", IsActive = true },
            new Branch { Id = 20, PharmacyId = 2, Name = "Beta Main", IsActive = true });

        var admin1 = new User
        {
            Id = 100, Name = "Admin One", Email = "admin1@alpha.test",
            Role = "PharmacyAdmin", AccountStatus = "Active", IsActive = true,
            PharmacyId = 1, BranchId = null
        };
        var pharm1 = new User
        {
            Id = 101, Name = "Pharm Madhapur", Email = "pharm.madhapur@alpha.test",
            Role = "Pharmacist", AccountStatus = "Active", IsActive = true,
            PharmacyId = 1, BranchId = 10
        };
        var pharm2 = new User
        {
            Id = 102, Name = "Pharm Gachibowli", Email = "pharm.gachi@alpha.test",
            Role = "Pharmacist", AccountStatus = "Active", IsActive = true,
            PharmacyId = 1, BranchId = 11
        };
        var otherPharm = new User
        {
            Id = 201, Name = "Beta Pharm", Email = "pharm@beta.test",
            Role = "Pharmacist", AccountStatus = "Active", IsActive = true,
            PharmacyId = 2, BranchId = 20
        };
        db.Users.AddRange(admin1, pharm1, pharm2, otherPharm);

        db.Medicines.AddRange(
            new Medicine { Id = 1, Name = "Paracetamol 500mg", PharmacyId = 1, IsActive = true },
            new Medicine { Id = 2, Name = "Amoxicillin 250mg", PharmacyId = 1, IsActive = true });

        await db.SaveChangesAsync();
        return (admin1, pharm1, pharm2, otherPharm);
    }

    [Fact]
    public async Task AllFourEvents_NotifyBothAdminAndPharmacist_WithInAppAndEmail()
    {
        await using var db = CreateDb(nameof(AllFourEvents_NotifyBothAdminAndPharmacist_WithInAppAndEmail));
        var (admin1, pharm1, pharm2, _) = await SeedTwoBranchAsync(db);
        var today = PharmacyReportQueryHelper.TodayInTimeZone();

        db.AdminNotificationSettings.Add(new AdminNotificationSetting
        {
            AdminId = admin1.Id,
            ExpiryWarningDays = 30
        });

        // Med 1 in Branch 10: Low stock (8 <= 10) + NearExpiry batch (expires in 10 days)
        db.Inventories.Add(new Inventory
        {
            Id = 1, PharmacyId = 1, BranchId = 10, MedicineId = 1,
            CurrentStock = 8, AvailableStock = 8, ReorderLevel = 10
        });
        db.MedicineBatches.Add(new MedicineBatch
        {
            Id = 1, InventoryId = 1, BatchNumber = "PCM-NEAR",
            ExpiryDate = today.AddDays(10), RemainingQuantity = 8
        });

        // Med 2 in Branch 10: Physical stock 25, but all 25 units are in an expired batch -> ExpiredStock + OutOfStock (0 saleable)
        db.Inventories.Add(new Inventory
        {
            Id = 2, PharmacyId = 1, BranchId = 10, MedicineId = 2,
            CurrentStock = 25, AvailableStock = 25, ReorderLevel = 10
        });
        db.MedicineBatches.Add(new MedicineBatch
        {
            Id = 2, InventoryId = 2, BatchNumber = "AMX-EXP",
            ExpiryDate = today.AddDays(-2), RemainingQuantity = 25
        });

        await db.SaveChangesAsync();

        var email = new FakeEmailService();
        var svc = CreateService(db, email);

        await svc.ScanInventoryAndOrdersAsync(CancellationToken.None);

        var expectedTypes = new[] { "LowStock", "NearExpiry", "ExpiredStock", "OutOfStock" };

        var adminNotifs = await db.PharmacyNotifications.Where(n => n.UserId == admin1.Id).ToListAsync();
        var pharm1Notifs = await db.PharmacyNotifications.Where(n => n.UserId == pharm1.Id).ToListAsync();
        var pharm2Notifs = await db.PharmacyNotifications.Where(n => n.UserId == pharm2.Id).ToListAsync();

        foreach (var type in expectedTypes)
        {
            Assert.Contains(adminNotifs, n => n.Category == type);
            Assert.Contains(pharm1Notifs, n => n.Category == type);
        }
        Assert.Empty(pharm2Notifs); // Branch 11 pharmacist must NOT get Branch 10 alerts

        var outboxes = await db.NotificationEmailOutboxes.ToListAsync();
        foreach (var type in expectedTypes)
        {
            Assert.Contains(outboxes, o => o.RecipientUserId == admin1.Id && o.NotificationType == type);
            Assert.Contains(outboxes, o => o.RecipientUserId == pharm1.Id && o.NotificationType == type);
        }
        Assert.DoesNotContain(outboxes, o => o.RecipientUserId == pharm2.Id);

        // Deliver queued emails and verify both Admin and Pharmacist receive them
        foreach (var box in outboxes)
        {
            var delivered = await svc.TryDeliverEmailOutboxAsync(box.Id, CancellationToken.None);
            Assert.True(delivered);
        }
        Assert.Equal(outboxes.Count, email.SentHtmlEmails.Count);
        Assert.Contains(email.SentHtmlEmails, e => e.Email == admin1.Email);
        Assert.Contains(email.SentHtmlEmails, e => e.Email == pharm1.Email);
    }

    [Fact]
    public async Task DisabledPreferences_AndMissingEmails_AreRespected()
    {
        await using var db = CreateDb(nameof(DisabledPreferences_AndMissingEmails_AreRespected));
        var (admin1, pharm1, pharm2, _) = await SeedTwoBranchAsync(db);

        // Admin disables LowStock email (keeps in-app); Pharm1 disables ExpiryAlerts; Pharm2 has no email
        db.AdminNotificationSettings.Add(new AdminNotificationSetting
        {
            AdminId = admin1.Id,
            LowStockInApp = true,
            LowStockEmail = false,
            ExpiryWarningDays = 30
        });
        db.PharmacistNotificationPreferences.Add(new PharmacistNotificationPreference
        {
            UserId = pharm1.Id,
            LowStock = true,
            MedicineStock = true,
            ExpiryAlerts = false
        });
        pharm2.Email = null;
        await db.SaveChangesAsync();

        var today = PharmacyReportQueryHelper.TodayInTimeZone();
        db.Inventories.AddRange(
            new Inventory { Id = 1, PharmacyId = 1, BranchId = 10, MedicineId = 1, CurrentStock = 5, AvailableStock = 5, ReorderLevel = 10 },
            new Inventory { Id = 2, PharmacyId = 1, BranchId = 11, MedicineId = 1, CurrentStock = 5, AvailableStock = 5, ReorderLevel = 10 });
        db.MedicineBatches.Add(new MedicineBatch
        {
            Id = 1, InventoryId = 1, BatchNumber = "PCM-1", ExpiryDate = today.AddDays(5), RemainingQuantity = 5
        });
        await db.SaveChangesAsync();

        var svc = CreateService(db, new FakeEmailService());
        await svc.ScanInventoryAndOrdersAsync(CancellationToken.None);

        // Admin gets LowStock in-app, NO LowStock email
        Assert.Contains(db.PharmacyNotifications, n => n.UserId == admin1.Id && n.Category == "LowStock");
        Assert.DoesNotContain(db.NotificationEmailOutboxes, o => o.RecipientUserId == admin1.Id && o.NotificationType == "LowStock");

        // Pharm1 has ExpiryAlerts=false -> no NearExpiry in-app or email, but gets LowStock in-app + email
        Assert.DoesNotContain(db.PharmacyNotifications, n => n.UserId == pharm1.Id && n.Category == "NearExpiry");
        Assert.DoesNotContain(db.NotificationEmailOutboxes, o => o.RecipientUserId == pharm1.Id && o.NotificationType == "NearExpiry");
        Assert.Contains(db.PharmacyNotifications, n => n.UserId == pharm1.Id && n.Category == "LowStock");
        Assert.Contains(db.NotificationEmailOutboxes, o => o.RecipientUserId == pharm1.Id && o.NotificationType == "LowStock");

        // Pharm2 has null email -> gets in-app LowStock, NO email outbox
        Assert.Contains(db.PharmacyNotifications, n => n.UserId == pharm2.Id && n.Category == "LowStock");
        Assert.DoesNotContain(db.NotificationEmailOutboxes, o => o.RecipientUserId == pharm2.Id);
    }

    [Fact]
    public async Task EmailProviderFailure_DoesNotMarkSent_AndDeadLettersAfterMaxAttempts()
    {
        await using var db = CreateDb(nameof(EmailProviderFailure_DoesNotMarkSent_AndDeadLettersAfterMaxAttempts));
        var (admin1, _, _, _) = await SeedTwoBranchAsync(db);

        var outboxId = await CreateService(db, new FakeEmailService()).QueueTestEmailAsync(admin1, CancellationToken.None);
        var failingSvc = CreateService(db, new FakeEmailService { ShouldFail = true });

        for (int i = 1; i <= 10; i++)
        {
            var result = await failingSvc.TryDeliverEmailOutboxAsync(outboxId, CancellationToken.None);
            Assert.False(result);
        }

        var row = await db.NotificationEmailOutboxes.FindAsync(outboxId);
        Assert.NotNull(row);
        Assert.Equal(NotificationEmailOutbox.StatusDeadLetter, row!.Status);
        Assert.Null(row.SentAt);
        Assert.Equal(10, row.AttemptCount);
        Assert.Contains("SMTP provider rejected message", row.LastError);
    }

    [Fact]
    public async Task RepeatedScans_DoNotDuplicate_AndStockRestoration_ReAlertsWhenDroppedAgain()
    {
        await using var db = CreateDb(nameof(RepeatedScans_DoNotDuplicate_AndStockRestoration_ReAlertsWhenDroppedAgain));
        var (admin1, pharm1, _, _) = await SeedTwoBranchAsync(db);

        var inv = new Inventory
        {
            Id = 1, PharmacyId = 1, BranchId = 10, MedicineId = 1,
            CurrentStock = 4, AvailableStock = 4, ReorderLevel = 10
        };
        db.Inventories.Add(inv);
        await db.SaveChangesAsync();

        var svc = CreateService(db, new FakeEmailService());

        // Run twice -> still only 1 notification and 1 email per user
        await svc.ScanInventoryAndOrdersAsync(CancellationToken.None);
        await svc.ScanInventoryAndOrdersAsync(CancellationToken.None);

        Assert.Equal(1, await db.PharmacyNotifications.CountAsync(n => n.UserId == admin1.Id && n.Category == "LowStock"));
        Assert.Equal(1, await db.PharmacyNotifications.CountAsync(n => n.UserId == pharm1.Id && n.Category == "LowStock"));
        Assert.Equal(1, await db.NotificationEmailOutboxes.CountAsync(o => o.RecipientUserId == admin1.Id && o.NotificationType == "LowStock"));
        Assert.Equal(1, await db.NotificationEmailOutboxes.CountAsync(o => o.RecipientUserId == pharm1.Id && o.NotificationType == "LowStock"));

        // Restore stock above reorder level -> resolves alert
        inv.CurrentStock = 50;
        inv.AvailableStock = 50;
        await db.SaveChangesAsync();
        await svc.ScanInventoryAndOrdersAsync(CancellationToken.None);

        // Drop stock again -> genuinely new event -> new notification & email
        inv.CurrentStock = 3;
        inv.AvailableStock = 3;
        await db.SaveChangesAsync();
        await svc.ScanInventoryAndOrdersAsync(CancellationToken.None);

        Assert.Equal(2, await db.PharmacyNotifications.CountAsync(n => n.UserId == admin1.Id && n.Category == "LowStock"));
        Assert.Equal(2, await db.PharmacyNotifications.CountAsync(n => n.UserId == pharm1.Id && n.Category == "LowStock"));
        Assert.Equal(2, await db.NotificationEmailOutboxes.CountAsync(o => o.RecipientUserId == admin1.Id && o.NotificationType == "LowStock"));
        Assert.Equal(2, await db.NotificationEmailOutboxes.CountAsync(o => o.RecipientUserId == pharm1.Id && o.NotificationType == "LowStock"));
    }

    [Fact]
    public async Task NotificationApi_CategoryFilter_Details_ReadState_AndCrossTenantIsolation()
    {
        await using var db = CreateDb(nameof(NotificationApi_CategoryFilter_Details_ReadState_AndCrossTenantIsolation));
        var (admin1, pharm1, _, otherPharm) = await SeedTwoBranchAsync(db);
        var today = PharmacyReportQueryHelper.TodayInTimeZone();

        db.Inventories.Add(new Inventory { Id = 1, PharmacyId = 1, BranchId = 10, MedicineId = 1, CurrentStock = 5, AvailableStock = 5, ReorderLevel = 10 });
        db.MedicineBatches.Add(new MedicineBatch { Id = 1, InventoryId = 1, BatchNumber = "PCM-2", ExpiryDate = today.AddDays(4), RemainingQuantity = 5 });
        await db.SaveChangesAsync();

        var svc = CreateService(db, new FakeEmailService());
        await svc.ScanInventoryAndOrdersAsync(CancellationToken.None);

        var pharmController = CreateController<PharmacistRecipientNotificationsController>(db, pharm1);
        var sharedPharmController = CreateController<PharmacySharedRecipientNotificationsController>(db, pharm1);
        var otherPharmController = CreateController<PharmacistRecipientNotificationsController>(db, otherPharm);

        // Filter by category=LowStock
        var lowRes = Assert.IsType<OkObjectResult>(await pharmController.Get(status: "all", page: 1, pageSize: 20, category: "LowStock"));
        var lowJson = ToJson(lowRes.Value);
        Assert.Equal(1, lowJson.GetProperty("total").GetInt32());
        var notifId = lowJson.GetProperty("notifications")[0].GetProperty("id").GetInt32();

        // Detail endpoint for authorized pharmacist
        var detailRes = Assert.IsType<OkObjectResult>(await pharmController.GetById(notifId));
        var detailJson = ToJson(detailRes.Value);
        Assert.Equal("LowStock", detailJson.GetProperty("notification").GetProperty("category").GetString());

        // Cross-pharmacy pharmacist cannot view or read it
        Assert.IsType<NotFoundObjectResult>(await otherPharmController.GetById(notifId));
        Assert.IsType<NotFoundObjectResult>(await otherPharmController.Read(notifId));

        // Unread count = 2 (LowStock + NearExpiry), mark one read -> unread count = 1, mark all read -> 0
        var unreadBefore = ToJson(Assert.IsType<OkObjectResult>(await sharedPharmController.UnreadCount()).Value);
        Assert.Equal(2, unreadBefore.GetProperty("unreadCount").GetInt32());

        Assert.IsType<OkObjectResult>(await pharmController.Read(notifId));
        var unreadAfterOne = ToJson(Assert.IsType<OkObjectResult>(await sharedPharmController.UnreadCount()).Value);
        Assert.Equal(1, unreadAfterOne.GetProperty("unreadCount").GetInt32());

        Assert.IsType<OkObjectResult>(await sharedPharmController.MarkAllRead());
        var unreadAfterAll = ToJson(Assert.IsType<OkObjectResult>(await sharedPharmController.UnreadCount()).Value);
        Assert.Equal(0, unreadAfterAll.GetProperty("unreadCount").GetInt32());

        // Admin unread count remains untouched (2)
        var sharedAdminController = CreateController<PharmacySharedRecipientNotificationsController>(db, admin1);
        var adminUnread = ToJson(Assert.IsType<OkObjectResult>(await sharedAdminController.UnreadCount()).Value);
        Assert.Equal(2, adminUnread.GetProperty("unreadCount").GetInt32());
    }
}
