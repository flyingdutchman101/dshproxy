# Plan: scene flows through the Harness tools, release 1

Change: `0036-dsh-scene-tools`. Status: **draft 2**, follows draft 2 of the spec. Not to be started before the spec is approved. The branch is cut from `krea-scene-jobs`, so work does not wait for pull request 29 to merge; the release does. Execution mode: cheap (slices in order, inline, one independent review of the finished branch).

Paths are from the repository root. `V` stands for `integrations/dsh-video`.

Verify, plugin: `node --test integrations/dsh-video/test/*.test.*`
Verify, helper: `node --test test/krea-scene.test.js test/krea-mcp.test.js test/video-command.test.js`
Verify, repository: `node --test test/dsh-bundle.test.js test/p3-contract-fixture.test.js test/structure-plugin.test.js` and `node scripts/check.js`

| id | Slice | Depends on | Files | Seam and test, red before green | Verify |
|---|---|---|---|---|---|
| S0 | **Spike, no production change.** In a Harness session configured like the one of 2026-12-04: call today's `video_submit` and answer "Do not generate"; then start two calls in one step, as happened that day. Record what the user sees and any error code. Then ask a throwaway question with a 10,000-byte prompt and four references in its detail and record how it renders. | the owner present | none kept; notes in `ledger.md` | the spec's riskiest assumption | the ledger holds the observed code and how the question rendered. ✋ If a session that rejects approval prompts cannot be asked, stop and ask the owner |
| S1 | A failed question says why. | S0 | `V/lib/submit.js`; new `V/test/ask-cause.test.mjs` | a stub `ask` that throws `{code: 'SOME_CODE'}` and one that throws `{code: '"; drop'}`: criterion 10 | plugin; `node --test test/structure-plugin.test.js` |
| S2 | The helper uploads only the bytes that were approved: `video upload krea FILE --sha256 HEX`. | none | `src/krea-helper/mcp.js`; `src/video/command.js`; `src/video/workspace.js`; `test/krea-scene.test.js` | the fake MCP server: a file whose bytes change after the hash was taken, and a path swapped for a link, are refused and nothing is posted; without `--sha256` the command behaves as in 0035 | helper |
| S3 | The runner knows scene arguments for a quote and a submission, and an `upload` operation with the three outcomes. Unknown keys are still refused. | S2 | `V/runner.cjs`; `V/lib/bridge.js` (the upload codes only); `V/testing/support.mjs` (the stub root records the new arguments and can answer an upload as uploaded, refused or silent); new `V/test/scene-runner.test.mjs` | the runner as a child process against the stub root: the argument list of criterion 2; the outcomes of criterion 8; a request without scene keys is byte-identical to today's | plugin; `node --test test/p3-contract-fixture.test.js` |
| S4 | `video_upload`: hash, ask, upload, remember. | S1, S3 | new `V/lib/upload.js`; `V/index.js` (a seventh tool); `V/locale/en.json`; `scripts/kit-manifest.json`; `scripts/kit-files.txt`; `test/structure-plugin.test.js` (the new file joins `DECIDING`); new `V/test/upload.test.mjs` | the stub `{ask}`, a stub file service and the stub root: criteria 6 (upload half), 7, 8 and 9 | plugin; `node --test test/dsh-bundle.test.js test/structure-plugin.test.js` |
| S5 | `video_quote` takes the three scene arguments. | S4 | `V/lib/tools.js`; new `V/test/scene-quote.test.mjs`; the allowed edit at `V/test/dsh-video.test.mjs:78` | `createTools` with `spy()` and a filled upload memory: criteria 1 (quote half), 2, 3 and 4 | plugin |
| S6 | `video_submit` takes them; one request object feeds the quote, the question and the send. | S5 | `V/lib/submit.js`; new `V/test/scene-submit.test.mjs`; the allowed edit at `V/test/submit.test.mjs:229` | the stub `{ask}` captures the question; the stub root's log holds the quote and the send: criteria 1 (submit half), 5 and 6 | plugin |
| S7 | Version skew fails closed. | S3 | new `V/test/skew.test.mjs` | criterion 11, both directions | plugin |
| S8 | Words: tool descriptions, `V/README.md`, `V/locale/en.json`, the root `README.md`, decision 0016, the runner's header comment. | S4 to S6 | those files; `docs/decisions/0016-harness-video-tools-may-send-scene-jobs.md` | the two description assertions updated to the new text, and nothing else in those test files | plugin; `node scripts/check.js` |
| S9 | The skill's route file points at the tools. | S6; decision A | in the skill's repository: `references/route-and-model.md`, `SKILL.md`, `references/review-and-fix.md` | the skill's own tests still pass; a reader can tell which route to use when | the skill's two test files |
| S10 | ✋ **Live check**, with the owner's approval of the spend: restart the Harness, then one upload, one scene quote, one draft submission through the tools. | all | none | criterion 12 | the ledger holds the quote, the job id, and the balance before and after |

After S9: the full suite (`node --test`) compared with the baseline of `main` in a fresh worktree; a secret scan (`gitleaks`; not installed on the machine this was planned on); a hand mutation check of the new guards; one independent review of the branch.

## Later releases, in one line each

- **Release 2, in the skill's repository:** `scene_job.py prepare` and `record`, and the download of a finished clip.
- **Release 3:** read Krea's live tool list and the image tool's schema with the existing schema command (free); then a spec for `image quote|submit|status` on the command line, then for the tools. Needs decision B.
- **Release 4:** a spike on what can transcribe a clip's audio locally in the Harness, against `dshproxy voice transcribe`, which costs money.
- **Release 5:** install the published skill into the profile's `skills` folder.
