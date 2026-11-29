'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const cli = path.resolve(__dirname, '../bin/dshproxy.js');
test('agy status and off are offline and do not create any chat settings', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-agy-home-'));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const run = cmd => JSON.parse(execFileSync(process.execPath,[cli,'agy',cmd],{env:{...process.env,DSHPROXY_HOME:home},encoding:'utf8'}));
  assert.equal(run('status').enabled,false);
  assert.deepEqual(fs.readdirSync(home),[]);
  assert.deepEqual(run('off').models,[]);
  assert.deepEqual(fs.readdirSync(home),['antigravity-cli.json']);
});

test('discovery caches only the account catalog; off cancels a running turn and blocks later turns', async t=>{
  const provider=require('../src/antigravity-cli/provider');
  const {spawn}=require('node:child_process');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-agy-account-'));
  const key=process.platform==='win32'?'LOCALAPPDATA':'HOME', previous=process.env[key];
  process.env[key]=tmp;
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;fs.rmSync(tmp,{recursive:true,force:true});});
  const exe=process.platform==='win32'?path.join(tmp,'agy','bin','agy.exe'):path.join(tmp,'.local','bin','agy');
  fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,'unused',{mode:0o700});
  const home=path.join(tmp,'proxy');
  const start=(model,afterPrompt,onReply='')=> (actual,args,opts)=>{
    assert.equal(actual,exe);assert.deepEqual(args,['acp','--sandbox']);
    return spawn(process.execPath,['-e',`const reply=(m)=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const q=JSON.parse(s);switch(q.method){case 'initialize':return reply({id:q.id,result:{protocolVersion:1}});case 'session/new':return reply({id:q.id,result:{sessionId:'s',models:{currentModelId:'m',availableModels:[{modelId:${JSON.stringify(model)},name:'Synthetic'}]}}});case 'session/set_model':return reply({id:q.id,result:{}});case 'session/prompt':${afterPrompt||'process.exit(3)'};break;default:${onReply}}})`],opts);
  };
  const state=await provider.configure('connect',{home,spawnImpl:start('m')});
  assert.equal(state.enabled,true);assert.deepEqual(state.models,[{id:'m',name:'Synthetic'}]);
  const opts={home,expectedRevision:state.revision,modelId:'m',cwd:tmp,text:'private test phrase'};
  await assert.rejects(provider.turn({...opts,expectedRevision:'superseded',spawnImpl:()=>assert.fail('stale consent must not spawn')}),/unavailable/);
  await assert.rejects(provider.turn({...opts,spawnImpl:start('changed')}),/no longer available/);
  // The CLI asks to act mid-turn: granted once only when the caller opted in.
  const asks="global.turn=q.id;reply({id:'p',method:'session/request_permission',params:{sessionId:'s',toolCall:{toolCallId:'c',title:'Execute',kind:'execute',rawInput:{command:'synthetic-command'}},options:[{optionId:'always',name:'Always',kind:'allow_always'},{optionId:'once',name:'Once',kind:'allow_once'}]}})";
  const answered="if(q.id==='p'){reply({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:q.result.outcome.optionId||q.result.outcome.outcome}}}});reply({id:global.turn,result:{stopReason:'end_turn'}});}";
  await assert.rejects(provider.turn({...opts,allowActions:true,spawnImpl:()=>assert.fail('unattended turns must not spawn')}),/require review/);
  assert.equal(await provider.turn({...opts,spawnImpl:start('m',asks,answered)}),'cancelled');
  await assert.rejects(provider.turn({...opts,allowActions:true,onPermission:()=>'once',spawnImpl:()=>assert.fail('no ambiguous mode')}),/require review/);
  let reviews=0;
  assert.equal(await provider.turn({...opts,onPermission:request=>{reviews++;assert.match(request.summary,/synthetic-command/);return 'once'},spawnImpl:start('m',asks,answered)}),'once');
  assert.equal(reviews,1);
  const started=Promise.withResolvers();
  const turn=provider.turn({...opts,onText:()=>started.resolve(),spawnImpl:start('m',"reply({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'started'}}}})")});
  await Promise.race([started.promise,turn.then(()=>{throw Error('turn unexpectedly finished');})]);
  const stopped=assert.rejects(turn,/aborted|cancelled/i);
  await provider.configure('off',{home});await stopped;
  await assert.rejects(provider.turn({...opts,spawnImpl:()=>assert.fail('disabled must not spawn')}),/unavailable/);
  assert.doesNotMatch(fs.readFileSync(path.join(home,'antigravity-cli.json'),'utf8'),/private test phrase/);
  await provider.configure('connect',{home,spawnImpl:start('m')});
  await assert.rejects(provider.configure('connect',{home,spawnImpl(){throw Error('signed out');}}),/could not connect/i);
  assert.deepEqual(provider.status({home}).models,[], 'failed refresh must withdraw the previous account catalog');
});

test('a turn returns, or fails, only after its ACP process has closed', async t=>{
  const provider=require('../src/antigravity-cli/provider');
  const {spawn}=require('node:child_process');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-agy-closed-'));
  const key=process.platform==='win32'?'LOCALAPPDATA':'HOME', previous=process.env[key];
  process.env[key]=tmp;
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;fs.rmSync(tmp,{recursive:true,force:true});});
  const exe=process.platform==='win32'?path.join(tmp,'agy','bin','agy.exe'):path.join(tmp,'.local','bin','agy');
  fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,'unused',{mode:0o700});
  const home=path.join(tmp,'proxy');
  // A synthetic ACP agent: one model, one answer. The test keeps the process it started.
  let child;
  const start=model=>(_actual,_args,opts)=>child=spawn(process.execPath,['-e',`const reply=(m)=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const q=JSON.parse(s);switch(q.method){case 'initialize':return reply({id:q.id,result:{protocolVersion:1}});case 'session/new':return reply({id:q.id,result:{sessionId:'s',models:{currentModelId:'m',availableModels:[{modelId:${JSON.stringify(model)},name:'Synthetic'}]}}});case 'session/set_model':return reply({id:q.id,result:{}});case 'session/prompt':reply({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}});return reply({id:q.id,result:{stopReason:'end_turn'}});}})`],opts);
  const closed=()=>child.exitCode!==null||child.signalCode!==null;
  const state=await provider.configure('connect',{home,spawnImpl:start('m')});
  const opts={home,expectedRevision:state.revision,modelId:'m',cwd:tmp,text:'synthetic prompt'};
  child=null;
  assert.equal(await provider.turn({...opts,spawnImpl:start('m')}),'done');
  assert.equal(closed(),true,'the turn returned while its ACP process was still running');
  child=null;
  await assert.rejects(provider.turn({...opts,spawnImpl:start('changed')}),/no longer available/);
  assert.equal(closed(),true,'the turn failed while its ACP process was still running');
});
