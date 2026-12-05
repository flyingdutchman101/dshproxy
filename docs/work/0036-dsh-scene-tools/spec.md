# Spec: release 1b, scene jobs and uploads in the Harness video tools

Change: `0036-dsh-scene-tools`. Status: **draft 4, reviewed, not approved.** Written 2026-12-06. Builds on release 1a (`release-1a.md`, pull request 30) and on `0035-krea-scene-jobs` (pull request 29).

Paths are from the repository root. `V` stands for `integrations/dsh-video`.

## Why

On 2026-12-04 a gated film flow (the `seedance-cinematic-ads` skill) sent eight paid Seedance 2.5 scene jobs from a Harness session. None could go through the Harness tools, because `video_quote` and `video_submit` send one fixed clip: five seconds, text only. A script called the command line instead, and the user's approval of each job was asked in chat and typed into a file by the agent. Nothing bound that answer to the user.

The tool that sends a paid job should be the one that asks, showing what it sends.

## What is already known

- **Release 1a:** `video upload krea FILE --sha256 HEX` uploads a file with exactly that hash or nothing. For an upload, `KREA_REFUSED` means nothing was posted and `KREA_UNCERTAIN` means the file may have been. Scene option errors carry `KREA_BAD_REQUEST`.
- **The question reaches the owner.** On 2026-12-06 `video_submit` was called in a session that rejects approval prompts automatically. The card appeared, the owner pressed "Generate once", and one job was sent. Why a call answered "could not be asked" on 2026-12-04 is not known; it was the second of two calls started in one step.
- **The Harness does not restrict reads.** Its sandbox modes fence writes only: "every mode permits reading" (`dsh-fs-sandbox`, read from the installed sources on 2026-12-06). A session can already read any file the operating system allows, with the built-in `read` and `read_image` tools. So there is no session read policy for an upload to respect, and this spec invents none. What stands between a file and Krea is the question.
- **How a plugin reads a file:** the Harness file service gives the raw bytes and the real path: `fs.resolve(path, {cwd})`, `fs.stat(target)`, `fs.readBytes(target, signal, maxBytes)`, `fs.processPath(target)`. The built-in image tool reads the same way. Read from the sources; not yet tried from this plugin.

## Goal

`video_quote` and `video_submit` can send a scene job, and a new tool can upload its reference images. For both, the tool asks the user itself and shows what will leave the machine.

This makes a tool-asked approval possible. It becomes the rule when the skill uses the tools: by the owner's decision of 2026-12-05 the skill uses the tools when the plugin is present and its command-line script otherwise, and records which.

What this cannot do: an agent with a shell can still run the DSHProxy command line, which asks nobody. The question is a check for the user, not a security boundary.

## In scope

1. **Scene arguments.** `video_quote` and `video_submit` accept three optional arguments:
   - `duration_seconds`: an integer.
   - `reference_urls`: asset URLs that `video_upload` returned in this run of the Harness.
   - `draft`: a boolean. Without it the job renders at the resolution DSHProxy lists for the workspace, as today.

   A request is a **scene job** when it has a duration other than 5, at least one reference, or `draft: true`. `duration_seconds: 5` alone and `draft: false` are the fixed clip, and get the fixed clip's question.

   Scene jobs are for `seedance-2.5` on `krea` only. That pair is a fixed list in the plugin. The reason for holding it there too: without it, references or a draft flag for another Krea model would send the prompt to Krea for a quote before the live schema refused them. The helper's check against the live schema stays the authority.
