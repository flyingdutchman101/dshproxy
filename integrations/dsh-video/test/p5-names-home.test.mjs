// Pins today's order for the plugin's DSHProxy data folder. The gateway takes
// USERPROFILE before HOME on Windows; the plugin takes HOME first. That gap is
// recorded (docs/work/0031-plugin-cleanup, ruling D3), not changed, so a change
// here must be deliberate.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { dshproxyHome } from '../lib/foreplay-policy.js'

const home = (settingsEnv, hostEnv, platform) => dshproxyHome({ env: settingsEnv }, { env: hostEnv, ...(platform ? { platform } : {}) })
const all = { HOME: path.join('synthetic', 'home'), USERPROFILE: path.join('synthetic', 'profile') }

test('DSHPROXY_HOME from the resolved settings wins, used as given', () => {
  const chosen = path.join('synthetic', 'data')
  assert.equal(home({ DSHPROXY_HOME: chosen }, all), chosen)
})

test('without DSHPROXY_HOME, USERPROFILE wins on Windows and HOME wins on POSIX', () => {
  assert.equal(home({}, all, 'win32'), path.join('synthetic', 'profile', '.dshproxy'))
  assert.equal(home({}, all, 'darwin'), path.join('synthetic', 'home', '.dshproxy'))
})

test('falls back cleanly when only one of HOME or USERPROFILE is set', () => {
  assert.equal(home({}, { USERPROFILE: all.USERPROFILE }, 'darwin'), path.join('synthetic', 'profile', '.dshproxy'))
  assert.equal(home({}, { HOME: all.HOME }, 'win32'), path.join('synthetic', 'home', '.dshproxy'))
})

test('with neither, the operating system home folder is used', () => {
  assert.equal(home({}, {}), path.join(os.homedir(), '.dshproxy'))
})

test('DSHPROXY_HOME is read from the settings, not from the host', () => {
  const expectedBase = process.platform === 'win32' ? all.USERPROFILE : all.HOME
  assert.equal(home({}, { ...all, DSHPROXY_HOME: path.join('synthetic', 'ignored') }), path.join(expectedBase, '.dshproxy'))
})
