# Plan: R4 — Core modules split; one place for platform paths and provider facts

Spec: [spec.md](spec.md). Mode: thorough (delegated), at most three implementers at once, each in its own worktree.

| Slice | Wave | Worktree / branch | Production files | Closes |
|---|---|---|---|---|
| S1 | 1 | `r4-s1-breaker` / `r4/s1-breaker` | `src/gateway/failover.js`, `src/gateway/server.js` | M2 |
| S3 | 1 | `r4-s3-platform` / `r4/s3-platform` | new `src/platform.js`; `src/secrets.js`, `src/backend/supervisor.js`, `src/backend/install.js`, `src/dsh/bundle.js`, `src/krea-helper/oauth.js`, `src/video/picker/paid-process.js`, `src/antigravity-cli/setup-platform.js`, `src/self-update/desktop-host.js` | M5, D5 |
| S5 | 1 | `r4-s5-providers` / `r4/s5-providers` | new `src/providers.js`; `src/accounts.js`, `src/login.js`, `src/models.js`, `src/backend/trial.js`, `src/limits.js` | M6 |
| S2 | 2 (after S1) | `r4-modules` | `src/daemon.js`, new `src/daemon/drain.js`, `src/daemon/offerings.js` | M3, D1–D4 |
| S4 | 2 (after R3 is merged) | `r4-s4-cli` / `r4/s4-cli` | `src/cli.js`, new `src/cli/control-client.js`, `src/cli/status.js`, `src/cli/start.js` | M4 |

S4 waits for R3, because R3 adds the `display` object to `status --json` in `src/cli.js`; S4 starts from `main` after R3's merge and is rebased onto `r4-modules` by the lead.

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S1, S2 | the breaker's interface, `status()` reporting (D4) | S2 starts from S1's accepted commit |
| S2, S4 | `daemon.start` looked up at call time by `cli.js` | S4 keeps `require("./daemon")` and calls `daemon.start(...)` at call time |
| S3, S4 | none (`cli.js` builds no platform path) | — |
| S5, S4 | `accounts.PROVIDERS` used by the CLI's help | S5 keeps that export |
| all | `scripts/package-windows.py` (every new file must ship), `test/p1-async-worker.test.js` lists the files the self-update worker loads (S3 may need `src/platform.js` there: lead) | lead only |
| all | existing tests | frozen (gate) |
