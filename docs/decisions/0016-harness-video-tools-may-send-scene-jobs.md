# 0016: The Harness video tools may send scene jobs and upload images

Status: **proposed**, not accepted. Date: 2026-12-06. Replaces one sentence of 0015; everything else in 0015 stands. Follows draft 4 of `docs/work/0036-dsh-scene-tools/spec.md`.

## Context

Decision 0015 let the Krea helper send scene jobs for `seedance-2.5` (a duration, reference images, a draft flag) and upload images, from the command line only. It ended: "The Harness plugin tools and the chat picker keep the fixed clip. Offering scene jobs there needs an approval question that shows the references and the duration, which is a separate decision."

A film flow run on 2026-12-04 sent eight scene jobs from a Harness session. Because the tools could not send them, a script called the command line, and the user's approval of each job was asked in chat and written down by the agent. The tool that sends a paid job should be the one that asks.

## Decision

1. `video_quote` and `video_submit` accept a duration, reference addresses and a draft flag for `seedance-2.5` on `krea`. That pair is a fixed list in the plugin; the helper's check against the live schema stays the authority. Without those arguments the tools send the fixed clip, and ask the same question, exactly as before.
2. A reference must be an address that `video_upload` returned in this run of the Harness. The plugin is narrower here than the command line, which takes any `https` address.
3. A seventh tool, `video_upload`, sends one to four local images to the signed-in workspace. It reads each file through the Harness file service, asks one question that shows each file's real path, its size and the start of its SHA-256, and passes the full hash to the helper, which uploads those bytes or nothing. The Harness does not restrict what a session may read, and the plugin adds no read policy of its own: the question is the control.
4. The approval question of a scene submission shows the duration, the quality and each reference by file name, short hash and address. What it shows and what is sent come from one checked copy of the request.
5. The plugin's code set grows by one code, `UPLOAD_UNCERTAIN`. The question ids grow by one, `dshproxy-video-upload`.
6. The checkout names what it can do in a `capabilities` list, and the runner refuses a scene job or an upload on a checkout that does not name it, without calling the command.
7. The chat picker keeps the fixed clip.

## What does not change

The sign-in token stays inside the helper (0003). A job is quoted, capped, asked and sent once (0004). A subagent never buys or uploads (0008). Video jobs never go through the chat gateway (0002). The plugin's own process uses no network.

## Consequences

- An agent can run a reference-based flow without a second route around the tools. A skill that wants a tool-asked approval has to use them; the command line still asks nobody.
- References are shown to the user as a file name, a short hash and an address, not as pictures.
- After a restart or a reload of the plugin, references are uploaded again.
- A question that cannot be asked still blocks every upload and every paid step; the refusal now carries the error's code.
