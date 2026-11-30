# Report: R1-FIX1 — the review findings

Status: **DONE_WITH_CONCERNS**. All six findings are closed and verified on macOS. F1 cannot be shown red or green on a Mac (concern 1); nothing was run on Windows.

Worktree `/Users/monkey/Projects/dshproxy/.agents/worktrees/r1-persistence`, branch `r1-persistence`, base `7be2a0d`. Not committed.

## What changed, finding by finding

| Finding | Change | Where |
|---|---|---|
| F1 | The fixture resolves its folder with `fs.realpathSync.native`, in one helper (`tempFolder`) that both places now use. No `fs.realpathSync(` without `.native` is left in the file. | `test/p1-async-worker.test.js` |
| F2 | Whether the file under the temporary name is this call's to remove is now decided by each create itself: refused with `EEXIST` means it was there before and is left; any other outcome, success or failure, means this call may have made it and it is removed. Before, the flag was set only after the second create had succeeded. | `src/filelock.js`, `replacement` |
| F3 | New option `refuseExisting` (default `false`: today's behaviour). With `true`, a file already under the name given as `temporary` is not removed: the call fails with the system's own `EEXIST` and leaves it. `desktop-worker.js` passes it for `pending`. | `src/filelock.js`, `src/self-update/desktop-worker.js` |
| F4 | The error after the last refused attempt keeps its sentence and now has `code` (the system's code) and `cause` (the system's last error). The two comments in the layer that said "within two thirds of a second" now say what is true: 630 ms of pauses, the attempts on top, about 0.7 s measured, during which `replaceFileSync` blocks. | `src/filelock.js` |
| F5 | `replaceFileSync` refuses a `beforeRename` step that returns anything with a `then`: `TypeError` naming the option, nothing renamed, temporary file removed. The step's own late rejection is caught, so it cannot end the process as an unhandled rejection. | `src/filelock.js` |
| F6 | The worker test now switches the checkout under the running worker (every file replaced by one that marks itself as loaded and throws) and only then has it write its result and its answer; it fails if any code of the new revision is loaded. The gap test asserts no call count any more. | `test/p1-async-worker.test.js`, `test/p1-filelock-replace.test.js` |

No other file under `src/` promised a duration for the retry: the callers' comments say "for a moment" and "waited out", which I left. `replaceFile`, `withLock` and `createIfAbsent` behave as before for their present callers, and every existing option keeps its default.

### The API after this round (replaces the lines of the S1 report it touches)

- `refuseExisting` (new), default `false`. Only matters together with `temporary`.
- `beforeRename`: `replaceFile` and `replaceFileAsync` wait for a promise it returns; `replaceFileSync` throws `TypeError` if it returns one.
- `retry: true`, after the seventh refused attempt: `Error("<target> could not be replaced (<CODE>): another program may have it open. Nothing was saved.")` with `code: "<CODE>"` and `cause: <the system's error of the last attempt>`. The S1 report says this error "has no `code`"; that is no longer so.
- Left behind afterwards: only a file that was under the temporary name before the call and could not be removed, or was not to be (`refuseExisting`).

## Verify

1. `node --test test/filelock.test.js test/p1-*.test.js test/structure-persistence.test.js test/self-update-install-worker.test.js test/self-update-install.test.js test/self-update-desktop-host.test.js test/profile.test.js test/krea-oauth.test.js test/p0-gateway-dump.test.js test/antigravity-cli-setup.test.js` → `tests 249, pass 247, fail 0, skipped 2` (both skips existed).
2. `node scripts/check.js` → `228 files OK`.
3. `node --test > /tmp/r1fix-suite.log 2>&1` → `tests 1557, pass 1542, fail 0, skipped 15`. Baseline at `7be2a0d`, same command: `tests 1540, pass 1525, fail 0, skipped 15`. The difference is the 17 new tests.
4. The three changed or new test files run 8 times in a row: 0 failed runs.
5. No added test line mentions `process.exit`, `process.exitCode`, `skip:`, `.skip(` or `.only(`.

Steps 1 and 2 were rerun after the mutation check below; the full suite ran before it, against the same bytes (sources compared after each restore).

### Red before green

`node --test test/p1-fix-filelock.test.js test/p1-async-worker.test.js test/p1-filelock-replace.test.js` before any production change: 66 tests, 17 failed.

- **F2**, six tests ("…after a left-over was removed, a temporary file that cannot be finished is removed too", flush fails and disk full, each form): `actual: ['result.json', 'result.json.tmp'], expected: ['result.json']`.
- **F3**, layer, three tests ("…with refuseExisting, a file already under the temporary name is an error…"): `the file was replaced`. Three more ("…of two writers with one temporary name and refuseExisting, the first stays whole and wins…"): `the file was replaced` for the two promise forms, and for `replaceFileSync` `ENOENT … rename '…/pending' -> '…/reply'`, which is the first writer finding its file taken from under it.
- **F3**, worker ("a worker that finds an answer being written in its mailbox fails with the system's error and leaves that answer whole"): `actual: [undefined, undefined], expected: ['EEXIST', 'open']`.
- **F4**, three tests ("…the sentence after the last refused attempt carries the system's code, and the system's error as its cause"): `actual: undefined, expected: 'EPERM'`.
- **F5** ("replaceFileSync refuses a step before the rename that answers with a promise…"): `Missing expected exception.`

F1 and F6 change tests, not code, so they have no red run of this kind. For F6 the proof that the tests can now fail is in the mutation check.

### Mutation check

Fourteen breaks of the finished code, one or two files at a time, each against the three test files; sources restored and compared byte for byte afterwards.

Caught, twelve:
- F2: a file made by the second create treated as not ours; a file that was there before removed.
- F3: `refuseExisting` ignored in the layer; the worker not passing it.
- F4: no `code`; no `cause`.
- F5: the promise let through; the late rejection left unhandled.
- F6, gap test: the non-blocking create done through a file handle fails with `gaps: 1` where 0 is expected.
- F6, worker test: the layer loaded only when first used, in both worker files, fails with `code of the new revision was loaded … install/src/filelock.js`. A worker that loads another module of the checkout when it answers fails the same way, naming `result.js`. The old test could not see this second one at all.

Survived, two, and rightly: the layer loaded late in only one of the two worker files. The other file still loads it when the worker starts, so the late `require` finds it already loaded and nothing of the new revision runs. That is what the test is there to guarantee, so it passes.

## Concerns

1. **F1 is unproven here.** On macOS `fs.realpathSync` and `fs.realpathSync.native` give the same answer for the temporary folder, so the four tests pass with either. The change is the one the brief asks for and matches what `test/self-update-install-worker.test.js` does; Windows CI is what will show it.
2. **F4 changes what two kinds of caller could see.** An error with a `code` is treated differently from one without in a few places (`self-update/install.js` L71 shows a general sentence when there is a code; `antigravity-cli/desktop.js` and `setup.js` look codes up in lists). I read each: none is reached by a retried replacement today, or it treats an unknown code as it treated none. And `cause` holds the system's own message with both paths in it, which `console.error(error)` would print; the sentence alone was chosen once to keep that out. Nothing in `src/` prints these errors whole today.
3. **F3's option is only as good as the name it guards.** `refuseExisting` makes `pending` a claim, as it was before the layer. A worker that dies between writing and renaming leaves a `pending` that nothing removes, and a later answer in that mailbox then fails with `EEXIST`. That is exactly the old behaviour, and each request has a mailbox of its own, so I left it; it is the price of the finding's "nothing is removed".
4. **F2's rule has one soft edge.** If the left-over could not be removed and the second create then fails with something other than `EEXIST` (on Windows a folder under that name, or a file still closing), the call now tries once more to remove what is there. It was going to remove it anyway, and a folder cannot be removed that way, so the existing test for that case still passes; I could not run it on Windows.

Not run: anything on Windows; `swift run … KitChecks`.

## Proposed wording

`docs/work/0026-persistence/reports/S1.md`, API table: add the row

`| refuseExisting | false | true: a file already under the name given as temporary is not removed; the call fails with the system's EEXIST and leaves it. For a name that says "someone is writing this". |`

and replace, in the `retry` row, "which has no `code`, as today" with "which carries the system's code as `code` and the system's error as `cause`"; in the `beforeRename` row, "`replaceFileSync` does not" with "`replaceFileSync` refuses a step that returns one (TypeError)". Its "blocks the process for 630 ms" (concern 4 there, and S3's report) should read "about 0.7 s (630 ms of pauses plus the attempts)".

`docs/work/0026-persistence/ledger.md`, under "Rulings":

- Ruling: the temporary name can be claimed (`refuseExisting`) and the update's reply does so — because before the layer `pending` was created exclusively and a second writer failed instead of taking the first one's file — cost if wrong: a `pending` left by a worker that died blocks later answers in that one mailbox.
- Ruling: the error after the last retry carries the system's `code` and `cause` — because a caller has to be able to tell a file in use from any other failure — cost if wrong: code that treats "has a code" as "internal error" would show its general sentence for it.

`README.md`: nothing; no user-visible message changed.
