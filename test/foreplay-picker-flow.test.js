'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const settings=require('../src/provider-picker/settings');const {create}=require('../src/provider-picker');
test('gateway wired picker routes selected Foreplay entry to request preview',async()=>{const home=fs.mkdtempSync(path.join(os.tmpdir(),'fp-wire-'));await settings.set(home,true);const picker=require('../src/video/picker').wired({home,exposed:()=>false});let text='';await picker.answer({model:settings.ID,messages:[{role:'user',content:'boards'}]},s=>text+=s);assert.match(text,/Foreplay request: \["boards"\]/);assert.match(text,/Quote Q-/);});
test('exact confirmation sends once across concurrent replay and restart',async()=>{const home=fs.mkdtempSync(path.join(os.tmpdir(),'fp-flow-'));await settings.set(home,true);let calls=0;const options={home,exposed:()=>false,context:{runPaid:async()=>{calls++;return {items:[]};}}};const picker=create(options);const body={model:settings.ID,messages:[{role:'user',content:'search shoes'}]};let quote='';await picker.answer(body,s=>quote+=s);assert.match(quote,/Quote Q-/);assert.equal(calls,0);const confirm={...body,messages:[...body.messages,{role:'assistant',content:quote},{role:'user',content:'yes'}]};await picker.answer({...confirm,messages:[...body.messages,{role:'assistant',content:quote.replace('shoes','hats')},{role:'user',content:'yes'}]},()=>{}); assert.equal(calls,0); await create({...options,exposed:()=>true}).answer(confirm,()=>{});assert.equal(calls,0);await picker.answer({...body,messages:[{role:'user',content:'<goal_round>search shoes'}]},()=>{});assert.equal(calls,0);await Promise.all([picker.answer(confirm,()=>{}),create(options).answer(confirm,()=>{})]);assert.equal(calls,1);await create(options).answer(confirm,()=>{});assert.equal(calls,1);});

test('declining consumes quote before forked yes',async()=>{const home=fs.mkdtempSync(path.join(os.tmpdir(),'fp-no-'));await settings.set(home,true);let calls=0;const picker=create({home,exposed:()=>false,context:{runPaid:async()=>{calls++;return {items:[]};}}});let quote='';const body={model:settings.ID,messages:[{role:'user',content:'boards'}]};await picker.answer(body,s=>quote+=s);const reply=word=>({...body,messages:[...body.messages,{role:'assistant',content:quote},{role:'user',content:word}]});await picker.answer(reply('no'),()=>{});let text='';await picker.answer(reply('yes'),s=>text+=s);assert.match(text,/already been used/);assert.equal(calls,0);});
// P0 A3.2a: the exposure answer may arrive later; it is waited for before a quote and before the paid call.
test('an exposure answer that arrives later is waited for before anything is quoted or spent',async()=>{const home=fs.mkdtempSync(path.join(os.tmpdir(),'fp-later-'));await settings.set(home,true);let calls=0;const later=value=>()=>new Promise(resolve=>setTimeout(()=>resolve(value),5));const make=exposed=>create({home,exposed,context:{runPaid:async()=>{calls++;return {items:[{id:'ad-1',label:'Synthetic'}]};}}});const body={model:settings.ID,messages:[{role:'user',content:'search shoes'}]};let quote='';await make(later(false)).answer(body,s=>quote+=s);assert.match(quote,/Foreplay request: \["search","--query","shoes"\]/);assert.match(quote,/Quote Q-/);const confirm={...body,messages:[...body.messages,{role:'assistant',content:quote},{role:'user',content:'yes'}]};for(const exposed of [later(true),later(undefined),later('false'),()=>Promise.reject(Error('fixture'))]){let text='';await make(exposed).answer(confirm,s=>text+=s);assert.equal(calls,0);assert.doesNotMatch(text,/ad-1/);}let text='';await make(later(false)).answer(confirm,s=>text+=s);assert.equal(calls,1);assert.match(text,/ad-1/);});

