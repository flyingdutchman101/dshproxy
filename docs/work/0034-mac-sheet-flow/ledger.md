# Ledger: a sheet the person opened is not closed by a task

## Completion contract

- **Outcome**: on `main`, the Apply-to-Harness task cannot replace or close a sheet the person opened, a decision clears only its own sheet, `SheetFlow` in `DSHProxyKit` carries the rule, and KitChecks proves it; the macOS-only flaky keychain test no longer depends on machine load.
- **Evidence**: `swift run --package-path app-macos KitChecks` passes with the new checks (red first against the old rule); `bash app-macos/build.sh` builds; the full Node suite is green; all 7 CI jobs green on the PR head and on `main`.
- **Scope**: `app-macos/Sources/DSHProxyKit/SheetFlow.swift` (new), the three overlapping sheet sites in `AppStore+Chat.swift`, `RootView.swift`'s `onDismiss`, KitChecks; `test/keywrap-darwin.test.js`'s elapsed-time bound. Unchanged: every other sheet site, what the person sees other than the fixed race.
- **Stop and report**: a rule that would suppress a sheet the Apply flow needs; a visible change beyond the race.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Spec and brief | done | [spec.md](spec.md), [plan.md](plan.md), [briefs/S1.md](briefs/S1.md) |
| S1 (module + checks, red first) | done | the same five checks ran first against the old rule (one optional id, no owner) and failed on the defect itself (`expected "add", got "harness-wait"`, `got nil`, `got "apply-busy"`); with `SheetFlow` they pass. Lead reran: 58/58 KitChecks; making the rule permissive again turns 3 of the 5 red, so they have teeth |
| S2 (app wiring, build) | done in S1 (the brief asked for it there) | `applyToHarness`, `decide`, `answer`, `sheetClosed` in `RootView`; lead reran `bash app-macos/build.sh` → ad hoc signed, passes; full Node suite 1755 tests, 0 failing |
| Keychain test robustness | done | the 3-second elapsed bound was the flake: 8 clean runs and 3 under eight busy loops pass; the one-second limit itself is still asserted through the expected sentence |
| Reviews | done; findings closed in FIX1: a refused sheet is now logged (it could drop the Apply result with no record), the checklist's refusal says nothing was written, the skip line no longer claims a reason it cannot know, the keychain bound is 9 s (below the 10 s default an uncut call would take, so an uncut call still fails), and a sixth check gives `handToTask` teeth (mutation: 1 of 6 red) |
| KitChecks count | 59 (was 53) | the lead added the sixth check after the review |
| PR, CI, merge | pending | |

## Rulings

- **Human approval (30 Nov 15:52):** the two macOS items (the sheet race and the flaky keychain test) are done now; this includes changing the one assertion line in `test/keywrap-darwin.test.js`, which R1's ledger recorded as load-sensitive.
- Ruling: only the flow that can overlap with the person's own sheet (Apply, its two decisions, the dismissal) uses `SheetFlow`; the other sheet sites stay as they are — smallest change that closes the reported race.
