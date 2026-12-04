# 0015 — The Krea helper may send scene jobs and upload a named image

Proposed on the `krea-scene-jobs` branch, 2026-12-04. Extends 0003; does not replace it.

0003 keeps the workspace sign-in in a separate helper that exchanges a narrow request and a sanitized result, and sends a paid job once. Until now the only job was the fixed clip: five seconds, 16:9, text only.

The helper may now also, for Seedance 2.5 only:

- send a **scene job**: a duration of 4 to 30 whole seconds, up to four reference image URLs, and Krea's draft flag, each checked against the live input schema before any generation call;
- **upload one local image** that the caller names by absolute path, to the presigned URL Krea returns, and report the asset URL;
- **read the live schema** of the tools it uses and of one model, without generating.

What 0003 decided still holds: the token never leaves the helper process, requests have one exact shape per action, a paid job is quoted, capped and sent once with no retry, and anything the helper does not recognise is refused.

Two things are new and are accepted here. An upload is an outbound data flow: a local file goes to the signed-in workspace. It is limited to one explicit path, image types, 20 MB and the host `api.krea.ai`, and it is sent without the token. A reference image may be any `https` URL, which Krea fetches; the caller names it as they name the prompt.

The Harness plugin tools and the chat picker keep the fixed clip. Offering scene jobs there needs an approval question that shows the references and the duration, which is a separate decision.
