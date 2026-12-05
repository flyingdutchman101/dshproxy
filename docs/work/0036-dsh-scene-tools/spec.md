# Spec: scene flows through the Harness tools

Change: `0036-dsh-scene-tools`. Status: **draft 2 of what is now release 1b (the tools), not approved, and to be rewritten.** The upload hardening it needed was split off and built as release 1a: see `release-1a.md`. The ledger lists the review findings this draft has not yet taken in. Written 2026-12-04. Builds on `0035-krea-scene-jobs` (pull request 29, not merged).

All paths are from the repository root.

## Why

On 2026-12-04 a gated film flow (the `seedance-cinematic-ads` skill) was run from a Harness session. Eight paid Seedance 2.5 jobs were sent. None could go through the Harness tools:

| What the flow needed | What the Harness offered | What was done instead |
|---|---|---|
| A 5 to 10 s scene with a character sheet and a plate as references | `video_quote` and `video_submit` send one fixed clip: five seconds, text only (`integrations/dsh-video/lib/tools.js:178`, `lib/submit.js:247`; the runner builds `quote MODEL krea --prompt P` and nothing else, `runner.cjs:254-263`) | A Python script called `src/video/command.js` of the scene-jobs branch through its own Node bridge |
| Upload a local image to the workspace | no tool | the same script, `video upload krea FILE` |
| The user's approval of each paid job | `video_submit` asks through `userQuestions`, but only for the fixed clip | the agent asked in chat and typed the answer into a file; nothing bound the answer to the user |
| Character sheets and location plates (Seedream) | no image tool, no image route | made by hand outside the Harness |
| What a take says | no transcription tool; only the command line `dshproxy voice transcribe` | nobody listened; speech stayed unverified in seven takes |
| A cause when the approval question fails | every unmapped error becomes "The user could not be asked for approval." (`integrations/dsh-video/lib/submit.js:45`, `:150-157`) | the cause of that failure earlier the same day is still unknown |
| A record of a sent job | the job id exists only in the tool result (`integrations/dsh-video/README.md:86`) | the script wrote its own files |

The weakest point is the third row.

## Goal

The Harness video tools can send a scene job and upload its reference images, and for both the tool itself asks the user, showing what will leave the machine. That makes a tool-asked approval **possible**. It becomes the rule only when the skill is changed to use the tools; that change is this release's exit condition (see "Done when").

What this cannot do: an agent with a shell can still run the DSHProxy command line, which asks nobody (`integrations/dsh-video/README.md:71`). The question is a check for the user, not a security boundary.

## Releases

