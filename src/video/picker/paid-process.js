'use strict';
// The one place where the paid-call code starts a process, and where it writes
// a record file that must exist once.
//
// The code that orders a clip, a voice line or an ad search never sends the
// paid request itself: it starts a process of its own for it. How such a
// process gets its environment, how much of its output is taken, how long it
// is waited for, how it is stopped and how the wait settles exactly once is
// written here, once. Every number, name and signal comes from the caller:
// the runners differ on purpose, and each hands in its own.
//
// This module decides nothing about money. It reports how an exchange with a
// child ended; which sentence the user reads, whether a request counts as
// sent, and that nothing is ever tried twice, stays with the caller. Nothing
// here starts a child a second time.
//
//   spawnNow()                              the function that starts a process, as it is now
//   environment(source, names, wanted)      the environment of a child: a list of names, copied
//   exchange({ ... })                       one child over standard input and output
//   forkExchange({ ... })                   one child over the message channel, after it says "ready"
//   restrictToOwnerOnWindows(file)          a file readable by its owner alone, on Windows
//   writeOnce(file, value, { existing })    a record file that is created once and never changed
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { systemRoot, windowsPrograms } = require('../../platform');

// The function that starts a process, as it is at this moment. A runner that
// takes it once, when its file is loaded, keeps that one from then on; a
// runner that asks at every call gets the one of the call. Tests stand in for
// it either way.
function spawnNow() {
  return childProcess.spawn;
}

// The environment a child is started with: of `names`, in that order, each
// one whose value in `source` passes `wanted(value)`, copied as it is. No
// other name is ever passed. The runners test a value differently (any text,
// text that is not empty, anything truthy), so each brings its own test.
function environment(source, names, wanted) {
  const env = {};
  for (const name of names) if (wanted(source[name])) env[name] = source[name];
  return env;
}

// --------------------------- standard input and output ---------------------------

