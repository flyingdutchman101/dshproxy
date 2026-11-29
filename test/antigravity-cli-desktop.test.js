'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const platform = require('../src/antigravity-cli/setup-platform');
const desktop = require('../src/antigravity-cli/desktop');
const {main} = require('../src/cli');

// A private profile with no CLI installed; the real downloader and dialog are
// replaced at the platform boundary and must not be reached unless a test says so.
function profile(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-agy-'));
  const home = path.join(tmp,'profile');
  for (const [key,value] of Object.entries({HOME:tmp,LOCALAPPDATA:tmp,DSHPROXY_HOME:home})) {
    const old = process.env[key]; process.env[key]=value;
    t.after(()=>{ if(old===undefined) delete process.env[key]; else process.env[key]=old; });
  }
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const exe=path.join(tmp,'agy'), asks=[];
  t.mock.method(platform,'preflight',async({executable})=>executable);
  t.mock.method(platform,'installerInfo',()=>({version:'9.9.9',url:'https://example.invalid/agy',bytes:42,sha512:'ab',executable:exe}));
  t.mock.method(platform,'confirmSetup',async request=>{assert.ok(request.signal);asks.push({install:request.install,executable:request.executable});return false;});
  t.mock.method(platform,'install',()=>assert.fail('download without consent'));
  const run=async(argv,stdin='')=>{const lines=[];await main(argv,s=>lines.push(JSON.parse(s)),{stdin});return lines;};
  return {tmp,home,exe,asks,run};
}

test('agy plan says what setup would do and changes nothing', async t => {
  const f=profile(t), [offered]=await f.run(['agy','plan']);
  assert.deepEqual(offered.install,{version:'9.9.9',url:'https://example.invalid/agy',bytes:42,executable:f.exe});
  assert.equal(offered.installed,false);assert.equal(offered.enabled,false);assert.match(offered.consent,/^[0-9a-f]{64}$/);
  assert.equal(f.asks.length,0);assert.equal(fs.existsSync(f.home),false);
  await assert.rejects(f.run(['agy','plan','--yes']),/Usage/);
});
test('setup from a terminal asks in a system dialog; Cancel is named and leaves everything untouched', async t => {
  const f=profile(t), output=await f.run(['agy','setup']);
  assert.equal(output.length,1); assert.equal(output[0].stage,'declined'); assert.equal(output[0].enabled,false); assert.equal(output[0].installed,false);
  assert.deepEqual(f.asks,[{install:true,executable:f.exe}]); assert.equal(fs.existsSync(f.home),false);
});
test('no flag or argument stands in for the person\'s answer', async t => {
  const f=profile(t);
  for (const extra of [['--yes'],['--consent'],['--progress','--yes'],['yes']]) await assert.rejects(f.run(['agy','setup',...extra]),/Usage/);
  assert.equal(f.asks.length,0);
});
test('an answer given in the app counts only for the plan the app showed', async t => {
  const f=profile(t), [offered]=await f.run(['agy','plan']);
  const stale=await f.run(['agy','setup'],JSON.stringify({consent:'0'.repeat(64)}));
  assert.equal(stale[0].stage,'changed'); assert.equal(f.asks.length,0,'a stale answer does not fall back to another question');
  for (const input of ['allow','{"consent":true}','[]','{"consent":"'+offered.consent+'"} trailing','x'.repeat(5000)]) await assert.rejects(f.run(['agy','setup'],input),/Usage/);
  assert.equal(f.asks.length,0); assert.equal(fs.existsSync(f.home),false);
  // Windows may put a byte-order mark in front of what an app writes to a pipe.
  const marked=await f.run(['agy','setup'],'\uFEFF'+JSON.stringify({consent:'0'.repeat(64)})+'\r\n');
  assert.equal(marked[0].stage,'changed','a marked answer is read as an answer, not rejected as malformed'); assert.equal(f.asks.length,0);
  // The matching digest is accepted without a system dialog: setup goes on to the download.
  let downloads=0; t.mock.method(platform,'install',async()=>{downloads++;throw Error('offline test');});
  const accepted=await f.run(['agy','setup'],JSON.stringify({consent:offered.consent}));
  assert.equal(accepted[0].stage,'install-failed'); assert.equal(downloads,1); assert.equal(f.asks.length,0);
});
for (const reason of ['macOS root','Windows elevated','linked executable']) test(`a valid app digest does not authorize ${reason}`,async t=>{
  const f=profile(t), windows=reason==='Windows elevated';
  const link=reason==='linked executable', nativeWindows=link && process.platform==='win32';
  const io=platform.createPlatform({platform:windows||nativeWindows?'win32':'darwin',arch:'x64',home:link?f.tmp:'/Users/Test',
    env:{SystemRoot:'C:\\Windows',LOCALAPPDATA:nativeWindows?f.tmp:'C:\\Users\\Tester\\Local'},geteuid:()=>reason==='macOS root'?0:501,
    exec:async()=>({stdout:nativeWindows?'unelevated\n':''}),inspect:{lstat:async name=>({isSymbolicLink:()=>name.endsWith(nativeWindows?'agy.exe':'/agy'),isDirectory:()=>true,mode:0o755,uid:501})}});
  if(reason==='linked executable') {
    const exe=process.platform==='win32'?path.join(f.tmp,'agy/bin/agy.exe'):path.join(f.tmp,'.local/bin/agy');
    fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,'inert',{mode:0o700});
  }
  let effects=0;const deps={platformIO:{...io,install:async()=>{effects++;throw Error('inert');}},spawnImpl:()=>{effects++;throw Error('inert');}};
  const {consent,installed}=desktop.desktopPlan(deps);assert.equal(installed,link); const result=await desktop.desktopSetup({input:JSON.stringify({consent})},deps).catch(()=>({stage:'unexpected'}));
  assert.equal(effects,0);assert.equal(result.stage,reason==='linked executable'?'repair-needed':'declined');
});

