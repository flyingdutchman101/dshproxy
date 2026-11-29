'use strict';
// A guardian, not an observed PID or a process-name search, owns teardown.
const {spawn} = require('node:child_process');
const path = require('node:path');
const unavailable = () => Object.assign(Error('Unattended ACP unavailable: process tree containment is not verified'),{code:'ACP_TREE_UNAVAILABLE'});

// A Windows Job is established on the guardian itself *before* it starts the
// CLI. Descendants inherit membership; no breakaway flags or inheritable job
// handles. Terminating the guardian closes the last job handle in the kernel.
const jobScript = String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class TreeJob {
 [DllImport("kernel32",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attr,string name);
 [DllImport("kernel32",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h,int c,IntPtr b,uint n);
 [DllImport("kernel32",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr h,IntPtr proc);
 [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32",SetLastError=true)] static extern IntPtr GetStdHandle(int n);
 [DllImport("kernel32",SetLastError=true)] static extern bool SetHandleInformation(IntPtr h,int mask,int flags);
 [DllImport("kernel32",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {
  public int cb;public IntPtr reserved,desktop,title;public int x,y,cx,cy,cols,rows,attr,flags;public short show,reserved2;public IntPtr reservedPtr,stdin,stdout,stderr;
 }
 [StructLayout(LayoutKind.Sequential)] struct Info {public IntPtr process,thread;public int pid,tid;}
 [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string file,System.Text.StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Info info);
 public static void Run(string file,string args,string cwd) {
  var s=new Startup();s.cb=Marshal.SizeOf(s);s.flags=0x100;s.stdin=GetStdHandle(-10);s.stdout=GetStdHandle(-11);s.stderr=GetStdHandle(-12);
  foreach(var h in new IntPtr[]{s.stdin,s.stdout,s.stderr}) if(h==IntPtr.Zero||h==new IntPtr(-1)||!SetHandleInformation(h,1,1))throw new Win32Exception();
  Info info;var command=new System.Text.StringBuilder("\""+file+"\" "+args);
  if(!CreateProcess(file,command,IntPtr.Zero,IntPtr.Zero,true,0x08000000,IntPtr.Zero,cwd,ref s,out info))throw new Win32Exception();
  CloseHandle(info.thread); try {if(WaitForSingleObject(info.process,0xffffffff)!=0)throw new Win32Exception();} finally {CloseHandle(info.process);}
 }
 public static void Own() {
  var h=CreateJobObject(IntPtr.Zero,null); if(h==IntPtr.Zero)throw new Win32Exception();
  int n=IntPtr.Size==8?144:112; var b=Marshal.AllocHGlobal(n);
  try { Marshal.Copy(new byte[n],0,b,n);Marshal.WriteInt32(b,16,0x2000);
    if(!SetInformationJobObject(h,9,b,(uint)n)||!AssignProcessToJobObject(h,GetCurrentProcess()))throw new Win32Exception();
  } finally { Marshal.FreeHGlobal(b); }
  // Intentionally leave h open until guardian termination.
 }
}
'@
[TreeJob]::Own()
$spec=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSHPROXY_ACP_CHILD)))
Remove-Item Env:DSHPROXY_ACP_CHILD
[TreeJob]::Run($spec.file,$spec.args,$spec.cwd)
`;
const quoteWin = a => '"'+a.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
function systemPowerShell() {
  // Derive System32 from the OS loader's actual core module. Do not resolve
  // PowerShell via PATH, the workspace, or a caller-controlled SystemRoot.
  const kernel = process.report.getReport().sharedObjects.find(s=>/^[a-z]:\\[^\n]*\\system32\\kernel32\.dll$/i.test(s));
  if (!kernel) throw unavailable();
  return path.join(path.dirname(kernel),'WindowsPowerShell','v1.0','powershell.exe');
}
function spawnOwned(file,args,opts,{unattended=false}={}) {
  // The Darwin session leader cannot prevent setsid()/setpgid() by autonomous
  // tools. Windows native execution still requires verification on a real runner.
  // Do not run an unattended native turn on the strength of ordinary group tests.
  if (unattended) throw unavailable();
  if (!path.isAbsolute(file)) throw Error('ACP executable must be absolute');
  if (process.platform==='win32') {
    const ps=systemPowerShell();
    const spec=Buffer.from(JSON.stringify({file,args:args.map(quoteWin).join(' '),cwd:opts.cwd})).toString('base64');
    return spawn(ps,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(jobScript,'utf16le').toString('base64')],{...opts,cwd:path.dirname(ps),env:{...opts.env,DSHPROXY_ACP_CHILD:spec},windowsHide:true,shell:false});
  }
  if (process.versions.electron || (process.platform!=='darwin' && process.platform!=='linux')) throw unavailable();
  return spawn(process.execPath,[__filename,'--guardian',file,...args],{...opts,detached:true,stdio:['pipe','pipe','ignore','ipc'],shell:false});
}
if (require.main===module && process.argv[2]==='--guardian' && process.send && process.platform!=='win32') {
  // Only the live group leader signals its *own* group, never a PGID saved
  // after leader exit. A direct invocation outside such a group fails closed.
  process.kill(-process.pid,0);
  const stop=()=>{try{process.kill(-process.pid,'SIGKILL');}finally{process.exit(1);}};
  process.once('SIGTERM',stop);process.once('disconnect',stop);
  const child=spawn(process.argv[3],process.argv.slice(4),{stdio:['inherit','inherit','inherit'],shell:false});
  child.once('error',stop);child.once('exit',stop);
}
module.exports={spawnOwned};
