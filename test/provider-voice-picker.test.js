'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const voice=require('../src/provider-picker/voice');
const model='eleven-flash-v2/tts/elevenlabs';
test('human quote, exact confirmation, private MP3 and durable replay protection',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'voice-test-'));await voice.set(home,model,true);assert.equal(voice.entries(home)[0].id,model);
 let calls=0;const create=()=>voice.create({home,exposed:()=>false,generate:async()=>{calls++;return Buffer.from('ID3synthetic');}});let answer;const write=s=>{answer=s;};const messages=[{role:'user',content:'speak Voice123 Hello world'}];await create().answer({model,messages},write);assert.match(answer,/not a price cap/);const quote=answer;messages.push({role:'assistant',content:quote},{role:'user',content:'yes'});await create().answer({model,messages},write);assert.match(answer,/Download MP3/);assert.equal(calls,1);const url=answer.match(/<(.*?)>/)[1];assert.equal(fs.readFileSync(new URL(url),'utf8'),'ID3synthetic');
 if(process.platform==='win32') {
   const target=require('node:url').fileURLToPath(url);
   const inspect="$a=Get-Acl -LiteralPath $env:VOICE_TEST_OUTPUT; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])); if (!$a.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid -or $rules[0].AccessControlType -ne 'Allow') {exit 1}";
   require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',inspect],{env:{...process.env,VOICE_TEST_OUTPUT:target}});
 } else assert.equal(fs.statSync(new URL(url)).mode&0o777,0o600);
 await create().answer({model,messages},write);assert.equal(calls,1);assert.match(answer,/already used/);
});
test('automation, refusal, disable, expiry and altered quote never spend',async()=>{
 for(const scenario of ['automation','refusal','disable','expiry','altered']){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'voice-test-'));await voice.set(home,model,true);let calls=0,time=0,answer;const picker=voice.create({home,exposed:()=>false,now:()=>time,generate:async()=>{calls++;return Buffer.from('ID3');}});const write=s=>{answer=s;};const messages=[{role:'user',content:'speak Voice123 Hello'}];await picker.answer({model,messages},write);messages.push({role:'assistant',content:answer},{role:'user',content:'yes'});
 if(scenario==='automation')messages.at(-1).content='<goal_round> yes';
 if(scenario==='refusal'){messages.at(-1).content='no';await picker.answer({model,messages},write);messages.at(-1).content='yes';}
 if(scenario==='disable')await voice.set(home,model,false);
 if(scenario==='expiry')time=300000;
 if(scenario==='altered')messages[1].content=messages[1].content.replace('Hello','Goodbye');
 await picker.answer({model,messages},write);assert.equal(calls,0,scenario);
 }
});

test('quote metadata never retains speech and exact whitespace changes cannot spend',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'voice-test-'));await voice.set(home,model,true);let answer,calls=0;const picker=voice.create({home,exposed:()=>false,generate:async()=>{calls++;return Buffer.from('ID3');}});const messages=[{role:'user',content:'speak Voice123 Private sentence'}];await picker.answer({model,messages},s=>answer=s);const files=fs.readdirSync(path.join(home,'voice-picker')).filter(n=>n!== 'enabled.json'&&n.endsWith('.json'));const saved=JSON.parse(fs.readFileSync(path.join(home,'voice-picker',files[0]),'utf8'));assert.deepEqual(Object.keys(saved).sort(),['digest','entryId','expires']);assert.match(saved.digest,/^[a-f0-9]{64}$/);messages.push({role:'assistant',content:answer+' '},{role:'user',content:'yes'});await picker.answer({model,messages},s=>answer=s);assert.equal(calls,0);
});

test('altered refusal cannot claim original; concurrent confirmation reserves one output',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'voice-test-'));await voice.set(home,model,true);let answer,calls=0;const folder=path.join(home,'voice-picker');const picker=voice.create({home,exposed:()=>false,generate:async input=>{calls++;assert.equal(input.text,'Hello');assert.equal(fs.readdirSync(folder).filter(n=>n.endsWith('.mp3')).length,1);return Buffer.from('ID3');}});const messages=[{role:'user',content:'speak Voice123 Hello'}];await picker.answer({model,messages},s=>answer=s);const quote=answer;await picker.answer({model,messages:[...messages,{role:'assistant',content:quote.replace('Hello','Altered')},{role:'user',content:'no'}]},s=>answer=s);messages.push({role:'assistant',content:quote},{role:'user',content:'yes'});await Promise.all([picker.answer({model,messages},()=>{}),picker.answer({model,messages},()=>{})]);assert.equal(calls,1);
});
test('generation failure removes reserved output without releasing claim',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'voice-test-'));await voice.set(home,model,true);let answer,calls=0;const picker=voice.create({home,exposed:()=>false,generate:async()=>{calls++;throw Error('fixture');}});const messages=[{role:'user',content:'speak Voice123 Hello'}];await picker.answer({model,messages},s=>answer=s);messages.push({role:'assistant',content:answer},{role:'user',content:'yes'});await picker.answer({model,messages},s=>answer=s);assert.equal(fs.readdirSync(path.join(home,'voice-picker')).filter(n=>n.endsWith('.mp3')).length,0);await picker.answer({model,messages},()=>{});assert.equal(calls,1);
});

