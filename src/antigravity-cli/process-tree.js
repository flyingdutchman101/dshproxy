'use strict';
// A guardian, not an observed PID or a process-name search, owns teardown.
const {spawn} = require('node:child_process');
const path = require('node:path');
const unavailable = () => Object.assign(Error('Unattended ACP unavailable: process tree containment is not verified'),{code:'ACP_TREE_UNAVAILABLE'});

// A Windows Job is established on the guardian itself *before* it starts the
// CLI. Descendants inherit membership; no breakaway flags or inheritable job
// handles. Terminating the guardian closes the last job handle in the kernel.
const quoteWin = a => '"'+a.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
function spawnOwned(file,args,opts,{unattended=false}={}) {
  // The Darwin session leader cannot prevent setsid()/setpgid() by autonomous
  // tools. Windows native execution still requires verification on a real runner.
  // Do not run an unattended native turn on the strength of ordinary group tests.
  if (unattended) throw unavailable();
  if (!path.isAbsolute(file)) throw Error('ACP executable must be absolute');
  if (process.platform==='win32') {
    const helper=path.resolve(__dirname,'../../DSHProxyAcpGuardian.exe');
    const fs=require('node:fs');
    if (!fs.lstatSync(helper,{throwIfNoEntry:false})?.isFile()) throw Object.assign(Error('Windows ACP requires the compiled DSHProxyAcpGuardian.exe beside the runtime. Build app/build.ps1 or use the compiled Windows kit.'),{code:'ACP_TREE_UNAVAILABLE'});
    return spawn(helper,[file,opts.cwd,args.map(quoteWin).join(' ')],{...opts,cwd:path.dirname(helper),stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false});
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