2. **`video_upload`**, a seventh tool: one to four local images to the signed-in Krea workspace.
   - **Reading.** The plugin takes the file service at call time, resolves each path against the calling session's working directory, requires a regular file, reads its bytes, and takes the real path the service reports. It computes the size and the SHA-256 of those bytes.
   - **Three checks before asking,** so the user is never asked about a file that will be refused: one to four files; a real path ending in `.png`, `.jpg`, `.jpeg` or `.webp`; at most 20 MB. These repeat limits of the command line, on purpose. A file name with hidden or control characters is refused by the rule the prompt already has (`HIDDEN` in `V/lib/submit.js`).
   - **Asking.** One question, id `dshproxy-video-upload`. For each file it shows the real path in a code fence, the size in bytes and the first 12 characters of the hash, and it names the destination. Two options: "Do not upload" first, "Upload" second. Only an answer that is exactly "Upload", with no typed text, counts.
   - **Sending.** One runner call per file, in order, each with the real path and the full hash (`video upload krea FILE --sha256 HEX`). Each call is made the way a submission is: once it has started, a cancellation, a timeout or a broken answer is an unknown outcome. The tool stops at the first file that is not uploaded.
   - **Result.** For every file one of `uploaded` (with its asset URL), `not_sent`, `uncertain`, `not_attempted`.
   - **Remembering.** The plugin keeps, in memory, each asset URL it returned with its file name and hash.
   - **One at a time.** One busy flag is shared by `video_upload` and `video_submit` and is held for the whole call, every file included.
3. **The submit question shows the scene.** For a scene job: the duration, draft or the listed resolution, and each reference as file name (in a code fence), short hash and address.
4. **One request copy.** The arguments are copied and checked once. The quote inside `submitOnce`, the question and the send are built from that copy. The `preset` in a result is that request echoed back; Krea's quote does not confirm it.
5. **A failed question says why.** The refusal carries the underlying error's code when the code has the form of a code, and nothing otherwise.
6. **The checkout says what it can do.** `src/video/command.js` exports `capabilities`, a list of words. An upload needs `upload-sha256`; a scene quote or submission needs `scene-jobs`. The runner reads the list before such an operation and answers `ROOT_INVALID` without calling the command when the word is missing, the value is not a list, or reading it throws. The reason: an older checkout would otherwise fail with an error the runner must read as an unknown outcome, although nothing was sent.
7. **The runner's `upload` operation.** It is offered only when at least one model is enabled on the `krea` route. Its failure table: `KREA_LOGIN_REQUIRED` gives `SIGN_IN_REQUIRED`, `KREA_REFUSED` gives `WORKSPACE_REFUSED`, `KREA_BAD_REQUEST` gives `BAD_REQUEST`, and every other failure, with or without a code, gives `UPLOAD_UNCERTAIN`. An error without a code is not read by its words.
8. **Decision record 0016**, matching this spec.
9. **The skill's route file**: `references/route-and-model.md` in the repository `flyingdutchman101/seedance-cinematic-ads` says to use the tools for uploads, quotes and submissions when they are present, the script otherwise, and to record which.

## Not in scope

- A `resolution` argument: `video_options` does not list resolutions.
- Saving the finished clip: a download and a file write do not belong in a plugin whose process uses no network.
- The chat picker; scene arguments for any other model or route.
- Start and end frames, reference video or audio, rendering a draft up, 4K.
- Any retry or resend; any path that lets the sign-in token leave the helper; purchases or uploads by a subagent.
- Checking a skill's gates inside the plugin.
- A read policy of the plugin's own.
- The limits of a scene's duration and number of references. The plugin checks types and shape; a value out of range comes back as the command's `KREA_BAD_REQUEST`. (The three upload checks above are the stated exception.)
- Images, transcription, and installing the skill: later releases (ledger).

## What changes in things that were frozen

`docs/work/0031-plugin-cleanup/ledger.md` froze the tool names, the config keys, the question ids and the bridge's code set for that release. This release changes three of them, on purpose:

- A seventh tool, `video_upload`. The six existing names stay.
- A second question id, `dshproxy-video-upload`. `dshproxy-video-submit` stays.
- One new code in the bridge's set, `UPLOAD_UNCERTAIN`. The runner gains one operation, `upload`.

## Must stay unchanged

- The package id, the plugin name, the config keys, and `inject`.
- A call without the new arguments sends the same runner request, shows the same question and gives the same result as today.
- The order quote, cap, ask, send; one send per job (decision 0004); a subagent never buys (0008); video jobs never go through the chat gateway (0002); the token stays in the helper (0003).
- The plugin's own process uses no network.

