using System.Text.Json;

namespace PhoneBox.Agent;

/// <summary>What the session screen needs to find one session: its row now, and where its Claude folder is.</summary>
public sealed record AlfredSessionSource(AgentSession? Session, string? Home, string? ClaudeDir);

/// <summary>
/// Alfred's session screen: one Claude Code session's messages, steps and, with their own switch on, command results.
/// Each path is on the Wi-Fi allow-list by its exact name (<see cref="Lan.AllowedOverLan"/>); a paired browser gets none
/// of them (<see cref="BrowserPanel.AllowedForBrowser(PathString)"/>).
/// </summary>
public static class AlfredRemoteApi
{
    public const string SessionPath = AlfredApi.Path + "/session";
    public const string AlertsPath = AlfredApi.Path + "/alerts";

    public static void Map(IEndpointRouteBuilder app, Func<AgentConfig> config, Func<string, AlfredSessionSource> source)
    {
        // asked by the screen while it is open, with the version it shows: an unchanged chat is not read or sent again
        app.MapGet(SessionPath, (string? id, string? have) => Results.Json(Session(config().Claude, id ?? "", have, source)));
    }

    internal static object Session(ClaudeConfig c, string id, string? have, Func<string, AlfredSessionSource> source)
    {
        // only a Claude Code session the monitor sees running, so an id cannot open some other chat file
        var found = id.StartsWith("claude:", StringComparison.Ordinal) ? source(id) : new(null, null, null);
        if (found.Session is not { Tool: "claude" } s) return new { found = false };
        var live = s.Status != "idle";
        var file = c.ShareConversation ? ClaudeTranscript.FindFile(id["claude:".Length..], found.Home, found.ClaudeDir) : null;
        // the version first: a line written meanwhile then shows up as a change at the next request, never as nothing
        var version = ClaudeTranscript.TimelineVersion(file, c.ShareResults, live);
        var unchanged = version is not null && version == have;
        return new
        {
            found = true,
            status = s.Status, waitingFor = s.WaitingFor, activity = s.Activity,
            enabled = c.ShareConversation,
            results = c.ShareConversation && c.ShareResults,
            version, unchanged,
            items = unchanged || file is null ? null : ClaudeTranscript.ReadTimeline(file, c.ShareResults, live),
        };
    }

    /// <summary>A silent connection is written to this often, so either end notices one that died. Each beat wakes the
    /// phone's radio, so they are rare; the app gives up on a connection silent for two and a half of them.</summary>
    internal const int AlertsBeatMs = 60_000;
    /// <summary>A notification shows this much of a request; a longer one says so and is read in the app.</summary>
    internal const int MaxAlertDetail = 600;

    /// <summary>
    /// <c>GET /api/alfred/alerts</c>: the waiting prompts for the app's notifications while its panel is not in front. One
    /// connection that says nothing until the list changes. Only with the phone's key, asked again while it is open.
    /// </summary>
    internal static void MapAlerts(IEndpointRouteBuilder app, RequestGate gate, CancellationToken stopping) =>
        app.MapGet(AlertsPath, async (HttpContext ctx, ApprovalStore approvals, PushStore events) =>
        {
            var (port, https, method, path, origin, key, device) = (ctx.Connection.LocalPort, ctx.Request.IsHttps, ctx.Request.Method,
                ctx.Request.Path, ctx.Request.Headers.Origin.ToString(), ctx.Request.Headers.Authorization.ToString(),
                ctx.Request.Headers["X-PhoneBox-Device"].ToString());
            bool Allowed() => gate.PhoneAllowed(port, https, method, path, origin, key, device);
            if (!RequestGate.FromPhone(ctx) || !Allowed()) { ctx.Response.StatusCode = StatusCodes.Status403Forbidden; return; }
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted, stopping);
            var ct = cts.Token;
            ctx.Response.ContentType = "text/event-stream";
            ctx.Response.Headers["X-Accel-Buffering"] = "no";
            using var wake = new SemaphoreSlim(0);
            void OnEmit() { try { wake.Release(); } catch (ObjectDisposedException) { } }
            // a Disconnect or a new key ends a stream that is waiting in a write, as in /api/stream
            void OnPoke() { if (!Allowed()) try { cts.Cancel(); } catch (ObjectDisposedException) { } }
            events.Emitted += OnEmit;
            StateSignal.Changed += OnPoke;
            try
            {
                string? sent = null;
                var beat = 0L;
                while (!ct.IsCancellationRequested && Allowed())
                {
                    Interlocked.Exchange(ref ApprovalStore.AlertsLastSeen, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    var items = Alerts(approvals.Snapshot());
                    var now = Environment.TickCount64;
                    if (items != sent)
                    {
                        await ctx.Response.WriteAsync($"event: prompts\ndata: {{\"now\":{approvals.AgentNow()},\"items\":{items}}}\n\n", ct);
                        (sent, beat) = (items, now + AlertsBeatMs);
                    }
                    else if (now >= beat)
                    {
                        await ctx.Response.WriteAsync(BridgeApi.PingFrame, ct);
                        beat = now + AlertsBeatMs;
                    }
                    await ctx.Response.Body.FlushAsync(ct);
                    await wake.WaitAsync(TimeSpan.FromSeconds(1), ct); // nothing is sent for it: this end only says the phone is there
                }
            }
            catch (OperationCanceledException) { }
            catch (IOException) { } // the phone went away in the middle of a write
            finally
            {
                events.Emitted -= OnEmit;
                StateSignal.Changed -= OnPoke;
            }
        });

    /// <summary>What a notification needs of each waiting card, as JSON. Never a question's choices or a session's id.</summary>
    internal static string Alerts(IReadOnlyList<Approval> cards) => JsonSerializer.Serialize(cards
        .Where(a => a.Source == "Claude Code").Select(a => new
        {
            id = a.Id, kind = a.Kind, reply = a.Reply, project = a.Project, machine = a.Machine, tool = a.Tool, highRisk = a.HighRisk,
            detail = a.Detail.Length > MaxAlertDetail ? a.Detail[..MaxAlertDetail] : a.Detail,
            whole = a.Detail.Length <= MaxAlertDetail,
            expiresAt = a.ExpiresAt,
        }), JsonSerializerOptions.Web);
}
