'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawn} = require('node:child_process');
const {setup, plan} = require('../src/antigravity-cli/setup');
const provider = require('../src/antigravity-cli/provider');

// A scripted stand-in for Google's CLI, following what 1.5.19 was observed to do:
// session/new answers -32000 when signed out; `authenticate` signs in; the test
// message is answered by the account. Its state is a file, so it survives the
// separate processes setup starts. The real agy is never launched.
const AGENT = `
  const fs=require('node:fs'),[world,log]=process.argv.slice(1);const w=JSON.parse(fs.readFileSync(world));
  const out=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));
  require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const q=JSON.parse(s),reply=r=>out({id:q.id,...r});
    switch(q.method){
      case 'initialize':return reply({result:{protocolVersion:1,authMethods:w.offersGoogle?[{id:'oauth-personal',name:'Log in with Google'}]:[]}});
      case 'authenticate':fs.appendFileSync(log,'authenticate\\n');
        if(w.auth==='hang')return;
        if(w.auth==='fail')return reply({error:{code:-32800,message:'Sign-in was cancelled.'}});
        w.signedIn=true;fs.writeFileSync(world,JSON.stringify(w));return reply({result:{}});
      case 'session/new':if(w.broken)process.exit(1);
        if(!w.signedIn)return reply({error:{code:-32000,message:'Authentication required'}});
        return reply({result:{sessionId:'s',models:{currentModelId:'account-x',availableModels:w.models}}});
      case 'session/prompt':fs.appendFileSync(log,'test:'+q.params.prompt[0].text+'\\n');
        if(w.promptError)return reply({error:w.promptError});
        out({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:w.reply}}}});
        return reply({result:{stopReason:'end_turn'}});
      default:process.exit(19);
    }});`;

function fixture(t, world = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-setup-test-'));
  const home=path.join(tmp,'profile'), key=process.platform==='win32'?'LOCALAPPDATA':'HOME', old=process.env[key];
  process.env[key]=tmp;
  t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old; fs.rmSync(tmp,{recursive:true,force:true});});
  const exe=process.platform==='win32'?path.join(tmp,'agy/bin/agy.exe'):path.join(tmp,'.local/bin/agy');
  const place=()=>{fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,'marker',{mode:0o700});};
  const worldFile=path.join(tmp,'world.json'), logFile=path.join(tmp,'agent.log');
  const set=change=>fs.writeFileSync(worldFile,JSON.stringify({...(fs.existsSync(worldFile)?JSON.parse(fs.readFileSync(worldFile)):{signedIn:true,offersGoogle:true,reply:'OK',models:[{modelId:'account-x',name:'Account X'}]}),...change}));
  set(world); fs.writeFileSync(logFile,'');
  const calls=[], asked=[], progress=[];
  const info={version:'9.9.9',url:'https://example.invalid/official-installer',bytes:123,sha512:'ab',executable:exe};
  const platformIO={preflight:async({executable})=>executable,installerInfo:()=>info,async install(){calls.push('install');place();return {executable:exe};},async signIn(){calls.push('terminal');set({signedIn:true});}};
  const spawnImpl=(_exe,_args,opts)=>{calls.push('cli');return spawn(process.execPath,['-e',AGENT,worldFile,logFile],opts);};
  const go=(opts={},timing={})=>setup({home,consent:disclosure=>{asked.push(disclosure);return true;},onProgress:stage=>progress.push(stage),...opts},{platformIO,spawnImpl,retryMs:1,...timing});
  return {calls,asked,progress,go,place,set,home,exe,info,platformIO,spawnImpl,agent:()=>fs.readFileSync(logFile,'utf8').split('\n').filter(Boolean)};
}
const enabled=f=>provider.status({home:f.home}).enabled;

