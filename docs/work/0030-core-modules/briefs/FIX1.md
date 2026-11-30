# Brief: R4-FIX1 — close the review findings

You are the implementer for one fix round. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## Objective
The findings below are closed with tests that were red first, and `test/structure-modules.test.js` passes.

## Read first
- Spec: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r4-modules/docs/work/0030-core-modules/spec.md` (rules; D1, D2, D5). Ledger rulings: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r4-modules/docs/work/0030-core-modules/ledger.md`.
- Worktree: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r4-modules` (branch `r4-modules`, current HEAD). Work only there: pass that directory as the working directory of every command and use absolute paths under it.

## Findings
- **F1 (D2 only half done).** `src/daemon.js` about L133–135 (`syncNow`): when the primary account changes in the settings file (for example `dshproxy accounts primary` while the gateway runs, picked up at the next sync), the offerings are invalidated and `order.refresh()` runs, but `failover.clear()` is not called. Expected: a primary change found by the sync clears model cooling and the account breaker as the control route does. Red first.
- **F2 (D1 clears too often).** `src/daemon.js` about L268–269 with `src/login.js` about L166: a finished sign-in stays in the map, so every later `GET login/status` for it answers "ok" and runs `afterChange` again, which now also clears the breaker, the offerings and the account order on every poll. Expected: the change is handled once per finished sign-in; later polls of the same session still answer "ok" (the apps rely on that answer) without running `afterChange` again. Red first.
- **F3 (D5 defence in depth).** `src/platform.js` policy 'fallback' accepts a relative `SystemRoot`, and the self-updater runs PowerShell with the staged checkout as its working folder. Expected: under 'fallback', a `SystemRoot` that is not an absolute Windows path falls back to `C:\\Windows` like a missing one. Red first in `test/p4-platform-*.test.js` (new file or additions).
- **F4 (one test-reported gap).** The lead added rules to `test/structure-modules.test.js`; whatever they report now must be fixed in the source, not in the test. (Run it first; if it is green, there is nothing to do here.)
- Accepted and left: when every rung of a lane belongs to a skipped account the gateway uses the whole ladder while status still shows "skipped until …" on each rung.

## Files you own
`src/daemon.js`, `src/daemon/*.js`, `src/login.js`, `src/platform.js`, and any `src/` file the structural test names; new test files `test/p4-fix-*.test.js` and additions to `test/p4-*.test.js` files.

## Verify
1. `node --test test/structure-modules.test.js test/p4-*.test.js test/daemon.test.js test/login.test.js test/p2-process-module.test.js test/antigravity-cli-setup-platform.test.js test/self-update-desktop-host.test.js test/p1-async-worker.test.js` → fail 0.
2. `node scripts/check.js` → `… files OK`; `node --test > /tmp/r4fix.log 2>&1; grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/r4fix.log` → fail 0.

## Rules you would not otherwise know
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417` with data in `~/.dshproxy`; this session depends on it. Never stop, restart, configure or call it; never read or write `~/.dshproxy` or `~/.dsh`.** A CLI you run uses a temporary `DSHPROXY_HOME` with `"port": 65431, "backendPort": 65432` in its settings.
- Existing tests are frozen (gate): additions only; no added test line may skip tests or mention `process.exit` / `process.exitCode`. Do not edit `test/structure-modules.test.js`.
- Do not commit, stash, switch branches or push. No subagents, goals, installs or configuration changes. Keep each file's style.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/r4-modules/docs/work/0030-core-modules/reports/FIX1.md`, then reply in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: <test name> failed with <message> before the change
Concerns: <one line each, or none>
Report: <path>
```
