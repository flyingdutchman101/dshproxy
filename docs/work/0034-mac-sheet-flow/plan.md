# Plan

| Slice | Files | Proof |
|---|---|---|
| S1 | `app-macos/Sources/DSHProxyKit/SheetFlow.swift` (new), `app-macos/Sources/KitChecks/*` | KitChecks: new checks fail with the old logic (a stand-in without the model), pass with it |
| S2 | (done inside S1: the brief asked for the wiring and the build) `AppStore+Chat.swift`, `AppStore.swift`, `RootView.swift` | `bash app-macos/build.sh`, full Node suite |
