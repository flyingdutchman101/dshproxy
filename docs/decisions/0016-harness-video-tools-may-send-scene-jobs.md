# 0016: The Harness video tools may send scene jobs and upload images

Status: **proposed**, not accepted, and **out of date**: it follows draft 1 of the spec (it still has a resolution argument, a live-schema rule, no file hash, and counts a fifth tool). To be rewritten when the spec settles. Date: 2026-12-04. Replaces one sentence of 0015; everything else in 0015 stands.

## Context

Decision 0015 let the Krea helper send scene jobs for `seedance-2.5` (a duration, reference images, a draft flag) and upload images, from the command line only. It ended: "The Harness plugin tools and the chat picker keep the fixed clip. Offering scene jobs there needs an approval question that shows the references and the duration, which is a separate decision."

A film flow run on 2026-12-04 sent eight scene jobs from a Harness session. Because the tools could not send them, a script called the command line, and the user's approval of each job was asked in chat and written down by the agent. The tool that sends a paid job should be the one that asks.

## Decision

1. `video_quote` and `video_submit` accept a duration, up to four reference URLs, a draft flag and a resolution, for a model and route whose live schema has them. Without those arguments they send the fixed clip exactly as before.
2. The approval question of `video_submit` shows the duration, the quality and every reference address, and what it shows is what is sent.
3. A new tool, `video_upload`, sends up to four local images to the signed-in workspace, after a question that names each file, its size and the destination.
4. The chat picker keeps the fixed clip.

## What does not change

The sign-in token stays inside the helper (0003). A job is quoted, capped, asked and sent once (0004). A subagent never buys (0008). Video jobs never go through the chat gateway (0002).

## Consequences

- An agent can run a reference-based flow without a second route around the tools.
- The plugin gains a fifth tool and a second kind of question (an upload).
- References are shown to the user as addresses, not pictures.
- A question that cannot be asked still blocks every paid step; the result now says which error caused it.
