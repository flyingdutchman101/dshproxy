# Report: R6-FIX2 — the review findings

Status: DONE_WITH_CONCERNS (the new cases run only on Windows; on this Mac they return at once).

## Changes
- **F1:** [MainForm.Pickers.cs](../../../../app/MainForm.Pickers.cs). `run` now takes `(args, clicked)`. A switch passes itself, and Refresh and the first load pass `null`. If a switch's command fails, the code in `BeginInvoke` sets `clicked.Checked` back under a `resetting` guard flag. The switch handler returns while that flag is set, so putting the switch back sends no command. The rows are kept as before (`!failed` → release).
- **F2:** [DSHProxyApp.cs](../../../../app/DSHProxyApp.cs) `ProcessTree.Kill`. Starting and waiting for `taskkill.exe` now has its own `try`/`catch (Win32Exception)`. If taskkill is blocked or missing, `if (!process.HasExited) process.Kill(); process.WaitForExit(5000);` still runs, with the outer catches as before. `app/Cli.cs` did not need a change; its call at L127 is unchanged.
- **F3:** [Dialogs.cs](../../../../app/Dialogs.cs). `RestartWaitDialog` (L48) and `HarnessWaitDialog` (L338) now use `Owned.By(this, AppIcon.Load(...))`, so the icon is disposed with the dialog.
- **Tests:** [p6-windows-leaks.test.js](../../../../test/p6-windows-leaks.test.js). FIX1's change is kept.
  - **D1:** the stand-in records each `… on|off` call in `calls.txt` and throws (exits 1) in mode `toggle-fail`. After a successful rebuild, the test clicks "Voice 1" (off) through `OnClick`, which makes AutoCheck flip it. It then waits for the picker and asserts three things: `BEFORE False`, `SWITCH False 5 Could not load…`, and `calls.txt` equal to exactly `['provider-picker voice voice-1 on']`.
  - **D4:** probes `RestartWaitDialog(1, Action)` and `HarnessWaitDialog(Func<bool> → $true)`, and the expected list now names both. The probe closes a dialog through a public `Finish()` when it has one (only `RestartWaitDialog`), because that dialog takes `Close()` as Cancel and stays open.

## Red before green (to be shown in Windows CI)
- **D1, old code:** the clicked switch stays checked, so the assert fails on `SWITCH True 5 Could not load…` ("the clicked switch is set back when its command fails").
- **D4, old code:** `RestartWaitDialog: still alive after the dialog closed: icon`, and the same for `HarnessWaitDialog`.
- **F2:** no automated case. Making `taskkill.exe` fail to start on a CI runner would require changing system configuration. This was checked by reading the code only.

## Verify (this Mac)
- `node --test test/p6-windows-leaks.test.js test/structure-desktop.test.js test/p6-moves.test.js` → tests 17, pass 17, fail 0. The win32 cases return early.
- `node scripts/check.js` → `267 files OK`.
- `node scripts/check-csharp-moves.js 53288f2` → `40 difference(s): not only moves`. These are 20 members, each listed before and after. Members changed here: `ProcessTree`, `RestartWaitDialog`, `HarnessWaitDialog`, `BuildProviderPickerControls`. The rest were changed by S2: `Cli`, `SetupDialog`, `RouteDialog`, `ResetDialog`, `AntigravitySetup`, `KeyDialog`, `Owned`, `GatewayAnswers`, `StartGatewayKnowing`, `GatewayExited`, `FillModels`, `newModelFont`, `RestartForChange`, `LateStopSeen`, `SignInDialog`, `PillButton`, `Msg`.
- C# 5 desk-check of the added lines: no `?.`, `$""`, `nameof`, expression bodies or `out var`.
- The stand-in script was extracted and parsed with Node. It parses, and its `'\n'` escape survives the template literal.

## Concerns
- None of the Windows cases have been run.
- `HarnessWaitDialog`'s `Func<bool>` is a PowerShell scriptblock. Its first check is 1 s after it is shown, and the probe closes the dialog at about 250 ms, so the check should not run. If it did run on the thread pool, the exception would be caught and treated as "still running".
- F2 has no regression test.
