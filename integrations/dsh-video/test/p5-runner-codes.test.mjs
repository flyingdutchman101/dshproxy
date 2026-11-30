// The runner decides by the code an error carries, not by its words
// (docs/work/0031-plugin-cleanup/spec.md, C2, D1 and T1). Its `root` is either
// a stand-in DSHProxy folder whose command throws chosen errors, or this
// checkout itself, whose real video modules start a Krea helper that is a
// stand-in here: nothing reaches Krea, a provider or a sign-in.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { realRoot, runner, systemEnv, temporary, saveSettings, PROMPT } from '../testing/support.mjs'

const MODEL = 'wan-3.0'
const REQUESTS = {
  quote: { v: 1, op: 'quote', model: MODEL, route: 'krea', prompt: PROMPT },
  submit: { v: 1, op: 'submit', model: MODEL, route: 'krea', prompt: PROMPT, cap: '3.5' },
  status: { v: 1, op: 'status', model: MODEL, route: 'krea', jobId: 'job_abc-123' },
}

// One runner process, one request, its one answer.
function send(nodeArgs, root, env, request) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, runner, root], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.on('error', reject)
    child.on('close', () => { try { resolve(JSON.parse(out)) } catch (error) { reject(error) } })
    child.stdin.end(JSON.stringify(request))
  })
}

// A stand-in DSHProxy folder: settings offer MODEL on krea, the offline listing
// answers, and every other command throws the error named in error.json.
async function stubRoot(t) {
  const root = await temporary(t, 'p5-runner-root')
  await fs.mkdir(path.join(root, 'src', 'video'), { recursive: true })
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'dshproxy' }))
  await fs.writeFile(path.join(root, 'src', 'video', 'command.js'), `
    const fs = require('node:fs'), path = require('node:path');
    exports.run = async (args, out) => {
      if (args[0] === 'settings') return out(JSON.stringify({ models: [{ model: ${JSON.stringify(MODEL)}, enabled: true, route: 'krea', routes: ['krea'] }] }));
      if (args[0] === 'quote' && args.length === 2) return out(JSON.stringify({ model: args[1], route: 'videorouter', resolution: '720p', durationSeconds: 5, aspectRatio: '16:9' }));
      const given = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'error.json'), 'utf8'));
      const error = new Error(given.message);
      if (Object.hasOwn(given, 'code')) error.code = given.code;
      throw error;
    };`)
  const env = { DSHPROXY_HOME: await temporary(t, 'p5-runner-home') }
  const answer = async (op, given) => {
    await fs.writeFile(path.join(root, 'error.json'), JSON.stringify(given))
    return (await send([], root, env, REQUESTS[op])).code
  }
  return { answer }
}

test('a code decides the runner\'s answer whatever the words of the error', async (t) => {
  const { answer } = await stubRoot(t)
  const signIn = { code: 'KREA_LOGIN_REQUIRED', message: 'Your Krea session has lapsed; please connect the workspace again.' }
  assert.equal(await answer('quote', signIn), 'SIGN_IN_REQUIRED')
  assert.equal(await answer('submit', signIn), 'SIGN_IN_REQUIRED')
  assert.equal(await answer('status', signIn), 'SIGN_IN_REQUIRED')
  const refused = { code: 'KREA_REFUSED', message: 'The workspace turned this job down.' }
  assert.equal(await answer('quote', refused), 'WORKSPACE_REFUSED')
  assert.equal(await answer('submit', refused), 'WORKSPACE_REFUSED')
  const shape = { code: 'KREA_BAD_REQUEST', message: 'Those workspace parameters do not fit.' }
  assert.equal(await answer('quote', shape), 'BAD_REQUEST')
  assert.equal(await answer('submit', shape), 'BAD_REQUEST')
  assert.equal(await answer('status', shape), 'BAD_REQUEST')
  const unverified = { code: 'KREA_INVALID_PREFLIGHT', message: 'The preflight could not be read.' }
  assert.equal(await answer('quote', unverified), 'WORKSPACE_UNVERIFIED')
  assert.equal(await answer('submit', unverified), 'SUBMIT_UNCERTAIN')
})

