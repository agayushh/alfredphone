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
