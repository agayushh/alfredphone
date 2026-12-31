using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using PhoneBox.Agent;
using Xunit;

[CollectionDefinition("Phone presence", DisableParallelization = true)]
public sealed class PhonePresenceCollection { }

/// <summary>
/// Only the phone, on a phone port with its key, says it is there and which app it runs: the local port takes the app's
/// headers from any process on this computer, and a phone that looks connected is sent the AI permission prompts.
/// Approval cards are decided from those ports only, too. The real gate on real loopback ports, as in
/// <see cref="BridgeGateTests"/>; run alone, since the presence and the app version are shared by the whole agent.
/// </summary>
[Collection("Phone presence")]
public sealed class PhonePresenceGateTests : IAsyncLifetime
{
    private const string UsbKey = "usb-key-0123456789abcdef0123456789abcdef";
    private const string WifiKey = "wifi-key-0123456789abcdef0123456789abcdef";

    private readonly string _root = Path.Combine(Path.GetTempPath(), "pb-presence-gate-" + Guid.NewGuid());
    private readonly ConfigStore _store;
    private readonly long _lastSeen = Interlocked.Read(ref ApprovalStore.PhoneLastSeen);
    private readonly string? _appVersion = UpdateService.AppVersion;
    private WebApplication? _app;
    private X509Certificate2? _cert;
    private HttpClient? _http;
    private int _local, _usbPort, _wifi;

    public PhonePresenceGateTests()
    {
        Directory.CreateDirectory(_root);
        var config = Path.Combine(_root, "config.json");
        File.WriteAllText(config, "{\"lan\":{\"enabled\":true,\"token\":\"" + WifiKey + "\"}}");
        _store = new ConfigStore(config);
        _events = new PushStore(NullLogger<PushStore>.Instance, Path.Combine(_root, "events.json"));
        _approvals = new ApprovalStore(_events, NullLogger<ApprovalStore>.Instance);
    }

    private readonly PushStore _events;
    private readonly AlfredNotices _notices = new();
    private readonly SessionInstructions _instructions = new();
    private readonly ApprovalStore _approvals;

    public async Task InitializeAsync()
    {
        _cert = Lan.Certificate(_root);
        for (var attempt = 0; ; attempt++)
        {
            (_local, _usbPort, _wifi) = (UsbLink.FreeLoopbackPort(), UsbLink.FreeLoopbackPort(), UsbLink.FreeLoopbackPort());
            if (_local == _usbPort || _local == _wifi || _usbPort == _wifi) continue;
            try { _app = await StartAsync(); break; }
            catch (IOException) when (attempt < 5) { /* another process took a port between picking and binding it */ }
        }
        var thumbprint = _cert.Thumbprint;
        _http = new HttpClient(new SocketsHttpHandler
        {
            UseProxy = false,
            SslOptions = { RemoteCertificateValidationCallback = (_, cert, _, _) => cert is not null && cert.GetCertHashString() == thumbprint },
        }) { Timeout = TimeSpan.FromSeconds(20) };
    }

