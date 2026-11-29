# Antigravity CLI: first-run setup that works without help

Status: approved by the owner 29 Nov 2026 ("go": all three decisions as recommended). Implementation state is in [ledger.md](ledger.md).

## Goal

A person who connects Antigravity in the DSHProxy app ends up chatting with an Antigravity CLI model in Harness without a terminal command, a second attempt, or outside help. Every stop on the way tells them what is needed next.

## What the first real run showed (28 Nov 2026, macOS, CLI 1.5.19)

| # | What happened | Evidence | State |
|---|---|---|---|
| 1 | Connecting the Antigravity account offered no CLI setup | owner report | fixed in 0021, macOS built, Windows unbuilt |
| 2 | Three setup runs ended "Off" although the owner wanted to continue | Google's logs show one discovery attempt (20:25, right after install) and no sign-in terminal ever opened by setup; so the sign-in dialog in run 1 and the connect dialog in runs 2 and 3 were never approved | **open** |
| 3 | "Off" after a lapsed dialog looks the same as "Off" after Cancel | `agy setup` exits 0 with plain status in both cases; dialogs dismiss themselves after 85 s | **open** |
| 4 | Sign-in is a terminal program the person must recognise and finish within 180 s | `setup.js` polls discovery, then `SETUP_TIMEOUT` | **open** |
| 5 | Models were listed and enabled, but Google refused every request until the account was verified; the chat showed only "⚠ Verification Required" | HTTP 403 `VALIDATION_REQUIRED` in Google's log; adapter passed the text through as a normal reply | **open** |
| 6 | Harness would not switch to a CLI model | missing context window | fixed |
| 7 | The first message of a session was refused | `skill-catalog`, `user-approval` not treated as host context | fixed |
| 8 | Turns needed the Ask policy and two questions each | owner's default sessions never ask | removed (decision 0012) |
| 9 | `/antigravity-setup` in Harness still needs the Ask policy | `unrestricted` default | **open** |

Why the dialogs in row 2 went unanswered is not proven. The likely cause is that a dialog raised by a background `osascript` child does not reliably come to the front and then removes itself; this must be reproduced before it is "fixed".

## Facts from Google's documentation that change the design

Source: https://antigravity.google/docs/ide/extensions/acp/ (read 29 Nov 2026).

- Without credentials, ACP requests fail with `Authentication required` (code -32000) and the client may ask the agent to sign in. Method `oauth-personal` "opens a browser sign-in for a personal Google account". `initialize` from 1.5.19 advertises it.
- `agy acp --login` signs in from a terminal and exits; documented for machines without a browser.

So DSHProxy can start Google's sign-in itself, in the browser, and learn when it finished. No terminal program and no fixed wait. Not yet tried against the real CLI.

## Proposed behaviour

1. **One decision, in sight.** One consent covers the whole setup: download and install the pinned CLI if missing, open Google's sign-in if needed, read the model list, send one test message. It names the source, size and install path. It does not dismiss itself.
   - In the desktop apps the consent is the app's own alert, in the window the person is using.
   - From the command line and `/antigravity-setup` it stays an operating-system dialog, brought to the front, without the 85 s limit.
2. **Offered at the right moment.** After an Antigravity account is connected, the app shows that consent directly (both platforms), not a button to find. Never at startup, never for other accounts, never when the CLI is already connected.
3. **Sign-in in the browser.** Setup asks the CLI to sign in (`oauth-personal`), waits for the result for as long as the person needs, and can be cancelled. The terminal (`agy acp --login`) is the fallback when that fails.
4. **A readiness check that catches Google's refusals.** Setup ends by sending one short test message. A normal answer means ready. Anything else is shown as Google's own words with the next step; "Verification Required" gets specific guidance.
5. **Every ending is named.** `agy setup` reports a stage: `ready`, `test-failed`, `plugin-missing`, `declined`, `changed`, `busy`, `install-failed`, `repair-needed`, `sign-in-needed`, `verification-needed`, `no-models`. Both apps show a sentence and one button for each ([contract](contract.md)).
6. **Harness side checked.** The final step confirms the DSHProxy plugin is installed in Harness. Models appear in a running Harness without a restart (the plugin already watches the catalog file). Whether a running Harness has loaded a plugin installed while it was open cannot be read from outside, so there is no "restart needed" stage; the `plugin-missing` sentence says to restart after installing.
7. **`/antigravity-setup` works in the owner's default sessions.** It no longer needs the Ask policy; the dialog is the consent. Full access, plan mode off and a direct human session stay required.

## Not in scope

- Remembering earlier messages across CLI turns (ACP session resume). Each turn is still a fresh Google session.
- Automatic refresh of the model list when Google changes it.
- Installing or updating Harness itself, or changing any Harness setting.
- Windows live verification: no Windows machine is available; Windows gets the same code, unit tests and CI build only.

## Decisions needed from the owner

1. One consent for the whole setup instead of up to three (install, connect, sign-in).
2. The desktop apps ask in their own window; the result is handed to the helper privately. A program that imitated the app could then skip the question. It could also install software by itself, so the protection lost is small, but it is a deliberate relaxation of 0011.
3. Setup sends one test message, which uses a little Google quota.

## Acceptance criteria

- A1. On a machine with no CLI: connect Antigravity → one consent → browser sign-in → "Ready" with the model list, with no terminal and no second attempt.
- A2. Declining leaves the proxy account connected, installs nothing, and says "not set up" (not "Off").
- A3. A consent left unanswered for 10 minutes is still on screen and still answerable.
- A4. With an unverified Google account, setup ends in `verification-needed` with Google's link text and a "Check again" action; no CLI model is offered as ready.
- A5. Each stage in point 5 is produced by a test with a scripted fake CLI, on both platforms' unit suites.
- A6. `/antigravity-setup` succeeds in a full-access session whose approval policy is "never".
- A7. A rehearsal on this Mac from a signed-out, CLI-less state passes A1 with the owner only clicking the consent and signing in to Google.
- A8. No consent path accepts a command-line flag, environment variable or chat answer as approval.
