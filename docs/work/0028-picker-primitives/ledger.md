# Ledger: R2 — Shared picker primitives

## Completion contract

- **Outcome**: on `main`, the paid-call code under `src/video`, `src/provider-picker`, `src/research` and `src/voice` starts child processes only through `src/video/picker/paid-process.js`, the outcome file has one writer helper, defects D1–D3 are fixed with tests that were red first, and no existing test line changed.
- **Evidence**: `goal-gate check gate-r2.json` exits 0 in the `r2-pickers` worktree (`node --test test/structure-pickers.test.js` red at the start, green at the end; `node --test` green; `node scripts/check.js` green; `test/**`, `integrations/dsh-video/test/**` protected). KitChecks passes. All 7 CI jobs green on the PR head and on `main`.
- **Scope**: the files in [plan.md](plan.md); new tests; packaging list and docs by the lead. Unchanged: every sentence, file name and byte on disk of the pickers; each runner's environment, timeout and kill rule; the plugin; the user's installed app and data.
- **Stop and report**: a move that cannot be made without changing an existing test line or a pinned byte or sentence; the gate answering "needs a human"; the same failure surviving two different fixes; a review finding about money that cannot be closed.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Scout | done | facts below |
| Spec and plan | done | [spec.md](spec.md), [plan.md](plan.md) |
| S0 verify | done | lead reran: 39 pins pass on the unchanged code (the implementer showed teeth: 88 of 89 single changes in a scratch copy turn a named test red, the 89th is D1's own change); `545f6c8` |
| S1 verify | done | implementer stopped (Fable quota, 30 Nov 02:45) before its report; lead verified the work left in the worktree against the brief on 30 Nov 10:10: D1 tests red on the base sources ("the child was not told the keychain"), focus list 230 pass 0 fail 1 skipped, full suite: only `structure-pickers` red (lists `voice.js`, S2's), `check.js` OK, the module does not mention `krea-helper` |
| S2 verify | merged | on `main` at `df50bf2` (recorded 30 Nov 2026 by R7) |
| S3 verify | merged | on `main` at `df50bf2` (recorded 30 Nov 2026 by R7) |
| Gate check, KitChecks | merged | on `main` at `df50bf2` (recorded 30 Nov 2026 by R7) |
| Reviews (fresh context; other model family) | done | (a) other model family, diff only (`gemini-4-carbon-high`): its blocker was the lead's packet (diffed against today's `main`, which R2 had not been rebased onto); one minor (`forkExchange` kill unguarded) is how the old voice code was too; (b) fresh-context **self-review** that ran code: 0 blocker, 0 major, 4 minor; one closed by a tightened structural test, three were already so before R2 (recorded below) |
| PR, CI, merge | merged | on `main` at `df50bf2` (recorded 30 Nov 2026 by R7) |

Next step: none; R2 is merged into `main` (`df50bf2`).

## Slices

## Rulings

- Ruling (review): left as they were before R2 — `cleanup()` removes a record it cannot read or parse (another process mid-write, or a transient EMFILE: the user's "yes" then reads "No matching Foreplay request"; never a double claim); a `cleanup()` that throws when quoting shows "credits may have been consumed" although nothing was sent (errs safe); `writeOnce` opens before it serialises, so a value that cannot be serialised leaves an empty record (no caller passes one). Each is a candidate for a later release, not a move.

- Ruling: the gate was armed again as `gate-r2b.json` after S0 — because the structural test did not strip comments on a Windows checkout (CRLF), found when the same mistake failed R1's CI; no production file had changed yet, and the S0 pins are now frozen with the other tests.
- Ruling: `runPaid`'s six internal failure sentences stay pinned word for word — because a move must not change them; a later release may free them.
- Note (S0): a Foreplay request cancelled after its claim reads "could not complete… credits may have been consumed", never "Request cancelled…", because the real `runPaid` fails on cancel. Pinned as it is; not a criterion of this release.

- Ruling: no single store for the three pickers — because file names, record shapes, lifetimes (10, 5, 10 minutes), the overflow rule, the privacy rule (voice keeps no text) and every sentence differ, and the video journal would give the others its 60-second rule and ceiling.
- Ruling: no single kill-and-timeout rule — because the three rules are each pinned and were ruled intended in 0025.
- Ruling: no single validator and no single key store — because each merge changes what is refused or the bytes on disk; the shared parts (`secrets.js`, `filelock.js`) exist already.
- Ruling: D2 is fixed by refusing a new quote at 100 live records, as voice refuses at 512 files — because eviction of a live record is what breaks single use — cost if wrong: a user with 100 open Foreplay quotes inside ten minutes must wait for one to expire.
- Ruling: the journal scans stay — because a cache would keep a purchase decision in memory.

## Scout facts (read in the code at `adf7d2d`)

- Runners and their environment lists today:
  - `src/video/picker/child.js` spawnChild (L477–565; env L50–59, L420–428): Windows SystemRoot, LOCALAPPDATA, APPDATA, TEMP, TMP, USERPROFILE, DSHPROXY_HOME; macOS HOME, TMPDIR, DSHPROXY_HOME, DSHPROXY_KEYCHAIN; API routes add VIDEOROUTER_API_KEY, KOVAPI_API_KEY, CALLIRRA_API_KEY, YOTTA_API_KEY; copied when a non-empty string. Quote and status 120 s (ops.js L24–25), submit none. Timeout: SIGTERM. A submit child is unref'd and left to finish; input 64 KiB, output 64 KiB then kill except a submit child.
  - `src/provider-picker/foreplay-child.js` runPaid (L13–49): PATH, HOME, USERPROFILE, SYSTEMROOT, LOCALAPPDATA, FOREPLAY_API_KEY, one list for both systems, copied when any string (an empty one included), no windowsHide; 20 s; SIGTERM on timeout or cancel; input 8,192, output 32,768 then kill.
  - `src/provider-picker/voice.js` run() (L28–71): fork of `voice-child.js` over IPC with a ready handshake; DSHPROXY_HOME always, plus HOME, PATH, SYSTEMROOT, SystemRoot, TMPDIR, DSHPROXY_KEYCHAIN, LOCALAPPDATA, TEMP, TMP, USERPROFILE, ELEVENLABS_API_KEY, copied when truthy, read from process.env; 150 s; SIGKILL; audio at most 50 MiB. L106–114: execFileSync PowerShell for the file permission on Windows, 15 s, synchronous between the claim and the spend.
  - `src/video/workspace.js` invoke (L47–66): `node bin/dshproxy-krea.js`; Windows SystemRoot, LOCALAPPDATA, TEMP, TMP, USERPROFILE; macOS HOME, TMPDIR, DSHPROXY_KEYCHAIN; no DSHPROXY_HOME; copied when truthy; 90 s; SIGTERM; stdout and stderr together 65,536 then kill; takes no signal.
- Stores: `src/video/picker/store.js` (journal `claims.log`, `quotes/`, `outcomes/`, `results/`; the outcome file has three writers: store.js L228–243, child.js L242–250, ops.js L44–57); `src/provider-picker/index.js` (`provider-picker-requests/<id>.json`, marker `<id>.json.claimed`, tombstone `{used:true,expires}` written in place at L86; clean-up L11–53 with the eviction at L41–46 and an unref'd 60 s timer per folder); `src/provider-picker/voice.js` (`voice-picker/<id>.json`, `<id>.claimed`, `<uuid>.mp3`).
- Tests that pin the invariants: `video-picker-once`, `-store`, `-ceiling`, `-refusals`, `-child`, `-callers`, `-wired`, `-http`, `-cli`, `-mount`; `video-yotta-picker-flow`; `foreplay-picker-flow`, `-flow-child`, `-entries`; `provider-voice-picker`; `voice-picker`; `p0-paid-picker`; `integrations/dsh-video/test/submit.test.mjs`, `p0-bridge.test.mjs`.
- Without a test today: env, timeout, kill and cap of `runPaid` and of `workspace.invoke`; voice's env list and 150 s; Foreplay expiry, the limit of 100 and eviction (index.js uses `Date.now()` directly, no clock seam); bytes of the key files. `foreplay-child.js` and `workspace.js` bind `spawn` when they load.
- D1 side effect to mind: `NODE_TEST_CONTEXT` is not passed to the Foreplay child either, so keywrap's test guard is off there; a test that runs the real child with a saved key would ask the developer's login Keychain. Tests must stand in for the child process or set `DSHPROXY_KEYCHAIN` to a temporary keychain.
