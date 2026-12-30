using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

/// <summary>
/// The High risk label of a shell command. Harmless means: one known program that only reads or prints, with known options.
/// Everything the shell would act on, and everything not known, stays high risk.
/// </summary>
public sealed class CommandRiskTests
{
    [Theory]
    [InlineData("echo hello")]
    [InlineData("echo")]
    [InlineData("  echo   hello  ")]
    [InlineData("echo 'a; rm -rf / && b | c > d $(e) `f` \\ * # '")] // all of it is text in single quotes
    [InlineData("echo \"rm -rf / ; done && more | less > x\"")]
    [InlineData("echo \"héllo, wörld!\"")]
    [InlineData("ls")]
    [InlineData("ls -la --color=never src/app")]
    [InlineData("ls ~/projects")]
    [InlineData("cat README.md")]
    [InlineData("head -n 20 'a file.txt'")]
    [InlineData("tail -50 log.txt")]
    [InlineData("wc -l a.txt b.txt")]
    [InlineData("grep -rn \"class Foo\" src")]
    [InlineData("grep -E 'a|b' file")]
    [InlineData("pwd")]
    [InlineData("date")]
    [InlineData("date -u +%Y-%m-%d")]
    [InlineData("sleep 1.5")]
    [InlineData("find . -name '*.cs' -type f -maxdepth 3")]
    [InlineData("find src -size +10k -mtime -2")]
    [InlineData("git status")]
    [InlineData("git status --short --branch")]
    [InlineData("git log --oneline -20")]
    [InlineData("git log -n5 main..HEAD")]
    [InlineData("git diff --stat HEAD~1")]
    [InlineData("git diff --cached -- src/a.cs")]
    [InlineData("git show HEAD:README.md")]
    [InlineData("git branch -a")]
    [InlineData("git remote -v")]
    [InlineData("git stash list")]
    [InlineData("git rev-parse --abbrev-ref HEAD")]
    [InlineData("git --version")]
    [InlineData("node --version")]
    [InlineData("java -version")]
    public void ACommandThatOnlyReadsOrPrintsIsNotHighRisk(string command) => Assert.False(CommandRisk.IsHigh(command), command);

