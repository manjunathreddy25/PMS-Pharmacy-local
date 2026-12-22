using AuthDemo.Hubs;
using Microsoft.AspNetCore.SignalR;

namespace AuthDemo.Services;

public interface IPharmacyRealtimeNotifier
{
    Task PublishAsync(int pharmacyId, int branchId, string eventName, object payload, CancellationToken ct = default);
    Task PublishReportsChangedAsync(int pharmacyId, int branchId, string[] domains, CancellationToken ct = default);
    Task PublishSuperAdminReportsChangedAsync(string[] domains, int? pharmacyId = null, CancellationToken ct = default);
    Task PublishPermissionsUpdatedAsync(int userId, int? pharmacyId, int? roleId, string? roleName, CancellationToken ct = default);
    Task PublishBrandingUpdatedAsync(int? pharmacyId, string scope, string? name = null, CancellationToken ct = default);
    Task PublishPharmacistDashboardChangedAsync(int pharmacyId, int branchId, string[] domains, CancellationToken ct = default);
    Task PublishPrescriptionQueueChangedAsync(int pharmacyId, int branchId, string kind, int recordId, string changeType, CancellationToken ct = default);
}

public sealed class PharmacyRealtimeNotifier : IPharmacyRealtimeNotifier
{
    private readonly IHubContext<PharmacyHub> _hub;
    public PharmacyRealtimeNotifier(IHubContext<PharmacyHub> hub) => _hub = hub;

    public Task PublishAsync(int pharmacyId, int branchId, string eventName, object payload, CancellationToken ct = default)
    {
        if (pharmacyId <= 0 || branchId <= 0)
            throw new ArgumentOutOfRangeException(nameof(pharmacyId), "Pharmacy and branch identifiers must be positive.");
        return _hub.Clients.Group(PharmacyHub.BranchGroup(pharmacyId, branchId))
            .SendAsync(eventName, new { PharmacyId = pharmacyId, BranchId = branchId, Data = payload }, ct);
    }

    public async Task PublishReportsChangedAsync(int pharmacyId, int branchId, string[] domains, CancellationToken ct = default)
    {
        if (pharmacyId <= 0 || branchId <= 0)
            return;

        var payload = new
        {
            eventId = Guid.NewGuid().ToString("N"),
            pharmacyId,
            branchId,
            domains,
            occurredAt = DateTime.UtcNow
        };

        await _hub.Clients.Group(PharmacyHub.BranchGroup(pharmacyId, branchId))
            .SendAsync("ReportsChanged", payload, ct);
        await _hub.Clients.Group(PharmacyHub.SuperAdminGroup)
            .SendAsync("ReportsChanged", payload, ct);
    }

    public Task PublishSuperAdminReportsChangedAsync(string[] domains, int? pharmacyId = null, CancellationToken ct = default)
    {
        return _hub.Clients.Group(PharmacyHub.SuperAdminGroup)
            .SendAsync("ReportsChanged", new
            {
                eventId = Guid.NewGuid().ToString("N"),
                pharmacyId,
                domains,
                occurredAt = DateTime.UtcNow
            }, ct);
    }

    public async Task PublishPermissionsUpdatedAsync(int userId, int? pharmacyId, int? roleId, string? roleName, CancellationToken ct = default)
    {
        var payload = new
        {
            eventId = Guid.NewGuid().ToString("N"),
            userId,
            pharmacyId,
            roleId,
            roleName,
            occurredAt = DateTime.UtcNow
        };

        await _hub.Clients.Group(PharmacyHub.UserGroup(userId))
            .SendAsync("PermissionsUpdated", payload, ct);
        await _hub.Clients.Group(PharmacyHub.SuperAdminGroup)
            .SendAsync("PermissionsUpdated", payload, ct);
    }

    public Task PublishBrandingUpdatedAsync(int? pharmacyId, string scope, string? name = null, CancellationToken ct = default)
    {
        var payload = new
        {
            eventId = Guid.NewGuid().ToString("N"),
            pharmacyId,
            scope,
            name,
            occurredAt = DateTime.UtcNow
        };

        if (pharmacyId.HasValue && pharmacyId.Value > 0)
        {
            return _hub.Clients.Group(PharmacyHub.PharmacyGroup(pharmacyId.Value))
                .SendAsync("BrandingUpdated", payload, ct);
        }

        return _hub.Clients.All.SendAsync("BrandingUpdated", payload, ct);
    }

    public Task PublishPharmacistDashboardChangedAsync(int pharmacyId, int branchId, string[] domains, CancellationToken ct = default)
    {
        if (pharmacyId <= 0 || branchId <= 0)
            return Task.CompletedTask;

        return _hub.Clients.Group(PharmacyHub.BranchGroup(pharmacyId, branchId))
            .SendAsync("PharmacistDashboardChanged", new
            {
                eventId = Guid.NewGuid().ToString("N"),
                pharmacyId,
                branchId,
                domains,
                occurredAt = DateTime.UtcNow
            }, ct);
    }

    public Task PublishPrescriptionQueueChangedAsync(int pharmacyId, int branchId, string kind, int recordId, string changeType, CancellationToken ct = default)
    {
        if (pharmacyId <= 0 || branchId <= 0)
            return Task.CompletedTask;

        return _hub.Clients.Group(PharmacyHub.BranchGroup(pharmacyId, branchId))
            .SendAsync("PrescriptionQueueChanged", new
            {
                eventId = Guid.NewGuid().ToString("N"),
                pharmacyId,
                branchId,
                kind,
                recordId,
                changeType,
                occurredAt = DateTime.UtcNow
            }, ct);
    }
}
