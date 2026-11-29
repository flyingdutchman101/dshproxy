const test = require('node:test');
const assert = require('node:assert/strict');
const { chooseAutoRoutes } = require('../integrations/dsh-video/lib/auto-routing.cjs');

// Examples from the approved role policy; not imported from the implementation.
const ladders = {
  lead: ['gpt-6.2-astra', 'claude-sonnet-5-5', 'gemini-4-neon-xhigh', 'deepseek/deepseek-v4-pro'],
  architect: ['claude-fable-5-2', 'gpt-6.2-astra', 'gemini-4-neon-xhigh', 'claude-opus-5-5'],
  builder: ['claude-sonnet-5-5', 'gpt-6.2-sol', 'gemini-4-hydrogen-xhigh', 'deepseek/deepseek-v4-pro'],
  scout: ['claude-haiku-5-5', 'gemini-3.5-flash-lite', 'qwen/qwen3.8-flash', 'gpt-6-luna'],
  bulk: ['gemini-3.5-flash-lite', 'gpt-6-luna', 'qwen/qwen3.8-flash', 'deepseek/deepseek-flash'],
  reviewer: ['gemini-4-neon-xhigh', 'claude-opus-5-5', 'gpt-6.2-astra', 'deepseek/deepseek-v4-pro']
};
function inventory(ids) {
  return new Map(ids.map(id => [id, { family: id.split(/[-/]/)[0], domain: id, billing: 'subscription' }]));
}
test('each role returns exactly its own ladder in preference order, over every available subset', () => {
  for (const [role, ids] of Object.entries(ladders)) {
    for (let mask = 0; mask < 16; mask++) {
      const subset = ids.filter((_, i) => mask & (1 << i));
      const available = inventory(['off-ladder', ...subset.slice().reverse()]);
      assert.deepEqual(chooseAutoRoutes(role, {available}), subset, `${role} mask ${mask}`);
    }
  }
});

test('only trusted per-ID metering grants allow billed routes; unknown billing and exhaustion fail closed', () => {
  const ids = ladders.bulk;
  const available = inventory(ids);
  for (const route of available.values()) route.billing = 'metered';
  for (const authorizedMetered of [undefined, true, ids, new Set(['*']), {has: () => true}]) {
    assert.deepEqual(chooseAutoRoutes('bulk', {available, authorizedMetered}), []);
  }
  assert.deepEqual(chooseAutoRoutes('bulk', {available, authorizedMetered: new Set([ids[2], ids[0]])}), [ids[0], ids[2]]);
  available.get(ids[0]).billing = 'unknown';
  delete available.get(ids[2]).billing;
  assert.deepEqual(chooseAutoRoutes('bulk', {available, authorizedMetered: new Set(ids.filter((_, i) => i % 2 === 0))}), []);
});

test('filter unavailable, cooling model, failing domain, and unmet capability without reviving exhausted ladders', () => {
  const ids = ladders.lead;
  const available = inventory(ids);
  for (const route of available.values()) route.capabilities = ['text', 'image'];
  available.get(ids[0]).available = false;
  available.get(ids[1]).cooling = true;
  available.get(ids[2]).domain = 'bad-account';
  available.get(ids[3]).capabilities = ['text'];
  const options = {available, coolingDomains: new Set(['bad-account']), requiredCapabilities: ['text','image']};
  assert.deepEqual(chooseAutoRoutes('lead', options), []);
  available.get(ids[1]).cooling = false;
  assert.deepEqual(chooseAutoRoutes('lead', options), [ids[1]]);
  available.get(ids[1]).domain = 'bad-account';
  assert.deepEqual(chooseAutoRoutes('lead', options), []);
});

test('reviewers prefer a different family but retain eligible last resort, with no changes to other roles', () => {
  const ids = ladders.reviewer, available = inventory([...ids, ...ladders.lead]);
  assert.deepEqual(chooseAutoRoutes('reviewer', {available, authorFamily:'gemini'}), [...ids.slice(1), ids[0]]);
  assert.deepEqual(chooseAutoRoutes('lead', {available, authorFamily:'gpt'}), ladders.lead);
  assert.deepEqual(chooseAutoRoutes('reviewer', {available:inventory([ids[0]]), authorFamily:'gemini'}), [ids[0]]);
});

test('unrecognized roles and malformed route/policy facts never enable a candidate', () => {
  const [id] = ladders.lead;
  for (const row of [null, {}, {billing:'subscription', family:'gpt'}, {billing:'subscription',domain:'x'}, {billing:'subscription',domain:'x',family:'gpt',available:1}]) {
    assert.deepEqual(chooseAutoRoutes('lead', {available:new Map([[id,row]])}), []);
  }
  const available = inventory([id]);
  assert.deepEqual(chooseAutoRoutes('lead', {available, requiredCapabilities:Array(1)}), []);
  for (const role of ['__proto__', 'toString', 'anything']) assert.deepEqual(chooseAutoRoutes(role, {available}), []);
  assert.deepEqual(chooseAutoRoutes('lead', {available, requiredCapabilities:'image'}), []);
  assert.deepEqual(chooseAutoRoutes('lead', {available, coolingDomains:['x']}), []);
});
