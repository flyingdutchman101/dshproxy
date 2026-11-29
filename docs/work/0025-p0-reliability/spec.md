# P0 reliability and paid-call safety fixes

Base revision: `8692246` (`main`, v0.1.1). Branch: `p0-reliability`.

## Goal

Fix the defects a code audit of 29 Nov 2026 listed as P0 (items 1–4). The audit read the code; it reproduced nothing. Every item below is therefore a **claim**, not a fact.

## Rule for every criterion (R1)

A criterion is closed in one of two ways, and the report says which:

- **Fixed:** a regression test at a public seam (HTTP, the control route, the CLI, an exported function another module calls) fails on `8692246` for the stated behavioral reason, and passes after the smallest fix at the root cause.
- **Not a defect:** written evidence that the claim is wrong or the behavior is intended (the code path, a spec in `docs/work/`, or an ADR in `docs/decisions/`), and no code change. A characterization test is welcome, not required.

A fix nobody saw fail does not close a criterion.

## Non-goals and what must stay unchanged

- No P1–P3 work: no shared persistence layer, no module splits, no catalog contracts, no renames.
- No new features, options or settings. No dependency changes.
- Storage formats (`settings.json`, picker stores, `backend.lock.json`) and the CLI/control JSON shapes stay as they are, except where the defect is the shape.
- A forced model still never fails over; lanes, presets and `lane-auto` spreading behave as on `8692246`.
- No request to any provider, no paid call, no real account, no real `~/.dshproxy`, no contact with the gateway running on this machine.

## Riskiest assumption

That the claims are real defects with a root cause small enough for a minimal fix. The hardest case is A2.1 (gateway stream leak): it needs an upstream that sends more than 64 KB and then stalls, and a client that leaves mid-read, reproduced through the HTTP seam. It runs in the first wave.

## S1 — Daemon model cache, stale settings, lane save

Files: `src/daemon.js`, `src/settings.js`.

- **A1.1** A model of a custom OpenAI-compatible endpoint (settings `custom`) is still offered, and still serves on a lane, after the daemon's model cache has refreshed; `POST lanes/set` accepts it. *Claim: the `offeredModels()` calls in `daemon.js` (about L126–150 and L417) omit `state.custom`, so custom models vanish after `ACCOUNT_CACHE_MS`.*
- **A1.2** After the daemon re-reads or saves settings, routing uses the current values, and a Harness sync applies the current lanes. *Claim: `const { settings } = state` (about L94) drifts from `state.settings` after `syncNow()` (about L201), and `syncNow()` omits `lanes` in `profile.apply()` (about L209).*
- **A1.3** `POST lanes/set` never answers `ok` for a lane that the saved settings will not hold exactly as sent. A name or ladder that `settings.js` would drop or shorten is refused with one sentence. The limits `settings.js` enforces stay (storage format unchanged). *Claim: `daemon.js` (about L408) accepts 32-character names and more than 8 rungs; `settings.js` (about L92–94) silently drops such a name and cuts the ladder to 8.*

## S2 — Gateway stream leaks, tracing, failure dump, control answers

Files: `src/gateway/server.js`, `src/control.js`.

- **A2.1** When a client disconnects, or a request moves to another rung or retries, while an upstream error body is being read (including a body over 64 KB that then stalls), nothing stays counted as in flight and no upstream response stays open: the gateway's in-flight count returns to 0 and the busy count of the rung is released. *Claim: `readSmall()` (about L45–62) has no `close` listener, and paused upstream responses are neither drained nor destroyed on failover, retry or client disconnect (about L402–453).*
- **A2.2** The request trace counts as image data only the base64 payload of `data:` URLs. Ordinary text after a data URL is not counted. The body is not converted to a string more than once per request. *Claim: `describeRequest()` (about L85–100) decodes the body repeatedly and sums all text after `;base64,`.*
- **A2.3** The failure dump is written with owner-only permissions, does not follow a file or symlink already at its path, and does not block the request on a synchronous write. A dump that cannot be written is ignored. *Claim: `dumpFailure()` (about L304–309) writes synchronously to a fixed name in the temporary folder.* If the path must change, keep it in `os.tmpdir()`; `daemon.js` is not yours.
- **A2.4** Answering a control call whose caller has gone (for example `POST stop`) neither throws nor writes to a destroyed response. *Claim: `send()` in `control.js` (about L57–61) writes headers without checking `res.destroyed || res.headersSent`.*

## S3 — Paid-call safety, pickers, Auto table

Files: `integrations/dsh-video/lib/bridge.js`, `integrations/dsh-video/lib/tools.js`, `integrations/dsh-video/lib/auto-native.js`, `src/provider-picker/voice.js`, `src/provider-picker/index.js`, `src/video/command.js`, `src/video/picker/flow.js`, `src/video/picker/entries.js`.

