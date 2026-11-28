1. Implement and test the ACP subprocess in `src/antigravity-cli/client.js` with a synthetic agent; cover discovery, selection, callbacks and abort.
2. Wire `agy status|connect|off` in `src/cli.js` and durable enablement and revocation in `src/antigravity-cli/provider.js`. Test isolated homes, stale enablement and corrupt files.
3. Extend the installed DSHProxy integration through a native model adapter and session-bound human questions. Add native account controls without changing existing Antigravity settings.
4. Run changed tests, full Node tests, plugin tests, macOS checks and review; document installation and limitations. No credential, deployment or live account changes.
