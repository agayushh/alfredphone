using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

/// <summary>The phone hears of a long turn's end once, in a few words, and of nothing it need not know.</summary>
public sealed class AlfredNoticesTests
{
    private const string Session = "0a1b2c3d-1111-2222-3333-444455556666";
    private long _now = 1_000_000;
    private readonly AlfredNotices _notices;
    private readonly ClaudeConfig _config = new() { ShareConversation = true };

    public AlfredNoticesTests() => _notices = new AlfredNotices { Now = () => _now };

    private static JsonElement Input(string ev, object? more = null)
    {
        var o = JsonSerializer.SerializeToNode(more ?? new { })!.AsObject();
        o["hook_event_name"] = ev; o["session_id"] = Session; o["cwd"] = "/work/shop";
        return JsonSerializer.SerializeToElement(o);
    }

    private void Turn(long ms, object? stop = null)
    {
        _notices.Heard(Input("UserPromptSubmit"), null);
        _now += ms;
        _notices.Finished(Input("Stop", stop), _config, null);
    }

    [Fact]
    public void ALongTurnIsToldWithClaudesLastWords()
    {
        Turn(AlfredNotices.LongTurnMs, new { last_assistant_message = "All 12 tests pass.\n\n  Merged." });
        var n = Assert.Single(_notices.Snapshot());
        Assert.Equal(("finished", "Claude finished · shop", "All 12 tests pass.\nMerged."), (n.Kind, n.Title, n.Text));
        Assert.DoesNotContain(Session, JsonSerializer.Serialize(n));
    }

    [Fact]
    public void AShortTurnIsNot()
    {
        Turn(AlfredNotices.LongTurnMs - 1);
        Assert.Empty(_notices.Snapshot());
    }

    [Fact]
    public void WithTheConversationOffClaudesWordsStayOnTheComputer()
    {
        _config.ShareConversation = false;
        Turn(AlfredNotices.LongTurnMs, new { last_assistant_message = "secret" });
        Assert.DoesNotContain("secret", Assert.Single(_notices.Snapshot()).Text);
    }

    [Fact]
    public void ASessionThatWaitsForItsHelpersHasNotFinished()
    {
        Turn(AlfredNotices.LongTurnMs, new { background_tasks = new[] { new { type = "subagent", status = "running" } } });
        Assert.Empty(_notices.Snapshot());
        // the helper's end wakes the session; the whole of it counts
        _notices.Finished(Input("Stop", new { background_tasks = new[] { new { type = "shell", status = "running" } } }), _config, null);
        Assert.Single(_notices.Snapshot());
    }

    [Fact]
    public void TheReplyCardAndTheSwitchEachLeaveItOut()
    {
        _config.ReplyOnStop = true;
        Turn(AlfredNotices.LongTurnMs);
        _config.ReplyOnStop = false;
        _notices.Wanted = pref => pref != "noticeFinished";
        Turn(AlfredNotices.LongTurnMs);
        _notices.Heard(Input("StopFailure", new { error = "rate_limit" }), null);
        Assert.Empty(_notices.Snapshot());
    }

    [Fact]
    public void AFailureIsToldAtOnceAndTakesThePlaceOfWhatWasSaidBefore()
    {
        Turn(AlfredNotices.LongTurnMs);
        var first = Assert.Single(_notices.Snapshot());
        _notices.Heard(Input("StopFailure", new { error = "rate_limit", error_details = "org 123", last_assistant_message = "API Error" }), null);
        var n = Assert.Single(_notices.Snapshot());
        Assert.Equal(("failed", "Claude stopped · shop", "This account has reached its limit."), (n.Kind, n.Title, n.Text));
        Assert.Equal(first.Key, n.Key);
        Assert.NotEqual(first.Id, n.Id);
    }

    [Fact]
    public void OnlyAFewAreKeptAndNotForLong()
    {
        for (var i = 0; i < AlfredNotices.Max + 5; i++) _notices.Add("noticeFinished", "k" + i, "finished", "t", "x");
        Assert.Equal(AlfredNotices.Max, _notices.Snapshot().Count);
        _now += AlfredNotices.KeepsMs + 1;
        Assert.Empty(_notices.Snapshot());
    }

    [Theory]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("{}")]
    [InlineData("""{"session_id":7,"hook_event_name":"StopFailure"}""")]
    public void WhatIsNoHookIsNothing(string json)
    {
        var input = JsonDocument.Parse(json).RootElement;
        _notices.Heard(input, null);
        _notices.Finished(input, _config, null);
        Assert.Empty(_notices.Snapshot());
    }

    [Fact]
    public void ALongTextIsCutBetweenCharacters() =>
        Assert.Equal(new string('x', AlfredNotices.MaxText - 1) + "…", AlfredNotices.Short(new string('x', AlfredNotices.MaxText - 1) + "😀 and more"));
}
