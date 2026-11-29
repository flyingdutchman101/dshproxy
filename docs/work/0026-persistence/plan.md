# Plan: R1 — One atomic write layer

Spec: [spec.md](spec.md). Mode: thorough (delegated), inside a goal with a gate. Implementers work in their own worktrees under `.agents/worktrees/`; the lead verifies, commits and cherry-picks onto `r1-persistence`.

| Slice | Depends on | Worktree / branch | Production files | Closes |
|---|---|---|---|---|
| S1 | — | `r1-s1-layer` / `r1/s1-layer` | `src/filelock.js` | B2 |
| S5 | — | `r1-s5-limits` / `r1/s5-limits` | `src/limits.js` | D2 |
| S2 | S1 accepted | `r1-s2-profile` / `r1/s2-profile` | `src/dsh/profile.js` | B3 (profile), D3 |
| S3 | S1 accepted | `r1-s3-core` / `r1/s3-core` | `src/settings.js`, `src/presets.js`, new `src/default-lanes.js`, `src/app.js`, `src/backend/updater.js`, `src/control.js`, `src/cli.js` | B3 (core), B4, D1 |
| S4 | S1 accepted | `r1-s4-async` / `r1/s4-async` | `src/gateway/server.js`, `src/krea-helper/oauth.js`, `src/self-update/install-worker.js`, `src/self-update/desktop-worker.js`, `src/antigravity-cli/provider.js` | B3 (async and other-process writers) |

Order: wave 1 = S1 and S5 together; wave 2 = S2, S3, S4 together, each starting from S1's accepted commit. Then integration, the gate check, one independent review, PR, CI, merge when all 7 checks are green (standing approval of 30 Nov).

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S2, S3, S4 with S1 | the layer's API | start from S1's accepted commit; a missing option is asked of the lead, never added in a caller's slice |
| S3, S4 | `scripts/package-windows.py` if a new source file must be packaged | lead only: the implementer names the file in its report |
| all | existing tests | frozen (gate); additions only |
| all | `README.md`, `docs/` | lead only |

No two slices share a production file.
