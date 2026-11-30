'use strict';
// Real Windows self-update end-to-end test (runs in Windows CI's `node --test`).
// Builds an actual staged checkout via app/build.ps1, activates it, verifies
// DSHProxy.exe + DSHProxyAcpGuardian.exe + DSHProxyWinSec.exe are all swapped,
// and confirms rollback restores the previous commit and binaries cleanly.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const WINDOWS = process.platform === 'win32';
const { runInstall } = require('../src/self-update/install-worker');
const { createHost } = require('../src/self-update/desktop-host');
const { preflight } = require('../src/self-update/install');

test('S5: Windows self-update runs real app/build.ps1, swaps all three Windows exes, and rolls back cleanly', async (t) => {
  if (!WINDOWS) return;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-win-su-e2e-'));
  const pidLog = path.join(base, 'child-pids.txt');
  t.after(() => {
    if (fs.existsSync(pidLog)) {
      for (const line of fs.readFileSync(pidLog, 'utf8').split(/\r?\n/).filter(Boolean)) {
        const pid = Number(line);
        if (pid > 0) try { process.kill(pid); } catch {}
      }
    }
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const repo = path.join(base, 'repo');
  const git = (...args) => cp.execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true }).trim();

  // Build a minimal self-contained git repo containing the current checkout's app/, package*.json, and stub bin/dshproxy.js.
  fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'app'), path.join(repo, 'app'), { recursive: true });
  fs.rmSync(path.join(repo, 'app', 'BuildInfo.cs'), { force: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(repo, 'package.json'));
  fs.copyFileSync(path.join(ROOT, 'package-lock.json'), path.join(repo, 'package-lock.json'));
  fs.copyFileSync(path.join(ROOT, '.gitignore'), path.join(repo, '.gitignore'));
  fs.writeFileSync(path.join(repo, 'bin', 'dshproxy.js'), '// stub\n');
  fs.writeFileSync(path.join(repo, 'marker.txt'), 'v1\n');

  git('init');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('add', '.');
  git('commit', '-m', 'v1');
  const prevSha = git('rev-parse', 'HEAD');

  fs.writeFileSync(path.join(repo, 'marker.txt'), 'v2\n');
  git('commit', '-am', 'v2');
  const targetSha = git('rev-parse', 'HEAD');
  git('checkout', '--quiet', '-B', 'main', prevSha);

  // Build v1 binaries & install node_modules offline from repo root.
  cp.execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(repo, 'app', 'build.ps1')], { cwd: repo, windowsHide: true });
  fs.cpSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), { recursive: true });
  const v1Exe = fs.readFileSync(path.join(repo, 'DSHProxy.exe'));

  // Remove guardian and winsec from v1 to prove self-update installs missing helpers too.
  fs.rmSync(path.join(repo, 'DSHProxyAcpGuardian.exe'), { force: true });
  fs.rmSync(path.join(repo, 'DSHProxyWinSec.exe'), { force: true });

  const readyStub = `
    const fs = require('fs'), p = require('path'), c = require('child_process');
    fs.appendFileSync(${JSON.stringify(pidLog)}, String(process.pid) + '\\n');
    fs.writeFileSync(p.join(process.cwd(), '.git', 'dshproxy-ready-' + process.env.DSHPROXY_UPDATE_SESSION), c.execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
    setTimeout(() => {}, 15000);
  `;

  // 1) Success path: real build (app/build.ps1 in stage) + real activate + mocked readiness nonce.
  const host = createHost({
    platform: 'win32',
    guiPid: 999999,
    timeoutMs: 15000,
    desktopCommand: () => [process.execPath, '-e', readyStub]
  });
  host.preflight = async () => {};
  host.gatewayRunning = async () => false;
  host.quit = async () => {};
  // Avoid network inside CI test by copying node_modules instead of npm ci, then running real app/build.ps1!
  host.build = async (plan) => {
    fs.cpSync(path.join(ROOT, 'node_modules'), path.join(plan.stage, 'node_modules'), { recursive: true });
    cp.execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(plan.stage, 'app', 'build.ps1')], { cwd: plan.stage, windowsHide: true });
  };

  const plan = await preflight({ root: repo, sha: targetSha, platform: 'win32' });
  const res = await runInstall({ ...plan, guiPid: 999999, ownsGateway: true }, host);
  assert.equal(res.status, 'succeeded', JSON.stringify(res));
  assert.equal(git('rev-parse', 'HEAD'), targetSha);
  assert.ok(fs.existsSync(path.join(repo, 'DSHProxy.exe')), 'DSHProxy.exe installed');
  assert.ok(fs.existsSync(path.join(repo, 'DSHProxyAcpGuardian.exe')), 'DSHProxyAcpGuardian.exe installed');
  assert.ok(fs.existsSync(path.join(repo, 'DSHProxyWinSec.exe')), 'DSHProxyWinSec.exe installed');

  // 2) Rollback path: v2 -> v3 where v3 fails readiness; rollback restores v2 HEAD + v2 DSHProxy.exe + helpers.
  const v2Exe = fs.readFileSync(path.join(repo, 'DSHProxy.exe'));
  const v2Guardian = fs.readFileSync(path.join(repo, 'DSHProxyAcpGuardian.exe'));
  const v2Winsec = fs.readFileSync(path.join(repo, 'DSHProxyWinSec.exe'));
  fs.writeFileSync(path.join(repo, 'marker.txt'), 'v3\n');
  git('commit', '-am', 'v3');
  const v3Sha = git('rev-parse', 'HEAD');
  git('checkout', '--quiet', '-B', 'main', targetSha);

  let launches = 0;
  const hostFail = createHost({
    platform: 'win32',
    guiPid: 999999,
    timeoutMs: 15000,
    desktopCommand: () => ++launches === 1
      ? [process.execPath, '-e', 'process.exit(1)']
      : [process.execPath, '-e', readyStub]
  });
  hostFail.preflight = async () => {};
  hostFail.gatewayRunning = async () => false;
  hostFail.quit = async () => {};
  hostFail.build = host.build;

  const plan3 = await preflight({ root: repo, sha: v3Sha, platform: 'win32' });
  const res3 = await runInstall({ ...plan3, guiPid: 999999, ownsGateway: true }, hostFail);
  assert.equal(res3.status, 'recovered', JSON.stringify(res3));
  assert.equal(git('rev-parse', 'HEAD'), targetSha);
  assert.ok(fs.readFileSync(path.join(repo, 'DSHProxy.exe')).equals(v2Exe));
  assert.ok(fs.readFileSync(path.join(repo, 'DSHProxyAcpGuardian.exe')).equals(v2Guardian));
  assert.ok(fs.readFileSync(path.join(repo, 'DSHProxyWinSec.exe')).equals(v2Winsec));
  assert.ok(v1Exe.length > 0);
});
