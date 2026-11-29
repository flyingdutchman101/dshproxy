// P0 paid-call safety (docs/work/0025-p0-reliability, slice S3): what the
// bridge and the quote tool answer. Everything is offline: a stand-in DSHProxy
// folder or the real catalog, temporary data folders, no provider, no key.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { build } from '../index.js'
import { BridgeError, createBridge } from '../lib/bridge.js'
import { resolveSettings } from '../lib/config.js'
import { createTools } from '../lib/tools.js'
import { host, realRoot, saveSettings, settingsRows, stubRoot, temporary, tools } from '../testing/support.mjs'

const catalog = createRequire(import.meta.url)(path.join(realRoot, 'src', 'video', 'catalog.js'))

// A stand-in DSHProxy folder whose research command leaves a mark when it runs.
async function researchRoot(t) {
  const root = await temporary(t, 'research-root')
  await fs.mkdir(path.join(root, 'src', 'research'), { recursive: true })
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'dshproxy' }))
  await fs.writeFile(path.join(root, 'src', 'research', 'command.js'),
    `exports.run=async(args,out)=>{require('node:fs').writeFileSync(require('node:path').join(__dirname,'ran'),'1');out(JSON.stringify({items:[]}))}`)
  return { root, ran: () => fs.access(path.join(root, 'src', 'research', 'ran')).then(() => true, () => false) }
}

// A3.6
test('a Foreplay call the runner refuses before anything is sent is that refusal, not an unknown outcome', async (t) => {
  const facts = await host(t)
  const stub = await researchRoot(t)
  const settings = resolveSettings({ root: stub.root }, facts.host)
  // The decision file is absent and the plugin row did not opt in: switched off.
  const off = createBridge({ ...settings, env: { ...settings.env, DSHPROXY_HOME: facts.home, DSHPROXY_FOREPLAY_LEGACY_OPT_IN: '0' } })
  for (const request of [{ op: 'foreplay_boards' }, { op: 'foreplay_search', query: 'synthetic' }]) {
    await assert.rejects(off(request, undefined, { commit: true }), (error) => {
      assert.ok(error instanceof BridgeError)
      assert.equal(error.code, 'FOREPLAY_DISABLED')
      return true
    })
  }
  assert.equal(await stub.ran(), false, 'the paid command never ran')

  // Switched on, the same call reaches the command; a code the runner does not
  // have is still an unknown outcome for a request that may have spent.
  await fs.writeFile(path.join(facts.home, 'foreplay-tools.json'), JSON.stringify({ enabled: true }))
  assert.deepEqual(await off({ op: 'foreplay_boards' }, undefined, { commit: true }), { items: [] })
  assert.equal(await stub.ran(), true)
  const invented = (file, _args, options) => spawn(file, ['-e', 'console.log(JSON.stringify({v:1,ok:false,code:"FOREPLAY_GONE"}))'], options)
  const other = createBridge(settings, { spawnImpl: invented })
  await assert.rejects(other({ op: 'foreplay_boards' }, undefined, { commit: true }), (error) => error instanceof BridgeError && error.code === 'UNCERTAIN')
})

// A3.6, as the agent sees it: the tools are switched off after the user
// approved and before the runner starts, so only the runner can refuse.
test('the Foreplay tools report a switch-off the runner found as a refusal, with no word about credits', async (t) => {
  const facts = await host(t)
  const stub = await researchRoot(t)
  const decision = path.join(facts.home, 'foreplay-tools.json')
  const approve = { ask: async () => ({ answers: [{ id: 'dshproxy-foreplay', selected: ['Run once'] }] }) }
  const on = () => fs.writeFile(decision, JSON.stringify({ enabled: true }))
  await on()
  let starts = 0
  const spawnImpl = (...args) => { starts += 1; writeFileSync(decision, JSON.stringify({ enabled: false })); return spawn(...args) }
  const kit = build({ root: stub.root }, facts.host, { spawnImpl, questions: () => approve })
  for (const [name, args] of [['foreplay_boards', {}], ['foreplay_search', { query: 'synthetic' }]]) {
    await on()
    const tool = kit.find((entry) => entry.name === name)
    const outcome = await tool.execute(args, { agent: {} }).then((value) => ({ returned: value }), (error) => ({ refused: error.message }))
    // The sentence the tool already gives when it finds the switch off itself.
    assert.deepEqual(outcome, { refused: 'Foreplay any-chat tools disabled' }, name)
  }
  assert.equal(starts, 2, 'each call reached the runner')
  assert.equal(await stub.ran(), false, 'the paid command never ran')

  // A failure after the command was started is still an unknown outcome.
  await fs.writeFile(path.join(stub.root, 'src', 'research', 'command.js'), `exports.run=async()=>{throw new Error('connection reset')}`)
  await on()
  const failing = build({ root: stub.root }, facts.host, { questions: () => approve }).find((entry) => entry.name === 'foreplay_boards')
  assert.deepEqual(await failing.execute({}, { agent: {} }), { outcome: 'unknown', note: 'Credits may have been consumed. No retry was made. Do not automatically retry.' })
})

