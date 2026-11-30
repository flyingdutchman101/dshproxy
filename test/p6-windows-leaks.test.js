// The Windows app's native leaks and the CLI's tree kill (docs/work/0032-desktop-split,
// D1–D4), through the compiled DSHProxy.exe or the same sources compiled in memory.
// Stand-in scripts in temporary folders and loopback fixtures only: no gateway, no
// data folder, no account. Each test returns at once off Windows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const repo = path.resolve(__dirname, '..');
const windows = process.platform === 'win32';
// A PowerShell single-quoted literal: nothing in it is expanded.
const lit = text => "'" + String(text).replace(/'/g, "''") + "'";

// As in test/p0-windows-host.test.js. Exceptions on the window thread are thrown,
// not shown in a box that would wait for a click.
const loadApp = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions
[Windows.Forms.Application]::SetUnhandledExceptionMode([Windows.Forms.UnhandledExceptionMode]::ThrowException)
if(Test-Path 'DSHProxy.exe'){[void][Reflection.Assembly]::LoadFrom((Resolve-Path 'DSHProxy.exe').Path)} else {
 $stamp=Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid()).ToString()+'.cs')
 try {
  [IO.File]::WriteAllText($stamp,'namespace DSHProxy { internal static class BuildInfo { public const string Stamp="test"; }}')
  $files=@(Get-ChildItem app/*.cs | Where-Object Name -ne 'BuildInfo.cs' | ForEach-Object FullName)+@($stamp)
  Add-Type -Path $files -ReferencedAssemblies Accessibility,System,System.Core,System.Drawing,System.Windows.Forms,System.Web.Extensions,System.Net -IgnoreWarnings
 } finally { [IO.File]::Delete($stamp) }
}
$app=[DSHProxy.WindowsLaneEditor].Assembly
function T($name){ return $app.GetType('DSHProxy.'+$name,$true) }
$bind=[Reflection.BindingFlags]'Public,NonPublic,Static,Instance'
function pump($times){ for($i=0;$i -lt $times;$i++){ [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 10 } }
`;

// The script writes its findings to a file. The run ends on 'exit', not 'close': a
// process the code under test failed to end may hold a pipe inherited from it.
function powershell(script, folder, env = process.env) {
  const out = path.join(folder, 'powershell-out.txt');
  const full = `$out=${lit(out)}
function say($text){ [IO.File]::AppendAllText($out,[string]$text+[Environment]::NewLine) }
try {
${loadApp}
${script}
} catch { say ('ERROR '+$_.Exception.ToString()); exit 3 }
`;
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')],
      { cwd: repo, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
    const timer = setTimeout(() => child.kill(), 150000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', status => {
      clearTimeout(timer);
      child.stderr.destroy();
      const text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
      resolve({ status, text, said: text + stderr });
    });
  });
}
const marked = (text, mark) => text.split(/\r?\n/).filter(line => line.startsWith(mark + ' ')).map(line => line.slice(mark.length + 1));
const folder = (t, name) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return root;
};
// Whether a process of that id is running, asked directly of the OS kernel
// (avoids transient tasklist.exe failures under heavy parallel test load).
const running = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
};
// Ends a process this test started, with everything it started.
const end = pid => require('child_process').spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });

// D2. The stand-in command starts a process of its own and then hangs. It starts
// it detached, as src/self-update/desktop-host.js does: Node puts a child started
// otherwise into a job object that ends it together with Node, so killing Node
// alone would already end it and the test could not tell the two kills apart.
test('a CLI command that times out is ended together with the processes it started', async t => {
  if (!windows) return;
  const root = folder(t, 'dsh-cli-tree-');
  const pidFile = path.join(root, 'grandchild.pid');
  let pid = 0;
  // Whatever happened: the pid is read here too, in case an assert came first.
  t.after(() => {
    if (!pid && fs.existsSync(pidFile)) pid = Number(fs.readFileSync(pidFile, 'utf8')) || 0;
    if (pid && running(pid)) end(pid);
  });
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin', 'dshproxy.js'), `
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: os.tmpdir(), detached: true, stdio: 'ignore', windowsHide: true });
child.on('error', () => {});
fs.writeFileSync(path.join(__dirname, '..', 'grandchild.pid'), String(child.pid));
child.unref();
setInterval(() => {}, 1000);
`);
  const r = await powershell(`
$type=T 'Cli'
$cli=[Activator]::CreateInstance($type,[object[]]@(${lit(root)},${lit(process.execPath)}))
$run=$type.GetMethod('Run',[Type[]]@([string[]],[string],[int]))
$result=$run.Invoke($cli,[object[]]@([string[]]@('hang'),$null,8000))
say ('CODE '+$result.GetType().GetField('Code').GetValue($result))
`, root);
  assert.equal(r.status, 0, r.said);
  assert.deepEqual(marked(r.text, 'CODE'), ['-1'], 'the command was ended as timed out');
  assert.ok(fs.existsSync(pidFile), 'the stand-in started its own process before the timeout');
  pid = Number(fs.readFileSync(pidFile, 'utf8'));
  const deadline = Date.now() + 5000;
  while (running(pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(running(pid), false, 'the process the timed-out command started is still running');
});

// D1. The Voice switch rows of the provider picker, rebuilt by Refresh against a
// stand-in `provider-picker voice list`. MainForm is made without its constructor
// (which looks for the real DSHProxy folder and Node), as a bare Form with only
// the command runner set: the picker uses nothing else of it.
test('the provider picker releases the switch rows it rebuilds, and keeps them when the command fails', async t => {
  if (!windows) return;
  const root = folder(t, 'dsh-picker-');
  const mode = path.join(root, 'mode');
  const calls = path.join(root, 'calls.txt');
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(mode, 'ok');
  fs.writeFileSync(path.join(root, 'bin', 'dshproxy.js'), `
const fs = require('fs');
const path = require('path');
const mode = fs.readFileSync(path.join(__dirname, '..', 'mode'), 'utf8').trim();
if (mode === 'fail') throw new Error('synthetic failure');
// A switch's own command (… on / … off) is recorded, and fails in 'toggle-fail'.
const args = process.argv.slice(2);
if (['on', 'off'].includes(args[args.length - 1])) {
  fs.appendFileSync(path.join(__dirname, '..', 'calls.txt'), args.join(' ') + '\\n');
  if (mode === 'toggle-fail') throw new Error('synthetic switch failure');
}
process.stdout.write(JSON.stringify([1, 2, 3, 4, 5].map(n => ({ id: 'voice-' + n, name: 'Voice ' + n, enabled: n % 2 === 0 }))));
`);
  const r = await powershell(`
Add-Type -TypeDefinition 'public static class GuiCount { [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern int GetGuiResources(System.IntPtr process, int flags); }'
$mainType=T 'MainForm'
$cli=[Activator]::CreateInstance((T 'Cli'),[object[]]@(${lit(root)},${lit(process.execPath)}))
$form=[Runtime.Serialization.FormatterServices]::GetUninitializedObject($mainType)
[void][Windows.Forms.Form].GetConstructor([Type]::EmptyTypes).Invoke($form,$null)
$mainType.GetField('cli',$bind).SetValue($form,$cli)
$panel=$mainType.GetMethod('BuildProviderPickerControls',$bind).Invoke($form,[object[]]@('voice'))
$rows=$panel.Controls[0]; $refresh=$panel.Controls[1]; $status=$panel.Controls[2]
$shell=New-Object Windows.Forms.Form
$shell.ShowInTaskbar=$false; $shell.Size=New-Object Drawing.Size(720,520)
$shell.Controls.Add($panel); $shell.Show(); pump 5
# Only now: the picker loads by itself when shown to a window that has a handle.
[void]$form.Handle
$click=[Windows.Forms.Control].GetMethod('OnClick',$bind)
function rebuild {
 $status.Text='pending'
 [void]$click.Invoke($refresh,[object[]]@([EventArgs]::Empty))
 $deadline=[DateTime]::UtcNow.AddSeconds(60)
 while($status.Text -eq 'pending' -or -not $panel.Enabled){
  if([DateTime]::UtcNow -gt $deadline){ throw 'the picker did not finish' }
  pump 1
 }
 pump 5
}
$me=[Diagnostics.Process]::GetCurrentProcess().Handle
rebuild; rebuild; rebuild
$before=[GuiCount]::GetGuiResources($me,1)
for($n=0;$n -lt 30;$n++){ rebuild }
$after=[GuiCount]::GetGuiResources($me,1)
say ('ROWS '+$rows.Controls.Count)
say ('GROWTH '+($after-$before))
[IO.File]::WriteAllText(${lit(mode)},'fail')
rebuild
say ('FAILED '+$rows.Controls.Count+' '+$status.Text)
# A switch whose own command fails: Voice 1 (off) is clicked, its 'on' exits 1.
[IO.File]::WriteAllText(${lit(mode)},'toggle-fail')
rebuild
$voice1=@($rows.Controls | Where-Object { $_.Text -eq 'Voice 1' })[0]
say ('BEFORE '+$voice1.Checked)
$status.Text='pending'
[void]$click.Invoke($voice1,[object[]]@([EventArgs]::Empty))
$deadline=[DateTime]::UtcNow.AddSeconds(60)
while($status.Text -eq 'pending' -or -not $panel.Enabled){
 if([DateTime]::UtcNow -gt $deadline){ throw 'the switch command did not finish' }
 pump 1
}
pump 5
say ('SWITCH '+$voice1.Checked+' '+$rows.Controls.Count+' '+$status.Text)
$shell.Dispose()
`, root);
  assert.equal(r.status, 0, r.said);
  assert.deepEqual(marked(r.text, 'ROWS'), ['5'], r.said);
  const growth = Number(marked(r.text, 'GROWTH')[0]);
  // 30 rebuilds of 5 rows: 150 windows when the old rows are only taken off.
  assert.ok(growth < 30, `USER objects grew by ${growth} over 30 rebuilds of 5 rows`);
  const failed = marked(r.text, 'FAILED')[0] || '';
  assert.match(failed, /^5 Could not load/, 'a failed command keeps the switches as they were: ' + failed);
  assert.deepEqual(marked(r.text, 'BEFORE'), ['False'], r.said);
  const switched = marked(r.text, 'SWITCH')[0] || '';
  assert.match(switched, /^False 5 Could not load/, 'the clicked switch is set back when its command fails: ' + switched);
  const sent = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  assert.deepEqual(sent, ['provider-picker voice voice-1 on'], 'setting the switch back sent no command of its own');
});

// D3. A gateway that answers the status check with something other than 200.
// While such a response is not disposed it keeps its connection. Two things hide
// that by default, and the test undoes both:
// - .NET does not limit connections to a loopback address, so a held connection
//   only adds one more. Here the address gets a limit of 2: once two answers hold
//   theirs, a later check waits for a connection, times out and never arrives.
// - A short answer arrives whole with its headers, and .NET then frees the
//   connection by itself (Windows CI: a 32-byte answer passed on the old code).
//   Here the answer is 1 MiB, so most of it is still unread when the check ends.
// D3 is not observable here: the old code passes this test too (Windows CI,
// 30 Nov). It asserts only that a 503 answer reads as "not running" every time.
test('the gateway check reads an answer that is not 200 as not running, every time', async t => {
  if (!windows) return;
  const root = folder(t, 'dsh-answers-');
  const body = '{"error":"synthetic: not ready","padding":"' + 'x'.repeat(1024 * 1024) + '"}';
  let open = 0, most = 0, checks = 0;
  const server = http.createServer((req, res) => {
    checks++;
    most = Math.max(most, open);
    res.writeHead(503, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  });
  server.keepAliveTimeout = 60000;
  server.on('connection', socket => { open++; socket.on('close', () => { open--; }); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  const origin = `http://127.0.0.1:${port}`;
  const r = await powershell(`
[Net.ServicePointManager]::DefaultConnectionLimit=2
[Net.ServicePointManager]::FindServicePoint([Uri]${lit(origin + '/dshproxy/status')}).ConnectionLimit=2
$answers=(T 'MainForm').GetMethod('GatewayAnswers',$bind,$null,[Type[]]@([string]),$null)
$said=@()
for($n=0;$n -lt 20;$n++){ $said+=[string]$answers.Invoke($null,[object[]]@(${lit(origin)})) }
say ('ANSWERS '+($said -join ','))
`, root);
  assert.equal(r.status, 0, r.said);
  assert.deepEqual(marked(r.text, 'ANSWERS'), [Array(20).fill('False').join(',')]);
  assert.equal(checks, 20, `only ${checks} of 20 checks reached the gateway: the others waited for a connection an earlier answer still held`);
  assert.ok(most <= 3, `${most} connections were open at once during 20 checks`);
});

// D4. Each dialog is opened, what it shows is collected while it is open (fonts,
// its icon, button images), and it is closed. Once the dialog is gone each of them
// must be disposed. GDI+ fonts and bitmaps are not GDI handles, so GetGuiResources
// does not see them: a disposed one is recognised by refusing to be read.
test('dialogs dispose the fonts, icons and images they make, and a button its background', async t => {
  if (!windows) return;
  const root = folder(t, 'dsh-dialogs-');
  const r = await powershell(`
$default=(New-Object Windows.Forms.Form).Icon
function walk($c){ $c; foreach($x in $c.Controls){ walk $x } }
function capture($d){
 $things=[Collections.ArrayList]::new()
 foreach($c in @(walk $d)){
  [void]$things.Add(@(('font of '+$c.GetType().Name),$c.Font))
  if(($c -is [Windows.Forms.ButtonBase] -or $c -is [Windows.Forms.PictureBox]) -and $null -ne $c.Image){ [void]$things.Add(@(('image of '+$c.GetType().Name),$c.Image)) }
 }
 if(-not [object]::ReferenceEquals($d.Icon,$default)){ [void]$things.Add(@('icon',$d.Icon)) }
 return ,$things
}
function live($things){
 $left=@()
 foreach($t in $things){
  $alive=$true
  try {
   if($t[1] -is [Drawing.Font]){ [void]$t[1].GetHeight() }
   elseif($t[1] -is [Drawing.Icon]){ [void][Drawing.Icon].GetProperty('Handle').GetValue($t[1],$null) }
   else { [void][Drawing.Image].GetProperty('Width').GetValue($t[1],$null) }
  } catch { $alive=$false }
  if($alive){ $left+=$t[0] }
 }
 return ,$left
}
$timer=New-Object Windows.Forms.Timer
$timer.Interval=250
$timer.Add_Tick({
 $d=@([Windows.Forms.Application]::OpenForms | Where-Object { $_.Modal }) | Select-Object -Last 1
 if($null -eq $d){ return }
 $timer.Stop()
 $script:seen=capture $d
 # RestartWaitDialog takes a close as Cancel and stays until its wait has ended.
 $finish=$d.GetType().GetMethod('Finish',[Type]::EmptyTypes)
 if($null -ne $finish){ [void]$finish.Invoke($d,$null) } else { $d.Close() }
})
function probe($name,[scriptblock]$open){
 $script:seen=$null
 $timer.Start()
 & $open
 $timer.Stop()
 pump 3
 if($null -eq $script:seen){ throw ($name+': the dialog was not seen') }
 say ('DIALOG '+$name+'|'+$script:seen.Count+'|'+((live $script:seen) -join '; '))
}
$display=[Collections.Generic.Dictionary[string,object]]::new()
probe 'Msg.Show' { [void](T 'Msg').GetMethod('Show',[Type[]]@([string],[string],[Windows.Forms.MessageBoxButtons],[Windows.Forms.MessageBoxIcon])).Invoke($null,[object[]]@('Synthetic question?','Synthetic',[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Warning)) }
probe 'KeyDialog' { [void](T 'KeyDialog').GetMethod('Ask').Invoke($null,[object[]]@($null,'Synthetic')) }
$routes=[Collections.Generic.List[string]]::new(); $routes.Add('synthetic-route')
probe 'RouteDialog' { [void](T 'RouteDialog').GetMethod('Ask').Invoke($null,[object[]]@($null,'synthetic-model',$routes,'synthetic-route',$true,$display)) }
$credits=[Collections.ArrayList]::new(); $windows=[Collections.ArrayList]::new()
$credit=[Collections.Generic.Dictionary[string,object]]::new(); $credit['title']='Synthetic reset'; [void]$credits.Add($credit)
probe 'ResetDialog' { [void](T 'ResetDialog').GetMethod('Choose').Invoke($null,[object[]]@($null,'Synthetic','synthetic@example.invalid',$credits,$windows,1,$display)) }
$lineType=T 'SetupLine'
$listType=[Collections.Generic.List\`1].MakeGenericType($lineType)
$lines=[Activator]::CreateInstance($listType)
[void]$listType.GetMethod('Add').Invoke($lines,[object[]]@([Activator]::CreateInstance($lineType,[object[]]@([Enum]::Parse((T 'SetupMark'),'ToDo'),'Synthetic line','Synthetic detail'))))
$setup=(T 'SetupDialog').GetMethod('Show',$bind,$null,[Type[]]@([Windows.Forms.IWin32Window],[string],$listType,[string],[string],[string]),$null)
probe 'SetupDialog' { [void]$setup.Invoke($null,[object[]]@($null,'Synthetic heading',$lines,'OK','Cancel','C:\\synthetic')) }
$planType=T 'AntigravitySetup+Plan'
$plan=[Activator]::CreateInstance($planType)
$planType.GetField('Steps').GetValue($plan).Add([string[]]@('Synthetic step','Synthetic detail'))
probe 'AntigravitySetup' { [void](T 'AntigravitySetup').GetMethod('Ask').Invoke($null,[object[]]@($null,$plan)) }
$control=[Activator]::CreateInstance((T 'GatewayControl'),[object[]]@([Func[string]]{ 'http://127.0.0.1:9' }))
probe 'RestartWaitDialog' {
 $d=[Activator]::CreateInstance((T 'RestartWaitDialog'),[object[]]@(1,[Action]{}))
 try { [void]$d.ShowDialog() } finally { $d.Dispose() }
}
probe 'HarnessWaitDialog' {
 $d=[Activator]::CreateInstance((T 'HarnessWaitDialog'),[object[]]@([Func[bool]]{ $true }))
 try { [void]$d.ShowDialog() } finally { $d.Dispose() }
}
probe 'SignInDialog' {
 $d=[Activator]::CreateInstance((T 'SignInDialog'),[object[]]@($control,$null,$display))
 try { [void]$d.ShowDialog() } finally { $d.Dispose() }
}

# A button that has drawn itself, disposed with the panel it is on while that
# panel is still on screen: nothing hides it first.
$shell=New-Object Windows.Forms.Form
$shell.ShowInTaskbar=$false; $shell.Size=New-Object Drawing.Size(400,300)
$panel=New-Object Windows.Forms.Panel; $panel.Size=New-Object Drawing.Size(300,200)
$button=[Activator]::CreateInstance((T 'PillButton'))
$button.Text='Synthetic'; $button.Size=New-Object Drawing.Size(140,40)
$panel.Controls.Add($button); $shell.Controls.Add($panel); $shell.Show(); pump 5
$button.Refresh()
$bitmap=(T 'PillButton').GetField('background',$bind).GetValue($button)
if($null -eq $bitmap){ throw 'the button drew no background' }
$panel.Dispose(); pump 3
$pair=[Collections.ArrayList]::new(); [void]$pair.Add(@('background',$bitmap))
say ('BUTTON '+((live $pair) -join '; '))
$shell.Dispose()
`, root);
  assert.equal(r.status, 0, r.said);
  const dialogs = marked(r.text, 'DIALOG').map(line => line.split('|'));
  assert.deepEqual(dialogs.map(([name]) => name), ['Msg.Show', 'KeyDialog', 'RouteDialog', 'ResetDialog', 'SetupDialog', 'AntigravitySetup', 'RestartWaitDialog', 'HarnessWaitDialog', 'SignInDialog']);
  for (const [name, count, left] of dialogs) {
    assert.ok(Number(count) > 0, `${name}: nothing was collected`);
    assert.equal(left, '', `${name}: still alive after the dialog closed: ${left}`);
  }
  assert.deepEqual(marked(r.text, 'BUTTON'), [''], 'the background of a disposed button is still alive');
});
