# R7 — Packaging manifest, icon notes, KitChecks structure, docs prune

Seventh and last release of the P1–P3 program (roadmap item P3). Base: `main`. Branch: `r7-packaging`. Scout facts: [scout.md](scout.md).

## Goal

What ships in the Windows and macOS kits is decided by one manifest resolved against git, not by hand-written lists, and a test fails when the code needs a file the kit does not carry; the icon notes and code comments say how the icons are made; KitChecks is split by subject and named in the README; stale material the user approved for deletion is gone and the docs stop contradicting the code.

## Rules

- **R1 (defects)**: closed by a test that fails on the base for the stated reason.
- **R2**: the kits stay byte-identical except for named, ruled changes (K1 below). The Windows source kit's zip and the macOS kit's file list and per-file digests are compared before and after.
- **Existing tests are frozen** (gate): additions only.
- The packaging's security intent stays: no test fixture, secret, evidence file or script enters a kit (`scripts/package-windows.py` L19–20).

## Criteria

- **P1 (structure).** `test/structure-packaging.test.js` passes: the packaging scripts hold no hand-written list of source modules and `scripts/kit-manifest.json` exists; every file under `app/` that a shipped module reads next to itself is in the kit; the docs name no missing file and claim no missing feature, and the approved deletions are done.
- **M1 (manifest).** `scripts/kit-manifest.json` holds include and exclude globs; `package-windows.py` and `package-macos.py` resolve it against `git ls-files --stage`, keep every check they make today (regular stage-0 files, the icon's digest pin, CRLF for the two Windows text files, the CI executable checks, the deterministic zip), refuse a resolved file whose extension is not on an allowlist, and produce the same kits as before.
- **K1 (defect, ruled change).** The sign-in page's icon `app/icon/favicon-32.png` (read by `src/login.js` L18) ships in both kits. *Scout: it is missing today; a try/catch hides it.* One more file in each kit.
- **I1 (icon notes).** `app/icon/NOTICE.md` says the `.ico` is the source and the favicon equals its 32-pixel frame, without naming a file that does not exist; the unused `AppIconArt` in `app-macos/Sources/DSHProxyApp/Components.swift` is removed (its comment names an `.icns` that is never made). Optional: a test that the favicon's pixels equal the `.ico`'s 32-pixel frame within ±1.
- **T1 (KitChecks).** `app-macos/Sources/KitChecks/main.swift` (1,520 lines) is split into one file per subject with the same 53 checks, which print their count; an optional name filter runs a subset; `app-macos/KIT.md` and the README's tests section say how to run it. No XCTest target (the Command Line Tools on developer Macs have none).
- **C1 (docs prune).** Deleted, as the user approved: `docs/work/0004-desktop-responsive/after/` and `review/`, `docs/work/0005-video-credentials/after/`, `docs/work/0023-auto-routing/desktop.png` and `mobile.png`, the screenshots and the fake-gateway `harness/` under `docs/work/0007-verify-and-optimize/evidence/app-status-and-memory/`, and the superseded Swift prototype `docs/work/0014-macos-port/prototype-native/`. The references to them in their own ledgers and in `app-macos/Sources/DSHProxyApp/AppStore.swift` L5 are reworded (history keeps them). Kept: the HTML prototype `docs/work/0014-macos-port/prototype/` (not in the approval).
- **C2 (docs that contradict the code).** README L367 ("Not included: a window, tray icon or installer") is corrected; the README's tests section names KitChecks; the program and release ledgers 0026–0030 record that their releases were merged.

## Non-goals

An icon generator for the code-drawn marks; unifying the plugin's camera glyph with the app mark; moving the C# source list into the manifest: it stays a named list in `package-windows.py` beside `build.ps1`'s (the compiler fails loudly on a missing file, and R6's structural test checks that every `app/*.cs` is named in both); deleting finished specs and ledgers (code comments cite them).
