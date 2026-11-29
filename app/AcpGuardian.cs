// Console helper; ACP bytes are never consumed or emitted by managed code.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
internal static class AcpGuardian {
 [DllImport("kernel32",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attr,string name);
 [DllImport("kernel32",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h,int c,IntPtr b,uint n);
 [DllImport("kernel32",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr h,IntPtr proc);
 [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32",SetLastError=true)] static extern IntPtr GetStdHandle(int n);
 [DllImport("kernel32")] static extern uint GetFileType(IntPtr h);
 [DllImport("kernel32",SetLastError=true)] static extern bool SetHandleInformation(IntPtr h,int mask,int flags);
 [DllImport("kernel32",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr h,out uint code);
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {
  public int cb;public IntPtr reserved,desktop,title;public int x,y,cx,cy,cols,rows,attr,flags;public short show,reserved2;public IntPtr reservedPtr,stdin,stdout,stderr;
 }
 [StructLayout(LayoutKind.Sequential)] struct Info {public IntPtr process,thread;public int pid,tid;}
 [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string file,System.Text.StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Info info);
 // Returns the child's exit code, so whoever started the guardian sees the child's failure.
 public static int Run(string file,string args,string cwd) {
  var s=new Startup();s.cb=Marshal.SizeOf(s);s.flags=0x100;s.stdin=GetStdHandle(-10);s.stdout=GetStdHandle(-11);s.stderr=GetStdHandle(-12);
  if(GetFileType(s.stdin)!=3 || GetFileType(s.stdout)!=3)throw new InvalidOperationException();
   foreach(var h in new IntPtr[]{s.stdin,s.stdout,s.stderr}) if(h==IntPtr.Zero||h==new IntPtr(-1)||!SetHandleInformation(h,1,1))throw new Win32Exception();
  Info info;var command=new System.Text.StringBuilder("\""+file+"\" "+args);
  if(!CreateProcess(file,command,IntPtr.Zero,IntPtr.Zero,true,0x08000000,IntPtr.Zero,cwd,ref s,out info))throw new Win32Exception();
  CloseHandle(info.thread); uint code;
  try {if(WaitForSingleObject(info.process,0xffffffff)!=0)throw new Win32Exception();if(!GetExitCodeProcess(info.process,out code))throw new Win32Exception();} finally {CloseHandle(info.process);}
  return unchecked((int)code);
 }
 public static void Own() {
  var h=CreateJobObject(IntPtr.Zero,null); if(h==IntPtr.Zero)throw new Win32Exception();
  int n=IntPtr.Size==8?144:112; var b=Marshal.AllocHGlobal(n);
  try { Marshal.Copy(new byte[n],0,b,n);Marshal.WriteInt32(b,16,0x2000);
    if(!SetInformationJobObject(h,9,b,(uint)n)||!AssignProcessToJobObject(h,GetCurrentProcess()))throw new Win32Exception();
  } finally { Marshal.FreeHGlobal(b); }
  // Intentionally leave h open until guardian termination.
 }
 // Called only with already-quoted peer arguments (one argv element).
 // Own() deliberately retains the sole non-inheritable Job handle until exit.
 static int Main(string[] args) {
   try {
     if(args.Length!=3 || !System.IO.Path.IsPathRooted(args[0]) || !System.IO.Path.IsPathRooted(args[1])) return 2;
     Own(); return Run(args[0],args[2],args[1]);
   } catch (Win32Exception e) {return e.NativeErrorCode==0?1:e.NativeErrorCode;} catch {return 1;}
 }
}
