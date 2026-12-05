# Ledger: scene flows through the Harness tools

Change: `0036-dsh-scene-tools`. Branch `dsh-scene-tools`, cut from `krea-scene-jobs` (63be64f), pushed on 2026-12-05 as pull request 30. Started 2026-12-04.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Spec review, pass 1 (simplicity and reuse; design risk) | done | findings below; spec rewritten as draft 2 |
| Spec review, pass 2 (design risk, because a blocker changed the design) | done: **a second blocker**. By the review rule, no third pass: re-plan with the owner | findings below |
| Re-plan with the owner | done, 2026-12-05 | the owner chose "Split it: harden the upload first" |
| Decision A (one route or two) | done, 2026-12-05 | the owner chose "Tools when present, script otherwise" |
| **Release 1a** built, test first | done | `release-1a.md`: 7 of 29 red before the change, 29 green after |
| Release 1a: full suite | done | 1,802 tests, 1,745 pass, 7 fail, 50 skipped; the same seven fail on the baseline |
| Release 1a: hand mutation check | done | 13 guards weakened one at a time, 13 caught |
| Release 1a: independent review | done | no critical or high finding; no path found on which a failure after the POST is still a refusal. One medium (only a quote was tested to stay a refusal when its result cannot be handed back) and three low (a test that could pass without reaching its step; two README sentences that said more than the code does; the general help did not name the option). All four fixed; the reviewer's surviving mutant is now caught |
| Release 1a: secret scan | not run | no scanner on this machine |
| Release 1a: push and pull request | done, 2026-12-05 | the owner chose "Push and open a pull request onto pull request 29's branch"; https://github.com/flyingdutchman101/dshproxy/pull/30, not merged |
| Can the question be asked in the owner's session | **yes**, seen 2026-12-06 | see "The session check" below |
| Release 1b (the tools): spec rewritten on top of 1a | done: draft 4 | `spec.md`, `plan.md`, decision 0016 |
| Release 1b: spec review, new round (two lenses, on draft 3) | done: no blocker | 6 major and 9 smaller findings, all taken into draft 4; listed below |
| Release 1b: spec approval | not asked | |
| Spec approval | not asked | |
| Plan review | not run | to run after spec approval |
| S0 spike | not started; needs the owner present | |
| S1 to S9 | not started | |
| Full suite, secret scan, mutation check | not started | |
| Independent review | not started | |
| S10 live check | not started; needs approval of the spend | |
| Pull request 29 merged | open, mergeable | https://github.com/flyingdutchman101/dshproxy/pull/29 |

Next step: the owner approves draft 4, or changes it. Then the plan review, then slice S0.

## Spec review, pass 1

Lenses: simplicity and reuse (Z), design risk (D). Each finding was checked against the spec and, where it cites code, taken on the reviewer's line reference; D9 confirms the spec's own references are correct for this checkout.

| # | Finding | Ruling |
|---|---|---|
| D1 blocker | An upload could send bytes other than the ones approved: the question showed name and size, the helper checked only the size | accepted: the plugin hashes the file, the question shows a short hash, the helper refuses a mismatch (criterion 7, slice S2) |
| Z1 major | Release 1 alone does not make tool-asked approval the rule; the skill must choose the tools, so "one route or two" belongs to release 1 | accepted: the goal says "possible"; the skill's route file is the exit condition (S9); decision A goes to the owner |
| Z2, D6 major | Saving the clip from `video_status` adds a download to a plugin with no network | accepted: removed; release 2 does it in the skill |
| Z3, D4 major | "Live schema" contradicts "refused before any child process" | accepted: a fixed list in the plugin; the helper stays the authority |
| Z4 major | Limits copied into a fourth place | accepted: the plugin checks types and shape; ranges come back as the command line's refusal (criteria 3 and 4) |
| Z5 major | `resolution` cannot be discovered through `video_options` | accepted: removed from release 1 |
| D2 major | The upload question's id, options and approval rule were not stated | accepted: `dshproxy-video-upload`, "Do not upload" first, exact label only |
| D3, Z6 major | Frozen code set against new upload outcomes; partial uploads unspecified | accepted: the code set grows by the named upload outcomes only; one file at a time, stop at the first failure (criterion 8) |
| D5 major | Nothing tied a reference address to the approved file; the "shown equals sent" test could not fail | accepted: an upload memory; the question shows file name and short hash; an unknown reference is refused; one request object feeds quote, question and send (criterion 5) |
| D7 major | "Existing tests pass unedited" could not be met | accepted: the allowed edits are listed in criterion 1 |
| D8 nit | `askFailure` throws; an unchecked code would reach the model; a new file is not scanned by the structure test | accepted: code pattern, `DECIDING` list (criterion 10) |
| D9, Z6 nit | Mixed path bases; six tool names, not four; the preset's output schema needs new fields | accepted |
| Z7 nit | The reference host was not named | accepted in another form: a reference must come from the upload memory, so no host rule is needed in the plugin |
| Z8 nit | Showing the code treats a symptom | accepted: the spec says what happens if slice 0 shows that such a session cannot be asked at all |

