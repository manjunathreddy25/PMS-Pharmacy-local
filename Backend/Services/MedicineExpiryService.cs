namespace AuthDemo.Services;

public sealed class MedicineExpiryService
{
    public const string DefaultTimeZoneId = "Asia/Kolkata";

    public DateOnly GetTodayInTimeZone(string timeZoneId = DefaultTimeZoneId)
    {
        var tz = ResolveTimeZone(timeZoneId);
        return DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, tz).Date);
    }

    public string GetExpiryStatus(
        DateOnly? expiryDate,
        DateOnly today,
        int warningDays = 30)
    {
        if (!expiryDate.HasValue)
            return "Unknown";

        int daysRemaining = expiryDate.Value.DayNumber - today.DayNumber;
        if (daysRemaining < 0)
            return "Expired";
        if (daysRemaining == 0)
            return "ExpiringToday";
        if (daysRemaining <= warningDays)
            return "ExpiringSoon";
        return "Valid";
    }

    public (string AlertType, string ThresholdKey, string Priority, string Severity, string Headline)? ClassifyAlertThreshold(
        DateOnly expiryDate,
        DateOnly today,
        int warningDays = 30)
    {
        int daysRemaining = expiryDate.DayNumber - today.DayNumber;
        if (daysRemaining < 0)
            return ("ExpiredStock", "expired", "Critical", "Critical", "Critical Alert: Medicine batch has expired");
        if (daysRemaining == 0)
            return ("NearExpiry", "today", "High", "High", "High Alert: Medicine batch expires today");
        if (daysRemaining <= 7)
            return ("NearExpiry", "7d", "High", "High", $"High Alert: Medicine batch expires in {daysRemaining} day(s)");
        if (daysRemaining <= warningDays)
            return ("NearExpiry", "30d", "Warning", "Normal", $"Expiry Warning: Medicine batch expires in {daysRemaining} day(s)");
        return null;
    }

    public bool IsSaleable(
        DateOnly? expiryDate,
        DateOnly today,
        bool isQuarantined,
        bool isRecalled,
        bool medicineIsRecalled)
    {
        if (!expiryDate.HasValue || isQuarantined || isRecalled || medicineIsRecalled)
            return false;
        return expiryDate.Value.DayNumber >= today.DayNumber;
    }

    private static TimeZoneInfo ResolveTimeZone(string timeZoneId)
    {
        var id = string.IsNullOrWhiteSpace(timeZoneId) ? DefaultTimeZoneId : timeZoneId.Trim();
        try { return TimeZoneInfo.FindSystemTimeZoneById(id); }
        catch
        {
            if (string.Equals(id, DefaultTimeZoneId, StringComparison.OrdinalIgnoreCase))
            {
                try { return TimeZoneInfo.FindSystemTimeZoneById("India Standard Time"); }
                catch { }
            }
            return TimeZoneInfo.Utc;
        }
    }
}
