# Report: R6-FIX1 — make the D2 and D3 tests able to fail

Only `test/p6-windows-leaks.test.js` changed. `app/*.cs` is unchanged: nothing showed that a fix is incomplete. Nothing was run on Windows. The PowerShell and test code below were checked by hand.

## D2 — "a CLI command that times out is ended together with the processes it started"
**Why it passed on the old code.** libuv puts every child that Node starts without `detached: true` into a job object with `KILL_ON_JOB_CLOSE`. The stand-in's grandchild was in the stand-in's job, so the old `process.Kill()` on node ended it as well.

**Change.** The stand-in now starts its process the way `src/self-update/desktop-host.js` does: `detached: true, stdio: 'ignore', windowsHide: true`, then `unref()`. It also has an `error` listener. libuv does not assign a detached child to its job (it sets `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP` instead). The stand-in itself is not in any kill-on-close job, because the test's Node job allows silent breakaway, so .NET's child is not in it.
- **Old code:** `process.Kill()` ends node only. The detached process keeps running, so the assert "the process the timed-out command started is still running" fails.
- **New code:** `taskkill /PID … /T /F` follows parent pids, and detaching does not change the parent pid. The process is ended, so the test passes.

**Cleanup.** `t.after` now reads the pid file itself when `pid` was never set, for example when an earlier assert failed. It then kills the process if it is still running.

## D3 — "the gateway check releases the connection of an answer that is not 200"
**Why it passed on the old code.** Two effects hid the defect. Both are inferred from .NET Framework behaviour; Windows was not observed directly.
1. A loopback ServicePoint has no connection limit unless one is set, so a held connection never made a later check wait.
2. The old fixture answered with 32 bytes. The open count stayed at 3 or below, which means .NET reused the connections. So an answer that arrives whole with its headers releases its connection even when it is not disposed. **For a short answer like the gateway's own 503, D3 cannot be seen. It may cost nothing beyond the undisposed managed object.**

**Change.**
- Before the checks, the PowerShell sets `ServicePointManager.DefaultConnectionLimit = 2`, and `FindServicePoint(<origin>/dshproxy/status).ConnectionLimit = 2`.
- The fixture's 503 body is 1 MiB with a `content-length`. That is far beyond any first read and beyond `MaximumErrorResponseLength` (64 KB), so the connection stays busy until the response is closed.
- The fixture records the most connections open at any check. That replaces the final `WebClient` `/open` request, which would itself have waited behind held connections on the old code.
- **Old code:** two undisposed answers hold both connections. Checks 3–20 wait, time out after 1.5 s (about 27 s in all), and never reach the server. The assert `checks == 20` fails with "only 2 of 20 checks reached the gateway: the others waited for a connection an earlier answer still held".
- **New code:** `error.Response.Close()` drains or aborts the connection. All 20 checks arrive and `most <= 3` holds.

The test name is unchanged. It now does show D3, but only for an answer too large to arrive with its headers. If the Windows run shows the old code passing anyway, the next step is to rename the test to what it asserts, following the brief's fallback. The code fix stays either way: disposing a `WebException`'s `Response` is the documented rule.

## Verify (observed on this Mac; the tests return early here)
1. `node --test test/p6-windows-leaks.test.js test/structure-desktop.test.js` → `tests 8, pass 8, fail 0`.
2. `node scripts/check.js` → `267 files OK`.
3. The file has no `skip`, `.only(` or `process.exit`.

## Red before green (for the lead's Windows CI run, old `app/` from `53288f2`)
- D2 must fail on "the process the timed-out command started is still running".
- D3 must fail on "only 2 of 20 checks reached the gateway…".
- Both must pass on the current `app/`.

## Concerns
- **D3 rests on unverified reading.** The red result depends on how .NET Framework treats an unread 1 MiB error body and an explicit ServicePoint limit on loopback. Both come from reading the reference source from memory; neither was observed.
- **Old-code run time.** D3 takes about 27 s on the old code because of the timeouts. That is within the 150 s PowerShell limit.
