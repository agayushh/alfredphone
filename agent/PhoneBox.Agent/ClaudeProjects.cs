using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

/// <param name="Id">Stands for the folder in the phone's request, which so can only name one of this list.</param>
/// <param name="Where">The folder it is in, with ~ for the home folder.</param>
public sealed record ClaudeProject(string Id, string Name, string Where, [property: System.Text.Json.Serialization.JsonIgnore] string Path);

/// <summary>
/// The folders the phone may start a Claude Code session in: those the owner has already told Claude Code to trust on that
/// account, and that still exist. Read from Claude Code's own settings file, which is never written.
/// </summary>
public static partial class ClaudeProjects
{
    internal const int Max = 30;

    [GeneratedRegex("[^A-Za-z0-9]")]
    private static partial Regex NotInFolderName();

    /// <param name="claudeDir">The account's folder when it is not ~/.claude.</param>
    public static IReadOnlyList<ClaudeProject> Read(string? claudeDir, string? homeDir = null)
    {
        var home = homeDir ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var found = new List<(ClaudeProject Project, DateTime Used)>();
        try
        {
            using var file = new FileStream(Path.Combine(claudeDir ?? home, ".claude.json"), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var doc = JsonDocument.Parse(file);
            if (doc.RootElement.ValueKind != JsonValueKind.Object || !doc.RootElement.TryGetProperty("projects", out var projects)
                || projects.ValueKind != JsonValueKind.Object) return [];
            foreach (var p in projects.EnumerateObject())
            {
                if (p.Value.ValueKind != JsonValueKind.Object || !p.Value.TryGetProperty("hasTrustDialogAccepted", out var trusted)
                    || trusted.ValueKind != JsonValueKind.True) continue;
                var path = p.Name;
                // a worktree Claude Code made for one task is no project
                if (!Path.IsPathFullyQualified(path) || path.Replace('\\', '/').Contains("/.claude/worktrees/", StringComparison.Ordinal) || !Directory.Exists(path)) continue;
                var name = path == home ? "Home folder" : Path.GetFileName(path.TrimEnd('/', '\\'));
                if (name.Length == 0) continue; // the root of a drive
                found.Add((new ClaudeProject(Id(path), name, path == home ? "" : Short(Path.GetDirectoryName(path) ?? "", home), path),
                    Used(claudeDir ?? Path.Combine(home, ".claude"), path)));
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) { return []; } // being written, or none
        return found.OrderByDescending(f => f.Used).ThenBy(f => f.Project.Name, StringComparer.OrdinalIgnoreCase).Take(Max).Select(f => f.Project).ToList();
    }

    internal static string Id(string path) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(path)))[..16];

    private static string Short(string folder, string home) =>
        folder == home ? "~" : folder.StartsWith(home + Path.DirectorySeparatorChar, StringComparison.Ordinal) ? "~" + folder[home.Length..] : folder;

    /// <summary>When a session last began there: Claude Code keeps each folder's chats in a folder named after it.</summary>
    private static DateTime Used(string claudeDir, string path)
    {
        // a missing folder has a fixed date in 1601, so it sorts last
        try { return Directory.GetLastWriteTimeUtc(Path.Combine(claudeDir, "projects", NotInFolderName().Replace(path, "-"))); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return DateTime.MinValue; }
    }
}
