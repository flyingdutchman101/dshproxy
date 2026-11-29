const test = require('node:test');
const assert = require('node:assert/strict');
const {planAutoWork} = require('../integrations/dsh-video/lib/auto-work.cjs');
const scopes = ['macOS timer', 'Windows timer', 'Gateway timer'];
test('an explicitly partitioned comparison gets independent read-only scouts, never recursive workers', () => {
  const job = {role:'bulk', independentReadScopes:scopes, child:false};
  assert.deepEqual(planAutoWork({role:'bulk', independentReadScopes:scopes}).scouts, []);
  assert.deepEqual(planAutoWork(job).scouts, scopes);
  assert.deepEqual(planAutoWork({...job, child:true}).scouts, []);
  assert.deepEqual(planAutoWork({...job, role:'builder'}).scouts, []);
  for (const invalid of [[], ['one'], ['one',' one '], ['a','b','c','d'], ['a',null]]) {
    assert.deepEqual(planAutoWork({...job, independentReadScopes:invalid}).scouts, []);
  }
});