    private async Task<WebApplication> StartAsync()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseKestrelHttpsConfiguration();
        builder.WebHost.ConfigureKestrel(k =>
        {
            k.Listen(IPAddress.Loopback, _local);
            k.Listen(IPAddress.Loopback, _usbPort, l => l.UseHttps(_cert!));
            k.Listen(IPAddress.Loopback, _wifi, l => l.UseHttps(_cert!));
        });
        builder.Services.AddSingleton(_approvals);
        builder.Services.AddSingleton(_events);
        builder.Services.AddSingleton(_notices);
        var app = builder.Build();
        var usb = new UsbLink(_usbPort, "pin");
        usb.SetKey("serial1", UsbKey);
        var gate = new RequestGate(_local, [$"http://127.0.0.1:{_local}"], usb, _wifi, _store, _ => false, NullLogger.Instance);
        app.UseRouting();
        app.Use(gate.InvokeAsync);
        app.MapGet("/api/state", (HttpContext ctx) => Results.Json(new { phone = RequestGate.FromPhone(ctx) }));
        ApprovalApi.Map(app, gate);
        AlfredRemoteApi.Map(app, _instructions, _approvals, _store.Get, _ => new(null, null, null));
        AlfredRemoteApi.MapAlerts(app, gate, app.Lifetime.ApplicationStopping);
        await app.StartAsync();
        return app;
    }

    public async Task DisposeAsync()
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, _lastSeen);
        UpdateService.AppVersion = _appVersion;
        _http?.Dispose();
        if (_app is not null) { await _app.StopAsync(); await _app.DisposeAsync(); }
        _cert?.Dispose();
        try { Directory.Delete(_root, true); } catch (IOException) { }
    }

    private async Task<(HttpStatusCode Status, string Body)> Get(string via, string device, string app = "9.9.9", bool ios = false, bool play = false)
    {
        var (url, key) = via switch
        {
            "local" => ($"http://127.0.0.1:{_local}/api/state", null),
            "usb" => ($"https://127.0.0.1:{_usbPort}/api/state", UsbKey),
            _ => ($"https://127.0.0.1:{_wifi}/api/state", WifiKey),
        };
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        if (key is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        req.Headers.Add("X-PhoneBox-App", app);
        req.Headers.Add("X-PhoneBox-Device", device);
        req.Headers.Add("X-PhoneBox-Model", ios ? "iOS 27.2 iPhone" : "Pixel 9");
        if (play) req.Headers.Add("X-PhoneBox-Store", "play");
        using var res = await _http!.SendAsync(req);
        return (res.StatusCode, await res.Content.ReadAsStringAsync());
    }

    private async Task<HttpResponseMessage> OpenAlerts(string via, CancellationToken ct)
    {
        var (url, key) = via switch
        {
            "local" => ($"http://127.0.0.1:{_local}", null),
            "usb" => ($"https://127.0.0.1:{_usbPort}", UsbKey),
            _ => ($"https://127.0.0.1:{_wifi}", WifiKey),
        };
        var req = new HttpRequestMessage(HttpMethod.Get, url + AlfredRemoteApi.AlertsPath);
        if (key is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        req.Headers.Add("X-PhoneBox-App", "9.9.9");
        req.Headers.Add("X-PhoneBox-Device", Device());
        return await _http!.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
    }

    [Theory]
    [InlineData("local", HttpStatusCode.Forbidden)]
    [InlineData("usb", HttpStatusCode.Conflict)] // let in, and told that the switch is off
    [InlineData("wifi", HttpStatusCode.Conflict)]
    public async Task OnlyThePairedPhoneSendsAnInstructionOrStartsASession(string via, HttpStatusCode expected)
    {
        Assert.Equal(expected, await Post(via, AlfredRemoteApi.InstructionPath + "?id=claude:0a1b2c3d&text=hi"));
        Assert.Equal(expected, await Post(via, AlfredRemoteApi.StartPath + "?account=claude&project=0a1b2c3d&text=hi"));
    }

    private async Task<HttpStatusCode> Post(string via, string pathAndQuery)
    {
        var (url, key) = via switch
        {
            "local" => ($"http://127.0.0.1:{_local}", null),
            "usb" => ($"https://127.0.0.1:{_usbPort}", UsbKey),
            _ => ($"https://127.0.0.1:{_wifi}", WifiKey),
        };
        using var req = new HttpRequestMessage(HttpMethod.Post, url + pathAndQuery);
        if (key is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        req.Headers.Add("X-PhoneBox-Panel", "1");
        req.Headers.Add("X-PhoneBox-Device", Device());
        using var res = await _http!.SendAsync(req);
        return res.StatusCode;
    }

    private static async Task<System.Text.Json.JsonElement> NextPrompts(StreamReader reader, CancellationToken ct, string name = "prompts")
    {
        var current = "";
        while (await reader.ReadLineAsync(ct) is { } line)
            if (line.StartsWith("event: ", StringComparison.Ordinal)) current = line[7..];
            else if (current == name && line.StartsWith("data: ", StringComparison.Ordinal)) return System.Text.Json.JsonDocument.Parse(line[6..]).RootElement.GetProperty("items").Clone();
        throw new IOException("the stream ended");
    }

    [Fact]
    public async Task TheBackgroundConnectionIsThePhonesOnly() =>
        Assert.Equal(HttpStatusCode.Forbidden, (await OpenAlerts("local", default)).StatusCode);

    [Theory]
    [InlineData("usb")]
    [InlineData("wifi")]
    public async Task ThroughItThePhoneGetsClaudeCodesPromptsAndNoOthers(string via)
    {
        var alerts = Interlocked.Read(ref ApprovalStore.AlertsLastSeen);
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, 0);
        Interlocked.Exchange(ref ApprovalStore.AlertsLastSeen, 0);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        try
        {
            using var res = await OpenAlerts(via, stop.Token);
            using var reader = new StreamReader(await res.Content.ReadAsStreamAsync(stop.Token));
            Assert.Equal(0, (await NextPrompts(reader, stop.Token)).GetArrayLength());
            // the panel is not there: only an agent that asks in its own window too is sent to the phone
            Assert.False(ApprovalStore.PhoneConnected);
            Assert.True(ApprovalStore.Reaches("Claude Code"));
            Assert.False(ApprovalStore.Reaches("Codex"));
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var asked = _approvals.AskAsync(new Approval("n1", "Claude Code", "secret-session", "app", "/work/app", "Run a command", "rm -rf build", null,
                now, now + 60_000, HighRisk: true), stop.Token);
            var card = Assert.Single((await NextPrompts(reader, stop.Token)).EnumerateArray().ToList());
            Assert.Equal("n1", card.GetProperty("id").GetString());
            Assert.True(card.GetProperty("highRisk").GetBoolean());
            Assert.DoesNotContain("secret-session", card.GetRawText());
            // a high-risk request is not allowed from a notification, whatever the app sends
            Assert.Equal(HttpStatusCode.NotFound, await Decide(via, "n1", "allow&via=notification"));
            Assert.Equal(HttpStatusCode.OK, await Decide(via, "n1", "deny&via=notification"));
            Assert.Equal("deny", await asked);
            Assert.Equal(0, (await NextPrompts(reader, stop.Token)).GetArrayLength());
        }
        finally { stop.Cancel(); Interlocked.Exchange(ref ApprovalStore.AlertsLastSeen, alerts); }
    }

    private static async Task<bool> NextWatch(StreamReader reader, CancellationToken ct)
    {
        while (await reader.ReadLineAsync(ct) is { } line)
            if (line.StartsWith("data: ", StringComparison.Ordinal) && System.Text.Json.JsonDocument.Parse(line[6..]).RootElement.TryGetProperty("watch", out var w)) return w.GetBoolean();
        throw new IOException("the stream ended");
    }

    [Fact]
    public async Task ANoticeGoesOutOnTheSameConnectionAndToAPhoneThatConnectsLater()
    {
        var alerts = Interlocked.Read(ref ApprovalStore.AlertsLastSeen);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        try
        {
            using var res = await OpenAlerts("wifi", stop.Token);
            using var reader = new StreamReader(await res.Content.ReadAsStreamAsync(stop.Token));
            Assert.Equal(0, (await NextPrompts(reader, stop.Token, "notices")).GetArrayLength());
            _notices.Add("noticeFinished", "s-1", "finished", "Claude finished · shop", "Done.");
            var told = Assert.Single((await NextPrompts(reader, stop.Token, "notices")).EnumerateArray().ToList());
            Assert.Equal("Claude finished · shop", told.GetProperty("title").GetString());
            // the switch for the computer's own state goes along: the app needs it when this computer is away
            _notices.Wanted = _ => false;
            Assert.False(await NextWatch(reader, stop.Token));
            using var later = await OpenAlerts("usb", stop.Token);
            using var second = new StreamReader(await later.Content.ReadAsStreamAsync(stop.Token));
            Assert.Equal(told.GetProperty("id").GetString(), Assert.Single((await NextPrompts(second, stop.Token, "notices")).EnumerateArray().ToList()).GetProperty("id").GetString());
        }
        finally { stop.Cancel(); Interlocked.Exchange(ref ApprovalStore.AlertsLastSeen, alerts); }
    }

    [Fact]
    public async Task ANotificationAllowsAnOrdinaryRequestAndAnswersNoQuestion()
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var plain = _approvals.AskAsync(new Approval("o1", "Claude Code", "s", "p", "/w", "Read a file", "a.txt", null, now, now + 60_000), stop.Token);
        var question = _approvals.AskAsync(new Approval("o2", "Claude Code", "s", "p", "/w", "Question", "Which?", null, now, now + 60_000, "question", Custom: true), stop.Token);
        Assert.False(_approvals.Decide("o1", "always", null, fromNotification: true));
        Assert.True(_approvals.Decide("o1", "allow", null, fromNotification: true));
        Assert.Equal("allow", await plain);
        Assert.False(_approvals.Decide("o2", "answer", "x", fromNotification: true));
        Assert.False(_approvals.Decide("o2", "skip", null, fromNotification: true));
        stop.Cancel();
        await question;
    }

    [Fact]
    public void ALongRequestSaysItIsCut()
    {
        var card = new Approval("a", "Claude Code", "s", "p", "/w", "Fetch", new string('x', 5000), null, 1, 2);
        var json = System.Text.Json.JsonDocument.Parse(AlfredRemoteApi.Alerts([card, card with { Source = "Codex" }])).RootElement;
        Assert.Equal(1, json.GetArrayLength());
        Assert.False(json[0].GetProperty("whole").GetBoolean());
        Assert.Equal(AlfredRemoteApi.MaxAlertDetail, json[0].GetProperty("detail").GetString()!.Length);
    }

    private static string Device() => "dev" + Guid.NewGuid().ToString("N")[..20];

    [Fact]
    public async Task TheLocalPortCannotSayThePhoneIsThere()
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, 0);
        UpdateService.AppVersion = "0.0.1";
        var device = Device();
        var (status, body) = await Get("local", device);
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Contains("\"phone\":false", body);
        Assert.Equal(0, Interlocked.Read(ref ApprovalStore.PhoneLastSeen));
        Assert.False(ApprovalStore.PhoneConnected);
        Assert.Equal("0.0.1", UpdateService.AppVersion);
        // a browser panel on this computer (/panel/?device=) still shows under its device, with no app version
        var seen = Assert.Single(PhoneRegistry.All(), p => p.Id == device);
        Assert.Equal("local", seen.Via);
        Assert.Null(seen.AppVersion);
    }

    [Theory]
    [InlineData("usb")]
    [InlineData("wifi")]
    public async Task ThePhoneWithItsKeyDoes(string via)
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, 0);
        UpdateService.AppVersion = "0.0.1";
        var device = Device();
        var (status, body) = await Get(via, device);
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Contains("\"phone\":true", body);
        Assert.True(ApprovalStore.PhoneConnected);
        Assert.Equal("9.9.9", UpdateService.AppVersion);
        Assert.Equal("9.9.9", Assert.Single(PhoneRegistry.All(), p => p.Id == device).AppVersion);
    }

    [Fact]
    public async Task TheIosAppIsThereButSetsNoAndroidVersion()
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, 0);
        UpdateService.AppVersion = "0.0.1";
        var (status, _) = await Get("usb", Device(), app: "0.1.0", ios: true);
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.True(ApprovalStore.PhoneConnected);
        Assert.Equal("0.0.1", UpdateService.AppVersion);
    }

    [Fact]
    public async Task AnAppFromGooglePlayReportsApartFromTheOthers()
    {
        UpdateService.AppVersion = "0.0.1";
        try
        {
            var (status, _) = await Get("wifi", Device(), app: "0.0.2", play: true);
            Assert.Equal(HttpStatusCode.OK, status);
            Assert.Equal("0.0.1", UpdateService.AppVersion);
            Assert.Equal("0.0.2", UpdateService.PlayAppVersion);
        }
        finally { UpdateService.PlayAppVersion = null; }
    }

    private async Task<HttpStatusCode> Decide(string via, string id, string decision = "allow")
    {
        var (url, key) = via switch
        {
            "local" => ($"http://127.0.0.1:{_local}", null),
            "usb" => ($"https://127.0.0.1:{_usbPort}", UsbKey),
            _ => ($"https://127.0.0.1:{_wifi}", WifiKey),
        };
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{url}/api/approvals/{id}?decision={decision}");
        if (key is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        req.Headers.Add("X-PhoneBox-App", "9.9.9");
        req.Headers.Add("X-PhoneBox-Device", Device());
        using var res = await _http!.SendAsync(req);
        return res.StatusCode;
    }

    private Task<string?> Ask(string id, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        return _approvals.AskAsync(new Approval(id, "test", "s", "p", "/work/p", "Bash", "rm -rf build", null, now, now + 60_000), ct);
    }

    [Fact]
    public async Task TheLocalPortCannotDecideACard()
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, long.MaxValue); // the phone is there
        using var abort = new CancellationTokenSource();
        var id = ApprovalStore.NewId();
        var pending = Ask(id, abort.Token);
        Assert.Single(_approvals.Snapshot());
        Assert.Equal(HttpStatusCode.Forbidden, await Decide("local", id));
        Assert.False(pending.IsCompleted);
        Assert.Single(_approvals.Snapshot(), a => a.Id == id); // still waiting for the phone
        abort.Cancel();
        Assert.Null(await pending);
    }

    [Theory]
    [InlineData("usb")]
    [InlineData("wifi")]
    public async Task ThePhoneDecidesACard(string via)
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, long.MaxValue);
        var id = ApprovalStore.NewId();
        var pending = Ask(id, CancellationToken.None);
        Assert.Equal(HttpStatusCode.OK, await Decide(via, id));
        Assert.Equal("allow", await pending.WaitAsync(TimeSpan.FromSeconds(5)));
        Assert.Empty(_approvals.Snapshot());
    }
}
