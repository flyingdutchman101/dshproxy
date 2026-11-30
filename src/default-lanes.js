// The ladders a new data folder starts with, and the balanced routing preset.
// They are in a file of their own because the settings and the presets both
// read them, and the settings also use the presets: kept in either of the two,
// each would have to require the other.

// Ladders from the DeepSeek Harness working defaults (~/.dsh/AGENTS.md). The
// reviewer ladder leaves out GPT: main and builder start on GPT, and automatic
// failover cannot check which model wrote the code under review.
//
// Each working lane names a second model on the Claude subscription outside
// Fable, and a model on the ChatGPT subscription: Fable has its own weekly
// limit, so a lane whose only Claude rung is Fable stops when that limit is
// used up although the account still serves Opus, Sonnet and Haiku.
//
// Organized by role (docs/work/0024-model-lanes/research.md, 29 Nov): main and
// builder on the high-quota strong tier (6.2 Sol, Opus/Sonnet, Neon/Hydrogen),
// architect on the scarce top tier (Fable, 6.2 Astra, Carbon), scout and auto
// on the bulk tier (Luna, Haiku, Hydrogen, Flash Lite). The first rungs rotate
// ChatGPT, Claude and Google, so one account running out never stops a lane;
// paid API models come last. Gemini 4 Argon and 3.8 Flash left Antigravity on
// 30 Nov; GPT 6 Astra and 6.1 Terra are replaced by 6.2 Astra.
const DEFAULT_LANES = {
  main: ["gpt-6.2-sol", "claude-opus-5-5", "gemini-4-neon-xhigh", "ag-c55o-high", "deepseek/deepseek-v4-pro"],
  scout: ["gpt-6-luna", "claude-haiku-5-5", "gemini-3.5-flash-lite", "gemini-4-hydrogen-xhigh", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"],
  builder: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-hydrogen-xhigh", "gpt-6.1-sol", "deepseek/deepseek-v4-pro", "deepseek/deepseek-flash"],
  architect: ["claude-fable-5-2", "gpt-6.2-astra", "gemini-4-carbon-high", "claude-opus-5-5", "deepseek/deepseek-v4-pro"],
  reviewer: ["gemini-4-carbon-high", "claude-opus-5-5", "gemini-4-neon-xhigh", "ag-c55o-high", "deepseek/deepseek-v4-pro"],
  // A Google-only ladder: one Gemini model being throttled no longer fails the
  // turn, the gateway cools it and answers from the next one.
  google: ["gemini-4-neon-xhigh", "gemini-4-carbon-high", "gemini-4-hydrogen-xhigh", "gemini-3.5-flash-lite"],
  // For swarms: the gateway starts each new conversation on the least busy
  // account among the subscription rungs (no per-request bill), so parallel
  // workers share three accounts instead of queueing on one model. The cheap,
  // high-quota model of each account comes first; API rungs stay last.
  auto: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen-xhigh", "claude-sonnet-5-5", "gpt-6.2-sol", "gemini-3.5-flash-lite", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"]
};

module.exports = { DEFAULT_LANES };
