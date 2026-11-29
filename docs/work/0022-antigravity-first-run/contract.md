# Helper contract for the desktop apps

Implemented in `src/antigravity-cli/desktop.js` and `src/cli.js`; tested in `test/antigravity-cli-desktop.test.js`. Both apps must follow it exactly.

## Commands

| Command | Standard input | Output (JSON, one object per line) | Effects |
|---|---|---|---|
| `dshproxy agy status` | none | status | none, offline |
| `dshproxy agy plan` | none | plan | none, offline |
| `dshproxy agy setup --progress` | `{"consent":"<plan.consent>"}` then close | zero or more `{"progress":"…"}` lines, then one status line with `stage` | the whole setup |
| `dshproxy agy setup` | nothing | one status line with `stage` | the whole setup, after a system dialog |
| `dshproxy agy connect` | none | status (no `stage`) | re-reads the model list of an enabled CLI |
| `dshproxy agy off` | none | status | disables; does not uninstall |

No flag, argument or environment variable grants consent. Unknown arguments are a usage error (non-zero exit).

**plan**: `{"installed":bool,"enabled":bool,"executable":string,"install":null|{"version":string,"url":string,"bytes":number,"executable":string},"consent":"<64 hex>"}`. `install` is null when a CLI is already present.

**status**: `{"installed":bool,"executable":string|null,"enabled":bool,"revision":string|null,"models":[{"id":string,"name":string}],"stage":string,"detail":string?}`. `detail` is Google's own short wording, already bounded to 200 characters and stripped of control and direction characters; show it as quoted plain text only.

**progress** values, in the order they can occur: `installing`, `checking`, `signing-in`, `testing`.

Exit code 0 with a status line for every stage below. A non-zero exit, no parsable last line, or a killed process means "did not finish".

## Stages

| `stage` | Meaning | `enabled` |
|---|---|---|
| `ready` | Models are connected and Google answered the test message | true |
| `test-failed` | Connected, but the test reply was not the expected answer (`detail`) | true |
| `plugin-missing` | Connected, but Harness does not have the DSHProxy plugin | true |
| `declined` | The person said no (system-dialog path only) | false |
| `changed` | The answer was for a different plan, or the connection changed meanwhile | false |
| `busy` | Another setup is running | false |
| `install-failed` | Download or installation failed | false |
| `repair-needed` | An existing `agy` could not be verified | false |
| `sign-in-needed` | Google sign-in did not finish (`detail` may say why) | false |
| `verification-needed` | Google wants the account verified first (`detail`) | false |
| `no-models` | The CLI could not list the account's models | false |

## What an app does

1. **When to offer.** Right after an Antigravity proxy account is connected successfully, and when the person chooses Connect in the Antigravity CLI section. Not at startup, not when opening a tab, not for other accounts, not when `status.enabled` is already true. When enabled, the section's action is **Refresh models** (`agy connect`).
2. **Ask in the app's own window.** Run `agy plan`. If `enabled`, stop. Show one alert built only from the plan; the default and Escape action is Cancel. It does not close by itself.
   - Title: `Set up Google Antigravity CLI?`
   - Numbered steps: when `install` is not null: `Download and install Google Antigravity CLI <version>` with `Source: <url>`, `Download size: <bytes> bytes`, `Install at: <install.executable>`; otherwise `Use the Google Antigravity CLI already installed` with `Program: <executable>`. Then `Open Google's sign-in if you are not signed in. You sign in yourself; DSHProxy does not see your password.`, `Read your account's model list.`, `Send one short test message. This uses a little of your Google quota.`
   - Buttons: `Cancel` (default), `Set up`.
3. **Run.** On `Set up`, start `agy setup --progress` with `{"consent":"<plan.consent>"}` on standard input and close it. Allow at least 30 minutes; sign-in has no deadline of its own. Show the progress sentence for each `progress` line and a `Cancel` control that ends the process (and its children).
4. **Finish.** Show the stage sentence and its one action. A retry may reuse the answer already given only if a fresh `agy plan` returns the same `consent` digest; otherwise ask again. On Cancel in the alert nothing is run and the note is the `declined` sentence.
5. **The proxy account is never affected** by any of this, whatever the ending.

## Sentences (same on both platforms)

Progress:
- `installing`: `Downloading and installing Google's CLI…`
- `checking`: `Checking the CLI…`
- `signing-in`: `Waiting for you to sign in to Google in your browser…`
- `testing`: `Sending a test message…`

Stage → sentence → action:
- `ready`: `Antigravity CLI is ready. In Harness, choose Antigravity CLI (DSHProxy) in the model picker.` → `Done`
- `test-failed`: `Connected, but Google did not answer the test message as expected: “<detail>”. Try a message in Harness.` (without the quoted part when `detail` is empty) → `Done`
- `plugin-missing`: `Connected, but Harness does not have the DSHProxy plugin yet. Install it on the DeepSeek Harness tab, then restart Harness.` → `Done`
- `declined`: `Antigravity CLI was not set up. Your proxy account is unchanged.` → `Set up…`
- `changed`: `Something changed while setup was starting. Try again.` → `Try again`
- `busy`: `Another Antigravity CLI setup is already running.` → `Done`
- `install-failed`: `Google's CLI could not be downloaded or installed. Check your connection and try again.` → `Try again`
- `repair-needed`: `The agy program already on this computer could not be verified. Reinstall Google Antigravity CLI, then try again.` → `Try again`
- `sign-in-needed`: `Google sign-in did not finish. Try again and complete the sign-in in your browser.` → `Try again`
- `verification-needed`: `Google needs you to verify your account before it will answer. Open Terminal, run agy, follow “Verify your account”, then check again.` → `Check again`
- `no-models`: `Google's CLI is installed but could not list your account's models. Try again.` → `Try again`
- did not finish: `Setup did not finish. Check status, then try again. Your proxy account is unchanged.` → `Try again`
