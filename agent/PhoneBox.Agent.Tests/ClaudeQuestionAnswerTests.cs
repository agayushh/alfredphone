using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using PhoneBox.Agent;
using Xunit;

/// <summary>
/// Answer Claude Code's questions on the phone (claude.answerQuestions, off by default): a single-choice
/// AskUserQuestion of the expected shape gets its choices as buttons, and the pick goes back to Claude Code as
/// decision.updatedInput.answers. A typed answer needs claude.typedAnswers as well and is never read as allow or deny.
/// Anything else keeps today's text card, and only Claude Code's hook answers questions (WorkBuddy and Codex share
/// this code).
/// </summary>
[Collection("Approval request expiry")] // shares the static PhoneLastSeen with ApprovalExpiryTests
public sealed class ClaudeQuestionAnswerTests : IDisposable
{
    private readonly long _phone = Interlocked.Read(ref ApprovalStore.PhoneLastSeen);
    private readonly string _dir = Directory.CreateTempSubdirectory("pb-claude-question-").FullName;
    private readonly PushStore _events;

    public ClaudeQuestionAnswerTests()
    {
        _events = new PushStore(NullLogger<PushStore>.Instance, Path.Combine(_dir, "events.json"));
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, long.MaxValue);
    }

    public void Dispose()
    {
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, _phone);
        _events.Dispose();
        Directory.Delete(_dir, recursive: true);
    }

    private static JsonElement Json(string s) => JsonDocument.Parse(s).RootElement.Clone();

    private const string OneQuestion = """
        {"questions":[{"header":"Framework","question":"Which framework?","multiSelect":false,
          "options":[{"label":"React","description":"Component library"},{"label":"Vue","description":""}]}]}
        """;

    private static JsonElement Request(string toolInput) =>
        Json("""{"tool_name":"AskUserQuestion","session_id":"s","cwd":"/work/app","tool_input":""" + toolInput + "}");

    private ConfigStore Config(bool answerQuestions, bool typedAnswers = false, bool phoneApprovals = true)
    {
        var path = Path.Combine(_dir, "config.json");
        static string B(bool b) => b ? "true" : "false";
        File.WriteAllText(path, "{\"claude\":{\"phoneApprovals\":" + B(phoneApprovals) + ",\"onlyWhenAway\":false,\"timeoutSec\":30,\"answerQuestions\":"
            + B(answerQuestions) + ",\"typedAnswers\":" + B(typedAnswers) + "}}");
        return new ConfigStore(path);
    }

    private ApprovalStore Store(ILogger<ApprovalStore>? log = null) => new(_events, log ?? NullLogger<ApprovalStore>.Instance);
    private static SessionMonitor Sessions() => new(NullLogger<SessionMonitor>.Instance);

    private static async Task<Approval> CardAsync(ApprovalStore store)
    {
        for (var i = 0; i < 100; i++)
        {
            if (store.Snapshot() is [var card]) return card;
            await Task.Delay(20);
        }
        throw new TimeoutException("no card reached the phone");
    }

    private static JsonElement Decision(object? output) =>
        JsonSerializer.SerializeToElement(output).GetProperty("hookSpecificOutput").GetProperty("decision");

    [Fact]
    public void TheSwitchesAreOffByDefault()
    {
        var c = new ClaudeConfig();
        Assert.False(c.AnswerQuestions);
        Assert.False(c.TypedAnswers);
    }

    [Fact]
    public void AQuestionOfTheExpectedShapeIsAnswerable()
    {
        var q = ClaudeHook.AnswerableQuestion(Json(OneQuestion));
        Assert.NotNull(q);
        Assert.Equal("Which framework?", q.Value.Question);
        Assert.Equal(new[] { "React", "Vue" }, q.Value.Options.Select(o => o.Value));
        Assert.Equal(new[] { "React", "Vue" }, q.Value.Options.Select(o => o.Label));
        Assert.Equal("Component library", q.Value.Options[0].Description);
        Assert.Null(q.Value.Options[1].Description);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("""{"questions":[]}""")]
    [InlineData("""{"questions":"nope"}""")]
    [InlineData("""{"questions":[{"question":"A?","options":[{"label":"x"}]},{"question":"B?","options":[{"label":"y"}]}]}""")] // two questions
    [InlineData("""{"questions":[{"question":"Which extras?","multiSelect":true,"options":[{"label":"Tests"}]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","multiSelect":"false","options":[{"label":"x"}]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","options":[{"label":"x"}]}],"metadata":{}}""")] // an unknown field
    [InlineData("""{"questions":[{"question":"Q?","options":[{"label":"x"}]}],"answers":{"Q?":"x"}}""")]
    [InlineData("""{"questions":[{"question":"Q?","icon":"?","options":[{"label":"x"}]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","options":[{"label":"x","preview":"…"}]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","header":1,"options":[{"label":"x"}]}]}""")]
    [InlineData("""{"questions":[{"question":"","options":[{"label":"x"}]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?"}]}""")] // no choices
    [InlineData("""{"questions":[{"question":"Q?","options":[]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","options":[{"label":""}]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","options":["x"]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","options":[{"label":"x","description":2}]}]}""")]
    [InlineData("""{"questions":[{"question":"Q?","options":[{"label":"x"},{"label":"x"}]}]}""")] // two labels the same
    [InlineData("""{"questions":[{"question":"Q?","question":"R?","options":[{"label":"x"}]}]}""")] // a field name twice
    [InlineData("""{"questions":[{"question":"Q?","options":[{"label":"x"}]}],"questions":[]}""")]
    public void AnyOtherShapeIsNotTheSimpleCard(string input) => Assert.Null(ClaudeHook.AnswerableQuestion(Json(input)));

    [Theory]
    [InlineData(10, 1, 0, true)] // at the limit of choices
    [InlineData(2, 200, 1000, true)] // at the limits of a label and a description
    [InlineData(10, 200, 1000, false)] // each field fits, but the card text is cut
    [InlineData(11, 1, 0, false)]
    [InlineData(2, 201, 0, false)] // a label cannot be cut: it is the answer
    [InlineData(2, 1, 1001, false)]
    public void ChoicesBeyondTheLimitsKeepTheTextCard(int count, int labelLength, int descriptionLength, bool answerable)
    {
        var options = Enumerable.Range(0, count).Select(i => new { label = i.ToString().PadRight(labelLength, 'x'), description = new string('d', descriptionLength) });
        var input = JsonSerializer.Serialize(new { questions = new[] { new { question = "Q?", options } } });
        Assert.Equal(answerable, ClaudeHook.AnswerableQuestion(Json(input)) is not null);
    }

    [Theory]
    [InlineData(0, true)] // the whole card text fits
    [InlineData(1, false)] // one character more: the card would be cut, so the question stays on the computer
    public void AQuestionWhoseCardTextIsCutKeepsTheTextCard(int over, bool answerable)
    {
        // the card text is the question, a line break, two spaces, the bullet, a space and the label: "Q…\n  • x"
        var question = new string('q', ClaudeHook.MaxQuestionDetail - "\n  • x".Length + over);
        var input = JsonSerializer.Serialize(new { questions = new[] { new { question, options = new[] { new { label = "x" } } } } });
        Assert.Equal(answerable, ClaudeHook.AnswerableQuestion(Json(input)) is not null);
    }

    [Fact]
    public void TheAnsweredInputRepeatsTheWholeInputAndAddsTheAnswer()
    {
        var input = ClaudeQuestions.AnsweredInput(Json(OneQuestion), new Dictionary<string, string> { ["Which framework?"] = "Vue" });
        Assert.Equal("Vue", Assert.Single(input["answers"]!.AsObject()).Value!.GetValue<string>());
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(Json(OneQuestion).GetProperty("questions").GetRawText()), input["questions"]));
    }

    [Fact]
    public async Task WithTheSwitchOffTheQuestionStaysATextCard()
    {
        var store = Store();
        var asking = ClaudeHook.HandleAsync(Request(OneQuestion), Config(answerQuestions: false, typedAnswers: true), store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.Equal("question", card.Kind);
        Assert.Null(card.Options);
        Assert.False(card.Custom);
        Assert.True(store.Decide(card.Id, "skip")); // Got it, as today
        Assert.Null(await asking);
    }

    [Fact]
    public async Task APickedChoiceAnswersClaudeCode()
    {
        var store = Store();
        var asking = ClaudeHook.HandleAsync(Request(OneQuestion), Config(answerQuestions: true), store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.Equal(ClaudeHook.QuestionDetail(Json(OneQuestion)), card.Detail); // the detail stays the same
        Assert.Equal(new[] { "React", "Vue" }, card.Options!.Select(o => o.Value));
        Assert.False(card.Custom); // no typed answer without its own switch
        Assert.False(store.Decide(card.Id, "allow")); // a question card takes an answer, not Allow
        Assert.False(store.Decide(card.Id, "deny"));
        Assert.False(store.Decide(card.Id, "answer", "Svelte")); // not on the card
        Assert.True(store.Decide(card.Id, "answer", "Vue"));

        var decision = Decision(await asking);
        Assert.Equal("allow", decision.GetProperty("behavior").GetString());
        Assert.Equal("Vue", decision.GetProperty("updatedInput").GetProperty("answers").GetProperty("Which framework?").GetString());
    }

    [Theory]
    [InlineData("Svelte, but only for the admin page")]
    [InlineData("deny")] // a typed answer that looks like a decision is only an answer
    [InlineData("allow")]
    public async Task ATypedAnswerNeedsItsOwnSwitchAndIsOnlyAnAnswer(string typed)
    {
        var store = Store();
        var asking = ClaudeHook.HandleAsync(Request(OneQuestion), Config(answerQuestions: true, typedAnswers: true), store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.True(card.Custom);
        Assert.True(store.Decide(card.Id, "answer", typed));

        var decision = Decision(await asking);
        Assert.Equal("allow", decision.GetProperty("behavior").GetString());
        Assert.Equal(typed, decision.GetProperty("updatedInput").GetProperty("answers").GetProperty("Which framework?").GetString());
    }

    [Theory]
    [InlineData(false, true, true, "Vue")] // questions turned off: not even a choice counts
    [InlineData(true, false, true, "Svelte")] // typed answers turned off: a typed answer does not count
    [InlineData(true, true, false, "Vue")] // Ask on the phone turned off: no answer counts
    public async Task ASwitchTurnedOffWhileTheCardWaitsDropsTheAnswer(bool answerAfter, bool typedAfter, bool phoneAfter, string answer)
    {
        var store = Store();
        var cfg = Config(answerQuestions: true, typedAnswers: true);
        var asking = ClaudeHook.HandleAsync(Request(OneQuestion), cfg, store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Config(answerAfter, typedAfter, phoneAfter); // the same file, which cfg reads again
        File.SetLastWriteTimeUtc(Path.Combine(_dir, "config.json"), DateTime.UtcNow.AddMinutes(1));
        Assert.True(store.Decide(card.Id, "answer", answer));
        Assert.Null(await asking); // no output: Claude Code asks in the terminal
    }

    [Fact]
    public async Task AQuestionShownAsTextSaysWhyInTheLog()
    {
        var log = new ListLogger();
        var store = Store(log);
        var two = """{"questions":[{"question":"A?","options":[{"label":"x"}]},{"question":"A?","options":[{"label":"y"}]}]}""";
        var asking = ClaudeHook.HandleAsync(Request(two), Config(answerQuestions: true), store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.Null(card.Options);
        Assert.Contains(log.Lines, l => l.Contains("shows it as text"));
        Assert.DoesNotContain(log.Lines, l => l.Contains("A?")); // the reason, never the question
        Assert.True(store.Decide(card.Id, "skip"));
        await asking;
    }

    private const string Several = """
        {"questions":[
          {"header":"Framework","question":"Which framework?","options":[{"label":"React"},{"label":"Vue"}]},
          {"header":"Extras","question":"Which extras?","multiSelect":true,"options":[{"label":"Tests"},{"label":"Docs","description":"A short README"},{"label":"CI"}]}]}
        """;

    [Fact]
    public void SeveralQuestionsAndMultiSelectAreRead()
    {
        var q = ClaudeQuestions.Read(Json(Several))!;
        Assert.Equal(["Which framework?", "Which extras?"], q.Select(x => x.Question));
        Assert.Equal([false, true], q.Select(x => x.Multi));
        Assert.Equal("Extras", q[1].Header);
        Assert.Equal("A short README", q[1].Options[1].Description);
    }

    [Theory]
    [InlineData("""{"questions":[{"question":"A?","options":[{"label":"x"}]},{"question":"A?","options":[{"label":"y"}]}]}""")] // an answer could not say which
    [InlineData("""{"questions":[{"question":"A?","options":[{"label":"x"}]},{"question":"B?","options":[{"label":"y"}],"kind":"text"}]}""")]
    [InlineData("""{"questions":[{"question":"A?","options":[{"label":"x"}]},{"question":"B?"}]}""")]
    [InlineData("""{"questions":[{"question":"1","options":[{"label":"x"}]},{"question":"2","options":[{"label":"x"}]},{"question":"3","options":[{"label":"x"}]},{"question":"4","options":[{"label":"x"}]},{"question":"5","options":[{"label":"x"}]}]}""")]
    public void AnUnclearSetOfQuestionsIsNotAnswerable(string input) => Assert.Null(ClaudeQuestions.Read(Json(input)));

    [Fact]
    public async Task SeveralQuestionsAreAnsweredTogether()
    {
        var store = Store();
        var asking = ClaudeHook.HandleAsync(Request(Several), Config(answerQuestions: true, typedAnswers: true), store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.Null(card.Options);
        Assert.Equal(2, card.Questions!.Length);
        Assert.Equal(ClaudeHook.QuestionDetail(Json(Several)), card.Detail); // PostToolUse still finds the card
        Assert.False(store.Decide(card.Id, "answer", "Vue")); // one answer is not all of them
        Assert.False(store.Decide(card.Id, "allow"));
        Assert.False(store.Decide(card.Id, "answers", """[{"pick":[1]}]"""));
        Assert.True(store.Decide(card.Id, "answers", """[{"pick":[1]},{"pick":[2,0],"text":" and a changelog "}]"""));

        var decision = Decision(await asking);
        Assert.Equal("allow", decision.GetProperty("behavior").GetString());
        var input = decision.GetProperty("updatedInput");
        Assert.Equal("Vue", input.GetProperty("answers").GetProperty("Which framework?").GetString());
        Assert.Equal("Tests, CI, and a changelog", input.GetProperty("answers").GetProperty("Which extras?").GetString());
        Assert.Equal(2, input.GetProperty("questions").GetArrayLength());
    }

    [Theory]
    [InlineData("""[{"pick":[0]},{"pick":[]}]""")] // one left open
    [InlineData("""[{"pick":[0]},{}]""")]
    [InlineData("""[{"pick":[0,1]},{"pick":[0]}]""")] // two for a single choice
    [InlineData("""[{"pick":[0],"text":"both"},{"pick":[0]}]""")]
    [InlineData("""[{"pick":[2]},{"pick":[0]}]""")] // no such choice
    [InlineData("""[{"pick":[-1]},{"pick":[0]}]""")]
    [InlineData("""[{"pick":[0]},{"pick":[1,1]}]""")]
    [InlineData("""[{"pick":["React"]},{"pick":[0]}]""")]
    [InlineData("""[{"pick":[0],"more":1},{"pick":[0]}]""")]
    [InlineData("""[{"pick":[0]},{"text":5}]""")]
    [InlineData("""{"pick":[0]}""")]
    [InlineData("nonsense")]
    [InlineData("")]
    public void AnswersThatDoNotFitTheQuestionsAreRefused(string answers) =>
        Assert.Null(ClaudeQuestions.Answer(ClaudeQuestions.Read(Json(Several))!, typedAllowed: true, answers));

    [Fact]
    public void ATypedAnswerAmongSeveralNeedsItsSwitchToo()
    {
        var questions = ClaudeQuestions.Read(Json(Several))!;
        const string typed = """[{"text":"Svelte"},{"pick":[0]}]""";
        Assert.Null(ClaudeQuestions.Answer(questions, typedAllowed: false, typed));
        var answer = ClaudeQuestions.Answer(questions, typedAllowed: true, typed);
        Assert.True(answer!.Value.Typed);
        Assert.Equal("Svelte", answer.Value.Answers["Which framework?"]);
        Assert.False(ClaudeQuestions.Answer(questions, true, """[{"pick":[0]},{"pick":[0]}]""")!.Value.Typed);
    }

    [Theory]
    [InlineData(true)] // left to the computer from the phone
    [InlineData(false)] // the switch went off while the card waited
    public async Task SeveralQuestionsMayStillBeLeftToTheComputer(bool skip)
    {
        var store = Store();
        var cfg = Config(answerQuestions: true);
        var asking = ClaudeHook.HandleAsync(Request(Several), cfg, store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.False(card.Custom);
        if (skip) Assert.True(store.Decide(card.Id, "skip"));
        else
        {
            Config(answerQuestions: false);
            File.SetLastWriteTimeUtc(Path.Combine(_dir, "config.json"), DateTime.UtcNow.AddMinutes(1));
            Assert.True(store.Decide(card.Id, "answers", """[{"pick":[0]},{"pick":[0]}]"""));
        }
        Assert.Null(await asking);
    }

    [Fact]
    public async Task NoAnswerLeavesTheQuestionToTheComputer()
    {
        var store = Store();
        var asking = ClaudeHook.HandleAsync(Request(OneQuestion), Config(answerQuestions: true), store, Sessions(), CancellationToken.None);
        await CardAsync(store);
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, 0); // no phone
        var again = ClaudeHook.HandleAsync(Request(OneQuestion), Config(answerQuestions: true), store, Sessions(), CancellationToken.None);
        Assert.Null(await again);
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, long.MaxValue);
        // an answer on the computer: Claude Code's PostToolUse for the same question withdraws the card
        var done = Json("""{"hook_event_name":"PostToolUse","session_id":"s","tool_name":"AskUserQuestion","tool_input":""" + OneQuestion + "}");
        Assert.Equal(1, ClaudeHook.Continued(done, store));
        Assert.Null(await asking);
        Assert.Empty(store.Snapshot());
    }

    [Fact]
    public async Task OnlyClaudeCodeAnswersQuestions()
    {
        var store = Store();
        var cfg = Config(answerQuestions: true, typedAnswers: true);
        // WorkBuddy's path: the same shared method, without answerQuestions
        var workBuddy = ClaudeHook.HandlePermissionAsync(Request(OneQuestion), cfg, store, Sessions(), CancellationToken.None,
            "WorkBuddy", "workbuddy:", allowQuestions: true);
        var card = await CardAsync(store);
        Assert.Null(card.Options);
        Assert.False(card.Custom);
        Assert.True(store.Decide(card.Id, "skip"));
        Assert.Null(await workBuddy);

        // Codex: a question there is a permission card, as before
        var codex = CodexHook.HandleAsync(Request(OneQuestion), cfg, store, Sessions(), CancellationToken.None);
        card = await CardAsync(store);
        Assert.Equal("permission", card.Kind);
        Assert.Null(card.Options);
        Assert.True(store.Decide(card.Id, "deny"));
        await codex;
    }

    [Fact]
    public async Task OtherToolsStillGetAllowAndDeny()
    {
        var store = Store();
        var asking = ClaudeHook.HandleAsync(Json("""{"tool_name":"Bash","session_id":"s","tool_input":{"command":"ls"}}"""),
            Config(answerQuestions: true, typedAnswers: true), store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.Equal("permission", card.Kind);
        Assert.Null(card.Options);
        Assert.True(store.Decide(card.Id, "allow"));
        var decision = Decision(await asking);
        Assert.Equal("allow", decision.GetProperty("behavior").GetString());
        Assert.False(decision.TryGetProperty("updatedInput", out _));
    }

    [Fact]
    public async Task TheAnswerIsNeverLogged()
    {
        var log = new ListLogger();
        var store = Store(log);
        var asking = ClaudeHook.HandleAsync(Request(OneQuestion), Config(answerQuestions: true, typedAnswers: true), store, Sessions(), CancellationToken.None);
        var card = await CardAsync(store);
        Assert.False(store.Decide(card.Id, "allow")); // a refused answer is logged at debug level too
        Assert.True(store.Decide(card.Id, "answer", "secret plan: drop the staging database"));
        await asking;

        Assert.NotEmpty(log.Lines);
        Assert.DoesNotContain(log.Lines, l => l.Contains("secret plan"));
    }

    private sealed class ListLogger : ILogger<ApprovalStore>
    {
        public readonly List<string> Lines = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            lock (Lines) Lines.Add(formatter(state, exception));
        }
    }
}
