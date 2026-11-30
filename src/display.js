// What the desktop apps show for the tables Node owns: the sentence for each
// reason a model is or is not offered, the services one can sign in to, where
// a limit turns amber and red, the API catalog's names and status sentences,
// and the names, units and companies of the video routes and models.
// `dshproxy status --json` sends it as `display`, so the Windows and macOS apps
// render it instead of each holding a copy (docs/work/0029-display-contracts).
//
// The sentences are the ones both apps showed before they read them from here.
// Fields are only ever added: an app that does not know a field ignores it, and
// an app that gets no `display` at all shows the raw key or code instead.

const catalog = require("./catalog");
const video = require("./video/catalog");

// For each reason src/models.js gives a model (listModels), the Models page's words.
const REASONS = Object.freeze({
  new: "NEW \u00B7 found automatically",
  known: "Offered",
  "switched on": "Offered (you switched it on)",
  "switched off": "Off (you switched it off)",
  "older generation": "Hidden: older generation",
  retired: "Hidden: no longer served",
  "not a chat model": "Hidden: not a chat model",
  "not in the catalog": "Hidden: no details known"
});

// For each account a model belongs to, which is also the service one signs in
// to: the name the Models page shows, and the second line of the sign-in tile.
const SERVICES = Object.freeze({
  claude: { name: "Claude", description: "Claude Pro or Max. Opens claude.ai." },
  codex: { name: "ChatGPT", description: "ChatGPT Plus or Pro. Opens chatgpt.com." },
  antigravity: { name: "Gemini (Google)", description: "Google AI Pro or Ultra. Opens accounts.google.com." },
  kimi: { name: "Kimi", description: "Kimi Code. You type a short code on kimi.com." }
});

// A limit is "low" when less than this much of it is left, in per cent, and
// "critical" below the second figure. Exactly 30.0 or 10.0 is still the level above.
const LIMITS = Object.freeze({ lowBelow: 30, criticalBelow: 10 });

// The company that made a model the API catalog lists. Where the company is
// also an API provider, its provider name is Node's (apiCatalog.providers) and
// this one is only the publisher's.
const PUBLISHERS = Object.freeze({
  deepseek: "DeepSeek",
  moonshot: "Moonshot AI",
  zai: "Z.ai",
  qwen: "Qwen Cloud",
  gemini: "Google Gemini API",
  minimax: "MiniMax",
  mistral: "Mistral AI",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  alibaba: "Alibaba",
  "meta-llama": "Meta",
  bytedance: "ByteDance"
});
// OpenRouter names a publisher by its own namespace; these four differ from the keys above.
const OPENROUTER_ALIASES = Object.freeze({ moonshotai: "moonshot", "z-ai": "zai", mistralai: "mistral", qwen: "alibaba" });

// What each API catalog status means for the user. src/api-catalog.js gives no other status.
const STATUS = Object.freeze({
  ready: "Ready \u2014 available with the current configuration",
  needsKey: "Needs key \u2014 add an API key for this provider in API Keys",
  otherRegion: "Other region \u2014 configure this provider for a listed region",
  catalogOnly: "Catalog only \u2014 not currently available to route"
});

// What a video route bills in, by the unit its catalog entries name. "unknown"
// is a route with no unit Node knows (ElevenLabs): the apps say so, nothing more.
const UNITS = Object.freeze({
  USD: "US dollars",
  plan_credits: "plan credits",
  workspace_compute_units: "workspace compute units",
  unknown: "units not known to this app"
});

const copy = (table) => Object.fromEntries(Object.entries(table).map(([key, value]) => [key, typeof value === "object" ? { ...value } : value]));

// The whole contract, as fresh objects each call.
function build() {
  return {
    reasons: copy(REASONS),
    services: copy(SERVICES),
    limits: { ...LIMITS },
    apiCatalog: {
      providers: Object.fromEntries(Object.entries(catalog.API_PROVIDERS).map(([key, entry]) => [key, entry.label])),
      publishers: { names: copy(PUBLISHERS), openRouterAliases: copy(OPENROUTER_ALIASES) },
      status: copy(STATUS)
    },
    units: copy(UNITS),
    // Not in `video settings`, whose answer stays exactly as it was.
    video: { routeInfo: video.routeInfo(), models: video.modelInfo() }
  };
}

module.exports = { build };
