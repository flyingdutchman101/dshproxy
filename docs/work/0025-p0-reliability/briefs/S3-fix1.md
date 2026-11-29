# Brief: S3-fix1 — close two review findings in the pickers

You are the implementer for one small fix round. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## Objective
The two findings below, from a review of commit `59dabe7`, are fixed with tests that were red first.

## Read first
- Spec: `/Users/monkey/Projects/dshproxy/.agents/worktrees/p0-reliability/docs/work/0025-p0-reliability/spec.md` (rule R1, non-goals, section S3, criterion A3.2)
- Start from: git worktree `/Users/monkey/Projects/dshproxy/.agents/worktrees/p0-s3-paid`, branch `p0/s3-paid`, at commit `59dabe7`. Work only there.

## Findings to fix
- **F1 (order of checks before a spend).** `src/provider-picker/voice.js` (about L86, used at about L98) and `src/provider-picker/index.js` (about L60) read the on/off switch *before* awaiting `exposed()`, and nothing reads it again before the spend. Failing scenarios: (voice) `exposed()` switches the entry off during the await that follows the claim and resolves `false` → `generate` runs once and an MP3 is delivered although the entry is off; (Foreplay) `settings.set(home, false)` during the confirm's await → `runPaid` runs once. Expected: `exposed()` is awaited first; the switch (`entries(home)` / `settings.enabled(home)`) and the abort flag are read synchronously after it, at every place the check runs, so nothing is spent for an entry that is off when the answer arrives. The claim file and the single-use rule stay exactly as they are.
- **F2 (wording when the exposure check fails).** When `exposed()` rejects before anything is sent, `voice.js` (about L87 → L125) and `index.js` (about L60 → L101) answer with the catch-all that says a submitted request may have been charged / credits may have been consumed. Nothing was sent. Expected: a rejecting `exposed()` is treated as exposed, the way `src/video/picker/flow.js` (about L356–361) does: the existing "disabled, cancelled, or exposed … No request sent." refusal, and no spend.

Also correct the one test sentence the review called overclaiming ("An entry switched off while the exposure answer was on its way is not run" in `test/provider-voice-picker.test.js`): make the test cover the await after the claim as well, without a wall-clock timer deciding the order (use a promise the test resolves).

## Files you own
- `src/provider-picker/voice.js`, `src/provider-picker/index.js`
- `test/provider-voice-picker.test.js`, `test/foreplay-picker-flow.test.js`, `test/p0-paid-picker.test.js` (additions; you may rewrite only the tests that commit `59dabe7` itself added)

## Out of bounds
- Every other file. Tests that existed on `8692246`: never weaken, skip or delete one.
- Abort behavior (kill the child, leave no audio) and the 150-second timer in `voice.js`: unchanged.
- Git: do not commit, stash, switch branches or push. Docs: none.

## Verify
In the worktree:
1. `node --test test/provider-voice-picker.test.js test/foreplay-picker-flow.test.js test/p0-paid-picker.test.js test/voice-picker.test.js test/foreplay-picker-entries.test.js test/foreplay-picker-flow-child.test.js test/video-picker-entries.test.js` → fail 0.
2. `node scripts/check.js` → `… files OK`.
3. `node --test` → fail 0.
Run your new tests before the change and record each failure message. Run step 1 thirty times in a loop after the fix to show the new tests do not flake.

## Rules you would not otherwise know
- Test first, red for the behavioral reason, then the smallest fix. Fakes only at the paid boundary (`generate`, `runPaid`) and for `exposed`.
- A real DSHProxy gateway runs on this machine at `127.0.0.1:8417` with data in `~/.dshproxy`; this session depends on it. Never stop, restart, configure or call it; never read or write `~/.dshproxy` or `~/.dsh`. Temporary `DSHPROXY_HOME` only. No provider request, no paid call.
- `voice.js` is written very compactly; keep its style. Comments say why, in plain words.
- No subagents, goals, installs or configuration changes.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/p0-reliability/docs/work/0025-p0-reliability/reports/S3-fix1.md`, then reply in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: <test name> failed with <message> before the change
Concerns: <one line each, or none>
Report: <path>
```
