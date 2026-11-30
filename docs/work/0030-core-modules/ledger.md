# Ledger: R4 — Core modules split; one place for platform paths and provider facts

## Completion contract

- **Outcome**: on `main`, `src/daemon.js` and `src/cli.js` are split along the seams of the spec, the account breaker lives in failover, `src/platform.js` and `src/providers.js` are the one place for their facts, defects D1–D5 are fixed with tests that were red first, and no existing test line changed.
- **Evidence**: `goal-gate check gate-r4.json` exits 0 in the `r4-modules` worktree (`node --test test/structure-modules.test.js` red at the start and green at the end; `node --test` green; `node scripts/check.js` green; `test/**` and `integrations/dsh-video/test/**` protected). KitChecks passes. All 7 CI jobs green on the PR head and on `main`.
- **Scope**: the files in [plan.md](plan.md); new tests; packaging list and docs by the lead. Unchanged: CLI output and exit codes, control routes, every child process's environment and working directory, the desktop apps, the user's installed app and data.
- **Stop and report**: a move that needs an existing test line changed; the gate answering "needs a human"; the same failure surviving two different fixes.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Scout | done | facts below |
| Spec and plan | done | [spec.md](spec.md), [plan.md](plan.md) |
| S1 verify | done | lead reran: 4 of 5 new tests red on the base, 154 pass 0 fail after; `4a98ef3` |
| S3 verify | done | lead reran: the D5 test red on the base (bare `powershell.exe` three times), 199 pass 0 fail 4 skipped after; `8c10941` |
| S5 verify | done | pure move: the pinning test passed 11/11 before and after; 172 pass 0 fail 1 skipped |
| S2 verify | done | lead reran: 3 of 5 new tests red on the base (D2, D3, D4; D1 already closed by S1 and pinned at daemon level), 159 pass 0 fail after; `daemon.js` 666 → 484 lines |
| S4 verify | done | pure move: 135 pass 0 fail (CLI, daemon, video command, self-update command, Antigravity desktop, core writers, structure); `cli.js` 773 → 469 lines; the kit's `status --json` carries `display` |
| Gate check, KitChecks | merged | on `main` at `80af96d` (recorded 30 Nov 2026 by R7) |
| Reviews | done; FIX1 closed F1, F2 with tests red on the previous sources (F3 dropped, F4 nothing to do) | (a) other model family, diff only (`gemini-4-carbon-high`): 1 major, 1 minor, neither holds (the discovery read already catches a bad file and the old code had no `try` either; `path` is the Windows one on Windows); (b) fresh-context **self-review** that ran the CLI old vs new (byte-identical) and built and loaded the kit: 0 blocker, 0 major, minors. The lead tightened the structural test; the rest in [briefs/FIX1.md](briefs/FIX1.md) |
| PR, CI, merge | merged | on `main` at `80af96d` (recorded 30 Nov 2026 by R7) |

Next step: none; R4 is merged into `main` (`80af96d`).

## Slices

## Rulings