Rejected: none.

## Spec review, pass 2

Lens: design risk, on draft 2. The spec has **not** been changed for these findings; each ruling is what I propose.

| # | Finding | Proposed ruling |
|---|---|---|
| 1 blocker | The helper gives one code, `KREA_REFUSED`, to failures before the upload starts and to failures after bytes were sent (a failed or timed-out POST, a 4xx or 5xx, an unreadable 200). "Not sent" would sometimes be shown for a file that left the machine | accept: the helper needs a distinct code for each failure before the POST starts, and every failure after it starts is "uncertain". This is a change to the helper of 0035 and belongs in the command line first |
| 2 major | Decision 0016 still describes draft 1 (a resolution argument, a live-schema rule, no hash, "fifth tool") | accept: rewrite it with the spec |
| 3 major | "A path the session's file policy does not allow" has no defined rule; the only policy the plugin reads returns a mode | accept: state the rule (inside the session's working-directory roots unless the mode is full access) and the service it reads; needs a look at the Harness file service first |
| 4 major | Criterion 7 runs at no single seam; and the helper must hash the same bytes it posts, before any Krea call | accept: three tests, one per seam; the helper reads once and hashes that buffer |
| 5 major | The upload question id is a third change to what 0031 froze; "not attempted" is a fourth outcome; outcomes and runner codes are mixed | accept |
| 6 major | Plugin and runner ship together, so the skew to test is the runner against an older or newer DSHProxy checkout | accept |
| 7 major | The upload memory and the busy flag are shared by every session of a Harness run, and a plugin reload makes two instances | accept: say the memory belongs to the run; check the asset host in the plugin as well; one busy flag for upload and submit. The two-instance case needs a decision |
| 8 major | A three-digit duration fails in the command line with no code, so the tool answers `FAILED`; a duration of 5 silently becomes the fixed clip | accept: codes for those errors in the command line; say what 5 does |
| 9 to 11 nit | An untestable sentence in criterion 5; the file name shown should be the real one; say whether the fixed clip's question text changes | accept |

## Re-plan

Both blockers, and five of the eight major findings of pass 2, are in the upload path. Two ways forward:

- **Split release 1.** 1a, in the command line and helper only: the upload takes a hash and refuses a mismatch; failures before and after the POST get different codes; the unlabelled errors get codes. No Harness change, testable against the fake Krea server that exists. 1b, the tools, specified after 1a is built, on top of codes that then exist.
- **Keep release 1 whole** and rewrite the spec a third time with these rulings.

Recommended: split. The tools' promises ("not sent", "this file") can only be as exact as the helper's codes, and those are not there yet.

## Spec review of draft 3, 2026-12-06

Lenses: simplicity and reuse (Z), design risk (D). No blocker, so no further pass. Also used: a read of the installed Harness file-service sources by a scout (F).

| # | Finding | Ruling |
|---|---|---|
| F | The Harness confines writes only; every sandbox mode permits reading. "The session's file policy decides what may be read" promised a control that does not exist | accepted: the spec says so, invents no read policy, and shows the file's full real path in the question |
| Z1 major | "Not in scope" says limits are not copied; a criterion has the plugin check type and count | accepted: three upload checks are kept on purpose and named as the exception, so the user is not asked about a file that will be refused |
| D1 major | A file name can hold backticks, bidirectional marks or control characters and pose as question text | accepted: such names are refused by the rule the prompt has; paths are shown in a code fence (criterion 7) |
| D2 major | It was not said that an upload call is made the way a submission is; a cancellation mid-upload would be reported as "nothing sent" | accepted: after the runner started, a cancellation, a timeout or a broken answer is `uncertain` (criterion 9) |
| D3 major | The runner's upload table was not spelled out; "the codes a refused quote uses" invited copying a table that is wrong for uploads; criteria 8 and 11 named codes that contradicted each other | accepted: the table is item 7; not-sent codes are listed under "Terms"; a missing capability is `ROOT_INVALID`; upload is offered when a model is enabled on `krea` (criterion 10) |
| D4 major | Nothing showed the file service applies a session's policy, or that its bytes equal the file's | accepted: there is no read policy (F); the first slice compares the hash of the service's bytes with the file's. The fallback is removed (Z4): a failure is a re-plan point |
| D5 major | No criterion checked what the upload question shows; the hash criterion was circular; nothing tested a reference across sessions | accepted: criteria 7, 8 and 12, with expected values computed in the test |
| Z2 | The fixed model list duplicates the command's checks | accepted in part: kept, with its reason stated (no prompt is sent to Krea for a quote that will be refused) |
| Z3, D7 | `capabilities` is a list to maintain for a rare case; words were not tied to operations | accepted in part: kept, with its reason, the word for each operation, and fail-closed rules (criterion 14) |
| Z5 | The simpler design, `video_submit` taking local paths, was not discussed | accepted: recorded under rejected alternatives with the reason |
| Z6, Z7 | A regex and test line numbers in the wrong place; the exit condition named no repository | accepted |
| D6 | Whether `duration_seconds: 5` or `draft: false` make a scene job | accepted: defined; they are the fixed clip (criterion 1) |
| D8 | The busy flag was described more narrowly than it works | accepted: one flag, held for the whole call |

Rejected: none.

## The session check, 2026-12-06

Asked for by the owner ("Ok go") after being told what it was. One call of today''s `video_submit` (`seedance-2.5`, `krea`, a 30-word test prompt) in the owner''s session, which rejects approval prompts automatically.

- The approval card appeared. The owner pressed "Generate once". **I had told the owner the check would cost nothing and asked for "Do not generate"; one job was sent instead**, with a cap of 856 units. The owner confirmed afterwards that they pressed it themselves.
- So: `userQuestions.ask` works in a session with that setting, and a tool-asked approval reaches the user.
- The job completed in under four minutes: 1280x720, 121 frames. The clip is saved outside this repository.
- Not done: two calls in one step (it would only repeat the sentence of 2026-12-04 without a code; it is part of the live check, after the code is carried); a question with a long prompt and four references (the tools cannot show references yet).
- The workspace balance read 79,254.74 afterwards. It was 89,083.11 after the last job of 2026-12-04. This job accounts for at most 856 of the difference; nothing else was sent from this work in between.

## What this rests on

- A read-only map of the plugin made on 2026-12-04 by a scout, and the two review lenses, one of which confirmed the cited lines for this checkout (`main` at 4c026b8 plus the scene-jobs commit).
- The session of 2026-12-04 that ran eight paid scene jobs through the command line of the scene-jobs branch.

## Rulings

- R1. Ruling: only release 1 is specified — because the others wait on decisions or on release 1. Cost if wrong: a second round of spec work.
- R2. Ruling: nothing is implemented, installed or changed in the profile under this change yet — because the owner asked to prepare. The branch holds documents only.
- R3. Ruling: the upload memory is in memory only — because the plugin keeps no records by design. Cost: references are uploaded again after a restart.
- R4. Ruling: a reference that was not uploaded in this run is refused, not flagged — because the user cannot tell from an address which picture it is. Cost: the plugin is narrower than the command line.

## Not known

- Why `video_submit` answered "could not be asked" on 2026-12-04. S0 is there to find out.
- Whether the Web interface gives these questions the dedicated approval card; the plugin's README says only two built-in ids get it.
- The name and input schema of Krea's image tool.
- Whether the Harness's local speech-to-text can be called on a file.
