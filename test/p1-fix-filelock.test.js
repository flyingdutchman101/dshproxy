'use strict';
// What two reviews of the file-replace layer found
// (docs/work/0026-persistence/briefs/FIX1.md, findings F2 to F5): a temporary
// file left behind, a temporary name that can no longer be claimed, an error
// without the system's code, and a step the blocking form cannot wait for.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const filelock = require(path.join(__dirname, '..', 'src', 'filelock.js'));

const FORMS = [
  { name: 'replaceFileSync', promise: false },
  { name: 'replaceFile', promise: true },
  { name: 'replaceFileAsync', promise: true }
];
// A failure is a rejection here whichever form it came from.
const run = async (form, ...args) => filelock[form.name](...args);
const failure = (form, ...args) => run(form, ...args).then(() => assert.fail('the file was replaced'), (error) => error);

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p1-fix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const names = (dir) => fs.readdirSync(dir).sort();

// Stands in for the file system's rename, the blocking one and the other:
// `answer(count)` may throw what the system would; otherwise the file is
// renamed for real. Returns the names renamed to.
function renames(t, answer = () => {}) {
  const calls = [];
  const blocking = fs.renameSync;
  const later = fs.promises.rename;
  t.mock.method(fs, 'renameSync', (from, to) => {
    calls.push(path.basename(to));
    answer(calls.length);
    return blocking(from, to);
  });
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    calls.push(path.basename(to));
    answer(calls.length);
    return later(from, to);
  });
  return calls;
}

// ------------------------------- F2: whatever this call made is removed -------------------------------

// Makes the flush fail, the blocking one and the other.
async function breakFlush(t) {
  const broken = () => Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO', syscall: 'fsync' });
  t.mock.method(fs, 'fsyncSync', () => { throw broken(); });
  const handle = await fs.promises.open(__filename, 'r');
  const kind = Object.getPrototypeOf(handle);
  await handle.close();
  t.mock.method(kind, 'sync', async () => { throw broken(); });
}

// Makes the disk run full while `file` is written: the file is there, cut
// short, and the write fails. A file of that name that is already there is
// refused as the system refuses it, before anything is written.
function fillDisk(t, file) {
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' });
  const blocking = fs.writeFileSync;
  const later = fs.promises.writeFile;
  t.mock.method(fs, 'writeFileSync', (target, ...rest) => {
    const made = blocking(target, ...rest);
    if (target !== file) return made;
    fs.truncateSync(file, 2);
    throw full();
  });
  t.mock.method(fs.promises, 'writeFile', async (target, ...rest) => {
    const made = await later(target, ...rest);
    if (target !== file) return made;
    fs.truncateSync(file, 2);
    throw full();
  });
}

for (const form of FORMS) {
  test(`${form.name}: after a left-over was removed, a temporary file that cannot be finished is removed too (the flush fails)`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'result.json');
    const temporary = `${target}.tmp`;
    fs.writeFileSync(target, 'old\n');
    // What a write that was interrupted left.
    fs.writeFileSync(temporary, 'half');
    await breakFlush(t);
    const calls = renames(t);
    assert.equal((await failure(form, target, 'new\n', { temporary, flush: true })).code, 'EIO');
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(names(dir), ['result.json']);
  });

  test(`${form.name}: after a left-over was removed, a temporary file that cannot be finished is removed too (the disk is full)`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'result.json');
    const temporary = `${target}.tmp`;
    fs.writeFileSync(target, 'old\n');
    fs.writeFileSync(temporary, 'half');
    fillDisk(t, temporary);
    const calls = renames(t);
    assert.equal((await failure(form, target, 'new\n', { temporary })).code, 'ENOSPC');
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(names(dir), ['result.json']);

    // And the same where there was no left-over, as before.
    assert.equal((await failure(form, target, 'new\n', { temporary })).code, 'ENOSPC');
    assert.deepEqual(names(dir), ['result.json']);
    t.mock.restoreAll();
    await run(form, target, 'new\n', { temporary });
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
    assert.deepEqual(names(dir), ['result.json']);
  });
}

// ------------------------------- F3: a temporary name that is claimed -------------------------------

