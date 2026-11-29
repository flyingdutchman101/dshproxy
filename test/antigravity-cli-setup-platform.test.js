'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const platform = require('../src/antigravity-cli/setup-platform');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {gzipSync} = require('node:zlib');
const directoryIO={lstat:async()=>({isSymbolicLink:()=>false,isDirectory:()=>true,uid:501,mode:0o755})};

// Minimal USTAR archive of inert bytes (no fixture payload is ever executed).
function archive(name,body) {
  const h=Buffer.alloc(512); h.write(name); h.write('0000700\0',100);h.write('0000000\0',108);h.write('0000000\0',116);
  h.write(body.length.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);h.fill(32,148,156);h.write('0',156);h.write('ustar\0',257);h.write('00',263);
  h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);
  return gzipSync(Buffer.concat([h,body,Buffer.alloc((512-body.length%512)%512+1024)]));
}
async function fixture(t,fetchOverride,extras={}) {
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'dshproxy-fake-setup-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const win=process.platform==='win32',name=win?'win32':'darwin';
  const body=Buffer.from('inert test artifact'),bytes=win?body:archive('antigravity',body),calls=[];
  const p=platform.createPlatform({platform:name,arch:'arm64',home,env:{LOCALAPPDATA:home,SystemRoot:'C:\\Windows'},exec:async()=>({stdout:'unelevated\n'}),
    pins:{[name+'-arm64']:['fixture/payload',bytes.length,createHash('sha512').update(bytes).digest('hex')]},
    fetchImpl:async(url,options)=>{calls.push({url,options});return fetchOverride?fetchOverride(bytes):new Response(bytes);},...extras});
  return {home,p,body,calls};
}

