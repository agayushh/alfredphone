# Alfred

A desk panel on an Android phone for a developer's computer: a large clock with an always-on display, both of your
Claude accounts with their limits and sessions, AI permission prompts, a to-do list, pull requests, shortcuts and media,
a focus timer, and a small assistant (Alfred) by text or voice.

This is a personal fork of [PhoneBox](https://github.com/ersinkoc/phonebox) (MIT, see [LICENSE](LICENSE)). The Android
shell and the agent are PhoneBox's; the panel is new. It installs beside PhoneBox: app id `com.agayushh.alfred`, agent
settings in `~/.config/Alfred`, local port 8775. It never updates itself. PhoneBox's install scripts in this repository
(`setup.sh`, `setup.ps1`, `scripts/`) install upstream releases: do not use them for Alfred. The interface is English only.

## Build and run

The agent needs the .NET 10 SDK; the app needs JDK 17 and Android SDK platform 36.

```bash
# the agent (Linux)
dotnet publish agent/PhoneBox.Agent -c Release -f net10.0 -r linux-x64 --self-contained true \
  -p:PublishSingleFile=true -o ~/.local/share/Alfred/app
~/.local/share/Alfred/app/PhoneBoxAgent

# the app
cd android && ./gradlew assembleGithubDebug
adb install -r app/build/outputs/apk/github/debug/app-github-debug.apk
```

- The panel is at `http://127.0.0.1:8775/`; the full settings page (shortcuts, integrations, phones) at `/advanced`.
- Plug the phone in with USB debugging on, then press **Trust** in the panel on the computer (or under
  `/advanced` › Phone connection).
- Both apps reach their agent through the phone's port 8765 over USB. If a PhoneBox agent runs too, stop it while the
  phone is used with Alfred over the cable, or the two keep replacing each other's `adb reverse` rule.
- For permission prompts, install the Claude Code hooks from Alfred's `/advanced` page. They then point at Alfred.

## Two Claude accounts

`~/.claude` is the first account; add the second one to `~/.config/Alfred/config.json` (merge into the `claude` section):

```json
{
  "claude": {
    "shareSessionTitles": true,
    "extraCredentialDirs": [ { "label": "Personal", "dir": "~/.claude-personal" } ]
  }
}
```

Sign in to it once with `CLAUDE_CONFIG_DIR=~/.claude-personal claude`. `shareSessionTitles` shows each chat's title on
the phone; leave it out to show project folders only.

## Claude Code from the phone

Tap a Claude Code session in Home or Claude to open it: its messages and steps in order, and what runs now. These switches
are on the computer, at `/advanced` under Claude Code, and all of them are off until you turn them on:

| Setting | `claude.` | What it does |
| --- | --- | --- |
| Show the conversation on the phone | `shareConversation` | messages and steps in the session screen |
| Also show commands and what they printed | `shareResults` | each command line and the last 2,000 characters of its output |
| Send instructions from the phone | `instructions` | a text field in the session screen; the text goes in when the current turn ends, or continues an idle session in the background. Also starts new sessions |
| Answer Claude Code's questions on the phone | `answerQuestions` | up to four questions at once, with one or several choices |
| Also type your own answer | `typedAnswers` | a text field under each question |

- An instruction is only *queued* until the session's `Stop` hook takes it, and the screen says which. An idle session has no
  turn that could end, so Alfred continues it with Claude Code's own background sessions (`claude --bg --resume`). If it is
  still open in a terminal, a copy goes on and the terminal stays as it is; `claude agents` lists it. The hooks must be installed.
- **New session:** *New* beside an account starts one in the background (`claude --bg`) with the task you type, under the same
  switch. The list holds only folders you already trusted in Claude Code on that account, and what the session asks comes to the phone.
- **Prompts while Alfred is not open:** Customise › Prompts on the phone (off by default) shows them as Android notifications,
  over one idle connection. An ordinary request can be allowed or denied there, a high-risk one opens Alfred. Allow needs an
  unlocked phone. The panel keeps its own connection while it is in front.
- **Claude finished:** the same connection tells you once when a turn of a minute or more ends, or an API error stops one. Not
  while helpers Claude started still work, nor for a session on another machine. Its switch is under Customise › Prompts. For the
  errors, press *Install hook* once more if you installed the hooks before this.
- **The computer needs you:** also there, once each: less than 5 GB free on the disk (again below 2 GB), the charger without power
  for a minute or two, the battery at 20% and 10%, and power coming back. When the computer has not answered for ten minutes while the
  phone has internet, the app says so by itself; a sleeping phone looks every quarter of an hour, so that can take half an hour.
- **High risk** marks every request but known read-only tools and single, plain commands that only read or print
  (`echo hello`, `git status`). Anything with chaining, redirection, substitution, an unknown program or a write stays high risk.
- **Cloud sessions** (claude.ai/code, `claude --cloud`, scheduled tasks): Claude Code
  [documents](https://code.claude.com/docs/en/claude-code-on-the-web) no way for another program to list them or read their
  results. Add one by its link in the Claude view: it opens in the Claude app or browser, with the state of the branch or pull
  request it pushed, read through `gh`.

## Alfred, the assistant

A question runs the Claude CLI on the computer once (`claude-haiku-5-5`, no tools, no settings, no files), on the account
chosen in Customise (by default "Personal"), and counts against that account's limits. It is sent your question, the
to-do list, both accounts' limits, the sessions' project and status, pull request counts and your shortcuts' names.
Session titles go only for sessions of the account the question is sent on. It can change the to-do list, open a view,
start the focus timer, change the look and run a shortcut of yours (never a `builtin:` one such as lock).

## Tests

```bash
dotnet test agent/PhoneBox.Agent.Tests
cd android && ./gradlew testGithubDebugUnitTest testPlayDebugUnitTest
cd tools/alfred-tests && npm install && npx playwright install chromium && npx playwright test
```

The browser tests run the panel against a mock computer and write the pictures in
[docs/screenshots/alfred](docs/screenshots/alfred).
