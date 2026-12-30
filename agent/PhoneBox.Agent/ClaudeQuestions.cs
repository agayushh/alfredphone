using System.Text.Json;
using System.Text.Json.Nodes;

namespace PhoneBox.Agent;

/// <summary>One question of a card that asks several, or one that takes more than one choice.</summary>
public sealed record ApprovalQuestion(string Question, string? Header, bool Multi, ApprovalOption[] Options);

/// <summary>
/// Claude Code's AskUserQuestion on the phone: its documented input (one to four questions, each with a text, an optional
/// header, options and an optional multiSelect) and the answers that go back, one per question text. A multi-select answer
/// joins its labels with ", ".
/// </summary>
internal static class ClaudeQuestions
{
    internal const int MaxQuestions = 4, MaxOptions = 10, MaxLabel = 200, MaxDescription = 1000, MaxTyped = 500;

    /// <summary>
    /// The questions, or null for any other shape: an unknown field, two questions or two labels the same (an answer could not
    /// say which), a label or a description too long to show (a label cannot be cut, as it is the answer).
    /// </summary>
    internal static ApprovalQuestion[]? Read(JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object || !Only(input, "questions") || !input.TryGetProperty("questions", out var qs)
            || qs.ValueKind != JsonValueKind.Array || qs.GetArrayLength() is 0 or > MaxQuestions) return null;
        var questions = new List<ApprovalQuestion>();
        foreach (var q in qs.EnumerateArray())
        {
            if (q.ValueKind != JsonValueKind.Object || !Only(q, "question", "header", "options", "multiSelect")
                || Str(q, "question") is not { Length: > 0 } text || questions.Any(x => x.Question == text)) return null;
            if (q.TryGetProperty("header", out var h) && h.ValueKind != JsonValueKind.String) return null;
            if (q.TryGetProperty("multiSelect", out var m) && m.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return null;
            if (!q.TryGetProperty("options", out var os) || os.ValueKind != JsonValueKind.Array || os.GetArrayLength() is 0 or > MaxOptions) return null;
            var options = new List<ApprovalOption>();
            foreach (var o in os.EnumerateArray())
            {
                if (o.ValueKind != JsonValueKind.Object || !Only(o, "label", "description")
                    || Str(o, "label") is not { Length: > 0 and <= MaxLabel } label || options.Any(x => x.Value == label)) return null;
                if (o.TryGetProperty("description", out var d) && (d.ValueKind != JsonValueKind.String || d.GetString()!.Length > MaxDescription)) return null;
                options.Add(new ApprovalOption(label, label, Str(o, "description") is { Length: > 0 } s ? s : null));
            }
            questions.Add(new(text, Str(q, "header") is { Length: > 0 } header ? header : null, m.ValueKind == JsonValueKind.True, options.ToArray()));
        }
        var shown = questions.Sum(q => q.Question.Length + (q.Header?.Length ?? 0) + q.Options.Sum(o => o.Label.Length + (o.Description?.Length ?? 0)));
        return shown <= ApprovalStore.MaxPermissionDetail ? questions.ToArray() : null;
    }

    /// <summary>
    /// The phone's answers, one entry per question in the card's order: <c>[{"pick":[0,2],"text":"…"},…]</c>, the choices by
    /// their place. Null unless every question is answered in a way it takes: one choice or a typed answer for a single
    /// choice, any number of choices and a typed one for a multi-select, a typed one only when the card offers it.
    /// </summary>
    internal static (Dictionary<string, string> Answers, bool Typed)? Answer(ApprovalQuestion[] questions, bool typedAllowed, string? json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json ?? "");
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Array || root.GetArrayLength() != questions.Length) return null;
            var answers = new Dictionary<string, string>(StringComparer.Ordinal);
            var anyTyped = false;
            for (var i = 0; i < questions.Length; i++)
            {
                var (q, a) = (questions[i], root[i]);
                if (a.ValueKind != JsonValueKind.Object || !Only(a, "pick", "text")) return null;
                var picks = new SortedSet<int>();
                if (a.TryGetProperty("pick", out var pick))
                {
                    if (pick.ValueKind != JsonValueKind.Array) return null;
                    foreach (var p in pick.EnumerateArray())
                        if (p.ValueKind != JsonValueKind.Number || !p.TryGetInt32(out var n) || n < 0 || n >= q.Options.Length || !picks.Add(n)) return null;
                }
                if (a.TryGetProperty("text", out var t) && t.ValueKind != JsonValueKind.String) return null;
                var typed = (Str(a, "text") ?? "").Trim();
                if (typed.Length > MaxTyped) typed = typed[..MaxTyped];
                if (typed.Length > 0 && !typedAllowed) return null;
                var parts = picks.Select(n => q.Options[n].Value).ToList();
                if (typed.Length > 0) parts.Add(typed);
                if (parts.Count == 0 || (!q.Multi && parts.Count > 1)) return null;
                anyTyped |= typed.Length > 0;
                answers[q.Question] = string.Join(", ", parts);
            }
            return (answers, anyTyped);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException) { return null; } // not JSON, or a text that is not Unicode
    }

    /// <summary>
    /// The tool input as Claude Code sent it, plus "answers". Returned as decision.updatedInput with behavior "allow", it
    /// answers AskUserQuestion; updatedInput replaces the whole input, so the questions go back unchanged.
    /// </summary>
    internal static JsonObject AnsweredInput(JsonElement input, IEnumerable<KeyValuePair<string, string>> answers)
    {
        var whole = JsonNode.Parse(input.GetRawText()) as JsonObject ?? new JsonObject();
        whole["answers"] = new JsonObject(answers.Select(a => KeyValuePair.Create(a.Key, (JsonNode?)a.Value)));
        return whole;
    }

    // only the given names, each at most once (a name twice is not a clear shape, and JsonNode.Parse refuses it)
    private static bool Only(JsonElement o, params string[] names)
    {
        var seen = new HashSet<string>();
        return o.EnumerateObject().All(p => names.Contains(p.Name) && seen.Add(p.Name));
    }

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}
