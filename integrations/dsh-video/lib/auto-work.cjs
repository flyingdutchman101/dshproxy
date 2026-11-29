'use strict';
// Offline planner; accepts host-validated scope metadata, never chat text.
function planAutoWork({ role, child, independentReadScopes = [] } = {}) {
  // Don't silently drop the fourth scope: leave larger jobs with the solo lead.
  if (child !== false || !['scout', 'bulk'].includes(role) || !Array.isArray(independentReadScopes)
      || independentReadScopes.length < 2 || independentReadScopes.length > 3) return { scouts: [] };
  const scopes = Array.from(independentReadScopes, s => typeof s === 'string' ? s.trim() : '');
  if (scopes.includes('') || new Set(scopes).size !== scopes.length) return { scouts: [] };
  return { scouts: scopes };
}
module.exports = {planAutoWork};
