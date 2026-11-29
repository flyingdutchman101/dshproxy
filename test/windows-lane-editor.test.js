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
$save=[System.Func[string,string,string[],System.Threading.Tasks.Task]]{param($prior,$name,$models) $script:calls++; if($prior -cne 'main' -or $name -cne 'new-main' -or ($models -join ',') -cne 'b,c'){throw 'bad payload'}; return [Threading.Tasks.Task]::CompletedTask}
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
$reject=[System.Func[string,string,string[],System.Threading.Tasks.Task]]{param($p,$n,$m) $script:attempts++; throw 'Not offered right now: c.'}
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
