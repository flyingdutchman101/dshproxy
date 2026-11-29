# External role delegation patch — applied to linked source; no restart

After explicit owner approval, the original hash was verified and the patch was applied to the linked extension. Patched SHA-256: `6a3eaa6ba7d60f1db96e8bbff8f8fb6908b36c89c22afc9464e817f0d003c469`. Reverse applicability and JS syntax were verified. The five regressions passed against a copy of the installed files (`--as-installed`); no live service reload or model call was performed. The original pre-application reproduction follows.

[Unified patch](projection-policy.patch), for the linked extension's `index.mjs` only. Base SHA-256: `8534bcf605810d16d7a6141bec44e0c6c97e4e3cf8d880dc45370eea37f1fc50`. Automatic delegation now uses the resolved session projection handle, not its callable thenable registration. Per-mount identity guards readiness and cleanup; stale cleanup never clears the current mount. Absence of a session allowlist or exhaustion of all eligible candidates stops dispatch: returning null would silently inherit the parent model. Profile selection remains available for the existing **UI preview**, not tool execution. Explicit/inherit role assignments are unchanged; final authorization remains the native subagent executor's responsibility.

Manual, macOS-only reproduction using the installed Harness Electron executable. Its embedded Node must support `node:module.registerHooks` (Node 22.15+ on the 22.x line); this verifier is not a Windows release prerequisite:

```sh
fix="$PWD/docs/work/0023-auto-routing/extension-fix"
ext="${DSH_ROLE_EXTENSION:?set to the linked role extension directory}"
app='/Applications/DeepSeek Harness.app/Contents'
sdk="$app/Resources/app.asar/dsh/package.json"
git -C "$ext" apply --check "$fix/projection-policy.patch"  # no edits
ELECTRON_RUN_AS_NODE=1 "$app/MacOS/DeepSeek Harness" "$fix/verify.mjs" "$ext" "$sdk"
```

[Regression harness](verify.mjs) copies the actual five extension modules to a private temporary directory, checks and applies the patch **only to that copy**, imports the real bundled SDKs, runs the registered `delegate_role` through real `defineTool`, real route selection and real dispatch preparation, and removes the temporary directory. Native session projection, model inventory, and subagent execution are test doubles. The intentionally invalid quota URL prevents quota/network IO. No model request, service installation or live profile operation is needed.

Evidence: repeat with `--baseline` appended to the Electron command: 5/5 failed on the unmodified source, including `policyHandle.stateOf is not a function` and unexpected dispatch with no projection. Patched: 5/5 passed, none skipped; read-only `git apply --check` against the external original also succeeded. Cases cover session-only positive selection; absent/pending/rejected/empty/exhausted authorization; overlapping mounts; disposal before readiness and repeated disposal; removal during lookup. The patch does not install the separate Auto picker host or test a real provider. For the patched installed source, use `git apply --reverse --check` to check patch presence and pass `--as-installed` to the verification harness. These commands do not reload the extension. No reload was requested.