// Starts one process, writes `input` to its standard input once, reads its
// output up to a limit, and resolves when the exchange has ended, once, with
// how it ended. Never rejects, and never starts the process again.
//
//   spawn, command, args, options   what to start: spawn(command, args, options)
//   input          text for standard input, which is then closed
//   read           the outputs that are read, 'stdout' and 'stderr'; their sizes are counted together
//   text           how what is read is kept:
//                    not given   as bytes; the ending has a Buffer for each output
//                    'stream'    the stream decodes it as UTF-8; the ending has text
//                    'chunk'     every piece that arrives is turned into text by itself; the
//                                ending has text, and the size counted is that of the text
//   maxBytes       more than this is too much: 'overflow'
//   timeoutMs      how long the child is given: 'timeout'. Not a positive number: no limit
//   signal         the caller's AbortSignal: 'abort'
//   killSignal     the signal that stops the child; not given, the system's own (SIGTERM)
//   leave          true for a child that must be left to finish whatever happens: it gets no
//                  time limit and is never stopped. When `signal` aborts, the wait ends
//                  ('abort') and the child is released, so that it does not keep this process
//                  alive. When it says too much, what it said is dropped and it is waited for
//                  until it ends by itself
//   processErrors  'end': an error of the process ends the exchange ('error').
//                  'unstarted': only the error of a process that never started (it has no
//                  process id) does; any other is waited through
//   streamErrors   'end': an error of the child's standard input ends the exchange ('input');
//                  errors of its outputs are not listened for.
//                  'ignore': errors of its standard input and of the outputs read are ignored
//
// The ending, { how, started, stop, ... }:
//
//   'abort'     `signal` aborted. `started: false` when that was before the start: no process
//   'spawn'     the process could not be started: `error` is what spawn threw, `started: false`
//   'timeout'   its time was up
//   'overflow'  it said more than `maxBytes`
//   'error'     the process reported an error; `started` says whether it had a process id
//   'input'     its standard input reported an error
//   'close'     it ended: `code`, and `stdout` and `stderr` as far as they were read
//               (null when a child that was left to finish said too much)
//
// At 'timeout', 'abort' and 'overflow' the child has been stopped with
// `killSignal` before the ending is given (a child that is left is never
// stopped). `stop()` stops it at any other ending, for a caller whose rule
// that is; a child is stopped at most once, and `stop()` of a child that is
// left, or that was never started, does nothing.
function exchange({ spawn, command, args, options, input, read = ['stdout'], text, maxBytes, timeoutMs, signal, killSignal, leave = false, processErrors = 'end', streamErrors = 'end' }) {
  return new Promise((resolve) => {
    const nothing = () => {};
    if (signal && signal.aborted) return resolve({ how: 'abort', started: false, stop: nothing });
    let child;
    try {
      child = spawn(command, args, options);
    } catch (error) {
      return resolve({ how: 'spawn', started: false, error, stop: nothing });
    }

    let done = false;
    let stopped = leave;
    let timer = null;
    let size = 0;
    // What was read of each output; null once it was too much.
    let parts = Object.fromEntries(read.map((name) => [name, []]));
    const stop = () => {
      if (stopped) return;
      stopped = true;
      try {
        if (killSignal === undefined) child.kill();
        else child.kill(killSignal);
      } catch {
        // it has ended already
      }
    };
    const end = (ending) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      parts = null;
      resolve({ ...ending, stop });
    };
    function onAbort() {
      if (leave) {
        // Left to finish. It must not keep this process from ending.
        for (const handle of [child, child.stdin, child.stdout]) {
          try { if (handle && typeof handle.unref === 'function') handle.unref(); } catch { /* nothing to release */ }
        }
      } else stop();
      end({ how: 'abort', started: true });
    }

    child.on('error', () => {
      // Without a process id the process never started.
      const started = child.pid !== undefined;
      if (processErrors === 'unstarted' && started) return;
      end({ how: 'error', started });
    });
    if (streamErrors === 'ignore') {
      child.stdin.on('error', nothing);
      for (const name of read) child[name].on('error', nothing);
    } else child.stdin.on('error', () => end({ how: 'input', started: true }));

    for (const name of read) {
      if (text === 'stream') child[name].setEncoding('utf8');
      child[name].on('data', (chunk) => {
        if (done || parts === null) return;
        const piece = text === 'chunk' ? chunk.toString() : text === 'stream' || Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += typeof piece === 'string' ? Buffer.byteLength(piece) : piece.length;
        if (size <= maxBytes) return void parts[name].push(piece);
        // Too much. A child that is left to finish is still left alone.
        parts = null;
        if (!leave) {
          stop();
          end({ how: 'overflow', started: true });
        }
      });
    }
    child.on('close', (code) => {
      if (done) return;
      const output = {};
      for (const name of read) output[name] = parts === null ? null : text ? parts[name].join('') : Buffer.concat(parts[name]);
      end({ how: 'close', started: true, code, ...output });
    });

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (!leave && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        stop();
        end({ how: 'timeout', started: true });
      }, timeoutMs);
    }
    // Written once, then closed.
    try {
      child.stdin.end(input);
    } catch {
      // The process is already gone; its end is reported by 'close' or 'error'.
    }
    // An abort while the child was being started came before the listener was there.
    if (signal && signal.aborted) onAbort();
  });
}

// ------------------------------- the message channel -------------------------------

