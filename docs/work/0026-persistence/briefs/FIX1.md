# Brief: R1-FIX1 — close the review findings

You are the implementer for one fix round. Read this file fully before acting.

## Objective
The six findings below, from two reviews of branch `r1-persistence`, are closed: each code change has a test that was red first.

## Read first
- Spec: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r1-persistence/docs/work/0026-persistence/spec.md` (rules R1 and R2). The layer's report: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r1-persistence/docs/work/0026-persistence/reports/S1.md`.
- Worktree: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r1-persistence` (branch `r1-persistence`, at its current HEAD). Work only there: pass that directory as the working directory of every command and use absolute paths under it. Do not touch any other checkout.

## Findings
- **F1 (MAJOR, Windows CI).** `test/p1-async-worker.test.js` about L30 (and L147) uses `fs.realpathSync`, which does not expand Windows 8.3 short names; the runner's temporary folder is normally `C:\Users\RUNNER~1\…`. `preflight` in `src/self-update/install.js` L13 compares against `fs.promises.realpath` (the native one), so on Windows the tests at about L110 and L127 would get "Symlinked install folders are unsupported." instead of what they assert, and the tests at about L66 and L76 would pass for the wrong reason. Expected: the fixture resolves its folder the way `test/self-update-install-worker.test.js` L11 does (`fs.realpathSync.native` or the promises form), in every place of this file.
- **F2 (temporary file left).** `src/filelock.js` about L196–204: with a caller-named `temporary`, a left-over at that path, and a second create that fails after it made the file (ENOSPC, EIO, a failed flush), `ours` is still false and the new half-written file stays. Expected: whatever this call created is removed; only a file that was there before and could not be removed is left alone. All three forms.
- **F3 (exclusive create lost for the update's reply).** The layer removes a left-over under a caller-named `temporary`; `src/self-update/desktop-worker.js` used to create `pending` exclusively, so a second overlapping writer failed with EEXIST and the first stayed intact. Expected: an option on the layer (name it for what it does; default: today's behaviour) under which a file already at the temporary path is an error passed on as the system gave it (EEXIST) and nothing is removed; `desktop-worker.js` uses it. Two overlapping replies with one `pending`: the first is intact and wins, the second rejects with EEXIST.
- **F4 (the error after the last retry).** After the last refused rename the layer throws its sentence without the system's `code`. Expected: the same sentence (existing tests assert it), with `code` set to the system's code and `cause` set to the system's error. Also correct every comment under `src/` and the layer's header that promises "at most 630 ms": the pauses add up to 630 ms; with the attempts themselves a block of about 0.7 s was measured.
- **F5 (a promise from `beforeRename` in the synchronous form).** `replaceFileSync` goes on to rename when `beforeRename` returns a promise, and a rejection is unhandled. Expected: the synchronous form refuses a step that returns a thenable: it throws a TypeError naming the option, nothing is replaced, the temporary file is removed.
- **F6 (two tests that do not prove what they say).** `test/p1-async-worker.test.js` about L146–177: the "never from the stage" half cannot fail (nothing resolves into the stage from the installed files). Make it able to fail (for example a staged copy of the layer that would be picked up if the worker resolved through the stage and that marks itself as loaded), or rename the test to what it does prove. `test/p1-filelock-replace.test.js` about L448 asserts a call count (3, 6): assert the behaviour instead (the pauses that were asked for, the content on disk).

## Files you own
- `src/filelock.js`, `src/self-update/desktop-worker.js`, and comments only in the other files under `src/` that mention 630 ms
- `test/p1-filelock-replace.test.js`, `test/p1-async-worker.test.js` (both were added by this branch, so their lines may change), new files named `test/p1-fix-*.test.js`

## Out of bounds
- Every other file. Tests that exist on `main` are frozen: additions only. No added test line may skip tests (`skip:`, `.skip(`, `.only(`) or mention `process.exit` / `process.exitCode`.
- The behaviour of `replaceFile`, `withLock` and `createIfAbsent` for their present callers, and every existing option's default.
- Git: do not commit, stash, switch branches or push. Docs: propose wording in the report.

## Verify
1. `node --test test/filelock.test.js test/p1-*.test.js test/structure-persistence.test.js test/self-update-install-worker.test.js test/self-update-install.test.js test/self-update-desktop-host.test.js test/profile.test.js test/krea-oauth.test.js test/p0-gateway-dump.test.js test/antigravity-cli-setup.test.js` → fail 0.
2. `node scripts/check.js` → `… files OK`.
3. `node --test > /tmp/r1fix-suite.log 2>&1; grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/r1fix-suite.log` → fail 0.
For F2–F5 run the new test before the change and record its failure message.

## Rules you would not otherwise know
- Test first, red for the behavioural reason, then the smallest change. Fakes only for the file-system calls a test must make fail, the clock and child processes. No wall-clock sleep may decide an outcome. POSIX-only assertions are guarded inside the test body with a reason; Windows CI runs every test.
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417` with data in `~/.dshproxy`; this session depends on it. Never stop, restart, configure or call it; never read or write `~/.dshproxy` or `~/.dsh`.** Temporary folders only.
- Keep the file's style. No subagents, goals, installs or configuration changes.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/r1-persistence/docs/work/0026-persistence/reports/FIX1.md`, then send `lead` a message in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: <test name> failed with <message> before the change
Concerns: <one line each, or none>
Report: <path>
```
