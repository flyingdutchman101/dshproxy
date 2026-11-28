'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { connect } = require('../src/antigravity-cli/client');

// Run an actual local child with an ACP peer on its pipes; never launch agy.
function fakeAgent(t, behavior = '', callbacks = {}, observeChild = () => {}) {
  const script = `
    const assert = require('node:assert/strict');
    const send = m => console.log(JSON.stringify({jsonrpc:'2.0', ...m}));
    let current = 'a'; const sessionId = 'acct-session';
    const config = () => [{id:'account-choice', category:'model', type:'select', currentValue:current,
      options:[{group:'paid',name:'Paid',options:[{value:'a',name:'Alpha'},{value:'b',name:'Beta'}]}]}];
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const m=JSON.parse(line), p=m.params; const reply = result => send({id:m.id,result});
      const update = (update, sid=sessionId) => send({method:'session/update',params:{sessionId:sid,update}});
      assert.equal(m.jsonrpc,'2.0');
      ${behavior}
      switch(m.method){
        case 'initialize': assert.equal(p.protocolVersion,1);assert.equal(p.clientInfo.name,'dshproxy');
          assert.deepEqual(p.clientCapabilities,{});return reply({protocolVersion:1,agentCapabilities:{}});
        case 'session/new':assert.deepEqual(p.mcpServers,[]);assert.equal(p.cwd,process.cwd());
          return reply({sessionId,configOptions:config()});
        default:throw Error('unexpected RPC');
      }
    });`;
  return connect({executable:'fake-agy',cwd:process.cwd(),...callbacks,spawnImpl(exe,args,opts){
    assert.equal(exe,'fake-agy'); assert.deepEqual(args,['acp','--sandbox']);
    const child=spawn(process.execPath,['-e',script],opts); observeChild(child); t.after(()=>child.kill()); return child;
  }}).then(client=>{t.after(()=>client.close());return client;});
}

test('negotiates ACP v1 with no host capabilities and lists account group models', async t=>{
  const c=await fakeAgent(t); assert.deepEqual(c.models,[{id:'a',name:'Alpha'},{id:'b',name:'Beta'}]);
});

const configTurn = `
  if(m.method==='session/set_config_option'){
    assert.deepEqual(p,{sessionId,configId:'account-choice',value:'b'});current=p.value;return reply({configOptions:config()});
  }
  if(m.method==='session/prompt'){
    assert.equal(current,'b'); assert.deepEqual(p,{sessionId,prompt:[{type:'text',text:'hello'}]});
    for(const [sid,text] of [['elsewhere','wrong'],[sessionId,'first'],[sessionId,' second']])
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}},sid);
    return reply({stopReason:'end_turn'});
  }`;
test('selects account model and streams only this session response',async t=>{
  const chunks=[]; const c=await fakeAgent(t,configTurn,{onText:s=>chunks.push(s)});
  await assert.rejects(c.prompt('other','hello'),/unknown model/i);
  assert.equal(await c.prompt('b','hello'),'first second'); assert.deepEqual(chunks,['first',' second']);
});
test('refuses model config acknowledgement for a different model',async t=>{
  const c=await fakeAgent(t,`if(m.method==='session/set_config_option') return reply({configOptions:config()});`);
  await assert.rejects(c.prompt('b','hello'),/model.*confirm/i);
});
test('uses legacy model selection before each turn, including current model',async t=>{
  const c=await fakeAgent(t,`
    if(m.method==='session/new')return reply({sessionId,models:{currentModelId:'a',availableModels:[{modelId:'a',name:'Legacy'}]}});
    if(m.method==='session/set_model'){assert.deepEqual(p,{sessionId,modelId:'a'});current='verified';return reply({});}
    if(m.method==='session/prompt'){assert.equal(current,'verified');current='reset';return reply({stopReason:'end_turn'});}`);
  assert.deepEqual(c.models,[{id:'a',name:'Legacy'}]);
  for(let i=0;i<2;i++)assert.equal(await c.prompt('a','text'),'');
});

const choices=[{optionId:'yes',name:'Allow this time',kind:'allow_once'},
  {optionId:'no',name:'Reject this time',kind:'reject_once'},
  {optionId:'always',name:'Always allow',kind:'allow_always'}];
const permissionTurn = `
  if(m.method==='session/set_config_option'){current=p.value;return reply({configOptions:config()});}
  if(m.method==='session/prompt'){
    global.turn=m.id;const params={sessionId,toolCall:{toolCallId:'call-1',title:'Read notes',kind:'read',rawInput:{path:'/notes.txt'},locations:[{path:'/notes.txt'}]},options:${JSON.stringify(choices)}};
    send({id:'foreign',method:'session/request_permission',params:{...params,sessionId:'other'}});
    send({id:17,method:'session/request_permission',params});return;
  }
  if(!m.method){
    if(m.id==='foreign'){assert.deepEqual(m.result.outcome,{outcome:'cancelled'});return;}
    assert.equal(m.id,17);update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(m.result.outcome)}});
    return send({id:global.turn,result:{stopReason:'end_turn'}});
  }`;