for (const phase of ['startup', 'child-provider', 'delayed-provider']) test(`abort during ${phase} cleans output and retains claim`, async t => {
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'voice-abort-'));
 await voice.set(home,model,true);
 const controller=new AbortController(); let calls=0, answer, release;
 const ready=new Promise(resolve=>release=resolve);
 let complete;
 const pending=new Promise(resolve=>complete=resolve);
 const childProcess=require('node:child_process');
 const {EventEmitter}=require('node:events');
 let killed=false, sent=0;
 if(phase!=='delayed-provider') t.mock.method(childProcess,'fork',()=>{
   const child=new EventEmitter();
   child.send=()=>{sent++;release();pending.then(()=>{child.emit('message',{audio:Buffer.from('ID3').toString('base64')});child.emit('exit',0);});};
   child.kill=()=>{killed=true;queueMicrotask(()=>child.emit('exit',null));};
   if(phase==='startup'){controller.abort();release();}
   else queueMicrotask(()=>child.emit('message',{ready:true}));
   return child;
 });
 const picker=voice.create({home,exposed:()=>false,...(phase==='delayed-provider'?{generate:async()=>{calls++;release();await pending;return Buffer.from('ID3');}}:{})});
 const messages=[{role:'user',content:'speak Voice123 Hello'}];
 await picker.answer({model,messages},s=>answer=s);
 messages.push({role:'assistant',content:answer},{role:'user',content:'yes'});
 const result=picker.answer({model,messages},s=>answer=s,{signal:controller.signal});
 await ready; controller.abort(); complete();
 await result;
 assert.doesNotMatch(answer,/Download MP3/);
 assert.match(answer,/may have been charged/);
 assert.equal(fs.readdirSync(path.join(home,'voice-picker')).filter(n=>n.endsWith('.mp3')).length,0);
 assert.equal(fs.readdirSync(path.join(home,'voice-picker')).filter(n=>n.endsWith('.claimed')).length,1);
 if(phase!=='delayed-provider'){assert.equal(killed,true);assert.equal(sent,phase==='startup'?0:1);}
 await picker.answer({model,messages},s=>answer=s);
 assert.match(answer,/already used/);
 assert.equal(calls,phase==='delayed-provider'?1:0);
});

// P0 A3.2 (docs/work/0025-p0-reliability). One quote and its confirming request, on a fresh data folder.
async function quotedVoice(options,text='Hello'){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'voice-p0-'));await voice.set(home,model,true);
 const made={home,calls:[],answer:undefined,messages:[{role:'user',content:`speak Voice123 ${text}`}]};
 made.create=(more={})=>voice.create({home,exposed:()=>false,generate:async input=>{made.calls.push(input);return Buffer.from('ID3paid');},...options,...more});
 made.ask=(picker=made.create(),messages=made.messages)=>picker.answer({model,messages},s=>{made.answer=s;});
 made.mp3=()=>fs.readdirSync(path.join(home,'voice-picker')).filter(n=>n.endsWith('.mp3'));
 await made.ask();made.quote=made.answer;if(/\nQuote Q-/.test(made.quote))made.messages.push({role:'assistant',content:made.quote},{role:'user',content:'yes'});
 return made;
}
const later=value=>()=>new Promise(resolve=>setTimeout(()=>resolve(value),5));

test('an exposure answer that arrives later is waited for before anything is quoted or spent',async()=>{
 const v=await quotedVoice({exposed:later(false)});
 assert.match(v.quote,/Voice ID: Voice123\n[\s\S]*\nQuote Q-/);
 // Exposed, undecided or unanswerable: nothing is spent, and the quote stays unused.
 for(const exposed of [later(true),later(undefined),later('false'),()=>Promise.reject(Error('fixture'))]){
  await v.ask(v.create({exposed}));assert.equal(v.calls.length,0);assert.doesNotMatch(v.answer,/Download MP3/);assert.deepEqual(v.mp3(),[]);
 }
 await v.ask(v.create({exposed:later(false)}));assert.match(v.answer,/Download MP3/);assert.equal(v.calls.length,1);
});

// An exposure check that the test answers itself, one question at a time, so no timer decides what happens first.
function held(){
 const asked=[],wanted=[];
 return {exposed:()=>new Promise((resolve,reject)=>{const call={resolve,reject};if(wanted.length)wanted.shift()(call);else asked.push(call);}),
  next:()=>new Promise(resolve=>{if(asked.length)resolve(asked.shift());else wanted.push(resolve);})};
}
const REFUSED='Voice picker disabled, cancelled, or exposed to automation. No request sent.';

