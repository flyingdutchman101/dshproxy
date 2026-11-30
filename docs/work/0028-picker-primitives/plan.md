# Plan: R2 — Shared picker primitives

Spec: [spec.md](spec.md). Mode: thorough (delegated). One writer at a time in this release: the slices are ordered, each starting from the one before, because all of them are paid-call code.

| Slice | Depends on | Production files | Closes |
|---|---|---|---|
| S0 | — | none (tests only) | P0 |
| S1 | S0 | new `src/video/picker/paid-process.js`, `src/video/picker/child.js`, `src/provider-picker/foreplay-child.js`, `src/video/workspace.js` | P2 (stdio runners), P3 (helper created; `child.js` uses it), D1 |
| S2 | S1 | `src/provider-picker/index.js`, `src/provider-picker/voice.js` | P1, P2 (voice fork and permission call), D2, D3 |
| S3 | S1 | `src/video/picker/store.js`, `src/video/picker/ops.js` | P3 (the other two writers) |

Not touched: `src/provider-picker/voice-child.js`, `src/video/keys.js`, `src/research/command.js`, `src/video/picker/flow.js`, `src/video/picker/classify.js`, everything under `integrations/dsh-video`.

Each slice: verify by the lead (new tests red on the base where a defect is fixed; the pins of S0 green before and after), commit, then the next. After S3: the gate, KitChecks, a review by a fresh context and one by another model family (strict: money), PR, CI, merge.

## Conflict table

| Slices | Shared | Order |
|---|---|---|
| S1, S2, S3 | `src/video/picker/paid-process.js` | S1 creates it with everything S2 and S3 need (named in S1's brief); later slices ask the lead instead of editing it |
| all | `scripts/package-windows.py` (a new source file must ship) | lead only |
| all | existing tests | frozen (gate) |
