'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawn} = require('node:child_process');
const {setup} = require('../src/antigravity-cli/setup');
const provider = require('../src/antigravity-cli/provider');
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-setup-test-'));
  const home=path.join(tmp,'profile'), key=process.platform==='win32'?'LOCALAPPDATA':'HOME', old=process.env[key];
  process.env[key]=tmp;
  t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old; fs.rmSync(tmp,{recursive:true,force:true});});
  const exe=process.platform==='win32'?path.join(tmp,'agy/bin/agy.exe'):path.join(tmp,'.local/bin/agy');
  const place=()=>{fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,'marker',{mode:0o700});};
  const calls=[]; let ready=true;
  const platformIO={installerInfo:()=>({url:'https://example.invalid/official-installer',executable:exe}),async install(){calls.push('install');place();return {executable:exe};},async signIn(){calls.push('signIn');ready=true;}};
  const spawnImpl=(_exe,_args,opts)=>{calls.push('discover');return spawn(process.execPath,['-e',ready?`require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const q=JSON.parse(s);if(q.method==='session/prompt')process.exit(19);console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result:q.method==='initialize'?{protocolVersion:1}:{sessionId:'s',models:{availableModels:[{modelId:'account-x',name:'Account X'}]}}}));})`:'process.exit(1)'],opts);};
  const go=(opts={},timing={})=>setup({home,onInstall:()=>{calls.push('allowInstall');return true;},onSignIn:()=>{calls.push('allowSignIn');return true;},onConnect:()=>{calls.push('allowConnect');return true;},...opts},{platformIO,spawnImpl,retryMs:1,...timing});
  return {calls,go,place,home,platformIO,signedOut(){ready=false;}};
}
test('declined install does not write state, download, launch or discover',async t=>{
  const f=fixture(t);await assert.rejects(f.go({onInstall:()=> 'yes'}),{code:'SETUP_DECLINED'});assert.deepEqual(f.calls,[]);assert.equal(fs.existsSync(f.home),false);
});
test('a changed installation receipt is not permission to run another executable',async t=>{const f=fixture(t);f.platformIO.install=async()=>{f.place();return {executable:'/other/agy'};};await assert.rejects(f.go(),{code:'SETUP_CHANGED'});assert.deepEqual(f.calls,['allowInstall']);});
test('a catalog storage failure must not ask the user to sign in',async t=>{const f=fixture(t);f.place();fs.writeFileSync(f.home,'not a directory');await assert.rejects(f.go({}, {signInTimeoutMs:45}));assert.deepEqual(f.calls,['allowConnect','discover']);});
test('installation failure is reported safely and never starts discovery',async t=>{const f=fixture(t);f.platformIO.install=async()=>{throw Error('private downloader diagnostics');};await assert.rejects(f.go(),e=>e.code==='SETUP_INSTALL_FAILED'&&!e.message.includes('private'));assert.deepEqual(f.calls,['allowInstall']);});
test('first use installs once, opens sign-in only when necessary, and enables account models',async t=>{
  const f=fixture(t);f.signedOut();assert.deepEqual((await f.go()).models,[{id:'account-x',name:'Account X'}]);assert.deepEqual(f.calls,['allowInstall','install','discover','allowSignIn','signIn','discover']);
  const before=[...f.calls];assert.ok((await f.go()).enabled);assert.deepEqual(f.calls,before);
});
test('unfinished Google sign-in times out without enabling or repeatedly opening terminals',async t=>{const f=fixture(t);f.place();f.signedOut();f.platformIO.signIn=async()=>f.calls.push('signIn');await assert.rejects(f.go({}, {retryMs:1000,signInTimeoutMs:60}),{code:'SETUP_TIMEOUT'});assert.equal(f.calls.filter(c=>c==='signIn').length,1);assert.equal(provider.status({home:f.home}).enabled,false);});
test('cancelling while Windows retries a busy catalog destination cannot enable it',async t=>{const f=fixture(t);f.place();const c=new AbortController(),rename=fs.renameSync,dest=path.join(f.home,'antigravity-cli.json');let busy=false;t.mock.method(fs,'renameSync',(a,b)=>{if(b===dest&&!busy){busy=true;c.abort();throw Object.assign(Error('busy'),{code:'EBUSY'});}return rename(a,b);});await assert.rejects(f.go({signal:c.signal}));assert.ok(busy);assert.equal(provider.status({home:f.home}).enabled,false);assert.deepEqual(f.calls,['allowConnect','discover']);});
test('a parallel setup does not present a second installation prompt',async t=>{const f=fixture(t),entered=Promise.withResolvers(),answer=Promise.withResolvers();const first=f.go({onInstall:()=>{entered.resolve();return answer.promise;}});await entered.promise;await assert.rejects(f.go(),{code:'SETUP_BUSY'});answer.resolve(false);await assert.rejects(first,{code:'SETUP_DECLINED'});assert.deepEqual(f.calls,[]);});
test('setup releases the discovery child before removing its working directory',async t=>{
  const f=fixture(t);f.place();let cwd,exitedWithCwd=false;
  const spawnImpl=(_exe,_args,opts)=>{
    cwd=opts.cwd;
    const child=spawn(process.execPath,['-e',`require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const q=JSON.parse(s);console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result:q.method==='initialize'?{protocolVersion:1}:{sessionId:'s',models:{availableModels:[{modelId:'x',name:'X'}]}}}));});setInterval(()=>{},10000);`],opts);
    child.once('exit',()=>{exitedWithCwd=fs.existsSync(cwd);});return child;
  };
  assert.ok((await f.go({}, {spawnImpl})).enabled);
  assert.equal(exitedWithCwd,true,'the child must exit before cleanup removes its cwd');
  assert.equal(fs.existsSync(cwd),false);
});
test('already installed connects without installer or sign-in when signed in',async t=>{const f=fixture(t);f.place();assert.ok((await f.go()).enabled);assert.deepEqual(f.calls,['allowConnect','discover']);});
test('turning off while installation consent is visible supersedes old answer',async t=>{const f=fixture(t);await assert.rejects(f.go({onInstall:async()=>{await provider.configure('off',{home:f.home});return true;}}),{code:'SETUP_CHANGED'});assert.deepEqual(f.calls,[]);});
test('cancelling during sign-in cannot enable the models',async t=>{const f=fixture(t);f.place();f.signedOut();const c=new AbortController();f.platformIO.signIn=async()=>c.abort();await assert.rejects(f.go({signal:c.signal}));assert.equal(provider.status({home:f.home}).enabled,false);assert.deepEqual(f.calls,['allowConnect','discover','allowSignIn']);});
