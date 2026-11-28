# First-use Antigravity setup

The user selected on-first-use onboarding rather than a first-launch prompt. From the DSHProxy Harness bundle, expose a discoverable human command, separate from real model entries. Listing providers and starting DSH are offline and never install, sign in, or override a previous Off. Running the command in an eligible interactive session offers a specific install + connect approval if absent, or connection approval if already installed. Declining makes no changes. An existing working connection needs no setup. Only an approved, pinned, official installer may run. If discovery fails, offer to open the CLI's own visible sign-in, with bounded retries for discovery afterward. Never collect credentials, submit a model turn, install in development, or modify an unrelated live profile. New Off/connect and host cancellation supersede setup. DSHProxy's bundle must already be installed; this is not an update to the stock Harness binary.

## Plan and gates

1. Native DSH command and consent boundary in the existing bundle, verified against the installed host interface with fake sessions.
2. Fixed official OS installers and visible sign-in, verified with mocked network and external process boundaries only.
3. Coordinate approvals, cancellation and account discovery over actual core state; test through the public setup entry. Run full offline suite, syntax checks and independent review. No release or deployment.
