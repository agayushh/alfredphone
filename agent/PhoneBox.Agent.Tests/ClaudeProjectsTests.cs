using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

/// <summary>A session is started from the phone only in a folder the owner already trusted in Claude Code, on that account.</summary>
public sealed class ClaudeProjectsTests : IDisposable
{
    private readonly string _home = Directory.CreateTempSubdirectory("alfred-projects-").FullName;
    public void Dispose() => Directory.Delete(_home, true);

    private string Folder(params string[] parts) => Directory.CreateDirectory(Path.Combine([_home, .. parts])).FullName;
    private void Settings(string dir, params (string Path, object Value)[] projects) =>
        File.WriteAllText(Path.Combine(dir, ".claude.json"), JsonSerializer.Serialize(new { projects = projects.ToDictionary(p => p.Path, p => p.Value) }));
    private static readonly object Trusted = new { hasTrustDialogAccepted = true };

    [Fact]
    public void OnlyTrustedFoldersThatExistAreListedAndTheLastUsedComesFirst()
    {
        string shop = Folder("work", "shop"), notes = Folder("notes"), secret = Folder("secret"), tree = Folder("work", "shop", ".claude", "worktrees", "x");
        Settings(_home, (shop, Trusted), (notes, Trusted), (secret, new { hasTrustDialogAccepted = false }), (tree, Trusted), (_home, Trusted),
            (Folder("odd"), new { hasTrustDialogAccepted = "true" }), (Path.Combine(_home, "gone"), Trusted), ("relative", Trusted));
        var chats = Folder(".claude", "projects", System.Text.RegularExpressions.Regex.Replace(notes, "[^A-Za-z0-9]", "-"));
        Directory.SetLastWriteTimeUtc(chats, DateTime.UtcNow);
        var list = ClaudeProjects.Read(null, _home);
        Assert.Equal(["notes", "Home folder", "shop"], list.Select(p => p.Name));
        Assert.Equal(["~", "", "~" + Path.DirectorySeparatorChar + "work"], list.Select(p => p.Where));
        Assert.Equal(shop, list[2].Path);
        // what the phone is told holds no full path
        Assert.DoesNotContain(_home, JsonSerializer.Serialize(list, JsonSerializerOptions.Web));
    }

    [Fact]
    public void AnotherAccountHasItsOwnList()
    {
        var personal = Folder(".claude-personal");
        Settings(_home, (Folder("work"), Trusted));
        Settings(personal, (Folder("blog"), Trusted));
        Assert.Equal("blog", Assert.Single(ClaudeProjects.Read(personal, _home)).Name);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("{")]
    [InlineData("[]")]
    [InlineData("""{"projects":[]}""")]
    public void AFileThatCannotBeReadOffersNothing(string? text)
    {
        if (text is not null) File.WriteAllText(Path.Combine(_home, ".claude.json"), text);
        Assert.Empty(ClaudeProjects.Read(null, _home));
    }

    [Fact]
    public void AnAccountMustBeKnownSwitchedOnAndHaveTheHooks()
    {
        var personal = Folder(".claude-personal");
        var c = new ClaudeConfig { ExtraCredentialDirs = [new ClaudeCredentialDir { Label = "Personal", Dir = personal }] };
        Assert.Equal("off", AlfredRemoteApi.Startable(c, "claude@Personal", out _));
        c.Instructions = true;
        Assert.Equal("account", AlfredRemoteApi.Startable(c, "claude@Other", out _));
        Assert.Equal("account", AlfredRemoteApi.Startable(c, null, out _));
        Assert.Equal("hook", AlfredRemoteApi.Startable(c, "claude@Personal", out _));
        Assert.Null(ClaudeHook.Configure(true, 8775, 90, Path.Combine(personal, "settings.json")));
        Assert.Null(AlfredRemoteApi.Startable(c, "claude@Personal", out var dir));
        Assert.Equal(personal, dir);
    }
}
