# Plan: R7 — Packaging manifest, icon notes, KitChecks structure, docs prune

Spec: [spec.md](spec.md). Mode: thorough (delegated).

| Slice | Depends on | Worktree / branch | Production files | Closes |
|---|---|---|---|---|
| S2 | — | `r7-packaging` | deletions under `docs/work/`, `README.md`, ledgers 0026–0030, `app-macos/Sources/DSHProxyApp/AppStore.swift` (comment) | C1, C2 |
| S3 | — | `r7-s3-icon` / `r7/s3-icon` | `app/icon/NOTICE.md`, `app-macos/Sources/DSHProxyApp/Components.swift` | I1 |
| S4 | — | `r7-s4-kit` / `r7/s4-kit` | `app-macos/Sources/KitChecks/*`, `app-macos/KIT.md` | T1 |
| S1 | R6 merged | `r7-packaging` (rebased) | new `scripts/kit-manifest.json`, `scripts/package-windows.py`, `scripts/package-macos.py` | M1, K1 |

S1 waits for R6, which changes `scripts/package-windows.py`. The README's tests line is S2's; S4 reports the wording it needs.

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S1, R6 | `scripts/package-windows.py` | S1 after R6's merge |
| S2, S4 | `README.md` | S2 owns it; S4 hands its wording to the lead |
| all | existing tests | frozen (gate) |
