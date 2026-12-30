using System.Text.Json;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

/// <summary>
/// A Claude Code cloud session the owner added by its link. <paramref name="Repo"/> with <paramref name="Branch"/> or
/// <paramref name="Pr"/> is where its work went, when the owner said so.
/// </summary>
public sealed record CloudSession(string Id, string Label, string? Repo = null, string? Branch = null, int? Pr = null);

/// <param name="State">open · draft · merged · closed for a pull request; pushed for a branch without one; none: nothing found; error.</param>
public sealed record CloudWork(string State, string? Repo = null, int? Number = null, string? Title = null, string? Branch = null,
    string? Ci = null, long? Updated = null);

/// <summary>
/// The Cloud section. Claude Code documents no way for a local program to list cloud sessions or to read their status or
/// output (`claude agents --json` lists this computer's sessions, `claude -p … --cloud ID` only sends, `--teleport` is a picker
/// for a person), so this knows only what the owner added, and what GitHub says about the branch or pull request.
/// Without either, the pull request is looked for by the session link that Claude Code puts in its description
/// (the attribution.sessionUrl setting, on by default).
/// </summary>
public sealed partial class CloudSessions(AlfredStore store, Func<string[], CancellationToken, Task<string>> gitHubApi, TimeProvider? clock = null)
{
    internal const long FreshMs = 3 * 60_000;
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly Dictionary<string, (CloudSession Of, CloudWork Work, long At)> _work = new(StringComparer.Ordinal);
    private Task _reading = Task.CompletedTask;

