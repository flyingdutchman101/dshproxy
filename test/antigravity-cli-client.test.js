'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { connect } = require('../src/antigravity-cli/client');

test('standalone Windows runtime without its guardian refuses before peer launch',{skip:process.platform!=='win32'},t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-no-guardian-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=require.resolve('../src/antigravity-cli/process-tree'),copy=path.join(root,'src','antigravity-cli','process-tree.js');
  fs.mkdirSync(path.dirname(copy),{recursive:true});fs.copyFileSync(source,copy);
  assert.throws(()=>require(copy).spawnOwned(process.execPath,['-v'],{cwd:root}),{code:'ACP_TREE_UNAVAILABLE'});
});

// Run an actual local child with an ACP peer on its pipes; never launch agy.
function fakeAgent(t, behavior = '', callbacks = {}, observeChild = () => {}, owned = false) {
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
    const launch=owned ? require('../src/antigravity-cli/process-tree').spawnOwned : spawn;
    const child=owned ? launch(process.execPath,['-e',script],opts,owned) : launch(process.execPath,['-e',script],opts);
    observeChild(child); t.after(()=>child.kill()); return child;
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
test('without a reviewer even a fully described action is cancelled',async t=>{
  const c=await fakeAgent(t,permissionTurn);
  assert.deepEqual(JSON.parse(await c.prompt('b','test')),{outcome:'cancelled'});
});
for (const [label,options] of Object.entries({
  'only a permanent grant':[choices[2]],
  'no options':[], 'a malformed option id':[{...choices[0],optionId:'y\u202ees'}],
  // The answer is an id: if a permanent grant shares it, "once" is not what the CLI would record.
  'a one-time id shared with a permanent grant':[choices[0],{...choices[2],optionId:'yes'}],
  'a malformed sibling option':[choices[0],{kind:'reject_once',name:'No'}],
  'more than 32 options':[choices[0],...Array.from({length:32},(_,i)=>({optionId:'no'+i,name:'No',kind:'reject_once'}))],
  'options that are not a list':{0:choices[0],length:1},
})) test(`reviewed mode does not present a request offering ${label}`,async t=>{
  let reviews=0;const c=await fakeAgent(t,permissionTurn.replace(JSON.stringify(choices),JSON.stringify(options)),{onPermission:()=>{reviews++;return "yes";}});
  assert.deepEqual(JSON.parse(await c.prompt('b','test')),{outcome:'cancelled'});
  assert.equal(reviews,0);
});
test('a reviewed turn stops at 128 different permission requests',async t=>{
  let reviews=0;
  const c=await fakeAgent(t,`if(m.method==='session/prompt'){global.seq=0;} else if(!m.method) {assert.deepEqual(m.result.outcome,{outcome:'selected',optionId:'yes'});} else {global.seq=undefined;}
    if(global.seq!==undefined){const id=++global.seq;return send({id,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'c'+id,title:'Read notes',kind:'read',rawInput:{path:'/notes.txt'}},options:${JSON.stringify(choices)}}});}`+configTurn,{onPermission:()=>{reviews++;return 'yes';}});
  await assert.rejects(c.prompt('b','hello'),/excessive/i);assert.equal(reviews,128);
});
test('reviewed mode cancels a request that arrives while no prompt is running',async t=>{
  const c=await fakeAgent(t,`
    const ask=id=>send({id,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'c',title:'Edit',kind:'edit'},options:${JSON.stringify(choices)}}});
    if(m.method==='session/set_config_option'){ask('early');current=p.value;return reply({configOptions:config()});}
    if(!m.method&&m.id==='early'){global.early=m.result.outcome.outcome;return;}
    if(m.method==='session/prompt'){update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:String(global.early)}});return reply({stopReason:'end_turn'});}`,{onPermission:()=>'yes'});
  assert.equal(await c.prompt('b','test'),'cancelled');
});
for (const [name, updates, expected] of [
  ['input byte budget', `for(let i=0;i<10;i++)update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'é'.repeat(480*1024)}});`, /input budget/i],
  ['response chunk budget', `for(let i=0;i<8193;i++)update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'x'}});`, /response.*limit/i],
  ['parallel tool budget', `for(let i=0;i<1025;i++)update({sessionUpdate:'tool_call',toolCallId:'tool-'+i});`, /tool.*limit/i],
  ['tool identity budget', `update({sessionUpdate:'tool_call',toolCallId:'x'.repeat(1024)});`, /tool.*limit/i],
]) test(`ACP independently bounds ${name}`,async t=>{
  const c=await fakeAgent(t,`if(m.method==='session/prompt'){${updates} return reply({stopReason:'end_turn'});}`+configTurn,{onPermission:()=>'no'});
  await assert.rejects(c.prompt('b','hello'), e=>e.reason==='limit' && expected.test(e.message));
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
test('allowActions is rejected before any spawn, even with an injected launcher or reviewer', async()=>{
  for (const reviewer of [undefined, ()=>'yes']) {
    let spawned=false;
    await assert.rejects(connect({executable:'not-an-actual-acp-agent',cwd:process.cwd(),allowActions:true,
      onPermission:reviewer,canGrant:()=>true,spawnImpl(){spawned=true;throw Error('spawn reached');}}),{code:'ACP_REVIEW_REQUIRED'});
    assert.equal(spawned,false);
  }
});
test('stock launcher also refuses allowActions before starting ACP',async()=>{
  await assert.rejects(connect({executable:'not-an-actual-acp-agent',cwd:process.cwd(),allowActions:true}),{code:'ACP_REVIEW_REQUIRED'});
});
for (const action of ['stop','abort','unresponsive stop']) test(`${action} closes a real long-lived descendant even after the ACP peer exits`,{timeout:15000},async t=>{
  // The descendant reports readiness directly over loopback and stays alive even
  // after stdin EOF and the ACP peer's normal exit. The socket is also the test's
  // safe cleanup handle if the regression reappears: never signal an observed PID.
  const net=require('node:net'), server=net.createServer(), connected=Promise.withResolvers();
  const sockets=new Set(); server.on('connection',s=>{sockets.add(s); s.once('data',()=>connected.resolve(s));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{for(const s of sockets)s.destroy();server.close();});
  const leaf=`const s=require('node:net').connect(${server.address().port},'127.0.0.1',()=>s.write('ready')); s.on('close',()=>process.exit());setTimeout(()=>process.exit(),60000).unref();`; // failsafe outside every test deadline; it cannot satisfy the death assertion
  const controller=new AbortController();
  const stages=[]; const note=x=>{if(stages.length<16)stages.push(x);};
  let phase='ACP handshake';
  // Give each stalled phase a useful failure before node:test cancels it. Keep
  // the original outer deadline and the independent 1.5s descendant assertion.
  let timer;
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{
    const error=Error(`${phase} stalled; guardian stages: ${stages.join(', ')||'none'}`);
    reject(error);controller.abort();
  },13500);});
  t.after(()=>clearTimeout(timer));
  const c=await Promise.race([deadline,fakeAgent(t,`if(m.method==='initialize'){require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(leaf)}],{stdio:'ignore'}).unref();if(${action==='unresponsive stop'}) setInterval(()=>{},10000);}`,{signal:controller.signal},child=>{
    child.once('spawn',()=>note('spawn'));child.once('exit',(code,sig)=>note(`exit:${code??sig}`));
    child.stdout.once('data',()=>note('protocol-output'));
  },{onGuardianStage:note})]);
  phase='descendant readiness';const s=await Promise.race([connected.promise,deadline]);
  assert.equal(s.destroyed,false,'descendant must still be connected when teardown starts');
  // Windows can report a reset before close when the Job kills the socket owner.
  // A reset alone is not success: the same close event and deadline are required.
  let socketError; s.once('error',error=>{socketError=error;});
  const gone=new Promise(resolve=>s.once('close',()=>resolve(true)));
  phase='guardian termination';if(action==='abort')controller.abort(); await Promise.race([c.close(),deadline]);
  clearTimeout(timer);
  const timeout=AbortSignal.timeout(1500);
  assert.equal(await Promise.race([gone,new Promise(resolve=>timeout.addEventListener('abort',()=>resolve(false),{once:true}))]),true,'owned descendant survived close');
  if(socketError && !(process.platform==='win32' && socketError.code==='ECONNRESET')) throw socketError;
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
  ['oversized diff',{kind:'edit',content:[{type:'diff',path:'/docs/a.txt',oldText:'a'.repeat(9000),newText:'b'.repeat(9000)}]},null],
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
const longTurn=`
  if(m.method==='session/set_config_option'){current=p.value;return reply({configOptions:config()});}
  if(m.method==='session/prompt'){global.turn=m.id;return send({method:'x/started'});}
  if(m.method==='x/work')return update({sessionUpdate:'tool_call_update',toolCallId:'t',status:'in_progress'});
  if(m.method==='x/say')return update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'still working'}});
  if(m.method==='x/finish')return send({id:global.turn,result:{stopReason:'end_turn'}});`;
const seen=(child,marker)=>new Promise(resolve=>{const on=d=>{if(String(d).includes(marker)){child.stdout.off('data',on);resolve();}};child.stdout.on('data',on);});
const tell=(child,method)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method})+'\n');
// What the CLI is doing, for display: its thoughts and each tool step.
const activityTurn=`
  if(m.method==='session/set_config_option'){current=p.value;return reply({configOptions:config()});}
  if(m.method==='session/prompt'){global.turn=m.id;
    update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Thinking about it.'}});
    update({sessionUpdate:'tool_call',toolCallId:'t1',title:'git status\\n--short',status:'in_progress',kind:'execute'});
    update({sessionUpdate:'tool_call_update',toolCallId:'t1',status:'completed'});
    update({sessionUpdate:'tool_call',toolCallId:'zz',title:'other session',status:'in_progress'},'elsewhere');
    update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Done thinking.'}});
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'answer'}});
    return reply({stopReason:'end_turn'});}`;