## Terms

- **Scene job**: defined under "In scope", item 1.
- **Fixed clip**: today's five-second, text-only submission.
- **Asset URL**: the `https` address on a `.krea.ai` host that Krea returns for an uploaded image.
- **Real path**: the absolute path the file service reports for a file after following links.
- **Upload memory**: the list, held in memory by one instance of the plugin, of asset URLs it returned with their file names and hashes. It belongs to the run of the Harness, not to a session: a file uploaded in one session of that run can be referenced in another, and the submit question shows it again. It is empty after a restart or a reload of the plugin; a reference is then uploaded again, which is free.
- **Not sent**, for an upload: the runner could not be started, or it answered `BAD_REQUEST`, `ROOT_INVALID`, `RUNTIME`, `SETTINGS_UNAVAILABLE`, `NOT_OFFERED`, `SIGN_IN_REQUIRED` or `WORKSPACE_REFUSED`. Each of these is answered before any bytes leave the machine; the first build slice confirms that for `RUNTIME` and `ROOT_INVALID` from the runner and pins it with a test. **Uncertain**: everything else, including a cancellation or a timeout after the runner started.

## Seams under test

- `createTools` in `V/lib/tools.js`, the tools in `V/lib/submit.js` and the new `V/lib/upload.js`, with a stub context, a stub file service that returns chosen bytes and a chosen real path, the stub `{ask}` of `V/test/submit.test.mjs`, and the stub root of `V/testing/support.mjs`.
- `V/runner.cjs` as a child process against that stub root, as `V/test/p0-bridge.test.mjs` does, and against the real command with a stand-in helper, as `test/p3-contract-fixture.test.js` does.

## Acceptance criteria

1. **Fixed clip unchanged.** For `video_quote` and `video_submit` called with `model`, `route` and `prompt` only, and also with `duration_seconds: 5` or `draft: false` added: the request the runner receives, the question's title, detail and options, and the tool's result are the same as today. The question is compared with a copy recorded from the current code. Allowed edits to existing tests, and no others: the assertions on the two tools' parameter key lists, the description strings, and the tool-name list.
2. **Scene quote.** `video_quote` for `seedance-2.5`, `krea`, with `duration_seconds: 10`, two references from the upload memory and `draft: true` makes the command receive `quote seedance-2.5 krea --duration 10 --reference <U1> --reference <U2> --draft --prompt <P>`. The result's `preset` reports 10 seconds, two references and draft; its output schema gains those fields.
3. **Refused by the plugin, with no child process:** a new argument of the wrong type; a scene job for any other model or route; a reference that is not in the upload memory, or is not an `https` address on a `.krea.ai` host.
4. **Refused by the command, with no question:** a duration of 3, 31 or 100, or five references, comes back as `BAD_REQUEST`.
5. **One copy, three uses.** For a scene submission the stub root's log shows the same scene arguments in the quote and in the send, and the question shows the same duration and draft flag and, for each reference, the file name and short hash that the upload question showed. A test changes the caller's argument object while the question is open; the send is unchanged.
6. **Declined means nothing sent.** With "Do not generate", typed text or any other answer, no submit request reaches the runner. With "Do not upload", typed text or any other answer, no upload request reaches the runner.
7. **What the upload question shows.** For a stub file of known bytes at a known real path, the question's id is `dshproxy-video-upload`; its detail holds that path inside a code fence longer than any run of backticks in it, the byte count, and the first 12 characters of a SHA-256 the test computes itself from those bytes; its options are "Do not upload" then "Upload". A path whose name holds a control character, a bidirectional mark or a zero-width character is refused before any question.
8. **The hash travels.** The runner's request holds the real path and the full SHA-256 that the test computed itself. (That the helper then refuses other bytes is release 1a's criterion 2.)
9. **Upload outcomes.** With the stub root answering as the command does: success gives `uploaded` with the asset URL; each not-sent code of "Terms" gives `not_sent`; `UPLOAD_UNCERTAIN`, an answer the bridge cannot read, a cancellation after the runner started and a timeout give `uncertain`. With four files where the second is `not_sent` or `uncertain`, the result holds the first file's asset URL, the second's outcome and `not_attempted` for the rest, and no further runner call is made.
10. **The runner's upload table.** As a child process against the stub root: each command code of item 7 gives its bridge code; an error without a code, and an error with an unknown code, give `UPLOAD_UNCERTAIN`; with no model enabled on `krea` the answer is `NOT_OFFERED` and the command is not called.
11. **Upload refusals by the plugin, before any question:** no file or more than four; a path that is missing or not a regular file; a real path of another type; a file over 20 MB; a call from a subagent; a call while an upload or a submission of this plugin instance is in progress.
12. **The memory is the run's.** An asset URL returned to one session is accepted as a reference in a call from another session, and the submit question there shows its file name and short hash.
13. **A failed question says why.** When `ask` throws an unmapped error with the code `SOME_CODE`, the refusal carries `SOME_CODE`; a code that does not match `/^[A-Z_]{1,64}$/` is dropped. Every deciding file, `V/lib/upload.js` included, is in the `DECIDING` list of `test/structure-plugin.test.js` and does not read `error.message`.
14. **An older checkout fails closed.** Against a `command.js` without `capabilities`, with a value that is not a list, and with a getter that throws: a scene quote, a scene submission and an upload each end in `ROOT_INVALID`, and the command is not called.
15. **Live, once, with the owner's approval of the spend:** in a Harness session, one upload, one scene quote and one draft submission through the tools; the job is billed as quoted.

