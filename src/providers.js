// The four subscription providers, described once. accounts.js, login.js,
// models.js, backend/trial.js and limits.js each read the facts they need from
// here instead of keeping a table of their own, so a fifth provider, or a
// changed port or route, is one edit.
//
// The keys are the account types CLIProxyAPI writes into its credential files
// ("type"), and the order is the order the CLI lists them in.
//
// Where two modules read the same fact differently today, both readings are
// kept on purpose (the owners of Kimi's models; aliases are honoured by the
// CLI's sign-in but not by the browser sign-in).

const PROVIDERS = {
  codex: {
    label: "ChatGPT (Codex)",
    // Other names the CLI accepts for this provider.
    aliases: ["chatgpt", "gpt"],
    // CLIProxyAPI's own terminal sign-in.
    loginFlag: "-codex-login",
    // Browser sign-in: the backend's management route that creates the link,
    // the backend's name for the provider, and the fixed localhost address the
    // provider sends the browser back to (null: a device code, no address).
    signIn: { route: "codex-auth-url", backendName: "codex", callback: { port: 1455, path: "/auth/callback" } },
    // The name the backend gives as the owner of this provider's models.
    owner: "openai",
    // Owner names that models.js also counts as this provider's.
    otherOwners: [],
    // Where CLIProxyAPI's model catalog lists the models: an exact section,
    // or every section that starts with a prefix (one per ChatGPT plan).
    catalogSection: null,
    catalogPrefix: "codex",
    // The DeepSeek Harness route its models are declared on, chosen by protocol.
    harnessRoute: "openai",
    // One cheap model the backend trial asks for a one-word answer.
    trialProbe: { model: "gpt-6-luna", path: "/v1/responses", headers: { authorization: "Bearer trial" }, body: (model) => ({ model, max_output_tokens: 16, input: [{ role: "user", content: "Reply with one word: ok" }] }) },
    // The usage endpoint the backend calls with the account's own token.
    // `service` names it in errors; `url` and `header` also serve the raw view.
    usage: {
      service: "ChatGPT",
      base: "https://chatgpt.com/backend-api",
      url: "https://chatgpt.com/backend-api/wham/usage",
      header: { Authorization: "Bearer $TOKEN$", Accept: "application/json", "User-Agent": "codex-cli" }
    }
  },
  claude: {
    label: "Claude",
    aliases: [],
    loginFlag: "-claude-login",
    signIn: { route: "anthropic-auth-url", backendName: "anthropic", callback: { port: 54545, path: "/callback" } },
    owner: "anthropic",
    otherOwners: [],
    catalogSection: "claude",
    catalogPrefix: null,
    harnessRoute: "claude",
    trialProbe: { model: "claude-haiku-5-5", path: "/v1/messages", headers: { "anthropic-version": "2023-06-01", "x-api-key": "trial" }, body: (model) => ({ model, max_tokens: 16, messages: [{ role: "user", content: "Reply with one word: ok" }] }) },
    usage: {
      service: "Claude",
      url: "https://api.anthropic.com/api/oauth/usage",
      header: { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20", Accept: "application/json" }
    }
  },
  antigravity: {
    label: "Gemini (Antigravity)",
    aliases: ["gemini"],
    loginFlag: "-antigravity-login",
    signIn: { route: "antigravity-auth-url", backendName: "antigravity", callback: { port: 51121, path: "/oauth-callback" } },
    owner: "antigravity",
    otherOwners: [],
    catalogSection: "antigravity",
    catalogPrefix: null,
    // Claude through Google still goes through the compat route.
    harnessRoute: "compat",
    trialProbe: { model: "gemini-4-hydrogen-xhigh", path: "/v1/chat/completions", headers: { authorization: "Bearer trial" }, body: (model) => ({ model, max_tokens: 16, messages: [{ role: "user", content: "Reply with one word: ok" }] }) },
    // Three calls, not one: the project, the quota summary, and the model list
    // as a fallback. No raw view (no single `url`).
    usage: {
      service: "Gemini",
      projectUrl: "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist",
      summaryUrl: "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
      modelsUrl: "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      header: { "Content-Type": "application/json", "User-Agent": "antigravity/hub/2.9.1 windows/amd64", Authorization: "Bearer $TOKEN$" }
    }
  },
  kimi: {
    label: "Kimi",
    aliases: [],
    loginFlag: "-kimi-login",
    // A device code: the user types a short code on Kimi's page.
    signIn: { route: "kimi-auth-url", backendName: "kimi", callback: null },
    // The backend trial looks only for "moonshot"; models.js accepts "kimi" too.
    owner: "moonshot",
    otherOwners: ["kimi"],
    catalogSection: "kimi",
    catalogPrefix: null,
    harnessRoute: "compat",
    trialProbe: { model: "kimi-k3", path: "/v1/chat/completions", headers: { authorization: "Bearer trial" }, body: (model) => ({ model, max_tokens: 16, messages: [{ role: "user", content: "Reply with one word: ok" }] }) },
    // Kimi reports no limits DSHProxy can read.
    usage: null
  }
};

// [key, description] for every provider, in the CLI's order.
const entries = () => Object.entries(PROVIDERS);

module.exports = { PROVIDERS, entries };
