# Ledger: Antigravity CLI first run

State on 29 Nov 2026: helper, Harness plugin and documents done and tested; desktop apps in progress; nothing committed or pushed. Base revision `01dd4dc`, with the uncommitted work of 0021 underneath.

## Rulings

- Ruling: sign-in is driven through ACP `authenticate` (`oauth-personal`), with the CLI's terminal sign-in as fallback only when the method is not offered — because the real CLI 1.5.19 does exactly what Google documents — cost if wrong: an older CLI takes the slower terminal path, which still works.
- Ruling: a failed or cancelled browser sign-in does not fall back to the terminal — because the person already chose the browser and a second window would repeat the confusion of the first run — cost if wrong: one more click on "Try again".
- Ruling: the models are not enabled when Google's reply is a verification notice, but are enabled for any other unexpected reply (`test-failed`) — because only verification is known to block every request — cost if wrong: a model is offered that cannot answer; the chat then shows Google's words.
- Ruling: no `harness-restart-needed` stage and no `sign-in-cancelled` stage — because neither can be told apart from outside (see spec point 6; a cancelled setup is a killed helper) — cost if wrong: a slightly less specific sentence.
- Ruling: the in-app answer is the plan's digest on standard input, not a flag — because acceptance criterion A8 forbids flags and environment variables, and the digest binds the answer to what was shown — cost if wrong: none known; an imitating program is the accepted exposure (decision 0013).
- Ruling: `readPipedAnswer` treats a pipe that stays silent for 500 ms as "no answer" — because a caller that leaves standard input open must not hang setup forever — cost if wrong: an app slower than 500 ms to write its answer gets the system dialog instead; both apps write immediately.

## Evidence