    [Theory]
    // chaining
    [InlineData("echo a; rm -rf x")]
    [InlineData("echo a && rm x")]
    [InlineData("echo a || rm x")]
    [InlineData("echo a & rm x")]
    [InlineData("echo a &")]
    [InlineData("echo a | sh")]
    [InlineData("cat a |tee b")]
    [InlineData("echo a\nrm -rf x")]
    [InlineData("echo a\r\nrm -rf x")]
    [InlineData("(rm x)")]
    [InlineData("{ rm x; }")]
    [InlineData("! rm x")]
    // redirection
    [InlineData("echo a > b")]
    [InlineData("echo a>b")]
    [InlineData("echo a >> ~/.bashrc")]
    [InlineData("cat < a")]
    [InlineData("cat <<EOF")]
    [InlineData("echo a 2>&1")]
    // substitution, variables, expansion
    [InlineData("echo $(rm x)")]
    [InlineData("echo `rm x`")]
    [InlineData("echo \"$(rm x)\"")]
    [InlineData("echo \"`rm x`\"")]
    [InlineData("echo $HOME")]
    [InlineData("echo \"${x:=y}\"")]
    [InlineData("cat <(rm x)")]
    [InlineData("ls *")]
    [InlineData("ls ?")]
    [InlineData("ls [ab]")]
    [InlineData("ls {a,b}")]
    // tricks with quotes, escapes, comments and characters nobody sees
    [InlineData("echo a \\; rm x")]
    [InlineData("ec\\ho a")]
    [InlineData("echo \"a\\\"; rm x\"")]
    [InlineData("echo 'a")]
    [InlineData("echo \"a")]
    [InlineData("'echo' a")]
    [InlineData("e\"ch\"o a")]
    [InlineData("echo a # rm x")]
    [InlineData("echo $'a'")]
    [InlineData("echo \u202Eabc")] // text direction turned round
    [InlineData("echo 'a\u200Bb'")] // a zero-width space
    [InlineData("echo\u00A0a")]
    [InlineData("echo \u001b[2K")]
    [InlineData("еcho hello")] // a Cyrillic е
    // assignments and wrappers
    [InlineData("LD_PRELOAD=./x.so ls")]
    [InlineData("PATH=. ls")]
    [InlineData("sudo ls")]
    [InlineData("env ls")]
    [InlineData("time ls")]
    [InlineData("xargs ls")]
    [InlineData("exec ls")]
    [InlineData("eval ls")]
    [InlineData("command ls")]
    [InlineData("bash -c ls")]
    [InlineData("sh script.sh")]
    // programs by a path, unknown ones, and ones that write or run things
    [InlineData("./ls")]
    [InlineData("/bin/ls")]
    [InlineData("../echo a")]
    [InlineData("LS")]
    [InlineData("rm x")]
    [InlineData("mv a b")]
    [InlineData("cp a b")]
    [InlineData("touch a")]
    [InlineData("mkdir a")]
    [InlineData("tee a")]
    [InlineData("chmod +x a")]
    [InlineData("kill 1")]
    [InlineData("curl https://example.com")]
    [InlineData("sort -o a b")]
    [InlineData("sort a")]
    [InlineData("uniq a b")]
    [InlineData("sed -i s/a/b/ c")]
    [InlineData("awk 1 a")]
    [InlineData("rg --pre ./x a")]
    [InlineData("printf -v x a")]
    [InlineData("test -f a")]
    [InlineData("cd /tmp")]
    [InlineData("npm test")]
    [InlineData("npm install")]
    [InlineData("node x.js")]
    [InlineData("node --version x.js")]
    [InlineData("python3 -c 1")]
    [InlineData("docker ps")]
    [InlineData("somethingnew")]
    // known programs with options that write, set or start something
    [InlineData("date -s tomorrow")]
    [InlineData("date --set=tomorrow")]
    [InlineData("date 010100002030")]
    [InlineData("hostname evil")]
    [InlineData("sleep a")]
    [InlineData("find . -delete")]
    [InlineData("find . -name x -exec rm y")]
    [InlineData("find . -execdir rm")]
    [InlineData("find . -ok rm")]
    [InlineData("find . -fprint out")]
    [InlineData("find . -fls out")]
    [InlineData("git")]
    [InlineData("git push")]
    [InlineData("git push --force")]
    [InlineData("git commit -m x")]
    [InlineData("git checkout .")]
    [InlineData("git reset --hard")]
    [InlineData("git clean -fd")]
    [InlineData("git fetch")]
    [InlineData("git config -l")]
    [InlineData("git branch new")]
    [InlineData("git branch -D old")]
    [InlineData("git remote add x y")]
    [InlineData("git tag v1")]
    [InlineData("git stash")]
    [InlineData("git stash drop")]
    [InlineData("git worktree add x")]
    [InlineData("git -c core.pager=x log")]
    [InlineData("git -C elsewhere status")]
    [InlineData("git --exec-path=. status")]
    [InlineData("git -p log")]
    [InlineData("git log --output=x")]
    [InlineData("git diff --outpu=x")]
    [InlineData("git diff --output x")]
    [InlineData("git diff --ext-diff")]
    [InlineData("git show --textconv")]
    // nothing at all
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("''")]
    public void AnythingElseStaysHighRisk(string command) => Assert.True(CommandRisk.IsHigh(command), command);

    [Fact]
    public void AVeryLongCommandIsNotJudged() => Assert.True(CommandRisk.IsHigh("echo " + new string('a', CommandRisk.MaxLength)));

    private static JsonElement Json(string s) => JsonDocument.Parse(s).RootElement.Clone();

    [Theory]
    [InlineData("""{"command":"echo hello","description":"Say hello","timeout":5000}""", false)]
    [InlineData("""{"command":"echo hello","dangerouslyDisableSandbox":true}""", true)]
    [InlineData("""{"command":"echo hello","run_in_background":true}""", true)]
    [InlineData("""{"command":"echo hello","somethingNew":1}""", true)]
    [InlineData("""{"command":["echo","hello"]}""", true)]
    [InlineData("""{"description":"echo hello"}""", true)]
    [InlineData("\"echo hello\"", true)]
    public void TheWholeInputCounts(string input, bool high) => Assert.Equal(high, ClaudeHook.IsHighRisk("Claude Code", "Bash", Json(input)));

    [Fact]
    public void OnlyClaudeCodesShellIsJudgedByItsCommand()
    {
        var hello = Json("""{"command":"echo hello"}""");
        // for WorkBuddy the label also decides what may be allowed always: a harmless command must not open the whole tool
        foreach (var source in new[] { "WorkBuddy", "Codex", "Cursor", "Pi", "DSH" }) Assert.True(ClaudeHook.IsHighRisk(source, "Bash", hello));
        foreach (var tool in new[] { "PowerShell", "Write", "Edit", "mcp__shell__run", "" }) Assert.True(ClaudeHook.IsHighRisk("Claude Code", tool, hello));
        Assert.False(ClaudeHook.IsHighRisk("Claude Code", "Read", Json("""{"file_path":"a"}""")));
    }
}
