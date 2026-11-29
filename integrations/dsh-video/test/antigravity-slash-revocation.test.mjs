import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {registerSetup} from '../lib/antigravity-setup.js'
const root=fileURLToPath(new URL('../../../',import.meta.url)), require=createRequire(import.meta.url)
const platform=require(path.join(root,'src/antigravity-cli/setup-platform.js'))
for (const lost of ['root','SDK','registry','sandbox','lifecycle']) test(`slash setup cancels its open OS dialog on loss of ${lost} without proceeding`,async t=>{
  const home=mkdtempSync(path.join(tmpdir(),'agy-slash-')),key=process.platform==='win32'?'LOCALAPPDATA':'HOME',previous=process.env[key]
  process.env[key]=home;t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;rmSync(home,{recursive:true,force:true})})
  const bin=path.join(home,process.platform==='win32'?'agy/bin/agy.exe':'.local/bin/agy');mkdirSync(path.dirname(bin),{recursive:true});writeFileSync(bin,'inert',{mode:0o700})
  const session={id:'s',seq:1,header:{},eventAt:()=>({type:'command/run',data:{commandId:'cmd',name:'antigravity-setup',source:{kind:'user'}}})}
  const agent={session,ctx:{on:()=>()=>{}}};let roots=[agent],mode='danger-full-access',handler
  const services={agents:{get:()=>agent,roots:()=>roots},sandboxPolicy:{resolve:()=>({mode})},planMode:{get:()=>({active:false,pending:false})}}
  const ctx={get:key=>services[key],commands:{register:command=>{handler=command.handler;return ()=>{}}},emit:()=>assert.fail('revoked setup emitted models')}
  const dispose=registerSetup(ctx,root,path.join(home,'profile'));t.after(dispose)
  const entered=Promise.withResolvers();let launches=0
  t.mock.method(platform,'confirmSetup',({signal})=>{entered.resolve();return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(false),{once:true}))})
  t.mock.method(platform,'preflight',async()=>{launches++;throw Error('inert boundary')})
  const caller=new AbortController();const rescue=setTimeout(()=>caller.abort(),2500);t.after(()=>clearTimeout(rescue))
  const running=handler({agent,rawInput:'',commandId:'cmd',signal:caller.signal});await entered.promise
  if(lost==='root')roots=[];if(lost==='SDK')services.sdkSessionActivation={ready:true};if(lost==='registry')services.agents={...services.agents};if(lost==='sandbox')mode='read-only';if(lost==='lifecycle')dispose()
  assert.equal((await running).kind,'error');assert.equal(caller.signal.aborted,false,'live authorization must cancel the pending dialog before the rescue timer');assert.equal(launches,0)
})
