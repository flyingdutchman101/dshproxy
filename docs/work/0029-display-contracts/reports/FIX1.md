# Report: R3-FIX1

Status: DONE_WITH_CONCERNS (the C# could not be compiled or run here; desk-checked only).

## Findings closed

| Finding | Change |
|---|---|
| F1 Windows limits uncoloured | `app/DSHProxyApp.cs`: new field `lastAccounts`, set at the top of `ShowLimits`. `ShowDisplay` now calls `ShowLimits(lastAccounts)` again when the contract arrives or changes, but only if limit cards are on screen (`accountsKey != ""`, so a gateway message in their place is not wiped), limits have been read (`limitsAt.HasValue`) and no read is in flight (`!loadingLimits`). A read that is still running draws the cards when it arrives, because `accountsKey` is cleared. |
| F2 Windows voice list | `app/DisplayContract.cs` `VoiceModels`: now uses the same rule as `VoiceRequest.swift` L21–36. An entry is skipped when it is not an object, its ID fails `IsName`, its operation is not tts, transcribe, live or change, `supported` is not `true`, or its ID is already listed. Only a non-JSON answer, an answer with no list, or a list with nothing left in it is refused with `FormatException` (macOS also fails on an empty result). The existing refused cases in `test/p3-windows-contract.test.js` L147/L167 stay refused. |
| F3 Windows Voice page loads nothing | `app/DSHProxyApp.cs` `BuildVoicePage`: the handler is now a named `EventHandler load` attached to both `page.VisibleChanged` and the form's `Shown`. `Shown` fires once the handle exists and the form is visible, so a window that opens on Voice loads the list. The existing guard (`!page.Visible \|\| listed \|\| !IsHandleCreated`) makes extra calls harmless. |
| F4 medical hint | Windows: new `DisplayContract.IsMedical(id)`, which checks `Array.IndexOf(id.Split('_'), "medical") >= 0`; it is used at the Voice page's status line. macOS: new `VoiceModel.isMedical`, which splits on `_` and checks for "medical"; `VoicePage.swift` uses it. |
| F5 Node route of mixed units | `src/video/catalog.js` `routeInfo(list = entries())`: a route whose entries bill in more than one unit now gets `unit: 'unknown'` instead of throwing. The optional `list` parameter is the test seam; called with no argument, the result is the same as before. |
| F6 macOS Krea row | `app-macos/Sources/DSHProxyApp/VideoPages.swift`: the Service cell now shows `display.routeLabel("krea")` with the secondary " · krea" suffix (the same look as `RouteCell`), and Billed in shows `display.units(route:)`. With no contract it shows the key alone, plus the app's no-unit sentence. The route key comes from `KreaRow().id`, which is "krea". |
| F7 macOS sample data | `app-macos/Sources/DSHProxyApp/Render.swift`: the sample status already had `display` but no `apiCatalog`. It now has `display.apiCatalog`, copied from `test/fixtures/display-contract.json`. |

## Tests added

- `test/p3-fix-video-units.test.js` (new, F5): one route's first entry gets a different unit. Expected: that route's unit is `unknown` and every other route is unchanged. A second test checks that the default list gives the same answer as before.
- `test/p3-windows-contract.test.js` (one new test, F2 and F4, win32 only). The voice list fixture is: an unsupported model, an unknown operation (`sing`), a non-object entry, one model with no `supported` field, an `--output` ID, a duplicate ID, and two good models. Expected: exactly `eleven_v4=tts,scribe_v3=transcribe`. A list with nothing left in it is refused. For `IsMedical`, `scribe_v2_medical`, `medical` and `medical_v1` give True; `scribe_v2_nonmedical`, `scribe_medicalx` and `scribe_v3` give False.
- KitChecks (F4): "Voice: the medical note is for a model with medical as one underscore-separated part of its ID, as on Windows".

## Red before green

- F5: the test was first run on the unchanged `routeInfo()`. It failed because the argument was ignored: `actual { label: 'VideoRouter', unit: 'USD' }, expected unit 'unknown'`. I then added the `list` parameter and left the old throw in place. The test failed with `Got unwanted exception. Actual message: "The video catalog bills videorouter in more than one unit"`. After the fix it passes.
- F4 macOS: I added `isMedical` with today's rule (`id.contains("medical")`) first. KitChecks then failed: `FAIL Voice: the medical note …: expected [true, true, true, false, false, false], got [true, true, true, true, true, false]` (52 passed, 1 failed). With the underscore-part rule it passes (53 passed).
- F2 and F4 on Windows: **not observed.** The new win32 test returns early on macOS. No C# compiler (`mcs`, `csc`, `dotnet`) or PowerShell is installed here. Its red on the old `VoiceModels` (which threw on the first bad entry) and its green both have to come from Windows CI.

## Verify (all run in this worktree)

1. `node --test test/structure-contracts.test.js test/p3-*.test.js test/windows-*.test.js test/video-entry-settings.test.js test/video-catalog.test.js test/cli.test.js` gave tests 64, pass 62, fail 0, skipped 2. The 2 skips are the existing Windows lane-editor tests, not new ones. The structural test is green; before F6 it reported the two VideoPages.swift literals.
2. `swift run --package-path app-macos KitChecks` gave 53 passed, 0 failed. `bash app-macos/build.sh` exited 0 (`DSHProxy.app` in the worktree root, ad hoc signed, `codesign --verify` passed).
3. `node scripts/check.js` gave `236 files OK`. `node --test > /tmp/r3fix-suite.log 2>&1` gave tests 1582, pass 1567, fail 0, skipped 15.

## C# desk-check (C# 5 / .NET Framework 4.8)

- A `HashSet<string>` collection initializer with a comparer is valid C# 3+.
- `EventHandler load = (s, e) => {…}` is valid. The lambda does not refer to itself.
- `Shown` is the instance `Form.Shown` event of `MainForm`; `BuildVoicePage` is an instance method of `MainForm`.
- `Json.Bool` already exists (L228) and returns false for a missing or non-bool value.
- `ArrayList` is already used in this file.
- No string interpolation, `?.`, or expression-bodied members.

## Concerns

- The Windows changes (F1, F2, F3, F4) are compiled and run only by Windows CI.
- F1 and F3 are UI event timing in WinForms and have no automated test. F1 is limited by the `accountsKey`/`loadingLimits` guard. F3 relies on `Form.Shown` firing after handle creation; if the page is not visible at that moment, the existing guard just returns.
- F6, with no contract: the Krea row shows "krea" (no suffix) and "units not known to this app". I chose this over "krea · krea", which is what `RouteCell` would show for other routes.
- Integration to-do from the ledger still stands: add `app/DisplayContract.cs` to `TRACKED` in `scripts/package-windows.py`.
