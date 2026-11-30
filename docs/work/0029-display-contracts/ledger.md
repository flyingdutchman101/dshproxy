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
| S1 verify | done | lead reran: 11 of 15 new tests red on the base (the 4 green are compatibility guards), 116 pass 0 fail after; KitChecks unchanged 49/49; `5fd7b33` |
| S2 verify (CI only) | done | Windows CI probe (draft PR #13, run 46392383593): the C# compiles and the three win32 contract tests pass; only the structural test was red (Swift, S3's); `6dd0395` |
| S3 verify | done | KitChecks 49 → 52 passed (8 red with the reader stubbed out), app builds, structural test clean for `app-macos/`; `72e32f9` |
| Gate check, KitChecks, app build | done before FIX1; rerun after | gate pass 30 Nov 10:47; KitChecks 52/52; app builds |
| Reviews | fix round 1, merged with `b52aee4` (recorded 30 Nov 2026 by R7) | (a) other model family, diff only (`gemini-4-carbon-high`): 2 major (README V3 not yet done; Windows voice list ignores `supported`), 4 minor; (b) fresh-context **self-review** that ran KitChecks: 0 blocker, 0 major, 8 minor. The lead tightened the structural test (contract labels and sentences, ID prefixes) and did README V3; the rest in [briefs/FIX1.md](briefs/FIX1.md) |
| PR, CI, merge | merged | on `main` at `b52aee4` (recorded 30 Nov 2026 by R7) |

Lead to-do at integration (done; it is in the list on `main`): add `app/DisplayContract.cs` to `TRACKED` in `scripts/package-windows.py` (beside `app/WindowsApiCatalog.cs`), or the Windows kit does not compile.

Next step: none; R3 is merged into `main` (`b52aee4`).

## Slices

## Rulings

- Ruling (review): with no contract at all (first paint, `--preview-limits`, an older checkout) the Windows preset buttons are absent, the limit bars uncoloured and the macOS API catalog logos absent — the spec's fallback; no defaults are added, because a default would be the table again.
- Ruling: the tightened structural check covers every contract value with a space and at least eight characters; bare keys (`moonshot`) are left out because logo keys are per platform. "units not known to this app" is allowed in the two reader files as the no-contract sentence.

- Ruling: S3 and S4 of the plan are one slice (Kit and app together) — because the Kit's decoded contract and the pages that show it change together, and KitChecks covers both.
- Ruling (S1): V4 names Black Forest Labs for Flux 3 and Creatify for Aurora (from their upstream IDs); Veo and Kling get none (the catalog does not say).

- Ruling (30 Nov 10:20, raised by S1): the video metadata goes into `status --json` as `display.video`, not into `video settings` — because a frozen test compares the whole `video settings` answer — cost if wrong: none for the apps, which read `status --json` anyway; moving it later is one line plus that test.

- Ruling: the contract rides on `status --json`, `video settings` and `voice list`, all answered by the checkout's CLI — because the app and the checkout are always the same version (the updater builds one from the other; a release kit carries both), while a control route is answered by a daemon that may still be the old one until it restarts.
- Ruling: thresholds are "strictly below 30 and 10" — because the note on both pages says "below", and macOS and its checks already do that; Windows changes at exactly 30.0 % and 10.0 %.
- Ruling: the API catalog shows Node's provider labels — because the same app already shows them on its API keys page.
- Ruling: a video company is shown only where Node's catalog itself names the vendor — because no vendor may be guessed; no new logo files.
- Ruling: the ElevenLabs video route keeps "billed in units not known to this app" — because Node has no unit for it; inventing one would be wrong.
- Ruling: the structural test looks for the owned values as quoted literals, with a fixed list instead of every token Node knows — because a full scan had 280 hits with many false positives ("ready", "krea", "switched off" used as logic).
