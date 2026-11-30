# Plan

| Slice | Files | Proof |
|---|---|---|
| S1 | `app-macos/Sources/DSHProxyKit/SheetFlow.swift` (new), `app-macos/Sources/KitChecks/*` | KitChecks: new checks fail with the old logic (a stand-in without the model), pass with it |
| S2 | `app-macos/Sources/DSHProxyApp/AppStore+Chat.swift`, `AppStore.swift` (the `sheet` setter if needed), `RootView.swift` | `swift run --package-path app-macos KitChecks`, `bash app-macos/build.sh` |
