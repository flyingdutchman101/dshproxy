# Ledger: scene jobs on the Krea route

Branch `krea-scene-jobs`, worktree `.agents/worktrees/krea-scene-jobs`, from `main` at `4c026b8`. Started 2026-12-04. Nothing is committed: the change is in the working tree.

## Completion contract

- **Outcome**: the direct video command line can read the live Krea schema, upload one image, and quote and submit a Seedance 2.5 scene job (duration, reference images, draft), with the sign-in token still inside the helper and every existing request unchanged.
- **Evidence**: the new tests fail before each slice and pass after it; the existing Krea tests pass unedited; the full Node suite and `npm run check` pass; one live `schema`, two live uploads and one live preflight succeed.
- **Scope**: `src/krea-helper/mcp.js`, `src/video/krea-preset.js`, `src/video/workspace.js`, `src/video/command.js`, `bin/dshproxy-krea.js`, `README.md`, `docs/decisions/0015`, `test/krea-scene.test.js`. Unchanged: the Harness plugin, the picker, the catalog, the OAuth code.
- **Stop and report**: any change that would let the token leave the helper; any existing test that has to be edited to pass.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Owner's choice of approach | done | 4 Dec 2026, in the Harness session: "Extend DSHProxy's Krea helper", chosen over a one-off script, an API key, or running the job by hand |
| Spec | written, not separately approved | [spec.md](spec.md); the owner approved the approach, not this text |
| Spec review lenses | not run | see rulings |
| Baseline | done | `node --test` in the fresh worktree: 1773 tests, 1716 pass, 7 fail, 50 skipped. The 7 need `DSHProxyAcpGuardian.exe`, `DSHProxyWinSec.exe` or a `node_modules` folder inside the worktree |
| S1 `schema` | done | 4 tests red (`KREA_REFUSED`: the action did not exist), then green |
| Live schema read | done | `video schema seedance-2.5 krea`: 98 tools listed, `get_upload_url` present with one optional input, and the model schema as published (`reference_images` max 30, `duration` 4 to 30, `draft`, `enhance_prompt` default false) |
| S2 scene input | done | 3 tests red, then green; the two refusal tests passed before the code existed and were given teeth by the mutation check |
| S3 upload | done | 4 tests red, then green. One test bug fixed on the way: `up(undefined)` took the default path, so it was the valid request |
| S4 command line | done | 3 tests red, then green |
| Mutation check | done | 22 hand-written mutants of the new guards, run against `test/krea-scene.test.js`: 21 caught. The survivor is equivalent: dropping the size check on the open handle changes nothing, because the read-length check after it refuses the same file. Two weak tests were found and fixed this way: a refusal helper that accepted the stand-in's own failure, and an oversized-answer case that was refused for another reason |
| Independent review | done | reviewer lane, fresh context, no edits: no critical, high or medium finding; five low findings, all fixed with tests first (below) |
| Full suite and syntax check | done | final code: 1795 tests, 1738 pass, 7 fail, 50 skipped; the 7 failing names are identical to the baseline's. `node scripts/check.js`: 284 files OK. `git diff main --stat -- test` is empty: no existing test was edited |
| Secret scan | not run | no scanner is installed on this machine (`gitleaks`, `trufflehog`, `betterleaks` absent). A pattern search of the diff and the new files for bearer tokens, JWTs, keys and signatures found none. Run a scanner before merging |
| Live upload and preflight | done | two uploads returned asset URLs in 3.6 s and 3.4 s; preflights for a 10 s scene with two references: 1,712 units at 720p and 760.67 units as a draft, both `is_estimated: false` |
| Live paid job | done, once | the owner approved "Generate once at 720p" with a cap of 1,712 units; one job submitted 4 Dec 2026 15:48 UTC; `completed` about 175 s later and the 720p clip was downloaded |
| Merge to `main` | not requested | needs the owner's word; nothing is committed or pushed |

Next step: the owner reviews the branch and decides whether to commit and merge it.

## Review findings and what was done

| # | Finding | Fix |
|---|---|---|
| L1 | An upload could outlast the helper's 90 seconds and then read as an unknown outcome | the upload's own limit is 40 s |
| L2 | A network share or device path passed as "local"; looking at one can contact another machine | on Windows only a drive-letter path is local; checked by form before the file system is touched, in the command and in the helper; `lstat`, so a link is refused |
| L3 | The file could change between the size check and the read | the bytes are read from one open handle, at most one byte past the measured size |
| L4 | A schema report could overflow the parent's limit as an unknown outcome, and dropped a property named `__proto__` | the report is refused above 60,000 bytes; properties are defined, not assigned |
| L5 | Two refusal messages pointed the wrong way | "Scene options apply to quote and submit only"; the upload refusal names the absolute path; the usage line lists `schema` and `upload` |

Left as they are, from the reviewer's residual list: the upload type is judged by extension only; a live schema property whose name contains "token" or "secret" makes `schema` refuse with the generic message; `keywords()` in `krea-preset.js` does not enforce its list (older code).

## Rulings

- Ruling: the separate spec-review lenses are skipped and one independent review of the finished branch stands in for them — because the owner is waiting on a single job and the change is small; cost if wrong: a design flaw is found after the code is written and a slice is redone.
- Ruling: scene jobs are for `seedance-2.5` only — because it is the only model whose published schema has all three fields and the only one needed.
- Ruling: at most four reference images — because the job needs two and a small fixed limit keeps the request shape narrow; Krea's own limit is 30.
- Ruling: a draft carries no `resolution` — because Krea ignores it for drafts and bills the 480p rate, so sending one would misstate the job.
- Ruling: the two upload answers are read in the single shape the live server gave, and the JSON object Krea documents for `POST /assets` is refused — because that is the house rule for this helper (recorded shapes, fail closed); cost if wrong: an upload is refused after Krea changes the answer, and nothing is lost.
- Ruling: the live calls were made from this unmerged worktree — because the owner asked for the job in the same session and approved the quote; the review had finished and its findings were fixed before the paid call.
- Ruling: the paid job went through the direct command line, not the Harness `video_submit` tool — because that tool is out of scope here; the quote was shown and the owner approved it in the session before the single send.

## Live calls made (4 Dec 2026)

One `schema` read, two diagnostic runs (one fetched an upload URL and uploaded nothing; one uploaded the plate once to read the answer's shape), two uploads, two preflights, one paid submission, and status checks of that job. No other request was sent.
