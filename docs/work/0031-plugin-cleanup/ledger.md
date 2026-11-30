# Ledger: R5 — Harness plugin clean-up

## Completion contract

- **Outcome**: on `main`, outcomes in the plugin and the video picker child are decided by codes (the runner keeps one fallback for older checkouts), the runner is tested against the real modules, the misleading name and stale text are corrected, the three compact files are formatted with unchanged syntax trees, defects D1 and D2 are fixed with tests that were red first, and no existing test line changed.
- **Evidence**: `goal-gate check gate-r5.json` exits 0 in the `r5-plugin` worktree (`node --test test/structure-plugin.test.js` red at the start, green at the end; `node --test` green; `node scripts/check.js` green; `test/**` and `integrations/dsh-video/test/**` protected). KitChecks passes. All 7 CI jobs green on the PR head and on `main`.
- **Scope**: the files in [plan.md](plan.md). Unchanged: every sentence and outcome word a user sees, the plugin's ids, names, keys and paths, Auto, the user's installed app and data.
- **Stop and report**: a change that alters a pinned sentence or outcome; the gate answering "needs a human"; the same failure surviving two different fixes.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Scout | done | facts below |
| Spec and plan | done | [spec.md](spec.md), [plan.md](plan.md) |
| S1 verify | done | lead reran: 4 of 5 new tests red on the base (D1; and a coded error not read by its words), 136 pass 0 fail including the five frozen tests; `legacyCode` is the only reader of a message in the child |
| S3 verify | done | rename; the plugin's 176 tests pass; the new order test red on the base (no export) |
| S2 verify | done | lead reran: the code-decides tests red on the previous runner (FAILED instead of SIGN_IN_REQUIRED; SIGN_IN_REQUIRED instead of FAILED for an unknown code), the plugin and p5 tests green; an error with an unmapped code gets the cautious answer |
| S4 verify | done | lead reran the syntax-tree script: same for all three files; no line over 200 characters; the script caught a changed constant in a scratch copy |
| Gate check, KitChecks | done | `gate-r5c` pass; KitChecks 53/53 |
| Reviews | done | (a) other model family, diff only (`gemini-4-carbon-high`): no finding on the five money questions (terse); (b) fresh-context **self-review** that ran code: 0 blocker, 0 major; every new "not sent" code is set before anything is sent; 2 minor closed by the lead (the syntax script now compares a tagged template's raw text — probe: a changed `String.raw` template reads different, a changed quote style still same; a structural rule that the deciding files read an error's message only inside `legacyCode`) |
| PR, CI, merge | open | |

Next step: PR, CI, fast-forward `main`.

## Rulings

- **Human approval (30 Nov 12:16):** `gate-r5b` answered "needs a human" for (1) `test/p1-async-worker.test.js`, the line approved for R4 and brought in by the rebase onto `main`, and (2) `test/p5-codes-child.test.js`, new in this release, whose D2 case was rewritten after D2 was dropped (it now asserts that an error with an unknown code whose message ends in "No request sent." is "unknown"; red on the previous child). The user accepted both; the gate was re-armed as `gate-r5c.json` on the current tree.

- Ruling (30 Nov 11:50): D2 is dropped from this release. Frozen tests pin the old prefix and suffix rules for errors without a code (`test/video-picker-wired.test.js` L178: "Krea workspace sign-in required." followed by another sentence → "not sent"; `test/video-picker-child.test.js` L447: a key sentence ending in "No request sent." → "not sent"). So the child's `legacyCode` is the old table, unchanged, used only when an error has no code. Every real producer now carries a code, and a code decides first (D1 holds). An uncoded error that merely ends in "No request sent." still reads "not sent", as before this release. Within the user's approval of 11:38 (a named fallback in the child), but wider than the "complete sentences only" it described: reported to the user.

- **Human approval (30 Nov 11:38):** the picker child keeps an exact-sentence fallback for errors without a code (complete sentences the modules produce today, no prefix or suffix matching), in one function `legacyCode`, because four frozen tests in `test/video-picker-child.test.js` (L361, 362, 414, 447) pass uncoded errors and expect "not sent". The structural test's exemption line was changed to allow `legacyCode` in `src/video/picker/child.js` as well as in the runner. Gate re-armed as `gate-r5b.json` on that change.

- Ruling: D3 (the plugin's home folder takes HOME before USERPROFILE, the gateway the other way round on Windows) is recorded, not changed — a behaviour change for users whose HOME is set on Windows; S3 pins today's order.
- Ruling: D4 (after a Foreplay approval, a runner refusal before the research command runs still says credits may have been consumed) stays — it errs on the safe side.
- Ruling: D5 (the Krea helper's code is matched on its exact stderr, so a Node warning turns it into "unknown") stays — safe direction; S1 keeps the match exact.
- Ruling: Auto files are not formatted in this release (decision 0014, ledger 0023).

## Scout facts (read at `b52aee4`)

- Sentence matching: `runner.cjs` L133–137 (quote), L149–151 (submit), L157–158 (status); `src/video/picker/child.js` L87–96 (table) used at L109; `lib/submit.js` L202 (`Object.values(MESSAGES).includes(error?.message)`); `src/video/workspace.js` L65 turns the helper's codes back into sentences.
- Producers (plain `Error(sentence)`, no code): `catalog.js` L135, 140, 160, 161, 218; `settings.js` L57, 78, 90; `command.js` L115, 155, 156; `transport.js` L67, 69, 72; `keys.js` L59, 212, 214; `krea-preset.js` L72; `workspace.js` L27, 57. Helper codes: `bin/dshproxy-krea.js` L9.
- Pinned sentences: `test/video-picker-child.test.js` L228–245 (real modules), 272–274 (unknown), 291–300 (near-misses), 361–365, 414, 447, 532–534; plugin tests use stub copies (`integrations/dsh-video/testing/support.mjs` L99–134; `submit.test.mjs` L136, 252–253, 320–323, 581–583; `dsh-video.test.mjs` L274–276).
- Must not change: package `@local/dshproxy-video`, entry id `dshproxy-video` (`src/dsh/bundle.js` L21–22, `test/dsh-bundle.test.js`), the folder, tool names (`video_options`, `video_quote`, `video_submit`, `video_status`, `foreplay_search`, `foreplay_boards`), adapter ids (`antigravity-cli`, `dshproxy-auto`), command `antigravity-setup`, question ids, config keys (`root`, `node`, `home`, `timeoutMs`, `foreplayEnabled`, `autoEnabled`; unknown keys throw), the `./auto-native` export, the path `lib/foreplay-policy.js` (imported by `runner.cjs` L193), the runner's code set (`lib/bridge.js` L11–15).
- `foreplayHome` (`lib/foreplay-policy.js` L9–11): DSHPROXY_HOME, else HOME, else USERPROFILE, else `os.homedir()`, plus `.dshproxy`; used at `index.js` L17, 37, 76, 79.
- No formatter in the repository; Node's parser is reachable through `node --expose-internals` (`internal/deps/acorn/acorn/dist/acorn`, acorn 8.17.0 on Node 24.19.0).
