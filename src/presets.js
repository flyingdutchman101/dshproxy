// Routing presets: three ready-made sets of lanes, so the ladders can be
// switched as a whole. A lane is the same model ID in every preset; only the
// order and the members change.

const { DEFAULT_LANES } = require("./default-lanes");

// Max performance: the strongest model each lane can reach, whatever it costs.
// Subscription models first (already paid for), API models as a last resort.
const PERFORMANCE = {
  main: ["gpt-6.2-astra", "claude-fable-5-2", "claude-opus-5-5", "gemini-4-neon-xhigh", "deepseek/deepseek-v4-pro"],
  scout: ["claude-sonnet-5-5", "gpt-6.2-sol", "gemini-4-hydrogen-xhigh", "deepseek/deepseek-v4-pro"],
  builder: ["gpt-6.2-astra", "claude-opus-5-5", "gemini-4-neon-xhigh", "gpt-6.2-sol", "deepseek/deepseek-v4-pro"],
  architect: ["claude-fable-5-2", "gpt-6.2-astra", "gemini-4-carbon-high", "claude-opus-5-5", "deepseek/deepseek-v4-pro"],
  // No GPT here: main and builder start on GPT, and a review has to come from
  // another model family.
  reviewer: ["gemini-4-carbon-high", "claude-opus-5-5", "gemini-4-neon-xhigh", "deepseek/deepseek-v4-pro"],
  google: ["gemini-4-neon-xhigh", "gemini-4-carbon-high", "gemini-4-hydrogen-xhigh", "gemini-3.5-flash-lite"],
  auto: ["claude-sonnet-5-5", "gpt-6.2-sol", "gemini-4-neon-xhigh", "gemini-4-hydrogen-xhigh", "claude-opus-5-5", "gpt-6.1-sol", "deepseek/deepseek-v4-pro"]
};

// Cheap production: subscription quota first (no per-request bill), then the
// cheapest paid models. The GPT flagships, Opus and Fable are left out: they
// burn quota fastest. GPT 6 Luna, the high-volume model, does bulk work.
const CHEAP = {
  main: ["claude-sonnet-5-5", "gemini-4-hydrogen-xhigh", "claude-haiku-5-5", "deepseek/deepseek-flash"],
  scout: ["gpt-6-luna", "gemini-3.5-flash-lite", "claude-haiku-5-5", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"],
  builder: ["claude-sonnet-5-5", "gemini-4-hydrogen-xhigh", "gpt-6-luna", "deepseek/deepseek-flash", "deepseek/deepseek-v4-pro"],
  architect: ["claude-sonnet-5-5", "gemini-4-carbon-high", "deepseek/deepseek-v4-pro", "gemini-4-hydrogen-xhigh"],
  reviewer: ["gemini-4-hydrogen-xhigh", "claude-sonnet-5-5", "deepseek/deepseek-flash"],
  google: ["gemini-4-hydrogen-xhigh", "gemini-3.5-flash-lite", "gemini-4-carbon-high", "gemini-4-neon-xhigh"],
  auto: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen-xhigh", "gemini-3.5-flash-lite", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"]
};

