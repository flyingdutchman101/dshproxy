# Model lanes: research and proposed organization (2026-11-29)

Decision this serves: which model sits on which lane, in which order, so lead/critical work gets strong models, bulk and swarm work gets cheap high-quota models, and every lane keeps several backups on **different accounts**.

Method: three read-only researchers fetched primary vendor pages directly. Web search was unavailable: the harness search account returned HTTP 402. The local install was read through `dshproxy status --json` and the lane resolver, which made no provider calls. Vendor benchmarks use mixed harnesses and are not comparable across vendors; they are not used for fine ordering.

## Facts that change the current ladders

| Fact | Source |
|---|---|
| **Gemini 4 Argon and Gemini 3.8 Flash leave Antigravity on 2026-11-30** (as do GPT-OSS-120b and Claude 4.6). Gemini 4 Neon is the new default model and the Orchestrator planner. | [antigravity.google/docs/models](https://antigravity.google/docs/models/) (re-checked by the lead) |
| `gemini-4-neon-xhigh` is already discovered and offered by the local backend, but it is missing from `src/catalog.js`. Lanes therefore treat it as unavailable. | local `status --json`, resolver |
| `gemini-3-flash` is preview-only; `gemini-3.1-flash-lite` shuts down 2027-05-07 (use 3.5 Flash Lite). | [ai.google.dev models](https://ai.google.dev/gemini-api/docs/models) |
| `gpt-6-astra` costs more ($10/$50) and burns more quota (5–45 msgs/5h on Plus) than `gpt-6.2-astra` ($8/$40, 6–50). `gpt-6.1-sol` is matched by `gpt-6.2-sol` at the same price. | [learn.chatgpt.com pricing](https://learn.chatgpt.com/docs/pricing.md), [models](https://learn.chatgpt.com/docs/models.md) |
| `gpt-6.2-sol` is OpenAI's Codex default, with about 3× Astra's quota (17–180 msgs/5h). `gpt-6-luna` gets 350–3,000 msgs/5h, for focused high-volume work. | same |
| `gpt-6.1-terra` is placed by OpenAI for writing, visual work and computer use, **not code**. It is currently the architect fallback. | [learn.chatgpt.com models](https://learn.chatgpt.com/docs/models.md) |
| Claude Fable 5.2 is the tier above Opus (FrontierSWE v2 69.9% vs Opus 5.5 62.3%), with a separate weekly Fable limit. Fable 5.1 scores below Opus 5.5. Opus 5.5 is Anthropic's "daily driver"; Haiku 5.5 targets narrow tasks and subagents. | [anthropic.com Fable 5.2](https://www.anthropic.com/claude-fable-and-mythos-5-2), [Opus 5.5](https://www.anthropic.com/claude-opus-5-5), [Haiku 5.5](https://www.anthropic.com/claude-haiku-5-5), [support 11145838](https://support.claude.com/en/articles/11145838) |
| Antigravity bills Gemini and Claude/GPT models from **separate** quota buckets. `ag-c55o-high` and `ag-c55s-high` are therefore real backups when Claude-account quota is gone. | [antigravity plans](https://antigravity.google/docs/plans/) |
| Kimi K2 closed to new users on 2026-10-31 and all of K2 retires at the end of December 2026. K3.1 Pro supersedes K3. | [platform.kimi.ai pricing](https://platform.kimi.ai/docs/pricing/chat) |
| This install has **no DeepSeek key**, so every `deepseek/…` rung is dead. The **Qwen Token Plan** key *does* serve `qwen/deepseek-v4-pro`, `qwen/glm-5.3`, `qwen/qwen4-max`, `qwen/qwen3.8-max` and `qwen/qwen3.8-flash`. There is no Kimi account. | local resolver |
| Swarm practice: a strong lead with cheaper parallel workers; keep one model per conversation for the prompt cache; route by default to the cheap model and escalate hard parts. | [Anthropic multi-agent](https://www.anthropic.com/engineering/multi-agent-research-system), [RouteLLM](https://arxiv.org/abs/2406.18665), [OpenRouter caching](https://openrouter.ai/docs/features/prompt-caching) |

## Organizing rules

1. **Role → tier.** Main and builder use the high-quota strong tier (Sol, Opus/Sonnet, Neon/Hydrogen). Architect uses the scarce top tier (Fable, 6.2 Astra, Carbon), kept out of loops. Scout and auto use the bulk tier (Luna, Haiku, Hydrogen, Flash Lite).
2. **Interleave accounts.** Within the first three rungs, each lane rotates codex → claude → antigravity, so one account running out never takes a lane down.
3. **Paid backups last, two families.** Each lane ends with Token Plan rungs from different families (DeepSeek, GLM, Qwen).
4. **Reviewer has no GPT.** Main and builder start on GPT, so review starts on Gemini and then Claude.
5. **`lane-auto` spreads.** New swarm conversations start on the least busy account. Put one cheap, high-quota model per account first.

## Proposed ladders (for this install's accounts)

| Lane | Ladder |
|---|---|
| main | gpt-6.2-sol → claude-opus-5-5 → gemini-4-neon-xhigh → ag-c55o-high → qwen/deepseek-v4-pro → qwen/qwen4-max |
| builder | gpt-6.2-sol → claude-sonnet-5-5 → gemini-4-hydrogen-xhigh → gpt-6.1-sol → ag-c55s-high → qwen/deepseek-v4-pro → qwen/glm-5.3 |
| architect | claude-fable-5-2 → gpt-6.2-astra → gemini-4-carbon-high → claude-opus-5-5 → qwen/qwen4-max → qwen/deepseek-v4-pro |
| reviewer | gemini-4-carbon-high → claude-opus-5-5 → gemini-4-neon-xhigh → ag-c55o-high → qwen/glm-5.3 → qwen/qwen4-max |
| scout | gpt-6-luna → claude-haiku-5-5 → gemini-3.5-flash-lite → gemini-4-hydrogen-xhigh → qwen/qwen3.8-flash |
| auto | gpt-6-luna → claude-haiku-5-5 → gemini-4-hydrogen-xhigh → claude-sonnet-5-5 → gpt-6.2-sol → gemini-3.5-flash-lite → qwen/qwen3.8-flash → qwen/deepseek-v4-pro |
| google | gemini-4-neon-xhigh → gemini-4-carbon-high → gemini-4-hydrogen-xhigh → gemini-3.5-flash-lite |

Removed: `gemini-4-argon-high`, `gemini-3.8-flash-*`, `gemini-3-flash`, `gemini-3.1-flash-lite`, `gpt-6-astra`, `gpt-6.1-terra` (not a coding model), `claude-fable-5-1`, `kimi-k2.6`, and `deepseek/*` (no key on this install).

## Code changes this needs

- `src/catalog.js`: add `gemini-4-neon-xhigh` (Antigravity, 512K in Antigravity per its docs; check against the backend's 900K). Mark Argon, 3.8 Flash and 3-flash as retired so they stop being offered.
- `src/presets.js` / `DEFAULT_LANES`: rebuild the three presets on the rules above. The generic presets cannot assume a Qwen key, so they keep `deepseek/*` backups. Add the `auto` ladder for each preset.
- Optional: `moonshot/kimi-k3.1-pro` in the catalog (current K3.1 Pro).

## Not verified

No comparable SWE-bench numbers (vendors now report FrontierSWE, Terminal-Bench 4.0 and DeepSWE). Exact Claude Max and Antigravity 5-hour/weekly numbers are unpublished. Whether Plus gets 6.2 Astra/Sol is inconsistent on OpenAI's page. The Neon context limit in Antigravity (512K) vs the backend's 900K is unchecked. Real tool-calling reliability of the Qwen Token Plan models is unknown.