test('install disclosure identifies the pinned native Google object, digest and byte bound offline',()=>{
  if (!['darwin','win32'].includes(process.platform)) return assert.throws(()=>platform.installerInfo(),/unsupported/i);
  const info=platform.installerInfo();assert.equal(info.version,'1.5.19');assert.match(info.url,/^https:\/\/storage\.googleapis\.com\/antigravity-public\/antigravity-cli\/1\.5\.19-/);
  assert.match(info.sha512,/^[\da-f]{128}$/);assert.ok(info.bytes>0 && info.bytes<300_000_000);
});
test('pins all four releases and refuses unsupported combinations',()=>{
  for (const platformName of ['darwin','win32']) for (const arch of ['arm64','x64']) {
    const p=platform.createPlatform({platform:platformName,arch,home:'/private/test',env:{LOCALAPPDATA:'C:\\Users\\Tester\\AppData\\Local'}});
    const info=p.installerInfo();assert.equal(info.sha512.length,128);assert.match(info.url,/^https:\/\/storage\.googleapis\.com\/antigravity-public\//);
  }
  assert.throws(()=>platform.createPlatform({platform:'linux'}).installerInfo(),/unsupported/i);
});
test('installs only the exact verified binary with no clobber, launch or leftover staging',async t=>{
  const {p,body,calls}=await fixture(t);const info=p.installerInfo();await p.install({});
  assert.deepEqual(await fs.readFile(info.executable),body);if(process.platform!=='win32')assert.equal((await fs.stat(info.executable)).mode&0o777,0o700); // Windows uses inherited per-user ACLs.
  assert.deepEqual(await fs.readdir(path.dirname(info.executable)),[path.basename(info.executable)]);assert.equal(calls.length,1);assert.equal(calls[0].options.redirect,'error');
  await assert.rejects(p.install({}),/exist/i);assert.deepEqual(await fs.readFile(info.executable),body);assert.equal(calls.length,1);
});
for (const [name,respond,error] of [
  ['digest',b=>new Response(Buffer.alloc(b.length)),/digest|checksum/i],
  ['excess bytes',b=>new Response(Buffer.alloc(b.length+1)),/size|limit/i],
  ['redirect',()=>new Response(null,{status:302,headers:{Location:'https://example.invalid/'}}),/download|redirect/i]
])test(`rejects ${name} and cleans private staging`,async t=>{
  const {p}=await fixture(t,respond);await assert.rejects(p.install({}),error);
  assert.deepEqual(await fs.readdir(path.dirname(p.installerInfo().executable)),[]);
});
test('pre-aborted install makes no request',async t=>{
  const {p,calls}=await fixture(t); await assert.rejects(p.install({signal:AbortSignal.abort()}),/abort/i);assert.equal(calls.length,0);
});
for(const name of ['darwin','win32'])test(`opens a visible native ${name} terminal for bare CLI, no prompt or parent credentials`,async()=>{
  const calls=[];const env={LOCALAPPDATA:'C:\\Users\\Some User\\AppData\\Local',SystemRoot:'C:\\Windows',FAKE_API_KEY:'do-not-pass'};
  const p=platform.createPlatform({platform:name,arch:'arm64',home:'/Users/Some User',env,inspect:directoryIO,geteuid:()=>501,checkExe:async()=>{},exec:async(...args)=>args[1].at(-1).includes('GetCurrent()')?{stdout:'unelevated\n'}:calls.push(args)});
  const {executable}=p.installerInfo();await p.signIn({executable});assert.equal(calls.length,1);
  const [command,args,options]=calls[0];assert.equal(options.shell,false);assert.ok(options.timeout<=10000);assert.ok(!('FAKE_API_KEY' in options.env));
  if(name==='darwin'){assert.equal(command,'/usr/bin/open');assert.deepEqual(args,['-a','/System/Applications/Utilities/Terminal.app',executable]);}
  else {assert.equal(command,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');assert.equal(options.env.DSHPROXY_AGY_SIGNIN,executable);assert.ok(args.includes('-NoProfile'));assert.match(args.at(-1),/Start-Process -FilePath \$env:DSHPROXY_AGY_SIGNIN/);assert.ok(!args.at(-1).includes(executable));}
  await assert.rejects(p.signIn({executable:'relative/agy'}),/untrusted|path/i);assert.equal(calls.length,1);
  await assert.rejects(p.signIn({executable,signal:AbortSignal.abort()}),/abort/i);assert.equal(calls.length,1);
});
test('discloses accented and CJK homes exactly while rejecting invisible characters',async()=>{
  for(const [user,ok] of [['André张',true],['Andre\u0301',true],['Name\nInjected',false],['name\u202etxt',false],['张\u200b',false],['A\ufe0f',false]]) {
    const home='/Users/'+user,messages=[];const p=platform.createPlatform({platform:'darwin',arch:'arm64',home,geteuid:()=>501,inspect:directoryIO,exec:async(cmd,args,opts)=>{messages.push(opts.env.DSHPROXY_AGY_DISCLOSURE);return {stdout:'allow\n'};}});
    assert.equal(await p.confirmSetup({install:true}),ok);assert.equal(messages.length,ok?1:0);if(ok)assert.ok(messages[0].includes(home+'/.local/bin/agy'));
  }
});
test('a Homebrew launcher discloses and opens only the trusted regular Cellar target; unsafe links explain recovery',async()=>{
  const exe='/opt/homebrew/bin/agy';let resolved='/opt/homebrew/Cellar/agy/1/bin/agy';const calls=[];
  const p=platform.createPlatform({platform:'darwin',arch:'arm64',home:'/Users/Test',geteuid:()=>501,inspect:{
    lstat:async name=>({isDirectory:()=>name!==resolved && name!==exe,isFile:()=>name===resolved,isSymbolicLink:()=>name===exe,uid:501,gid:80,mode:0o755}),
    realpath:async()=>resolved,access:async()=>{}},exec:async(cmd,args,opts)=>{calls.push({cmd,args,opts});return {stdout:'allow\n'};}});
  assert.equal(await p.confirmSetup({install:false,executable:exe}),true);assert.ok(calls.at(-1).opts.env.DSHPROXY_AGY_DISCLOSURE.includes(resolved));
  await p.signIn({executable:exe});assert.equal(calls.at(-1).args.at(-1),resolved);
  resolved='/tmp/agy';const count=calls.length;await assert.rejects(p.confirmSetup({install:false,executable:exe}),{code:'SETUP_UNSAFE_EXECUTABLE',message:/reinstall/i});assert.equal(calls.length,count);
  await assert.rejects(p.signIn({executable:exe}),/reinstall/i);
});
test('pre-elevated macOS denies without GUI and Windows tests the actual token before the dialog',async()=>{
  let calls=0;const m=platform.createPlatform({platform:'darwin',arch:'arm64',home:'/Users/test',geteuid:()=>0,exec:async()=>{calls++;return {stdout:'allow\n'};}});
  assert.equal(await m.confirmSetup({install:true}),false);assert.equal(calls,0);
  const w=platform.createPlatform({platform:'win32',arch:'x64',env:{SystemRoot:'C:\\Windows',LOCALAPPDATA:'C:\\Users\\T\\Local'},exec:async(cmd,args)=>{
    const script=args.at(-1);assert.match(script,/GetCurrent\(\)/);assert.match(script,/IsInRole\(.*Administrator\).*exit 1/s);assert.doesNotMatch(script,/MessageBox/);calls++;return {stdout:''};}});
  assert.equal(await w.confirmSetup({install:true}),false);assert.equal(calls,1);
});
// One question covers the whole setup (spec 0022). It must still be answerable
// long after it appeared: the first live run lost three dialogs that removed
// themselves after 85 seconds.
for(const name of ['darwin','win32'])test(`native ${name} consent is one lasting question that names every step and accepts only an explicit yes`,async()=>{
  let result='allow\n';const calls=[];
  const p=platform.createPlatform({platform:name,arch:'x64',home:'/Users/Example',inspect:directoryIO,geteuid:()=>501,env:{LOCALAPPDATA:'C:\\Users\\Example\\AppData\\Local',SystemRoot:'C:\\Windows'},checkExe:async()=>{},exec:async(cmd,args,options)=>{
    if(args.at(-1).includes('GetCurrent()'))return {stdout:'unelevated\n'};
    calls.push({cmd,args,options});if(result instanceof Error) throw result;return {stdout:result};
  }});
  const info=p.installerInfo();for(const install of [true,false]){
    assert.equal(await p.confirmSetup({install,executable:info.executable}),true);
    const {cmd,args,options}=calls.at(-1);assert.match(cmd,name==='darwin'?/^\/usr\/bin\/osascript$/:/\\powershell\.exe$/i);
    const msg=options.env.DSHPROXY_AGY_DISCLOSURE;assert.ok(msg.includes(info.executable));assert.equal(options.shell,false);
    assert.equal(options.timeout,undefined,'the question does not expire');assert.doesNotMatch(args.join(' '),/giving up|gave up/);
    assert.ok(!args.join(' ').includes(info.executable));
    for(const step of [/sign.in/i,/model list/i,/test message/i,/quota/i])assert.match(msg,step);
    if(install){for(const value of [info.version,info.url,String(info.bytes)])assert.ok(msg.includes(value));assert.match(msg,/download and install/i);}
    else assert.doesNotMatch(msg,/download/i);
  }
  for(const reply of ['', 'cancel\n','allow\nextra\n',new Error('closed')]){result=reply;assert.equal(await p.confirmSetup({install:true}),false);}
  const count=calls.length;assert.equal(await p.confirmSetup({install:true,signal:AbortSignal.abort()}),false);
  assert.equal(await p.confirmSetup({install:false,executable:'unknown'}),false);assert.equal(await p.confirmSetup({install:'yes'}),false);assert.equal(await p.confirmSetup({}),false);assert.equal(calls.length,count);
});
