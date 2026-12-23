using System.Security.Claims;
using AuthDemo.Data;
using AuthDemo.DTOs;
using AuthDemo.Models;
using AuthDemo.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace AuthDemo.Controllers;

// Each recipient reads their OWN state. Legacy IsRead is used only as a fallback
// for previously existing notifications without an individual state row.
public abstract class PharmacyRecipientNotificationsBase : ControllerBase
{
    protected readonly AppDbContext Db;
    protected PharmacyRecipientNotificationsBase(AppDbContext db) => Db = db;

    protected async Task<(User? account, IActionResult? error)> GetAccountAsync()
    {
        var rawId = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        if (!int.TryParse(rawId, out var id) || id <= 0)
            return (null, Unauthorized(new { success = false, message = "Invalid session." }));

        var account = await Db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == id);
        if (account == null || !account.IsActive || !account.PharmacyId.HasValue)
            return (null, StatusCode(403, new { success = false, message = "Active pharmacy assignment required." }));
        return (account, null);
    }

    protected IQueryable<PharmacyNotification> VisibleTo(User account)
    {
        var pharmacyId = account.PharmacyId!.Value;
        var isPharmacist = string.Equals(account.Role, "Pharmacist", StringComparison.OrdinalIgnoreCase);
        var branchId = account.BranchId;

        return Db.PharmacyNotifications.Where(n =>
            // Role-targeted notifications only reach matching roles.
            (n.RecipientRole == null || n.RecipientRole == account.Role) &&
            // Null PharmacyId is a legacy or intentional Super Admin global broadcast.
            (!n.PharmacyId.HasValue || n.PharmacyId == pharmacyId) &&
            ((n.RecipientType == "All") ||
             (n.RecipientType == "User" && n.UserId == account.Id) ||
             (n.RecipientType == "Branch" && n.BranchId.HasValue &&
               Db.Branches.Any(b => b.Id == n.BranchId.Value && b.PharmacyId == pharmacyId &&
                   (!isPharmacist || (branchId.HasValue && b.Id == branchId.Value))))));
    }

    // Join each notification to precisely this user's state row (if any).
    // All list filters and unread badges share this query, preventing count/list drift.
    protected IQueryable<RecipientNotificationRow> RecipientQuery(User account)
    {
        var accountId = account.Id;
        return from n in VisibleTo(account).AsNoTracking()
               join state in Db.PharmacyNotificationUserStates.AsNoTracking().Where(s => s.UserId == accountId)
                   on n.Id equals state.NotificationId into states
               from state in states.DefaultIfEmpty()
               where state == null || !state.IsDeleted
               select new RecipientNotificationRow
               {
                   Id = n.Id,
                   Title = n.Title,
                   Message = n.Message,
                   RecipientType = n.RecipientType,
                   Category = n.Category,
                   NotificationType = n.NotificationType,
                   Severity = n.Severity,
                   ReferenceType = n.ReferenceType,
                   ReferenceId = n.ReferenceId,
                   MetadataJson = n.MetadataJson,
                   PharmacyId = n.PharmacyId,
                   BranchId = n.BranchId,
                   IsSent = n.IsSent,
                   IsRead = state == null ? n.IsRead : state.IsRead,
                   CreatedAt = n.CreatedAt,
                   ReadAt = state == null ? n.ReadAt : state.ReadAt
               };
    }

    protected sealed class RecipientNotificationRow
    {
        public int Id { get; set; }
        public string Title { get; set; } = string.Empty;
        public string Message { get; set; } = string.Empty;
        public string RecipientType { get; set; } = string.Empty;
        public string? Category { get; set; }
        public string? NotificationType { get; set; }
        public string? Severity { get; set; }
        public string? ReferenceType { get; set; }
        public int? ReferenceId { get; set; }
        public string? MetadataJson { get; set; }
        public int? PharmacyId { get; set; }
        public int? BranchId { get; set; }
        public bool IsSent { get; set; }
        public bool IsRead { get; set; }
        public DateTime CreatedAt { get; set; }
        public DateTime? ReadAt { get; set; }
    }

    protected async Task<IActionResult> ListAsync(string status, int page, int pageSize, string? category = null)
    {
        var (account, error) = await GetAccountAsync();
        if (error != null) return error;
        if (account!.Role == "Pharmacist" && !account.BranchId.HasValue)
            return StatusCode(403, new { success = false, message = "Branch assignment required." });

        status = (status ?? "all").Trim().ToLowerInvariant();
        if (status is not ("all" or "read" or "unread" or "sent"))
            return BadRequest(new { success = false, message = "Status must be all, read, unread or sent." });
        page = Math.Max(page, 1);
        pageSize = Math.Clamp(pageSize, 1, 100);
        var query = RecipientQuery(account);
        if (!string.IsNullOrWhiteSpace(category) && !string.Equals(category.Trim(), "all", StringComparison.OrdinalIgnoreCase))
        {
            var normalizedCategory = category.Trim().ToLowerInvariant();
            query = query.Where(n =>
                (n.Category != null && n.Category.ToLower() == normalizedCategory) ||
                (n.NotificationType != null && n.NotificationType.ToLower() == normalizedCategory));
        }
        query = status switch
        {
            "read" => query.Where(n => n.IsRead),
            "unread" => query.Where(n => !n.IsRead),
            "sent" => query.Where(n => n.IsSent),
            _ => query
        };
        var total = await query.CountAsync();
        var notifications = await query.OrderByDescending(n => n.CreatedAt)
            .ThenByDescending(n => n.Id).Skip((page - 1) * pageSize).Take(pageSize)
            .ToListAsync();
        return Ok(new { success = true, total, page, pageSize,
            totalPages = (int)Math.Ceiling(total / (double)pageSize), notifications });
    }

    protected async Task<IActionResult> GetByIdAsync(int id)
    {
        var (account, error) = await GetAccountAsync();
        if (error != null) return error;
        if (account!.Role == "Pharmacist" && !account.BranchId.HasValue)
            return StatusCode(403, new { success = false, message = "Branch assignment required." });

        var notification = await RecipientQuery(account).FirstOrDefaultAsync(n => n.Id == id);
        if (notification == null)
            return NotFound(new { success = false, message = "Notification not found." });

        return Ok(new { success = true, notification });
    }

    protected async Task<IActionResult> ReadAsync(int id)
    {
        var (account, error) = await GetAccountAsync();
        if (error != null) return error;
        if (account!.Role == "Pharmacist" && !account.BranchId.HasValue)
            return StatusCode(403, new { success = false, message = "Branch assignment required." });

        var notification = await VisibleTo(account).AsNoTracking().FirstOrDefaultAsync(n => n.Id == id);
        if (notification == null)
            return NotFound(new { success = false, message = "Notification not found." });
        var state = await Db.PharmacyNotificationUserStates
            .FirstOrDefaultAsync(s => s.NotificationId == id && s.UserId == account.Id);
        if (state?.IsDeleted == true)
            return NotFound(new { success = false, message = "Notification not found." });

        var now = DateTime.UtcNow;
        if (state == null)
        {
            state = new PharmacyNotificationUserState
            {
                NotificationId = id, UserId = account.Id,
                IsRead = true, ReadAt = notification.IsRead ? notification.ReadAt ?? now : now
            };
            Db.PharmacyNotificationUserStates.Add(state);
        }
        else if (!state.IsRead)
        {
            state.IsRead = true;
            state.ReadAt = now;
        }
        await Db.SaveChangesAsync();
        return Ok(new { success = true, notification = new { notification.Id, state.IsRead, state.ReadAt } });
    }

    protected async Task<IActionResult> UnreadCountAsync()
    {
        var (account, error) = await GetAccountAsync();
        if (error != null) return error;
        if (account!.Role == "Pharmacist" && !account.BranchId.HasValue)
            return StatusCode(403, new { success = false, message = "Branch assignment required." });
        var count = await RecipientQuery(account).CountAsync(n => !n.IsRead);
        return Ok(new { success = true, unreadCount = count });
    }

    protected async Task<IActionResult> MarkAllAsync()
    {
        var (account, error) = await GetAccountAsync();
        if (error != null) return error;
        if (account!.Role == "Pharmacist" && !account.BranchId.HasValue)
            return StatusCode(403, new { success = false, message = "Branch assignment required." });

        var ids = await RecipientQuery(account).Where(n => !n.IsRead).Select(n => n.Id).ToListAsync();
        if (ids.Count == 0) return Ok(new { success = true, updatedCount = 0 });

        // Work in batches to avoid oversized SQL IN parameter lists.
        var now = DateTime.UtcNow;
        foreach (var chunk in ids.Chunk(500))
        {
            var existing = await Db.PharmacyNotificationUserStates
                .Where(s => s.UserId == account.Id && chunk.Contains(s.NotificationId))
                .ToDictionaryAsync(s => s.NotificationId);
            foreach (var id in chunk)
            {
                if (existing.TryGetValue(id, out var state))
                {
                    state.IsRead = true;
                    state.ReadAt = now;
                }
                else
                {
                    Db.PharmacyNotificationUserStates.Add(new PharmacyNotificationUserState
                    { NotificationId = id, UserId = account.Id, IsRead = true, ReadAt = now });
                }
            }
            await Db.SaveChangesAsync();
        }
        return Ok(new { success = true, updatedCount = ids.Count });
    }
}

