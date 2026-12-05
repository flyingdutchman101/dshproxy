# Release 1a: an upload that sends only the approved file, and says honestly what happened

Change: `0036-dsh-scene-tools`. Chosen by the owner on 2026-12-05 ("Split it: harden the upload first"). Command line and helper only; the Harness plugin is not touched. Built on `krea-scene-jobs` (pull request 29).

## Why

Two review passes on the Harness tools spec each found a blocker in the upload path of 0035:

1. A question can show a file's name and size, but the helper read the file after Krea had been asked for an address, and checked only its size. Other bytes of the same size could be uploaded.
2. The helper answered `KREA_REFUSED` both when nothing had been sent and when the file had been posted and the answer was bad. A caller could not tell "nothing left the machine" from "it may be in the workspace".

A tool that asks the user before an upload can only promise what the helper can tell it. So the helper comes first.

## What changed

| Where | Before | Now |
|---|---|---|
| `src/krea-helper/mcp.js` | The file was read after `get_upload_url`; a file edited in between was refused | The file is read once, before anything is asked of Krea. Those bytes are the ones hashed and the ones posted |
| `src/krea-helper/mcp.js` | no hash | An upload request may carry `sha256`, 64 lower-case hex digits. Any other bytes, or a malformed hash, are refused with no request to Krea |
| `src/krea-helper/mcp.js` | Every upload failure was `KREA_REFUSED` | Before the POST: `KREA_REFUSED`, and nothing was sent. From the POST on (a failed request, an error status, an answer that is not one asset URL): `KREA_UNCERTAIN` |
| `bin/dshproxy-krea.js` | An upload result that could not be handed back was `KREA_REFUSED` | `KREA_UNCERTAIN`, as for a submission |
| `src/video/workspace.js` | `video upload krea FILE` | `video upload krea FILE [--sha256 HEX]`; a malformed hash starts no helper (`KREA_BAD_REQUEST`) |
| `src/video/workspace.js` | An upload answer the command could not read threw without a code | It carries `KREA_UNCERTAIN` |
| `src/video/command.js` | `--duration`, `--reference`, `--draft` and the route check threw without a code | Each carries `KREA_BAD_REQUEST` and says "No request sent." |

No new code was added to the helper's code set (`KREA_LOGIN_REQUIRED`, `KREA_REFUSED`, `KREA_UNCERTAIN`): for an upload, refused now means nothing was sent, and uncertain means the file may have been.

## Two expectations of 0035 that changed, on purpose

- `test/krea-scene.test.js`, "a file that changes after it was checked is not uploaded": it edited the file while Krea was being asked for an address and expected a refusal. The file is now read before that, so the edit cannot reach the upload; the test expects the original bytes to be posted.
- `test/krea-scene.test.js`, "an upload answer that is not one https asset URL is refused": the expected code is now `KREA_UNCERTAIN`, because the file was posted.

## Acceptance criteria, as tested

1. With `sha256` of the file, exactly those bytes are posted.
2. With the hash of another file, a hash in upper case, of the wrong length or of the wrong type: `KREA_REFUSED`, no request to Krea, nothing posted.
3. A file edited, truncated or deleted after the helper read it does not change what is posted.
4. A failure of `initialize` or `tools/list`: `KREA_REFUSED`, nothing posted.
5. After the POST, each of fourteen bad answers (an error status, a redirect, a body that is not one asset URL, a network error): `KREA_UNCERTAIN`, one POST, the token in no message.
6. The helper process: an upload result it cannot hand back is `KREA_UNCERTAIN`; a refusal stays a refusal; a quote it cannot hand back is still `KREA_REFUSED`.
7. The command hands the hash to the helper; six malformed forms start no helper and repeat no value.
8. Scene options the command cannot read, and scene options on another route, carry `KREA_BAD_REQUEST`.
9. Without `--sha256` the upload behaves as in 0035, apart from the two expectations above.

## Evidence

- Red before green: with the tests written and the code unchanged, 7 of 29 failed, each for the missing behaviour. Two of the nine new tests passed already (a hash was refused as an unknown key; a failure before the POST was already a refusal).
- `node --test test/krea-scene.test.js`: 29 pass.
- Full suite: 1,802 tests, 1,745 pass, 7 fail, 50 skipped. The same seven fail on the baseline; they need built executables or a `node_modules` folder in the worktree. The baseline had 1,795 tests and 1,738 passing.
- Plugin tests: 180 pass, unchanged.
- A hand mutation check weakened 13 of the new guards one at a time; all 13 were caught.
- `node scripts/check.js`: 284 files parse.

## Independent review

One reviewer, fresh context, read-only, on the uncommitted diff against the criteria above. No critical or high finding; it found no path on which an upload failure after the POST still comes out as a refusal, and confirmed the red run (22 of 29 passing at the base revision with the new tests). Four findings, all fixed:

- Only a quote was tested to stay `KREA_REFUSED` when its result cannot be handed back; a mutant that also reported status, balance and schema as unknown survived. The test now covers all four, and that mutant fails it.
- The test for failures before the POST could pass without the failure being reached. It now asserts the step was reached, and covers `get_upload_url` as well.
- Two README sentences said more than the code does (the sign-in can be renewed before the file is read; not every failure before the POST is `KREA_REFUSED`). Reworded: a refusal always means nothing was posted; an unknown outcome means the file may have been.
- The general help sentence did not name `--sha256`.

Left as it is, and noted by the reviewer: `--resolution` errors still carry no code (they predate this change); in the worst case the helper's waits add up to more than its 90 seconds, as before, and a timeout after the POST is correctly an unknown outcome.

## Not done

- A link swapped under the path is refused by the existing rule (the path must be a regular file, not a link); no new test creates a link, because making one needs extra rights on Windows.
- `--sha256` is optional on the command line. Making it required is for the tools release, where the plugin always computes it.
- No secret scanner was run (none is installed on this machine). No live upload was made for this release.
- Not pushed; no pull request.