for (const form of FORMS) {
  test(`${form.name}: with refuseExisting, a file already under the temporary name is an error, as the system gave it, and is left as it is`, async (t) => {
    const dir = tempDir(t);
    const reply = path.join(dir, 'reply');
    const pending = path.join(dir, 'pending');
    fs.writeFileSync(reply, 'old\n');
    fs.writeFileSync(pending, 'someone else is writing this');
    const calls = renames(t);
    const error = await failure(form, reply, 'new\n', { temporary: pending, refuseExisting: true });
    assert.deepEqual([error.code, error.syscall], ['EEXIST', 'open']);
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(pending, 'utf8'), 'someone else is writing this');
    assert.equal(fs.readFileSync(reply, 'utf8'), 'old\n');
    assert.deepEqual(names(dir), ['pending', 'reply']);

    // With the name free it is an ordinary replacement, and the name is free again afterwards.
    fs.rmSync(pending);
    t.mock.restoreAll();
    await run(form, reply, 'new\n', { temporary: pending, refuseExisting: true });
    assert.equal(fs.readFileSync(reply, 'utf8'), 'new\n');
    assert.deepEqual(names(dir), ['reply']);
  });

  test(`${form.name}: of two writers with one temporary name and refuseExisting, the first stays whole and wins, the second fails with EEXIST`, async (t) => {
    const dir = tempDir(t);
    const reply = path.join(dir, 'reply');
    const options = { temporary: path.join(dir, 'pending'), refuseExisting: true };
    // The second writer comes while the first has written and not yet renamed.
    let second = null;
    const whileFirstIsPending = form.promise
      ? async () => { second = await failure(form, reply, 'second\n', options); }
      : () => {
        try {
          filelock.replaceFileSync(reply, 'second\n', options);
        } catch (error) {
          second = error;
        }
      };
    await run(form, reply, 'first\n', { ...options, beforeRename: whileFirstIsPending });
    assert.equal(second?.code, 'EEXIST');
    assert.equal(fs.readFileSync(reply, 'utf8'), 'first\n');
    assert.deepEqual(names(dir), ['reply']);
  });
}

// ------------------------------- F4: the error after the last attempt -------------------------------

for (const form of FORMS) {
  test(`${form.name}: the sentence after the last refused attempt carries the system's code, and the system's error as its cause`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    fs.writeFileSync(target, 'old\n');
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      const refusals = [];
      const sleeps = [];
      renames(t, () => {
        refusals.push(Object.assign(new Error(`${code}: operation not permitted, rename synthetic`), { code, syscall: 'rename' }));
        throw refusals.at(-1);
      });
      const error = await failure(form, target, 'new\n', { retry: true, sleep: (ms) => { sleeps.push(ms); } });
      assert.equal(error.message, `${target} could not be replaced (${code}): another program may have it open. Nothing was saved.`);
      assert.equal(error.code, code);
      // The last thing the system said, not the first.
      assert.equal(refusals.length, 7);
      assert.equal(error.cause, refusals[6]);
      assert.deepEqual(sleeps, [10, 20, 40, 80, 160, 320]);
      assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
      assert.deepEqual(names(dir), ['data.json']);
      t.mock.restoreAll();
    }
  });
}

// ------------------------------- F5: a step the blocking form cannot wait for -------------------------------

test('replaceFileSync refuses a step before the rename that answers with a promise: it says which option, replaces nothing and leaves no temporary file', async (t) => {
  const dir = tempDir(t);
  const target = path.join(dir, 'data.json');
  fs.writeFileSync(target, 'old\n');
  const unhandled = [];
  const note = (error) => unhandled.push(error);
  process.on('unhandledRejection', note);
  t.after(() => process.removeListener('unhandledRejection', note));
  const calls = renames(t);

  const steps = [
    async () => {},
    // A check that would have cancelled the change, had anyone waited for it.
    async () => { throw new Error('cancelled'); },
    // Anything with a `then` counts, not only a Promise.
    () => ({ then() {} })
  ];
  for (const beforeRename of steps) {
    assert.throws(() => filelock.replaceFileSync(target, 'new\n', { beforeRename }), (error) => {
      assert.ok(error instanceof TypeError, String(error));
      assert.match(error.message, /beforeRename/);
      return true;
    });
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(names(dir), ['data.json']);
  }
  // Two more turns: a rejection nobody handled would have been reported by now.
  for (let turn = 0; turn < 2; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);

  // A step that answers at once is run as before.
  let ran = 0;
  filelock.replaceFileSync(target, 'new\n', { beforeRename: () => { ran += 1; } });
  assert.deepEqual([ran, fs.readFileSync(target, 'utf8')], [1, 'new\n']);
});
