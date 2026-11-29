'use strict';
// First-pass intent hint for a verified direct human turn, not a permission,
// fanout instruction, quality escalation, or substitute for exact route policy.
const hints = [
  ['reviewer', /^(review|audit|check (this|the) (diff|patch))\b/i],
  ['architect', /^(design|architect|plan (a|the) migration)\b/i],
  ['builder', /^(fix|implement|refactor|patch|write (a|the) test)\b/i],
  ['bulk', /^(compare|extract|summarize|classify)\b/i],
  ['scout', /^(where (is|are)|find|locate|list)\b/i],
];
function classifyAutoRole(directTask) {
  const opener = typeof directTask === 'string' ? directTask.slice(0, 160).trimStart().replace(/^please\s+/i, '') : '';
  return hints.find(([, rule]) => rule.test(opener))?.[0] ?? 'lead';
}
module.exports = { classifyAutoRole };
