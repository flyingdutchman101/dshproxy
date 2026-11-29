// The Windows desktop host, through the compiled DSHProxy.exe and DSHProxyAcpGuardian.exe
// (app/build.ps1). Only local child processes and loopback fixtures on free ports: no
// gateway, no data folder, no account. Every test is skipped off Windows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const repo = path.resolve(__dirname, '..');
const windowsOnly = { skip: process.platform !== 'win32', timeout: 120000 };
// A PowerShell single-quoted literal: nothing in it is expanded.
const lit = text => "'" + String(text).replace(/'/g, "''") + "'";

// CI has a compiled executable. A clean local checkout compiles the same sources
// in memory, as test/windows-lane-editor.test.js does.
const loadApp = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions
if(Test-Path 'DSHProxy.exe'){[void][Reflection.Assembly]::LoadFrom((Resolve-Path 'DSHProxy.exe').Path)} else {
 $stamp=Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid()).ToString()+'.cs')
 try {
  [IO.File]::WriteAllText($stamp,'namespace DSHProxy { internal static class BuildInfo { public const string Stamp="test"; }}')
  $files=@(Get-ChildItem app/*.cs | Where-Object Name -ne 'BuildInfo.cs' | ForEach-Object FullName)+@($stamp)
  Add-Type -Path $files -ReferencedAssemblies Accessibility,System,System.Core,System.Drawing,System.Windows.Forms,System.Web.Extensions,System.Net -IgnoreWarnings
 } finally { [IO.File]::Delete($stamp) }
}
$app=[DSHProxy.WindowsLaneEditor].Assembly
`;

// Not spawnSync: the fixtures of this process must keep answering while PowerShell runs.
function powershell(script, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(loadApp + script, 'utf16le').toString('base64')],
      { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
    const timer = setTimeout(() => child.kill(), 100000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}
const marked = (stdout, mark) => stdout.split(/\r?\n/).filter(line => line.startsWith(mark + ' ')).map(line => line.slice(mark.length + 1));

// A5.1. Cli.Run starts node on bin\dshproxy.js of its folder; here that script
// only reports the arguments it received.
test('the command line gives each argument to the child unchanged, whatever its backslashes and quotes', windowsOnly, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cli-quote-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin', 'dshproxy.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
  // "next" shows whether the argument before it swallowed the rest of the line.
  const cases = [
    ['C:\\Program Files\\DSHProxy\\', 'next'],   // ends in a backslash, needs quotes
    ['a\\"b', 'next'],                             // a backslash before a quote
    ['two words\\\\', 'next'],                     // ends in two backslashes
    ['x\\\\"y z', 'next'],                         // two backslashes before a quote
    ['say "hi"', 'next'],
    ['C:\\no-space\\', 'next'],
    ['', 'next'],
    ['plain', 'next'],
  ];
  const script = `
$type=$app.GetType('DSHProxy.Cli',$true)
$cli=[Activator]::CreateInstance($type,[object[]]@(${lit(root)},${lit(process.execPath)}))
$run=$type.GetMethod('Run',[Type[]]@([string[]],[string],[int]))
${cases.map(argv => `$r=$run.Invoke($cli,[object[]]@([string[]]@(${argv.map(lit).join(',')}),$null,20000))
[Console]::Out.WriteLine('ARGV '+$r.GetType().GetField('Out').GetValue($r))`).join('\n')}
`;
  const r = await powershell(script);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.deepEqual(marked(r.stdout, 'ARGV').map(line => JSON.parse(line)), cases);
});

// A5.2. The proxy is set for the PowerShell process alone; no system setting is touched.
// It claims every address, loopback too, so only the request's own route decides.
test('a control call reaches the loopback gateway directly when a proxy claims every address', windowsOnly, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-proxy-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'control.token'), 'synthetic-control-token\n');
  const listen = handler => new Promise(resolve => {
    const server = http.createServer(handler);
    t.after(() => { server.closeAllConnections(); server.close(); });
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  const direct = [], viaProxy = [];
  const gateway = await listen((req, res) => {
    let body = '';
    req.setEncoding('utf8').on('data', text => { body += text; }).on('end', () => {
      direct.push({ method: req.method, url: req.url, token: req.headers['x-dshproxy-token'], body });
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
    });
  });
  const proxy = await listen((req, res) => { viaProxy.push(req.method + ' ' + req.url); req.resume(); res.writeHead(502); res.end('proxy'); });
  const script = `
Add-Type -TypeDefinition 'public sealed class EveryAddressProxy : System.Net.IWebProxy { private readonly System.Uri proxy; public EveryAddressProxy(string address) { proxy = new System.Uri(address); } public System.Net.ICredentials Credentials { get; set; } public System.Uri GetProxy(System.Uri destination) { return proxy; } public bool IsBypassed(System.Uri host) { return false; } }'
[Net.WebRequest]::DefaultWebProxy=[EveryAddressProxy]::new(${lit(`http://127.0.0.1:${proxy}`)})
$origin=[Func[string]]{${lit(`http://127.0.0.1:${gateway}`)}}
$type=$app.GetType('DSHProxy.GatewayControl',$true)
$control=[Activator]::CreateInstance($type,[object[]]@($origin))
$body=[Collections.Generic.Dictionary[string,object]]::new(); $body.Add('name','synthetic')
$answer=$type.GetMethod('Call').Invoke($control,[object[]]@('POST','lanes/set',$body,10000))
[Console]::Out.WriteLine('ANSWER '+$answer['ok'])
`;
  const r = await powershell(script, { ...process.env, DSHPROXY_HOME: home });
  assert.deepEqual(viaProxy, [], 'the control call was sent to the proxy');
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.deepEqual(direct, [{ method: 'POST', url: '/dshproxy/control/lanes/set', token: 'synthetic-control-token', body: '{"name":"synthetic"}' }]);
  assert.deepEqual(marked(r.stdout, 'ANSWER'), ['True']);
});

// A5.3. Through spawnOwned, the way the ACP client starts the guardian.
test('the ACP guardian exits with the exit code of its child', windowsOnly, async () => {
  const { spawnOwned } = require('../src/antigravity-cli/process-tree');
  const exitCode = code => new Promise((resolve, reject) => {
    const child = spawnOwned(process.execPath, ['-e', `process.exit(${code})`], { cwd: os.tmpdir() });
    child.once('error', reject); child.once('exit', (status, signal) => resolve(status ?? signal));
    child.stdout.resume(); child.stdin.end();
  });
  assert.equal(await exitCode(23), 23);
  assert.equal(await exitCode(0), 0);
});
