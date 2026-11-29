const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyAutoRole } = require('../integrations/dsh-video/lib/auto-role.cjs');
test('classifies direct job intent without upgrading transport or changing authority', () => {
  for (const [task,role] of [['Where is the timeout set?', 'scout'], ['Compare three independent implementations','bulk'], ['Extract the URLs from these documents','bulk'], ['Review this patch for regressions','reviewer'], ['Design a migration strategy','architect'], ['Fix account throttling','builder'], ['Explain what is happening','lead'], ['Not sure: should we fix it?', 'lead']]) assert.equal(classifyAutoRole(task),role,task);
});
