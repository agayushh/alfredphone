using System.Diagnostics;
using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

/// <summary>An instruction for an idle session continues it with <c>claude --bg --resume</c>, as its folder's own session.</summary>
public sealed class SessionContinuerTests : IDisposable
{
    private const string Id = "0a1b2c3d-1111-2222-3333-444455556666", Copy = "db02d177-1111-2222-3333-444455556666";
    private readonly string _dir = Directory.CreateTempSubdirectory("alfred-continue-").FullName;
    private readonly List<ProcessStartInfo> _started = [];

    public SessionContinuerTests() => Status("1", Id, _dir);
    public void Dispose() => Directory.Delete(_dir, true);

    private void Status(string name, string id, string cwd)
    {
        Directory.CreateDirectory(Path.Combine(_dir, "sessions"));
        File.WriteAllText(Path.Combine(_dir, "sessions", name + ".json"), JsonSerializer.Serialize(new { sessionId = id, cwd }));
    }

    private SessionContinuer Make(int code = 0, string output = "note: session is already running\nbackgrounded · db02d177 · name\n  claude agents\n",
        string? cli = "/bin/claude", Func<Task>? wait = null, bool appears = true) => new()
    {
        FindCli = () => cli, Settle = TimeSpan.FromMilliseconds(300),
        Run = async (start, _) =>
        {
            lock (_started) _started.Add(start);
            if (wait is not null) await wait();
            if (appears) Status("2", Copy, _dir);
            return (code, output);
        },
    };

    [Fact]
    public async Task ItRunsInTheSessionsFolderOnItsAccountAndNamesTheNewSession()
    {
        Assert.Equal(new("claude:" + Copy, null), await Make().ContinueAsync(Id, "go on", _dir));
        var start = Assert.Single(_started);
        Assert.Equal(["--bg", "--resume", Id, "--", "go on"], start.ArgumentList);
        Assert.Equal(_dir, start.WorkingDirectory);
        Assert.Equal(_dir, start.Environment["CLAUDE_CONFIG_DIR"]);
        Assert.DoesNotContain("CLAUDECODE", start.Environment.Keys);
    }

    [Fact]
    public async Task ANewSessionRunsInTheChosenFolderAndResumesNothing()
    {
        var folder = Directory.CreateDirectory(Path.Combine(_dir, "shop")).FullName;
        Assert.Equal(new("claude:" + Copy, null), await Make().StartAsync(folder, "--help me", _dir));
        var start = Assert.Single(_started);
        Assert.Equal(["--bg", "--", "--help me"], start.ArgumentList);
        Assert.Equal(folder, start.WorkingDirectory);
        Assert.Equal(_dir, start.Environment["CLAUDE_CONFIG_DIR"]);
        Assert.Equal("start", (await Make().StartAsync(Path.Combine(_dir, "gone"), "x", _dir)).Error);
        Assert.Equal("trust", (await Make(1, "Workspace not trusted.").StartAsync(folder, "x", _dir)).Error);
    }

    [Theory]
    [InlineData("--dangerously-skip-permissions")]
    [InlineData("-p; rm -rf ~ $(id)")]
    public async Task WhatIsTypedIsOnlyEverThePrompt(string text)
    {
        await Make().ContinueAsync(Id, text, _dir);
        var args = Assert.Single(_started).ArgumentList;
        Assert.Equal(["--", text], args.TakeLast(2));
        Assert.Equal(5, args.Count);
    }

    [Fact]
    public async Task ItSaysWhyItCouldNot()
    {
        Assert.Equal("cli", (await Make(cli: null).ContinueAsync(Id, "x", _dir)).Error);
        Assert.Equal("trust", (await Make(1, "Workspace not trusted. Run `claude` in /x once").ContinueAsync(Id, "x", _dir)).Error);
        Assert.Equal("start", (await Make(1, "boom").ContinueAsync(Id, "x", _dir)).Error);
        Assert.Equal("start", (await Make(0, "something new").ContinueAsync(Id, "x", _dir)).Error);
        _started.Clear();
        Assert.Equal("start", (await Make().ContinueAsync("--resume", "x", _dir)).Error);
        Assert.Equal("start", (await Make().ContinueAsync(Guid.NewGuid().ToString(), "x", _dir)).Error); // no such session
        Status("1", Id, Path.Combine(_dir, "gone"));
        Assert.Equal("start", (await Make().ContinueAsync(Id, "x", _dir)).Error);
        Assert.Empty(_started);
    }

    [Fact]
    public async Task ItStartedEvenWhenTheNewSessionIsNotSeenYet() =>
        Assert.Equal(new(null, null), await Make(appears: false).ContinueAsync(Id, "x", _dir));

    [Fact]
    public async Task ASecondTapStartsNoSecondCopy()
    {
        var gate = new TaskCompletionSource();
        var continuer = Make(wait: () => gate.Task);
        var first = continuer.ContinueAsync(Id, "x", _dir);
        Assert.Equal("busy", (await continuer.ContinueAsync(Id, "x", _dir)).Error);
        gate.SetResult();
        Assert.Null((await first).Error);
        Assert.Null((await continuer.ContinueAsync(Id, "x", _dir)).Error);
    }

    [Fact]
    public async Task TheCommandIsNotWaitedForLongerThanItRunsAndItsServiceLives()
    {
        if (OperatingSystem.IsWindows()) return;
        // a child that keeps the output open, as Claude Code's background service may
        var cli = Path.Combine(_dir, "claude");
        File.WriteAllText(cli, "#!/bin/sh\nsleep 8 &\necho $! > \"$CLAUDE_CONFIG_DIR/pid\"\necho 'backgrounded · db02d177'\n");
        File.SetUnixFileMode(cli, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        Status("2", Copy, _dir);
        var watch = Stopwatch.StartNew();
        Assert.Equal(new("claude:" + Copy, null), await new SessionContinuer { FindCli = () => cli }.ContinueAsync(Id, "x", _dir));
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(6), watch.Elapsed.ToString());
        using var service = Process.GetProcessById(int.Parse(File.ReadAllText(Path.Combine(_dir, "pid"))));
        Assert.False(service.HasExited);
        service.Kill();
    }
}