test('an error with a code the runner does not decide on gets the cautious answer, even in a known sentence', async (t) => {
  const { answer } = await stubRoot(t)
  const other = { code: 'VIDEO_SOMETHING_ELSE', message: 'Krea workspace sign-in required. Run the dedicated helper login explicitly.' }
  assert.equal(await answer('quote', other), 'FAILED')
  assert.equal(await answer('submit', other), 'SUBMIT_UNCERTAIN')
  assert.equal(await answer('status', other), 'STATUS_UNVERIFIED')
})

test('an error without a code, as an older DSHProxy checkout throws it, is still read by its sentence', async (t) => {
  const { answer } = await stubRoot(t)
  const signIn = { message: 'Krea workspace sign-in required. Run the dedicated helper login explicitly.' }
  assert.equal(await answer('quote', signIn), 'SIGN_IN_REQUIRED')
  assert.equal(await answer('submit', signIn), 'SIGN_IN_REQUIRED')
  assert.equal(await answer('status', signIn), 'SIGN_IN_REQUIRED')
  assert.equal(await answer('submit', { message: 'Unknown video model' }), 'BAD_REQUEST')
  assert.equal(await answer('quote', { message: 'Unknown video model' }), 'NOT_OFFERED')
  assert.equal(await answer('submit', { message: 'Your Krea session has lapsed.' }), 'SUBMIT_UNCERTAIN')
})

// Loaded into the runner before its own code: it stands in for `spawn`, so the
// real src/video/workspace.js starts this answer instead of the Krea helper.
// The helper's whole error output is HELPER_STDERR and it ends with 1.
const HELPER = `
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
childProcess.spawn = (command, args) => {
  if (!Array.isArray(args) || !String(args[0]).endsWith('dshproxy-krea.js')) throw new Error('only the Krea helper is started here');
  const child = new EventEmitter();
  child.kill = () => true;
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stdin = Object.assign(new EventEmitter(), { end(text) {
    fs.appendFileSync(process.env.HELPER_LOG, text);
    setImmediate(() => { child.stderr.emit('data', process.env.HELPER_STDERR + '\\n'); child.emit('close', 1); });
  } });
  return child;
};`

test('through this checkout\'s real video modules, each Krea helper code reaches the runner code it gives today', async (t) => {
  const dir = await temporary(t, 'p5-runner-helper')
  const profile = await temporary(t, 'p5-runner-profile')
  const home = await temporary(t, 'p5-runner-home')
  await saveSettings(home, { [MODEL]: { enabled: true, route: 'krea' } })
  const preload = path.join(dir, 'helper.cjs')
  await fs.writeFile(preload, HELPER)
  const log = path.join(dir, 'helper.jsonl')
  const answer = async (op, code) => {
    const env = { ...systemEnv(profile), DSHPROXY_HOME: home, HELPER_LOG: log, HELPER_STDERR: code }
    const before = (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).length
    const reply = await send(['--require', preload], realRoot, env, REQUESTS[op])
    const asked = (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
    // The helper was asked exactly once, for this operation.
    assert.equal(asked.length, before + 1, `${op} ${code}`)
    assert.equal(asked.at(-1).action, op)
    return reply
  }
  const expected = {
    quote: { KREA_LOGIN_REQUIRED: 'SIGN_IN_REQUIRED', KREA_REFUSED: 'WORKSPACE_REFUSED', KREA_UNCERTAIN: 'WORKSPACE_UNVERIFIED' },
    submit: { KREA_LOGIN_REQUIRED: 'SIGN_IN_REQUIRED', KREA_REFUSED: 'WORKSPACE_REFUSED', KREA_UNCERTAIN: 'SUBMIT_UNCERTAIN' },
    status: { KREA_LOGIN_REQUIRED: 'SIGN_IN_REQUIRED', KREA_REFUSED: 'STATUS_UNVERIFIED', KREA_UNCERTAIN: 'STATUS_UNVERIFIED' },
  }
  for (const [op, codes] of Object.entries(expected)) {
    for (const [code, runnerCode] of Object.entries(codes)) {
      assert.deepEqual(await answer(op, code), { v: 1, ok: false, code: runnerCode }, `${op} ${code}`)
    }
  }
  assert.deepEqual(await fs.readdir(profile), [])
})
