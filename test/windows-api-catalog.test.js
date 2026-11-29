// Exercise the authenticated endpoint used by both desktops. No live listener or credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApiCatalog } = require('../src/api-catalog');
const { createControl } = require('../src/control');

test('desktop catalog browse/refresh preserves exact route IDs, readiness and stale discovery', async () => {
  let requests = 0;
  const catalog = createApiCatalog({ settings: { providers: {}, custom: [{name:'lab', models:['north/chat']}] },
    readable: {qwen:{region:'singapore'}}, custom: [{name:'lab',models:['north/chat']}], fetchMetadata: async () => {
      if (++requests > 1) throw new Error('offline');
      return {data:[{id:'moonshotai/kimi',architecture:{input_modalities:['text'],output_modalities:['text']}}]};
    }});
  const handle = createControl({token:'fixture', routes:{}, apiCatalog:catalog});
  async function call(method, path, authorized = true) {
    let status, json;
    const req = Object.assign(require('node:stream').Readable.from([]), {method,url:'/dshproxy/control/models/api-catalog'+path, headers:authorized?{'x-dshproxy-token':'fixture'}:{}});
    await handle(req,
      {writeHead(code){status=code;},end(body){json=JSON.parse(body);}});
    return {status,json};
  }
  assert.equal((await call('POST','/refresh',false)).status,401);
  const {json:first,status} = await call('GET','');
  assert.equal(status,200); assert.equal(requests,0);
  const model = (snapshot,id) => snapshot.models.find(m=>m.id===id);
  assert.equal(model(first,'lab/north/chat').status,'ready');
  assert.equal(model(first,'deepseek/deepseek-v4-pro').status,'needsKey');
  assert.deepEqual(model(first,'qwen/glm-5.3').regions,['tokenplan']);
  assert.equal(model(first,'qwen/glm-5.3').status,'otherRegion');
  const refreshed = (await call('POST','/refresh')).json;
  const id = 'openrouter/moonshotai/kimi';
  assert.equal(model(refreshed,id).status,'catalogOnly');
  assert.deepEqual((await call('GET','')).json,refreshed); assert.equal(requests,1);
  const stale = (await call('POST','/refresh')).json;
  assert.deepEqual(model(stale,id),model(refreshed,id)); assert.match(stale.warnings.join(' '),/retained previous catalog/);
});
