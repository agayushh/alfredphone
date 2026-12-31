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

    public const string InstructionPath = AlfredApi.Path + "/instruction";
    public const string StartPath = AlfredApi.Path + "/start";

    public static void Map(IEndpointRouteBuilder app, SessionInstructions instructions, ApprovalStore approvals, Func<AgentConfig> config,
        Func<string, AlfredSessionSource> source, SessionContinuer? continuer = null,
        Func<string?, IReadOnlyList<ClaudeProject>>? projects = null)
    {
        projects ??= dir => ClaudeProjects.Read(dir);
        continuer ??= new SessionContinuer();
        // asked by the screen while it is open, with the version it shows: an unchanged chat is not read or sent again
        app.MapGet(SessionPath, (string? id, string? have) => Results.Json(Session(config().Claude, id ?? "", have, source, instructions, approvals)));
        // from the paired phone only, never the local port: any program on this computer can reach that one, and this tells
        // Claude Code what to do. The phone's transport forwards no body, so the text travels in the query, which is not logged.
        app.MapPost(InstructionPath, async (HttpContext ctx, string? id, string? text, string? cancel) =>
        {
            if (!RequestGate.FromPhone(ctx)) return Results.StatusCode(StatusCodes.Status403Forbidden);
            var error = Instruct(config().Claude, id ?? "", text, cancel, source, instructions, approvals);
            if (error == "idle" && cancel is null && Continuable(id ?? "", source) is { } found && SessionInstructions.Clean(text) is { } clean)
            {
                var outcome = await continuer.ContinueAsync(Bare(id!), clean, found.ClaudeDir);
                return outcome.Error is null ? Results.Json(new { ok = true, continued = true, session = outcome.Session })
                    : Results.Json(new { error = outcome.Error }, statusCode: StatusCodes.Status409Conflict);
            }
            return error is null ? Results.Json(new { ok = true }) : Results.Json(new { error }, statusCode: StatusCodes.Status409Conflict);
        });
        // a new session: the phone picks from the folders Claude Code already trusts, by an id, and never sends a path. Both
        // from the phone only, as above; the list names folders of this computer.
        app.MapGet(StartPath, (HttpContext ctx, string? account) => !RequestGate.FromPhone(ctx) ? Results.StatusCode(StatusCodes.Status403Forbidden)
            : Startable(config().Claude, account, out var dir) is { } error ? Results.Json(new { error, projects = Array.Empty<ClaudeProject>() })
            : Results.Json(new { projects = projects(dir) }));
        app.MapPost(StartPath, async (HttpContext ctx, string? account, string? project, string? text) =>
        {
            if (!RequestGate.FromPhone(ctx)) return Results.StatusCode(StatusCodes.Status403Forbidden);
            IResult No(string reason) => Results.Json(new { error = reason }, statusCode: StatusCodes.Status409Conflict);
            if (Startable(config().Claude, account, out var dir) is { } error) return No(error);
            if (SessionInstructions.Clean(text) is not { } clean) return No("text");
            if (projects(dir).FirstOrDefault(p => p.Id == project) is not { } chosen) return No("project");
            var outcome = await continuer.StartAsync(chosen.Path, clean, dir);
            return outcome.Error is { } failed ? No(failed) : Results.Json(new { ok = true, session = outcome.Session });
        });
    }

    /// <summary>
    /// Why no session can be started on an account, or null, and its folder when that is not ~/.claude. Without the hooks
    /// nobody away from the computer could answer what the session asks.
    /// </summary>
    internal static string? Startable(ClaudeConfig c, string? account, out string? claudeDir)
    {
        claudeDir = null;
        if (!c.Instructions) return "off";
        if (account != AlfredAccounts.DefaultId)
        {
            if (c.ExtraCredentialDirs.FirstOrDefault(d => d is not null && d.Label.Length > 0 && "claude@" + d.Label == account) is not { } extra) return "account";
            claudeDir = extra.FullPath();
        }
        return ClaudeHook.Installed(claudeDir is null ? ClaudeHook.SettingsPath : System.IO.Path.Combine(claudeDir, "settings.json")) ? null : "hook";
    }

    internal static object Session(ClaudeConfig c, string id, string? have, Func<string, AlfredSessionSource> source,
        SessionInstructions? instructions = null, ApprovalStore? approvals = null)
    {
        // only a Claude Code session the monitor sees running, so an id cannot open some other chat file
        var found = Find(id, source);
        if (!c.Instructions) instructions?.Clear();
        var queue = instructions?.Of(Bare(id)) ?? [];
        if (found.Session is not { } s) return new { found = false, instructions = new { on = c.Instructions, items = queue } };
        var live = s.Status != "idle";
        var blocked = c.Instructions ? Blocked(s, found, approvals) : null;
        var file = c.ShareConversation ? ClaudeTranscript.FindFile(Bare(id), found.Home, found.ClaudeDir) : null;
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
            instructions = new { on = c.Instructions, blocked, continues = blocked == "idle" && Continuable(id, source) is not null, items = queue },
        };
    }

    private static string Bare(string id) => id.StartsWith("claude:", StringComparison.Ordinal) ? id["claude:".Length..] : "";

    private static AlfredSessionSource Find(string id, Func<string, AlfredSessionSource> source) =>
        Bare(id).Length > 0 && source(id) is { Session.Tool: "claude" } found ? found : new(null, null, null);

    /// <summary>A session <see cref="SessionContinuer"/> can continue: one of this computer itself, not of a WSL distro.</summary>
    private static AlfredSessionSource? Continuable(string id, Func<string, AlfredSessionSource> source) =>
        Find(id, source) is { Session: not null, Home: null } found ? found : null;

    /// <summary>The reply card of a session whose turn has just ended: it waits in the Stop hook, so it can still be told more.</summary>
    private static Approval? ReplyCard(ApprovalStore? approvals, string session) => approvals?.Snapshot()
        .FirstOrDefault(a => a.Source == "Claude Code" && a.Reply && a.MachineId is null && a.Session == session);

    /// <summary>
    /// Why an instruction could not reach this session: "hook" (Claude Code's hooks are not installed for its account) or
    /// "idle" (no turn is running, so none will end); null when it can.
    /// </summary>
    private static string? Blocked(AgentSession s, AlfredSessionSource found, ApprovalStore? approvals)
    {
        var dir = found.ClaudeDir ?? (found.Home is { } home ? System.IO.Path.Combine(home, ".claude") : System.IO.Path.GetDirectoryName(ClaudeHook.SettingsPath)!);
        if (!ClaudeHook.Installed(System.IO.Path.Combine(dir, "settings.json"))) return "hook";
        // a dialog open in the terminal (a menu, a picker) says nothing about a turn
        var inTurn = s.Status == "busy" || (s.Status == "waiting" && s.WaitingFor != "dialog open");
        return inTurn || ReplyCard(approvals, Bare(s.Id)) is not null ? null : "idle";
    }

    /// <summary>Queues a text for a session, or takes one back; the reason it could not, or null.</summary>
    internal static string? Instruct(ClaudeConfig c, string id, string? text, string? cancel, Func<string, AlfredSessionSource> source,
        SessionInstructions instructions, ApprovalStore approvals)
    {
        if (!c.Instructions) return "off";
        if (cancel is not null) return instructions.Cancel(Bare(id), cancel) ? null : "gone";
        var found = Find(id, source);
        if (found.Session is not { } s) return "ended";
        if (Blocked(s, found, approvals) is { } reason) return reason;
        if (SessionInstructions.Clean(text) is not { } clean) return "text";
        if (!instructions.Add(Bare(id), clean)) return "full";
        // the turn already ended and its hook waits for a reply: the card makes way, and the hook looks at the queue again
        if (ReplyCard(approvals, Bare(id)) is { } card) approvals.WithdrawById(card.Id, "Claude Code");
        return null;
    }

    /// <summary>A silent connection is written to this often, so either end notices one that died. Each beat wakes the
    /// phone's radio, so they are rare; the app gives up on a connection silent for two and a half of them.</summary>
    internal const int AlertsBeatMs = 60_000;
    /// <summary>A notification shows this much of a request; a longer one says so and is read in the app.</summary>
    internal const int MaxAlertDetail = 600;

    /// <summary>
    /// <c>GET /api/alfred/alerts</c>: the waiting prompts for the app's notifications while its panel is not in front. One
    /// connection that says nothing until the list, or that of the <see cref="AlfredNotices"/>, changes. Only with the phone's key, asked again while it is open.
    /// </summary>
    internal static void MapAlerts(IEndpointRouteBuilder app, RequestGate gate, CancellationToken stopping) =>
        app.MapGet(AlertsPath, async (HttpContext ctx, ApprovalStore approvals, PushStore events, AlfredNotices notices) =>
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
                string? sent = null, told = null;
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
                    // "watch": the app says it when this computer cannot be reached, and has to know beforehand
                    var news = $"\"watch\":{(notices.Wanted(AlfredHealth.Pref) ? "true" : "false")},\"items\":{JsonSerializer.Serialize(notices.Snapshot(), JsonSerializerOptions.Web)}";
                    if (news != told)
                    {
                        await ctx.Response.WriteAsync($"event: notices\ndata: {{\"now\":{approvals.AgentNow()},{news}}}\n\n", ct);
                        (told, beat) = (news, now + AlertsBeatMs);
                    }
                    if (now >= beat)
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
