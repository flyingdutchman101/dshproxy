# Ledger: R7 — Packaging manifest, icon notes, KitChecks structure, docs prune

## Completion contract

- **Outcome**: on `main`, one manifest decides what ships and a test catches a missing file, the sign-in icon ships, the icon notes are true, KitChecks is split and documented, the approved stale material is deleted and the docs stop contradicting the code; no existing test line changed.
- **Evidence**: `goal-gate check gate-r7.json` exits 0 in the `r7-packaging` worktree (`node --test test/structure-packaging.test.js` red at the start, green at the end; `node --test` green; `node scripts/check.js` green; `test/**` and `integrations/dsh-video/test/**` protected). The kits compared before and after (only K1 differs). KitChecks passes with 53 checks; `app-macos/build.sh` builds. All 7 CI jobs green on the PR head and on `main`.
- **Scope**: the files in [plan.md](plan.md). Unchanged: what the apps and the gateway do; the user's installed app and data.
- **Stop and report**: a kit that differs beyond K1; the gate answering "needs a human"; the same failure surviving two different fixes.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Scout | done | [scout.md](scout.md) |
| Spec and plan | done | [spec.md](spec.md), [plan.md](plan.md) |
| S2 verify | done | 95 files deleted (about 5.6 MB, in history), references reworded; the third structural rule went from 7 findings to the icon note only; KitChecks 53/53 |
| S3 verify | done (lead) | NOTICE.md tells how the icons are made; `AppIconArt` removed (unused); the app builds; KitChecks 53/53 |
| S4 verify | done | the same 53 checks before and after (the scout's 54 counted the function definition); `KitChecks IdleStop` runs 4; the app builds |
| S1 verify | done before review | the Windows kit equals the one before plus `app/icon/favicon-32.png` (lead compared per-file digests) and the I1 change of `app/icon/NOTICE.md`; macOS file list +favicon only |
| Gate check, KitChecks, app build, kit comparison | rerun after FIX1 | gate pass 30 Nov 13:41; KitChecks 53/53 |
| Reviews | done; FIX1: narrow includes, refusals in the packager (case-insensitive), a committed `scripts/kit-files.txt` checked both ways; lead reran in a clone: six planted files stop the build, a removed logo stops it; the Windows zip digest unchanged (`871c2980…`). Earlier: | both reviews: the manifest's broad globs let a planted secret, test, script or evidence file into the kit (19 of 19 in a probe), and a missing file no longer stops the build — [briefs/FIX1.md](briefs/FIX1.md) |
| PR, CI, merge | open | |

Next step: PR, CI, fast-forward `main`; then the program gate.

## Rulings

- Ruling: `src/secrets.js` matches the `*secret*` refusal and is accepted by name (`REVIEWED_NAMES`) — it is the code that protects keys at rest, not a secret.

- Ruling: the change to `app/icon/NOTICE.md` (I1) is the second ruled difference in the Windows kit, beside K1.
- Note (review): `test/structure-packaging.test.js` rule 2 checks the manifest's text, not the resolved kits, and reads only `src/`; it is frozen now. `test/p7-kit-manifest.test.js` and FIX1's kit list carry the real check.

- Ruling: the Windows C# sources stay a named list in `package-windows.py` — because R6's frozen structural test requires each `app/*.cs` to be named there, and the compiler and that test already catch a missing one; the manifest covers everything else.

- Ruling: the deletions are the user's approval of 30 Nov 00:30 (old screenshots, the superseded Swift prototype, the fake-gateway harness under `docs/work`); the HTML prototype of 0014 is not in it and stays.
- Ruling: no XCTest or Swift Testing target — the Command Line Tools on the developer Mac (15.3, Swift 5.10) have neither; KitChecks stays, split and documented.
- Ruling: shipping `app/icon/favicon-32.png` is the one change to the kits' contents (K1).
