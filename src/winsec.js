'use strict';
// Fast native Windows DPAPI & ACL helper (DSHProxyWinSec.exe) compiled by
// app/build.ps1 beside the runtime root. Falls back cleanly (returns null)
// when absent so non-built checkouts and tests continue using PowerShell.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const HELPER = path.join(__dirname, '..', 'DSHProxyWinSec.exe');

function helperPath() {
  return HELPER;
}

function available() {
  if (process.platform !== 'win32') return false;
  try {
    return fs.lstatSync(HELPER).isFile();
  } catch {
    return false;
  }
}

function runHelper(cmd, env) {
  if (!available()) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(HELPER, [cmd], { env: { ...process.env, ...env }, windowsHide: true, timeout: 10000 }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim());
    });
  });
}

const protect = (keyBase64) => runHelper('protect', { DSHPROXY_DPAPI_KEY: keyBase64 });
const unprotect = (blob, maskBase64) => runHelper('unprotect', { DSHPROXY_DPAPI_BLOB: blob, DSHPROXY_DPAPI_MASK: maskBase64 });

module.exports = { helperPath, available, protect, unprotect };