## Done when

Criteria 1 to 15 hold, and `references/route-and-model.md` in `flyingdutchman101/seedance-cinematic-ads` tells the agent to use `video_upload`, `video_quote` and `video_submit` for scene jobs when they are present.

## Riskiest assumption

That the file service, called from this plugin, returns the file's own bytes (so their hash equals the hash of the file on disk, which is what the helper compares) and a real path the helper can open. The sources say so; nothing here has tried it. The plan's first slice tries it in a real session with one image and compares the two hashes.

If it does not hold, this is a point to stop and re-plan with the owner. No fallback is decided in advance.

Second, smaller: how a question with a 10,000-byte prompt and four references reads in the Web interface. Looked at in the live check.

## Rejected alternatives

- **Keep only the script route.** The approval stays a sentence typed by the agent.
- **`video_submit` takes local paths and uploads them itself.** It would remove the upload memory and its rule. But a film reuses a character sheet across scenes; every job would upload it again and ask again.
- **A separate `scene_submit` tool.** A second paid tool doubles what has to be kept right.
- **Flag, rather than refuse, a reference that was not uploaded in this run.** The user cannot tell from an address which picture it is.
- **A per-session upload memory.** The plugin builds its tools once per run and has no session store; the submit question shows every reference again anyway.
- **A new not-sent code for uploads, or for a missing capability.** The existing codes say the same thing.
- **The plugin checks the skill's gates.** It would tie the gateway to one skill's file format.
- **Upload without asking.** Free, but it sends the user's files off the machine.

## Known risks

- The short hash lets the user see that the same file is meant in both questions; it does not show the picture. The full path does say where the file is.
- After a reload of the plugin, open sessions may keep the old instance. Each instance has its own upload memory and its own busy flag, so two instances could each have one question open. The helper still sends each job once.
- The installed plugin is a link to the main checkout: a merge takes effect after the Harness restarts.
- The plugin is deliberately narrower than decision 0015, which accepts any `https` reference on the command line.
- The helper's rule for a local path is about its form: a mapped network drive passes it. Unchanged by this release.
- With a configured time limit shorter than an upload takes, every upload ends as `uncertain`. The same is true of a submission today.
- `capabilities` is one more list to keep true. It is wrong only if it is copied to a checkout without what it names.
