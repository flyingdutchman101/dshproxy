# Plan: Antigravity CLI first run

Depends on approval of [spec.md](spec.md). Mode: slices in order, inline; one independent review at the end, plus a review of slice 3 on its own (consent handling).

| id | Slice | Depends on | Files | Red → green at | Verify |
|---|---|---|---|---|---|
| 0 | **Find out, do not guess.** (a) Show the current consent dialog once with the owner watching and record whether it is in front and when it disappears. (b) Against the real CLI, call ACP `authenticate` with `oauth-personal`: does a browser open, what returns, how long may it wait. (c) Run `agy acp --login`. (b) and (c) need the owner signed out once, about two minutes. | approval to sign out | none (notes in ledger) | — | written observations |
| 1 | `agy setup` reports a named stage; lapsed, declined and cancelled are different | — | `src/antigravity-cli/{setup,desktop}.js`, `src/cli.js`, `test/antigravity-cli-{setup,desktop}.test.js` | fake platform returns each outcome; JSON carries `stage` | `node --test test/antigravity-cli*.test.js` |
| 2 | One consent for the whole flow; no self-dismissal; brought to front | 0a, 1 | `src/antigravity-cli/{setup,setup-platform}.js`, tests | one prompt for install + sign-in + connect; no `giving up after` | same |
| 3 | Desktop apps ask in their own window and hand the answer to the helper privately | decision 2, 2 | `app-macos/Sources/DSHProxyApp/{AntigravityCLIControls,Sheets,AppStore}.swift`, `DSHProxyKit/AntigravityCLIStatus.swift`, `KitChecks/main.swift`, `app/DSHProxyApp.cs`, `src/antigravity-cli/desktop.js` | KitChecks: consent shown once, decline sends nothing; helper refuses a flag or env approval | `swift run --package-path app-macos KitChecks`; Windows by CI |
| 4 | Browser sign-in through ACP, terminal fallback | 0b, 0c, 1 | `src/antigravity-cli/{client,provider,setup}.js`, `test/antigravity-cli-client.test.js` | fake agent answers -32000 then accepts `authenticate`; cancel stops waiting | `node --test test/antigravity-cli*.test.js` |
| 5 | Readiness test message; `verification-needed` and other refusals named | decision 3, 4 | `src/antigravity-cli/{setup,provider}.js`, `integrations/dsh-video/lib/antigravity-picker.js`, tests | fake agent replies with the verification notice | both suites |
| 6 | Offer directly after an Antigravity account connects; stage sentences and one button each | 1, 3 | the Swift and C# files above | KitChecks for every stage; never offered at startup or when enabled | KitChecks; `app-macos/build.sh` |
| 7 | Plugin and Harness-restart check as the last stage | 1 | `src/antigravity-cli/desktop.js`, `src/cli.js` (reuse `dsh bundle status`), tests | bundle missing → `plugin-missing` | `node --test` |
| 8 | `/antigravity-setup` without the Ask policy | 2 | `integrations/dsh-video/lib/antigravity-setup.js`, its tests and README | command succeeds with policy "never"; still refused in plan mode, restricted sandbox, child session, SDK session | `node --test` in `integrations/dsh-video` |
| 9 | Rehearsal on this Mac from signed-out, CLI-less state (A7); decision record 0013; READMEs | all | docs | — | owner walks through once |

## Risks

- Slice 0 may show that `authenticate` cannot be driven as documented. Then slice 4 becomes "`agy acp --login` in a terminal, with DSHProxy waiting for it to exit", which still removes the 180 s limit.
- Whether the CLI reports "Verification Required" in a structured way is unknown, and it cannot be reproduced now that the account is verified. Slice 5 may have to recognise Google's wording, which can change.
- Windows cannot be run here. Its dialog, sign-in and installer paths stay unverified until someone runs them on Windows.
- Slice 3 and slice 8 each remove a protection added in 0011. Both need a cross-family review before publishing, like 0012.
