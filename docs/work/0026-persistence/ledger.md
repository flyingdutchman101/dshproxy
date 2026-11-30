# Ledger: R1 — One atomic write layer

## Completion contract

- **Outcome**: on `main`, every temporary-file-and-rename file replace under `src/` goes through `src/filelock.js`, no module under `src/` is in a require cycle, defects D1–D3 are fixed with tests that were red first, and no existing test line changed.
- **Evidence**: `node "$HOME/.dsh/skills/loop-design/scripts/goal-gate.cjs" check gate-r1.json` exits 0 in the `r1-persistence` worktree (checks: `node --test test/structure-persistence.test.js` red at the start and green at the end; `node --test` green; `node scripts/check.js` green; protected: `test/**`, `integrations/dsh-video/test/**`, `scripts/check.js`). Then `swift run --package-path app-macos KitChecks` passes, and all 7 CI jobs are green on the PR head and again on `main`.
- **Scope**: `src/filelock.js` and the files named in [plan.md](plan.md); new tests; `README.md` and `docs/` by the lead. Unchanged: every existing test line, storage formats, file names and permissions, the desktop apps, the user's installed app and data.
- **Stop and report**: a criterion that cannot be met without changing an existing test line; the gate answering "needs a human"; the same failure surviving two different fixes; anything that needs an approval not given (the standing approval covers push, PR and merge when all 7 checks are green; it does not cover the installed app).

Gate armed 30 Nov 00:40 (`gate-r1.json`, kept out of git by `.git/info/exclude`): `structure` red, `suite` red (it contains the structure test), `syntax` green.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Scout (claims checked against the code) | done | summary below |
| Spec and plan written | done | [spec.md](spec.md), [plan.md](plan.md); no approval gate: the user said go for P1–P3 and chose the standing approval |
| S1 verify | done | lead reran: 40 new tests red on the base source, 207 pass, 0 fail with the layer (filelock, the stores that use it, Antigravity setup); no existing test line changed; [reports/S1.md](reports/S1.md) |
| S5 verify | done | lead reran: 5 new tests red on the base source, 107 pass, 0 fail after; [reports/S5.md](reports/S5.md) |
| S2 verify | done | lead reran: 6 new tests red on the base source, 177 pass, 0 fail after; `d02d12e` |
| S3 verify | done | lead reran: 9 new tests red on the base sources, 187 pass, 0 fail after; one fix round (a test line that touched `process.exitCode`); `cd6cdc2` |
| S4 verify | done | pure move: 163 pass, 0 fail with the change; one new test red on base (the worker did not load the layer yet); `b10465b` |
| Integration: gate check, KitChecks | done (after FIX1: `check --attempt` passed, attempt 1 of 3; KitChecks 49 passed); earlier: 30 Nov 01:27: gate `pass: 3 check(s) green, protected files intact`; KitChecks 49 passed |
| Independent review | done; findings fixed in FIX1 (lead reran: 17 new tests red on the previous sources; [reports/FIX1.md](reports/FIX1.md)) | (a) other model family, diff only: `gemini-4-carbon-high` via the reviewer lane, [reports/review-cross-family.txt](reports/review-cross-family.txt) (its "no tests" finding came from an empty test list in my packet, not from the branch); (b) fresh-context **self-review** that ran code: 0 blocker, 1 major (a Windows path in a new test), minors. Accepted findings: [briefs/FIX1.md](briefs/FIX1.md) |
| PR, CI on Windows and macOS, merge | merged | on `main` at `d849a15` (recorded 30 Nov 2026 by R7) |

Next step: none; R1 is merged into `main` (`d849a15`).

## Slices

`<slice> | <status> | verify | files | fix rounds | commit`

- S1 | accepted with concerns ruled | 207 pass, 0 fail; red 40 on base | 2 | 0 | head of `r1/s1-layer`
- S5 | accepted | 107 pass, 0 fail; red 5 on base | 2 | 0 | `21a270b` on `r1/s5-limits`

## Rulings

- Ruling: no new cross-process locks in R1 — because a lock on `settings.json` or the profile files needs a blocking wait on the gateway's event loop or async signatures through 83 synchronous test call sites, and adds busy errors and `.lock` files beside the Harness's files — cost if wrong: the lost-update window between a CLI command and the daemon (documented in README) stays.
- Ruling: the allowed renames are a list in the structural test, by file and count — because marker comments would touch four more production files.
- Ruling: existing tests are frozen by the gate — because a refactor that needs an old test changed is not behaviour-preserving until a person agrees.

