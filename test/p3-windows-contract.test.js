// The Windows app's readers of Node's display contract (app/DisplayContract.cs),
// through the compiled DSHProxy.exe: the text of the committed fixtures, which
// Node produces (scripts/display-contract.js), goes in, and what the pages would
// show comes out. Static members are called by reflection from Windows
// PowerShell, so no window, gateway, data folder or account is involved.
// Only Windows can run C#; elsewhere each test returns at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '..');
const fixture = require('./fixtures/display-contract.json');
const tolerant = require('./fixtures/display-contract-tolerant.json');
const presets = require('../src/presets');
// A PowerShell single-quoted literal: nothing in it is expanded.
const lit = text => "'" + String(text).replace(/'/g, "''") + "'";

// CI has a compiled executable. A clean local checkout compiles the same sources
// in memory, as test/p0-windows-host.test.js does. Say prints one answer as
// base64 of its UTF-8, so no console code page can change a character.
const prelude = String.raw`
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
$dc=$app.GetType('DSHProxy.DisplayContract',$true)
$vs=$app.GetType('DSHProxy.VideoSettings',$true)
$json=[Web.Script.Serialization.JavaScriptSerializer]::new()
function Call([string]$name,[object[]]$with){ return $dc.GetMethod($name).Invoke($null,$with) }
function Say([string]$label,$value){ if($null -eq $value){$value='<null>'}; [Console]::Out.WriteLine('A '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($label))+' '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value))) }
`;

// Runs the readers on one fixture file; the answers by label.
function answers(file, extra = '') {
  const script = prelude + String.raw`
$text=[IO.File]::ReadAllText(${lit(file)})
$root=$json.DeserializeObject($text)
$d=Call 'Parse' @($text)
foreach($code in @($d['reasons'].Keys)+@('a code nobody sent')){ Say ('reason:'+$code) (Call 'Reason' @($d,$code)) }
foreach($key in @($d['services'].Keys)+@('nobody')){ Say ('service:'+$key) (Call 'ServiceName' @($d,$key)); Say ('description:'+$key) (Call 'ServiceDescription' @($d,$key)) }
foreach($left in @([double]9.9,[double]10.0,[double]29.9,[double]30.0)){ Say ('level:'+$left.ToString([Globalization.CultureInfo]::InvariantCulture)) (Call 'LimitLevel' @($d,$left)) }
foreach($key in $d['apiCatalog']['providers'].Keys){ Say ('via:'+$key) ((Call 'ApiNames' @($d,$key,($key+'/some-model'))) -join '|') }
foreach($id in @('moonshot/kimi-k3','zai/glm-5.3','mistral/mistral-large','openrouter/moonshotai/kimi','openrouter/qwen/qwen3.8','openrouter/acme/model','qwen/glm-5.3','qwen/deepseek-v4','qwen/qwen3.8-flash','gemini/gemini-4','lab/north/chat')){ $p=$id.Substring(0,$id.IndexOf('/')); Say ('names:'+$id) ((Call 'ApiNames' @($d,$p,$id)) -join '|') }
foreach($state in @($d['apiCatalog']['status'].Keys)+@('aNewState')){ Say ('guidance:'+$state) (Call 'Guidance' @($d,$state)) }
foreach($route in @($d['video']['routeInfo'].Keys)+@('a-new-route')){ Say ('label:'+$route) (Call 'RouteLabel' @($d,$route)); Say ('route:'+$route) (Call 'RouteName' @($d,$route)); Say ('units:'+$route) (Call 'Units' @($d,$route)) }
foreach($m in $root['videoSettings']['models']){ $c=Call 'Company' @($d,$m['model']); Say ('company:'+$m['model']) $c; Say ('logo:'+$m['model']) ($vs.GetMethod('CompanyLogo').Invoke($null,[object[]]@($c))) }
$voice=Call 'VoiceModels' @($json.Serialize($root['voiceList']))
Say 'voice' ((@($voice) | ForEach-Object { $_.Key+'='+$_.Value }) -join ',')
` + extra;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { cwd: repo, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const said = {};
  for (const line of r.stdout.split(/\r?\n/)) {
    const [mark, label, value] = line.split(' ');
    if (mark === 'A') said[Buffer.from(label, 'base64').toString('utf8')] = Buffer.from(value || '', 'base64').toString('utf8');
  }
  return said;
}

const FILE = 'test/fixtures/display-contract.json';
const TOLERANT = 'test/fixtures/display-contract-tolerant.json';

test('the Windows readers show Node\'s reasons, services, thresholds, provider names and guidance', () => {
  // C# is compiled and run only on Windows (app/build.ps1); there is nothing to call here.
  if (process.platform !== 'win32') return;
  const said = answers(FILE);
  const { display } = fixture;
  for (const [code, sentence] of Object.entries(display.reasons)) assert.equal(said['reason:' + code], sentence, code);
  assert.equal(said['reason:a code nobody sent'], 'a code nobody sent');
  for (const [key, service] of Object.entries(display.services)) {
    assert.equal(said['service:' + key], service.name, key);
    assert.equal(said['description:' + key], service.description, key);
  }
  assert.equal(said['service:nobody'], 'nobody');
  assert.equal(said['description:nobody'], '');
  // V1: amber when less than 30 % is left, red when less than 10 %: strictly below.
  assert.deepEqual([said['level:9.9'], said['level:10'], said['level:29.9'], said['level:30']], ['critical', 'low', 'low', 'ok']);
  // V2: the Via (API) column is Node's provider label, as on the API keys page.
  for (const [key, label] of Object.entries(display.apiCatalog.providers)) assert.equal(said['via:' + key].split('|')[2], label, key);
  assert.equal(said['names:moonshot/kimi-k3'], 'kimi-k3|Moonshot AI|Kimi API (Moonshot)');
  assert.equal(said['names:zai/glm-5.3'], 'glm-5.3|Z.ai|GLM (Z.ai)');
  assert.equal(said['names:mistral/mistral-large'], 'mistral-large|Mistral AI|Mistral (EU)');
  assert.equal(said['names:openrouter/moonshotai/kimi'], 'kimi|Moonshot AI|OpenRouter');
  assert.equal(said['names:openrouter/qwen/qwen3.8'], 'qwen3.8|Alibaba|OpenRouter');
  assert.equal(said['names:openrouter/acme/model'], 'model|acme|OpenRouter');
  assert.equal(said['names:qwen/glm-5.3'], 'glm-5.3|Z.ai|Qwen Cloud');
  assert.equal(said['names:qwen/deepseek-v4'], 'deepseek-v4|DeepSeek|Qwen Cloud');
  assert.equal(said['names:qwen/qwen3.8-flash'], 'qwen3.8-flash|Alibaba|Qwen Cloud');
  assert.equal(said['names:gemini/gemini-4'], 'gemini-4|Google|Google Gemini API');
  assert.equal(said['names:lab/north/chat'], 'north/chat|Unknown|lab');
  for (const [state, sentence] of Object.entries(display.apiCatalog.status)) assert.equal(said['guidance:' + state], sentence, state);
  // A status Node has no sentence for still refuses the catalog.
  assert.equal(said['guidance:aNewState'], '<null>');
});

test('the Windows readers show Node\'s video routes, units and companies, and the voice models in Node\'s order', () => {
  // C# is compiled and run only on Windows (app/build.ps1); there is nothing to call here.
  if (process.platform !== 'win32') return;
  const said = answers(FILE);
  const { display, videoSettings, voiceList } = fixture;
  for (const [route, info] of Object.entries(display.video.routeInfo)) {
    assert.equal(said['label:' + route], info.label, route);
    assert.equal(said['route:' + route], info.label + ' \u00B7 ' + route, route);
    assert.equal(said['units:' + route], display.units[info.unit], route);
  }
  assert.equal(said['units:elevenlabs'], 'units not known to this app');
  assert.equal(said['label:a-new-route'], 'a-new-route');
  assert.equal(said['route:a-new-route'], 'a-new-route');
  assert.equal(said['units:a-new-route'], display.units.unknown);
  // V4: the company Node names, and none where it names none; logos only for the three the app has.
  for (const { model } of videoSettings.models) assert.equal(said['company:' + model], (display.video.models[model] || {}).company || '', model);
  assert.equal(said['company:flux-3'], 'Black Forest Labs');
  assert.equal(said['company:veo-3.1'], '');
  assert.equal(said['logo:seedance-2.5'], 'bytedance');
  assert.equal(said['logo:wan-3.0'], 'alibaba');
  assert.equal(said['logo:minimax-h3'], 'minimax');
  assert.equal(said['logo:flux-3'], '');
  // V5: Node's order, each with its operation.
  assert.equal(said.voice, voiceList.models.map(m => m.id + '=' + m.operation).join(','));
});

test('the Windows readers take the fields and codes a newer Node adds, and fall back without a contract', () => {
  // C# is compiled and run only on Windows (app/build.ps1); there is nothing to call here.
  if (process.platform !== 'win32') return;
  const status = { routing: { presets: presets.names().map(name => ({ name, label: presets.get(name).label, summary: presets.get(name).summary })) } };
  const extra = String.raw`
$e=Call 'Parse' @('{}')
Say 'bare:reason' (Call 'Reason' @($e,'older generation'))
Say 'bare:level' (Call 'LimitLevel' @($e,[double]1))
Say 'bare:via' ((Call 'ApiNames' @($e,'moonshot','moonshot/kimi-k3')) -join '|')
Say 'bare:guidance' (Call 'Guidance' @($e,'ready'))
Say 'bare:route' (Call 'RouteName' @($e,'kovapi'))
Say 'bare:units' (Call 'Units' @($e,'kovapi'))
Say 'bare:company' (Call 'Company' @($e,'wan-3.0'))
Say 'notjson:reason' (Call 'Reason' @((Call 'Parse' @('not json')),'known'))
Say 'presets' ((@(Call 'Presets' @($json.DeserializeObject(${lit(JSON.stringify(status))}))) | ForEach-Object { $_.Key+'='+$_.Value }) -join ',')
foreach($bad in @('not json','{}','{"models":[{"id":"eleven_v4"}]}','{"models":[{"id":"--output","operation":"tts"}]}')){ try { [void](Call 'VoiceModels' @($bad)); Say ('voicebad:'+$bad) 'accepted' } catch { Say ('voicebad:'+$bad) 'refused' } }
`;
  const said = answers(TOLERANT, extra);
  const { display, voiceList } = tolerant;
  assert.equal(said['reason:a reason added later'], display.reasons['a reason added later']);
  for (const [code, sentence] of Object.entries(display.reasons)) assert.equal(said['reason:' + code], sentence, code);
  assert.equal(said['units:krea'], display.units[display.video.routeInfo.krea.unit]);
  assert.equal(said['company:wan-3.0'], display.video.models['wan-3.0'].company);
  assert.equal(said.voice, voiceList.models.map(m => m.id + '=' + m.operation).join(','));
  // An older checkout sends no `display`: raw keys, no colour, nothing refused.
  assert.equal(said['bare:reason'], 'older generation');
  assert.equal(said['bare:level'], 'ok');
  assert.equal(said['bare:via'], 'kimi-k3|Unknown|moonshot');
  assert.equal(said['bare:guidance'], 'ready');
  assert.equal(said['bare:route'], 'kovapi');
  assert.equal(said['bare:units'], 'units not known to this app');
  assert.equal(said['bare:company'], '');
  assert.equal(said['notjson:reason'], 'known');
  // The preset buttons: Node's names and labels, in Node's order.
  assert.equal(said.presets, presets.names().map(name => name + '=' + presets.get(name).label).join(','));
  for (const bad of ['not json', '{}', '{"models":[{"id":"eleven_v4"}]}', '{"models":[{"id":"--output","operation":"tts"}]}']) assert.equal(said['voicebad:' + bad], 'refused', bad);
});

test('the Windows voice list keeps what macOS keeps, and the medical note is keyed as on macOS', () => {
  // C# is compiled and run only on Windows (app/build.ps1); there is nothing to call here.
  if (process.platform !== 'win32') return;
  // The rule of app-macos/Sources/DSHProxyKit/VoiceRequest.swift: a model Node marks as not
  // supported, or whose operation the app cannot send, is left out; one bad entry is skipped.
  const mixed = { models: [
    { id: 'scribe_v9', name: 'Scribe v9', operation: 'transcribe', supported: false },
    { id: 'eleven_v9', name: 'Eleven v9', operation: 'sing', supported: true },
    'not an entry',
    { id: 'eleven_v4', name: 'Eleven v4', operation: 'tts', supported: true },
    { id: 'eleven_v5', operation: 'tts' },
    { id: '--output', operation: 'tts', supported: true },
    { id: 'scribe_v3', name: 'Scribe v3', operation: 'transcribe', supported: true },
    { id: 'eleven_v4', name: 'Eleven v4 again', operation: 'change', supported: true }
  ] };
  const none = { models: [{ id: 'scribe_v9', operation: 'transcribe', supported: false }, { id: 'eleven_v9', operation: 'sing', supported: true }] };
  const ids = ['scribe_v2_medical', 'medical', 'medical_v1', 'scribe_v2_nonmedical', 'scribe_medicalx', 'scribe_v3'];
  const extra = String.raw`
Say 'voicemixed' ((@(Call 'VoiceModels' @(${lit(JSON.stringify(mixed))})) | ForEach-Object { $_.Key+'='+$_.Value }) -join ',')
try { [void](Call 'VoiceModels' @(${lit(JSON.stringify(none))})); Say 'voicenone' 'accepted' } catch { Say 'voicenone' 'refused' }
foreach($id in @(${ids.map(lit).join(',')})){ Say ('medical:'+$id) ([string](Call 'IsMedical' @($id))) }
`;
  const said = answers(FILE, extra);
  assert.equal(said.voicemixed, 'eleven_v4=tts,scribe_v3=transcribe');
  // Nothing left to offer is still no list: the page says so and offers no model.
  assert.equal(said.voicenone, 'refused');
  assert.deepEqual(ids.map(id => said['medical:' + id]), ['True', 'True', 'True', 'False', 'False', 'False']);
});
