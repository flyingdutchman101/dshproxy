# Report: R7-FIX1 — the manifest keeps the packaging's safety

Status: DONE_WITH_CONCERNS (one named exception to the refusals, below). Nothing committed.

## What changed
- `scripts/kit-manifest.json`: narrow includes. Code by extension per folder (`bin/*.js`, `src/**/*.js`, plugin `index.js`, `runner.cjs`, `lib/**/*.js`, `lib/**/*.cjs`, `locale/*.json`); every other file by exact path (root files, `src/voice/README.md`, plugin `package.json`, `cordis.patch.yml`, `icon.svg`, `README.md`, `FOREPLAY.md`, `app/build.ps1`, the three `app/icon` files, `app/logos/SOURCE.md` and the 14 logos by name). `exclude`, `extensions`, `exact` removed. macOS drop/keep rule unchanged.
- `scripts/package-windows.py`:
  - Refusals in the packager, compared without regard to case: any path component that starts with `.` or is `test`, `tests`, `testing`, `__tests__`, `__mocks__`, `fixtures`, `snapshots`, `evidence`, `docs`, `node_modules`, `scripts` (`.github` is covered by the leading-dot rule); any file name matching `*.spec.*`, `*.test.*`, `*fixture*`, `*secret*`, `*credential*`, `*.env*`, `*.pem`, `*.key`. A refused path stops the build and the message names every refused file.
  - An include entry that matches no tracked file stops the build (`Missing tracked release inputs: [...]`, names the entry).
  - `windows()` returns every file the zip carries (by its name in the kit, including `Build-Windows.cmd`, `START-HERE.txt`, and the `CSHARP` list, which stays). `build()` compares it with `scripts/kit-files.txt` before reading any bytes and stops with `The windows kit differs from scripts/kit-files.txt: added [...], missing [...]`.
  - `--list` prints the Windows list; `--update-list` rewrites `kit-files.txt` (both sections). `ValueError` exits 1 with `package-windows.py: <message>` on stderr instead of a traceback.
- `scripts/package-macos.py`: `resolve()` uses the Windows packager's `kit(macos=True)` and `compare('macos', …)`. `build()` calls it first, before `build.sh` runs or anything launches. `--list` prints the macOS runtime list. `--check` compares it with `kit-files.txt`. Neither option builds or launches anything, and both work off macOS (no Darwin check on that path).
- `scripts/kit-files.txt` (new): a `[windows]` section with 167 lines (the zip's names, without the CI executables) and a `[macos]` section with 129 lines (files copied into `Contents/Resources/runtime`). It is sorted, and a header says how to regenerate it.
- `test/p7-kit-manifest.test.js`: the copied glob code is gone. The test runs `python3`/`python` (the first that answers `--version`; CI's Windows job uses `python`) with `--list` for both packagers and asserts the result equals `kit-files.txt`. If no Python is found, each Python test returns early with a comment in its body. The probes run in a temporary `git init` copy (the tracked `app/ bin/ src/ integrations/ scripts/` and root non-dot files, plus `kit-files.txt`) and remove it afterwards, so the worktree's `dist/` is never written (its timestamp was unchanged after the runs). They cover these cases:
  1. An untouched copy builds the Windows zip and passes `package-macos.py --check`.
  2. Twelve planted refusable files (F1 names, case variants like `src/Credentials.js`, `sample.FIXTURE.js`, `foo.TEST.cjs`) stop the Windows build, `--check` and `--list`, and each file is named.
  3. The F1 files the includes do not match (`src/.env.json`, `src/credentials.json`, `…fixture.json`, `snapshots/s.json`, `evidence/screenshot.png`, plugin `.github/…`, `docs/…`, `node_modules/…`, `scripts/…`, `test-data/…`) do not enter either list.
  4. `bin/debug-dump.js` stops both packagers with `added ['bin/debug-dump.js']`.
  5. The F2 `git rm` of four files stops the build, and each is named.
  6. Removing glob-matched `src/voice/io.js` stops both with `missing ['src/voice/io.js']`.
- `app-macos/KIT.md` (F4): the filter selects checks by name, not files. `KitChecks Mapping` runs the 10 checks named `Mapping: …`, not the 23 checks in `Mapping.swift`.
- `README.md` (F5): the macOS kit holds the built app. The Windows kit holds the sources: after extracting it you run `Build-Windows.cmd`, which installs the dependencies and compiles the app. A CI kit keeps the app CI compiled.

## Evidence (commands run)
- Before: `python3 scripts/package-windows.py` at HEAD f38eb56 → `167 regular files, 561035 bytes, SHA256 871c2980f7a0cc963e16a7c337567f70e1f4fb79eb8ac85df563ec73cd0f89df`.
- After: same command → `167 regular files, 561035 bytes, SHA256 871c2980f7a0cc963e16a7c337567f70e1f4fb79eb8ac85df563ec73cd0f89df` (equal).
- The resolved lists before (HEAD's `kit()` plus `CSHARP`, and `kit(macos=True)`) were saved to `/tmp/r7fix1`. They equal `--list` after: Windows is identical apart from the two renamed launcher files, which the zip already carried. macOS is identical (129 files).
- Red before green, by hand in temp copies: I planted 13 F1 files and committed them to a temp index. HEAD's `package-windows.py` and manifest built a 180-file kit (exit 0, 13 planted files inside). The new scripts stop with `package-windows.py: Refusing files that must not enter a kit …: ['src/__mocks__/m.js', 'src/foo.spec.js', 'src/gateway/__tests__/x.js']` (exit 1). `bin/debug-dump.js` is then caught by the list comparison (probe 4).
- `node --test test/structure-packaging.test.js test/p7-kit-manifest.test.js test/structure-desktop.test.js` → `ℹ pass 19`, `ℹ fail 0`.
- `node scripts/check.js` → `275 files OK`.
- `node --test > /tmp/r7fix.log 2>&1; grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/r7fix.log` → `tests 1750`, `pass 1735`, `fail 0`, `skipped 15`. None of the 15 skips is in this file.
- I did not run the full macOS build (only `--list` and `--check`). Windows CI was not run.

## Concerns
- `src/secrets.js` (shipped, stores and wraps the user's keys) matches `*secret*`. Renaming it is outside my files and would change the kit. The packager therefore holds a one-entry `REVIEWED_NAMES = {'src/secrets.js'}`, which exempts that exact path from the name patterns only (not from the folder or hidden rules). The exception lives in the packager, not the manifest, so the manifest cannot widen it. The orchestrator should accept this exception or rule a rename.
- The include globs still match case-sensitively, as Git paths are. A file like `src/X.JS` is simply not included (narrower, and the list would not show it). The refusals ignore case.
- On Windows the packagers print with CRLF and `kit-files.txt` may be checked out with CRLF. Both the parser and the test accept either. This is not exercised on Windows here.
- The probe test copies about 190 files and runs Python about 15 times, which takes about 6 s.
