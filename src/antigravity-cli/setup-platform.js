'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');

// The official https://antigravity.google/cli/install.{sh,ps1} bootstrappers use
// https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{platform}.json
// Pin each manifest's object and SHA-512 together; never execute a fetched script,
// query a moving manifest at runtime, alter shell profiles, or clear quarantine.
const VERSION = '1.5.19';
const BASE = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.19-4821414830800896/';
const releases = {
  'darwin-arm64':['darwin-arm/cli_mac_arm64.tar.gz',85928527,'d798b1b2f91eb88a43c304ea5075db13cb069f01219c3b9f370037dc2c89d7e6c36ee96f160f9019947c1f5b55e744d8102e8303271d618f70d71cdb0911b213'],
  'darwin-x64':['darwin-x64/cli_mac_x64.tar.gz',91516270,'c989fa40e36858cecebaa1223ed93fbb9aaaba6fbaf3697d5d397cd451b4eea9ba7cebb3b5a6faf8ddec6dbce3730bdfda98b1c182062a522a7b9ea875d30894'],
  'win32-arm64':['windows-arm/cli_windows_arm64.exe',233281360,'c0d8b034dc010b598139b301e7fec9f665538f08da6af3e8fa0868fb1f4ffcbe937d4e5bc6bb25d9f23b29908bc74cb444a10598b4021d1a0267be0467bee9c0'],
  'win32-x64':['windows-x64/cli_windows_x64.exe',246379312,'122ce5ed90a0f0ec8a87fd3383e167ba4ab39afeb40ed8a302393f5da74c62883d915efa9fe8071eb2f00b37a1384354225b230ff345fac8d9d5bf70983ce1b8'],
};

function bounded(max,hash) {
  let n=0;
  return new Transform({transform(chunk,encoding,cb){
    n+=chunk.length;
    if(n>max) return cb(Error('Artifact size limit exceeded'));
    hash?.update(chunk);cb(null,chunk);
  }});
}
const fileSink = name=>fs.createWriteStream(name,{flags:'wx',mode:0o600});
async function extract(payload,output,signal) {
  // Stream just the named member to stdout; tar cannot create archive-selected
  // links or paths. No executable from the archive is run at installation time.
  const child=spawn('/usr/bin/tar',['-xzOf',payload,'antigravity'],{cwd:path.dirname(payload),env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:['ignore','pipe','ignore'],signal,killSignal:'SIGKILL'});
  const done = new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Invalid CLI archive')));});
  try { await Promise.all([done,pipeline(child.stdout,bounded(512*1024*1024),fileSink(output),{signal})]); }
  catch(e){child.kill('SIGKILL');throw e;}
  if (!(await fs.promises.stat(output)).size) throw Error('Empty CLI archive member');
}

const safeDisplayPath=s=>typeof s==='string' && s.length<=260 && /^[\x20-\x7e\p{L}\p{M}\p{N}]+$/u.test(s) && !/[\p{Default_Ignorable_Code_Point}\p{C}\p{Zl}\p{Zp}]/u.test(s);

