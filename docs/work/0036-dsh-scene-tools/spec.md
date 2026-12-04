# Spec: scene flows through the Harness tools

Change: `0036-dsh-scene-tools`. Status: **draft, not reviewed, not approved**. Written 2026-12-04. Builds on `0035-krea-scene-jobs` (pull request 29, not merged).

## Why

On 2026-12-04 a gated film flow (the `seedance-cinematic-ads` skill) was run from a Harness session. Eight paid Seedance 2.5 jobs were sent. None could go through the Harness tools:

| What the flow needed | What the Harness offered | What was done instead |
|---|---|---|
| A 5 to 10 s scene with a character sheet and a plate as references | `video_quote` and `video_submit` send one fixed clip: five seconds, text only (`integrations/dsh-video/lib/tools.js:178`, `lib/submit.js:247`; the runner builds `quote MODEL krea --prompt P` and nothing else, `runner.cjs:254-263`) | A Python script called `src/video/command.js` of the scene-jobs branch through its own Node bridge |
| Upload a local image to the workspace | no tool | the same script, `video upload krea FILE` |
| The user's approval of each paid job | `video_submit` asks through `userQuestions`, but only for the fixed clip | the agent asked in chat and typed the answer into a file; nothing bound the answer to the user |
| Character sheets and location plates (Seedream) | no image tool, no image route (`src/krea-helper/mcp.js` allows no image tool) | made by hand outside the Harness |
| What a take says | no transcription tool; only the command line `dshproxy voice transcribe` | nobody listened; speech stayed unverified in seven takes |
| A cause when the approval question fails | every unmapped error becomes "The user could not be asked for approval." (`lib/submit.js:45`, `:150-157`) | the cause of that failure earlier the same day is still unknown |
| A record of a sent job | the job id exists only in the tool result (`integrations/dsh-video/README.md:86`) | the script wrote its own files |

The weakest point is the third row. The approval of a paid job should be asked by the tool that sends it, showing what it sends.

## Goal

A Harness agent can run a film flow's machine steps with Harness tools, and every paid step and every upload is approved by the user in a question the tool asks itself, showing exactly what will leave the machine.

## Releases

This is too much to verify in one sitting. It is split into five releases; each gets its own approval. **Only release 1 is specified here.** The others are listed so the order and the open decisions are visible.

| # | Release | Lives in | Depends on |
|---|---|---|---|
| 1 | Scene jobs and uploads in the video tools | `integrations/dsh-video` | pull request 29 merged |
| 2 | A take record the skill can trust: the skill's job script gains `prepare` (checks its gates, prints the exact tool arguments) and `record` (stores the tool's result, refuses a mismatch) | the skill's repository | release 1 |
| 3 | Images on the Krea route: command line first, then `image_*` tools, for character sheets and plates | `src/krea-helper`, `src/video` or a new `src/image`, the plugin | a decision to let the helper call an image tool |
| 4 | Hearing a take: a transcription step for the review | to be decided after a spike | none |
| 5 | Delivery: the skill installed in the profile's `skills` folder, and its route file pointing at the tools | the profile, the skill's repository | release 1 |

## Release 1: scene jobs and uploads in the video tools

### In scope

1. `video_quote` and `video_submit` accept four optional arguments, only for a model and route whose live schema has them (today `seedance-2.5` on `krea`):
   - `duration_seconds`: integer, 4 to 30
   - `reference_urls`: up to four `https` asset URLs, as returned by `video_upload`
   - `draft`: boolean
   - `resolution`: one resolution the user enabled for that model and route
2. A new tool `video_upload`: one to four local image files to the signed-in Krea workspace. It asks the user first, in one question that lists each file's name, size and destination, and returns one asset URL per file.
3. The approval question of `video_submit` shows the duration, the quality (draft or resolution) and every reference URL, in place of the hard-coded "from text only" (`lib/submit.js:103`).
4. `video_status` accepts an optional `save_as`: a path in the session's working directory where the finished clip is written. `https` only; an existing file is not overwritten.
5. When the approval question cannot be asked, the tool's result carries the underlying error code beside the fixed sentence.
6. Decision record 0016, which replaces one sentence of 0015: "The Harness plugin tools and the chat picker keep the fixed clip."

### Not in scope

- The chat picker, and video as a chat model.
- Scene arguments for any other model or route.
- Start and end frames, reference video or audio, rendering a draft up (`draft_job_id`), 4K.
- Any retry or resend. Any path that lets the sign-in token leave the helper.
- Purchases by a subagent.
- Checking a skill's gates inside the plugin. The plugin stays ignorant of skills.

### Must stay unchanged

- The package id, the plugin name and the four existing tool names; the config keys; the bridge's code set (`docs/work/0031-plugin-cleanup/ledger.md:44`).
- A call without the new arguments builds the same runner request and the same helper request as today.
- The order quote, cap, ask, send; one send per job (decision 0004); a subagent never buys (decision 0008); video jobs never go through the chat gateway (decision 0002).
- The question id `dshproxy-video-submit` and its two options, "Do not generate" first.