test('a first use asks once, installs, signs in through the browser, tests, and enables the account',async t=>{
  const f=fixture(t,{signedIn:false});
  const result=await f.go();
  assert.equal(result.stage,'ready'); assert.deepEqual(result.models,[{id:'account-x',name:'Account X'}]); assert.equal(result.enabled,true);
  assert.equal(f.asked.length,1,'one consent for the whole setup');
  assert.deepEqual(f.calls,['install','cli','cli']); assert.deepEqual(f.agent(),['authenticate','test:Reply with only the word OK.']);
  assert.deepEqual(f.progress,['installing','checking','signing-in','testing']);
  const before=[...f.calls]; assert.equal((await f.go()).stage,'ready'); assert.deepEqual(f.calls,before); assert.equal(f.asked.length,1,'an enabled connection is not set up again');
});
test('the consent discloses the pinned download, or the existing program, bound to a digest of exactly that',async t=>{
  const f=fixture(t), offered=plan({home:f.home},{platformIO:f.platformIO});
  assert.deepEqual(offered.install,{version:'9.9.9',url:'https://example.invalid/official-installer',bytes:123,executable:f.exe}); assert.match(offered.consent,/^[0-9a-f]{64}$/);
  await f.go(); assert.deepEqual(f.asked[0].install,offered.install); assert.equal(f.asked[0].executable,f.exe); assert.equal(f.asked[0].consent,offered.consent);
  const g=fixture(t); g.place(); const existing=plan({home:g.home},{platformIO:g.platformIO});
  assert.equal(existing.install,null); assert.equal(existing.executable,g.exe); assert.notEqual(existing.consent,offered.consent);
  g.info.bytes=124; g.platformIO.installerInfo=()=>{throw Error('not consulted when installed');}; assert.equal(plan({home:g.home},{platformIO:g.platformIO}).consent,existing.consent);
  f.info.bytes=124; assert.equal(plan({home:f.home},{platformIO:f.platformIO}).install,null,'already installed by the run above');
});
for (const answer of [false,'yes',1,undefined,null]) test(`anything but an explicit yes (${answer}) declines: no download, no program started, nothing saved`,async t=>{
  const f=fixture(t);await assert.rejects(f.go({consent:()=>answer}),{code:'SETUP_DECLINED'});assert.deepEqual(f.calls,[]);assert.equal(fs.existsSync(f.home),false);assert.deepEqual(f.progress,[]);
});
test('an installed, signed-in CLI needs one consent and one program run',async t=>{
  const f=fixture(t);f.place();assert.equal((await f.go()).stage,'ready');assert.equal(f.asked[0].install,null);assert.deepEqual(f.calls,['cli']);assert.deepEqual(f.progress,['checking','testing']);
});
for (const [label,world] of Object.entries({
  'a notice in place of an answer':{reply:'\n⚠ Verification Required\n'},
  'a refusal of the request':{promptError:{code:403,message:'Verify your account to continue.'}},
})) test(`Google asking for account verification (${label}) is named and the models are not offered`,async t=>{
  const f=fixture(t,world);f.place();
  await assert.rejects(f.go(),e=>e.code==='SETUP_VERIFICATION'&&/verif/i.test(e.detail)&&e.detail.length<=200);
  assert.equal(enabled(f),false);
});
test('a negative sentence containing OK is not a successful readiness probe',async t=>{
  const f=fixture(t,{reply:'Not OK'});f.place();assert.equal((await f.go()).stage,'test-failed');
  const before=[...f.calls];assert.equal((await f.go()).stage,'test-failed');assert.deepEqual(f.calls,before);
});
test('independent processes and different profiles share one setup lease until its owner exits',async t=>{
  const f=fixture(t);f.place();
  const child=spawn(process.execPath,['-e',`require(process.argv[1]).setup({home:process.argv[2],consent:()=>{process.send('asked');return new Promise(()=>{})}});setInterval(()=>{},60000)`,require.resolve('../src/antigravity-cli/setup'),f.home+'-other'],{stdio:['ignore','ignore','pipe','ipc']});
  const exit=new Promise(resolve=>child.once('exit',resolve));t.after(async()=>{if(child.exitCode===null&&child.signalCode===null) child.kill();await exit});
  await Promise.race([new Promise(resolve=>child.once('message',resolve)),exit.then(()=>{throw Error('setup owner exited early')})]);
  // Simulate a dialog open for days; the filelock default is only 30 seconds.
  const lease=path.join(path.dirname(f.home),'.dshproxy-agy-setup.lock');
  const held=JSON.parse(fs.readFileSync(lease));fs.writeFileSync(lease,JSON.stringify({...held,at:Date.now()-7*86400_000}));
  await assert.rejects(f.go({consent:()=>false}),{code:'SETUP_BUSY'});child.kill();await exit;
  await assert.rejects(f.go({consent:()=>false}),{code:'SETUP_DECLINED'});
});
test('an unexpected test reply still connects, and is reported in Google\'s words',async t=>{
  const f=fixture(t,{reply:'You have reached your limit.\u202e'});f.place();
  const result=await f.go();assert.equal(result.stage,'test-failed');assert.equal(result.detail,'You have reached your limit.');assert.equal(result.enabled,true);
});
test('a test message that gets no usable answer still connects and says so',async t=>{
  const f=fixture(t,{promptError:{code:500}});f.place();
  const result=await f.go();assert.equal(result.stage,'test-failed');assert.equal(result.detail,'');assert.equal(result.enabled,true);
});
test('a sign-in the CLI gives up on is reported once and enables nothing',async t=>{
  const f=fixture(t,{signedIn:false,auth:'fail'});f.place();
  await assert.rejects(f.go(),{code:'SETUP_SIGNIN_FAILED',detail:'Sign-in was cancelled.'});
  assert.deepEqual(f.agent(),['authenticate']);assert.deepEqual(f.calls,['cli','cli']);assert.equal(enabled(f),false);
});
test('a CLI without browser sign-in falls back to its terminal, opened once, and waits for it',async t=>{
  const f=fixture(t,{signedIn:false,offersGoogle:false});f.place();
  assert.equal((await f.go()).stage,'ready');assert.equal(f.calls.filter(c=>c==='terminal').length,1);assert.deepEqual(f.agent(),['test:Reply with only the word OK.']);
});
test('a terminal sign-in that is never finished ends as sign-in still needed',async t=>{
  const f=fixture(t,{signedIn:false,offersGoogle:false});f.place();f.platformIO.signIn=async()=>f.calls.push('terminal');
  await assert.rejects(f.go({}, {retryMs:1000,signInTimeoutMs:60}),{code:'SETUP_TIMEOUT'});assert.equal(f.calls.filter(c=>c==='terminal').length,1);assert.equal(enabled(f),false);
});
test('a terminal that cannot be opened is reported, with nothing enabled',async t=>{
  const f=fixture(t,{signedIn:false,offersGoogle:false});f.place();f.platformIO.signIn=async()=>{throw Error('private');};
  await assert.rejects(f.go(),{code:'SETUP_TERMINAL_FAILED'});assert.equal(enabled(f),false);
});
test('cancelling while the browser sign-in is open stops waiting and enables nothing',async t=>{
  const f=fixture(t,{signedIn:false,auth:'hang'});f.place();const c=new AbortController();
  const running=f.go({signal:c.signal,onProgress:stage=>{if(stage==='signing-in')setTimeout(()=>c.abort(),50);}});
  await assert.rejects(running);assert.equal(enabled(f),false);assert.deepEqual(f.calls,['cli','cli'],'a cancelled sign-in must not open a terminal instead');
});
test('a CLI that cannot list models is not mistaken for a signed-out one',async t=>{
  const f=fixture(t,{broken:true});f.place();
  await assert.rejects(f.go(),{code:'SETUP_DISCOVERY_FAILED'});assert.deepEqual(f.calls,['cli']);assert.deepEqual(f.agent(),[]);
});
test('an empty model list is reported as such',async t=>{
  const f=fixture(t,{models:[]});f.place();await assert.rejects(f.go(),{code:'SETUP_DISCOVERY_FAILED'});assert.equal(enabled(f),false);
});
test('a catalog that cannot be stored does not ask the person to sign in',async t=>{
  const f=fixture(t);f.place();fs.writeFileSync(f.home,'not a directory');await assert.rejects(f.go());assert.deepEqual(f.calls,['cli']);assert.deepEqual(f.agent(),['test:Reply with only the word OK.']);
});
test('a changed installation receipt is not permission to run another executable',async t=>{const f=fixture(t);f.platformIO.install=async()=>{f.place();return {executable:'/other/agy'};};await assert.rejects(f.go(),{code:'SETUP_CHANGED'});assert.deepEqual(f.calls,[]);});
test('installation failure is reported safely and never starts the CLI',async t=>{const f=fixture(t);f.platformIO.install=async()=>{throw Error('private downloader diagnostics');};await assert.rejects(f.go(),e=>e.code==='SETUP_INSTALL_FAILED'&&!e.message.includes('private'));assert.deepEqual(f.calls,[]);});
test('a parallel setup does not present a second consent',async t=>{const f=fixture(t),entered=Promise.withResolvers(),answer=Promise.withResolvers();const first=f.go({consent:()=>{entered.resolve();return answer.promise;}});await entered.promise;await assert.rejects(f.go(),{code:'SETUP_BUSY'});answer.resolve(false);await assert.rejects(first,{code:'SETUP_DECLINED'});assert.deepEqual(f.calls,[]);});
test('turning the integration off while the consent is open supersedes the answer',async t=>{const f=fixture(t);await assert.rejects(f.go({consent:async()=>{await provider.configure('off',{home:f.home});return true;}}),{code:'SETUP_CHANGED'});assert.deepEqual(f.calls,[]);});
test('cancelling while Windows retries a busy catalog destination cannot enable it',async t=>{const f=fixture(t);f.place();const c=new AbortController(),rename=fs.renameSync,dest=path.join(f.home,'antigravity-cli.json');let busy=false;t.mock.method(fs,'renameSync',(a,b)=>{if(b===dest&&!busy){busy=true;c.abort();throw Object.assign(Error('busy'),{code:'EBUSY'});}return rename(a,b);});await assert.rejects(f.go({signal:c.signal}));assert.ok(busy);assert.equal(enabled(f),false);});
test('setup releases the CLI before removing its working directory',async t=>{
  const f=fixture(t);f.place();let cwd,exitedWithCwd=false;
  const spawnImpl=(exe,args,opts)=>{cwd=opts.cwd;const child=f.spawnImpl(exe,args,opts);child.once('exit',()=>{exitedWithCwd=fs.existsSync(cwd);});return child;};
  assert.ok((await f.go({}, {spawnImpl})).enabled);
  assert.equal(exitedWithCwd,true,'the child must exit before cleanup removes its cwd');assert.equal(fs.existsSync(cwd),false);
});

test('a changed checked executable is not launched after approval',async t=>{
  const f=fixture(t);f.place();let changed=false;
  f.platformIO.preflight=async()=>changed?'different-validated-program':f.exe;
  await assert.rejects(f.go({onProgress:stage=>{if(stage==='checking')changed=true;}}),{code:'SETUP_CHANGED'});
  assert.deepEqual(f.calls,[]);assert.equal(enabled(f),false);
});