// A3.3
test('video_quote answers for every catalog model on every API route, whatever the catalog calls its resolution', async (t) => {
  const facts = await host(t)
  const kit = tools({ root: realRoot }, facts.host)
  const seen = []
  for (const model of catalog.models) {
    for (const route of catalog.routesFor(model).filter((name) => name !== 'krea')) {
      await saveSettings(facts.home, { [model]: { enabled: true, route } })
      const listed = catalog.quote(model, route)
      if (listed.priceBasis === 'unavailable') {
        await assert.rejects(kit.run('video_quote', { model, route }), /no verified pre-generation estimate/, `${model} on ${route}`)
        continue
      }
      const quote = await kit.run('video_quote', { model, route })
      assert.equal(quote.kind, 'published-estimate', `${model} on ${route}`)
      assert.deepEqual(quote.preset, { durationSeconds: 5, aspectRatio: '16:9', resolution: listed.resolution, input: 'text' }, `${model} on ${route}`)
      seen.push(listed.resolution)
    }
  }
  // The one the claim names: a fixed tier, which has a name and no pixel count.
  assert.ok(seen.includes('standard'))
  await saveSettings(facts.home, { 'kling-v3-standard': { enabled: true, route: 'yotta' } })
  const kling = await kit.run('video_quote', { model: 'kling-v3-standard', route: 'yotta' })
  assert.deepEqual([kling.amount, kling.unit, kling.preset.resolution], [0.357, 'USD', 'standard'])
})

test('a resolution that is not a name the catalog could hold is still no quote', async (t) => {
  const facts = await host(t)
  const row = settingsRows([['wan-3.0', true, 'videorouter', ['videorouter', 'krea']]])
  const estimate = { model: 'wan-3.0', route: 'videorouter', resolution: '720p', durationSeconds: 5, aspectRatio: '16:9',
    verifiedOn: '2026-11-21', priceBasis: 'published', currency: 'USD', amount: 0.2, estimatedUsd: 0.2, sourceUrls: ['https://example.com/a'] }
  for (const resolution of [undefined, 720, '', 'x'.repeat(17), 'two words', '720p\n- Route: other', '`720p`', '[720p](https://example.com)']) {
    const stub = await stubRoot(t, { settings: row, quote: { ...estimate, resolution } })
    await assert.rejects(tools({ root: stub.root }, facts.host).run('video_quote', { model: 'wan-3.0', route: 'videorouter' }), /No quote was obtained/, JSON.stringify(resolution))
  }
  // A Krea preflight states its clip as a resolution or as the fixed tier, as before.
  const [, quote] = createTools(async () => ({ model: 'wan-3.0', route: 'krea', mode: 'preflight', currency: 'workspace_compute_units', compute_units: 3.5,
    is_estimated: false, affordable: true, preset: { durationSeconds: 5, aspectRatio: '16:9', resolution: 'standard' } }))
  await assert.rejects(quote.execute({ model: 'wan-3.0', route: 'krea', prompt: 'A paper boat' }, {}), /verifiable preflight/)
})

// A3.1: the words for a send that got no answer in time. (That the child of a
// timed-out send is stopped, and the child of a cancelled one is not, is
// asserted in submit.test.mjs, "cancelling or timing out during the send".)
test('a request that may have spent and gets no answer in time is an unknown outcome, never a timeout that reads as "not sent"', async (t) => {
  const facts = await host(t)
  const children = []
  const hangs = (file, _args, options) => { const child = spawn(file, ['-e', 'process.stdin.resume();setInterval(()=>{},1000)'], options); children.push(child); return child }
  const gone = (child) => child.exitCode !== null || child.signalCode !== null
  try {
    const call = createBridge(resolveSettings({ root: realRoot }, facts.host), { spawnImpl: hangs })
    await assert.rejects(call({ op: 'foreplay_boards' }, undefined, { commit: true, timeoutMs: 300 }), (error) => error instanceof BridgeError && error.code === 'UNCERTAIN')
    await assert.rejects(call({ op: 'options' }, undefined, { timeoutMs: 300 }), (error) => error instanceof BridgeError && error.code === 'TIMEOUT')
  } finally {
    await Promise.all(children.filter((child) => !gone(child)).map((child) => new Promise((resolve) => { child.once('close', resolve); child.kill() })))
  }
})
