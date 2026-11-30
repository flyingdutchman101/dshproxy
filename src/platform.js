'use strict';
// The one place that knows where Windows keeps its system folder and the
// programs under it. Nothing here starts a process: each caller starts its own,
// with its own environment and working directory.
const path = require('node:path');

const FALLBACK = 'C:\\Windows';

// Callers differ on purpose in what they accept as the system folder
// (docs/work/0030-core-modules, rule R2):
//   'fallback'  SystemRoot, or C:\Windows when it is unset or empty.
//   'required'  SystemRoot, and only when it is an absolute Windows path.
//   'standard'  SystemRoot (or SYSTEMROOT), and only when it is exactly
//               <drive>:\Windows, for code that runs before anything else
//               about the machine has been checked.
// A folder that does not pass is null; what that means is the caller's to say.
function systemRoot(policy, env = process.env) {
  if (policy === 'fallback') return env.SystemRoot || FALLBACK;
  if (policy === 'required') {
    const root = env.SystemRoot;
    return typeof root === 'string' && root !== '' && path.win32.isAbsolute(root) ? root : null;
  }
  if (policy === 'standard') {
    const root = env.SystemRoot ?? env.SYSTEMROOT;
    return typeof root === 'string' && /^[a-z]:\\windows$/i.test(root) ? root : null;
  }
  throw new Error(`Unknown system folder policy: ${policy}`);
}

// Full paths under `root`. `paths` is the path module to join with: the
// caller's own, so a caller that builds Windows paths on any system passes
// path.win32.
function windowsPrograms(root, paths = path) {
  const system32 = paths.join(root, 'System32');
  const powershellFolder = paths.join(system32, 'WindowsPowerShell', 'v1.0');
  return {
    root,
    system32,
    powershellFolder,
    powershellModules: paths.join(powershellFolder, 'Modules'),
    powershell: paths.join(powershellFolder, 'powershell.exe'),
    tar: paths.join(system32, 'tar.exe'),
    reg: paths.join(system32, 'reg.exe'),
    cmd: paths.join(system32, 'cmd.exe'),
    taskkill: paths.join(system32, 'taskkill.exe'),
  };
}

module.exports = { systemRoot, windowsPrograms };
