# A sheet the person opened is not closed by a task

Fixes the one macOS defect left open by R6 (`docs/work/0032-desktop-split/reports/S3.md`, "A separate defect, not D5"): the Apply-to-DeepSeek-Harness task writes `store.sheet` at each of its steps without checking what is on screen. If the person opens **Add account…** from the menu bar while "Writing the routes…" or "Installing the video tools…" is up, the task's next step replaces or closes that sheet (`AppStore+Chat.swift` L311–345, `answer()` L357–360).

## The rule

One tiny model in `DSHProxyKit`, `SheetFlow`, decides who may show and clear a sheet:

- the **task** may show or clear only when no sheet is up or the task itself showed the one that is up;
- the **person** (a menu bar item, a page button) may always show; their sheet is theirs;
- a **decision** (the checklist, the wait) may show when nothing is up or when the task or another decision showed what is up.

A sheet a step could not show is not an error: the step goes on, the log keeps the record, and the person's sheet stays. `KitChecks` proves the rules; the app uses the model for the Apply task, the two decisions and the dismissal.

## Non-goals

Every other sheet site keeps assigning `sheet` directly (keys, lanes, reset, route, output); the model covers only the flow that can overlap with the person's own sheet. No visual change; no new sheet.

## Criteria

- **S1.** `SheetFlow` in `DSHProxyKit` with KitChecks checks, red first against the old behaviour: a task step cannot replace a sheet the person opened; it can replace its own; once the person's sheet is closed the task may show again; a decision's answer clears only the decision's sheet.
- **S2.** `AppStore` uses it for the Apply task, `decide`/`answer` and `onDismiss`, and the app builds (`bash app-macos/build.sh`).
- **S3.** No existing KitChecks check is weakened; all 53 still pass, plus the new ones.
