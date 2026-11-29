// Exercise actual WinForms controls on an STA thread with a synthetic status and
// an in-process save callback. No gateway, settings files, accounts or models.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('Windows lane editor edits an ordered draft and only persists explicit Save', { skip: process.platform !== 'win32' }, () => {
  const script = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions
# CI has a compiled executable. A clean local checkout compiles the same sources
# in memory, providing just the generated display stamp in a temporary folder.
if(Test-Path 'DSHProxy.exe'){[void][Reflection.Assembly]::LoadFrom((Resolve-Path 'DSHProxy.exe').Path)} else {
 $stamp=Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid()).ToString()+'.cs')
 try {
  [IO.File]::WriteAllText($stamp,'namespace DSHProxy { internal static class BuildInfo { public const string Stamp="test"; }}')
  $files=@(Get-ChildItem app/*.cs | Where-Object Name -ne 'BuildInfo.cs' | ForEach-Object FullName)+@($stamp)
  Add-Type -Path $files -ReferencedAssemblies Accessibility,System,System.Core,System.Drawing,System.Windows.Forms,System.Web.Extensions,System.Net -IgnoreWarnings
 } finally { [IO.File]::Delete($stamp) }
}
$lanes=[Collections.Generic.Dictionary[string,string[]]]::new()
$lanes.Add('main',[string[]]@('a','b')); $lanes.Add('other',[string[]]@('b'))
$script:calls=0
$save={param($prior,$name,$models) $script:calls++; if($prior -cne 'main' -or $name -cne 'new-main' -or ($models -join ',') -cne 'b,c'){throw 'bad payload'}; return [Threading.Tasks.Task]::CompletedTask}
$f=[DSHProxy.WindowsLaneEditor]::new($lanes,[string[]]@('a','b','c','lane-other','c'),'main',$save)
function ctl($id){return $f.Controls.Find($id,$true)[0]}
try {
 $f.Show(); [Windows.Forms.Application]::DoEvents()
 (ctl 'laneName').Text='other'; if((ctl 'save').Enabled){throw 'duplicate name accepted'}
 (ctl 'laneName').Text='new-main'; (ctl 'ladder').SelectedIndex=1; (ctl 'up').PerformClick()
 if((ctl 'ladder').Items[0] -cne 'b'){throw 'move failed'}
 (ctl 'ladder').SelectedIndex=1; (ctl 'remove').PerformClick()
 if((ctl 'addModel').Items.Contains('lane-other') -or (ctl 'addModel').Items.Contains('b')){throw 'invalid choice'}
 (ctl 'addModel').SelectedItem='c'; (ctl 'add').PerformClick()
 if($script:calls -ne 0){throw 'draft wrote early'}; (ctl 'save').PerformClick()
 if($script:calls -ne 1 -or $f.DialogResult -ne 'OK'){throw 'save did not commit exactly once'}
} finally {$f.Dispose()}
$script:attempts=0
$reject={param($p,$n,$m) $script:attempts++; throw 'Not offered right now: c.'}
$f=[DSHProxy.WindowsLaneEditor]::new($lanes,[string[]]@('a','b','c'),'other',$reject)
try {
 $f.Show(); [Windows.Forms.Application]::DoEvents()
 (ctl 'remove').PerformClick(); if((ctl 'save').Enabled){throw 'empty ladder accepted'}
 (ctl 'addModel').SelectedItem='c'; (ctl 'add').PerformClick(); (ctl 'save').PerformClick()
 if($script:attempts -ne 1 -or !(ctl 'save').Enabled -or (ctl 'problem').Text -notlike '*Not offered right now*' -or !(ctl 'ladder').Items.Contains('c')){throw 'rejection lost draft/error'}
 (ctl 'cancel').PerformClick(); if($script:attempts -ne 1){throw 'cancel retried the mutation'}
} finally {$f.Dispose()}
`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script,'utf16le').toString('base64')], {cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:60000});
  assert.ifError(r.error); assert.equal(r.status,0,r.stderr || r.stdout);
});

// The settings file keeps a lane name of at most 31 characters and drops a longer
// one, so the editor must not offer to save a name the gateway will not hold.
test('Windows lane editor accepts a 31-character lane name, refuses 32, and says 31', { skip: process.platform !== 'win32' }, () => {
  const script = String.raw`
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
$lanes=[Collections.Generic.Dictionary[string,string[]]]::new()
$lanes.Add('main',[string[]]@('a'))
$save={param($prior,$name,$models) return [Threading.Tasks.Task]::CompletedTask}
$f=[DSHProxy.WindowsLaneEditor]::new($lanes,[string[]]@('a','b'),'main',$save)
function ctl($id){return $f.Controls.Find($id,$true)[0]}
try {
 $f.Show(); [Windows.Forms.Application]::DoEvents()
 (ctl 'laneName').Text='${'a'.repeat(31)}'; if(!(ctl 'save').Enabled){throw 'a 31-character lane name was refused'}
 (ctl 'laneName').Text='${'a'.repeat(32)}'; if((ctl 'save').Enabled){throw 'a 32-character lane name was accepted'}
 if((ctl 'problem').Text -notlike '*31*'){throw ('the sentence does not say 31: '+(ctl 'problem').Text)}
} finally {$f.Dispose()}
`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script,'utf16le').toString('base64')], {cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:60000});
  assert.ifError(r.error); assert.equal(r.status,0,r.stderr || r.stdout);
});

// Runs on every system, on the sources: the SwiftUI editor has no seam a test can
// drive. It reads the pattern each editor checks a name against and the sentence it
// shows, and compares them with what the settings file keeps.
test('both lane editors accept exactly the lane names the settings file keeps, and say 31', () => {
  const fs = require('node:fs');
  const { sanitize } = require('../src/settings');
  const kept = name => Object.hasOwn(sanitize({ lanes: { [name]: ['some/model'] } }).lanes, name);
  const source = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
  const names = ['a', 'a'.repeat(31), 'a'.repeat(32), 'a' + '-9'.repeat(15), 'a' + '-9'.repeat(15) + 'x', 'a'.repeat(40), '', 'A', '9a', '-a', 'a_b', 'a b'];
  assert.deepEqual(names.map(kept), [true, true, false, true, false, false, false, false, false, false, false, false]);
  const editors = {
    'app/WindowsLaneEditor.cs': [/Regex\.IsMatch\(laneName\.Text,@"\\A(.+?)\\z"\)/, /"Use up to (\d+) lowercase letters, digits or dashes, starting with a letter\."/g],
    'app-macos/Sources/DSHProxyApp/LaneEditor.swift': [/name\.range\(of: #"\^(.+?)\$"#, options: \.regularExpression\)/, /at most (\d+) characters\."/g],
  };
  for (const [file, [check, sentence]] of Object.entries(editors)) {
    const text = source(file), pattern = check.exec(text);
    assert.ok(pattern, `${file}: the lane-name check was not found`);
    const accepts = new RegExp('^' + pattern[1] + '$');
    assert.deepEqual(names.filter(name => accepts.test(name)), names.filter(kept), `${file}: names the editor accepts`);
    const said = [...text.matchAll(sentence)].map(match => match[1]);
    assert.ok(said.length > 0, `${file}: the sentence about the name was not found`);
    assert.deepEqual(said, said.map(() => '31'), `${file}: the length the editor announces`);
  }
});