Read the specs that set the paid-call rules first (`docs/work/0003-video-routing`, `0017-elevenlabs`, `0018-foreplay`, `0019-provider-picker`). They define the words for outcomes (for example "unknown") and the rule that one paid request is sent once and never retried. Keep them.

- **A3.1** Once a paid request may have been sent (`commit: true`), a timeout in `bridge.js` does not kill the child, and the result says the outcome is unknown, in the existing vocabulary. *Claim: `bridge.js` (about L86–96) kills the child on timeout even then.*
- **A3.2** In the voice picker: (a) whether an entry may run (`allowed()`, `exposed()`) is decided, and awaited, before anything is spent; (b) after the paid request is sent the child is not killed, and audio that was paid for is never deleted because of a later check; (c) the text quoted and the text confirmed are compared in the same normalised form: the quoted text is accepted, a different text is refused. *Claim: `voice.js` kills paid children (about L46–50), checks `!allowed()` after spend and deletes the MP3 (about L112), hashes raw text on one side and `normalise()` text on the other (about L89–91, L120), and calls `exposed()` without `await` (about L85; also `provider-picker/index.js` about L59).*
- **A3.3** `dshproxy video quote kling-v3-standard` answers with a quote or a one-sentence refusal, never a crash; the `video_quote` tool accepts each catalog model's own resolution values. *Claim: `video/command.js` (about L132) calls `workspaceClip(model)` unconditionally; `tools.js` (about L58–79) rejects `resolution: 'standard'`.*
- **A3.4** A signed output URL is accepted up to the length the transport allows (8,192 characters). *Claim: `flow.js` (about L178–188) refuses URLs over 2,048.*
- **A3.5** The models the native Auto transport accepts are exactly the OpenAI models the Auto ladders in `auto-routing.cjs` can choose. *Claim: `auto-native.js` (about L11) allows `gpt-6.1-terra`, which no ladder names, and refuses `gpt-6.2-sol`, which the builder ladder names.* Do not edit `auto-routing.cjs`.
- **A3.6** A Foreplay call refused before anything is sent (`FOREPLAY_DISABLED`) is reported as that refusal, with no wording that credits may have been used. *Claim: the code is missing from `CODES` in `bridge.js` (about L9–13).*
- **A3.7** An unreadable `voice-picker/enabled.json` removes the voice entries only. Video entries stay, and `dsh apply` succeeds. *Claim: `entries.js` (about L71–79) lets the error through.*

## S4 — Backend supervision, CLI login, ACP close

Files: `src/backend/trial.js`, `src/backend/supervisor.js`, `src/backend/install.js`, `src/cli.js`, `src/antigravity-cli/provider.js`.

- **A4.1** A backend trial has fully stopped its trial process before it reports its result. *Claim: `trial.js` (about L109–112) does not await `supervisor.stop()`.*
- **A4.2** A backend that cannot be spawned is reported at once, not after the 30-second readiness wait; a backend that ignores the stop signal is killed after a bounded wait. *Claim: `supervisor.js` (about L125–189).*
- **A4.3** A backend download from a server that stops answering fails within a bounded time with one sentence. *Claim: `install.js` (about L31–35) calls `fetch` with no timeout.*
- **A4.4** `dshproxy login <provider>` does not remove the management key or the custom endpoints from a `backend-config.yaml` that a running gateway uses. *Claim: `cli.js` (about L591) rewrites the file without them.*
- **A4.5** When an Antigravity CLI turn returns, its ACP process has closed. *Claim: `provider.js` (about L131) calls `agent?.close()` without awaiting it.*

## S5 — Windows desktop host

Files: `app/DSHProxyApp.cs` (only `Cli.Quote` and `GatewayControl.Call`), `app/AcpGuardian.cs`, and for A5.4 the lane-name check in `app/WindowsLaneEditor.cs` and `app-macos/Sources/DSHProxyApp/LaneEditor.swift`.

These can be compiled and run only on Windows. Red and green come from the Windows jobs of CI, which needs the user's approval to push.

- **A5.1** `Cli.Quote` produces an argument that the child receives unchanged when it ends in a backslash or holds a backslash before a quote (the `CommandLineToArgvW` rules). *Claim: about L319–323.*
- **A5.2** `GatewayControl.Call` reaches the loopback gateway without the system proxy (`request.Proxy = null`). *Claim: about L446–480.*
- **A5.3** `AcpGuardian` exits with its child's exit code. *Claim: `AcpGuardian.cs` (about L26–41) always returns 0.*

- **A5.4** (added after S1) Both lane editors accept exactly the lane names the gateway saves: at most 31 characters (`settings.js` `LANE_NAME`), and say so. *Found by S1: the editors allow and announce 32; the gateway now refuses 32.*

## Rejected alternatives

- Fixing by refactor (shared runner, shared store): that is P1; a P0 fix must stay reviewable line by line.
- Trusting the audit and fixing without a red test: rejected by R1; an audit claim about paid-call behavior may describe an intended rule.
