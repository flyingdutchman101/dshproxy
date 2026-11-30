// Pins today's order for the plugin's DSHProxy data folder. The gateway takes
// USERPROFILE before HOME on Windows; the plugin takes HOME first. That gap is
// recorded (docs/work/0031-plugin-cleanup, ruling D3), not changed, so a change
// here must be deliberate.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { dshproxyHome } from '../lib/foreplay-policy.js'

const home = (settingsEnv, hostEnv) => dshproxyHome({ env: settingsEnv }, { env: hostEnv })
const all = { HOME: path.join('synthetic', 'home'), USERPROFILE: path.join('synthetic', 'profile') }

test('DSHPROXY_HOME from the resolved settings wins, used as given', () => {
  const chosen = path.join('synthetic', 'data')
  assert.equal(home({ DSHPROXY_HOME: chosen }, all), chosen)
})

test('without DSHPROXY_HOME, HOME comes before USERPROFILE', () => {
  assert.equal(home({}, all), path.join('synthetic', 'home', '.dshproxy'))
})

test('without HOME, USERPROFILE is used', () => {
  assert.equal(home({}, { USERPROFILE: all.USERPROFILE }), path.join('synthetic', 'profile', '.dshproxy'))
})

test('with neither, the operating system home folder is used', () => {
  assert.equal(home({}, {}), path.join(os.homedir(), '.dshproxy'))
})

test('DSHPROXY_HOME is read from the settings, not from the host', () => {
  assert.equal(home({}, { ...all, DSHPROXY_HOME: path.join('synthetic', 'ignored') }), path.join('synthetic', 'home', '.dshproxy'))
})