[ApiController]
[Authorize(Roles = "PharmacyAdmin")]
[Route("api/pharmacy-admin/notifications")]
public sealed class PharmacyAdminRecipientNotificationsController : PharmacyRecipientNotificationsBase
{
    public PharmacyAdminRecipientNotificationsController(AppDbContext db) : base(db) { }

    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string status = "all", [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20, [FromQuery] string? category = null)
    {
        if (!string.Equals(status?.Trim(), "sent", StringComparison.OrdinalIgnoreCase))
            return await ListAsync(status, page, pageSize, category);
        var (account, error) = await GetAccountAsync();
        if (error != null) return error;
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);
        // Only notifications created by this Admin for this pharmacy.
        var query = Db.PharmacyNotifications.AsNoTracking()
            .Where(n => n.CreatedByUserId == account!.Id && n.PharmacyId == account.PharmacyId && n.IsSent);
        if (!string.IsNullOrWhiteSpace(category) && !string.Equals(category.Trim(), "all", StringComparison.OrdinalIgnoreCase))
        {
            var normalizedCategory = category.Trim().ToLowerInvariant();
            query = query.Where(n =>
                (n.Category != null && n.Category.ToLower() == normalizedCategory) ||
                (n.NotificationType != null && n.NotificationType.ToLower() == normalizedCategory));
        }
        var total = await query.CountAsync();
        var notifications = await query.OrderByDescending(n => n.CreatedAt)
            .ThenByDescending(n => n.Id).Skip((page - 1) * pageSize).Take(pageSize)
            .Select(n => new { n.Id, n.Title, n.Message, n.RecipientType, n.Category, n.NotificationType,
                n.Severity, n.ReferenceType, n.ReferenceId, n.MetadataJson, n.PharmacyId,
                n.BranchId, n.UserId, n.IsSent, n.IsRead, n.CreatedAt, n.ReadAt }).ToListAsync();
        return Ok(new { success = true, total, page, pageSize,
            totalPages = (int)Math.Ceiling(total / (double)pageSize), notifications });
    }

    [HttpGet("{id:int}")]
    public Task<IActionResult> GetById(int id) => GetByIdAsync(id);

    [HttpPost]
    public async Task<IActionResult> Send([FromBody] SendPharmacyNotificationDto dto)
    {
        var (account, error) = await GetAccountAsync();
        if (error != null) return error;
        var result = await PharmacyNotificationSender.SendAsync(Db, dto, account!.Id,
            account.PharmacyId, pharmacistOnly: true);
        if (result.Error != null)
            return BadRequest(new { success = false, message = result.Error });
        var n = result.Notification!;
        return Ok(new { success = true, message = "Notification sent successfully.",
            notification = new { n.Id, n.Title, n.Message, n.RecipientType, n.PharmacyId,
                n.BranchId, n.UserId, n.IsSent, n.IsRead, n.CreatedAt } });
    }

    [HttpPatch("{id:int}/read")]
    public Task<IActionResult> Read(int id) => ReadAsync(id);
}

