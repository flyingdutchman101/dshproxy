# Spec: release 1b, scene jobs and uploads in the Harness video tools

Change: `0036-dsh-scene-tools`. Status: **draft 3, not approved.** Rewritten on 2026-12-06 after the owner split the work (ledger, "Re-plan"). Builds on release 1a (`release-1a.md`, pull request 30) and on `0035-krea-scene-jobs` (pull request 29).

Paths are from the repository root. `V` stands for `integrations/dsh-video`.

## Why

On 2026-12-04 a gated film flow (the `seedance-cinematic-ads` skill) sent eight paid Seedance 2.5 scene jobs from a Harness session. None could go through the Harness tools, because `video_quote` and `video_submit` send one fixed clip: five seconds, text only (`V/lib/tools.js:178`, `V/lib/submit.js:247`). A script called the command line instead, and the user's approval of each job was asked in chat and typed into a file by the agent. Nothing bound that answer to the user.

The tool that sends a paid job should be the one that asks, showing what it sends.

## What is already there

- **Release 1a:** `video upload krea FILE --sha256 HEX` uploads a file with exactly that hash or nothing; for an upload, `KREA_REFUSED` means nothing was posted and `KREA_UNCERTAIN` means the file may have been; scene option errors carry `KREA_BAD_REQUEST`.
- **The question works in the owner's session.** On 2026-12-06 `video_submit` was called in a session that rejects approval prompts automatically. The approval card appeared, the owner pressed "Generate once", and one job was sent (cap 856 units). So `userQuestions.ask` is not blocked by that setting. Why a call answered "could not be asked" on 2026-12-04 is still not known; it was the second of two calls started in one step.

## Goal

`video_quote` and `video_submit` can send a scene job, and a new tool can upload its reference images. For both, the tool asks the user itself and shows what will leave the machine.

This makes a tool-asked approval possible. It becomes the rule when the skill uses the tools: by the owner's decision of 2026-12-05 the skill uses the tools when the plugin is present and its command-line script otherwise, and records which. That change to the skill is this release's exit condition.

What this cannot do: an agent with a shell can still run the DSHProxy command line, which asks nobody (`V/README.md:71`). The question is a check for the user, not a security boundary.

## In scope

1. **Scene arguments.** `video_quote` and `video_submit` accept three optional arguments, for `seedance-2.5` on `krea` only. That pair is a fixed list in the plugin; the helper's check against Krea's live schema stays the authority.
   - `duration_seconds`: an integer. 5 is the default length and is sent as no duration, as the command line does today.
   - `reference_urls`: asset URLs that `video_upload` returned in this run of the Harness.
   - `draft`: a boolean. Without it the job renders at the resolution DSHProxy lists for the workspace, as today.
2. **`video_upload`**, a seventh tool: one to four local images to the signed-in Krea workspace.
   - **Reading.** The plugin reads each file through the calling session's file service (`ctx.fs`), the service the `read_image` tool uses, so the session's own file policy decides what may be read. A path that service refuses is refused. The plugin takes the canonical absolute path that service reports, checks the type on that path, and computes the size and the SHA-256 of the bytes it was given.
   - **Asking.** One question, id `dshproxy-video-upload`, lists for each file the base name of the canonical path (the name Krea will receive), the size, the first 12 characters of the hash, and the destination. Two options: "Do not upload" first, "Upload" second. Only an answer that is exactly "Upload", with no typed text, counts.
   - **Sending.** One runner call per file, in order, each with the canonical path and the full hash (`video upload krea FILE --sha256 HEX`). The helper of release 1a uploads those bytes or nothing. The tool stops at the first file that is not uploaded.
   - **Result.** For every file one of: `uploaded` (with its asset URL), `not_sent`, `uncertain`, `not_attempted`.
   - **Remembering.** The plugin keeps, in memory, each asset URL it returned with its file name and hash.
