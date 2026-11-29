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
[Console]::Out.WriteLine('boot')
try {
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
 [DllImport("kernel32",CharSet=CharSet.Unicode)] static extern void GetStartupInfo(out Startup s);
 [DllImport("kernel32")] static extern uint GetFileType(IntPtr h);
 // libuv passes inherited fds in the Windows CRT startup block: int count,
 // count one-byte flags, then count pointer-sized handles (potentially unaligned).
 static IntPtr ProtocolPipe(Startup inherited,int fd) {
  var b=inherited.reservedPtr;
  if(b==IntPtr.Zero || inherited.reserved2!=4+5*(1+IntPtr.Size) || Marshal.ReadInt32(b)!=5) throw new InvalidOperationException("Missing ACP pipe table");
  var h=Marshal.ReadIntPtr(b,4+5+fd*IntPtr.Size);
  if(GetFileType(h)!=3) throw new InvalidOperationException("Missing ACP pipe");
  return h;
 }
 [DllImport("kernel32",SetLastError=true)] static extern bool SetHandleInformation(IntPtr h,int mask,int flags);
 [DllImport("kernel32",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {
  public int cb;public IntPtr reserved,desktop,title;public int x,y,cx,cy,cols,rows,attr,flags;public short show,reserved2;public IntPtr reservedPtr,stdin,stdout,stderr;
 }
 [StructLayout(LayoutKind.Sequential)] struct Info {public IntPtr process,thread;public int pid,tid;}
 [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string file,System.Text.StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Info info);
 public static void Run(string file,string args,string cwd) {
  Startup inherited; GetStartupInfo(out inherited);
  var s=new Startup();s.cb=Marshal.SizeOf(s);s.flags=0x100;s.stdin=ProtocolPipe(inherited,3);s.stdout=ProtocolPipe(inherited,4);s.stderr=GetStdHandle(-12);
  foreach(var h in new IntPtr[]{s.stdin,s.stdout,s.stderr}) if(h==IntPtr.Zero||h==new IntPtr(-1)||!SetHandleInformation(h,1,1))throw new Win32Exception();
  Info info;var command=new System.Text.StringBuilder("\""+file+"\" "+args);
  if(!CreateProcess(file,command,IntPtr.Zero,IntPtr.Zero,true,0x08000000,IntPtr.Zero,cwd,ref s,out info))throw new Win32Exception();
  Console.Out.WriteLine("peer");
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
[Console]::Out.WriteLine('compiled')
[TreeJob]::Own()
[Console]::Out.WriteLine('owned')
$spec=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSHPROXY_ACP_CHILD)))
Remove-Item Env:DSHPROXY_ACP_CHILD
[TreeJob]::Run($spec.file,$spec.args,$spec.cwd)
} catch {
 $e=$_.Exception.GetBaseException()
 if ($e -is [ComponentModel.Win32Exception]) { [Console]::Out.WriteLine('win32:'+$e.NativeErrorCode) } else { [Console]::Out.WriteLine('guardian-error') }
 exit 1
}
`;
const quoteWin = a => '"'+a.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
function systemPowerShell() {
  // Derive System32 from the OS loader's actual core module. Do not resolve
  // PowerShell via PATH, the workspace, or a caller-controlled SystemRoot.
  const kernel = process.report.getReport().sharedObjects.find(s=>/^[a-z]:\\[^\n]*\\system32\\kernel32\.dll$/i.test(s));
  if (!kernel) throw unavailable();
  return path.join(path.dirname(kernel),'WindowsPowerShell','v1.0','powershell.exe');
}
function spawnOwned(file,args,opts,{unattended=false,onGuardianStage}={}) {
  // The Darwin session leader cannot prevent setsid()/setpgid() by autonomous
  // tools. Windows native execution still requires verification on a real runner.
  // Do not run an unattended native turn on the strength of ordinary group tests.
  if (unattended) throw unavailable();
  if (!path.isAbsolute(file)) throw Error('ACP executable must be absolute');
  if (process.platform==='win32') {
    const ps=systemPowerShell();
    const spec=Buffer.from(JSON.stringify({file,args:args.map(quoteWin).join(' '),cwd:opts.cwd})).toString('base64');
    // Never give PowerShell (or the Add-Type compiler) ACP stdin/stdout as its
    // own console streams. In particular, initialize is already queued during
    // startup. Give the peer private fds and map them only at CreateProcess.
    const observe=typeof onGuardianStage==='function';
    const child=spawn(ps,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(jobScript,'utf16le').toString('base64')],{...opts,cwd:path.dirname(ps),env:{...opts.env,DSHPROXY_ACP_CHILD:spec},stdio:['ignore',observe?'pipe':'ignore','ignore','pipe','pipe'],windowsHide:true,shell:false});
    const status=child.stdout;
    if(status){let buf='',bytes=0;status.on('data',chunk=>{
      bytes+=chunk.length;if(bytes>256)return;
      const lines=(buf+chunk.toString('ascii')).split(/\r?\n/);buf=lines.pop();
      for(const line of lines)if(/^(?:boot|compiled|owned|peer|guardian-error|win32:[0-9]{1,10})$/.test(line))onGuardianStage(line);
    });}
    child.stdin=child.stdio[3];child.stdout=child.stdio[4];
    return child;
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
