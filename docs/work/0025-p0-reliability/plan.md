# Plan: P0 reliability and paid-call safety fixes

Spec: [spec.md](spec.md). Mode: **thorough** (delegated). Each slice has a fresh implementer in its own git worktree under `/Users/monkey/Projects/dshproxy/.agents/worktrees/`, a written brief in [briefs/](briefs/), and a report in [reports/](reports/). The lead owns this plan, the spec and the ledger, verifies every report, commits each accepted slice on its branch, and cherry-picks it onto `p0-reliability`.

| Slice | Depends on | Worktree | Production files | Verify |
|---|---|---|---|---|
| S1 | — | `p0-s1-daemon` | `src/daemon.js`, `src/settings.js` | `test/daemon.test.js` … then `node scripts/check.js`, `node --test` |
| S2 | — | `p0-s2-gateway` | `src/gateway/server.js`, `src/control.js` | `test/gateway.test.js` … then `node scripts/check.js`, `node --test` |
| S3 | — | `p0-s3-paid` | `integrations/dsh-video/lib/bridge.js`, `integrations/dsh-video/lib/tools.js`, `integrations/dsh-video/lib/auto-native.js`, `src/provider-picker/voice.js`, `src/provider-picker/index.js`, `src/video/command.js`, `src/video/picker/flow.js`, `src/video/picker/entries.js` | `integrations/dsh-video/test/` … then `node scripts/check.js`, `node --test` |
| S4 | — | `p0-s4-backend` | `src/backend/trial.js`, `src/backend/supervisor.js`, `src/backend/install.js`, `src/cli.js`, `src/antigravity-cli/provider.js` | `test/trial.test.js` … then `node scripts/check.js`, `node --test` |
| S5 | — | `p0-s5-windows` | `app/DSHProxyApp.cs`, `app/AcpGuardian.cs` | `test/p0-windows-host.test.js` … then `node scripts/check.js`, `node --test` |

Each slice goes red then green at a public seam, criterion by criterion (spec rule R1).

## Order

1. **Wave 1, in parallel:** S1, S2, S3. S2 holds the riskiest case (A2.1), so it is proved first.
2. **Wave 2:** S4, then S5, each starting when a wave-1 implementer has finished (three writers at most).
3. **Integration:** cherry-pick the accepted slices onto `p0-reliability`; run `node scripts/check.js`, `node --test`, and `swift run --package-path app-macos KitChecks`.
4. **Review:** one independent review of `8692246..p0-reliability` by a model family other than the implementers'. S3 (money) gets its own review as well.
5. **Gate that needs the user:** pushing the branch. The Windows jobs of CI are the only place S5 can go red and green, and the only place the Windows-only tests of the other slices run.

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S1, S2 | A2.3 could want a dump path from `src/daemon.js` | S2 keeps the dump in `os.tmpdir()`; `daemon.js` belongs to S1 only |
| S1, S4 | `test/cli.test.js` | S4 owns it; S1 runs it but does not edit it |
| S3, S1 | `dsh apply` reads `src/video/picker/entries.js` | S3 owns the file; S1 does not touch it |
| S4, S5 | `test/antigravity-cli-client.test.js` | S4 runs it and does not edit it; S5 may add to it; no shared edit, so they may run together |
| S1, S5 | lane-name limit (A5.4) | S5 reads `LANE_NAME` from S1's accepted commit `a7e2d2a`; no shared file |
| all | `README.md`, `docs/` | lead only; implementers propose wording in their reports |

No two slices share a production file.