### Terms

- **Scene job**: a submission with a duration and reference images, as defined by 0035.
- **Fixed clip**: today's five-second, text-only submission.
- **Asset URL**: the `https` address Krea returns for an uploaded image.

### Seams under test

- `createTools` in `lib/tools.js` and the tools in `lib/submit.js`, called with a stub context and the stub root of `testing/support.mjs`.
- `runner.cjs` as a child process against that stub root, as `test/p0-bridge.test.mjs` and `test/p3-contract-fixture.test.js` do today.
- The question service as the stub `{ask}` of `test/submit.test.mjs`.

### Acceptance criteria

1. **Fixed clip unchanged.** For `video_quote` and `video_submit` called with `model`, `route` and `prompt` only, the runner's argument list and the tool's result are identical to today's. The existing tests of both pass without edits, except assertions on the two description strings and on the tool-name list.
2. **Scene quote.** `video_quote` for `seedance-2.5`, `krea`, with `duration_seconds: 10`, two reference URLs and `draft: true` makes the runner call `quote seedance-2.5 krea --duration 10 --reference <U1> --reference <U2> --draft --prompt <P>`, and the result's preset reports 10 seconds, two references and draft.
3. **Refusals before any child process starts**, each with its own code: a duration that is not an integer from 4 to 30; more than four references; a reference that is not an `https` URL on Krea's asset host; `draft` together with `resolution`; any new argument for a model and route without scene jobs.
4. **What is shown is what is sent.** For a scene submission, the approval question's detail contains the duration, the quality and each reference URL, and those are the same values the runner then receives. A test compares the two.
5. **Declined means nothing sent.** With the answer "Do not generate", or any answer that is not exactly "Generate once", no submit request reaches the runner.
6. **Upload asks first.** `video_upload` with a readable PNG inside the working directory asks one question naming the file, its size in bytes and "your Krea workspace"; on approval the runner receives `upload krea <absolute path>` once per file and the tool returns the asset URLs; on refusal no file is read by the runner.
7. **Upload refusals:** a path the session's file policy does not allow; a file that is not PNG, JPEG or WebP, is empty, or is over 20 MB; more than four files; a call from a subagent.
8. **Saving a clip.** `video_status` with `save_as` writes the finished clip to that path and reports it; it refuses a path outside the working directory, an existing file, and an address that is not `https`. Without `save_as` its result is identical to today's.
9. **A failed question says why.** When `ask` throws an unmapped error with a `code`, the tool's result holds that code. The deciding files still do not read `error.message` (`test/structure-plugin.test.js:60-77`).
10. **Live, once, with the user's approval of the spend:** in a Harness session, one upload, one scene quote and one draft submission through the tools; the job is billed as quoted and the clip is saved.

### Riskiest assumption

That the approval question works, and is readable, for a scene job in the user's real session. Two things are unknown:

- why `video_submit` answered "could not be asked" in the session of 2026-12-04. It happened when two submissions were started in the same step: the first was asked and declined, the second could not be asked. That session also rejects approval prompts automatically. Which of the two caused it is not known; the sources read do not show the approval policy reaching `userQuestions.ask`;
- whether a question whose detail holds a 10,000-byte prompt and four URLs is readable in the Web interface, and whether references can be shown as pictures or only as addresses.

Hardest representative case: a scene submission with four references and a 10,000-byte prompt, asked in a session configured like that one. Slice 0 of the plan proves or breaks it before any production change, at no cost (the answer is "Do not generate").

### Rejected alternatives

- **Keep only the script route.** It works today, but the approval stays a sentence typed by the agent.
- **Let the skill's script call the tools.** Not possible: a script cannot call a Harness tool.
- **A separate `scene_submit` tool.** A second paid tool with its own approval code doubles what has to be kept right.
- **The plugin checks the skill's gates before sending.** It would tie the gateway to one skill's file format.
- **Upload without asking.** It is free, but it sends the user's files off the machine.

### Known risks

- The approval question is not a security boundary (`integrations/dsh-video/README.md:69-74`); it is a check for the user.
- References are shown as addresses. A user cannot see from an address which picture it is; the upload question, which names the file, is where that is checked.
- The installed plugin is a link to the main checkout: a merge takes effect after the Harness restarts, and open sessions keep the old tools.
- The runner refuses unknown keys (`runner.cjs:31-52`); an older runner with a newer plugin, or the reverse, must fail closed. A test covers both directions.

## Decisions needed before this spec is reviewed

1. **Images (release 3):** may the Krea helper be allowed to call an image tool, with the same quote, cap, ask and send-once rules as video? Without it, sheets and plates stay manual.
2. **One route or two:** once release 1 is live, should the skill use only the tools, or keep the command-line script as a second route for sessions without the plugin?
3. **Release order:** release 1 first as proposed, or images first?
