using System.Collections.Concurrent;
using System.Text.Json;

namespace PhoneBox.Agent;

/// <param name="Id">New for every notice, so the phone shows each one once.</param>
/// <param name="Key">What it is about: a newer notice with the same key takes its place.</param>
/// <param name="Kind">finished | failed | health</param>
public sealed record AlfredNotice(string Id, string Key, string Kind, string Title, string Text, long At);

/// <summary>
/// Things the phone is told once while its panel is not in front, over the connection for prompts
/// (<see cref="AlfredRemoteApi.AlertsPath"/>). In memory only, a few of them, for half a day: a phone that was out of reach still
/// gets what it missed.
/// </summary>
public sealed class AlfredNotices
{
    internal const int Max = 20;
    internal const long KeepsMs = 12 * 3600_000L;
    /// <summary>A turn shorter than this is not worth a notification: whoever asked is still there.</summary>
    internal const long LongTurnMs = 60_000;
    internal const int MaxText = 300;
    private const int MaxTurns = 500;

    private readonly Lock _lock = new();
    private readonly List<AlfredNotice> _items = [];
    private readonly ConcurrentDictionary<string, long> _turns = new(StringComparer.Ordinal); // session -> when its turn began

    internal Func<long> Now { get; init; } = () => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    /// <summary>Whether the owner wants a kind of notice, by its preference's name (<see cref="AlfredPrefs"/>).</summary>
    public Func<string, bool> Wanted { get; set; } = _ => true;

    public void Add(string pref, string key, string kind, string title, string text)
    {
        if (!Wanted(pref)) return;
        lock (_lock)
        {
            _items.RemoveAll(n => n.Key == key);
            _items.Add(new AlfredNotice(ApprovalStore.NewId(), key, kind, title, Short(text), Now()));
            if (_items.Count > Max) _items.RemoveAt(0);
        }
    }

    public IReadOnlyList<AlfredNotice> Snapshot()
    {
        lock (_lock)
        {
            var from = Now() - KeepsMs;
            _items.RemoveAll(n => n.At < from);
            return _items.ToArray();
        }
    }

    internal static string Short(string text)
    {
        var s = string.Join('\n', text.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0));
        if (s.Length <= MaxText) return s;
        var end = char.IsHighSurrogate(s[MaxText - 1]) ? MaxText - 1 : MaxText;
        return s[..end] + "…";
    }

    // ---------------------------------------------------------------- the end of a Claude Code turn

    /// <summary>What Claude Code's hooks of this computer report, but the end of a turn: that one is <see cref="Finished"/>.</summary>
    public void Heard(JsonElement input, SessionMonitor? sessions)
    {
        if (Text(input, "session_id") is not { Length: > 0 } session) return;
        switch (Text(input, "hook_event_name"))
        {
            case "UserPromptSubmit":
                if (_turns.Count >= MaxTurns) _turns.Clear();
                _turns[session] = Now();
                break;
            case "StopFailure":
                _turns[session] = Now();
                Add("noticeFinished", Key(session), "failed", "Claude stopped · " + Project(input, session, sessions), Text(input, "error") switch
                {
                    "rate_limit" => "This account has reached its limit.",
                    "authentication_failed" or "oauth_org_not_allowed" => "This account is signed out. Sign in on the computer.",
                    "billing_error" or "account_on_hold" => "There is a problem with this account’s billing.",
                    "server_error" => "Claude’s servers had a problem.",
                    _ => "An error ended the turn.",
                });
                break;
        }
    }

    /// <summary>
    /// A turn ended and nothing was waiting to go in. Told only after a long one, and not while helpers Claude started are
    /// still at work: it goes on by itself when they are done. Claude's words only with "Show the conversation on the phone".
    /// </summary>
    public void Finished(JsonElement input, ClaudeConfig c, SessionMonitor? sessions)
    {
        if (Text(input, "session_id") is not { Length: > 0 } session || c.ReplyOnStop) return; // its card says so already
        if (Helpers(input)) return;
        var now = Now();
        // a turn that began before this program did counts as a long one
        var took = _turns.TryGetValue(session, out var began) ? now - began : LongTurnMs;
        _turns[session] = now; // work that wakes the session later begins here
        if (took < LongTurnMs) return;
        var last = c.ShareConversation ? Text(input, "last_assistant_message") : null;
        Add("noticeFinished", Key(session), "finished", "Claude finished · " + Project(input, session, sessions),
            string.IsNullOrWhiteSpace(last) ? "Open Alfred to see the session." : last);
    }

    /// <summary>A command left running, such as a server, does not count: it may never end.</summary>
    private static bool Helpers(JsonElement input) =>
        input.TryGetProperty("background_tasks", out var tasks) && tasks.ValueKind == JsonValueKind.Array
        && tasks.EnumerateArray().Any(t => Text(t, "type") is "subagent" or "workflow" or "teammate");

    /// <summary>The phone needs to tell sessions apart, not their ids.</summary>
    private static string Key(string session) => "s-" + ClaudeProjects.Id(session);

    private static string Project(JsonElement input, string session, SessionMonitor? sessions)
    {
        var name = sessions?.Snapshot().FirstOrDefault(s => s.Id == "claude:" + session)?.Project;
        if (string.IsNullOrWhiteSpace(name)) name = ClaudeHook.ProjectName((Text(input, "cwd") ?? "").Trim());
        return string.IsNullOrWhiteSpace(name) ? "Claude Code" : name;
    }

    private static string? Text(JsonElement o, string name) =>
        o.ValueKind == JsonValueKind.Object && o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}
