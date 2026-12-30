using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

/// <summary>What a command printed: its end, and whether anything before it was left out.</summary>
public sealed record TimelineResult(string? Command, string Output, bool Cut, bool Failed);

/// <param name="Id">Stays the same while the chat grows, so the panel can keep a line it has already drawn.</param>
/// <param name="Kind">user | assistant | step</param>
/// <param name="Detail">For a step, as <see cref="ConversationStep.Detail"/>: never a command line or a pattern.</param>
/// <param name="Result">Only for a finished command, and only with "Show command results" on.</param>
public sealed record TimelineItem(string Id, string Kind, long At, string? Text = null, string? Tool = null, string? Detail = null,
    bool Running = false, TimelineResult? Result = null);

/// <summary>
/// The same chat for Alfred's session screen: messages and steps in the order they came. Nothing is cached: the screen asks
/// with the version it has, and the file is read only when it changed (<see cref="TimelineVersion"/>).
/// </summary>
public static partial class ClaudeTranscript
{
    internal const int MaxTimelineItems = 80;
    internal const int MaxResultChars = 2000;
    internal const int MaxCommandChars = 600;

    [GeneratedRegex(@"\x1B(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(\x07|\x1B\\)|[@-Z\\^_])")]
    private static partial Regex TerminalCodes();

    /// <summary>Changes whenever the chat file, or what may be shown of it, does; null when there is no file.</summary>
    internal static string? TimelineVersion(string? path, bool results, bool live)
    {
        if (path is null) return null;
        try
        {
            var info = new FileInfo(path);
            return info.Exists ? $"{info.Length:x}-{info.LastWriteTimeUtc.Ticks:x}-{(results ? 1 : 0)}{(live ? 1 : 0)}" : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return null; }
    }

    /// <param name="results">Also what commands printed ("Show command results on the phone").</param>
    /// <param name="live">False for an idle session: a step it was stopped in the middle of is not running any more.</param>
    internal static IReadOnlyList<TimelineItem> ReadTimeline(string path, bool results, bool live)
    {
        try
        {
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var start = Math.Max(0, fs.Length - TailBytes);
            fs.Seek(start, SeekOrigin.Begin);
            using var reader = new StreamReader(fs, Encoding.UTF8);
            return ParseTimeline(reader.ReadToEnd().Split('\n').Skip(start > 0 ? 1 : 0), results, live); // a seek cuts the first line
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return []; }
    }

    internal static IReadOnlyList<TimelineItem> ParseTimeline(IEnumerable<string> lines, bool results, bool live)
    {
        var items = new List<TimelineItem>();
        var pending = new Dictionary<string, (int At, string? Command)>(StringComparer.Ordinal); // tool call id -> its item
        foreach (var line in lines)
        {
            if (line.Length is 0 or > MaxLineChars) continue;
            try
            {
                using var doc = JsonDocument.Parse(line);
                var rec = doc.RootElement;
                var type = Str(rec, "type");
                if (type is not ("user" or "assistant")) continue;
                if (True(rec, "isSidechain")) continue; // a sub-agent's own chat
                if (!rec.TryGetProperty("message", out var msg) || msg.ValueKind != JsonValueKind.Object
                    || !msg.TryGetProperty("content", out var content)) continue;
                var at = Millis(Str(rec, "timestamp"));
                var meta = True(rec, "isMeta");
                var id = Str(rec, "uuid") ?? $"{at}-{items.Count}";
                if (content.ValueKind == JsonValueKind.String)
                {
                    if (type == "user" && !meta) Say("user", content.GetString(), at, id);
                    continue;
                }
                if (content.ValueKind != JsonValueKind.Array) continue;
                var n = 0;
                foreach (var block in content.EnumerateArray())
                {
                    var key = $"{id}-{n++}";
                    switch (Str(block, "type"))
                    {
                        case "text" when type == "assistant" || !meta: Say(type, Str(block, "text"), at, key); break;
                        case "image" when type == "user" && !meta: Say("user", "[image]", at, key); break;
                        case "tool_use" when type == "assistant" && Str(block, "name") is { Length: > 0 } tool:
                            var input = block.TryGetProperty("input", out var i) ? i : default;
                            if (Str(block, "id") is { } call)
                                pending[call] = (items.Count, results && tool is "Bash" or "PowerShell" ? Str(input, "command") ?? "" : null);
                            items.Add(new TimelineItem(key, "step", at, Tool: tool, Detail: Detail(tool, input), Running: live));
                            break;
                        case "tool_result" when type == "user" && Str(block, "tool_use_id") is { } done && pending.Remove(done, out var step):
                            items[step.At] = items[step.At] with
                            {
                                Running = false,
                                Result = results && step.Command is { } command ? Result(command, block) : null,
                            };
                            break;
                    }
                }
            }
            catch (JsonException) { /* a line still being written */ }
        }
        return items.Count > MaxTimelineItems ? items.GetRange(items.Count - MaxTimelineItems, MaxTimelineItems) : items;

        void Say(string who, string? text, long at, string key)
        {
            text = Clean(text);
            if (text is null) return;
            if (who == "user")
            {
                // a new message means the turn before it is over, whatever it left unanswered
                foreach (var step in pending.Values) items[step.At] = items[step.At] with { Running = false };
                pending.Clear();
            }
            // Claude Code writes each block of one reply as its own record: show them as one message
            else if (items.Count > 0 && items[^1].Kind == "assistant")
            {
                items[^1] = items[^1] with { Text = Limit(items[^1].Text + "\n\n" + text) };
                return;
            }
            items.Add(new TimelineItem(key, who, at, Text: Limit(text)));
        }
    }

    private static bool True(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    /// <summary>The end of what a command printed, without terminal colours and control characters.</summary>
    private static TimelineResult Result(string command, JsonElement block)
    {
        var text = new StringBuilder();
        if (block.TryGetProperty("content", out var c))
        {
            if (c.ValueKind == JsonValueKind.String) text.Append(c.GetString());
            else if (c.ValueKind == JsonValueKind.Array)
                foreach (var part in c.EnumerateArray())
                    if (part.ValueKind == JsonValueKind.Object && Str(part, "type") == "text") text.Append(text.Length > 0 ? "\n" : "").Append(Str(part, "text"));
        }
        // far more than is shown, and no more: a huge result is not cleaned from end to end
        var raw = text.Length > MaxResultChars * 8 ? text.ToString(text.Length - MaxResultChars * 8, MaxResultChars * 8) : text.ToString();
        var plain = Plain(SystemReminder().Replace(raw, "")).Trim('\n');
        var cut = plain.Length > MaxResultChars || raw.Length < text.Length;
        var line = Plain(command);
        return new TimelineResult(line.Length > MaxCommandChars ? line[..MaxCommandChars] + "…" : line,
            plain.Length > MaxResultChars ? plain[^MaxResultChars..] : plain, cut, True(block, "is_error"));
    }

    private static string Plain(string text) =>
        new(TerminalCodes().Replace(text, "").Replace("\r\n", "\n").Where(ch => ch is '\n' or '\t' || !char.IsControl(ch)).ToArray());
}
