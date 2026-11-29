// Auto selects only from the candidates for the requested role.
const LADDERS = new Map(Object.entries({
  lead: ['gpt-6.2-astra', 'claude-sonnet-5-5', 'gemini-4-neon-xhigh', 'deepseek/deepseek-v4-pro'],
  architect: ['claude-fable-5-2', 'gpt-6.2-astra', 'gemini-4-neon-xhigh', 'claude-opus-5-5'],
  builder: ['claude-sonnet-5-5', 'gpt-6.2-sol', 'gemini-4-hydrogen-xhigh', 'deepseek/deepseek-v4-pro'],
  scout: ['claude-haiku-5-5', 'gemini-3.5-flash-lite', 'qwen/qwen3.8-flash', 'gpt-6-luna'],
  bulk: ['gemini-3.5-flash-lite', 'gpt-6-luna', 'qwen/qwen3.8-flash', 'deepseek/deepseek-flash'],
  reviewer: ['gemini-4-neon-xhigh', 'claude-opus-5-5', 'gpt-6.2-astra', 'deepseek/deepseek-v4-pro']
}));

// The caller supplies trusted, per-turn inventory and policy (never request-body
// billing flags). A Map entry describes the actual serving path, not merely
// the vendor catalog: { family, domain, billing, capabilities?, cooling?, available? }.
// Domain identifies a shared failure boundary such as an account or endpoint.
// Unknown eligibility is not a fallback. No clock, account lookup, or side effects.
function chooseAutoRoutes(role, options = {}) {
  const { available, authorFamily, requiredCapabilities = [], coolingDomains = new Set(), authorizedMetered } = options || {};
  const ladder = LADDERS.get(role);
  if (!ladder || !(available instanceof Map) || !(coolingDomains instanceof Set) ||
      !Array.isArray(requiredCapabilities) || !Array.from(requiredCapabilities).every(nonempty)) return [];

  const preferred = [], sameFamily = [];
  for (const id of ladder) {
    const route = available.get(id);
    if (!route || !nonempty(route.family) || !nonempty(route.domain) || coolingDomains.has(route.domain)) continue;
    if (route.available !== undefined && route.available !== true) continue;
    if (route.cooling !== undefined && route.cooling !== false) continue;
    const authorized = route.billing === 'metered' && authorizedMetered instanceof Set && authorizedMetered.has(id);
    if (route.billing !== 'subscription' && !authorized) continue;
    if (!requiredCapabilities.every(cap => Array.isArray(route.capabilities) && route.capabilities.includes(cap))) continue;
    if (role === 'reviewer' && route.family === authorFamily) sameFamily.push(id);
    else preferred.push(id);
  }
  return preferred.concat(sameFamily);
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length !== 0;
}

module.exports = { chooseAutoRoutes };
