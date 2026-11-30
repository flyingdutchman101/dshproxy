# Brief: R6-FIX2 — close the review findings

You are the implementer for one fix round. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## Read first
- `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop/docs/work/0032-desktop-split/spec.md` (D1, D2, D4; rules); `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop/docs/work/0032-desktop-split/reports/S2.md`, `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop/docs/work/0032-desktop-split/reports/FIX1.md`.
- Worktree: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop` (branch `r6-desktop`, current HEAD, with FIX1's uncommitted change to `test/p6-windows-leaks.test.js`: keep it). Work only there.

## Findings
- **F1 (D1, the clicked switch).** `app/MainForm.Pickers.cs` about L59–63: when a toggle's own command fails, the switch the user flipped stays flipped (WinForms' AutoCheck changes `Checked` before `CheckedChanged`), although the saved state did not change; clicking again sends the opposite command. Expected: on failure the clicked switch is set back to its earlier state without running the command again (a guard flag around the reset, or detach and reattach the handler — follow what the file already does). Extend the D1 test in `test/p6-windows-leaks.test.js` with this case (a toggle whose `provider-picker … on` exits 1).
- **F2 (D2, the fallback).** `app/DSHProxyApp.cs` about L425–429 (`ProcessTree.Kill`), called from `app/Cli.cs` about L127: if starting `taskkill.exe` throws (`Win32Exception`: blocked or missing), the code skips the `process.Kill()` that the old `Cli.Run` always ran, so node keeps running. Expected: when the tree kill cannot be started, `process.Kill()` is still tried (guarded as today).
- **F3 (D4, two more icons).** `app/Dialogs.cs` about L48 (`RestartWaitDialog`) and about L338 (`HarnessWaitDialog`): `AppIcon.Load` makes a new `Icon` on every open that nothing disposes. Expected: disposed with the dialog (`Owned.By(this, …)`, as for the other dialogs). Extend the D4 test to open these two.
- Recorded, not to change: a gateway that exits on its own stays in `gateway` until the next start disposes it (at most one exited process at a time).

## Files you own
`app/MainForm.Pickers.cs`, `app/DSHProxyApp.cs` (`ProcessTree` only), `app/Cli.cs`, `app/Dialogs.cs`, `test/p6-windows-leaks.test.js`.

## Verify (on this Mac; win32 tests return early)
1. `node --test test/p6-windows-leaks.test.js test/structure-desktop.test.js test/p6-moves.test.js` → fail 0.
2. `node scripts/check.js` → `… files OK`; `node scripts/check-csharp-moves.js 53288f2` lists only the members you and S2 changed.
Desk-check every C# 5 line (no `?.`, `$""`, `nameof`, expression bodies, `out var`).

## Rules you would not otherwise know
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417`; this session depends on it and on the app installed at `/Users/monkey/Projects/dshproxy`. Never stop, restart, configure or call it; never touch that app; never read or write `~/.dshproxy` or `~/.dsh`.**
- No added test line may skip tests (`skip:`, `.skip(`, `.only(`) or mention `process.exit` / `process.exitCode`. Do not edit `test/structure-desktop.test.js` or other existing tests.
- Do not commit, stash, switch branches or push. No subagents, goals, installs or configuration changes.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop/docs/work/0032-desktop-split/reports/FIX2.md`, then reply in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: to be shown in Windows CI (what each new case must do on the old code)
Concerns: <one line each, or none>
Report: <path>
```
