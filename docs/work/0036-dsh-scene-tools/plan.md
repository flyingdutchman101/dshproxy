# Plan: scene flows through the Harness tools, release 1

Change: `0036-dsh-scene-tools`. Status: **draft**. Not to be started before the spec is approved and pull request 29 is merged. Execution mode: cheap (slices in order, inline, one independent review of the finished branch).

All paths are under `integrations/dsh-video/` unless they start with `test/`, `scripts/` or `docs/`.

Verify, plugin: `node --test integrations/dsh-video/test/*.test.*`
Verify, repository: `node --test test/dsh-bundle.test.js test/p3-contract-fixture.test.js test/structure-plugin.test.js` and `node scripts/check.js`

| id | Slice | Depends on | Files | Seam and test, red before green | Verify |
|---|---|---|---|---|---|
| S0 | **Spike, no production change.** In a Harness session configured like the one of 2026-12-04, call today's `video_submit` and answer "Do not generate"; then start two calls in the same step, as happened that day. Record what the user sees and, where a question cannot be asked, the error's code. Then ask a throwaway question with a 10,000-byte prompt and four URLs in its detail and record how it renders. | none | none kept; notes in `ledger.md` | the riskiest assumption of the spec | the ledger holds the observed code and a description or screenshot of the rendered question |
| S1 | A failed question says why: the tool result carries the error's `code`. | S0 | `lib/submit.js`; new `test/ask-cause.test.mjs` | `submitOnce` with a stub `ask` that throws `{code: 'X'}`; the result has `cause: 'X'` and the fixed sentence; `structure-plugin` still passes | plugin; `node --test test/structure-plugin.test.js` |
| S2 | The runner passes scene arguments for a quote. Unknown keys are still refused. | pull request 29 | `runner.cjs`; new `test/scene-runner.test.mjs`; `testing/support.mjs` (the stub root records `--duration`, `--reference`, `--draft`, `--resolution`) | the runner as a child process against the stub root: the call log shows the exact argument list of acceptance criterion 2; a request with an unknown key is refused; a request without scene keys gives today's list | plugin; `node --test test/p3-contract-fixture.test.js` |
| S3 | `video_quote` takes the four optional arguments and refuses bad ones before any child process starts. | S2 | `lib/tools.js`; new `test/scene-quote.test.mjs` | `createTools` with `spy()`: criteria 1, 2 and 3 | plugin |
| S4 | `video_submit` takes the same arguments; the question shows them; what is shown is what is sent. | S3 | `lib/submit.js`; `runner.cjs` (submit keys); new `test/scene-submit.test.mjs` | the stub `{ask}` captures the question; the test compares its detail with the runner's argument list; criteria 4 and 5 | plugin |
| S5 | `video_upload`: ask, then upload one to four images. | S2 | new `lib/upload.js`; `index.js` (register a fifth tool); `runner.cjs` (an `upload` operation); `locale/en.json`; `scripts/kit-manifest.json`; `scripts/kit-files.txt`; new `test/upload.test.mjs` | criteria 6 and 7 with the stub root, a stub file service and the stub `{ask}` | plugin; `node --test test/dsh-bundle.test.js` |
| S6 | `video_status` can save the finished clip. | none | `lib/submit.js`; new `test/status-save.test.mjs` | a stub fetch and a stub file service: criterion 8 | plugin |
| S7 | Words: tool descriptions, `README.md`, `locale/en.json`, the root `README.md`, decision 0016. | S3 to S6 | those files; `docs/decisions/0016-harness-video-tools-may-send-scene-jobs.md` | the description assertions in `test/dsh-video.test.mjs` updated to the new text, and nothing else in that file | plugin; `node scripts/check.js` |
| S8 | Version skew fails closed: new plugin with an old runner, and the reverse. | S2, S5 | new `test/skew.test.mjs` | both directions return a refusal code and start no helper | plugin |
| S9 | ✋ **Live check**, with the user's approval of the spend: restart the Harness, then one upload, one scene quote, one draft submission, one saved clip through the tools. | all | none | criterion 10 | the ledger holds the quote, the job id, the balance before and after, and the saved file's size |

After S8: the full suite (`node --test`), compared with the baseline of `main` in a fresh worktree; a secret scan (`gitleaks`, which is not installed on the machine this was planned on); a hand mutation check of the new guards; one independent review of the branch.

## Later releases, in one line each

- **Release 2, in the skill's repository:** `scene_job.py prepare` and `record`; the script route stays or goes according to decision 2 of the spec.
- **Release 3:** read Krea's live tool list and the image tool's schema with the existing schema command (free); then a spec for `image quote|submit|status` on the command line, then for the tools.
- **Release 4:** a spike on what can transcribe a clip's audio locally in the Harness, against `dshproxy voice transcribe`, which costs money.
- **Release 5:** install the published skill into the profile's `skills` folder; no restart is needed for that.
