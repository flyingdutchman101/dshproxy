'use strict';
// Defect D5 (docs/work/0030-core-modules/spec.md): on Windows the self-updater
// must run PowerShell by its full path under the system folder. A bare
// `powershell.exe` is looked up in the working directory and on PATH, so a file
// of that name in the checkout or the stage would run instead.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const HOST = path.join(__dirname, '..', 'src', 'self-update', 'desktop-host.js');

// The host binds child_process.execFile when it is loaded, so the stand-in goes
// in first and the host is loaded fresh for this test alone.
function hostWithFakeStarts(t, answer) {
  const calls = [];
  const real = cp.execFile;
  cp.execFile = (file, args, options, callback) => {
    calls.push({ file, args, cwd: options.cwd, env: options.env });
    process.nextTick(callback, null, { stdout: answer(file, args), stderr: '' });
  };
  delete require.cache[HOST];
  let createHost;
  try { ({ createHost } = require(HOST)); } finally { cp.execFile = real; delete require.cache[HOST]; }
  t.after(() => { delete require.cache[HOST]; });
  return { createHost, calls };
}

test('on Windows the self-updater runs PowerShell from the system folder, never by its bare name', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dshproxy-p4-platform-host-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'install');
  const stage = path.join(base, 'stage');
  for (const dir of [root, stage, path.join(stage, 'node_modules')]) await fs.mkdir(dir, { recursive: true });
  // The running app and the one the build leaves in the stage.
  await fs.writeFile(path.join(root, 'DSHProxy.exe'), '');
  await fs.writeFile(path.join(stage, 'DSHProxy.exe'), '');

  const before = process.env.SystemRoot;
  // This process's own value is what counts; here it is a made-up one, put back afterwards.
  process.env.SystemRoot = path.join('C:', 'Windows-of-this-test');
  t.after(() => { if (before === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = before; });
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  const { createHost, calls } = hostWithFakeStarts(t, (file, args) => (args.at(-1).includes('Get-Process') ? path.join(root, 'DSHProxy.exe') : ''));
  // The platform is the host's own option: no real process starts on any system.
  const host = createHost({ platform: 'win32', guiPid: process.pid + 1 });
  const plan = { root, stage };
  await host.preflight(plan);
  await host.build(plan);

  const shells = calls.filter((call) => /powershell/i.test(call.file));
  assert.deepEqual(calls.map((call) => call.file).filter((file) => /^powershell\.exe$/i.test(file)), [], 'no bare powershell.exe');
  assert.equal(shells.length, 3, 'process path, version check, build script');
  for (const call of shells) assert.equal(call.file, powershell);
  // Each keeps the working directory and environment it had before.
  assert.deepEqual(shells.map((call) => call.cwd), [root, root, stage]);
  for (const call of shells) assert.deepEqual(call.env, { ...process.env, DSHPROXY_UPDATE_SESSION: '' });
  assert.match(shells[0].args.at(-1), new RegExp(`Get-Process -Id ${process.pid + 1} `));
  assert.equal(shells[2].args.at(-1), path.join(stage, 'app', 'build.ps1'));
});