- Ruling: the layer has three forms (`replaceFileSync`, `replaceFile` as before, `replaceFileAsync`) — because one existing test requires the rename to go through `fs.renameSync` and another forbids every blocking call on its path.
- Ruling: the Windows retry is each caller's choice (`retry: process.platform === "win32"`), wanted for settings.json, models.json, control.token and backend.lock.json — because a save lost to a file the desktop app has open is worse than a pause of at most 630 ms; off for the profile writer and the failure dump, whose tests assert the opposite.
- Ruling: no persistent goal was created — `create_goal` needs a direct human turn and this work is driven by implementer reports; the gate stays the completion check (`check --attempt` by the lead).

- Ruling: the structural test's known gaps stay — a replace by copy-and-delete is not seen, the four files that hold the listed moves are checked by count and not by meaning, and code outside `src/`, `bin/` and the plugin's `lib/` is not read — because closing them needs a parser, and the reviewer of each later change sees the list.
- Ruling: the Krea session's error after the last retry keeps the layer's sentence — every reader discards the error's code (traced by S4 and by the review); FIX1 adds `code` and `cause` to it anyway.
- Ruling: the asynchronous form clears up once where the synchronous one retries — same as before the move for the Krea session and the dump.
- Note: `test/keywrap-darwin.test.js` (about L156, a 1-second limit for a stand-in program) failed in two of three suite runs of one implementer under a load average of 22–25, and passes alone; not touched by this release.

## Scout facts the slices rely on (read in the code at `2d13749`)

- 11 ad-hoc writers: `settings.js` (settings.json; temp `<file>.<pid>.tmp`, no mode, sync), `app.js` saveDiscovery (models.json, sync), `control.js` (control.token, 0600, sync), `backend/updater.js` and `cli.js` rollbackLock (backend.lock.json, sync; cli uses a fixed `<file>.tmp`), `dsh/profile.js` writeWhole (cordis.patch.yml and .credentials.yaml; temp `<file>.dshproxy-<pid>.tmp`, removed on failure, sync; `tidy()` sweeps only `<file>.dshproxy-<digits>.tmp`; chmod 600 after the rename on darwin for credentials), `gateway/server.js` dump (random temp, exclusive create, 0600, async and not awaited; `p0-gateway-dump.test.js` forbids `writeFileSync`/`openSync`/`renameSync` on that path), `krea-helper/oauth.js` (session.v1; exclusive create, fsync, 0600, own retry `patiently`, under `withLock`), `self-update/install-worker.js` (result file in `<root>/.git`, fixed `.tmp`, 0600, under its own mkdir lock), `self-update/desktop-worker.js` (`pending` written exclusively then renamed to the reply name, 0600), `antigravity-cli/provider.js` (already `replaceFile`, with a rename hook that checks for cancellation and calls `fs.renameSync`).
- `filelock.js` today: `withLock(target, work, opts)` async; `replaceFile(target, text, { rename, sleep })` returns a promise but writes and renames synchronously, temp `<target>.<pid>.<12 hex>.tmp`, retries EPERM/EBUSY/EACCES 7 times in 630 ms on every platform, then throws "…could not be replaced (CODE)… Nothing was saved."; no mode, no fsync; `createIfAbsent` sync.
- `test/profile.test.js` (about L535–567): a profile that cannot be replaced must throw synchronously with EPERM/EACCES and leave no `.tmp`.
- Private data files rely on `umask 077` set in `bin/dshproxy.js` on darwin (`test/modes-darwin.test.js`), not on per-file modes.
- The detached self-update worker must not load code from the staged checkout (`desktop-host.js` L3–4); it runs from the installed one.
- Cycle: `presets.js` requires `settings.js` at the top; `settings.js` requires `presets.js` inside `load()` and `save()`.
- D1: `app.snapshot()` → `readProviders` and `readCustom` each call `loadMasterKey`. D2: `limits.js` `clear: () => cache.clear()`; a read under way stores its result afterwards and `reading` is not cleared; `useReset` has the same gap. D3: `profile.verify()` calls `readPatch` three times per profile.
