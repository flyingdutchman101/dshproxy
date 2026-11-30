# Plan: R5 — Harness plugin clean-up

Spec: [spec.md](spec.md). Mode: thorough (delegated).

| Slice | Depends on | Worktree / branch | Production files | Closes |
|---|---|---|---|---|
| S1 | — | `r5-plugin` | `src/video/{workspace,catalog,settings,command,transport,keys,krea-preset}.js`, `src/video/picker/child.js` | C1, C2 (child), D1, D2 (child) |
| S3 | — | `r5-s3-names` / `r5/s3-names` | `integrations/dsh-video/index.js`, `lib/foreplay-policy.js`, `locale/en.json`, `package.json` (description) | N1 |
| S2 | S1 | `r5-plugin` | `integrations/dsh-video/runner.cjs`, `lib/submit.js`, `lib/tools.js` | C2 (runner, submit), D1, D2 (runner), T1 |
| S4 | R4 merged | `r5-plugin` | `src/provider-picker/voice.js`, `src/krea-helper/mcp.js`, `src/krea-helper/oauth.js` | F1 |

S4 waits for R4's merge: R4 changes `src/krea-helper/oauth.js`.

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S1, S2 | the code names | S2 starts from S1's accepted commit |
| S3, S2 | `integrations/dsh-video/index.js` is S3's only | S2 does not edit it |
| S4, R4 | `src/krea-helper/oauth.js` | S4 after R4's merge, rebased |
| all | existing tests | frozen (gate) |
