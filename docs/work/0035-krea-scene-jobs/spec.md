# Scene jobs on the Krea route

The Krea helper sends one fixed clip: five seconds, 16:9, from text only. A film scene needs more: a longer take, the character sheet and the location plate as references, and a cheap draft before the full render. Krea's Seedance 2.5 accepts all three (`duration` 4 to 30, `reference_images`, `draft`; `https://www.krea.ai/docs/api-reference/video/seedance-25.md`, read 4 Dec 2026). This change lets the helper carry them, for Seedance 2.5 only, from the direct `dshproxy video` command line.

Requested by the owner on 4 Dec 2026, who chose this over a one-off script that would have used the stored sign-in outside the helper.

## Terms

- **Scene job**: a Seedance 2.5 quote or submission that names a duration, reference images or the draft flag.
- **Reference image**: an `https` URL the model reads for identity or layout. It is not a start frame.
- **Draft**: Krea's 480p draft of a job, billed at the 480p rate. It has no resolution choice.
- **Asset URL**: the URL Krea returns for an uploaded file.

## What changes

```
video schema MODEL krea                      Read the live tool list and the model's input schema (read-only)
video upload krea FILE                       Upload one local image, print its asset URL
video quote  seedance-2.5 krea --prompt "P" [--duration N] [--reference URL]... [--draft] [--resolution R]
video submit seedance-2.5 krea --max-units C --confirm-charge [--duration N] [--reference URL]... [--draft] [--resolution R] "P"
```

The helper request gains three optional fields on `quote` and `submit`: `durationSeconds` (a whole number, 4 to 30), `referenceImages` (one to four URLs) and `draft` (`true`). Two actions are new: `schema` and `upload`.

## What must stay unchanged

- A request with none of the new options produces the same helper request and the same `generate_video` input as today, byte for byte.
- The sign-in token stays inside the helper process (decision 0003). Nothing the helper or the command prints contains it.
- A submission still quotes first, checks the cap and the balance, and sends once. No retry on any outcome.
- Every other model on the Krea route stays five seconds, text only.
- The Harness plugin tools (`video_quote`, `video_submit`) and the chat picker are not touched: they still send the fixed clip and ask their own question.

## Non-goals

Rendering a draft at full quality (`draft_job_id`), reference videos and audios, start and end frames, scene jobs for other models, scene arguments in the Harness plugin, picker entries.

## Criteria

- **A1.** With no new option, existing behaviour is unchanged: the existing tests pass unedited.
- **A2.** A quote with duration 10, two references and draft sends exactly one preflight whose input is `{prompt, duration: 10, aspect_ratio: '16:9', reference_images: [u1, u2], draft: true}`, with no `resolution` key.
- **A3.** A submission sends that same input twice, once as preflight and once as the paid call; the cap and balance rule is the existing one.
- **A4.** These are refused with no `generate_video` call: a live schema without `reference_images` as an array of strings, without `draft` as a boolean, with `maxItems` below the count, or with duration bounds that exclude the request; a reference that is not `https`, carries credentials, is longer than 1024 characters, is repeated, or is the fifth; a duration that is not a whole number from 4 to 30; `draft` together with a resolution; any scene field on a model other than `seedance-2.5`.
- **A5.** An upload calls `get_upload_url` once, then posts the file as the multipart field `file` to the returned URL, only if that URL is `https` on `api.krea.ai`, without the sign-in token and without following a redirect. It returns the asset URL the upload answers with, when that is `https` without credentials on a `krea.ai` host. Both answers are read in the one shape the live server gave on 4 Dec 2026 (see below); any other shape is refused. Refused before any network call: a path that is not an absolute local path (on Windows a drive-letter path; a network share or a device path is not local), is not a regular file, does not end in `.png`, `.jpg`, `.jpeg` or `.webp`, or is larger than 20 MB. A file that changed after it was checked is not sent. An upload never calls `generate_video`.
- **A6.** `schema` calls only `tools/list`, `list_models` and `get_model_schema`, and prints tool names, the input schema of `get_upload_url` when the tool exists, and the model's input schema.
- **A7.** On the command line the new options are taken wherever they stand after the model, as `--resolution` is. A malformed option is refused without repeating its value. A scene option on another model is refused before the helper is started.
- **A8.** The full Node suite and `npm run check` pass.

## Riskiest assumption

That the live `get_upload_url` takes no required argument and returns one presigned URL on `api.krea.ai`, and that posting to it answers with `image_url`. Krea documents `image_url` for `POST /assets`, not for the presigned route. `schema` is built first so the live tool list is read before the upload is written; the first live upload is the proof. Uploading is free.

**What the live server did, 4 Dec 2026.** Half of the assumption was wrong in form, and the first upload was refused by the helper's own checks, as intended:

- `get_upload_url` has one optional input (`llm_model`) and no required one. Its result is a single text item that is the URL and nothing else, `https://api.krea.ai/assets/presigned?…`, with no structured content.
- The upload answers with status 200, no content type, and a body that is the asset URL as plain text, on `app-uploads.krea.ai`. It is not the JSON object documented for `POST /assets`.

The helper reads exactly these two shapes. The shapes were learned by a temporary diagnostic inside the helper process that reported only field names, types and masked URLs; it was removed and is not part of the change.

## Rejected alternatives and known risks

- A one-off script holding the stored sign-in: fastest, and it takes the token out of the helper (0003).
- A Krea API key: no change here, but it bills the separate API balance, not the workspace units.
- Extending the Harness plugin in the same change: its approval question would have to show the references and the duration; that is its own design.
- Risk: an upload sends a local file to the signed-in workspace. Mitigation: one explicit absolute path, image types only, a size limit, and the file goes only to `api.krea.ai`.
- Risk: a reference URL may be any `https` host, which Krea then fetches. Accepted: the caller names it, as they name the prompt.
- Risk: Krea's draft is quoted and billed at the 480p rate; the helper relies on Krea's preflight for the amount, as it does for every job.