test('--progress prints each step as it starts and the result last', async t => {
  const f=profile(t);
  t.mock.method(desktop,'desktopSetup',async ({input,onProgress})=>{assert.equal(input,'{"consent":"abc"}');onProgress('installing');onProgress('signing-in');return {enabled:true,stage:'ready'};});
  assert.deepEqual(await f.run(['agy','setup','--progress'],'{"consent":"abc"}'),[{progress:'installing'},{progress:'signing-in'},{enabled:true,stage:'ready'}]);
});
test('without --progress the reply is a single line', async t => {
  const f=profile(t);
  t.mock.method(desktop,'desktopSetup',async ({onProgress})=>{assert.equal(onProgress,undefined);return {stage:'declined'};});
  assert.deepEqual(await f.run(['agy','setup']),[{stage:'declined'}]);
});
for (const [code,stage,detail] of [
  ['SETUP_DECLINED','declined'],['SETUP_BUSY','busy'],['SETUP_CHANGED','changed'],['SETUP_INSTALL_FAILED','install-failed'],
  ['SETUP_SIGNIN_FAILED','sign-in-needed','Sign-in was cancelled.'],['SETUP_TIMEOUT','sign-in-needed'],['SETUP_TERMINAL_FAILED','sign-in-needed'],
  ['SETUP_VERIFICATION','verification-needed','⚠ Verification Required'],['SETUP_DISCOVERY_FAILED','no-models'],['SETUP_UNSAFE_EXECUTABLE','repair-needed'],
]) test(`${code} ends as the named stage ${stage}`, async t => {
  const f=profile(t);
  const result=await desktop.desktopSetup({},{setupImpl:async()=>{throw Object.assign(Error('private internals'),{code,...(detail?{detail}:{})});}});
  assert.equal(result.stage,stage); assert.equal(result.enabled,false); assert.equal(result.detail,detail); assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal(f.asks.length,0);
});
test('an unexpected failure is an error with a fixed message, not a stage', async t => {
  profile(t);
  await assert.rejects(desktop.desktopSetup({},{setupImpl:async()=>{throw Error('private internals /Users/someone');}}),e=>/could not finish/.test(e.message)&&!/private|someone/.test(e.message));
});
test('a finished setup says so when Harness does not have the DSHProxy plugin', async t => {
  profile(t); const ready={installed:true,enabled:true,executable:'/x/agy',revision:'r',models:[{id:'m',name:'M'}],stage:'ready'};
  const run=bundleState=>desktop.desktopSetup({},{setupImpl:async()=>ready,bundleState});
  assert.equal((await run(async()=>({bundle:'installed'}))).stage,'ready');
  for (const bundle of ['not-installed','other-folder','folder-missing']) { const result=await run(async()=>({bundle})); assert.equal(result.stage,'plugin-missing'); assert.equal(result.enabled,true); }
  assert.equal((await run(async()=>{throw Error('cannot look');})).stage,'plugin-missing','cannot promise the picker is ready without confirming its bundle');
  const flagged=await desktop.desktopSetup({},{setupImpl:async()=>({...ready,stage:'test-failed',detail:'limit'}),bundleState:async()=>({bundle:'not-installed'})});
  assert.equal(flagged.stage,'test-failed'); assert.equal(flagged.detail,'limit');
});