// P0 A3.2a, fix round 1. One Foreplay quote and its confirming request, on a fresh data folder; `runPaid` is a fake that counts.
async function quotedForeplay(){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'fp-p0-'));await settings.set(home,true);
  const made={home,calls:0,body:{model:settings.ID,messages:[{role:'user',content:'search shoes'}]}};
  made.ask=async(exposed,body=made.confirm,options)=>{let text='';await create({home,exposed,context:{runPaid:async()=>{made.calls++;return {items:[{id:'ad-1',label:'Synthetic'}]};}}}).answer(body,s=>text+=s,options);return text;};
  const quote=await made.ask(()=>false,made.body);assert.match(quote,/Quote Q-/);
  made.confirm={...made.body,messages:[...made.body.messages,{role:'assistant',content:quote},{role:'user',content:'yes'}]};
  return made;
}
// An exposure check that the test answers itself, so no timer decides what happens first.
function held(){let answer;const asked=new Promise(resolve=>{answer=resolve;});let call;return {exposed:()=>new Promise(resolve=>{call=resolve;answer();}),next:async()=>{await asked;return call;}};}
const REFUSED='Foreplay picker is disabled or exposed to automation. No request sent.';

test('a Foreplay entry switched off while the exposure answer is awaited is not run',async()=>{
  const f=await quotedForeplay(),check=held();
  const pending=f.ask(check.exposed);
  const resolve=await check.next();
  // The picker is waiting for this answer. The switch goes off now, and only then does the answer say "not exposed".
  await settings.set(f.home,false);resolve(false);
  assert.equal(await pending,REFUSED);assert.equal(f.calls,0);
  // Nothing was claimed: switched on again, the same quote is good for exactly one request.
  await settings.set(f.home,true);
  assert.match(await f.ask(()=>false),/ad-1/);assert.equal(f.calls,1);
  assert.match(await f.ask(()=>false),/already been used/);assert.equal(f.calls,1);
});

test('a Foreplay request cancelled while the exposure answer is awaited is not run',async()=>{
  const f=await quotedForeplay(),check=held(),controller=new AbortController();
  const pending=f.ask(check.exposed,f.confirm,{signal:controller.signal});
  const resolve=await check.next();
  controller.abort();resolve(false);
  assert.equal(await pending,'Request cancelled. No request sent.');assert.equal(f.calls,0);
});

// P0 fix round 2 (F5). Cancelled while the exposure answer is on its way, a request does nothing at all:
// it writes no quote, and it does not use up the quote it was confirming.
test('a Foreplay request for a quote cancelled while the exposure answer is awaited writes no quote',async()=>{
  const f=await quotedForeplay(),check=held(),controller=new AbortController();
  const folder=path.join(f.home,'provider-picker-requests'),before=fs.readdirSync(folder).sort();
  const pending=f.ask(check.exposed,{...f.body,messages:[{role:'user',content:'search hats'}]},{signal:controller.signal});
  const resolve=await check.next();
  controller.abort();resolve(false);
  assert.equal(await pending,'Request cancelled. No request sent.');
  assert.deepEqual(fs.readdirSync(folder).sort(),before);assert.equal(f.calls,0);
});

test('a Foreplay confirmation cancelled while the exposure answer is awaited leaves its quote unused',async()=>{
  const f=await quotedForeplay(),check=held(),controller=new AbortController();
  const folder=path.join(f.home,'provider-picker-requests'),before=fs.readdirSync(folder).sort();
  const pending=f.ask(check.exposed,f.confirm,{signal:controller.signal});
  const resolve=await check.next();
  controller.abort();resolve(false);
  assert.equal(await pending,'Request cancelled. No request sent.');
  assert.deepEqual(fs.readdirSync(folder).sort(),before,'the cancelled request claimed the quote');assert.equal(f.calls,0);
  // Nothing was claimed: asked again and not cancelled, the same quote is good for exactly one request.
  assert.match(await f.ask(()=>false),/ad-1/);assert.equal(f.calls,1);
  assert.match(await f.ask(()=>false),/already been used/);assert.equal(f.calls,1);
});

for(const [how,exposed] of [['rejects',()=>Promise.reject(Error('fixture'))],['throws',()=>{throw Error('fixture');}]]) test(`an exposure check that ${how} counts as exposed: the refusal says nothing was sent, with no word of credits`,async()=>{
  const f=await quotedForeplay();
  // Asked for a quote, then asked to confirm one: the same refusal, and nothing is spent.
  assert.equal(await f.ask(exposed,f.body),REFUSED);
  assert.equal(await f.ask(exposed),REFUSED);assert.equal(f.calls,0);
  // The quote stays unused: once the check answers again, it is good for exactly one request.
  assert.match(await f.ask(()=>false),/ad-1/);assert.equal(f.calls,1);
});
