# Delivery and verification

- Register a human slash command in the DSHProxy Harness bundle instead of placing a fake model ID in the catalog.
- In a direct full-access/ask session, separate request from approval. A DSH command event or an SDK answer is not evidence of a person authorizing installation. Use one explicit native desktop confirmation per external action. Fail closed without it.
- Install only the exact release for this OS/architecture. Bound downloads, verify length and SHA-512, stage privately, refuse replacement and never run an installer script.
- Reuse guarded ACP catalog discovery. Offer Google sign-in in a visible terminal only if needed. Allow cancellation, Off and a bounded sign-in wait. Never send a chat turn.
- Verify offline with synthetic artifacts/processes and review the host command contract. No live install, profile edits, release or deployment.