// A confirmation asks about exposure twice: before it claims the quote, and again after the claim, just before the spend.
for(const change of ['switched off','cancelled']) for(const when of ['before the quote is claimed','after the quote is claimed']) test(`an entry ${change} while the exposure answer is awaited ${when} is not run`,async()=>{
 const v=await quotedVoice({}),check=held(),controller=new AbortController();
 const pending=v.create({exposed:check.exposed}).answer({model,messages:v.messages},s=>{v.answer=s;},{signal:controller.signal});
 if(when.startsWith('after'))(await check.next()).resolve(false);
 const call=await check.next();
 // The picker is waiting for this answer. The change happens now, and only then does the answer say "not exposed".
 if(change==='switched off')await voice.set(v.home,model,false);else controller.abort();
 call.resolve(false);await pending;
 assert.equal(v.calls.length,0);assert.deepEqual(v.mp3(),[]);
 assert.equal(v.answer,when.startsWith('after')?'Voice request cancelled.':REFUSED);
 // Later, with the entry on: a quote refused before its claim is still good for one request, a claimed quote stays used.
 await voice.set(v.home,model,true);await v.ask();
 if(when.startsWith('after')){assert.match(v.answer,/already used/);assert.equal(v.calls.length,0);}
 else{assert.match(v.answer,/Download MP3/);assert.equal(v.calls.length,1);}
});

for(const [how,exposed] of [['rejects',()=>Promise.reject(Error('fixture'))],['throws',()=>{throw Error('fixture');}]]) test(`an exposure check that ${how} counts as exposed: the refusal says nothing was sent, with no word of a charge`,async()=>{
 // Asked for a quote: none is written.
 assert.equal((await quotedVoice({exposed})).quote,REFUSED);
 // Asked to confirm: nothing is spent and the quote stays unused.
 const v=await quotedVoice({});
 await v.ask(v.create({exposed}));assert.equal(v.answer,REFUSED);assert.equal(v.calls.length,0);assert.deepEqual(v.mp3(),[]);
 // Failing only at the question after the claim: still nothing is spent, and the answer is the one an exposed entry gets there.
 let asked=0;await v.ask(v.create({exposed:()=>asked++?exposed():false}));
 assert.equal(v.answer,'Voice request cancelled.');assert.equal(asked,2);assert.equal(v.calls.length,0);assert.deepEqual(v.mp3(),[]);
 await v.ask();assert.match(v.answer,/already used/);assert.equal(v.calls.length,0);
});

for(const change of ['switched off','exposed to automation']) test(`audio that was paid for is kept when the entry is ${change} while it is generated`,async()=>{
 let exposed=false,home;
 const v=await quotedVoice({exposed:()=>exposed,generate:async input=>{v.calls.push(input);if(change==='switched off')await voice.set(home,model,false);else exposed=true;return Buffer.from('ID3paid');}});
 home=v.home;await v.ask();
 assert.equal(v.calls.length,1);
 assert.match(v.answer,/Download MP3/);
 assert.equal(v.mp3().length,1);
 assert.equal(fs.readFileSync(new URL(v.answer.match(/<(.*?)>/)[1]),'utf8'),'ID3paid');
 // The change still stops every later request, and the quote stays used.
 await v.ask();assert.equal(v.calls.length,1);assert.doesNotMatch(v.answer,/Download MP3/);
});

test('the quote as it was written is accepted and speaks the text it shows; any other text is refused',async()=>{
 // Text that the quote's normal form changes: a decomposed letter, a tab, runs of spaces, a line break.
 const typed='Cafe\u0301  au\tlait,\nplease';
 const v=await quotedVoice({},typed);
 const shown=JSON.parse(/\nText: (.+)\n/.exec(v.quote)[1]);
 assert.equal(shown,typed.normalize('NFC'));
 const reply=content=>[v.messages[0],{role:'assistant',content},{role:'user',content:'yes'}];
 for(const other of [v.quote+' ',v.quote+'\n',' '+v.quote,v.quote.replace(/\n/g,'\r\n'),v.quote.normalize('NFD'),v.quote.replace('au','eau'),v.quote.replace('Voice123','Voice124')]){
  assert.notEqual(other,v.quote);await v.ask(v.create(),reply(other));assert.equal(v.calls.length,0,JSON.stringify(other.slice(0,80)));assert.doesNotMatch(v.answer,/Download MP3/);
 }
 // As text blocks, the way a client can send an assistant turn back, it is the same text.
 await v.ask(v.create(),reply([{type:'text',text:v.quote.slice(0,20)},{type:'text',text:v.quote.slice(20)}]));
 assert.match(v.answer,/Download MP3/);
 assert.deepEqual(v.calls.map(input=>[input.voiceId,input.text]),[['Voice123',shown]]);
});