[ApiController]
[Authorize(Roles = "Pharmacist")]
[Route("api/pharmacist/notifications")]
public sealed class PharmacistRecipientNotificationsController : PharmacyRecipientNotificationsBase
{
    public PharmacistRecipientNotificationsController(AppDbContext db) : base(db) { }

    [HttpGet]
    public Task<IActionResult> Get([FromQuery] string status = "all", [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20, [FromQuery] string? category = null) => ListAsync(status, page, pageSize, category);

    [HttpGet("{id:int}")]
    public Task<IActionResult> GetById(int id) => GetByIdAsync(id);

    [HttpPatch("{id:int}/read")]
    public Task<IActionResult> Read(int id) => ReadAsync(id);
}

[ApiController]
[Authorize(Roles = "PharmacyAdmin,Pharmacist")]
[Route("api/notifications")]
public sealed class PharmacySharedRecipientNotificationsController : PharmacyRecipientNotificationsBase
{
    public PharmacySharedRecipientNotificationsController(AppDbContext db) : base(db) { }

    [HttpGet]
    public Task<IActionResult> Get([FromQuery] string status = "all", [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20, [FromQuery] string? category = null) => ListAsync(status, page, pageSize, category);

    [HttpGet("{id:int}")]
    public Task<IActionResult> GetById(int id) => GetByIdAsync(id);

    [HttpPatch("{id:int}/read")]
    public Task<IActionResult> Read(int id) => ReadAsync(id);

    [HttpGet("unread-count")]
    public Task<IActionResult> UnreadCount() => UnreadCountAsync();

    [HttpPatch("mark-all-read")]
    public Task<IActionResult> MarkAllRead() => MarkAllAsync();
}