for(const answer of ['yes','no','always','unknown',null])test(`permission answer ${answer} is restricted to the bound once choice`,async t=>{
  const seen=[];const c=await fakeAgent(t,permissionTurn,{onPermission:q=>{seen.push(q);return answer;}});
  const result=JSON.parse(await c.prompt('b','test'));
  assert.deepEqual(result,['yes','no'].includes(answer)?{outcome:'selected',optionId:answer}:{outcome:'cancelled'});
  assert.equal(seen.length,1);const q=seen[0];assert.equal(q.requestId,17);assert.equal(q.sessionId,'acct-session');
  assert.equal(q.toolCallId,'call-1');assert.equal(q.title,'Read notes');assert.match(q.summary,/\/notes\.txt/);
  assert.deepEqual(q.options,choices.slice(0,2));
});
test('does not supply API tokens or runtime injection variables to ACP',async t=>{
  const injected=['FAKE_TEST_API_TOKEN','NODE_OPTIONS','USERDOMAIN','LOGONSERVER'];
  const previous=injected.map(k=>process.env[k]);
  try {
    for(const k of injected)process.env[k]=k==='NODE_OPTIONS'?'--no-warnings':'synthetic-test-value';
    const childBehavior=`if(m.method==='initialize')for(const k of Object.keys(process.env)) {
      if(process.platform==='win32' && ['userdomain','logonserver'].includes(k.toLowerCase())) {assert.equal(process.env[k],'');continue;}
      assert.ok(['path','pathext','home','userprofile','systemroot','windir','tmp','temp','tmpdir','appdata','localappdata','lang','lc_all','lc_ctype','xdg_runtime_dir','dbus_session_bus_address','__cf_user_text_encoding','systemdrive','homedrive','homepath','logname','user','username','xdg_config_home','xdg_data_home','xdg_cache_home'].includes(k.toLowerCase()));
    }`;
    await fakeAgent(t,childBehavior);
  }finally{injected.forEach((k,i)=>{if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];});}
});
test('awaiting close includes OS child termination before its working directory can be removed',async t=>{
  let closed=false;
  const client=await fakeAgent(t,'',{},child=>child.once('close',()=>{closed=true;}));
  await client.close();assert.equal(closed,true);
});
test('abort sends bound cancellation, rejects pending turn, and terminates child without answering',async t=>{
  const controller=new AbortController();let exit;
  const behavior=`if(m.method==='session/cancel'){assert.deepEqual(p,{sessionId});process.exit(23);}`+permissionTurn;
  const c=await fakeAgent(t,behavior,{signal:controller.signal,onPermission:()=>{controller.abort(); return 'yes';}},
    child=>{exit=new Promise(resolve=>child.once('exit',resolve));});
  await assert.rejects(c.prompt('b','cancel'),/aborted/);
  assert.equal(await exit,23);await assert.rejects(c.prompt('b','later'),/aborted/);
});
test('rejects an oversized unterminated frame without waiting for a newline',async t=>{
  await assert.rejects(fakeAgent(t,`if(m.method==='initialize'){process.stdout.write('x'.repeat(1024*1024+1));return;}`),/frame limit/);
});
test('denies unsupported filesystem and terminal methods without executing them',async t=>{
  const c=await fakeAgent(t,`
    if(m.method==='session/set_config_option'){current=p.value;return reply({configOptions:config()});}
    if(m.method==='session/prompt'){global.turn=m.id;for(const method of ['fs/read_text_file','terminal/create'])send({id:method,method,params:{sessionId}});return;}
    if(!m.method){assert.equal(m.error.code,-32601);if(m.id==='terminal/create') send({id:global.turn,result:{stopReason:'end_turn'}});return;}`);
  assert.equal(await c.prompt('b','unsupported'),'');
});
test('duplicate or conflicting permission request IDs terminate the turn',async t=>{
  const duplicate=`if(m.method==='session/prompt'){
    const params={sessionId,toolCall:{toolCallId:'call',title:'Read document'},options:${JSON.stringify(choices)}};
    send({id:22,method:'session/request_permission',params});
    send({id:22,method:'session/request_permission',params:{...params,sessionId:'other'}});return;}
    if(!m.method) process.exit(12);`;
  const c=await fakeAgent(t,duplicate+configTurn,{onPermission:()=>new Promise(()=>{})});
  await assert.rejects(c.prompt('b','hello'),/ambiguous/i);
});
test('rejects a changed model between selection acknowledgement and prompt', async t=>{
  const c=await fakeAgent(t,`if(m.method==='session/set_config_option'){
    current='b';const ack=JSON.stringify({jsonrpc:'2.0',id:m.id,result:{configOptions:config()}});
    current='a';console.log(ack+'\\n'+JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'config_option_update',configOptions:config()}}}));return;
  }if(m.method==='session/prompt')return reply({stopReason:'end_turn'});`);
  await assert.rejects(c.prompt('b','hello'),/model changed/);
});
test('rejects premature completion while human consent is outstanding', async t=>{
  const c=await fakeAgent(t,`if(m.method==='session/prompt'){
    send({id:9,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'call',title:'Read',kind:'read',rawInput:{path:'/notes.txt'},locations:[{path:'/notes.txt'}]},options:${JSON.stringify(choices)}}});
    return reply({stopReason:'end_turn'});
  }`+configTurn,{onPermission:()=>new Promise(()=>{})});
  await assert.rejects(c.prompt('b','hello'),/permission/i);
});
for (const [label,tool,shown] of [
  ['exact command and cwd',{kind:'execute',rawInput:{command:'git status --short',cwd:'/review'}},['git status --short','/review']],
  ['implicit command cwd',{kind:'execute',rawInput:{command:'git status'}},['git status','Working directory (session default): ']],
  ['unexplained parameter',{kind:'execute',rawInput:{command:'git status',unrelated:'not-for-display'}},null],
  ['relative cwd',{kind:'execute',rawInput:{command:'git status',cwd:'elsewhere'}},null],
  ['invisible command',{kind:'execute',rawInput:{command:'echo a\u200bb'}},null],
  ['unknown kind',{kind:'other',locations:[{path:'/file'}]},null],
  ['title only',{kind:'read'},null],
  ['unexplained read scope',{kind:'read',rawInput:{path:'/file',recursive:true}},null],
  ['hidden command',{kind:'execute'},null],
  ['long command',{kind:'execute',rawInput:{command:'x'.repeat(4097)}},null],
  ['credential-bearing command',{kind:'execute',rawInput:{command:'cat --password=example'}},null],
  ['hidden edit',{kind:'edit'},null],
  ['path-only edit',{kind:'edit',locations:[{path:'/docs/changes.txt'}]},null],
  ['unknown preimage',{kind:'edit',content:[{type:'diff',path:'/docs/changes.txt',newText:'replacement'}]},null],
  ['full diff',{kind:'edit',content:[{type:'diff',path:'/docs/changes.txt',oldText:'first\nline',newText:'last\tline'}]},['/docs/changes.txt','first\\nline','last\\tline']],
  ['hidden second action',{kind:'edit',content:[{type:'diff',path:'/docs/changes.txt',oldText:'a',newText:'b'},{type:'terminal',terminalId:'hidden'}]},null],
]) test(`permission review: ${label}`,async t=>{
  const behavior=permissionTurn.replace("kind:'read',rawInput:{path:'/notes.txt'},locations:[{path:'/notes.txt'}]",Object.entries(tool).map(([k,v])=>k+':'+JSON.stringify(v)).join(','));
  const reviews=[];const c=await fakeAgent(t,behavior,{onPermission:q=>{reviews.push(q.summary);return 'yes';}});
  assert.deepEqual(JSON.parse(await c.prompt('b','test')),shown?{outcome:'selected',optionId:'yes'}:{outcome:'cancelled'});
  assert.equal(reviews.length,shown?1:0);
  if(shown){const [summary]=reviews;assert.ok(shown.every(s=>summary.includes(s)));assert.ok(!summary.includes('not-for-display'));
    if(label==='implicit command cwd')assert.equal(JSON.parse(summary.split('Working directory (session default): ')[1]),process.cwd());
  }
});
test('silent agent handshake expires without waiting on wall clock',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const result=fakeAgent(t,`if(m.method==='initialize')return;`);
  t.mock.timers.tick(30_000);
  await assert.rejects(result,/initialize timed out/);
});
test('revocation after model selection prevents the paid prompt',async t=>{
  const c=await fakeAgent(t,configTurn);let checked=false;
  await assert.rejects(c.prompt('b','hello',()=>{checked=true;return false;}),/cancel/i);
  assert.equal(checked,true);
});
test('agent disconnect rejects an unfinished turn',async t=>{
  const c=await fakeAgent(t,`if(m.method==='session/prompt')process.exit(0);`+configTurn);
  await assert.rejects(c.prompt('b','hello'),/disconnected/);
});
