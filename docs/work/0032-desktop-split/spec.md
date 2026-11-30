# R6 — Desktop app split and native leak fixes

Sixth release of the P1–P3 program (roadmap item P2-10). Base: `main` (`80af96d`). Branch: `r6-desktop`. A scout read both apps first (30 Nov); its facts are in [ledger.md](ledger.md).

## Goal

`app/DSHProxyApp.cs` (7,375 lines) is split into files by area, by moving whole members and types and nothing else; the Windows app's remaining native leaks are closed; a timed-out CLI command ends its whole process tree. The macOS app has no leak to fix (the scout found none); one suspected sheet defect there is checked and fixed only if it reproduces.

## Rules

- **R1 (defects)**: closed by a test that fails on the base for the stated reason and passes after the smallest fix. C# runs only on the Windows CI runners: such tests are win32-only (they return early elsewhere, inside the test body), and their red run is a CI run of the test against the base code.
- **R2 (the split)**: only moves. A script compares the multiset of member and type texts before and after (comments included, whitespace at line ends and line endings normalised) and the using blocks; it must report no difference except file header comments. No rename, no reformatting, no C# 6 syntax.
- **Existing tests are frozen** (gate): additions only. `app/WindowsLaneEditor.cs` and `app/DisplayContract.cs` keep their names (tests read them by name); new files stay flat in `app/` (tests compile `app/*.cs`).
- Every new C# file is added to `app/build.ps1`'s source list and to `TRACKED` in `scripts/package-windows.py`.

## Criteria

- **W1 (structure).** `test/structure-desktop.test.js` passes: no file in `app/` over 2,000 lines; `Controls.Clear()` only inside `Children.Release`; no `.Font = new Font(` outside `Skin.cs`; `Cli.Run` does not end a timed-out command with `Process.Kill()` on node alone.
- **W2 (split).** `app/DSHProxyApp.cs` holds `Program` and the small shared types; `MainForm` is in `app/MainForm*.cs` files by area (layout, gateway process, status, accounts and limits, models, provider pickers, video, video keys, Krea, restart, Harness setup); the large top-level types (`SignInDialog`, `HarnessSetup`, `Krea`/`KreaLogin`, `GatewayStatus`, `IdleStop`, the dialogs, `VideoSettings`/`VideoKeys`, `Cli`) in files of their own. The move script passes.
- **D1 (defect).** The provider picker's switch rows are released when the list is rebuilt, and a failed command leaves the switches as they were instead of clearing them all. *Scout: `DSHProxyApp.cs` L3449–3490; `Controls.Clear()` at L3483.*
- **D2 (defect).** A timed-out CLI command (`Cli.Run`, L387) ends node and every process it started. *Scout: only node is killed; `ProcessTree.Kill` (L6432) already ends a tree.*
- **D3 (defect).** The gateway `Process` is disposed when it has exited or is replaced (L1793, 1875, 4851); a non-200 answer's response is disposed (L1767).
- **D4 (defect).** Fonts made per model row (L3162) and in the sign-in and other dialogs (`SignInDialog` L594, 621, 728, 813–830, logo images L655, 672; `RouteDialog`, `ResetDialog`, `KeyDialog`, `SetupDialog`, `AntigravitySetup`; `Msg.Show` in `Skin.cs` L1910–1912) are disposed with their dialog or shared; `PillButton` disposes its background bitmap (`Skin.cs` L495–642).
- **D5 (suspected, macOS).** `AppStore+Chat.swift` L350–353: a second `decide()` overwrites a pending continuation; with the Apply checklist open, "Add account…" may close its own sheet. Reproduce first; fix only if it reproduces, with a KitChecks check if the logic can be reached from the Kit, otherwise a written manual check.

## Non-goals

Splitting `Skin.cs`; sharing C# and Swift code; caching every theme font; the Process handles of explorer, notepad and the browser (once per click); an XCTest target (R7); renames, reformatting, subfolders.

## Riskiest assumption

That a 7,375-line file can be split blind (no compiler here) without one mistake. The move script on the Mac proves "only moves"; the Windows CI build proves it compiles; the existing reflection tests prove the types still load.
