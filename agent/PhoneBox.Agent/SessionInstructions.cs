namespace PhoneBox.Agent;

/// <param name="State">queued: waiting for the turn to end · sending: being handed over · delivered: Claude Code took it ·
/// expired: it waited too long and was dropped.</param>
public sealed record SessionInstruction(string Id, string Text, long At, string State, long? DoneAt = null);

/// <summary>
/// Instructions typed on the phone for a Claude Code session that is in the middle of a turn. They wait here, in memory only,
/// until the session's Stop hook asks at the end of the turn, and go back as its next instruction (<see cref="ClaudeHook"/>).
/// With nothing queued the hook is answered at once. The text is never logged.
/// </summary>
public sealed class SessionInstructions(TimeProvider? clock = null)
{
    internal const int MaxText = 2000, MaxQueued = 5, KeepDone = 3;
    /// <summary>An instruction nobody could take for this long is not handed to a turn that has nothing to do with it any more.</summary>
    internal const long KeepsMs = 12 * 3600_000L;

    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly Dictionary<string, List<SessionInstruction>> _bySession = new(StringComparer.Ordinal);
    private long Now => _clock.GetUtcNow().ToUnixTimeMilliseconds();

    /// <summary>The text as it would be sent: trimmed, without control characters but line breaks; null when nothing is left or it is too long.</summary>
    internal static string? Clean(string? text)
    {
        var s = new string((text ?? "").Replace("\r\n", "\n").Where(c => c is '\n' or '\t' || !char.IsControl(c)).ToArray()).Trim();
        return s.Length is > 0 and <= MaxText ? s : null;
    }

    /// <summary>Queues a text <see cref="Clean"/> accepted; false when the session has <see cref="MaxQueued"/> waiting.</summary>
    public bool Add(string session, string text)
    {
        lock (_bySession)
        {
            Prune();
            if (!_bySession.TryGetValue(session, out var list)) _bySession[session] = list = [];
            if (list.Count(i => i.State is "queued" or "sending") >= MaxQueued) return false;
            list.Add(new(ApprovalStore.NewId(), text, Now, "queued"));
            return true;
        }
    }

    /// <summary>Takes back an instruction that has not gone out.</summary>
    public bool Cancel(string session, string id)
    {
        lock (_bySession) return _bySession.TryGetValue(session, out var list) && list.RemoveAll(i => i.Id == id && i.State is ("queued" or "expired")) > 0;
    }

    public IReadOnlyList<SessionInstruction> Of(string session)
    {
        lock (_bySession)
        {
            Prune();
            return _bySession.TryGetValue(session, out var list) ? list.ToArray() : [];
        }
    }

    /// <summary>
    /// Everything queued for a session, as one text in the order it was typed, or null. It counts as delivered only once
    /// <see cref="Finish"/> says so. All at once, because Claude Code ends a turn after eight continuations in a row.
    /// </summary>
    public string? Take(string session)
    {
        lock (_bySession)
        {
            Prune();
            if (!_bySession.TryGetValue(session, out var list)) return null;
            var texts = list.Where(i => i.State == "queued").Select(i => i.Text).ToList();
            if (texts.Count == 0) return null;
            Move(list, "queued", i => i with { State = "sending" });
            return string.Join("\n\n", texts);
        }
    }

    /// <summary>The answer to the hook was written, or its process had gone: what was taken is delivered, or waits again.</summary>
    public void Finish(string session, bool delivered)
    {
        lock (_bySession)
            if (_bySession.TryGetValue(session, out var list))
                Move(list, "sending", i => delivered ? i with { State = "delivered", DoneAt = Now } : i with { State = "queued" });
    }

    /// <summary>The switch was turned off: nothing typed before goes out when it is turned on again.</summary>
    public void Clear() { lock (_bySession) _bySession.Clear(); }

    private static void Move(List<SessionInstruction> list, string from, Func<SessionInstruction, SessionInstruction> to)
    {
        for (var n = 0; n < list.Count; n++) if (list[n].State == from) list[n] = to(list[n]);
    }

    private void Prune()
    {
        foreach (var (session, list) in _bySession.ToArray())
        {
            Move(list, "queued", i => Now - i.At > KeepsMs ? i with { State = "expired", DoneAt = Now } : i);
            var done = list.Where(i => i.State is "delivered" or "expired").ToList();
            foreach (var old in done.Where((i, n) => n < done.Count - KeepDone || Now - i.DoneAt > KeepsMs)) list.Remove(old);
            if (list.Count == 0) _bySession.Remove(session);
        }
    }

    /// <summary>The hook's answer: marks what it carries as delivered once it was written, and queues it again when it could not be.</summary>
    internal sealed class Answer(IResult answer, SessionInstructions queue, string session) : IResult
    {
        public async Task ExecuteAsync(HttpContext ctx)
        {
            var written = false;
            try
            {
                if (ctx.RequestAborted.IsCancellationRequested) return; // Esc in the terminal: the hook's process is gone
                await answer.ExecuteAsync(ctx);
                await ctx.Response.Body.FlushAsync(ctx.RequestAborted);
                written = true;
            }
            catch (Exception ex) when (ex is OperationCanceledException or IOException) { }
            finally { queue.Finish(session, written); }
        }
    }
}
