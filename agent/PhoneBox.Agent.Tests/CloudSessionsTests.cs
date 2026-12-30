using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

/// <summary>Cloud sessions added by link, and what GitHub says about the branch or pull request they pushed.</summary>
public sealed class CloudSessionsTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("alfred-cloud-").FullName;
    private readonly List<string[]> _asked = [];
    private string _answer = "{}";
    public void Dispose() => Directory.Delete(_dir, true);

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now = DateTimeOffset.UnixEpoch.AddDays(1);
        public override DateTimeOffset GetUtcNow() => Now;
    }
    private readonly Clock _clock = new();

    private CloudSessions Cloud(AlfredStore? store = null) => new(store ?? new AlfredStore(_dir), (args, _) =>
    {
        _asked.Add(args);
        return _answer == "fail" ? throw new IOException("secret gh output") : Task.FromResult(_answer);
    }, _clock);

    private static async Task<JsonElement> Read(CloudSessions cloud)
    {
        cloud.List(CancellationToken.None);
        await cloud.Reading;
        return JsonSerializer.SerializeToElement(cloud.List(CancellationToken.None), JsonSerializerOptions.Web);
    }

    private const string Pull = """
        {"number":12,"title":"Add limits","state":"OPEN","isDraft":false,"updatedAt":"2026-11-19T08:00:00Z","headRefName":"claude/limits",
         "repository":{"nameWithOwner":"acme/app"},"commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"SUCCESS"}}}]}}
        """;

    [Theory]
    [InlineData("https://claude.ai/code/session_01AbCdEf", "session_01AbCdEf")]
    [InlineData("  https://claude.ai/code/session_01AbCdEf?tab=diff ", "session_01AbCdEf")]
    [InlineData("cse_01AbCdEf", "session_01AbCdEf")] // the same session under its other prefix
    [InlineData("https://claude.ai/code", null)]
    [InlineData("https://claude.ai.evil.example/code/session_01AbCdEf", null)]
    [InlineData("http://claude.ai/code/session_01AbCdEf", null)]
    [InlineData("https://claude.ai/code/session_01/../../logout", null)]
    [InlineData("javascript:alert(1)", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void OnlyACloudSessionsLinkIsTaken(string? link, string? id) => Assert.Equal(id, CloudSessions.SessionId(link));

    [Theory]
    [InlineData("https://github.com/acme/app/pull/12", "acme/app", null, 12)]
    [InlineData("https://github.com/acme/app/pull/12/files", "acme/app", null, 12)]
    [InlineData("acme/app#12", "acme/app", null, 12)]
    [InlineData("https://github.com/acme/app/tree/claude/fix-it", "acme/app", "claude/fix-it", null)]
    [InlineData("acme/app claude/fix-it", "acme/app", "claude/fix-it", null)]
    [InlineData("", null, null, null)]
    public void ItsWorkIsABranchOrAPullRequest(string text, string? repo, string? branch, int? pr) =>
        Assert.Equal((repo, branch, pr), CloudSessions.Work(text));

    [Theory]
    [InlineData("acme")]
    [InlineData("https://gitlab.com/acme/app/pull/12")]
    [InlineData("acme/app two words")]
    [InlineData("acme/app a:b")]
    public void AnythingElseIsRefused(string text)
    {
        Assert.Null(CloudSessions.Work(text));
        Assert.Equal("work", Cloud().Add("session_01AbCdEf", "x", text));
    }

    [Fact]
    public void TheListIsKeptAndAnAddedLinkIsNotDoubled()
    {
        var store = new AlfredStore(_dir);
        store.Add("a to-do");
        var cloud = Cloud(store);
        Assert.Equal("link", cloud.Add("nonsense", "x", ""));
        Assert.Null(cloud.Add("session_01AbCdEf", " Nightly\nreview ", "acme/app#12"));
        Assert.Null(cloud.Add("https://claude.ai/code/cse_01AbCdEf", "Renamed", "acme/app claude/x"));
        Assert.Null(cloud.Add("session_02AbCdEf", "", null));
        var again = new AlfredStore(_dir);
        Assert.Equal([new("session_01AbCdEf", "Renamed", "acme/app", "claude/x"), new("session_02AbCdEf", "Cloud session")], again.Cloud);
        Assert.Single(again.Todos);
        Assert.True(again.RemoveCloud("session_01AbCdEf"));
        Assert.False(again.RemoveCloud("session_01AbCdEf"));
        for (var i = 1; i < AlfredStore.MaxCloud; i++) Assert.True(again.AddCloud(new("session_x" + i, "x")));
        Assert.False(again.AddCloud(new("session_one_more", "x")));
    }

    [Fact]
    public void AnEditedFileCannotSmuggleInAnotherLink()
    {
        File.WriteAllText(Path.Combine(_dir, AlfredStore.FileName), """
            {"todos":[],"prefs":{},"cloud":[{"id":"https://evil.example/x","label":"a"},{"id":"session_01AbCdEf","label":"b","repo":"../../x","pr":1},5]}
            """);
        Assert.Equal([new CloudSession("session_01AbCdEf", "b")], new AlfredStore(_dir).Cloud);
    }

    [Fact]
    public async Task WithoutABranchThePullRequestIsFoundByTheSessionsLink()
    {
        var cloud = Cloud();
        cloud.Add("session_01AbCdEf", "Nightly", "");
        _answer = """{"data":{"search":{"nodes":[""" + Pull + "]}}}";
        var work = (await Read(cloud))[0].GetProperty("work");
        Assert.Contains("q=\"session_01AbCdEf\" in:body is:pr sort:updated", Assert.Single(_asked));
        Assert.Equal(("open", "acme/app", 12, "SUCCESS"), (work.GetProperty("state").GetString(), work.GetProperty("repo").GetString(),
            work.GetProperty("number").GetInt32(), work.GetProperty("ci").GetString()));
        // asked again only once the reading has aged
        await Read(cloud);
        Assert.Single(_asked);
        _clock.Now += TimeSpan.FromMilliseconds(CloudSessions.FreshMs);
        _answer = """{"data":{"search":{"nodes":[]}}}""";
        Assert.Equal("none", (await Read(cloud))[0].GetProperty("work").GetProperty("state").GetString());
    }

    [Theory]
    [InlineData("\"state\":\"OPEN\",\"isDraft\":true", "draft")]
    [InlineData("\"state\":\"MERGED\",\"isDraft\":false", "merged")]
    [InlineData("\"state\":\"CLOSED\",\"isDraft\":true", "closed")]
    public async Task APullRequestSaysHowItStands(string fields, string expected)
    {
        var cloud = Cloud();
        cloud.Add("session_01AbCdEf", "x", "acme/app#12");
        _answer = """{"data":{"repository":{"pullRequest":""" + Pull.Replace("\"state\":\"OPEN\",\"isDraft\":false", fields) + "}}}";
        Assert.Equal(expected, (await Read(cloud))[0].GetProperty("work").GetProperty("state").GetString());
        Assert.Contains("p=12", Assert.Single(_asked));
    }

    [Fact]
    public async Task ABranchIsShownUntilItHasAPullRequest()
    {
        var cloud = Cloud();
        cloud.Add("session_01AbCdEf", "x", "acme/app claude/limits");
        _answer = """
            {"data":{"repository":{"pullRequests":{"nodes":[]},"ref":{"target":{"messageHeadline":"Add limits","committedDate":"2026-11-19T08:00:00Z","statusCheckRollup":null}}}}}
            """;
        var work = (await Read(cloud))[0].GetProperty("work");
        Assert.Equal(("pushed", "Add limits", "claude/limits"), (work.GetProperty("state").GetString(), work.GetProperty("title").GetString(), work.GetProperty("branch").GetString()));
        Assert.Contains("r=refs/heads/claude/limits", _asked[0]);
        _clock.Now += TimeSpan.FromMilliseconds(CloudSessions.FreshMs);
        _answer = """{"data":{"repository":{"pullRequests":{"nodes":[]},"ref":null}}}""";
        Assert.Equal("none", (await Read(cloud))[0].GetProperty("work").GetProperty("state").GetString());
    }

    [Fact]
    public async Task AFailedReadingSaysOnlyThat()
    {
        var cloud = Cloud();
        cloud.Add("session_01AbCdEf", "x", "");
        _answer = "fail";
        var list = await Read(cloud);
        Assert.Equal("error", list[0].GetProperty("work").GetProperty("state").GetString());
        Assert.DoesNotContain("secret", list.GetRawText());
    }
}
