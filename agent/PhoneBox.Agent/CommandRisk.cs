using System.Globalization;
using System.Text.Json;

namespace PhoneBox.Agent;

/// <summary>
/// Whether a shell command Claude Code asks for is one plain command that only reads or prints. It is a label, not a
/// permission: the owner still answers every request. Everything is high risk unless each part of it is known: one program
/// from <see cref="Programs"/> by its bare name, options it is known to take without writing or starting anything, and no
/// shell syntax at all outside quotes. So chaining, pipes, redirection, substitution, variables, globs, assignments,
/// escapes, comments, several lines, unknown programs and unknown options all stay high risk.
/// </summary>
internal static class CommandRisk
{
    internal const int MaxLength = 2000;

    /// <summary>True unless the input is a command this class knows to be harmless.</summary>
    internal static bool IsHigh(JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object || !input.TryGetProperty("command", out var command) || command.ValueKind != JsonValueKind.String) return true;
        // Allow covers the whole input: a field such as dangerouslyDisableSandbox makes any command another request
        foreach (var p in input.EnumerateObject())
            if (p.Name is not ("command" or "description" or "timeout")) return true;
        return IsHigh(command.GetString()!);
    }

    internal static bool IsHigh(string command) =>
        Words(command) is not { Count: > 0 } words || !Programs.TryGetValue(words[0].Text, out var harmless) || words[0].Quoted
            || !harmless(words.Skip(1).Select(w => w.Text).ToArray());

    /// <summary>
    /// The words of one simple command, or null when there is anything in it that the shell would act on. Only plain letters,
    /// digits and a few signs may stand outside quotes; inside double quotes nothing that still means something there.
    /// </summary>
    internal static List<(string Text, bool Quoted)>? Words(string command)
    {
        if (command.Length is 0 or > MaxLength) return null;
        var words = new List<(string, bool)>();
        var word = new System.Text.StringBuilder();
        var (inWord, quoted) = (false, false);
        var quote = '\0';
        foreach (var c in command)
        {
            // a line break ends a command; control and invisible characters can make it read as something else
            if (c is not '\t' && (char.IsControl(c) || char.GetUnicodeCategory(c) is UnicodeCategory.Format or UnicodeCategory.LineSeparator
                or UnicodeCategory.ParagraphSeparator or UnicodeCategory.Surrogate or UnicodeCategory.PrivateUse or UnicodeCategory.OtherNotAssigned)) return null;
            if (quote != '\0')
            {
                if (c == quote) quote = '\0';
                else if (quote == '"' && c is ('$' or '`' or '\\')) return null;
                else word.Append(c);
            }
            else if (c is '\'' or '"') (quote, inWord, quoted) = (c, true, true);
            else if (c is ' ' or '\t')
            {
                if (inWord) words.Add((word.ToString(), quoted));
                word.Clear();
                (inWord, quoted) = (false, false);
            }
            else if (char.IsAsciiLetterOrDigit(c) || c is '.' or '/' or '_' or '-' or ':' or ',' or '+' or '@' or '%' or '=') { word.Append(c); inWord = true; }
            // a home folder at the start of a word, itself anywhere else (HEAD~1)
            else if (c == '~') { word.Append(c); inWord = true; }
            else return null;
        }
        if (quote != '\0') return null;
        if (inWord) words.Add((word.ToString(), quoted));
        return words;
    }

    private static bool Any(string[] args) => true;
    private static bool None(string[] args) => args.Length == 0;
    /// <summary>Only its version, so nothing of the project it stands in is run.</summary>
    private static bool Version(string[] args) => args is ["--version"];

    /// <summary>Every word that starts with "-" is one of these; anything else is a name to read. "--" is not understood.</summary>
    private static Func<string[], bool> Options(params string[] known) => args => args.All(a => !a.StartsWith('-') || known.Contains(a, StringComparer.Ordinal));

    private static readonly Dictionary<string, Func<string[], bool>> Programs = new(StringComparer.Ordinal)
    {
        // these print, and have no option that writes a file or starts a program
        ["echo"] = Any, ["ls"] = Any, ["cat"] = Any, ["head"] = Any, ["tail"] = Any, ["wc"] = Any, ["stat"] = Any, ["du"] = Any,
        ["df"] = Any, ["basename"] = Any, ["dirname"] = Any, ["realpath"] = Any, ["readlink"] = Any, ["which"] = Any,
        ["cut"] = Any, ["grep"] = Any, ["cmp"] = Any, ["sha256sum"] = Any, ["md5sum"] = Any, ["uname"] = Any,
        ["pwd"] = None, ["true"] = None, ["whoami"] = None, ["id"] = None, ["uptime"] = None, ["nproc"] = None, ["arch"] = None,
        ["hostname"] = None, // with a name it sets it
        ["date"] = args => args.All(a => a is "-u" or "-R" or "-I" || a.StartsWith('+')), // -s sets the clock, and so does a bare number
        ["sleep"] = args => args.Length == 1 && double.TryParse(args[0], NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out _),
        ["diff"] = args => args.All(a => !a.StartsWith("--", StringComparison.Ordinal)), // --to-file and the like are left out, not studied
        ["find"] = Find,
        ["git"] = Git,
        ["node"] = Version, ["npm"] = Version, ["python"] = Version, ["python3"] = Version, ["docker"] = Version, ["gh"] = Version,
        ["java"] = args => args is ["-version"] or ["--version"],
    };

    // -delete, -exec, -ok and -fprint are what makes find dangerous: only these tests are known
    private static readonly string[] FindTests = ["-name", "-iname", "-path", "-ipath", "-type", "-size", "-mtime", "-mmin", "-newer",
        "-maxdepth", "-mindepth", "-not", "-o", "-a", "-empty", "-prune", "-print", "-print0"];
    private static bool Find(string[] args) => args.All(a => !a.StartsWith('-') || FindTests.Contains(a, StringComparer.Ordinal) || a.Skip(1).All(char.IsAsciiDigit));

    private static readonly string[] GitReads = ["--stat", "--numstat", "--shortstat", "--name-only", "--name-status", "--cached", "--staged",
        "--short", "--porcelain", "--branch", "--oneline", "--graph", "--all", "--decorate", "--no-color", "--no-merges", "--", "-s", "-b", "-p", "-w", "-u"];

    /// <summary>
    /// The commands of git that only read. Its options before the command (-c, -C, --exec-path) can start programs and are not
    /// known here; nor is --output, which writes a file.
    /// </summary>
    private static bool Git(string[] args)
    {
        if (args is ["--version"]) return true;
        if (args.Length == 0) return false;
        var rest = args[1..];
        return args[0] switch
        {
            "status" or "log" or "show" or "diff" => rest.All(a => !a.StartsWith('-') || GitReads.Contains(a, StringComparer.Ordinal)
                || (a.Length > 1 && a.Skip(1).All(char.IsAsciiDigit)) || (a.StartsWith("-n", StringComparison.Ordinal) && a.Skip(2).All(char.IsAsciiDigit))),
            // with a name these make, move or remove one
            "branch" => rest.All(a => a is "-a" or "-r" or "-v" or "-vv" or "--all" or "--show-current"),
            "remote" => rest is [] or ["-v"],
            "tag" => rest is [] or ["-l"] or ["--list"],
            "stash" => rest is ["list"],
            "worktree" => rest is ["list"],
            "rev-parse" => rest.All(a => !a.StartsWith('-') || a is "--short" or "--abbrev-ref" or "--show-toplevel" or "--verify"),
            "ls-files" => Options()(rest),
            "blame" => Options("-w")(rest),
            _ => false,
        };
    }
}