- Ruling (FIX1): F3 (the 'fallback' policy accepting a relative `SystemRoot`) is dropped — it would change a line of `test/p4-platform-paths.test.js` that the armed gate now protects, and the review found it unreachable from the checkout (the value comes from the worker's inherited environment). Defence in depth only; a candidate for later.

- Ruling (review): when every rung of a lane belongs to a skipped account the gateway uses the whole ladder while status still says "skipped until …" — left; status tells what the breaker decided, the fallback is the gateway's.

- Gate (30 Nov 11:24): `gate-r4` answered "needs a human" for one finding only: the `test/p1-async-worker.test.js` fixture line the user approved at 11:07 (above). All its checks were green. Following the gate's rule (an agreed change of an existing test belongs in a new contract), `gate-r4b.json` was armed on the tree with that change; it protects every test from there on. The structural test's red start is recorded in `gate-r4`'s baseline (30 Nov 10:58: structure red, suite red, syntax green).

- Ruling (S5): differences between modules kept as they were, not decided: Kimi model owners (`models.js` accepts moonshot|kimi, `trial.js` only moonshot), CLI aliases accepted by the CLI but not by the browser sign-in, provider order differs between login/trial and accounts.
- Ruling (S5): `daemon.js`'s literal "antigravity" and `catalog.js`'s per-model account stay — outside this release's criteria.
- Ruling (S2): offerings are worked out lazily, `invalidate()` also re-reads the accounts, and while a snapshot cannot be built the image and account answers are tried again on each call — accepted.
- Note: rebased onto `main` after R3's merge; the packaging list was merged by hand (`display` from R3, `platform`, `providers`, `daemon/` from R4).

- **Human approval (30 Nov 11:07):** one existing test line changed — `test/p1-async-worker.test.js` L190 also copies `src/platform.js` into its fake install, because the self-updater now loads it at start (D5). The user chose this over keeping PowerShell paths inside `src/self-update/`. No assertion changed. The gate will report this line as needing a human; this entry is that approval.
- Ruling (S3): `paid-process` now throws its TypeError for an empty or relative `SystemRoot` too, not only an unset one (stricter, pinned behaviour still holds).

- Ruling: the account breaker moving into failover is not behaviour-preserving on purpose — clearing failover (after a sign-in, removal, reset) now clears it too (D1).
- Ruling: each platform caller keeps its own policy for a missing `SystemRoot` — because the fallback to `C:\Windows` (secrets, supervisor, install, bundle) and the strict checks (Krea helper, paid process, Antigravity setup) are each pinned or deliberate; `src/platform.js` offers the three policies, it does not pick one.
- Ruling: no per-subcommand CLI modules; process-alive checks stay separate; bare `git` stays.

## Scout facts (read at `df50bf2`)

- `src/daemon.js` 666 lines. Sections: 44–74 countRequests (drain), 88–110 start backend, 112–158 the four caches (`cached` accounts 114–118; `offered`/isAvailable 121, 134–142 with `state.custom`; `imageCache` 122–133 and `accountCache` 147–158 without it; only `offered` is invalidated, at 185, 216, 400, 417, 453, 466), 160–241 discovery and `syncNow`, 243–264 updater, 266–286 failover and `status()`, 288–323 management, logins, limits, `afterChange` (302–312, clears model cooling and the accounts cache only), order, 324–528 control routes, 530–562 gateway wiring, 564–663 in-flight count, connections, stop now, stop when idle; the stop call's hang-up handling at 483–526. Init order: `serial` (193) and `order` (316) are used by closures defined earlier; `changeTimer` at 323; `answering` at 584, used in the route at 493. Settings-change pattern repeated in five routes (369–377, 387–402, 406–420, 434–456, 461–469); `lanes/replace` uses `Object.assign(settings.lanes, …)` while `lanes/set` and `lanes/preset` replace it. `accounts/primary` (367–378) does not call `afterChange`.
- `src/cli.js` 770 lines: 71–113 readSecret (Ctrl-C exits 130), 115–122 runningStatus, 124–146 `stopForRestart` (exported), 148–258 control client (lookAt, afterLostAnswer, controlToken, askToStop, askGateway), 260–276 updateBackend, 278–357 printAccounts/status/statusJson (the apps' contract), 359–398 reportApply, rollbackLock, readPipedAnswer, 400–768 `main`. `process.exit` only in `start` (464, 492, 497, 504) and readSecret (105).
- Breaker: `src/gateway/server.js` 129–131 (constants), 193–218 (functions), used at 349 and 403. "Account" is the provider key (claude, codex, antigravity, kimi). `failover.clear()` (failover.js 113–116) clears model cooling and strikes only. Tests: `gateway.test.js` 450–514 cover strike, expiry and skip; nothing covers clearing, status reporting or the primary change.
- Provider facts: `accounts.js` 9–15 (keys, labels, CLI flags, aliases), `login.js` 23–28 (label, management route, backend name, callback port; no aliases), `models.js` 20–22, 31 (section and owner maps, route), `backend/trial.js` 12–20 (probes, owners; kimi→moonshot only), `limits.js` (inline provider branches, usage URLs), `catalog.js` 22–57 (account per model), `daemon.js` 293 (literal "antigravity").
- Platform paths (19 lines in 8 files): `secrets.js` 57, `backend/supervisor.js` 44, `backend/install.js` 64, `dsh/bundle.js` 43, 152 (all `SystemRoot || "C:\\Windows"`); `krea-helper/oauth.js` 89–90 (required, absolute); `video/picker/paid-process.js` 278–285 (required, no fallback; pinned by `p2-process-module.test.js` 549–569); `antigravity-cli/setup-platform.js` 108–114, 178–181, 217–221 (`SystemRoot ?? SYSTEMROOT`, must match `^[a-z]:\\windows$`; pinned by `antigravity-cli-setup-platform.test.js` 65, 103); `self-update/desktop-host.js` 54, 57, 75 (bare `powershell.exe`, cwd `plan.root` or `plan.stage`).
- Constraints: `daemon.test.js` 1278 and `backend-update.test.js` 78 monkeypatch `daemon.start`; `video-command.test.js` 381–391 (the CLI never loads the Krea helper); `test/p1-async-worker.test.js` 190 copies only `src/filelock.js` and `src/self-update/*` (a top-level `require` of `src/platform.js` from `desktop-host.js` needs that list extended: lead, since the test is frozen — an added line only); `scripts/package-windows.py` lists every source file.