// Starts `file` as a Node process that talks over the message channel only
// (no arguments of Node's own, nothing on its standard input or outputs),
// waits until it says { ready: true }, sends it `input` once, and resolves
// when the exchange has ended, once, with how it ended. Never rejects, and
// never starts the process again. The function that forks is looked up at
// every call.
//
//   file         the script to run
//   env          its whole environment (see environment())
//   input        the one message it is sent, after it is ready
//   timeoutMs    how long it is given: 'timeout'. Not a positive number: no limit
//   signal       the caller's AbortSignal: 'abort'
//   killSignal   the signal that stops it; not given, the system's own (SIGTERM)
//
// The ending, { how, started, ... }:
//
//   'abort'     `signal` aborted. `started: false` when that was before the start: no process
//   'fork'      the process could not be started: `error` is what fork threw, `started: false`
//   'timeout'   its time was up
//   'error'     the process reported an error
//   'send'      `input` could not be sent to it
//   'exit'      it ended: `code`, and `answer`, the last message it sent after it was
//               sent `input` (undefined when it sent none)
//
// At every ending but 'exit' and 'fork' the child has been stopped with
// `killSignal` first, except that a child which ends by itself after `signal`
// aborted is an 'abort' that needed no stopping. What the child says before
// it is ready, other than that it is ready, is not an answer.
function forkExchange({ file, env, input, timeoutMs, signal, killSignal }) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) return resolve({ how: 'abort', started: false });
    let child;
    try {
      child = childProcess.fork(file, [], { env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    } catch (error) {
      return resolve({ how: 'fork', started: false, error });
    }
    let answer;
    let done = false;
    let sent = false;
    let timer = null;
    const end = (ending) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(ending);
    };
    const stop = (how) => {
      if (killSignal === undefined) child.kill();
      else child.kill(killSignal);
      end({ how, started: true });
    };
    function onAbort() {
      stop('abort');
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) timer = setTimeout(() => stop('timeout'), timeoutMs);
    child.on('message', (message) => {
      if (done) return;
      if (signal && signal.aborted) return stop('abort');
      if (message?.ready === true && !sent) {
        sent = true;
        try {
          child.send(input, (error) => { if (error) stop('send'); });
        } catch {
          stop('send');
        }
      } else if (sent) answer = message;
    });
    child.on('error', () => stop('error'));
    child.on('exit', (code) => {
      if (done) return;
      if (signal && signal.aborted) return end({ how: 'abort', started: true });
      end({ how: 'exit', started: true, code, answer });
    });
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    // An abort while the child was being started came before the listener was there.
    if (signal && signal.aborted) onAbort();
  });
}

// ------------------------------- a file for its owner alone -------------------------------

// Windows ignores the permission bits a file is created with. This gives
// `file` an access list with one entry, full control for the account that
// runs this process, and no inherited ones. It runs PowerShell and waits for
// it, 15 seconds at most; it throws when that fails, and then the caller must
// not go on. For Windows only: the caller asks for it there and nowhere else.
function restrictToOwnerOnWindows(file) {
  const root = systemRoot('required');
  // Without it there is no PowerShell to name; the file stays as open as it is.
  if (!root) throw new TypeError('SystemRoot is not set to an absolute path');
  const helper = path.join(__dirname, '..', '..', '..', 'DSHProxyWinSec.exe');
  let hasHelper = false;
  if (process.platform === 'win32') {
    try { hasHelper = fs.lstatSync(helper).isFile(); } catch {}
  }
  if (hasHelper) {
    try {
      childProcess.execFileSync(helper, ['private-acl'], { env: { SystemRoot: root, DSHPROXY_RESERVED_OUTPUT: file }, windowsHide: true, timeout: 15000 });
      return;
    } catch {
      // fall through to PowerShell path
    }
  }
  const script = ["$ErrorActionPreference='Stop'", '$p=$env:DSHPROXY_RESERVED_OUTPUT',
    '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$acl=[System.IO.File]::GetAccessControl($p)',
    "$acl.SetSecurityDescriptorSddlForm('D:P(A;;FA;;;'+$sid+')',[System.Security.AccessControl.AccessControlSections]::Access)",
    '[System.IO.File]::SetAccessControl($p,$acl)'].join(';');
  childProcess.execFileSync(windowsPrograms(root).powershell, ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { SystemRoot: root, DSHPROXY_RESERVED_OUTPUT: file }, windowsHide: true, timeout: 15000 });
}

// ------------------------------- a record that exists once -------------------------------

function writeAll(handle, data) {
  let done = 0;
  while (done < data.length) done += fs.writeSync(handle, data, done, data.length - done);
}

// Creates `file` with `value` as one line of JSON and its line end, flushed
// to the disk before this returns. The file is created exclusively and never
// changed: of any number of writers, in any number of processes, one creates
// it. Returns true to that one.
//
// To a writer that finds the file there it returns false, or with
// `existing: 'throw'` it throws the error the system gave. Any other failure
// throws; a caller for whom a record that could not be written is no error
// catches that itself.
function writeOnce(file, value, { existing = 'report' } = {}) {
  let handle;
  try {
    handle = fs.openSync(file, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST' && existing !== 'throw') return false;
    throw error;
  }
  try {
    writeAll(handle, Buffer.from(`${JSON.stringify(value)}\n`, 'utf8'));
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  return true;
}

module.exports = { spawnNow, environment, exchange, forkExchange, restrictToOwnerOnWindows, writeOnce };
