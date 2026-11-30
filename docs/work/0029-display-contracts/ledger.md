# Ledger: R3 — Display metadata comes from Node

## Completion contract

- **Outcome**: on `main`, both desktop apps take voice models, video models and routes, model reasons, presets, provider names and limit thresholds from Node's JSON; the five visible changes V1–V5 of the spec hold; one fixture produced by Node is decoded by Node's, Swift's and C#'s tests.
- **Evidence**: `goal-gate check gate-r3.json` exits 0 in the `r3-contracts` worktree (`node --test test/structure-contracts.test.js` red at the start, green at the end; `node --test` green; `node scripts/check.js` green; `test/**` and `integrations/dsh-video/test/**` protected). `swift run --package-path app-macos KitChecks` passes and `bash app-macos/build.sh` builds. All 7 CI jobs green on the PR head and on `main`, the Windows jobs having run the win32-only contract test.
- **Scope**: the files in [plan.md](plan.md). Unchanged: every sentence and layout of both apps other than V1–V5; the JSON fields that exist today; the user's installed app and data.
- **Stop and report**: Windows CI red after two different fixes for the same failure; a change that would need an existing Node test line altered; a visible difference outside V1–V5.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Scout | done | [scout.md](scout.md) |
| Spec and plan | done | [spec.md](spec.md), [plan.md](plan.md) |
| S1 verify | open | |
| S2 verify (CI only) | open | |
| S3 verify | open | |
| S4 verify | open | |
| Gate check, KitChecks, app build | open | |
| Reviews | open | |
| PR, CI, merge | open | |

Next step: dispatch S1.

## Slices

## Rulings

- Ruling (30 Nov 10:20, raised by S1): the video metadata goes into `status --json` as `display.video`, not into `video settings` — because a frozen test compares the whole `video settings` answer — cost if wrong: none for the apps, which read `status --json` anyway; moving it later is one line plus that test.

- Ruling: the contract rides on `status --json`, `video settings` and `voice list`, all answered by the checkout's CLI — because the app and the checkout are always the same version (the updater builds one from the other; a release kit carries both), while a control route is answered by a daemon that may still be the old one until it restarts.
- Ruling: thresholds are "strictly below 30 and 10" — because the note on both pages says "below", and macOS and its checks already do that; Windows changes at exactly 30.0 % and 10.0 %.
- Ruling: the API catalog shows Node's provider labels — because the same app already shows them on its API keys page.
- Ruling: a video company is shown only where Node's catalog itself names the vendor — because no vendor may be guessed; no new logo files.
- Ruling: the ElevenLabs video route keeps "billed in units not known to this app" — because Node has no unit for it; inventing one would be wrong.
- Ruling: the structural test looks for the owned values as quoted literals, with a fixed list instead of every token Node knows — because a full scan had 280 hits with many false positives ("ready", "krea", "switched off" used as logic).
