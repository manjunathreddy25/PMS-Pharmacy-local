using AuthDemo.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using System.Security.Claims;

namespace AuthDemo.Hubs;

[Authorize]
public class PharmacyHub : Hub
{
    private readonly AppDbContext _db;
    public PharmacyHub(AppDbContext db) => _db = db;

    public const string SuperAdminGroup = "super-admin";

    public static string PharmacyGroup(int pharmacyId) => $"pharmacy:{pharmacyId}";
    public static string BranchGroup(int pharmacyId, int branchId) => $"pharmacy:{pharmacyId}:branch:{branchId}";
    public static string UserGroup(int userId) => $"user:{userId}";

    public override async Task OnConnectedAsync()
    {
        var principal = Context.User;
        if (principal?.Identity?.IsAuthenticated == true &&
            principal.IsInRole("PharmacySuperAdmin") &&
            int.TryParse(principal.FindFirstValue(ClaimTypes.NameIdentifier), out var superUserId) && superUserId > 0)
        {
            var superUser = await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == superUserId);
            if (superUser == null || !superUser.IsActive ||
                !string.Equals(superUser.Role, "PharmacySuperAdmin", StringComparison.OrdinalIgnoreCase))
            {
                Context.Abort();
                return;
            }

            await Groups.AddToGroupAsync(Context.ConnectionId, SuperAdminGroup);
            await base.OnConnectedAsync();
            return;
        }

        if (principal?.Identity?.IsAuthenticated != true ||
            !int.TryParse(principal.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) || userId <= 0 ||
            !int.TryParse(principal.FindFirstValue("PharmacyId"), out var pharmacyId) || pharmacyId <= 0)
        {
            Context.Abort();
            return;
        }

        var user = await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId);
        if (user == null || !user.IsActive || user.PharmacyId != pharmacyId)
        {
            Context.Abort();
            return;
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, UserGroup(userId));
        await Groups.AddToGroupAsync(Context.ConnectionId, PharmacyGroup(pharmacyId));

        if (int.TryParse(principal.FindFirstValue("BranchId"), out var branchId) && branchId > 0)
        {
            if (string.Equals(user.Role, "Pharmacist", StringComparison.OrdinalIgnoreCase) && user.BranchId != branchId)
            {
                Context.Abort();
                return;
            }
            await Groups.AddToGroupAsync(Context.ConnectionId, BranchGroup(pharmacyId, branchId));
        }
        // Pharmacy administrators do not automatically join every branch group.
        // Explicit authorized subscriptions can be added in a later phase.
        await base.OnConnectedAsync();
    }
}
