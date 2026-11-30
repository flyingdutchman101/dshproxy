# Ledger: the P1–P3 program

The user asked for roadmap tiers P1–P3 (30 Nov, 00:28) and then: do not stop until fully done (01:17).

## Completion contract

- **Outcome**: the seven releases below are merged into `main`, each with its structural test on `main` and CI green on the final commit.
- **Evidence**: in `/Users/monkey/Projects/dshproxy/.agents/program-gate`, `node "$HOME/.dsh/skills/loop-design/scripts/goal-gate.cjs" check gate-program.json` exits 0. Its one check (`node check.cjs`) reads GitHub's `main`: the seven files `test/structure-{persistence,pickers,contracts,modules,plugin,desktop,packaging}.test.js` are there and the CI run for that exact commit succeeded. Armed 30 Nov 01:18: red (none of the seven is on `main` yet).
- **Per release**: its own `spec.md`, `plan.md`, `ledger.md` under `docs/work/`, its own gate (`gate-r<N>.json` in the release worktree: the structural test red at the start and green at the end, the whole suite green, existing test lines frozen), an independent review with no open finding, a PR with all 7 CI jobs green, a fast-forward merge.
- **Scope**: the repository `flyingdutchman101/dshproxy`. Unchanged: the user's installed app and `~/.dshproxy` (updated only when the user asks), the `win` branch, behaviour except where a release's spec names a visible mismatch it fixes.
- **Stop and report**: a release whose criterion cannot be met without changing an existing test line; a gate that answers "needs a human"; the same failure surviving two different fixes; CI red for a reason outside the release; anything that needs an approval not given.

## What the program check does not prove

That each structural test is a good definition of its release. That is decided when it is written (from a scout's facts, before any change), guarded by the release gate, and looked at by the independent reviewer.

## Standing decisions (user, 30 Nov 00:30)

- Push, PR and merge when all 7 checks are green, for every release. The installed app only when asked.
- The `win` branch's work was rebased and merged through CI first (PR #10, `adf7d2d`).
- R7 may delete the old screenshots, the superseded Swift prototype and the fake-gateway harness from `docs/work`. (Done in R7 on 30 Nov 2026; they are in the git history.)

## Releases

| # | Release | Roadmap | Structural test | Folder | State |
|---|---|---|---|---|---|
| R1 | One atomic write layer | P1-5 | `structure-persistence` | `0026-persistence` | merged, `d849a15` |
| R2 | Shared picker primitives | P1-6 | `structure-pickers` | `0028-picker-primitives` | merged, `df50bf2` |
| R3 | Catalog and display metadata as Node JSON contracts | P1-7 | `structure-contracts` | `0029-display-contracts` | merged, `b52aee4` |
| R4 | Core Node modules split; provider and platform registries | P2-8 | `structure-modules` | `0030-core-modules` | merged, `80af96d` |
| R5 | Harness plugin: scope, error codes, formatting | P2-9 | `structure-plugin` | `0031-plugin-cleanup` | merged, `57d50bf` |
| R6 | Desktop apps split; native leaks | P2-10 | `structure-desktop` | `0032-desktop-split` | merged, `3c0ac84` |
| R7 | Packaging manifest, KitChecks structure (no XCTest target: ruled), icon, docs prune | P3-11, P3-12 | `structure-packaging` | `0033-packaging` | merged, `f980d68` |

State (30 Nov 2026, 14:20): all seven releases merged into `main`; CI green on `main` after each merge; the program gate (`.agents/program-gate/gate-program.json`: all seven structural tests on `main`, CI green on the final commit) passed. Done.

Follow-up (30 Nov): a default model replaced by a lane because its account was paused now comes back when the model is offered again on the same route, if the default is still that lane (`src/dsh/profile.js`; `test/p8-default-restore.test.js`, red first).

## Rulings

- Ruling: one goal for the program, checked by a program gate, with a gate per release run by the lead — because `create_goal` needs a direct human turn and the user is away between releases — cost if wrong: the program check is coarser than a per-release goal would be.
- Ruling: each release's structural test is written after its scout, not now — because a check written before the code is read would be a guess — cost if wrong: none; the program check only requires that the seven exist and pass on `main`.