| # | Release | Lives in | Depends on |
|---|---|---|---|
| 1 | Scene jobs and uploads in the video tools, and the skill's route file pointing at them | `integrations/dsh-video`, `src/krea-helper`, `src/video`, the skill's repository | pull request 29 merged; decision A below |
| 2 | A take record the skill can trust: its job script gains `prepare` (checks its gates, prints the exact tool arguments), `record` (stores the tool's result, refuses a mismatch) and the download of the finished clip | the skill's repository | release 1 |
| 3 | Images on the Krea route: command line first, then `image_*` tools | `src/krea-helper`, a new `src/image`, the plugin | decision B below |
| 4 | Hearing a take: a transcription step for the review | to be decided after a spike | none |
| 5 | The skill installed in the profile's `skills` folder | the profile | the owner's word |

Only release 1 is specified here.

## Release 1

### In scope

1. **Scene arguments.** `video_quote` and `video_submit` accept three optional arguments, for `seedance-2.5` on `krea` only. That pair is a fixed list in the plugin; the helper's check against Krea's live schema stays the authority and fails closed.
   - `duration_seconds`: an integer
   - `reference_urls`: a list of asset URLs that `video_upload` returned in this run of the Harness
   - `draft`: a boolean. Without it the job renders at the resolution DSHProxy lists for the workspace, as today.
2. **`video_upload`**, a new tool: one to four local image files to the signed-in Krea workspace.
   - The plugin opens each file once, resolves its real path, and computes its size and SHA-256.
   - It asks one question, id `dshproxy-video-upload`, listing each file's name, size and the first 12 characters of its hash, and the destination. Two options: "Do not upload" first, "Upload" second. Only an answer that is exactly "Upload", with no typed text, counts.
   - It passes the real path and the full hash to the command line, which passes them to the helper. **The helper refuses unless the bytes it read have that hash.** This is a change to `src/krea-helper/mcp.js` and `src/video/command.js` (`video upload krea FILE --sha256 HEX`).
   - Files go one at a time, in order, and it stops at the first failure. The result lists every file with its outcome: uploaded (with its asset URL), not sent, or uncertain.
   - The plugin remembers, in memory, each asset URL it returned with its file name and hash.
3. **The submit question shows the scene.** In place of the hard-coded "from text only" (`integrations/dsh-video/lib/submit.js:103`): the duration, draft or the listed resolution, and each reference as its file name and short hash from the upload memory, with its address. A reference that is not in the upload memory is refused before any quote.
4. **One request object.** The scene arguments are checked once into one object. The fresh quote inside `submitOnce`, the question and the send are all built from that object.
5. **A failed question says why.** The thrown refusal carries the underlying error's code when the code matches `/^[A-Z_]{1,64}$/`, and nothing otherwise.
6. **Decision record 0016**, replacing one sentence of 0015.
7. **The skill's route file** says to use the tools for uploads, quotes and submissions when they are present.

### Not in scope

- A `resolution` argument: `video_options` does not list resolutions, so an agent could only guess.
- Saving the finished clip from `video_status`: it would add a download and a file write to a plugin whose process uses no network. Release 2 does it in the skill.
- The chat picker; scene arguments for any other model or route.
- Start and end frames, reference video or audio, rendering a draft up, 4K.
- Any retry or resend; any path that lets the sign-in token leave the helper; purchases or uploads by a subagent.
- Checking a skill's gates inside the plugin.
- Limits the command line and the helper already enforce (duration 4 to 30, at most four references, image type, 20 MB). The plugin checks types and shape; a value out of range comes back as the command line's coded refusal. The numbers are not copied into the plugin.

### What changes in things that were frozen

`docs/work/0031-plugin-cleanup/ledger.md:44` froze the tool names, config keys and the bridge's code set for that release. This release changes two of them, on purpose:

- A seventh tool, `video_upload`, is added. The six existing names (`video_options`, `video_quote`, `video_submit`, `video_status`, `foreplay_search`, `foreplay_boards`) stay.
- The code set grows by the upload outcomes named in criterion 8, and by nothing else. The runner gains one operation, `upload`.

### Must stay unchanged

- The package id, the plugin name, the config keys.
- A call without the new arguments sends the same runner request, and gets the same result, as today.
- The order quote, cap, ask, send; one send per job (decision 0004); a subagent never buys (0008); video jobs never go through the chat gateway (0002); the token stays in the helper (0003).
- The question id `dshproxy-video-submit`, its two options with "Do not generate" first, and the rule that only the exact label counts.
- The plugin's own process uses no network.

### Terms

- **Scene job**: a submission with a duration and reference images, as defined by 0035.
- **Fixed clip**: today's five-second, text-only submission.
- **Asset URL**: the `https` address Krea returns for an uploaded image (observed on `app-uploads.krea.ai`).
- **Upload memory**: the plugin's in-memory list of asset URLs it returned, each with a file name and hash. It is empty after the Harness restarts; a reference is then uploaded again, which is free.

### Seams under test

- `createTools` in `integrations/dsh-video/lib/tools.js` and the tools in `integrations/dsh-video/lib/submit.js`, with a stub context and the stub root of `integrations/dsh-video/testing/support.mjs`.
- `integrations/dsh-video/runner.cjs` as a child process against that stub root, as `integrations/dsh-video/test/p0-bridge.test.mjs` and `test/p3-contract-fixture.test.js` do.
- The question service as the stub `{ask}` of `integrations/dsh-video/test/submit.test.mjs`.
- The helper's upload through the fake MCP server of `test/krea-scene.test.js`.

### Acceptance criteria

1. **Fixed clip unchanged.** For `video_quote` and `video_submit` called with `model`, `route` and `prompt` only, the request the runner receives on standard input and the tool's result are the same as today. The tests assert this through the runner's request, not through the schema's key list. Allowed edits to existing tests, and no others: the parameter key-list assertions at `integrations/dsh-video/test/dsh-video.test.mjs:78` and `integrations/dsh-video/test/submit.test.mjs:229`, the two description strings, and the tool-name list.
2. **Scene quote.** `video_quote` for `seedance-2.5`, `krea`, with `duration_seconds: 10`, two references from the upload memory and `draft: true` makes the command line receive `quote seedance-2.5 krea --duration 10 --reference <U1> --reference <U2> --draft --prompt <P>`. The result's `preset` reports 10 seconds, two references and draft; its output schema gains those fields.
3. **Refused by the plugin, with no child process:** a new argument of the wrong type; a new argument for any other model or route; a reference that is not in the upload memory.
4. **Refused by the command line, with no generation call and no question:** a duration outside 4 to 30; more than four references. The tool passes the command line's code through.
5. **One object, three uses.** For a scene submission, the stub root's log shows the same scene arguments in the quote and in the send, and the question's detail shows the same duration, the same draft flag, and for each reference the file name and short hash that the upload question showed. A test that changes the arguments between the quote and the send cannot be written, because there is one object; the test asserts the three outputs agree.
6. **Declined means nothing sent.** With "Do not generate", typed text, or any other answer, no submit request reaches the runner. The same for the upload question and "Do not upload".
7. **Upload binds to content.** After the user answers "Upload", the test replaces the file with other bytes of the same size before the helper reads it: the helper refuses, nothing is posted, and the tool reports "not sent". The same when the path is swapped for a link to another file.
8. **Upload outcomes.** Each file's outcome is one of: uploaded; not sent (refused before any bytes left: wrong type, empty, over the size limit, hash mismatch, not signed in); uncertain (the request was started and no answer came). With four files where the second fails, the result holds the first file's asset URL, the second's outcome, and "not attempted" for the rest. An uncertain upload is never retried by the tool.
9. **Upload refusals by the plugin:** a path the session's file policy does not allow; more than four files; a call from a subagent; a second paid or upload call while one is waiting for an answer.
10. **A failed question says why.** When `ask` throws an unmapped error with the code `SOME_CODE`, the tool's refusal carries `SOME_CODE`; with a code such as `"; drop"` it carries none. The deciding files, including any new one, are in the `DECIDING` list of `test/structure-plugin.test.js` and still do not read `error.message`.
11. **Version skew fails closed.** A plugin that sends scene keys to a runner that does not know them, and the reverse, end in a refusal with no helper request.
12. **Live, once, with the user's approval of the spend:** in a Harness session, one upload, one scene quote and one draft submission through the tools; the job is billed as quoted.

### Done when

Criteria 1 to 12 hold, and the skill's route file tells the agent to use `video_upload`, `video_quote` and `video_submit` for scene jobs when they are present.

### Riskiest assumption

That the questions can be asked, and read, in the user's real session.

- `video_submit` answered "could not be asked" on 2026-12-04. It happened when two submissions were started in the same step: the first was asked and declined, the second could not be asked. That session also rejects approval prompts automatically. Which of the two caused it is not known.
- Whether a question whose detail holds a 10,000-byte prompt and four references is readable in the Web interface is not known.

Hardest representative case: a scene submission with four references and a 10,000-byte prompt, in a session configured like that one. Slice 0 of the plan tries it before any production change, at no cost.

**If slice 0 shows that a session which rejects approval prompts cannot be asked at all,** release 1 does not work in such a session, by design: no question, no upload and no paid job. The tool then says so with the code. The owner decides whether that is acceptable before any slice is built.

### Rejected alternatives

- **Keep only the script route.** The approval stays a sentence typed by the agent.
- **A separate `scene_submit` tool.** A second paid tool with its own approval code doubles what has to be kept right.
- **Flag, rather than refuse, a reference that was not uploaded in this run.** The user cannot tell from an address which picture it is.
- **Show name and size only in the upload question.** The file can be replaced between the answer and the read.
- **The plugin checks the skill's gates.** It would tie the gateway to one skill's file format.
- **Upload without asking.** Free, but it sends the user's files off the machine.

### Known risks

- The short hash in the two questions lets the user see that the same file is meant; it does not show the picture. A user who wants to see it opens the file.
- The upload memory is lost on restart; references are uploaded again.
- The installed plugin is a link to the main checkout: a merge takes effect after the Harness restarts, and open sessions keep the old tools.
- The plugin is deliberately narrower than decision 0015, which accepts any `https` reference on the command line.

## Decisions needed

- **A. One route or two (release 1).** When the tools are present, should the skill use only the tools for uploads, quotes and submissions, or keep its command-line script as a fallback for sessions without the plugin? Recommended: tools when present, the script otherwise, and the skill says which one it used.
- **B. Images (release 3).** May the Krea helper call an image tool under the same quote, cap, ask and send-once rules as video? Does not affect release 1.
- **C. Order of the later releases.** Does not affect release 1.
