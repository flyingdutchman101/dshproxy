'use strict';
// src/platform.js is the one place that knows where Windows keeps its system
// folder and the programs under it (docs/work/0030-core-modules, M5). Callers
// choose how strict to be about SystemRoot; these are the three policies.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const childProcess = require('node:child_process');
const { systemRoot, windowsPrograms } = require('../src/platform');
const paid = require('../src/video/picker/paid-process');

test("'fallback' takes SystemRoot as it is, and C:\\Windows when it is unset or empty", () => {
  assert.equal(systemRoot('fallback', { SystemRoot: 'D:\\WinNT' }), 'D:\\WinNT');
  assert.equal(systemRoot('fallback', { SystemRoot: 'relative' }), 'relative');
  assert.equal(systemRoot('fallback', {}), 'C:\\Windows');
  assert.equal(systemRoot('fallback', { SystemRoot: '' }), 'C:\\Windows');
  // Only the mixed-case name, as Node gives it on Windows.
  assert.equal(systemRoot('fallback', { SYSTEMROOT: 'D:\\WinNT' }), 'C:\\Windows');
});

test("'required' takes SystemRoot only as an absolute Windows path", () => {
  for (const root of ['C:\\Windows', 'D:\\WinNT', 'C:/Windows-of-a-test', '\\\\server\\share\\Windows']) assert.equal(systemRoot('required', { SystemRoot: root }), root);
  for (const env of [{}, { SystemRoot: '' }, { SystemRoot: 'Windows' }, { SystemRoot: 'C:Windows' }, { SYSTEMROOT: 'C:\\Windows' }]) assert.equal(systemRoot('required', env), null, JSON.stringify(env));
});

test("'standard' takes SystemRoot, or else SYSTEMROOT, only when it is <drive>:\\Windows", () => {
  assert.equal(systemRoot('standard', { SystemRoot: 'C:\\Windows' }), 'C:\\Windows');
  assert.equal(systemRoot('standard', { SystemRoot: 'd:\\WINDOWS' }), 'd:\\WINDOWS');
  assert.equal(systemRoot('standard', { SYSTEMROOT: 'C:\\Windows' }), 'C:\\Windows');
  // SystemRoot wins when both are there, even when only SYSTEMROOT would pass.
  assert.equal(systemRoot('standard', { SystemRoot: 'C:\\Evil', SYSTEMROOT: 'C:\\Windows' }), null);
  for (const root of [undefined, '', 'C:\\Windows\\', 'C:/Windows', 'C:\\WinNT', 'CD:\\Windows', 'C:\\Windows\nC:\\x']) assert.equal(systemRoot('standard', { SystemRoot: root }), null, JSON.stringify(root));
});

test('an unknown policy is a mistake in the caller', () => {
  assert.throws(() => systemRoot('lenient', {}), /Unknown system folder policy/);
});

test('the programs are under System32 of the folder given, joined with the path module given', () => {
  assert.deepEqual(windowsPrograms('C:\\Windows', path.win32), {
    root: 'C:\\Windows',
    system32: 'C:\\Windows\\System32',
    powershellFolder: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
    powershellModules: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
    powershell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    tar: 'C:\\Windows\\System32\\tar.exe',
    reg: 'C:\\Windows\\System32\\reg.exe',
    cmd: 'C:\\Windows\\System32\\cmd.exe',
    taskkill: 'C:\\Windows\\System32\\taskkill.exe',
  });
  // By default this system's own path module, as the callers used before.
  assert.equal(windowsPrograms('X').powershell, path.join('X', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
});

test('restrictToOwnerOnWindows starts nothing and throws a TypeError when SystemRoot is unset', (t) => {
  const calls = [];
  t.mock.method(childProcess, 'execFileSync', (...args) => { calls.push(args); return Buffer.alloc(0); });
  const before = process.env.SystemRoot;
  delete process.env.SystemRoot;
  try {
    assert.throws(() => paid.restrictToOwnerOnWindows('D:\\x.mp3'), TypeError);
  } finally {
    if (before !== undefined) process.env.SystemRoot = before;
  }
  assert.equal(calls.length, 0);
});
