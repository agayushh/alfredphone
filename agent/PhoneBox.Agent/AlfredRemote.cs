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
}
