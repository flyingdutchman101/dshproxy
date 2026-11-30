# Brief: R6-FIX1 — make the D2 and D3 tests able to fail

You are the implementer for one fix round. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## Facts from Windows CI
- Run 46411551325 (the S2 fixes): all green.
- Run 46411558537 (`test/p6-windows-leaks.test.js` against the code before S2, i.e. `git show 53288f2:app/...`): the D1 test (L110) and the D4 test (L204) fail, as they must. **The D2 test (L74) and the D3 test (L171) pass on the old code**, so they do not show the defects.
- Likely reason for D2: Node on Windows (libuv) puts every child it starts without `detached: true` into a job object that is closed when that Node process ends, so the stand-in's grandchild dies with the stand-in even when only node is killed. A real command's own child can be started detached (read `src/` for how the CLI starts the backend or other long-lived processes and model the stand-in on it).
- Likely reason for D3: on loopback, the .NET Framework does not limit connections per host the way the test assumed, or the undisposed response is closed by the server's keep-alive; the count of open connections stayed at or under 3 on the old code.

## Objective
The D2 test fails on the old `Cli.Run` for the behavioural reason (the started process survives) and passes on the fixed one; the D3 test does the same for the undisposed response — or, if D3 cannot be observed from a test, the report gives written evidence (what was tried, why it cannot be seen) and the D3 test is reworded to assert only what it can show, without claiming to prove D3.

## Read first
- `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop/docs/work/0032-desktop-split/spec.md` (R1: a defect is closed by a test that fails on the base, or by written evidence that it is not observable); `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop/docs/work/0032-desktop-split/reports/S2.md`; `test/p6-windows-leaks.test.js` (new in this release; you may change its lines).
- Worktree: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop` (branch `r6-desktop`, current HEAD). Work only there.

## Acceptance criteria
- D2: the stand-in starts its own process **detached** (and, if needed, in a way that escapes the parent's job: `detached: true`, `stdio: 'ignore'`, then `unref()`), writes its pid, hangs; `Cli.Run` with a short timeout; the test asserts that process is gone afterwards. It must fail against the old `Cli.Run` (`git show 53288f2:app/Cli.cs` shows it: `process.Kill()` on node only) — the lead proves that in a CI run.
- D3: make the effect visible if you can (for example: `ServicePointManager.DefaultConnectionLimit` set to 2 in the PowerShell before the checks, and a check count above it, so that undisposed responses make later checks wait and time out; or count the server's open sockets after forcing no keep-alive reuse). If after a real attempt you find it cannot be observed, say so in the report with the reasons, keep the code fix (it is the documented .NET rule: a `WebException`'s `Response` must be disposed), and rename the test to what it asserts.
- Nothing else changes. `app/*.cs` may change only if a test shows the fix is incomplete.

## Files you own
`test/p6-windows-leaks.test.js`; `app/Cli.cs` and `app/MainForm.Gateway.cs` only if needed.

## Verify (on this Mac; the tests return early here)
1. `node --test test/p6-windows-leaks.test.js test/structure-desktop.test.js` → fail 0.
2. `node scripts/check.js` → `… files OK`.
Desk-check the PowerShell and C# 5 you write; the lead runs it on Windows against both the old and the new code.

## Rules you would not otherwise know
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417`; this session depends on it and on the app installed at `/Users/monkey/Projects/dshproxy`. Never stop, restart, configure or call it; never touch that app; never read or write `~/.dshproxy` or `~/.dsh`.**
- No added test line may skip tests (`skip:`, `.skip(`, `.only(`) or mention `process.exit` / `process.exitCode`. Do not edit other existing tests or `test/structure-desktop.test.js`.
- A test that starts a detached process must end it in `t.after` whatever happens.
- Do not commit, stash, switch branches or push. No subagents, goals, installs or configuration changes.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/r6-desktop/docs/work/0032-desktop-split/reports/FIX1.md`, then reply in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: to be shown in Windows CI (what each test must do on the old code)
Concerns: <one line each, or none>
Report: <path>
```
