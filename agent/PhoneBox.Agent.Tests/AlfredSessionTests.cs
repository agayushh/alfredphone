using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

/// <summary>Alfred's session screen: messages and steps in order, and what commands printed only with its own switch.</summary>
public sealed class AlfredSessionTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("alfred-session-").FullName;
    private const string Ts = "2026-11-19T08:00:00.000Z";
    private const string Id = "0a1b2c3d-1111-2222-3333-444455556666";
    private static int _uuid;

    public void Dispose() => Directory.Delete(_root, true);

    private static string Record(string type, object content, bool sidechain = false, bool meta = false) => JsonSerializer.Serialize(new
    {
        type, uuid = "u" + Interlocked.Increment(ref _uuid), isSidechain = sidechain, isMeta = meta, timestamp = Ts, message = new { role = type, content },
    });
    private static string User(object content, bool sidechain = false, bool meta = false) => Record("user", content, sidechain, meta);
    private static string Assistant(params object[] blocks) => Record("assistant", blocks);
    private static object Text(string t) => new { type = "text", text = t };
    private static object Use(string id, string name, object input) => new { type = "tool_use", id, name, input };
    private static object Done(string id, object content, bool error = false) => new { type = "tool_result", tool_use_id = id, content, is_error = error };

    private static readonly string[] Chat =
    [
        User("fix the build"),
        Assistant(Text("Looking.")),
        Assistant(Use("t1", "Bash", new { command = "npm test -- --token=abc" })),
        User(new[] { Done("t1", "2 failed", error: true) }),
        Assistant(Text("Two failures.")),
        Assistant(Use("t2", "Read", new { file_path = "/home/dev/app/secret.txt" })),
        User(new[] { Done("t2", "FILE CONTENTS") }),
        Assistant(Use("t3", "Bash", new { command = "npm run build" })),
    ];

    [Fact]
    public void MessagesAndStepsComeInTheOrderTheyHappened()
    {
        var items = ClaudeTranscript.ParseTimeline(Chat, results: false, live: true);
        Assert.Equal(["user", "assistant", "step", "assistant", "step", "step"], items.Select(i => i.Kind));
        Assert.Equal(["npm", "secret.txt", "npm"], items.Where(i => i.Kind == "step").Select(i => i.Detail));
        Assert.Equal([false, false, true], items.Where(i => i.Kind == "step").Select(i => i.Running));
        Assert.Equal(items.Count, items.Select(i => i.Id).Distinct().Count());
        // a line keeps its id when the chat grows
        var longer = ClaudeTranscript.ParseTimeline([.. Chat, User(new[] { Done("t3", "ok") })], results: false, live: true);
        Assert.Equal(items.Select(i => i.Id), longer.Select(i => i.Id));
        Assert.False(longer[^1].Running);
    }

    [Fact]
    public void WithoutItsSwitchNoCommandAndNoOutputLeavesTheComputer()
    {
        var json = JsonSerializer.Serialize(ClaudeTranscript.ParseTimeline(Chat, results: false, live: true));
        Assert.DoesNotContain("2 failed", json);
        Assert.DoesNotContain("token", json);
    }

    [Fact]
    public void WithItsSwitchCommandsShowTheirOutputButAReadFileDoesNot()
    {
        var items = ClaudeTranscript.ParseTimeline(Chat, results: true, live: true);
        Assert.Equal(new TimelineResult("npm test -- --token=abc", "2 failed", false, true), items[2].Result);
        Assert.Null(items[5].Result); // still running
        Assert.DoesNotContain("FILE CONTENTS", JsonSerializer.Serialize(items));
    }

    [Fact]
    public void ALongResultKeepsItsEndAndLosesItsTerminalCodes()
    {
        TimelineResult Of(object content) => ClaudeTranscript.ParseTimeline(
            [Assistant(Use("a", "Bash", new { command = "x" })), User(new[] { Done("a", content) })], true, true)[0].Result!;
        var plain = Of(new[] { Text("\u001b[31mred\u001b[0m\r\n\u0007bell") });
        Assert.Equal(("red\nbell", false), (plain.Output, plain.Cut));
        var cut = Of(new string('a', 500_000) + "THE END");
        Assert.True(cut.Cut);
        Assert.Equal(ClaudeTranscript.MaxResultChars, cut.Output.Length);
        Assert.EndsWith("THE END", cut.Output);
    }

    [Fact]
    public void NothingRunsInAnIdleSessionOrAfterANewMessage()
    {
        Assert.DoesNotContain(ClaudeTranscript.ParseTimeline(Chat, false, live: false), i => i.Running);
        Assert.DoesNotContain(ClaudeTranscript.ParseTimeline([.. Chat, User("stop, do this instead")], false, live: true), i => i.Running);
    }

    [Fact]
    public void OnlyTheLastLinesAreSentAndNoiseIsLeftOut()
    {
        var many = Enumerable.Range(0, 300).Select(i => User("message " + i)).ToList();
        many.AddRange([User("hidden", meta: true), User("sub-agent", sidechain: true), User("<local-command-stdout>x</local-command-stdout>"), "{broken", "[]"]);
        var items = ClaudeTranscript.ParseTimeline(many, false, true);
        Assert.Equal(ClaudeTranscript.MaxTimelineItems, items.Count);
        Assert.Equal("message 299", items[^1].Text);
    }

    private JsonElement Ask(ClaudeConfig c, string id, string? have = null, string status = "busy") => JsonSerializer.SerializeToElement(
        AlfredRemoteApi.Session(c, id, have, asked => new(asked == "claude:" + Id
            ? new AgentSession(asked, "claude", "app", "app", status, null, 1, 1) : null, null, _root)), JsonSerializerOptions.Web);

    private string WriteChat()
    {
        var dir = Directory.CreateDirectory(Path.Combine(_root, "projects", "-home-dev-app")).FullName;
        var path = Path.Combine(dir, Id + ".jsonl");
        File.WriteAllLines(path, Chat);
        return path;
    }

    [Fact]
    public void TheChatIsSentOnceAndAgainOnlyWhenItChanged()
    {
        var path = WriteChat();
        var c = new ClaudeConfig { ShareConversation = true };
        var first = Ask(c, "claude:" + Id);
        Assert.Equal(6, first.GetProperty("items").GetArrayLength());
        var version = first.GetProperty("version").GetString();
        var again = Ask(c, "claude:" + Id, version);
        Assert.True(again.GetProperty("unchanged").GetBoolean());
        Assert.Equal(JsonValueKind.Null, again.GetProperty("items").ValueKind);
        // turning results on, the session going idle and a new line each count as a change
        c.ShareResults = true;
        Assert.False(Ask(c, "claude:" + Id, version).GetProperty("unchanged").GetBoolean());
        c.ShareResults = false;
        Assert.False(Ask(c, "claude:" + Id, version, "idle").GetProperty("unchanged").GetBoolean());
        File.AppendAllLines(path, [User("next")]);
        Assert.Equal(7, Ask(c, "claude:" + Id, version).GetProperty("items").GetArrayLength());
    }

    [Fact]
    public void NothingIsReadWithTheConversationOffOrForAnotherSession()
    {
        WriteChat();
        var off = Ask(new ClaudeConfig { ShareResults = true }, "claude:" + Id);
        Assert.False(off.GetProperty("enabled").GetBoolean());
        Assert.False(off.GetProperty("results").GetBoolean());
        Assert.Equal(JsonValueKind.Null, off.GetProperty("items").ValueKind);
        var on = new ClaudeConfig { ShareConversation = true };
        foreach (var id in new[] { "claude:other-session-id", "codex:" + Id, "", "../" + Id })
            Assert.False(Ask(on, id).GetProperty("found").GetBoolean());
    }

    [Fact]
    public void ResultsAreOffUntilTurnedOn() => Assert.False(new ClaudeConfig().ShareResults);
}
