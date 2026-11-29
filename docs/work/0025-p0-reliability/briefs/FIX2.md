# Brief: FIX2 — close the findings of the branch reviews

You are the implementer for one fix round. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## Objective
The seven findings below, from two reviews of branch `p0-reliability`, are closed: each code change has a test that was red first; each test-only change is shown to still test the same behavior.

## Read first
- Spec: `/Users/monkey/Projects/dshproxy/.agents/worktrees/p0-reliability/docs/work/0025-p0-reliability/spec.md` (rule R1, non-goals)
- Start from: git worktree `/Users/monkey/Projects/dshproxy/.agents/worktrees/p0-reliability`, branch `p0-reliability`, at its current `HEAD`. Work only there. Pass that directory as the working directory of every command and use absolute paths under it.

## Findings
- **F1 (supervisor, slow spawn error; will fail on Windows CI).** `src/backend/supervisor.js` `start()`: the spawn error is looked at only at the top of the loop (about L171), so one `answers()` (up to 2 s) and a `sleep(300)` pass first; on Windows `portInUse` before the launch adds 1–2 s. `test/backend.test.js` about L354 asserts `Date.now() - started < 3000` with no skip. Expected: the spawn error is noticed as soon as it has happened (also right after `answers()` returns), and the test's bound allows for the unavoidable port probe: assert below 5000 ms, still well under the 6000 ms readiness timeout the test uses.
- **F2 (supervisor, `stop()` called twice or early).** `stop()` (about L187–199) sets `child = null` at once. A second `stop()` during the first one's wait resolves immediately although the backend has not exited. And a `stop()` that arrives before the spawn `error` event waits the full 12 s for an exit that never comes. Expected: every `stop()` call made while a stop is under way resolves when that stop resolves; a backend that could not be spawned (no pid) is treated as gone as soon as its `error` event has fired.
- **F3 (daemon, stale model cache after a sync).** `src/daemon.js` `syncNow()` takes lanes/models/primary over from the settings file but leaves the `offered` cache (`offered.at`, about L135) warm, so a model switched off in the file keeps serving for up to `ACCOUNT_CACHE_MS`. Expected: when what was taken over differs from what was in use, the cache is dropped in the same step (`offered.at = 0`, as `lanes/set` does).
- **F4 (daemon, inherited property names as lane names).** `POST lanes/set` (about L430–441) looks lanes up with `current.lanes[from]` and `current.lanes[laneName]`, which also finds inherited properties: `{name:"constructor",models:[…]}` answers 200 ok and saves nothing; the same for `previousName` `"constructor"`, `"__proto__"`, `"toString"`. Expected: only the file's own lanes count (`Object.hasOwn`); such a call is refused with the existing "There is no lane called …" sentence.
- **F5 (Foreplay picker, cancel during the exposure wait).** `src/provider-picker/index.js` (about L58–66) checks `options.signal?.aborted` before `await exposed()` and not after. A request cancelled during that wait goes on to write a quote or claim one (nothing is sent). Expected: after the wait a cancelled request answers `Request cancelled. No request sent.` and writes and claims nothing.
- **F6 (login, one file name for concurrent sign-ins).** `src/cli.js` login (about L599–606) uses the fixed name `login-config.yaml`: a second `dshproxy login` removes the first one's file, and the first one's `finally` removes the second's. Expected: each sign-in has a file of its own, `login-config.<pid>.yaml`, with the same rules as now (no API key, exclusive create, owner-only, removed in `finally`). At the start of a login, `login-config.*.yaml` files older than one day are removed (a sign-in that was killed leaves its file; it holds no secret). The old fixed-name file, if present, is removed too.
- **F7 (tests that depend on timing or on luck).**
  - `test/p0-gateway-leaks.test.js` (about L80 with L222): the stand-in backend's handler throws on the daemon's `GET /v1/models` (empty body → `JSON.parse("")`). Make the stand-in answer that request sanely.
  - `test/p0-gateway-dump.test.js` about L152: `pause(200)` then "no temp file left". Replace the fixed pause with a bounded poll for the condition.
  - `test/daemon.test.js` about L1564: an `until` bound of 2000 ms; give it the same generous bound the file uses elsewhere for a real daemon.
  - `src/gateway/server.js` about L308–319, comment only: say that in a shared sticky temporary folder a file another user left under the dump's name cannot be replaced, and the dump is then dropped; nothing is written through it.

## Files you own
- `src/backend/supervisor.js`, `src/daemon.js` (only `syncNow()` and the `lanes/set` route), `src/provider-picker/index.js`, `src/cli.js` (only the `login` case), `src/gateway/server.js` (the comment above `dumpFailure` only)
- Tests: `test/backend.test.js`, `test/p0-backend-process.test.js`, `test/daemon.test.js`, `test/foreplay-picker-flow.test.js`, `test/cli.test.js`, `test/login.test.js`, `test/p0-gateway-leaks.test.js`, `test/p0-gateway-dump.test.js`

## Out of bounds
- Every other file. `README.md` and `docs/`: propose wording in your report (the `login-config.yaml` row of README's file table needs the new name).
- Tests that exist on `8692246`: add to them, never weaken, skip or delete one. Tests this branch added may be changed where a finding says so; say in the report what each changed test still proves.
- Git: do not commit, stash, switch branches or push.

## Verify
1. `node --test test/backend.test.js test/p0-backend-process.test.js test/trial.test.js test/daemon.test.js test/foreplay-picker-flow.test.js test/cli.test.js test/login.test.js test/p0-gateway-leaks.test.js test/p0-gateway-dump.test.js test/provider-voice-picker.test.js` → fail 0.
2. `node scripts/check.js` → `… files OK`.
3. `node --test` → fail 0 (expect 15 skipped: platform skips).
For F1–F6 run the new test before the change and record its failure message. After the fixes run step 1 ten times in a loop and report any run that is not fail 0.

## Rules you would not otherwise know
- Test first, red for the behavioral reason, then the smallest fix at the root cause. Public seams only; fakes only for child processes, the clock and paid boundaries.
- No wall-clock sleep may decide a test's outcome: poll for the condition with a generous bound, or use a promise the test resolves.
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417` with data in `~/.dshproxy`; this session depends on it. Never stop, restart, configure or call it; never read or write `~/.dshproxy` or `~/.dsh`.** Temporary `DSHPROXY_HOME` and `DSH_HOME` only. No provider request, no paid call, no real sign-in.
- The Windows jobs of CI will run these tests on slower machines; a test must not assume macOS timing, and a POSIX-only test says why it is skipped on Windows.
- Keep each file's style. Comments say why, in plain words. No subagents, goals, installs or configuration changes. Do not print secrets.
- If two attempts at one finding fail, report `BLOCKED` for it and finish the others.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/p0-reliability/docs/work/0025-p0-reliability/reports/FIX2.md` (per finding: red output, change, green output), then send `lead` a message in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: <test name> failed with <message> before the change
Concerns: <one line each, or none>
Report: <path>
```
