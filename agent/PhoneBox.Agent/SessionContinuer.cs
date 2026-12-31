using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

/// <summary>
/// Continues an idle Claude Code session with an instruction typed on the phone, through Claude Code's own background
/// sessions (<c>claude --bg --resume</c>). A session still open in a terminal is left as it is: Claude Code starts a copy of it.
/// The copy runs under the permission mode a new session in that folder has, and its prompts go through the same hooks.
/// A new session starts the same way, without the resume. The text is never logged.
/// </summary>
public sealed partial class SessionContinuer
{
    /// <param name="Session">The id of the session that runs now ("claude:…"), when it could be found in time.</param>
    /// <param name="Error">trust: the folder is not trusted yet · cli: no Claude CLI · busy: one is being started · start: anything else.</param>
    public sealed record Outcome(string? Session, string? Error);

    internal static readonly TimeSpan Limit = TimeSpan.FromSeconds(25);
    private readonly HashSet<string> _starting = new(StringComparer.Ordinal);

    internal Func<string?> FindCli { get; init; } = AlfredAssistant.FindClaude;
    internal Func<ProcessStartInfo, TimeSpan, Task<(int Code, string Output)>> Run { get; init; } = RunAsync;
    /// <summary>How long the new session's status file is waited for.</summary>
    internal TimeSpan Settle { get; init; } = TimeSpan.FromSeconds(4);

    [GeneratedRegex(@"^backgrounded · ([0-9a-f]{8})\b", RegexOptions.Multiline)]
    private static partial Regex Started();

    /// <param name="claudeDir">The account's folder when it is not ~/.claude.</param>
    public async Task<Outcome> ContinueAsync(string session, string text, string? claudeDir)
    {
        if (!Guid.TryParseExact(session, "D", out _)) return new(null, "start");
        return await LaunchAsync(session, session, text, claudeDir, sessions => Read(sessions).FirstOrDefault(s => s.Id == session).Cwd);
    }

    /// <summary>Starts a new session in <paramref name="cwd"/>, one at a time.</summary>
    public Task<Outcome> StartAsync(string cwd, string text, string? claudeDir) => LaunchAsync("new", null, text, claudeDir, _ => cwd);

    private async Task<Outcome> LaunchAsync(string key, string? resume, string text, string? claudeDir, Func<string, string?> folder)
    {
        if (FindCli() is not { } cli) return new(null, "cli");
        lock (_starting) if (!_starting.Add(key)) return new(null, "busy"); // a second tap must not start a second one
        try
        {
            var sessions = Path.Combine(claudeDir ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".claude"), "sessions");
            if (folder(sessions) is not { Length: > 0 } cwd || !Directory.Exists(cwd)) return new(null, "start");
            var (code, output) = await Run(StartInfo(cli, resume, text, cwd, claudeDir), Limit);
            if (code != 0) return new(null, output.Contains("not trusted", StringComparison.Ordinal) ? "trust" : "start");
            if (Started().Match(output) is not { Success: true } m) return new(null, "start");
            var until = Environment.TickCount64 + (long)Settle.TotalMilliseconds;
            while (true)
            {
                if (Read(sessions).FirstOrDefault(s => s.Id.StartsWith(m.Groups[1].Value, StringComparison.Ordinal)).Id is { } id) return new("claude:" + id, null);
                if (Environment.TickCount64 >= until) return new(null, null);
                await Task.Delay(200);
            }
        }
        catch (Exception ex) when (ex is IOException or System.ComponentModel.Win32Exception or UnauthorizedAccessException or TimeoutException)
        {
            return new(null, "start");
        }
        finally { lock (_starting) _starting.Remove(key); }
    }

    internal static ProcessStartInfo StartInfo(string cli, string? resume, string text, string cwd, string? claudeDir)
    {
        var start = new ProcessStartInfo(cli) { WorkingDirectory = cwd };
        // after "--" the text is only ever the prompt, also when it starts with a dash
        foreach (var arg in resume is null ? new[] { "--bg", "--", text } : ["--bg", "--resume", resume, "--", text]) start.ArgumentList.Add(arg);
        AlfredAssistant.CleanEnvironment(start, claudeDir);
        return start;
    }

    /// <summary>The running sessions' ids and folders, from the status files Claude Code writes.</summary>
    private static IEnumerable<(string Id, string? Cwd)> Read(string folder)
    {
        if (!Directory.Exists(folder)) yield break;
        foreach (var file in Directory.EnumerateFiles(folder, "*.json"))
        {
            (string, string?) row;
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(file));
                if (doc.RootElement.ValueKind != JsonValueKind.Object || Text(doc.RootElement, "sessionId") is not { } id) continue;
                row = (id, Text(doc.RootElement, "cwd"));
            }
            catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException) { continue; } // being written, or gone
            yield return row;
        }
        static string? Text(JsonElement o, string name) => o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    }

    /// <summary>
    /// Not <see cref="ToolProcess"/>: Claude Code leaves its background service running, which must not be waited for, nor be
    /// killed with the command that started it.
    /// </summary>
    private static async Task<(int, string)> RunAsync(ProcessStartInfo start, TimeSpan limit)
    {
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardInput = start.RedirectStandardOutput = start.RedirectStandardError = true;
        using var process = Process.Start(start) ?? throw new IOException("Could not start the Claude CLI");
        var said = new System.Text.StringBuilder();
        void Keep(object _, DataReceivedEventArgs e) { if (e.Data is { } line) lock (said) if (said.Length < 8000) said.Append(line).Append('\n'); }
        process.OutputDataReceived += Keep;
        process.ErrorDataReceived += Keep;
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        process.StandardInput.Close();
        using var deadline = new CancellationTokenSource(limit);
        try
        {
            // the exit alone: WaitForExitAsync also waits for the pipes, which the background service may have inherited
            while (!process.HasExited) await Task.Delay(50, deadline.Token);
            await Task.Delay(100, CancellationToken.None); // its last lines
        }
        catch (OperationCanceledException)
        {
            try { process.Kill(); } catch (InvalidOperationException) { }
            throw new TimeoutException();
        }
        lock (said) return (process.ExitCode, said.ToString());
    }
}
