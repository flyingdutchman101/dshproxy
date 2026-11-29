# Desktop parity release notes

- **Windows:** edit a lane and its ordered backups in the app. Save commits the draft; Cancel discards it. Models → API catalog can search the catalog and copy an exact route ID without registering a route. Refresh requests fresh public metadata. Saving a provider-picker preference is separate from applying it to Harness profiles.
- **Both desktops:** guided Antigravity onboarding explains the install, browser sign-in and one readiness message before running them. The readiness message can use account quota. Setup consent is not shell or file permission. Each typed turn needs approval, and Harness reviews each action that the CLI submits for permission. Harness cannot intercept actions already permitted by the CLI’s own settings; review those settings before connecting. A failed/deferred setup is not proof that an account works. No unattended action grants are included in this release scope.
- **Routing:** a saved lane rename takes effect immediately, including the current availability of its rungs. Auto is default-off and has no installed transport or account bindings; do not expect automatic cross-provider failover after installing these kits.

## Installation

Use the ZIP and matching SHA-256 checksum from the **same release**. All kits require Node.js 22 or later. Windows: extract the whole ZIP to a writable folder and follow START-HERE; keep the executable with its runtime. macOS: choose `arm64` for Apple Silicon or `x86_64` for Intel, extract and move DSHProxy.app as a unit. The release app includes its JavaScript runtime files, not Node.js. Replace the packaged app to update it; a checkout build still uses its existing checkout updater. The macOS bundles are ad-hoc signed, not Developer ID signed or notarized; the Windows executable is not Authenticode signed. Follow your organization's installation policy.

## Verification boundary

Native CI must compile both desktop apps, run offline test suites, and smoke-test the extracted kits before release. Windows exercises a synthetic preview window and a synthetic lane save; macOS runs the relocated app's runtime lookup on Intel and Apple Silicon. These checks do not sign in to a real account, send a paid probe, or prove that a particular user's browser completes OAuth. Stop cancels future requests but does not undo an action that the user already approved.
