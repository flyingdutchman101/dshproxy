# Plan: R3 — Display metadata comes from Node

Spec: [spec.md](spec.md). Mode: thorough (delegated).

| Slice | Depends on | Worktree / branch | Production files | Closes |
|---|---|---|---|---|
| S1 | — | `r3-contracts` | new `src/display.js`, `src/cli.js` (status only), `src/video/command.js` (settings only), `src/video/catalog.js` (names, companies, route info), fixtures | C2, Node half of V4 |
| S2 | S1 | `r3-s2-windows` / `r3/s2-windows` | `app/DSHProxyApp.cs`, `app/WindowsApiCatalog.cs`, `app/Skin.cs`, new `app/DisplayContract.cs`, `app/build.ps1` | C3, Windows half of V4, V5 |
| S3 | S1 | `r3-s3-kit` / `r3/s3-kit` | `app-macos/Sources/DSHProxyKit/*`, `app-macos/Sources/KitChecks/main.swift` | C4 (Kit) |
| S4 | S3 | `r3-s3-kit` continued | `app-macos/Sources/DSHProxyApp/*` | C4 (app), macOS half of V4, V5 |
| S5 | S2, S4 | `r3-contracts` | `README.md`, `scripts/package-windows.py`, docs (lead) | C1, V3 README |

S2 runs beside S3 and S4 (different files). S2 is proven only by the Windows jobs of CI: the lead pushes the branch as a draft PR as soon as S2 reports, and S2's fix rounds follow CI.

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S2, S3, S4 with S1 | the JSON shape and the fixture | start from S1's accepted commit; a missing field is asked of the lead |
| S2 | `scripts/package-windows.py`, `.github/workflows/ci.yml` (a new C# file must be compiled and shipped) | lead only; S2 names the file |
| all | existing tests | frozen (gate) |
