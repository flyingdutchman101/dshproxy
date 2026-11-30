# Brief: S1 (finish) — the picker child's legacy fallback

You are finishing one slice. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## State
The previous implementer left uncommitted work in `/Users/monkey/Projects/dshproxy/.agents/worktrees/r5-plugin` (branch `r5-plugin`): codes on the producers in `src/video/{workspace,catalog,settings,command,transport,keys,krea-preset}.js`, `src/video/picker/child.js` deciding by code only, and a new `test/p5-codes-child.test.js`. Its report: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r5-plugin/docs/work/0031-plugin-cleanup/reports/S1.md` (read it, with its list of codes). Five frozen tests fail because they pass an error without a code and expect "not sent". Read the rulings in `/Users/monkey/Projects/dshproxy/.agents/worktrees/r5-plugin/docs/work/0031-plugin-cleanup/ledger.md` (11:38 approval and 11:50 D2 ruling) and the updated `/Users/monkey/Projects/dshproxy/.agents/worktrees/r5-plugin/docs/work/0031-plugin-cleanup/spec.md`.

## Objective
`child.js` decides by code first; for an error without a code it uses one function named `legacyCode` that is the old table and the old matching, unchanged (`git show HEAD:src/video/picker/child.js`, the `NOT_SENT` table and `reasonOf`, about L87–112). No other function in `child.js` reads an error's message.

## Acceptance criteria
- Every frozen test passes unchanged, in particular `test/video-picker-child.test.js` L361–362, L414, L447, `test/p2-pins-records.test.js` L233, `test/video-picker-wired.test.js` L178.
- D1 holds: an error carrying the sign-in or refused code is "not sent" whatever its words (`test/p5-codes-child.test.js`).
- D2 is dropped (ledger): change the D2 case in `test/p5-codes-child.test.js` (a new file, not frozen) so it asserts the ruling instead: an error **with an unknown code** whose message ends in "No request sent." is "unknown" (a code decides; the legacy table is not consulted for an error that has a code). Show it red on the previous `child.js` (`git show HEAD:src/video/picker/child.js`) for that reason, or say why it cannot be.
- `node --test test/structure-plugin.test.js` no longer reports `src/video/picker/child.js` (it now allows a function named `legacyCode` there).

## Files you own
`src/video/picker/child.js`, `test/p5-codes-child.test.js`, and the seven producer files above only if a code is missing.

## Verify
1. `node --test test/p5-codes-*.test.js test/video-picker-child.test.js test/video-picker-once.test.js test/video-picker-wired.test.js test/p2-pins-*.test.js test/video-command.test.js test/video-catalog.test.js test/video-settings.test.js test/video-keys.test.js test/video-transport.test.js test/video-krea-preset.test.js` → fail 0.
2. `node scripts/check.js` → `… files OK`; `node --test > /tmp/r5s1b.log 2>&1; grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/r5s1b.log` → the only failures are in `test/structure-plugin.test.js`, for `integrations/dsh-video/` files (slice S2) and the three compact files (slice S4).

## Rules you would not otherwise know
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417` with data in `~/.dshproxy`; this session depends on it. Never stop, restart, configure or call it; never read or write `~/.dshproxy` or `~/.dsh`.** No provider request.
- Existing tests are frozen (no line of a committed test file may change); no added test line may skip tests or mention `process.exit` / `process.exitCode`. Do not edit `test/structure-plugin.test.js`.
- Do not commit, stash, switch branches or push. No subagents, goals, installs or configuration changes.

## Return
Append to `/Users/monkey/Projects/dshproxy/.agents/worktrees/r5-plugin/docs/work/0031-plugin-cleanup/reports/S1.md` a section "Finish", then reply in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: <test name> failed with <message> before the change
Concerns: <one line each, or none>
Report: <path>
```