Spike, real CLI 1.5.19, isolated profile (`HOME` in a temp folder; the owner's login not touched, `open` replaced by a recorder so no browser tab appeared):

- Isolated profile is signed out: `agy models` → "Please sign in". Real profile unaffected afterwards.
- `initialize` advertises `oauth-personal, oauth-business, gemini-api-key, agent-platform`.
- `session/new` signed out → `{"code":-32000,"message":"Authentication required"}`.
- `authenticate {methodId:"oauth-personal"}` → the CLI runs `open https://accounts.google.com/o/oauth2/auth…` and the request stays pending; closing the pipe → `{"code":-32800,"message":"Sign-in was cancelled."}`, exit 0.
- New helper, same isolation: `agy plan` → `install:null` plus a digest; `agy setup --progress` with that digest on stdin → `{"progress":"checking"}`, `{"progress":"signing-in"}`, and the same Google page requested; stopped by hand after 14 s, no process left behind. A wrong digest → `stage:"changed"`, no dialog.

Tests (all written before the code they cover; the client sign-in tests hung rather than failed before the code existed, since they wait for a sign-in request that was never sent):

- `node --test test/antigravity-cli*.test.js`: 121 pass (client 61, setup 26, platform 14, desktop 18, state 2).
- Coordinator mutation check, 5 mutants: 4 killed at once; "any failure during sign-in falls back to the terminal" survived, a missing assertion was added, then killed.
- `node --test` in `integrations/dsh-video`: 130 pass.
- `node --test` at the root: 1,277 tests, 1,268 pass, 9 skipped. `node scripts/check.js`: 168 files OK.

## Found while this work was in progress: long turns were cut off

At 00:42 the owner asked a CLI model for a large swarm analysis. The turn failed after 301 s with "did not complete the requested turn. Check its local connection". Google's log (`acp-server-20261129_004206-*.log`) shows subagents running and being killed at 00:47:08, "manager is shutting down": the client's fixed `TURN_MS` of five minutes had ended a working turn. Fix: an unattended turn has no total length; it ends after 30 minutes without any message from the CLI, and its inbound and request limits were raised to 4 GiB and 100,000. A failed turn now says which reason it was (silent, limit, stopped early, no longer allowed). Three client tests were red first on "ACP session/prompt timed out", then green; six plugin tests for the reason sentences likewise. CLI tests 124 pass, bundle 136 pass. Needs a Harness restart to load. Not seen live: a turn longer than five minutes after the fix.

## Acceptance criteria

| | State |
|---|---|
| A1 first run without terminal or second attempt | helper path shown up to Google's sign-in page with the real CLI; completing sign-in and the app UI not yet seen |
| A2 decline leaves everything untouched | tested (helper, plugin) |
| A3 unanswered consent stays | by construction (no timeout in the dialog command or its runner); not watched for 10 minutes |
| A4 unverified account → `verification-needed`, not enabled | tested with scripted CLI; cannot be reproduced live (account now verified) |
| A5 every stage produced by a test | helper: yes; apps: pending |
| A6 `/antigravity-setup` with approvals off | tested |
| A7 rehearsal from signed-out, CLI-less state | **needs the owner** (sign out once) |
| A8 no flag, env or chat answer is consent | tested (`--yes`, `--consent`, extra arguments rejected; chat answer cannot authorize) |

## Open

- macOS and Windows app slices (in progress; Windows cannot be compiled or run here).
- Independent review of the whole change.
- A7 with the owner.
- The 85-second dialogs of the first run were never proven to be "not seen"; the new in-app consent avoids the question rather than answering it.

## Research and the long-turn behaviour (29 Nov 2026, after "Investigate")

Primary sources: [ACP v1 prompt-turn](https://agentclientprotocol.com/protocol/v1/prompt-turn), [tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls), [subagents](https://agentclientprotocol.com/protocol/v1/subagents), [plan](https://agentclientprotocol.com/protocol/v1/agent-plan), [Google ACP guide](https://antigravity.google/docs/ide/extensions/acp/), [headless](https://antigravity.google/docs/cli/headless/), [swarm](https://antigravity.google/docs/swarm/), [changelog](https://antigravity.google/docs/changelog/), plus the installed Harness packages (`dsh-llm`, `dsh-agent-loop`, `dsh-llm-retry`, `dsh-client-ui-chat`).

Findings that changed the design:
- ACP v1 has no ping, heartbeat or keep-alive in either direction, and no maximum turn length. Progress updates while a tool runs are optional ("the Agent MAY send additional updates").
- Subagent progress is an optional ACP capability (`clientCapabilities.subagents`). Asked for it, Google's CLI 1.5.19 sends no `subagent_update`, `plan` or `notice`: subagent work appears inline as ordinary tool calls on the parent session (verified live: two subagents, both commands visible, one session id). So "silence" cannot be disambiguated by subagent state.
- Google documents no ACP turn limit; swarm work is "minutes to hours". Its changelog (1.5.15) says an ACP turn now stays open across background wake-ups. Headless mode has no time limit by default.
- Harness imposes no timeout on a plugin adapter (no idle watchdog outside the built-in adapters); a silent adapter is aborted only by the turn signal. Its stream protocol has a `reasoning` block that the UI shows live and collapsed while running, is persisted, and is later sent back to other models. An adapter that emits chunks and then finishes with an error is re-run only if its retry policy allows it (ours is `maxRetries: 0`).

Changes: activity (`agent_thought_chunk`, tool start/finish) is reported through `onActivity` and rendered as a reasoning block beside the answer, sanitised and capped at 200 kB; the fixed-silence limit became tool-aware (60 minutes with a tool running, 15 without); the failure sentences name the reason. Live checks: a 50-second tool streamed three thoughts plus start/finish and completed in 60 s; earlier runs measured 28–43 s of silence per running command.

Tests: client 68, bundle 138, repo 1,283 pass / 9 skipped, `check.js` 168 files OK. Red-first for every new behaviour. Needs a Harness restart to load. Not verified live: reasoning blocks rendering in the Harness UI, and a multi-hour swarm.