// The presets as v0.1.0 and earlier saved them (without the auto lane, which
// v0.1.0 kept out of the file). A data folder holding exactly one of these was
// never edited: it loads as today's preset, and today's preset is saved in this
// form, so an earlier version still reads the same preset back.
const PREVIOUS = {
  performance: {
    main: ["gpt-6-astra", "claude-opus-5-5", "claude-fable-5-2", "gemini-4-carbon-high"],
    scout: ["claude-sonnet-5-5", "gpt-6.1-sol", "gemini-4-argon-high", "deepseek/deepseek-v4-pro"],
    builder: ["gpt-6-astra", "claude-sonnet-5-5", "claude-fable-5-2", "gemini-4-argon-high"],
    architect: ["claude-fable-5-2", "gpt-6.1-terra", "claude-opus-5-5", "gemini-4-carbon-high"],
    reviewer: ["gemini-4-carbon-high", "claude-opus-5-5", "deepseek/deepseek-v4-pro"],
    google: ["gemini-4-carbon-high", "gemini-4-hydrogen-xhigh", "gemini-3.8-flash-high", "gemini-3.8-flash-tiered"]
  },
  balanced: {
    main: ["gpt-6-astra", "claude-fable-5-2", "claude-opus-5-5", "gemini-4-carbon-high", "deepseek/deepseek-v4-pro"],
    scout: ["claude-haiku-5-5", "gemini-3.8-flash-high", "gpt-6-luna", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"],
    builder: ["gpt-6-astra", "claude-sonnet-5-5", "deepseek/deepseek-v4-pro", "gemini-4-argon-high"],
    architect: ["claude-fable-5-2", "gpt-6.1-terra", "claude-opus-5-5", "deepseek/deepseek-v4-pro", "gemini-4-argon-high"],
    reviewer: ["gemini-4-carbon-high", "deepseek/deepseek-v4-pro", "claude-opus-5-5"],
    google: ["gemini-3.8-flash-high", "gemini-4-carbon-high", "gemini-4-hydrogen-xhigh", "gemini-3.8-flash-tiered"]
  },
  cheap: {
    main: ["claude-haiku-5-5", "gemini-3.8-flash-high", "gemini-4-carbon-high", "deepseek/deepseek-flash"],
    scout: ["gemini-3.8-flash-high", "claude-haiku-5-5", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"],
    builder: ["claude-haiku-5-5", "gemini-4-argon-high", "deepseek/deepseek-v4-pro", "qwen/qwen3.8-flash"],
    architect: ["claude-sonnet-5-5", "gemini-4-carbon-high", "deepseek/deepseek-v4-pro", "gemini-4-argon-high"],
    reviewer: ["gemini-3.8-flash-high", "deepseek/deepseek-flash", "claude-haiku-5-5"],
    google: ["gemini-3.8-flash-high", "gemini-3.1-flash-lite", "gemini-3-flash", "gemini-4-hydrogen-xhigh"]
  }
};
// The auto lanes v0.1.0 held in memory (and wrote for an edited folder).
const PREVIOUS_AUTO = {
  performance: ["claude-sonnet-5-5", "gpt-6-astra", "gemini-4-carbon-high", "gemini-4-argon-high", "claude-opus-5-5", "gpt-6.1-sol", "deepseek/deepseek-v4-pro"],
  balanced: ["claude-sonnet-5-5", "gpt-6-luna", "gemini-4-argon-high", "gemini-3.8-flash-high", "claude-haiku-5-5", "kimi-k3", "deepseek/deepseek-v4-pro", "deepseek/deepseek-flash"],
  cheap: ["claude-haiku-5-5", "gemini-3.8-flash-high", "gemini-3.5-flash-lite", "kimi-k2.6", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"]
};

const PRESETS = {
  performance: {
    label: "Max performance",
    summary: "The strongest model each lane can reach, whatever it costs. Slowest and most quota-hungry.",
    lanes: PERFORMANCE
  },
  balanced: {
    label: "Balanced",
    summary: "Strong models first with cheaper ones as failover. The working default.",
    lanes: DEFAULT_LANES
  },
  cheap: {
    label: "Cheap production",
    summary: "Subscription quota first, then the cheapest paid models. Leaves the GPT flagships, Opus and Fable out.",
    lanes: CHEAP
  }
};

const names = () => Object.keys(PRESETS);

function get(name) {
  const preset = PRESETS[String(name || "").toLowerCase()];
  if (!preset) throw new Error(`Unknown routing preset "${name}". Use one of: ${names().join(", ")}.`);
  return preset;
}

// The same ladders, in any order of keys, compare equal.
function fingerprint(lanes) {
  const lanesObject = lanes && typeof lanes === "object" ? lanes : {};
  return JSON.stringify(Object.keys(lanesObject).sort().map((lane) => [lane, Array.isArray(lanesObject[lane]) ? lanesObject[lane] : []]));
}

// Which preset these ladders are, or "custom" once they have been edited.
function describe(lanes) {
  const wanted = fingerprint(lanes);
  for (const name of names()) {
    if (fingerprint(PRESETS[name].lanes) === wanted) return { name, label: PRESETS[name].label };
  }
  return { name: "custom", label: "Custom" };
}

// An unedited preset from an earlier version (see PREVIOUS) loads as today's
// preset. Edited ladders are left exactly as they are.
function upgrade(lanes) {
  if (!lanes || typeof lanes !== "object") return lanes;
  const wanted = fingerprint(lanes);
  for (const name of names()) {
    const older = [PREVIOUS[name], { ...PREVIOUS[name], auto: PREVIOUS_AUTO[name] }];
    if (older.some((ladders) => fingerprint(ladders) === wanted)) return JSON.parse(JSON.stringify(PRESETS[name].lanes));
  }
  return lanes;
}

// The other direction, for writing: an unedited preset is stored the way
// earlier versions stored it, so going back to one still reads that preset.
// Loading turns it into today's preset again (upgrade above).
function forStorage(lanes) {
  const { name } = describe(lanes);
  return name === "custom" ? lanes : JSON.parse(JSON.stringify(PREVIOUS[name]));
}

module.exports = { PRESETS, names, get, describe, upgrade, forStorage };
