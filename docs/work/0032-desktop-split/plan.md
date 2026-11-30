# Plan: R6 — Desktop app split and native leak fixes

Spec: [spec.md](spec.md). Mode: thorough (delegated). C# is compiled only by the Windows CI runners: the lead pushes each slice to a draft PR for a CI run before accepting it.

| Slice | Depends on | Worktree / branch | Production files | Closes |
|---|---|---|---|---|
| S1 | — | `r6-desktop` | `app/DSHProxyApp.cs` → new `app/MainForm*.cs` and type files; `app/build.ps1`; the move script `scripts/check-csharp-moves.js` | W2 |
| S2 | S1 | `r6-desktop` | the files S1 created for the pickers, models, gateway process, sign-in and dialogs; `app/Cli.cs` (or wherever S1 put `Cli`); `app/Skin.cs` | D1–D4, W1 |
| S3 | — | `r6-s3-mac` / `r6/s3-mac` | `app-macos/Sources/DSHProxyApp/AppStore+Chat.swift`, `RootView.swift` | D5 |

S2 needs S1's files; S3 is independent.

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S1, S2 | every Windows source file | S2 after S1 is accepted (CI green) |
| S1 | `scripts/package-windows.py` (TRACKED) | lead |
| all | existing tests | frozen (gate) |
