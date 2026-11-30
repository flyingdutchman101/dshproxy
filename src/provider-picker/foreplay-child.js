'use strict';
const paid = require('../video/picker/paid-process');
// Taken once, when this file is loaded.
const spawn = paid.spawnNow();

// The environment of the child: these names and no others, each copied as it
// is when it is text, an empty one too. DSHPROXY_KEYCHAIN names the keychain
// that wraps the master key on macOS when that is not the login Keychain
// (src/keywrap-darwin.js): the child opens the saved key with it.
const ENVIRONMENT = Object.freeze(['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'LOCALAPPDATA', 'FOREPLAY_API_KEY', 'DSHPROXY_KEYCHAIN']);

// Only this process resolves the encrypted credential and loads the paid command.
async function execute(input, context = {}) {
  if (!input || !['boards', 'search'].includes(input.operation)) throw new Error('Invalid operation');
  const args = input.operation === 'boards' ? ['boards'] : ['search', '--query', input.query];
  let output;
  await require('../research/command').run([...args, '--confirm-credits'], text => { output = JSON.parse(text); }, { ...context, home: input.home });
  return output;
}

async function runPaid(input, { signal, env = process.env } = {}) {
  if (signal?.aborted) throw new Error('Cancelled');
  const end = await paid.exchange({
    spawn,
    command: process.execPath,
    args: [__filename],
    options: { env: paid.environment(env, ENVIRONMENT, value => typeof value === 'string'), stdio: ['pipe', 'pipe', 'ignore'], shell: false },
    input: JSON.stringify(input),
    text: 'chunk',
    maxBytes: 32768,
    timeoutMs: 20000,
    signal
  });
  if (end.how === 'spawn') throw end.error;
  // However the exchange ended, the child is told to stop.
  end.stop();
  if (end.how === 'abort') throw new Error('Cancelled');
  if (end.how === 'timeout') throw new Error('Timed out');
  if (end.how === 'error') throw new Error('Child failed');
  if (end.how === 'input') throw new Error('Child input failed');
  if (end.how === 'overflow') throw new Error('Output too large');
  try {
    if (end.code !== 0) throw new Error('Child failed');
    return JSON.parse(end.stdout);
  } catch { throw new Error('Invalid child result'); }
}

if (require.main === module) {
  (async () => {
    let text = '';
    for await (const chunk of process.stdin) {
      text += chunk.toString();
      if (Buffer.byteLength(text) > 8192) throw new Error('Input too large');
    }
    process.stdout.write(JSON.stringify(await execute(JSON.parse(text))));
  })().catch(() => { process.exitCode = 1; });
}
module.exports = { runPaid, execute };
