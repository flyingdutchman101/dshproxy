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
| S1 verify | open | |
| S5 verify | open | |
| S2 verify | open | |
| S3 verify | open | |
| S4 verify | open | |
| Integration: gate check, KitChecks | open | |
| Independent review | open | |
| PR, CI on Windows and macOS, merge | open | |

Next step: collect S1 and S5 (teammates `r1-s1`, `r1-s5`); then dispatch S2, S3, S4 from S1's accepted commit.

## Slices

`<slice> | <status> | verify | files | fix rounds | commit`

## Rulings

- Ruling: no new cross-process locks in R1 — because a lock on `settings.json` or the profile files needs a blocking wait on the gateway's event loop or async signatures through 83 synchronous test call sites, and adds busy errors and `.lock` files beside the Harness's files — cost if wrong: the lost-update window between a CLI command and the daemon (documented in README) stays.
- Ruling: the allowed renames are a list in the structural test, by file and count — because marker comments would touch four more production files.
- Ruling: existing tests are frozen by the gate — because a refactor that needs an old test changed is not behaviour-preserving until a person agrees.

## Scout facts the slices rely on (read in the code at `2d13749`)

- 11 ad-hoc writers: `settings.js` (settings.json; temp `<file>.<pid>.tmp`, no mode, sync), `app.js` saveDiscovery (models.json, sync), `control.js` (control.token, 0600, sync), `backend/updater.js` and `cli.js` rollbackLock (backend.lock.json, sync; cli uses a fixed `<file>.tmp`), `dsh/profile.js` writeWhole (cordis.patch.yml and .credentials.yaml; temp `<file>.dshproxy-<pid>.tmp`, removed on failure, sync; `tidy()` sweeps only `<file>.dshproxy-<digits>.tmp`; chmod 600 after the rename on darwin for credentials), `gateway/server.js` dump (random temp, exclusive create, 0600, async and not awaited; `p0-gateway-dump.test.js` forbids `writeFileSync`/`openSync`/`renameSync` on that path), `krea-helper/oauth.js` (session.v1; exclusive create, fsync, 0600, own retry `patiently`, under `withLock`), `self-update/install-worker.js` (result file in `<root>/.git`, fixed `.tmp`, 0600, under its own mkdir lock), `self-update/desktop-worker.js` (`pending` written exclusively then renamed to the reply name, 0600), `antigravity-cli/provider.js` (already `replaceFile`, with a rename hook that checks for cancellation and calls `fs.renameSync`).
- `filelock.js` today: `withLock(target, work, opts)` async; `replaceFile(target, text, { rename, sleep })` returns a promise but writes and renames synchronously, temp `<target>.<pid>.<12 hex>.tmp`, retries EPERM/EBUSY/EACCES 7 times in 630 ms on every platform, then throws "…could not be replaced (CODE)… Nothing was saved."; no mode, no fsync; `createIfAbsent` sync.
- `test/profile.test.js` (about L535–567): a profile that cannot be replaced must throw synchronously with EPERM/EACCES and leave no `.tmp`.
- Private data files rely on `umask 077` set in `bin/dshproxy.js` on darwin (`test/modes-darwin.test.js`), not on per-file modes.
- The detached self-update worker must not load code from the staged checkout (`desktop-host.js` L3–4); it runs from the installed one.
- Cycle: `presets.js` requires `settings.js` at the top; `settings.js` requires `presets.js` inside `load()` and `save()`.
- D1: `app.snapshot()` → `readProviders` and `readCustom` each call `loadMasterKey`. D2: `limits.js` `clear: () => cache.clear()`; a read under way stores its result afterwards and `reading` is not cleared; `useReset` has the same gap. D3: `profile.verify()` calls `readPatch` three times per profile.
