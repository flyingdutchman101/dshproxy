# R2 — Shared picker primitives

Second release of the P1–P3 program (roadmap item P1-6). Base: `main`. Branch: `r2-pickers`. This is the paid-call code (ElevenLabs voice, Krea and Yotta video, Foreplay research).

## Goal

The mechanics the paid-call code repeats are written once: how a child process gets its environment, how its output is bounded and how it settles once; and the write-once record file. Three defects a scout found beside them are fixed. Everything about quotes, single-use claims, cancellation, "nothing sent" against "outcome unknown", and never retrying a paid request stays exactly as it is.

A scout read the code and the specs first (30 Nov); its findings are in [ledger.md](ledger.md). It rejected most of the audit's "unify N things" for this release; the reasons are under "Non-goals".

## Rules

- **R1 (defects)**: closed by a test at a public seam that fails on the base for the stated reason and passes after the smallest fix, or by written evidence that it is not a defect.
- **R2 (moves)**: after a move, the bytes on disk, the file names, every sentence shown to the user, the environment each child gets, each timeout and each kill rule are the same as before. Where the runners differ today, each keeps its own values as data.
- **Existing tests are frozen** (gate): additions only.
- No provider request, no paid call, no real account in any test.

## The invariants that must survive (each is pinned by an existing test or a decision)

1. One paid request per quote, across requests, processes and restarts (decision 0005; `video-picker-once`, `foreplay-picker-flow`, `provider-voice-picker`).
2. A "no" spends the quote. A check that fails before the claim leaves the quote open.
3. Claim first, then send; no failure or cancel releases the claim.
4. No await between the last read of the switch, the cancel flag and the expiry and the start of the paid call. (Voice awaits the exposure answer after its claim, and that is pinned too.)
5. Never retried, never another route (decisions 0002, 0003).
6. "Not sent" only for a closed list of sentences and codes; everything else is unknown. A timeout after the send is unknown.
7. Video picker: a submit child is never timed out or killed, and a client that leaves after the claim does not stop the order. Plugin bridge: cancel after hand-over leaves the child running, timeout stops it, both read unknown. Voice: abort kills the child, leaves no audio and keeps the claim. These are three different rules, each intended (0025 rulings).
8. The child writes its outcome once, with the claim's nonce, before it prints. The journal is append-only and decides the ceiling in journal order. No purchase decision is kept in memory.
9. The gateway holds no key; a child's environment is a fixed list; `src/video` never loads the Krea helper.
10. Fixed sentences are asserted word for word.

## Criteria

- **P0 (pins, tests only).** Before anything moves, tests that pass on the base pin what has no test today: for `runPaid` in `src/provider-picker/foreplay-child.js` and `invoke` in `src/video/workspace.js` the environment names, the timeout, the kill and the output cap; the environment names `run()` in `src/provider-picker/voice.js` gives its child, and its 150 s; the exact names and bytes of the quote, claim and outcome files of the three stores; the bytes of `video-keys.json` and `foreplay-key.json`.
- **P1 (structure).** `test/structure-pickers.test.js` passes: under `src/video`, `src/provider-picker`, `src/research` and `src/voice` only `src/video/picker/paid-process.js` mentions `child_process`. Today: `src/video/picker/child.js`, `src/video/workspace.js`, `src/provider-picker/foreplay-child.js`, `src/provider-picker/voice.js` (twice: the fork, and the Windows permission call through PowerShell).
- **P2 (process mechanics).** `src/video/picker/paid-process.js` offers: the environment copy as one function that takes each runner's list of names and its own test for a value (today: non-empty string, truthy, or any string; they stay different); settle-once with bounded output collection for the runners that talk over stdio, with the timeout, the kill signal and whether the child is left to finish as each caller's parameters; the fork with a ready handshake that voice uses; the Windows permission call. It must not contain the text `krea-helper` (`video-command.test.js` about L381).
- **P3 (write-once file).** The outcome file written by `src/video/picker/store.js`, `child.js` and `ops.js` (exclusive create, one JSON line, flushed) is written by one helper; the three call conventions stay (false on an existing file, throw, swallow).
- **D1 (defect).** On macOS with `DSHPROXY_KEYCHAIN` set, a Foreplay request confirmed in the picker reaches its key. *Scout: `foreplay-child.js` L17 passes PATH, HOME, USERPROFILE, SYSTEMROOT, LOCALAPPDATA, FOREPLAY_API_KEY and not DSHPROXY_KEYCHAIN; the other four runners pass it. The child then asks the login Keychain, fails, and the user reads "credits may have been consumed" with the quote spent, although nothing was sent.*
- **D2 (defect).** A Foreplay quote that has not expired is never removed to make room, and neither is the record of a request that was used. When 100 are live, a new prompt is refused with one sentence and nothing is written. *Scout: `provider-picker/index.js` L41–46 evicts the soonest-expiring live records with their markers at 100, open quotes and used ones alike; the user's own "yes" can then answer "No matching Foreplay request", and with two processes on one folder a used request could be claimed again.*
- **D3 (defect).** A Foreplay query the request itself would refuse is refused when it is quoted, not after the claim. *Scout: `provider-picker/index.js` L101 accepts a query with a TAB or a line break and writes a quote; after "yes" `research/command.js` L96 refuses it in the child, and the user reads "credits may have been consumed" with the quote spent.* The picker uses the same rule as the command; a query the command accepts is still accepted.

## Non-goals (ruled; reasons in the ledger)

- One store for the three pickers; one kill-and-timeout rule; one validator per kind of input; one key store. Each would change bytes on disk, sentences, or what is refused.
- The plugin's bridge (`integrations/dsh-video/lib/bridge.js`): another package, ESM, runs in the Harness host.
- The launchers in `src/keywrap-darwin.js`, `src/secrets.js` and `src/krea-helper/oauth.js`.
- The journal scans on the request path: a cache would break "no purchase decision in memory".
- Known and left, recorded only: a link with parentheses is passed by the transport and dropped by the child (the refusal is the Markdown-safety rule); the claim markers of Foreplay and voice are not flushed; the Foreplay clean-up timer is never disposed (it is unref'd).

## Riskiest assumption

That the process mechanics can be shared without changing a single child's environment, timeout or kill rule. Hardest case: `src/video/picker/child.js` (the route-dependent key names, the submit child that is never killed and is left to finish). Slice S1 moves it first, after the pins of P0.
