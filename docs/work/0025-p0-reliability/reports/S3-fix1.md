# Report: S3-fix1 — two review findings in the pickers

Status: DONE. Worktree `.agents/worktrees/p0-s3-paid`, branch `p0/s3-paid`, on top of `59dabe7`. Nothing committed, stashed or pushed.

## What changed

| File | Change |
| --- | --- |
| `src/provider-picker/voice.js` | `allowed()` now awaits `exposed()` first (new one-line `hidden()`, which answers `false` when `exposed()` rejects or throws), then reads `entries(home)` and the abort flag with nothing awaited in between. Both places that call `allowed()` (before the claim, and after it just before the spend) get the new order. |
| `src/provider-picker/index.js` | `exposed()` is awaited first inside its own `try`; a failing check leaves the entry counted as exposed. `settings.enabled(home)` is read after that answer. Nothing is awaited between that read and `runPaid`. |
| `test/provider-voice-picker.test.js` | Removed the four lines of the overclaiming part of the test `59dabe7` added (the timer-ordered "switched off while the exposure answer was on its way"). Added 6 tests (below). |
| `test/foreplay-picker-flow.test.js` | Added 4 tests (below). |

`test/p0-paid-picker.test.js` is unchanged (it covers A3.4 and A3.7 only). The claim file, the single-use rule, the abort behavior and the 150-second timer are untouched. No test that existed on `8692246` was changed.

## F1 — order of checks before a spend: Fixed

Root cause: both pickers read the on/off switch before `await exposed()`, so a switch-off during that await was not seen.

- Voice, `allowed()`: was `entries(home)… && (await exposed())===false && !aborted`; is now `await hidden() && entries(home)… && !aborted`.
- Foreplay: was `!settings.enabled(home) || (await exposed()) !== false || …`; is now the await first, then `!hidden || !settings.enabled(home) || …`. The abort flag was already read synchronously after the await (the existing check just before `runPaid`), so it was left where it is.

New tests use an exposure check whose promise the test resolves itself (`held()`); no timer decides the order.

| Test | On `59dabe7` | After |
| --- | --- | --- |
| voice: `an entry switched off while the exposure answer is awaited after the quote is claimed is not run` | FAIL `1 !== 0` (`generate` ran once, MP3 delivered) | pass: `Voice request cancelled.`, no `generate`, no MP3, quote stays used |
| voice: `an entry switched off while the exposure answer is awaited before the quote is claimed is not run` | FAIL: actual `'Voice request cancelled.'`, expected `'Voice picker disabled, cancelled, or exposed to automation. No request sent.'` (the stale read let the request through to the claim, which used up the quote) | pass: refused before the claim; the same quote then runs once when the entry is on again |
| voice: `an entry cancelled while … before / after the quote is claimed is not run` (2 tests) | pass (characterization: the abort flag was already read after the await) | pass |
| Foreplay: `a Foreplay entry switched off while the exposure answer is awaited is not run` | FAIL: actual `'{"items":[{"label":"Synthetic","id":"ad-1"}]}'`, expected `'Foreplay picker is disabled or exposed to automation. No request sent.'` (`runPaid` ran once) | pass: refusal, `runPaid` 0; the quote then runs exactly once when switched on again |
| Foreplay: `a Foreplay request cancelled while the exposure answer is awaited is not run` | pass (characterization) | pass |

## F2 — wording when the exposure check fails: Fixed

A rejecting or throwing `exposed()` is now treated as exposed, as `exposedNow()` in `src/video/picker/flow.js` does.

| Test | On `59dabe7` | After |
| --- | --- | --- |
| voice: `an exposure check that rejects counts as exposed: the refusal says nothing was sent, with no word of a charge` | FAIL: actual `'Voice request failed. No retry made; a submitted request may have been charged.'`, expected `'Voice picker disabled, cancelled, or exposed to automation. No request sent.'` | pass |
| voice: same, `… that throws …` | FAIL, same message | pass |
| Foreplay: `an exposure check that rejects counts as exposed: the refusal says nothing was sent, with no word of credits` | FAIL: actual `'Foreplay request could not complete. No retry made; credits may have been consumed.'`, expected `'Foreplay picker is disabled or exposed to automation. No request sent.'` | pass |
| Foreplay: same, `… that throws …` | FAIL, same message | pass |

The voice tests also cover a check that fails only at the question after the claim: the answer is `Voice request cancelled.` and nothing is spent. That step sits behind the earlier assertion in the same test, so it was checked on its own against a copy of `59dabe7` in a temporary folder: there the answer was `Voice request failed. No retry made; a submitted request may have been charged.` (`generate` 0 calls) for both the rejecting and the throwing check.

## Evidence

Red run: the new tests against the unchanged sources of `59dabe7`, first in the worktree before the fix, then again in a `git archive 59dabe7` copy under `/tmp` (removed afterwards): `tests 26, pass 19, fail 7` — the seven failures listed above; the three characterization tests and all existing tests passed.

After the fix, in the worktree:

1. `node --test test/provider-voice-picker.test.js test/foreplay-picker-flow.test.js test/p0-paid-picker.test.js test/voice-picker.test.js test/foreplay-picker-entries.test.js test/foreplay-picker-flow-child.test.js test/video-picker-entries.test.js` → `tests 45, pass 45, fail 0`.
2. `node scripts/check.js` → `211 files OK`.
3. `node --test` → `tests 1390, pass 1379, fail 0, cancelled 0, skipped 11`. The 11 skips are the existing Windows-only and real-keychain tests; none was added.
4. Step 1 thirty times in a loop → 30 of 30 runs `pass 45, fail 0`.

No provider request, no paid call, no contact with the gateway on `127.0.0.1:8417`; only temporary data folders were used.

## Notes for the reviewer

- **Wording after the claim (voice), unchanged.** When the second check refuses (switched off, exposed, cancelled, or now a failing `exposed()`), the answer is the existing `Voice request cancelled.` It does not say "No request sent", and the quote is used up. Nothing is sent in that case. The brief asked for the claim and the single-use rule to stay as they are, so this text was left alone.
- **Foreplay cancel during the exposure await, unchanged.** The request is refused with `Request cancelled. No request sent.` and `runPaid` is not called, but the quote is claimed first (the abort check that catches it sits after the claim). Moving it before the claim would change which requests consume a quote, so it was not done.
- **What "synchronously after" covers.** Between the switch read and the paid call there is no I/O wait in either picker. The switch is a file, so another process can still change it in that instant; no in-process ordering can close that.
- **The voice test names the number of exposure questions.** The "after the quote is claimed" tests answer the first question and act on the second, so they rely on a confirmation asking exactly twice. If that number changes, these tests hang at `check.next()` and fail rather than pass silently.
- Review of this round is a self-check only; no independent review was run (the brief forbids subagents).
