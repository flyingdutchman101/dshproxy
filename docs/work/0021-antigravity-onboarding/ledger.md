# Verification and handoff

Initial public-seam tests reproduced five missing onboarding behaviors. Later regression tests reproduced mismatched installer receipts and disk write failures incorrectly triggering sign-in. Implemented guarded model discovery, checked install receipt/destination and signal on each actual state rename, and verified cancellation even during Windows share-violation retry.

Independent review of the installed DSH host established that SDK clients can both generate a `command/run` event and answer DSH questions. Removed those questions as installation authority. The desktop command rejects active SDK sessions and uses a native cancel-default dialog, which refuses elevated contexts. Unsafe preinstalled executables produce repair guidance; trusted Homebrew links are resolved and disclosed.

Checks: scoped coordinator/state tests; 104 bundle tests; 14 offline platform tests. The installer tests use synthetic data. The macOS app built. No real Google binary, sign-in, desktop approval, paid request, live profile edit or deployment was exercised. Windows native behavior still requires a real-device smoke test. The user must run the command from the updated, enabled Harness bundle.
