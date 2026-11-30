# R4 — Core modules split; one place for platform paths and provider facts

Fourth release of the P1–P3 program (roadmap item P2-8). Base: `main` (`df50bf2`). Branch: `r4-modules`. A scout read the code first (30 Nov); its facts are in [ledger.md](ledger.md).

## Goal

The two largest core modules (`src/daemon.js`, 666 lines; `src/cli.js`, 770) are split along the seams that carry behaviour of their own; the account-level 429 breaker moves into `src/gateway/failover.js`; one module, `src/platform.js`, knows where Windows keeps PowerShell and System32; one module, `src/providers.js`, describes the four subscription providers. Five defects found beside them are fixed.

## Rules

- **R1 (defects)**: closed by a test at a public seam that fails on the base for the stated reason and passes after the smallest fix.
- **R2 (moves)**: everything else behaves as before: the same CLI output and exit codes (the apps read `status --json`, `stop` 0/2, and `start` exits 0 after a control stop), the same control routes, the same environment and working directory for every child process, each caller's own policy for a missing `SystemRoot` (they differ on purpose; see the ledger).
- **Existing tests are frozen** (gate): additions only. Tests that require `src/daemon.js` or `src/cli.js` keep working: `daemon.start` is still looked up on the module at call time (two tests monkeypatch it), `stopForRestart` stays exported from `src/cli.js`, `main(argv, out)` keeps its signature.
- No require cycle under `src/`; `src/platform.js` starts no process (only `src/video/picker/paid-process.js` starts processes for the paid code).

## Criteria

- **M1 (structure).** `test/structure-modules.test.js` passes: only `src/platform.js` names `powershell.exe` or a `System32` folder; `src/gateway/server.js` holds no account breaker; `src/daemon.js` holds no model cache and no drain logic and has at most 500 lines; `src/cli.js` holds no control client and no status rendering and has at most 560 lines; `src/accounts.js`, `src/login.js` and `src/backend/trial.js` keep no provider tables of their own and `src/providers.js` exists.
- **M2 (breaker).** `src/gateway/failover.js` owns the account breaker (three 429s from distinct models of one provider within 45 s skip that provider's rungs in lanes for 60 s, as today; forced models unaffected).
- **M3 (daemon).** `src/daemon/drain.js` (in-flight count, stop now, stop when idle, the stop call's hang-up handling) and `src/daemon/offerings.js` (one snapshot of what is offered: `isAvailable`, `accountOf`, `supportsImages`, with one `invalidate()`); `src/daemon.js` wires them.
- **M4 (CLI).** `src/cli/control-client.js` (the token and the HTTP calls to the gateway's control routes), `src/cli/status.js` (the status text and the `status --json` contract), `src/cli/start.js` (the start loop, `stopForRestart`, the rollback of the backend lock). Other subcommands stay in `src/cli.js`.
- **M5 (platform).** `src/platform.js` gives the Windows system folder and the paths of PowerShell, `tar.exe`, `reg.exe`, `cmd.exe`, `taskkill.exe` under it, each caller choosing its policy for a missing or odd `SystemRoot` (fallback to `C:\Windows`; required; required and matching `^[a-z]:\\windows$`). The eight files that build these paths today use it.
- **M6 (providers).** `src/providers.js` holds the four subscription providers (key, label, CLI aliases, sign-in route facts, model-owner names); `src/accounts.js`, `src/login.js`, `src/models.js`, `src/backend/trial.js` and the provider branches of `src/limits.js` read from it.
- **D1 (defect).** A sign-in, a removed, disabled or re-enabled account and a used limit reset clear the account breaker as they clear model cooling. *Scout: `afterChange` (daemon.js L302–312) clears model cooling only; the provider stays skipped for up to 60 s.*
- **D2 (defect).** Changing the primary account clears model cooling and the account breaker. *Scout: `accounts/primary` (L367–378) does not call `afterChange`.*
- **D3 (defect).** After a change to the accounts, what is offered is worked out again at the next request. *Scout: `afterChange` does not reset the `offered`, image or account caches; they stay stale for up to 5 s.*
- **D4 (defect).** `dshproxy status` shows a provider the breaker is skipping ("skipped until …" on its rungs, as for a cooling model). *Scout: today it is invisible; only a log line says so.*
- **D5 (defect).** The self-updater runs PowerShell by its full path under the Windows system folder, never by a bare name resolved from the working directory or PATH. *Scout: `src/self-update/desktop-host.js` L54, L57, L75.*

## Non-goals

- One module per CLI subcommand (they are 5–30 lines each and already throw or set the exit code).
- Merging the process-alive checks (`filelock.js`, `dsh/bundle.js`, `self-update/*`, `backend/install.js`): they differ on purpose.
- The bare `git` in the self-updater (it needs the user's own git; a separate decision).
- Display labels (R3 owns them). API and video providers (already one map each).

## Riskiest assumption

That the daemon can be split without changing the order in which its closures are created (the control routes close over `serial`, `order`, `answering` and more, some declared later). Hardest case: the stop call's hang-up handling, which `test/daemon.test.js` covers in depth.
