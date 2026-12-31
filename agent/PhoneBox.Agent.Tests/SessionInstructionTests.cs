using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using PhoneBox.Agent;
using Xunit;

/// <summary>
/// Instructions typed on the phone (claude.instructions, off by default): they wait for the end of the turn and go back
/// through the Stop hook. A turn is never held up for them, and a session that is idle is said to be out of reach.
/// </summary>
[Collection("Approval request expiry")] // shares the static PhoneLastSeen with ApprovalExpiryTests
public sealed class SessionInstructionTests : IDisposable
{
    private const string Id = "0a1b2c3d-1111-2222-3333-444455556666";
    private const string Session = "claude:" + Id;
    private readonly long _phone = Interlocked.Read(ref ApprovalStore.PhoneLastSeen);
    private readonly string _dir = Directory.CreateTempSubdirectory("alfred-instruct-").FullName;
    private readonly PushStore _events;
    private readonly List<string> _log = [];
    private readonly ApprovalStore _approvals;
    private readonly SessionInstructions _queue = new();

    public SessionInstructionTests()
    {
        _events = new PushStore(NullLogger<PushStore>.Instance, Path.Combine(_dir, "events.json"));
        _approvals = new ApprovalStore(_events, new ListLogger(_log));
        Assert.Null(ClaudeHook.Configure(install: true, 8775, 90, Path.Combine(_dir, "settings.json")));
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, long.MaxValue);
    }

    public void Dispose()
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, _phone);
        _events.Dispose();
        Directory.Delete(_dir, true);
    }

    private sealed class ListLogger(List<string> lines) : ILogger<ApprovalStore>
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? ex, Func<TState, Exception?, string> format) { lock (lines) lines.Add(format(state, ex)); }
    }

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now = DateTimeOffset.UnixEpoch.AddDays(1);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private static readonly ClaudeConfig On = new() { Instructions = true };

    private Func<string, AlfredSessionSource> Source(string status = "busy", string? waitingFor = null, string? dir = null) => id =>
        new(id == Session ? new AgentSession(id, "claude", "app", "app", status, waitingFor, 1, 1) : null, null, dir ?? _dir);

    private string? Send(string? text, ClaudeConfig? c = null, string status = "busy", string? waitingFor = null, string id = Session, string? dir = null) =>
        AlfredRemoteApi.Instruct(c ?? On, id, text, null, Source(status, waitingFor, dir), _queue, _approvals);

    private ConfigStore Config(bool instructions, bool reply = false)
    {
        var path = Path.Combine(_dir, "config.json");
        File.WriteAllText(path, $"{{\"claude\":{{\"instructions\":{(instructions ? "true" : "false")},\"replyOnStop\":{(reply ? "true" : "false")},\"timeoutSec\":30}}}}");
        File.SetLastWriteTimeUtc(path, DateTime.UtcNow.AddSeconds(Random.Shared.Next(1, 5000)));
        return new ConfigStore(path);
    }

    private static JsonElement Stop(string session = Id) => JsonDocument.Parse($$"""{"hook_event_name":"Stop","session_id":"{{session}}","cwd":"/work/app"}""").RootElement.Clone();

    private Task<object?> Hook(ConfigStore cfg, string session = Id, ClaudeRemoteMachine? machine = null, CancellationToken ct = default) =>
        ClaudeHook.HandleStopAsync(Stop(session), cfg, _approvals, null, ct, machine, _queue);

    private static string? Reason(object? output) => output is null ? null : JsonSerializer.SerializeToElement(output).GetProperty("reason").GetString();

    [Fact]
    public void ItIsOffUntilTurnedOn()
    {
        Assert.False(new ClaudeConfig().Instructions);
        Assert.Equal("off", Send("hi", new ClaudeConfig()));
        Assert.Empty(_queue.Of(Id));
    }

    [Fact]
    public async Task WhatIsQueuedGoesInWhenTheTurnEndsInTheOrderItWasTyped()
    {
        Assert.Null(Send("  run the linter  "));
        Assert.Null(Send("then update the changelog"));
        Assert.Equal(["queued", "queued"], _queue.Of(Id).Select(i => i.State));
        var cfg = Config(instructions: true);
        Assert.Null(await Hook(cfg, "another-session")); // only the session it was typed for
        var output = JsonSerializer.SerializeToElement(await Hook(cfg));
        Assert.Equal("block", output.GetProperty("decision").GetString());
        Assert.Equal("run the linter\n\nthen update the changelog", output.GetProperty("reason").GetString());
        Assert.All(_queue.Of(Id), i => Assert.Equal("sending", i.State));
        _queue.Finish(Id, delivered: true);
        Assert.All(_queue.Of(Id), i => Assert.True(i is { State: "delivered", DoneAt: > 0 }));
        Assert.Null(await Hook(cfg)); // once
    }

    [Fact]
    public async Task ATurnIsNotHeldUpWhenNothingIsQueued()
    {
        var hook = Hook(Config(instructions: true));
        Assert.True(hook.IsCompleted);
        Assert.Null(await hook);
        Assert.Empty(_approvals.Snapshot());
    }

    [Theory]
    [InlineData("busy", null, null)]
    [InlineData("waiting", "permission prompt", null)]
    [InlineData("waiting", "dialog open", "idle")]
    [InlineData("idle", null, "idle")]
    [InlineData("shell", null, "idle")]
    public void AnIdleSessionIsOutOfReach(string status, string? waitingFor, string? expected)
    {
        Assert.Equal(expected, Send("hi", status: status, waitingFor: waitingFor));
        Assert.Equal(expected is null ? 1 : 0, _queue.Of(Id).Count);
    }

    [Fact]
    public void WithoutTheHookOrTheSessionItSaysSo()
    {
        Assert.Equal("hook", Send("hi", dir: Path.Combine(_dir, "elsewhere")));
        Assert.Equal("ended", Send("hi", id: "claude:gone-session"));
        Assert.Equal("ended", Send("hi", id: "codex:" + Id));
        Assert.Equal("text", Send(" \n "));
        Assert.Equal("text", Send(new string('x', SessionInstructions.MaxText + 1)));
        for (var i = 0; i < SessionInstructions.MaxQueued; i++) Assert.Null(Send("n" + i));
        Assert.Equal("full", Send("one more"));
    }

    [Fact]
    public async Task ACancelledOneAndOnesFromBeforeTheSwitchWentOffNeverGoOut()
    {
        Assert.Null(Send("a mistake"));
        var id = _queue.Of(Id)[0].Id;
        Assert.Null(AlfredRemoteApi.Instruct(On, Session, null, id, Source(), _queue, _approvals));
        Assert.Equal("gone", AlfredRemoteApi.Instruct(On, Session, null, id, Source(), _queue, _approvals));
        Assert.Null(await Hook(Config(true)));

        Assert.Null(Send("typed before"));
        Assert.Null(await Hook(Config(instructions: false)));
        AlfredRemoteApi.Session(new ClaudeConfig(), Session, null, Source(), _queue, _approvals); // the screen sees the switch off
        Assert.Null(await Hook(Config(true)));
    }

    [Fact]
    public async Task AnotherMachinesSessionNeverTakesIt()
    {
        Assert.Null(Send("here only"));
        Assert.Null(await Hook(Config(true), machine: new ClaudeRemoteMachine { Id = "m", Name = "nas" }));
        Assert.Single(_queue.Of(Id), i => i.State == "queued");
    }

    [Fact]
    public async Task AHookWhoseProcessIsGoneLeavesItQueued()
    {
        Assert.Null(Send("keep me"));
        using var gone = new CancellationTokenSource();
        gone.Cancel();
        Assert.Null(await Hook(Config(true), ct: gone.Token));
        Assert.Equal("queued", _queue.Of(Id)[0].State);

        // it went away while the answer was being written
        Assert.NotNull(_queue.Take(Id));
        var ctx = new DefaultHttpContext { RequestAborted = gone.Token };
        await new SessionInstructions.Answer(Results.Text("x"), _queue, Id).ExecuteAsync(ctx);
        Assert.Equal("queued", _queue.Of(Id)[0].State);

        Assert.NotNull(_queue.Take(Id));
        ctx = new DefaultHttpContext { RequestServices = new ServiceCollection().AddLogging().BuildServiceProvider() };
        await new SessionInstructions.Answer(Results.Text("x"), _queue, Id).ExecuteAsync(ctx);
        Assert.Equal("delivered", _queue.Of(Id)[0].State);
    }

    [Fact]
    public async Task ATurnThatWaitsWithAReplyCardTakesItAtOnce()
    {
        var hook = Hook(Config(instructions: true, reply: true));
        for (var i = 0; i < 100 && _approvals.Snapshot().Count == 0; i++) await Task.Delay(20);
        Assert.Single(_approvals.Snapshot());
        Assert.Null(Send("carry on", status: "idle")); // the turn is over, but its hook still waits
        Assert.Equal("carry on", Reason(await hook.WaitAsync(TimeSpan.FromSeconds(5))));
        Assert.Empty(_approvals.Snapshot());
    }

    [Fact]
    public void AnOldOneIsDroppedAndSaysSo()
    {
        var clock = new Clock();
        var queue = new SessionInstructions(clock);
        queue.Add(Id, "stale");
        clock.Now += TimeSpan.FromMilliseconds(SessionInstructions.KeepsMs + 1);
        Assert.Null(queue.Take(Id));
        Assert.Equal("expired", Assert.Single(queue.Of(Id)).State);
        clock.Now += TimeSpan.FromMilliseconds(SessionInstructions.KeepsMs + 1);
        Assert.Empty(queue.Of(Id));
    }

    [Fact]
    public void TheScreenIsToldWhereItStands()
    {
        JsonElement Told(ClaudeConfig c, string status, string id = Session) => JsonSerializer.SerializeToElement(
            AlfredRemoteApi.Session(c, id, null, Source(status), _queue, _approvals), JsonSerializerOptions.Web).GetProperty("instructions");
        Assert.Null(Send("next thing"));
        var busy = Told(On, "busy");
        Assert.Equal(JsonValueKind.Null, busy.GetProperty("blocked").ValueKind);
        Assert.Equal("next thing", busy.GetProperty("items")[0].GetProperty("text").GetString());
        Assert.Equal("idle", Told(On, "idle").GetProperty("blocked").GetString());
        Assert.True(Told(On, "idle").GetProperty("continues").GetBoolean());
        Assert.False(busy.GetProperty("continues").GetBoolean());
        Assert.False(Told(new ClaudeConfig(), "idle").GetProperty("continues").GetBoolean());
        Assert.False(Told(new ClaudeConfig(), "busy").GetProperty("on").GetBoolean());
        Assert.Equal(0, Told(On, "busy").GetProperty("items").GetArrayLength()); // turning it off dropped the queue
    }

    [Fact]
    public async Task TheTextIsNeverLogged()
    {
        Assert.Null(Send("secret plan: drop the staging database"));
        await Hook(Config(true));
        Assert.DoesNotContain(_log, l => l.Contains("secret plan"));
    }
}