function createPlatform({platform=process.platform,arch=process.arch,home=os.homedir(),env=process.env,
  fetchImpl=globalThis.fetch,exec=promisify(execFile),pins=releases,geteuid=()=>process.geteuid(),inspect=fs.promises,checkExe=async exe=>{
    const advice='Reinstall Google Antigravity CLI in its official per-user location or repair the Homebrew installation and permissions.';
    try {
      const node=await inspect.lstat(exe);
      let dest=exe;
      if(node.isSymbolicLink()){
        const prefix=exe==='/opt/homebrew/bin/agy'?'/opt/homebrew':exe==='/usr/local/bin/agy'?'/usr/local':null;
        if(platform!=='darwin' || !prefix || ![0,geteuid()].includes(node.uid)) throw Error();
        dest=await inspect.realpath(exe);
        if(!safeDisplayPath(dest) || !['Cellar','Caskroom'].some(d=>dest.startsWith(`${prefix}/${d}/`)))throw Error();
        // Check the target and both directory chains; allow admin-group-managed
        // Homebrew directories, but not locations writable by other users.
        for(const start of [dest,path.posix.dirname(exe)]){
          for(let current=start;;current=path.posix.dirname(current)){
            const st=await inspect.lstat(current);
            if(st.isSymbolicLink() || ![0,geteuid()].includes(st.uid) || (st.mode&2) || ((st.mode&16) && ![0,80].includes(st.gid)))throw Error();
            if(current==='/')break;
          }
        }
      }
      const leaf=await inspect.lstat(dest);
      if(!leaf.isFile() || (platform==='darwin' && (![0,geteuid()].includes(leaf.uid) || (leaf.mode&2) || ((leaf.mode&16) && ![0,80].includes(leaf.gid)))))throw Error();
      await inspect.access(dest,fs.constants.X_OK);return dest;
    }catch{throw Object.assign(Error(advice),{code:'SETUP_UNSAFE_EXECUTABLE'});}
  }}={}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  function installerInfo() {
    const r = pins[`${platform}-${arch}`];
    if (!r || !['darwin','win32'].includes(platform)) throw Error('Unsupported Antigravity CLI platform or architecture');
    const root = windows ? env.LOCALAPPDATA : home;
    if (!root || !paths.isAbsolute(root)) throw Error('Missing user installation directory');
    const executable = windows ? paths.join(root,'agy','bin','agy.exe') : paths.join(root,'.local','bin','agy');
    return {version:VERSION,url:BASE+r[0],bytes:r[1],sha512:r[2],executable};
  }
  const declined=()=>Object.assign(Error('Antigravity CLI setup requires an unelevated user session'),{code:'SETUP_DECLINED'});
  const unsafe=()=>Object.assign(Error('Untrusted CLI path. Reinstall the CLI in its official per-user location.'),{code:'SETUP_UNSAFE_EXECUTABLE'});
  // Inspect the agreed per-user root and every component beneath it. Never
  // follow a redirected bin directory merely because the leaf looks regular.
  async function checkDirectories(target,creating) {
    const root=windows?env.LOCALAPPDATA:home;
    const perUser=target===installerInfo().executable;
    const base=perUser?root:paths.parse(target).root;
    const rel=paths.relative(base,paths.dirname(target));
    let dir=base;
    try {
      for(const part of ['',...rel.split(paths.sep).filter(Boolean)]) {
        if(part)dir=paths.join(dir,part);
        let st;try{st=await inspect.lstat(dir);}catch(e){if(creating && part && e.code==='ENOENT')return;throw e;}
        if(st.isSymbolicLink() || !st.isDirectory())throw unsafe();
        if(!windows && (!([0,geteuid()].includes(st.uid)) || (st.mode&2) || ((st.mode&16) && (perUser || ![0,80].includes(st.gid)))))throw unsafe();
      }
    }catch{throw unsafe();}
  }
  // A plan digest replaces only the question. This noninteractive guard is
  // also run by the installer, terminal launcher and each setup ACP launch.
  async function preflight({install,executable,signal}={}) {
    signal?.throwIfAborted();
    const info=installerInfo(), target=executable??(install?info.executable:null);
    if(typeof install!=='boolean' || !safeDisplayPath(target) ||
      !(target===info.executable || (!install && !windows && ['/opt/homebrew/bin/agy','/usr/local/bin/agy','/usr/bin/agy'].includes(target))))throw Object.assign(unsafe(),{code:'SETUP_INVALID_PATH'});
    if(windows){
      const root=env.SystemRoot??env.SYSTEMROOT;
      if(!/^[a-z]:\\windows$/i.test(root))throw declined();
      const ps=paths.join(root,'System32','WindowsPowerShell','v1.0');
      try {
        const {stdout}=await exec(paths.join(ps,'powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',
          "$ErrorActionPreference='Stop'; $id=[System.Security.Principal.WindowsIdentity]::GetCurrent(); if ([System.Security.Principal.WindowsPrincipal]::new($id).IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }; [Console]::WriteLine('unelevated')"],
          {signal,shell:false,windowsHide:true,timeout:10000,maxBuffer:128,cwd:ps,env:{SystemRoot:root,WINDIR:root,PATH:paths.join(root,'System32')}});
        if(!['unelevated\n','unelevated\r\n'].includes(stdout))throw declined();
      }catch{signal?.throwIfAborted();throw declined();}
    }else if(!Number.isSafeInteger(geteuid()) || geteuid()<=0)throw declined();
    await checkDirectories(target,install);
    if(install){
      try { if((await inspect.lstat(target)).isSymbolicLink())throw unsafe(); }
      catch(e){if(e.code!=='ENOENT')throw unsafe();}
    }
    const resolved=install?target:(await checkExe(target))??target;
    signal?.throwIfAborted();return resolved;
  }
  async function install({signal:caller,assertCurrent}={}) {
    const deadline=AbortSignal.timeout(180_000),signal=caller?AbortSignal.any([caller,deadline]):deadline;
    signal.throwIfAborted();
    const info=installerInfo(),fp=fs.promises;
    await preflight({install:true,executable:info.executable,signal});
    const root=windows?env.LOCALAPPDATA:home;
    const parts=windows?['agy','bin']:['.local','bin'];
    let dir=await fp.realpath(root);
    for(const part of parts){
      assertCurrent?.(); signal.throwIfAborted();
      dir=paths.join(dir,part);
      try {await fp.mkdir(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
      const st=await fp.lstat(dir);
      if(!st.isDirectory() || st.isSymbolicLink() || (!windows && (st.uid!==process.getuid() || (st.mode&0o022)!==0))) throw Error('Unsafe CLI installation directory');
    }
    const target=paths.join(dir,paths.basename(info.executable));
    try {await fp.lstat(target);throw Error('CLI installation already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
    const stage=await fp.mkdtemp(paths.join(dir,'.agy-install-'));
    const payload=paths.join(stage,'download'),binary=windows?payload:paths.join(stage,'binary');
    try {
      assertCurrent?.(); signal.throwIfAborted();
      const response=await fetchImpl(info.url,{signal,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'});
      const len=response.headers.get('content-length');
      if(response.status!==200 || response.redirected || (response.url && response.url!==info.url) || !response.body || (len!==null && Number(len)!==info.bytes)) {
        await response.body?.cancel();throw Error('Unexpected CLI download response or size');
      }
      const hash=createHash('sha512');
      await pipeline(Readable.fromWeb(response.body),bounded(info.bytes,hash),fileSink(payload),{signal});
      if((await fp.stat(payload)).size!==info.bytes || hash.digest('hex')!==info.sha512) throw Error('CLI download size or checksum mismatch');
      if(!windows) await extract(payload,binary,signal);
      await fp.chmod(binary,0o700);signal.throwIfAborted();
      // Hard link is atomic and cannot replace an existing file, unlike rename.
      await preflight({install:true,executable:info.executable,signal});
      assertCurrent?.(); signal.throwIfAborted();
      await fp.link(binary,target);
      return {executable:info.executable,version:info.version};
    } finally {
      // Only remove known names in the exact private mkdtemp directory; never
      // recursively delete a caller-selected path or follow a replacement link.
      for(const f of new Set([payload,binary])) await fp.unlink(f).catch(e=>{if(e.code!=='ENOENT')throw e;});
      await fp.rmdir(stage);
    }
  }
  async function signIn({executable,expectedPath,signal,assertCurrent}={}) {
    signal?.throwIfAborted();
    executable=await preflight({install:false,executable,signal});
    if(expectedPath!==undefined && executable!==expectedPath)throw Object.assign(Error('Setup changed'),{code:'SETUP_CHANGED'});
    const osKeys=new Set(['home','userprofile','localappdata','appdata','username','user','logname','systemroot','windir','systemdrive','tmp','temp','tmpdir','lang','lc_all','lc_ctype']);
    const cleanEnv=Object.fromEntries(Object.entries(env).filter(([k])=>osKeys.has(k.toLowerCase())));
    const options={signal,shell:false,windowsHide:true,timeout:10_000,killSignal:'SIGKILL',maxBuffer:8192,cwd:windows?env.LOCALAPPDATA:home,env:cleanEnv};
    let program,args;
    if(windows){
      const root=env.SystemRoot ?? env.SYSTEMROOT;
      if(!/^[a-z]:\\windows$/i.test(root))throw Error('Unsupported Windows system directory');
      const ps=paths.join(root,'System32','WindowsPowerShell','v1.0');
      program=paths.join(ps,'powershell.exe');cleanEnv.PATH=paths.join(root,'System32');cleanEnv.PSModulePath=paths.join(ps,'Modules');
      // No executable path is interpreted as PowerShell code; no RunAs/elevation,
      // arguments, redirected streams, injected keystrokes, or wait on sign-in.
      cleanEnv.DSHPROXY_AGY_SIGNIN=executable;
      args=['-NoLogo','-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; Microsoft.PowerShell.Management\\Start-Process -FilePath $env:DSHPROXY_AGY_SIGNIN -WindowStyle Normal"];
    }else{
      // Open the executable as a document in the OS Terminal application. Do not
      // inject shell syntax or type into an existing interactive terminal.
      program='/usr/bin/open';args=['-a','/System/Applications/Utilities/Terminal.app',executable];cleanEnv.PATH='/usr/bin:/bin';
    }
    assertCurrent?.(); signal?.throwIfAborted();
    try {await exec(program,args,options);} catch {signal?.throwIfAborted();throw Error('Could not open a visible terminal for CLI sign-in');}
    return {opened:true};
  }
  // One question for the whole setup (spec 0022). install: true when the pinned
  // release will be downloaded; otherwise `executable` is the CLI already present.
  async function confirmSetup({install,executable,signal}={}) {
    // This is deliberately independent of agent-answerable SDK questions. The
    // helper displays data as text; only its exact affirmative result authorizes.
    // It has no time limit: an unanswered question must still be there when the
    // person looks for it. The caller's signal is the only other way to end it.
    try {
      signal?.throwIfAborted();
      const info=installerInfo();
      const target=install?info.executable:executable;
      const resolved=await preflight({install,executable:target,signal});
      const steps=[];
      if(install)steps.push(`Download and install Google Antigravity CLI ${info.version}\n   Source: ${info.url}\n   Download size: ${info.bytes} bytes\n   Install at: ${target}`);
      else steps.push(`Use the Google Antigravity CLI already installed\n   Program: ${target}${resolved!==target?`\n   Resolved program: ${resolved}`:''}`);
      steps.push("Open Google's sign-in if you are not signed in. You sign in yourself; DSHProxy does not see your password.");
      steps.push("Read your account's model list.");
      steps.push('Send one short test message. This uses a little of your Google quota.');
      const text=`Allow DSHProxy to set up Google Antigravity CLI?\n\n${steps.map((step,i)=>`${i+1}. ${step}`).join('\n')}`;
      const opts={signal,shell:false,windowsHide:true,killSignal:'SIGKILL',maxBuffer:1024,env:{DSHPROXY_AGY_DISCLOSURE:text}};
      let cmd,args;
      if(windows){
        const root=env.SystemRoot??env.SYSTEMROOT;
        if(!/^[a-z]:\\windows$/i.test(root))return false;
        const ps=paths.join(root,'System32','WindowsPowerShell','v1.0');
        cmd=paths.join(ps,'powershell.exe');opts.cwd=ps;
        Object.assign(opts.env,{SystemRoot:root,WINDIR:root,PATH:paths.join(root,'System32'),PSModulePath:paths.join(ps,'Modules')});
        // OKCancel with Button2 (Cancel) focused. Closing the dialog is never OK.
        args=['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',"$ErrorActionPreference='Stop'; Microsoft.PowerShell.Utility\\Add-Type -AssemblyName System.Windows.Forms; $answer=[System.Windows.Forms.MessageBox]::Show($env:DSHPROXY_AGY_DISCLOSURE,'DSHProxy: Antigravity CLI setup','OKCancel','Question','Button2'); if ($answer -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine('allow') }"];
      }else{
        cmd='/usr/bin/osascript';opts.cwd='/';opts.env.PATH='/usr/bin:/bin';
        args=['-e','set msg to system attribute "DSHPROXY_AGY_DISCLOSURE"','-e','activate','-e','set answer to display dialog msg with title "DSHProxy: Antigravity CLI setup" buttons {"Cancel", "Allow"} default button "Cancel" cancel button "Cancel"','-e','if button returned of answer is "Allow" then return "allow"'];
      }
      signal?.throwIfAborted();
      const {stdout}=await exec(cmd,args,opts);
      return !signal?.aborted && ['allow\n','allow\r\n'].includes(stdout);
    } catch(e) {if(e?.code==='SETUP_UNSAFE_EXECUTABLE')throw e;return false;}
  }
  return { installerInfo, preflight, install, signIn, confirmSetup };
}
module.exports = { ...createPlatform(), createPlatform };
