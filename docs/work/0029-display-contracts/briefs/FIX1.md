# Brief: R3-FIX1 — close the review findings

You are the implementer for one fix round. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## Objective
The findings below, from two reviews of branch `r3-contracts`, are closed, and `test/structure-contracts.test.js` (which the lead has just tightened) passes.

## Read first
- Spec: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r3-contracts/docs/work/0029-display-contracts/spec.md` (V1–V5 and nothing else; rules; compatibility). Ledger rulings: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r3-contracts/docs/work/0029-display-contracts/ledger.md`.
- Worktree: `/Users/monkey/Projects/dshproxy/.agents/worktrees/r3-contracts` (branch `r3-contracts`, current HEAD). Work only there: pass that directory as the working directory of every command and use absolute paths under it. The session's default working directory is another checkout that you must not touch.

## Findings
- **F1 (Windows limits stay uncoloured).** `app/DSHProxyApp.cs` about L2369–2383 (`ShowDisplay`) clears `accountsKey` but does not redraw the limit cards. When limits arrive before the first status with `display` (the fast check runs `LoadLimits` before `RefreshStatus`, about L2127), every bar, reset line and the header's "lowest" text stays uncoloured until the next 60 s tick. Expected: when the contract arrives or changes, the limit cards are drawn again from the last limits answer.
- **F2 (Windows voice list differs from macOS).** `app/DisplayContract.cs` about L202–221 ignores `supported`, accepts any operation that passes `IsName`, and refuses the whole list over one bad entry. Expected: exactly the rule of `app-macos/Sources/DSHProxyKit/VoiceRequest.swift` about L21–31: a model that is not supported, or whose operation the app cannot send, is left out; one bad entry is skipped, not fatal. Extend `test/p3-windows-contract.test.js` (new in this release, so its lines may change) with a list holding an unsupported model, an unknown operation and one malformed entry.
- **F3 (Windows Voice page loads nothing).** `app/DSHProxyApp.cs` about L3602–3603: if the Voice panel becomes visible before the form has a handle (the window opened straight on that section), `listed` stays false and no later event loads it. Expected: the list loads once the handle exists (for example on `HandleCreated`, or by checking again when the form is shown).
- **F4 (medical hint keyed differently).** Windows matches `_medical`, macOS matches `medical`. Expected: both show the hint for a model whose ID has `medical` as one of its underscore-separated parts (`scribe_v2_medical` yes, `…_nonmedical` no), each with a check (`test/p3-windows-contract.test.js`; KitChecks).
- **F5 (Node: one odd route breaks status).** `src/video/catalog.js` about L254: `routeInfo()` throws when a route's entries mix units, and `display.build()` runs inside `status --json`, so one catalog edit would make both apps show "Status unavailable". Expected: such a route's unit is `unknown`; add a Node test in a new file `test/p3-fix-*.test.js`.
- **F6 (macOS Krea row keeps its own labels).** `app-macos/Sources/DSHProxyApp/VideoPages.swift` still writes "Krea workspace" and "workspace compute units"; take them from `display.video.routeInfo.krea` and `display.units` like every other route, with today's raw-key fallback when there is no contract. (The tightened structural test reports exactly these two.)
- **F7 (macOS sample data).** `app-macos/Sources/DSHProxyApp/Render.swift` (about L147–153) has a sample status without `display`, so the rendered API catalog shows raw keys. Give the sample status a `display` taken from `test/fixtures/display-contract.json` (a trimmed copy is fine; `Render.swift` is outside the structural test).
- Accepted and left: with no contract at all (first paint, preview, an older checkout) the Windows preset buttons are absent, limit bars uncoloured, macOS logos absent in the API catalog. Do not add defaults for these.

## Files you own
`app/DSHProxyApp.cs`, `app/DisplayContract.cs`, everything under `app-macos/Sources/`, `src/video/catalog.js`, `test/p3-windows-contract.test.js`, new files `test/p3-fix-*.test.js`.

## Verify
1. `node --test test/structure-contracts.test.js test/p3-*.test.js test/windows-*.test.js test/video-entry-settings.test.js test/video-catalog.test.js test/cli.test.js` → fail 0 (the win32-only tests return early here).
2. `swift run --package-path app-macos KitChecks` → all pass; `bash app-macos/build.sh` builds (inside this worktree only).
3. `node scripts/check.js` → `… files OK`; `node --test > /tmp/r3fix-suite.log 2>&1; grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/r3fix-suite.log` → fail 0.
For F2, F4 and F5 run the new checks before the change and record what fails. The C# cannot be compiled here: desk-check against C# 5 / .NET Framework 4.8 and the style of the file.

## Rules you would not otherwise know
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417` with data in `~/.dshproxy`, served by the app installed at `/Users/monkey/Projects/dshproxy`; this session depends on both. Never stop, restart, configure or call the gateway; never quit, open or replace that app; never read or write `~/.dshproxy` or `~/.dsh`.**
- Existing tests are frozen except files new in this release; no added test line may skip tests or mention `process.exit` / `process.exitCode`. Do not edit `test/structure-contracts.test.js` or the fixtures.
- Do not commit, stash, switch branches or push. No subagents, goals, installs or configuration changes. Keep each file's style.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/r3-contracts/docs/work/0029-display-contracts/reports/FIX1.md`, then reply in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: <check> failed with <message> before the change
Concerns: <one line each, or none>
Report: <path>
```
