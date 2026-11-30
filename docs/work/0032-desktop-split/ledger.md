# Ledger: R6 — Desktop app split and native leak fixes

## Completion contract

- **Outcome**: on `main`, the Windows app's sources are split by area by moves only, its remaining native leaks and the CLI's tree kill are fixed with win32 tests that were red first in CI, and the macOS sheet defect is fixed if it reproduces; no existing test line changed.
- **Evidence**: `goal-gate check gate-r6.json` exits 0 in the `r6-desktop` worktree (`node --test test/structure-desktop.test.js` red at the start, green at the end; `node --test` green; `node scripts/check.js` green; `test/**` and `integrations/dsh-video/test/**` protected). The move script passes. KitChecks passes and `app-macos/build.sh` builds. All 7 CI jobs green on the PR head and on `main`, the Windows jobs having built the app and run the win32 tests.
- **Scope**: the files in [plan.md](plan.md). Unchanged: what either app shows and does, apart from D1–D5; the user's installed app and data.
- **Stop and report**: the Windows build red after two different fixes for the same error; a move the script reports as a change; the gate answering "needs a human".

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Scout | done | facts below |
| Spec and plan | done | [spec.md](spec.md), [plan.md](plan.md) |
| S1 verify (move script, Windows CI) | done | move script: only moves (413 chunks, 6 → 26 files); Windows CI run 46406219346 (draft PR #16): the app builds, 1712 tests, the only 3 failures are the structural rules left for S2 |
| S2 verify (Windows CI) | done after two fix rounds: fix run 46415066696 all 7 green; red probe 2 run 46415069146: D1, D2, D4 fail on the code before the fixes. D3 passes there as well (loopback, short answers): closed by written evidence (the documented .NET rule that a WebException's Response must be disposed; FIX1 tried a connection limit of 2 and a 1 MiB body and still saw no effect), its test renamed to what it asserts. Earlier: | fix run 46411551325: all 7 jobs green. Red probe run 46411558537 (the new tests against the code before S2): D1 (picker rows) and D4 (dialogs) fail as they must; D2 (tree kill) and D3 (failed response) PASS on the old code, so they prove nothing yet: [briefs/FIX1.md](briefs/FIX1.md) |
| S3 verify | done | not reproduced; no change; KitChecks 53/53, app builds |
| Gate check, KitChecks, app build | open | |
| Reviews | done; FIX2 closed the clicked switch, the Kill fallback (by reading: making taskkill fail to start needs system changes) and the wait dialogs' icons; | (a) other model family, diff of the leak fixes (`gemini-4-carbon-high`): 1 "major" that does not hold as stated (a gateway that exits by itself is disposed at the next start; a stopped one by its Exited handler; at most one exited process held: minor, recorded), 2 minor; (b) fresh-context **self-review**: 0 blocker, 0 major; the move script probed with 8 kinds of hidden change, all caught; minors. Both found the clicked switch left flipped after a failed command. The lead added two structural rules (every source file compiled and shipped; unqualified `Controls.Clear()`); the rest in [briefs/FIX2.md](briefs/FIX2.md) |
| PR, CI, merge | open | |

Next step: PR, CI, fast-forward `main`.

## Rulings

- **Human approval (30 Nov 12:16):** the structural test's rule for `Cli.Run` found the first static `Run` in any file (AcpGuardian's), so its answer depended on file order; the user approved changing it to read `Cli.Run` itself. Gate re-armed as `gate-r6b.json`; `gate-r6`'s baseline (structure red) stands for the red start.
- Ruling (S3): D5 not reproduced on macOS 26 (a sheet swap replaces the content in place; `onDismiss` does not fire; the two `decide()` callers run in one task guarded by `applying`). Nothing changed. Recorded, not fixed: on macOS 13–15 an item swap might call `onDismiss` (untested); the Apply task's later sheet writes can replace an Add-account sheet opened from the menu bar while it runs.

- Ruling: the macOS app gets no leak work — the scout found no leak (processes use posix_spawn and close every descriptor, URL sessions are invalidated per call, tasks and observers are cancelled or app-lived).
- Ruling: the Process handles of explorer, notepad and the browser (once per click) and the ImageList source bitmaps (once) are left.

## Scout facts (read at `b52aee4`)

- `app/DSHProxyApp.cs` 7,375 lines; `MainForm` L835–5191 (already `partial`: `WindowsLaneEditor.cs` L11, `WindowsApiCatalog.cs` L12). Regions: 835–1015 fields and constructor; 1016–1214 column layout; 1215–1638 layout, tray, self-update; 1639–1737 resize, show, closing, quit; 1738–1893 gateway process; 1894–2417 status (StatusTick, FullStatus, FastCheck, ShowStatus, ShowDisplay, FillRegions); 2418–2580 Antigravity CLI; 2581–3022 accounts and limits; 3023–3101 presets; 3102–3255 models; 3256–3365 backend updates; 3366–3443 video workspace fields; 3444–3663 provider pickers (Research, Voice); 3664–4292 video pages; 4293–4522 video keys; 4523–4666 Krea; 4667–4857 restart for a key change; 4858–4908 stop; 4909–5191 Harness setup. Top-level types: Dbg 27, Program 45, AppIcon 112, Children 129, Logos 150, Json 198, Format 244, Cli 281, ControlException 430, GatewayControl 438, Meter 498, SignInDialog 551–834, Choice 5192, VideoSettings 5221, VideoKeys 5361, HarnessSetup 5564–5955, Krea 5956, KreaLogin 6101, GatewayStatus 6244, ProcessTree 6430, IdleStop 6457, RestartWaitDialog 6573, SetupMark/SetupLine/MarkGlyph 6664–6763, SetupDialog 6764, HarnessWaitDialog 6863, InFlight 6963, RouteDialog 7015, ResetDialog 7060, AntigravitySetup 7146, KeyDialog 7329, Autostart 7356.
- No `#region`, `#if`, designer code, resx or static constructor; `ReadOnly` is the only static field (no initializer). MainForm's field initializers do not reference `this`. C# 5 (csc v4.0.30319): no `?.`, `$""`, `nameof`, expression-bodied members.
- `app/build.ps1` L48 lists the source files; `scripts/package-windows.py` L21 `TRACKED`. CI does not build the kit from source, so a file missing from `TRACKED` is not caught by CI.
- Tests that read C#: `structure-contracts.test.js` (all `app/*.cs`, FALLBACK names `app/DisplayContract.cs`), `windows-lane-editor.test.js` L95 (regex on `app/WindowsLaneEditor.cs`); `p0-windows-host`, `p3-windows-contract`, `windows-lane-editor` compile `app/*.cs` (flat) when `DSHProxy.exe` is missing; reflection targets types (`DSHProxy.Cli`, `GatewayControl`, `VideoSettings`, `DisplayContract`).
- Leaks: picker rows `Controls.Clear()` L3483 (Research 3506–3507, Voice 3579); bold font per new model row L3162; gateway Process L1793 never disposed (dropped at 1875, 4851); HttpWebResponse in a WebException L1767; SignInDialog fonts and logos; dialogs' fonts and icons; `Msg.Show` (Skin.cs 1910–1912); `PillButton` background bitmap (Skin.cs 520) with no Dispose override; `Cli.Run` timeout L387 kills node only.
- Already fine: `Children.Release` (L125–146), card fonts and logos (2715–2729), Backdrop and Glass, IdleStop and KreaLogin processes, RestartWait and HarnessWait dialogs, Marquee timer, FastCheck socket, FullStatus `Cli.Run` in `using`.
- macOS D5: `AppStore+Chat.swift` L350–353 `decide()` overwrites a pending continuation; `RootView.swift` L33 onDismiss calls `answer(false)`, which sets `sheet = nil`.
