'use strict';
// Tests for findings from the real-Windows assessment (windows-assessment.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(cp.execFile);
const ROOT = path.join(__dirname, '..');
const WINDOWS = process.platform === 'win32';
const PYTHON = ['python3', 'python'].find((cmd) => cp.spawnSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0);

const { createHost } = require('../src/self-update/desktop-host');
const { preflight } = require('../src/self-update/install');
const settings = require('../src/settings');

async function gitFixture(t, { withGuardianInRoot = true, withGuardianInStage = true } = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dshproxy-win-fix-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const git = async (...args) => (await exec('git', ['-C', root, ...args], { windowsHide: true })).stdout.trim();
  await git('init');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'Test');
  await fsp.writeFile(path.join(root, '.gitignore'), 'DSHProxy.app/\nDSHProxy.exe\nDSHProxyAcpGuardian.exe\nnode_modules/\nstage/\n');
  await fsp.writeFile(path.join(root, 'package-lock.json'), '{}\n');
  await fsp.mkdir(path.join(root, 'bin'), { recursive: true });
  await fsp.writeFile(path.join(root, 'bin', 'dshproxy.js'), '// stub\n');
  await fsp.writeFile(path.join(root, 'tracked'), 'old\n');
  await git('add', '.');
  await git('commit', '-m', 'old');
  const previous = await git('rev-parse', 'HEAD');
  await fsp.writeFile(path.join(root, 'tracked'), 'new\n');
  await git('commit', '-am', 'new');
  const sha = await git('rev-parse', 'HEAD');
  await git('checkout', '--detach', previous);
  const stage = path.join(root, 'stage');
  await fsp.mkdir(stage);
  for (const base of [root, stage]) {
    await fsp.writeFile(path.join(base, 'DSHProxy.exe'), base === root ? 'old exe' : 'new exe');
    await fsp.mkdir(path.join(base, 'node_modules'));
    await fsp.writeFile(path.join(base, 'node_modules', 'version'), base === root ? 'old deps' : 'new deps');
  }
  if (withGuardianInRoot) await fsp.writeFile(path.join(root, 'DSHProxyAcpGuardian.exe'), 'old guardian');
  if (withGuardianInStage) await fsp.writeFile(path.join(stage, 'DSHProxyAcpGuardian.exe'), 'new guardian');
  return { root, stage, previous, sha, platform: 'win32', git };
}

// F1: Windows self-update swaps, backs up, and rolls back DSHProxyAcpGuardian.exe.
test('F1: Windows self-update replaces DSHProxyAcpGuardian.exe and restores it on rollback', async (t) => {
  const plan = await gitFixture(t, { withGuardianInRoot: true, withGuardianInStage: true });
  const host = createHost({ platform: 'win32' });
  await host.activate(plan);
  assert.equal(await fsp.readFile(path.join(plan.root, 'DSHProxy.exe'), 'utf8'), 'new exe');
  assert.equal(await fsp.readFile(path.join(plan.root, 'DSHProxyAcpGuardian.exe'), 'utf8'), 'new guardian');
  await host.rollback(plan);
  assert.equal(await fsp.readFile(path.join(plan.root, 'DSHProxy.exe'), 'utf8'), 'old exe');
  assert.equal(await fsp.readFile(path.join(plan.root, 'DSHProxyAcpGuardian.exe'), 'utf8'), 'old guardian');
});

test('F1: Windows self-update installs missing DSHProxyAcpGuardian.exe and removes it on rollback', async (t) => {
  const plan = await gitFixture(t, { withGuardianInRoot: false, withGuardianInStage: true });
  const host = createHost({ platform: 'win32' });
  await host.activate(plan);
  assert.equal(await fsp.readFile(path.join(plan.root, 'DSHProxyAcpGuardian.exe'), 'utf8'), 'new guardian');
  await host.rollback(plan);
  assert.equal(fs.existsSync(path.join(plan.root, 'DSHProxyAcpGuardian.exe')), false);
});