3. **The submit question shows the scene.** For a scene job, in place of "from text only" (`V/lib/submit.js:103`): the duration, draft or the listed resolution, and each reference as file name, short hash and address. For the fixed clip the question stays word for word as it is today.
4. **One request object.** The arguments are copied and checked once. The quote inside `submitOnce`, the question and the send are built from that copy. The `preset` in a result is that request echoed back; Krea's quote does not confirm it.
5. **A failed question says why.** The refusal the tool throws carries the underlying error's code when the code matches `/^[A-Z_]{1,64}$/`, and none otherwise.
6. **The checkout says what it can do.** `src/video/command.js` exports `capabilities`, a list of words (`scene-jobs`, `upload-sha256`). The runner reads it before a scene or upload operation and refuses with a not-sent code when a word is missing, without calling the command.
7. **Decision record 0016**, rewritten to match this spec.
8. **The skill's route file** says: use the tools for uploads, quotes and submissions when they are present, the script otherwise, and record which.

## Not in scope

- A `resolution` argument: `video_options` does not list resolutions.
- Saving the finished clip: a download and a file write do not belong in a plugin whose process uses no network.
- The chat picker; scene arguments for any other model or route.
- Start and end frames, reference video or audio, rendering a draft up, 4K.
- Any retry or resend; any path that lets the sign-in token leave the helper; purchases or uploads by a subagent.
- Checking a skill's gates inside the plugin.
- The limits the command line and helper enforce (a duration of 4 to 30, at most four references, image type, 20 MB). The plugin checks types and shape; a value out of range comes back as the command line's `KREA_BAD_REQUEST`. The numbers are not copied into the plugin.
- Images, transcription, and installing the skill: later releases (ledger).

## What changes in things that were frozen

`docs/work/0031-plugin-cleanup/ledger.md:44` froze the tool names, the config keys, the question ids and the bridge's code set for that release. This release changes three of them, on purpose:

- A seventh tool, `video_upload`. The six existing names stay.
- A second question id, `dshproxy-video-upload`. `dshproxy-video-submit` stays.
- One new code in the bridge's set, `UPLOAD_UNCERTAIN`. An upload that was not sent uses the codes a refused quote uses today. The runner gains one operation, `upload`.

## Must stay unchanged

- The package id, the plugin name, the config keys.
- A call without the new arguments sends the same runner request, shows the same question and gives the same result as today.
- The order quote, cap, ask, send; one send per job (decision 0004); a subagent never buys (0008); video jobs never go through the chat gateway (0002); the token stays in the helper (0003).
- The plugin's own process uses no network.

## Terms

- **Scene job**: a submission with a duration and reference images, as defined by 0035.
- **Fixed clip**: today's five-second, text-only submission.
- **Asset URL**: the `https` address on a `.krea.ai` host that Krea returns for an uploaded image.
- **Upload memory**: the list, held in memory by one instance of the plugin, of asset URLs it returned with their file names and hashes. It belongs to the run of the Harness, not to a session: a file uploaded in one session of that run can be referenced in another, and the submit question shows it again. It is empty after a restart or a reload of the plugin; a reference is then uploaded again, which is free.

## Seams under test

- `createTools` in `V/lib/tools.js`, the tools in `V/lib/submit.js` and the new `V/lib/upload.js`, with a stub context, a stub file service, the stub `{ask}` of `V/test/submit.test.mjs` and the stub root of `V/testing/support.mjs`.
- `V/runner.cjs` as a child process against that stub root, as `V/test/p0-bridge.test.mjs` does, and against the real command with a stand-in helper, as `test/p3-contract-fixture.test.js` does.

## Acceptance criteria

