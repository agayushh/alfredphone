using PhoneBox.Agent;
using Xunit;

/// <summary>The phone hears once that the computer's disk, charger or battery needs someone, and that it is over.</summary>
public sealed class AlfredHealthTests
{
    private readonly AlfredNotices _notices = new();
    private PcBatteryReading? _battery = new(80, "plugged", null);
    private long? _free = 100L << 30;
    private readonly AlfredHealth _health;
    private string? _last;

    public AlfredHealthTests() => _health = new AlfredHealth(_notices, () => _battery, () => _free);

    /// <summary>The title a look adds, or null when it says nothing new.</summary>
    private string? Look(PcBatteryReading? battery = null, long? freeMb = null)
    {
        if (battery is not null) _battery = battery;
        if (freeMb is { } mb) _free = mb << 20;
        _health.Check();
        var newest = _notices.Snapshot().LastOrDefault();
        if (newest is null || newest.Id == _last) return null;
        _last = newest.Id;
        return newest.Title;
    }

    [Fact]
    public void ADiskThatFillsUpIsToldTwiceAndAgainAfterRoomWasMade()
    {
        Assert.Null(Look(freeMb: 6000));
        Assert.Equal("Computer’s disk is almost full", Look(freeMb: 4900));
        Assert.StartsWith("4.8 GB left", Assert.Single(_notices.Snapshot()).Text);
        Assert.Null(Look(freeMb: 4000));
        Assert.Null(Look(freeMb: 6000)); // up and down around the mark says nothing
        Assert.Null(Look(freeMb: 4900));
        Assert.NotNull(Look(freeMb: 1500));
        Assert.Null(Look(freeMb: 1000));
        Assert.Single(_notices.Snapshot());
        Assert.Null(Look(freeMb: 20_000));
        Assert.NotNull(Look(freeMb: 4000));
    }

    [Fact]
    public void AChargerThatWasPulledIsToldOnceAndSoIsItsReturn()
    {
        Assert.Null(Look());
        Assert.Null(Look(new(79, "battery", 7800)));
        Assert.Equal("Computer runs on battery", Look(new(78, "battery", 7800)));
        Assert.EndsWith("78% left, about 2 h 10 min.", _notices.Snapshot()[0].Text);
        Assert.Null(Look(new(60, "battery", null)));
        Assert.Equal("Computer has power again", Look(new(60, "charging", null)));
        Assert.Null(Look(new(61, "charging", null)));
    }

    [Fact]
    public void APlugThatIsOnlyMovedIsNoNews()
    {
        Look();
        Assert.Null(Look(new(79, "battery", null)));
        Assert.Null(Look(new(79, "charging", null)));
        Assert.Null(Look(new(79, "battery", null)));
        Assert.Null(Look(new(79, "charging", null)));
    }

    [Fact]
    public void ALowBatteryIsToldAtEachMarkAlsoWhenItWasNeverPluggedIn()
    {
        Assert.Null(Look(new(50, "battery", null)));
        Assert.Null(Look(new(49, "battery", null)));
        Assert.Equal("Computer’s battery is low", Look(new(20, "battery", null)));
        Assert.Null(Look(new(15, "battery", null)));
        Assert.Equal("Computer’s battery is low", Look(new(10, "battery", null)));
        Assert.Null(Look(new(5, "battery", null)));
        Assert.Equal("Computer has power again", Look(new(5, "charging", null)));
    }

    [Fact]
    public void WithoutABatteryOrWithTheSwitchOffNothingIsSaid()
    {
        _battery = null; _free = null;
        Assert.Null(Look());
        _notices.Wanted = pref => pref != AlfredHealth.Pref;
        Assert.Null(Look(new(5, "battery", null), 100));
    }

    [Fact]
    public void ThisComputersDiskCanBeRead() => Assert.True(AlfredHealth.FreeBytes() > 0);
}