// F2: Windows 8.3 short paths and drive-letter casing in self-update preflight.
function shortPath(p) {
  const ps = `
Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public static class S83 { [DllImport("kernel32.dll", CharSet=CharSet.Auto)] public static extern uint GetShortPathName(string l, StringBuilder s, uint n); }'
$sb = New-Object System.Text.StringBuilder 1024
[void][S83]::GetShortPathName('${p.replace(/'/g, "''")}', $sb, 1024)
Write-Output $sb.ToString()`;
  return cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim();
}

test('F2: self-update preflight accepts Windows 8.3 short paths and lowercase drive letters, but still rejects junctions', async (t) => {
  if (!WINDOWS) return;
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'dshproxy-long-folder-83-'));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const longDir = path.join(base, 'Long Checkout Folder Name');
  await fsp.mkdir(longDir, { recursive: true });
  const git = async (...args) => (await exec('git', ['-C', longDir, ...args], { windowsHide: true })).stdout.trim();
  await git('init');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'Test');
  await fsp.writeFile(path.join(longDir, '.gitignore'), 'DSHProxy.exe\n');
  await fsp.writeFile(path.join(longDir, 'package-lock.json'), '{}\n');
  await fsp.mkdir(path.join(longDir, 'bin'), { recursive: true });
  await fsp.writeFile(path.join(longDir, 'bin', 'dshproxy.js'), '// stub\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  const prev = await git('rev-parse', 'HEAD');
  await fsp.writeFile(path.join(longDir, 'bin', 'dshproxy.js'), '// next\n');
  await git('commit', '-am', 'next');
  const sha = await git('rev-parse', 'HEAD');
  await git('checkout', '--detach', prev);
  await fsp.writeFile(path.join(longDir, 'DSHProxy.exe'), 'exe');

  const canonical = await fsp.realpath(longDir);
  const lower = canonical[0].toLowerCase() + canonical.slice(1);
  const pfLower = await preflight({ root: lower, sha, platform: 'win32' });
  assert.equal(pfLower.root, canonical);

  const shortDir = shortPath(longDir);
  if (shortDir.includes('~')) {
    const pfShort = await preflight({ root: shortDir, sha, platform: 'win32' });
    assert.equal(pfShort.root, canonical);
  }

  // An actual NTFS junction must still be rejected.
  const junction = path.join(base, 'junction-to-repo');
  await fsp.symlink(longDir, junction, 'junction');
  await assert.rejects(preflight({ root: junction, sha, platform: 'win32' }), /Symlinked install folders are unsupported/);
});

