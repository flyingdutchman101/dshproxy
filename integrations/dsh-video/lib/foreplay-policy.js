import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// Read only the dedicated decision file; never the provider/key settings.
export function foreplayAllowed(home, fallback = false) {
  try { return JSON.parse(fs.readFileSync(path.join(home, 'foreplay-tools.json'), 'utf8')).enabled === true }
  catch (error) { return error.code === 'ENOENT' && fallback === true }
}
// The DSHProxy data folder, which every part of the plugin shares. Matches
// src/settings.js (os.homedir()): USERPROFILE before HOME on Windows, HOME first on POSIX.
export function dshproxyHome(settings, host) {
  const isWin = (host?.platform || process.platform) === 'win32'
  const base = isWin ? (host.env.USERPROFILE || host.env.HOME) : (host.env.HOME || host.env.USERPROFILE)
  return settings.env.DSHPROXY_HOME || path.join(base || os.homedir(), '.dshproxy')
}
