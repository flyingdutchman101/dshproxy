# Report: R4-FIX1

Status: DONE_WITH_CONCERNS (F3 not done: it needs a frozen test line changed; nothing committed)

## Changes
- **F1 (D2)** `src/daemon.js` `syncNow`: when the sync finds the primary account changed in the settings file, it now runs `failover.clear()` before `order.refresh()`, as the `accounts/primary` control route does.
- **F2 (D1)** `src/login.js`: `createLogins` takes a new optional `onSignedIn` (default no-op). `status()` calls it once, when a session first goes from `wait` to `ok`. A poll whose backend answer arrives after another poll already finished the session now returns the session's state and does not finish it again. Before this, two concurrent polls could both finish it. `src/daemon.js` passes `onSignedIn: () => afterChange()`, and the `GET login/status` route returns `logins.status(...)` unchanged. Later polls still answer `ok` with the account.
- **F3 (D5)**: not changed. `test/p4-platform-paths.test.js` L14 (added in S3, `b089ba0`, under `protect: test/**`) asserts `systemRoot('fallback', { SystemRoot: 'relative' }) === 'relative'`. The requested behaviour turns that line red, and additions only cannot fix it. The fix itself is one line in `src/platform.js` L18: `const root = env.SystemRoot; return typeof root === 'string' && path.win32.isAbsolute(root) ? root : FALLBACK;` (the same absolute check as 'required'). It also needs L14 changed to expect `'C:\\Windows'`, which needs the lead's or the user's approval. The parent was told mid-run.
- **F4**: `node --test test/structure-modules.test.js` was green before any change (8/8), so there was nothing to do.

## New tests
- `test/p4-fix-daemon-changes.test.js` (real `daemon.start`, backend stand-in on a spare loopback port, frozen clock; same harness as `p4-daemon-offerings`):
  - "D2: a primary account changed in the settings file clears model cooling and the breaker at the next sync": trips the breaker, writes `primary` to the settings file, calls `models/refresh`, then checks the status and what gets served.
  - "D1: a finished sign-in is handled once; later polls still answer ok and clear nothing": a Kimi device sign-in. The first ok poll clears the breaker. The breaker is tripped again, and three more ok polls must leave it in place.
- `test/p4-fix-login-once.test.js`: "two polls answered together finish the sign-in once; every later poll still answers ok". Uses a fake Management API, which is the external boundary.

## Red before green (observed)
- The D2 daemon test failed on the unfixed source: `coolingUntil` was `'2026-11-30T10:35:51.841Z'`, expected `null`. Its primary-taken-over assertion had already passed.
- The D1 daemon test failed on the unfixed source with `a later poll clears nothing` (`coolingUntil` was `null`).
- The login concurrency test failed with the new stale-poll guard taken out (temporary edit, then restored): `actual: ['kimi','kimi']`, expected `['kimi']`. On the base it fails too, because `onSignedIn` did not exist.

## Verify
1. `node --test test/structure-modules.test.js test/p4-*.test.js test/daemon.test.js test/login.test.js test/p2-process-module.test.js test/antigravity-cli-setup-platform.test.js test/self-update-desktop-host.test.js test/p1-async-worker.test.js` → `ℹ tests 164 / pass 164 / fail 0 / skipped 0`
2. `node scripts/check.js` → `263 files OK`; `node --test > /tmp/r4fix.log 2>&1` → `ℹ tests 1701 / pass 1686 / fail 0 / skipped 15`

## Concerns
- F3 is open until the change to the frozen L14 is approved (see above).
- `afterChange` now runs inside `logins.status()`, before the route answers. The order is the same as before: the change is handled, then the answer is sent.