// F4: C# resolves taskkill.exe from Environment.SystemDirectory, not bare name.
test('F4: Windows C# sources resolve taskkill.exe from SystemDirectory, not by bare name', () => {
  const appDir = path.join(ROOT, 'app');
  const bad = [];
  for (const name of fs.readdirSync(appDir).filter((f) => f.endsWith('.cs'))) {
    const lines = fs.readFileSync(path.join(appDir, name), 'utf8').replace(/\r/g, '').split('\n');
    lines.forEach((line, idx) => {
      const code = line.replace(/^\s*\/\/.*$/, '');
      if (/new\s+ProcessStartInfo\s*\(\s*"taskkill\.exe"/i.test(code)) bad.push(`${name}:${idx + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});

// F5 & F6: package-windows.py refuses untracked refused secrets and prints clean errors without tracebacks.
function kitProbeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-pkg-fix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tracked = cp.execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean);
  const wanted = tracked.filter((name) => /^(app|bin|src|integrations|scripts)\//.test(name) || (!name.includes('/') && !name.startsWith('.')));
  for (const name of wanted) {
    const from = path.join(ROOT, name);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.copyFileSync(from, path.join(dir, name));
  }
  cp.execFileSync('git', ['-C', dir, 'init', '-q'], { windowsHide: true });
  cp.execFileSync('git', ['-C', dir, 'add', '-A', '-f'], { windowsHide: true });
  return dir;
}

test('F5 & F6: package-windows.py refuses untracked src/.env.json and reports missing file / no-.git cleanly', (t) => {
  if (!PYTHON) return;
  // F5: untracked src/.env.json is refused cleanly.
  const d1 = kitProbeDir(t);
  fs.writeFileSync(path.join(d1, 'src', '.env.json'), '{"key":"synthetic-probe"}\n');
  const r1 = cp.spawnSync(PYTHON, [path.join(d1, 'scripts', 'package-windows.py')], { cwd: d1, encoding: 'utf8', windowsHide: true });
  assert.notEqual(r1.status, 0, 'untracked src/.env.json must be refused');
  assert.match(r1.stderr, /package-windows\.py:.*\.env\.json/);
  assert.doesNotMatch(r1.stderr, /Traceback/);

  // F6a: unstaged deletion of a tracked file exits cleanly without traceback.
  const d2 = kitProbeDir(t);
  fs.unlinkSync(path.join(d2, 'app', 'logos', 'claude.png'));
  const r2 = cp.spawnSync(PYTHON, [path.join(d2, 'scripts', 'package-windows.py')], { cwd: d2, encoding: 'utf8', windowsHide: true });
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /package-windows\.py:.*claude\.png/);
  assert.doesNotMatch(r2.stderr, /Traceback/);

  // F6b: exported tree without .git exits cleanly without traceback.
  const d3 = kitProbeDir(t);
  fs.rmSync(path.join(d3, '.git'), { recursive: true, force: true });
  const r3 = cp.spawnSync(PYTHON, [path.join(d3, 'scripts', 'package-windows.py')], { cwd: d3, encoding: 'utf8', windowsHide: true });
  assert.notEqual(r3.status, 0);
  assert.match(r3.stderr, /package-windows\.py:/);
  assert.doesNotMatch(r3.stderr, /Traceback/);
});

// F7: resizeWatchdog.Tick is subscribed once, never inside BeginResizePreview.
test('F7: resizeWatchdog.Tick is not subscribed repeatedly inside BeginResizePreview', () => {
  const layout = fs.readFileSync(path.join(ROOT, 'app', 'MainForm.Layout.cs'), 'utf8').replace(/\r/g, '');
  const m = layout.match(/void\s+BeginResizePreview\s*\(\)[\s\S]*?\n        \}/);
  assert.ok(m, 'BeginResizePreview found');
  assert.doesNotMatch(m[0], /resizeWatchdog\.Tick\s*\+=/, 'resizeWatchdog.Tick must be wired once in constructor, not inside BeginResizePreview');
});

// F8a: settings.load accepts a UTF-8 BOM in settings.json.
test('F8a: settings.load reads settings.json saved with a UTF-8 BOM', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-bom-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'settings.json'), '\uFEFF{"host":"127.0.0.1","port":18497,"backendPort":18498}\n', 'utf8');
  const loaded = settings.load(dir);
  assert.equal(loaded.port, 18497);
  assert.equal(loaded.backendPort, 18498);
});

// F8b: GatewayControl.ConfiguredOrigin reads custom host/port from settings.json (including UTF-8 BOM).
test('F8b: Windows app resolves initial origin from settings.json before first status poll', (t) => {
  if (!WINDOWS) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-origin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'settings.json'), '\uFEFF{"host":"localhost","port":18555}\n', 'utf8');
  const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions
$stamp = Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid()).ToString() + '.cs')
try {
  [IO.File]::WriteAllText($stamp, 'namespace DSHProxy { internal static class BuildInfo { public const string Stamp="test"; }}')
  $files = @(Get-ChildItem app/*.cs | Where-Object Name -ne 'BuildInfo.cs' | ForEach-Object FullName) + @($stamp)
  Add-Type -Path $files -ReferencedAssemblies Accessibility,System,System.Core,System.Drawing,System.Windows.Forms,System.Web.Extensions,System.Net -IgnoreWarnings
} finally { [IO.File]::Delete($stamp) }
$t = [DSHProxy.WindowsLaneEditor].Assembly.GetType('DSHProxy.GatewayControl', $true)
$m = $t.GetMethod('ConfiguredOrigin', [Reflection.BindingFlags]'Public,NonPublic,Static')
if ($null -eq $m) { throw 'ConfiguredOrigin missing' }
Write-Output ($m.Invoke($null, @()))
`;
  const run = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], {
    cwd: ROOT,
    env: { ...process.env, DSHPROXY_HOME: dir },
    encoding: 'utf8',
    windowsHide: true
  });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.equal(run.stdout.trim(), 'http://localhost:18555');
});