    [GeneratedRegex(@"^(?:https://claude\.ai/code/)?(?:session|cse)_([A-Za-z0-9]{6,64})(?:[/?#]\S*)?$")]
    private static partial Regex Link();
    private const string RepoName = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}";
    [GeneratedRegex(@"^(?:https://github\.com/)?(" + RepoName + @")(?:/pull/|#)([1-9][0-9]{0,8})(?:[/?#]\S*)?$")]
    private static partial Regex PullLink();
    [GeneratedRegex(@"^(?:https://github\.com/)?(" + RepoName + @")(?:/tree/|\s+)([^\s~^:?*\[\\]{1,200})$")]
    private static partial Regex BranchLink();

    /// <summary>A session's id from its claude.ai/code link (or the id alone), or null. The two prefixes name the same session.</summary>
    internal static string? SessionId(string? link) => Link().Match(link?.Trim() ?? "") is { Success: true } m ? "session_" + m.Groups[1].Value : null;

    /// <summary>What the owner typed as the session's work: a pull request or branch link, "owner/repo#12" or "owner/repo branch".
    /// Empty is allowed and says nothing; null is not understood.</summary>
    internal static (string? Repo, string? Branch, int? Pr)? Work(string? text)
    {
        text = text?.Trim() ?? "";
        if (text.Length == 0) return (null, null, null);
        if (PullLink().Match(text) is { Success: true } pull) return (pull.Groups[1].Value, null, int.Parse(pull.Groups[2].Value));
        return BranchLink().Match(text) is { Success: true } branch ? (branch.Groups[1].Value, branch.Groups[2].Value, null) : null;
    }

    /// <summary>Adds a session, or replaces the one with the same link; the reason it could not, or null.</summary>
    public string? Add(string? link, string? label, string? work)
    {
        if (SessionId(link) is not { } id) return "link";
        if (Work(work) is not { } w) return "work";
        var name = AlfredStore.CleanText(label);
        return store.AddCloud(new(id, name is null ? "Cloud session" : name.Length > 80 ? name[..80] : name, w.Repo, w.Branch, w.Pr)) ? null : "full";
    }

    public bool Remove(string? id) => store.RemoveCloud(id);

    /// <summary>The sessions with what is known of their work now; a reading that has aged is renewed in the background.</summary>
    public IReadOnlyList<object> List(CancellationToken stopping)
    {
        var sessions = store.Cloud;
        lock (_work)
        {
            foreach (var gone in _work.Keys.Except(sessions.Select(s => s.Id)).ToList()) _work.Remove(gone);
            var now = _clock.GetUtcNow().ToUnixTimeMilliseconds();
            var due = sessions.Where(s => !_work.TryGetValue(s.Id, out var w) || w.Of != s || now - w.At >= FreshMs).ToList();
            if (due.Count > 0 && _reading.IsCompleted) _reading = Task.Run(() => ReadAsync(due, stopping), CancellationToken.None);
            return sessions.Select(s => (object)new
            {
                id = s.Id, label = s.Label,
                work = _work.TryGetValue(s.Id, out var w) && w.Of == s ? w.Work : null, // null: not read yet
            }).ToList();
        }
    }

    internal Task Reading { get { lock (_work) return _reading; } }

    private async Task ReadAsync(List<CloudSession> due, CancellationToken stopping)
    {
        foreach (var s in due)
        {
            CloudWork work;
            try { work = await ReadAsync(s, stopping); }
            catch (OperationCanceledException) when (stopping.IsCancellationRequested) { return; }
            // gh is missing, signed out or offline, or the answer was not understood: said on the row, never the output
            catch (Exception) { work = new("error"); }
            lock (_work) _work[s.Id] = (s, work, _clock.GetUtcNow().ToUnixTimeMilliseconds());
        }
    }

    private const string PullFields = "number title state isDraft updatedAt headRefName repository{nameWithOwner} commits(last:1){nodes{commit{statusCheckRollup{state}}}}";
    private const string PullQuery = "query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){" + PullFields + "}}}";
    private const string BranchQuery = "query($o:String!,$n:String!,$b:String!,$r:String!){repository(owner:$o,name:$n){"
        + "pullRequests(headRefName:$b,first:1,orderBy:{field:CREATED_AT,direction:DESC}){nodes{" + PullFields + "}}"
        + "ref(qualifiedName:$r){target{... on Commit{messageHeadline committedDate statusCheckRollup{state}}}}}}";
    private const string SearchQuery = "query($q:String!){search(query:$q,type:ISSUE,first:1){nodes{... on PullRequest{" + PullFields + "}}}}";

    private async Task<CloudWork> ReadAsync(CloudSession s, CancellationToken ct)
    {
        // every value travels as a GraphQL variable: nothing the owner typed becomes part of a query (-f never reads a file, unlike -F)
        async Task<JsonElement> Ask(params string[] args)
        {
            using var doc = JsonDocument.Parse(await gitHubApi(["graphql", .. args], ct));
            return doc.RootElement.GetProperty("data").Clone();
        }
        if (s.Repo is null)
        {
            var found = await Ask("-f", "query=" + SearchQuery, "-f", $"q=\"{s.Id}\" in:body is:pr sort:updated");
            return Pull(First(found, "search")) ?? new("none");
        }
        var (owner, name) = (s.Repo[..s.Repo.IndexOf('/')], s.Repo[(s.Repo.IndexOf('/') + 1)..]);
        if (s.Pr is { } number)
            return Pull((await Ask("-f", "query=" + PullQuery, "-f", "o=" + owner, "-f", "n=" + name, "-F", "p=" + number)).GetProperty("repository").GetProperty("pullRequest")) ?? new("none");
        var repo = (await Ask("-f", "query=" + BranchQuery, "-f", "o=" + owner, "-f", "n=" + name, "-f", "b=" + s.Branch, "-f", "r=refs/heads/" + s.Branch)).GetProperty("repository");
        if (Pull(First(repo, "pullRequests")) is { } pull) return pull;
        if (repo.GetProperty("ref") is not { ValueKind: JsonValueKind.Object } branch) return new("none", s.Repo, Branch: s.Branch);
        var commit = branch.GetProperty("target");
        return new("pushed", s.Repo, null, Str(commit, "messageHeadline"), s.Branch, Rollup(commit), Millis(Str(commit, "committedDate")));
    }

    private static JsonElement First(JsonElement parent, string list) =>
        parent.GetProperty(list).GetProperty("nodes") is { ValueKind: JsonValueKind.Array } nodes && nodes.GetArrayLength() > 0 ? nodes[0] : default;

    private static CloudWork? Pull(JsonElement p)
    {
        if (p.ValueKind != JsonValueKind.Object || !p.TryGetProperty("number", out var number)) return null;
        var commit = First(p, "commits");
        var state = Str(p, "state") switch { "MERGED" => "merged", "CLOSED" => "closed", _ => p.GetProperty("isDraft").GetBoolean() ? "draft" : "open" };
        return new(state, Str(p.GetProperty("repository"), "nameWithOwner"), number.GetInt32(), Str(p, "title"), Str(p, "headRefName"),
            commit.ValueKind == JsonValueKind.Object ? Rollup(commit.GetProperty("commit")) : null, Millis(Str(p, "updatedAt")));
    }

    private static string? Rollup(JsonElement commit) =>
        commit.TryGetProperty("statusCheckRollup", out var r) && r.ValueKind == JsonValueKind.Object ? Str(r, "state") : null;
    private static long? Millis(string? iso) => DateTimeOffset.TryParse(iso, System.Globalization.CultureInfo.InvariantCulture, out var t) ? t.ToUnixTimeMilliseconds() : null;
    private static string? Str(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    public const string Path = AlfredApi.Path + "/cloud";

    public static void Map(IEndpointRouteBuilder app, int localPort, CloudSessions cloud, CancellationToken stopping)
    {
        app.MapGet(Path, () => Results.Json(new { sessions = cloud.List(stopping) }));
        app.MapPost(Path, (HttpContext ctx, string? op, string? id, string? link, string? label, string? work) =>
        {
            // as the to-do list: on the local port another site's page cannot add the header without a preflight
            if (ctx.Connection.LocalPort == localPort && !ctx.Request.Headers.ContainsKey("X-PhoneBox-Panel")) return Results.StatusCode(StatusCodes.Status403Forbidden);
            var error = op switch { "add" => cloud.Add(link, label, work), "remove" => cloud.Remove(id) ? null : "gone", _ => "op" };
            return error is null ? Results.Json(new { sessions = cloud.List(stopping) }) : Results.Json(new { error }, statusCode: StatusCodes.Status400BadRequest);
        });
    }
}