1. **Fixed clip unchanged.** For `video_quote` and `video_submit` called with `model`, `route` and `prompt` only: the request the runner receives, the question's title, detail and options, and the tool's result are the same as today. The question is compared with a copy recorded from the current code. Allowed edits to existing tests, and no others: the parameter key-list assertions at `V/test/dsh-video.test.mjs:78` and `V/test/submit.test.mjs:229`, the description strings, and the tool-name list.
2. **Scene quote.** `video_quote` for `seedance-2.5`, `krea`, with `duration_seconds: 10`, two references from the upload memory and `draft: true` makes the command receive `quote seedance-2.5 krea --duration 10 --reference <U1> --reference <U2> --draft --prompt <P>`. The result's `preset` reports 10 seconds, two references and draft; its output schema gains those fields.
3. **Refused by the plugin, with no child process:** a new argument of the wrong type; a new argument for any other model or route; a reference that is not in the upload memory, or is not an `https` address on a `.krea.ai` host.
4. **Refused by the command, with no question:** a duration of 3, 31 or 100, or five references, comes back with the code the runner gives `KREA_BAD_REQUEST` today.
5. **One copy, three uses.** For a scene submission the stub root's log shows the same scene arguments in the quote and in the send, and the question shows the same duration and draft flag and, for each reference, the file name and short hash that the upload question showed. A test changes the caller's argument object while the question is open; the send is unchanged.
6. **Declined means nothing sent.** With "Do not generate", typed text or any other answer, no submit request reaches the runner. With "Do not upload", typed text or any other answer, no upload request reaches the runner.
7. **The hash travels.** The hash the plugin computed before asking is the one in the runner's request, and the path is the canonical one. (That the helper then refuses other bytes is release 1a's criterion 2.)
8. **Upload outcomes.** With the stub root answering as the command does: success gives `uploaded` with the asset URL; `KREA_REFUSED`, `KREA_BAD_REQUEST` and `KREA_LOGIN_REQUIRED` give `not_sent`; `KREA_UNCERTAIN`, any other failure and no answer give `uncertain`. With four files where the second is `not_sent` or `uncertain`, the result holds the first file's asset URL, the second's outcome and `not_attempted` for the rest, and no further runner call is made.
9. **Upload refusals by the plugin, before any question:** a path the file service refuses; a type that is not PNG, JPEG or WebP on the canonical path; no file or more than four; a call from a subagent; a call while an upload or a submission of this plugin instance is waiting for an answer.
10. **A failed question says why.** When `ask` throws an unmapped error with the code `SOME_CODE`, the refusal carries `SOME_CODE`; with the code `"; drop"` it carries none. Every deciding file, `V/lib/upload.js` included, is in the `DECIDING` list of `test/structure-plugin.test.js` and does not read `error.message`.
11. **An older checkout fails closed.** Against a `command.js` without `capabilities`, a scene quote, a scene submission and an upload each end in a not-sent code, and the command is not called.
12. **Live, once, with the owner's approval of the spend:** in a Harness session, one upload, one scene quote and one draft submission through the tools; the job is billed as quoted.

## Done when

Criteria 1 to 12 hold, and the skill's route file tells the agent to use `video_upload`, `video_quote` and `video_submit` for scene jobs when they are present.

## Riskiest assumption

That the plugin can read a file through the session's file service and get back the bytes and a canonical path. The plugin has not used `ctx.fs` before; it has used `workingDirectory` and `sandboxPolicy` (`V/lib/antigravity-picker.js:70`, `:82`). The first slice of the plan is a spike that reads one image through it in a real session and records the calls that work. If the service cannot give the plugin the bytes, the fallback is stated now: the plugin refuses any path outside the session's working directory unless the session's mode is full access, and reads the file itself.

Second, smaller: how a question with a 10,000-byte prompt and four references reads in the Web interface. Not known; looked at in the live check.

## Rejected alternatives

- **Keep only the script route.** The approval stays a sentence typed by the agent.
- **A separate `scene_submit` tool.** A second paid tool doubles what has to be kept right.
- **Flag, rather than refuse, a reference that was not uploaded in this run.** The user cannot tell from an address which picture it is.
- **A per-session upload memory.** The plugin builds its tools once per run and has no session store; the submit question shows every reference again anyway.
- **A new not-sent code for uploads.** The existing ones say the same thing.
- **The plugin checks the skill's gates.** It would tie the gateway to one skill's file format.
- **Upload without asking.** Free, but it sends the user's files off the machine.

## Known risks

- The short hash lets the user see that the same file is meant in both questions; it does not show the picture.
- After a reload of the plugin, open sessions may keep the old instance. Each instance has its own upload memory and its own busy flag, so two instances could each have one question open. The helper still sends each job once.
- The installed plugin is a link to the main checkout: a merge takes effect after the Harness restarts.
- The plugin is deliberately narrower than decision 0015, which accepts any `https` reference on the command line.
- Two calls started in one step: the second is refused as busy. Whether that is what answered "could not be asked" on 2026-12-04 will be seen once criterion 10 is built.
