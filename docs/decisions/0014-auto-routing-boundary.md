# 0014 — Auto plans in Harness, never inside an ordinary gateway lane

Status: design approved; implementation staged offline. Scope: one opt-in picker entry. Exact picks and manual lanes are not migrated.

An upstream lane may walk an ordered list of model names, but does not own the user's committed turn, session policy, worker permissions or budget. Therefore registering Auto as a normal lane would give a false assurance. Put work planning and typed receipts at the native Harness boundary. Use a finite, deterministic role ladder before exact dispatch. Spend authorization, model capability, actual billing route and failure domain come from trusted host data, never prompt text or HTTP headers. Require the chosen concrete route at each attempt, not just the advertised alias. An indeterminate result or any emitted output must not be replayed on another provider.

Keep metered paths closed unless the concrete attempt is authorized, including after account changes. Never turn an empty budget ladder into a lead/premium job. Without a trusted host implementation the picker stays absent. The existing gateway still supports its historical manual-lane exhaustion behavior; that is not Auto's transport contract.