test('the CLI\'s thoughts and tool steps are reported as activity, for this session only',async t=>{
  const activity=[];const c=await fakeAgent(t,activityTurn,{onActivity:a=>activity.push(a)});
  assert.equal(await c.prompt('b','work'),'answer');
  assert.deepEqual(activity.map(a=>a.type),['thought','tool','tool','thought']);
  assert.equal(activity[0].text,'Thinking about it.'); assert.equal(activity[2].status,'completed'); assert.doesNotMatch(activity[1].title,/\n/); assert.match(activity[1].title,/git status/);
  assert.ok(!activity.some(a=>String(a.title).includes('other session')),'another session is not reported');
});
test('activity is not reported when the caller did not ask for it',async t=>{
  const c=await fakeAgent(t,activityTurn); assert.equal(await c.prompt('b','work'),'answer');
});
test('a reviewed turn keeps its five-minute limit',async t=>{
  let child;const c=await fakeAgent(t,longTurn,{},x=>{child=x;});
  t.mock.timers.enable({apis:['setTimeout']});
  const started=seen(child,'x/started'), turn=c.prompt('b','short task'); await started;
  t.mock.timers.tick(4*60_000); const reported=seen(child,'tool_call_update'); tell(child,'x/work'); await reported; await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(61_000); await assert.rejects(turn,/timed out/);
});
// Observed with the real CLI 1.5.19 on 29 Nov 2026 (isolated profile): session/new
// answers -32000 when signed out; `authenticate` opens the browser itself and
// stays pending until sign-in ends; closing the pipe makes it answer -32800.
const signedOut=`if(m.method==='session/new'&&!global.signedIn)return send({id:m.id,error:{code:-32000,message:'Authentication required'}});`;
const offersGoogle=`if(m.method==='initialize')return reply({protocolVersion:1,authMethods:[{id:'oauth-personal',name:'Log in with Google'}]});`;
test('a signed-out CLI is reported as needing sign-in, not as a broken connection',async t=>{
  await assert.rejects(fakeAgent(t,signedOut),{code:'AUTH_REQUIRED'});
});
test('sign-in through the CLI has no deadline of its own; the model list follows it',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let child;
  const pending=fakeAgent(t,offersGoogle+signedOut+`
    if(m.method==='authenticate'){assert.deepEqual(p,{methodId:'oauth-personal'});global.auth=m.id;return send({method:'x/auth-started'});}
    if(m.method==='x/finish'){global.signedIn=true;return send({id:global.auth,result:{}});}`,
    {authenticate:'oauth-personal'},c=>{child=c;});
  await new Promise(resolve=>child.stdout.on('data',d=>{if(String(d).includes('x/auth-started'))resolve();}));
  t.mock.timers.tick(3_600_000);
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'x/finish'})+'\n');
  assert.deepEqual((await pending).models,[{id:'a',name:'Alpha'},{id:'b',name:'Beta'}]);
});
test('a CLI that does not offer Google sign-in is not asked for it',async t=>{
  await assert.rejects(fakeAgent(t,`if(m.method==='authenticate')process.exit(44);`,{authenticate:'oauth-personal'}),{code:'AUTH_UNSUPPORTED'});
});
test('a sign-in the CLI gives up on is reported with its own words',async t=>{
  await assert.rejects(fakeAgent(t,offersGoogle+`if(m.method==='authenticate')return send({id:m.id,error:{code:-32800,message:'Sign-in was cancelled.'}});`,{authenticate:'oauth-personal'}),
    e=>e.code==='AUTH_FAILED'&&e.detail==='Sign-in was cancelled.');
});
test('cancelling while the browser sign-in is open ends the CLI',async t=>{
  const controller=new AbortController();let child,exit;
  const pending=fakeAgent(t,offersGoogle+`if(m.method==='authenticate')return send({method:'x/auth-started'});`,{authenticate:'oauth-personal',signal:controller.signal},
    c=>{child=c;exit=new Promise(resolve=>c.once('exit',resolve));});
  await new Promise(resolve=>child.stdout.on('data',d=>{if(String(d).includes('x/auth-started'))resolve();}));
  controller.abort();await assert.rejects(pending,/aborted/);await exit;
});
// The readiness test: one message on the CLI's own default model, with no power to act.
const askTurn=`
  if(m.method==='session/set_config_option'||m.method==='session/set_model')process.exit(45);
  if(m.method==='session/prompt'){global.turn=m.id;assert.deepEqual(p,{sessionId,prompt:[{type:'text',text:'ping'}]});
    return send({id:'act',method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'c',title:'Read notes',kind:'read',rawInput:{path:'/notes.txt'},locations:[{path:'/notes.txt'}]},options:${JSON.stringify(choices)}}});}
  if(!m.method&&m.id==='act'){update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:m.result.outcome.outcome+' pong'}});return send({id:global.turn,result:{stopReason:'end_turn'}});}`;
test('the readiness question uses the default model and grants nothing',async t=>{
  let reviews=0;const c=await fakeAgent(t,askTurn,{onPermission:()=>{reviews++;return 'yes';}});
  assert.equal(await c.ask('ping'),'cancelled pong');assert.equal(reviews,0);
});
test('a refused readiness question carries the CLI\'s reason',async t=>{
  const c=await fakeAgent(t,`if(m.method==='session/prompt')return send({id:m.id,error:{code:403,message:'Verify your account to continue.\\u202e'}});`);
  await assert.rejects(c.ask('ping'),e=>e.detail==='Verify your account to continue.');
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
// Behind its guardian, as in production. The client reads 'close', never the exit
// code, so a guardian that reports its child's failure code changes nothing here.
// Only the Windows guardian reports that code; the other one ends with its group.
test('a peer that fails behind its guardian still ends the turn as a disconnect',async t=>{
  let exit;
  const c=await fakeAgent(t,`if(m.method==='session/prompt')process.exit(7);`+configTurn,{},
    child=>{exit=new Promise(resolve=>child.once('exit',resolve));},{});
  await assert.rejects(c.prompt('b','hello'),/disconnected/);
  await c.close();
  if(process.platform==='win32')assert.equal(await exit,7);
});
