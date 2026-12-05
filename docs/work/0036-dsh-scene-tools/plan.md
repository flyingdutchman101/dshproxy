# Plan: release 1b, scene jobs and uploads in the Harness video tools

Change: `0036-dsh-scene-tools`. Status: **draft 3**, follows draft 3 of the spec. Not to be started before the spec is approved. Release 1a is built (`release-1a.md`). Execution mode: cheap (slices in order, inline, one independent review of the finished branch).

Paths are from the repository root. `V` stands for `integrations/dsh-video`.

Verify, plugin: `node --test integrations/dsh-video/test/*.test.*`
Verify, command and helper: `node --test test/krea-scene.test.js test/krea-mcp.test.js test/video-command.test.js`
Verify, repository: `node --test test/dsh-bundle.test.js test/p3-contract-fixture.test.js test/structure-plugin.test.js` and `node scripts/check.js`

| id | Slice | Depends on | Files | Seam and test, red before green | Verify |
|---|---|---|---|---|---|
| S0 | **Spike, nothing kept.** Find out how a plugin reads a file through the session's file service: which service, which calls give the bytes and the canonical path, what a refused path looks like. Read the installed Harness sources, then try it in a real session with a throwaway copy of the plugin. | none | none kept; notes in `ledger.md` | the spec's riskiest assumption | the ledger holds the calls that worked and a refused path's error. ✋ If the service cannot give the bytes, the spec's stated fallback applies and the owner is told |
| S1 | A failed question says why. | none | `V/lib/submit.js`; new `V/test/ask-cause.test.mjs` | a stub `ask` that throws `{code: 'SOME_CODE'}`, and one that throws `{code: '"; drop'}`: criterion 10 | plugin; `node --test test/structure-plugin.test.js` |
| S2 | The checkout says what it can do, and the runner asks first. | none | `src/video/command.js` (`capabilities`); `V/runner.cjs`; `V/testing/support.mjs` (the stub root can be old or new); new `V/test/capabilities.test.mjs`; `test/krea-scene.test.js` | the runner against a stub root without `capabilities`: criterion 11, the command's log stays empty | plugin; command and helper |
| S3 | The runner passes scene arguments, and has an `upload` operation with its outcomes. Unknown keys are still refused. | S2 | `V/runner.cjs`; `V/lib/bridge.js` (one code, `UPLOAD_UNCERTAIN`); `V/testing/support.mjs`; new `V/test/scene-runner.test.mjs` | the runner as a child process: the argument list of criterion 2; the mapping of criterion 8; a request without scene keys is byte for byte today's | plugin; `node --test test/p3-contract-fixture.test.js` |
| S4 | `video_upload`: read through the file service, hash, ask, send, remember. | S0, S1, S3 | new `V/lib/upload.js`; `V/index.js`; `V/locale/en.json`; `scripts/kit-manifest.json`; `scripts/kit-files.txt`; `test/structure-plugin.test.js` (`DECIDING`); new `V/test/upload.test.mjs` | the stub `{ask}`, a stub file service and the stub root: criteria 6 (upload half), 7, 8 and 9 | plugin; `node --test test/dsh-bundle.test.js test/structure-plugin.test.js` |
| S5 | `video_quote` takes the scene arguments. | S4 | `V/lib/tools.js`; new `V/test/scene-quote.test.mjs`; the allowed edit at `V/test/dsh-video.test.mjs:78` | `createTools` with `spy()` and a filled upload memory: criteria 1 (quote half), 2, 3 and 4 | plugin |
| S6 | `video_submit` takes them; one checked copy feeds the quote, the question and the send; the fixed clip's question is unchanged. | S5 | `V/lib/submit.js`; new `V/test/scene-submit.test.mjs`; the allowed edit at `V/test/submit.test.mjs:229` | the stub `{ask}` captures the question, and the caller's arguments are changed while it is open: criteria 1 (submit half, against a recorded copy of today's question), 5 and 6 | plugin |
| S7 | Words: tool descriptions, `V/README.md`, `V/locale/en.json`, the root `README.md`, decision 0016, the runner's header comment. | S4 to S6 | those files | the description assertions updated to the new text, and nothing else in those test files | plugin; `node scripts/check.js` |
| S8 | The skill's route file points at the tools. | S6 | in the skill's repository: `references/route-and-model.md`, `SKILL.md`, `references/review-and-fix.md` | the skill's two test files still pass; a reader can tell which route to use when | the skill's two test files |
| S9 | ✋ **Live check**, with the owner's approval of the spend: restart the Harness, then one upload, one scene quote, one draft submission through the tools; start two calls in one step once, and read the code. | all | none | criterion 12 | the ledger holds the quote, the job id, the balance before and after, and what the two questions looked like |

After S8: the full suite (`node --test`) compared with the baseline; a secret scan (`gitleaks`; not installed on the machine this was planned on); a hand mutation check of the new guards; one independent review of the branch.

## Later releases, in one line each

- **Release 2, in the skill's repository:** `scene_job.py prepare` and `record`, and the download of a finished clip.
- **Release 3:** read Krea's live tool list and the image tool's schema with the existing schema command (free); then a spec for images on the command line, then for the tools. Needs the owner's decision.
- **Release 4:** a spike on what can transcribe a clip's audio locally in the Harness, against `dshproxy voice transcribe`, which costs money.
- **Release 5:** install the published skill into the profile's `skills` folder.
