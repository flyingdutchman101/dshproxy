# R1 — One atomic write layer

First release of the P1–P3 program (roadmap item P1-5). Base: `main` after the model-retirement merge. Branch: `r1-persistence`.

## Goal

Every file DSHProxy replaces by "write a temporary file, then rename it over the target" is replaced through one implementation in `src/filelock.js`. Four defects found beside it are fixed. A scout read the code first (29 Nov); its inventory is in [ledger.md](ledger.md).

## Rule for the defects (R1, as in 0025)

A defect is closed by a test at a public seam that fails on the base for the stated reason and passes after the smallest fix, or by written evidence that it is not a defect.

## Rule for the refactor (R2)

A writer moved onto the layer behaves as before for its callers: same file, same content, same permissions, same sync or async signature, same error for a file that cannot be replaced, no temporary file left behind. Where today's behaviour differs between writers, each keeps its own (the layer takes options). One improvement is allowed and wanted: on Windows a rename refused with EPERM, EBUSY or EACCES is retried as `replaceFile` already does, where that does not change what an existing test asserts.

**Existing tests are frozen**: no line of a file under `test/` or `integrations/dsh-video/test/` that exists at the start may be changed, moved or removed. New tests are new lines or new files. A gate checks this (see the ledger).

## Non-goals

- **No new locks.** `settings.json`, `backend.lock.json` and the Harness profile files stay without a cross-process lock, as README's known limits say. A lock there needs either a blocking wait on the gateway's event loop or async signatures through 83 synchronous test call sites, new `.lock` files beside the Harness's files, and new busy errors: a behaviour change, not this release.
- In-place writers (`backend-config.yaml`, `backend.pid`, `trial-config.yaml`, `backend.lock.json` on first use, the picker's exclusive-create records) stay as they are.
- Renames that move something (data-folder migration, log rotation, the backend binary into place, app-bundle swaps) stay where they are.
- No storage format, file name or permission changes. No dependency changes.

## Criteria

- **B1 (structure).** `test/structure-persistence.test.js` passes: outside `src/filelock.js` no source under `src/` renames a file except the listed moves, and no module under `src/` requires itself through others. Today: 11 ad-hoc writers, 1 cycle (`settings.js` ↔ `presets.js`).
- **B2 (the layer).** `src/filelock.js` offers what the writers need and no more: a synchronous and an asynchronous replace; options for the file mode, for flushing to disk before the rename, for the temporary file's name, for a step run just before the rename (the Antigravity writer checks for cancellation there), and for how a refused rename is retried. The stores that already use `withLock` and `replaceFile` behave as before.
- **B3 (callers).** Each of the 11 writers uses the layer and meets rule R2: `settings.js` (settings.json), `app.js` (models.json), `control.js` (control.token, 0600), `backend/updater.js` and `cli.js` (backend.lock.json), `dsh/profile.js` (cordis.patch.yml, .credentials.yaml; its tidy-up of left-over temporaries still finds them), `gateway/server.js` (failure dump: 0600, not awaited, nothing synchronous on the request path), `krea-helper/oauth.js` (session: 0600, flushed), `self-update/install-worker.js` and `desktop-worker.js` (0600; the worker loads code only from the installed checkout), `antigravity-cli/provider.js` (the cancellation check before the rename).
- **B4 (cycle).** `settings.js` and `presets.js` no longer require each other; both keep their exports.
- **D1 (defect).** A snapshot unlocks the master key at most once, also when both an API key and a custom endpoint are saved. *Scout: `app.js` unlocks once in `readProviders` and once in `readCustom`.*
- **D2 (defect).** A limits lookup that began before `clear()` (or before a reset is used) does not put its result back afterwards, and a lookup after `clear()` does not join one from before. *Scout: `limits.js` `clear()` empties the cache only.*
- **D3 (defect).** `profile.verify()` reads each profile once; an unreadable profile is reported once. *Scout: three reads, three identical messages.*

## Riskiest assumption

That one layer can serve synchronous and asynchronous writers, three processes (gateway, Krea helper, detached self-update worker) and another program's files without changing what any existing test sees. Hardest case: `src/dsh/profile.js`, whose tests require a synchronous throw with the system's error code and no temporary left. The layer (S1) is built against that case first.

## Rejected alternatives

- Locking `settings.json` now: see non-goals.
- Marker comments on the allowed renames instead of a list in the test: touches four more production files for no behaviour.
