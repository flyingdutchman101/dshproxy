# Auto routing: release candidate and rollback

## Ship boundary

This branch ships an opt-in picker and native host construction API, the one-turn approval/budget checks, and the 429 account-cooldown fix. It does **not** install a native host, provider credentials, a paid binding, or the external delegation patch. With no host and no enablement there is no Auto entry. Do not advertise live cross-provider backups, tool-use, or swarm. Manual picks remain available. See [the subscription transport audit](subscription-evidence.md) before expanding the boundary.

## Merge and deployment checklist

1. Open a PR from `auto-routing-backups` to `main` only after publication is approved. The reviewed desktop parity scope includes the newer local onboarding, Windows lane editor and API catalog, explicit provider Apply, and native packaging. The release decision supersedes the unattended experiment: both platforms must use reviewed actions. No live user account or quota is needed for CI. Recheck remote base at publication time.
2. Require the repository secret scan, Windows and macOS CI. Exercise Windows Node 22 and 24 and compile the desktop app using the existing .NET Framework build. Extract the CI Windows kit into a fresh folder, run the CLI help, then launch and quit the desktop app in a disposable Windows account before distributing it as a tested desktop release. Verify the ZIP digest after transfer. Do not imply that a macOS package inspection is Windows runtime testing.
3. Deploy the default-off build first. With a clean profile, confirm the gateway/manual picker behavior is unchanged and Auto is absent. No real provider calls, installation into an existing profile, or billing changes belong in the automated release checks.
4. Enabling Auto in a deployment is a separate decision. It requires a verified first-party binding and an actual native approval owner. A subscription route must enforce the account and rule out paid substitution before sending anything. If it cannot, leave it out.
5. Rollback: if a deployment enabled Auto, disable it and unload the host/owner to cancel pending work; use manual selections. If the gateway regression is in the shipped code, revert the release commit via normal review and distribute the prior known-good build. Do not roll back user credentials, account files, or unrelated local changes.
