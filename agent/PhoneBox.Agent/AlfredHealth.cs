using System.Globalization;

namespace PhoneBox.Agent;

/// <summary>
/// Tells the phone (<see cref="AlfredNotices"/>) when this computer's disk is nearly full, its charger was pulled or its
/// battery runs low: what whoever left it running at home needs to know. That it cannot be reached at all is noticed by the app.
/// Each thing is said once until it is over. It looks once a minute, and only while a phone has asked within a day.
/// </summary>
public sealed class AlfredHealth(AlfredNotices notices, Func<PcBatteryReading?> battery, Func<long?> freeBytes)
{
    internal const string Pref = "noticeHealth";
    private const long Gb = 1L << 30;
    /// <summary>Said below the first, said again below the second, and forgotten above the third.</summary>
    internal const long DiskLow = 5 * Gb, DiskVeryLow = 2 * Gb, DiskFine = 8 * Gb;
    internal static readonly int[] BatteryLow = [20, 10];
    private const long AskedWithinMs = 24 * 3600_000L;

    private int _disk; // how low it was said to be
    private bool? _plugged;
    private int _onBattery; // looks in a row
    private bool _unpluggedTold;
    private int _batteryTold; // how many of BatteryLow were said

    public async Task RunAsync(CancellationToken stopping)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        try
        {
            while (await timer.WaitForNextTickAsync(stopping))
                if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - Interlocked.Read(ref ApprovalStore.AlertsLastSeen) < AskedWithinMs) Check();
        }
        catch (OperationCanceledException) { }
    }

    internal void Check()
    {
        Disk(freeBytes());
        Power(battery());
    }

    private void Disk(long? free)
    {
        if (free is not { } left) return;
        if (left >= DiskFine) { _disk = 0; return; }
        var level = left < DiskVeryLow ? 2 : left < DiskLow ? 1 : 0;
        if (level <= _disk) return;
        _disk = level;
        notices.Add(Pref, "disk", "health", "Computer’s disk is almost full",
            (left / (double)Gb).ToString("0.0", CultureInfo.InvariantCulture) + " GB left. Claude Code and builds stop working without room.");
    }

    private void Power(PcBatteryReading? now)
    {
        if (now?.Status is null) return; // no battery, or it does not say
        if (now.Status != "battery")
        {
            if (_unpluggedTold || _batteryTold > 0) notices.Add(Pref, "power", "health", "Computer has power again", $"The battery is at {now.Percent}%.");
            (_plugged, _onBattery, _unpluggedTold, _batteryTold) = (true, 0, false, 0);
            return;
        }
        var time = now.SecondsRemaining is { } s and > 0 ? $"{now.Percent}% left, about {Time(s)}." : $"{now.Percent}% left.";
        var low = BatteryLow.Count(b => now.Percent <= b);
        if (low > _batteryTold)
        {
            (_batteryTold, _plugged) = (low, false);
            notices.Add(Pref, "power", "health", "Computer’s battery is low", time);
        }
        // twice in a row: a plug that is only moved is no news. One that was out all along is none either
        else if (_plugged == true && ++_onBattery >= 2)
        {
            (_unpluggedTold, _plugged) = (true, false);
            notices.Add(Pref, "power", "health", "Computer runs on battery", "The charger has no power or was unplugged. " + time);
        }
    }

    private static string Time(uint seconds)
    {
        var minutes = Math.Max(1, seconds / 60);
        return minutes < 60 ? $"{minutes} min" : $"{minutes / 60} h {minutes % 60} min";
    }

    /// <summary>What the user may still write on the disk their home folder is on.</summary>
    public static long? FreeBytes()
    {
        try { return new DriveInfo(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)).AvailableFreeSpace; }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException) { return null; }
    }
}
