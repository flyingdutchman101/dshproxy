# Plan: scene jobs on the Krea route

Cheap mode: slices in order, inline, one independent review of the finished branch. Each slice goes red first.

| Id | Depends on | Files | Seam and test | Verify |
|---|---|---|---|---|
| S1 `schema` | none | `src/krea-helper/mcp.js`, `bin/dshproxy-krea.js`, `src/video/workspace.js`, `src/video/command.js`, `test/krea-scene.test.js` | `run({action:'schema'})` over a recorded MCP fixture; `command(['schema', …])` | `node --test test/krea-scene.test.js` |
| S2 scene input | S1 | `src/video/krea-preset.js`, `src/krea-helper/mcp.js`, `test/krea-scene.test.js` | `prepare(…, scene)`; `run` quote and submit with scene fields (A2, A3, A4) | same, plus `test/krea-mcp.test.js test/krea-live.test.js test/video-krea-preset.test.js` unedited |
| S3 upload | S1 | `src/krea-helper/mcp.js`, `bin/dshproxy-krea.js`, `test/krea-scene.test.js` | `run({action:'upload'})` with a temporary file and a recorded fetch (A5) | `node --test test/krea-scene.test.js` |
| S4 command line | S2, S3 | `src/video/command.js`, `src/video/workspace.js`, `README.md`, `test/krea-scene.test.js` | `command([...])` with an injected workspace (A1, A7) | `node --test test/krea-scene.test.js test/video-command.test.js` |
| Final | all | | full suite, syntax check, secret scan | `node --test`; `npm run check`; `gitleaks` |

The riskiest assumption (the live upload contract) is exercised right after S1 by reading the live tool list with `video schema seedance-2.5 krea`, which generates nothing, and again by the first live upload after S3.
