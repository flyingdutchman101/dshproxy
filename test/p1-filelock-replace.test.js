'use strict';
// The one implementation of "write a temporary file, then rename it over the
// target", in its three forms (docs/work/0026-persistence/spec.md, criterion
// B2). What withLock, createIfAbsent and replaceFile did before this is in
// filelock.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const filelock = require(path.join(__dirname, '..', 'src', 'filelock.js'));

// Files are made readable by everyone unless their maker says otherwise.
if (process.platform !== 'win32') process.umask(0o022);

// `own` is what a call does about a refused rename when it does not say:
// replaceFile tries again, as it always has; the two new forms do not.
const FORMS = [
  { name: 'replaceFileSync', promise: false, retries: false },
  { name: 'replaceFile', promise: true, retries: true },
  { name: 'replaceFileAsync', promise: true, retries: false }
];
// A failure is a rejection here whichever form it came from; that
// replaceFileSync throws there and then has a test of its own.
const run = async (form, ...args) => filelock[form.name](...args);
const failure = (form, ...args) => run(form, ...args).then(() => assert.fail('the file was replaced'), (error) => error);

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p1-filelock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const names = (dir) => fs.readdirSync(dir).sort();
const mode = (file) => (fs.statSync(file).mode & 0o777).toString(8);
const refusal = (code) => Object.assign(new Error(`${code}: operation not permitted, rename synthetic`), { code, syscall: 'rename' });

// Stands in for the file system's rename, the blocking one and the other:
// `answer(count)` may throw what the system would; otherwise the file is
// renamed for real. Returns the calls made.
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

// ------------------------------- replacing -------------------------------

for (const form of FORMS) {
  test(`${form.name} puts new content in place as a whole, also where there was no file, and no temporary file stays`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    const first = filelock[form.name](target, 'one\n');
    assert.equal(first instanceof Promise, form.promise);
    if (!form.promise) {
      // Done when the call returns, and nothing to wait for.
      assert.equal(first, undefined);
      assert.equal(fs.readFileSync(target, 'utf8'), 'one\n');
    }
    await first;
    assert.equal(fs.readFileSync(target, 'utf8'), 'one\n');
    await run(form, target, 'two\n');
    assert.equal(fs.readFileSync(target, 'utf8'), 'two\n');
    assert.deepEqual(names(dir), ['data.json']);
  });

  test(`${form.name}: a file that cannot be replaced fails with the system's own error; what was there stays and no temporary file is left`, async (t) => {
    const dir = tempDir(t);
    // A folder with something in it cannot be replaced by a file on any system.
    const target = path.join(dir, 'occupied');
    fs.mkdirSync(path.join(target, 'inside'), { recursive: true });
    const error = await failure(form, target, 'new\n', { retry: false });
    assert.equal(error.syscall, 'rename');
    assert.match(String(error.code), /^E[A-Z]+$/);
    assert.deepEqual(names(dir), ['occupied']);
    assert.deepEqual(names(target), ['inside']);
  });
}

test('replaceFileSync throws there and then, before it returns', (t) => {
  const dir = tempDir(t);
  const target = path.join(dir, 'data.json');
  fs.writeFileSync(target, 'old\n');
  const refused = refusal('EPERM');
  const calls = renames(t, () => { throw refused; });
  // What a profile that cannot be replaced relies on (src/dsh/profile.js): the
  // error the system gave, its code with it, and nothing left beside the file.
  assert.throws(() => filelock.replaceFileSync(target, 'new\n'), (error) => error === refused && error.code === 'EPERM');
  assert.deepEqual(calls, ['data.json']);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
  assert.deepEqual(names(dir), ['data.json']);
});

// ------------------------------- a refused rename -------------------------------

for (const form of FORMS) {
  test(`${form.name}: with retries off, a rename the system refuses is passed on at once as the system gave it`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    fs.writeFileSync(target, 'old\n');
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      const refused = refusal(code);
      const sleeps = [];
      const calls = renames(t, () => { throw refused; });
      // The two new forms do not try again unless asked.
      const options = form.retries ? { retry: false } : {};
      assert.equal(await failure(form, target, 'new\n', { ...options, sleep: (ms) => { sleeps.push(ms); } }), refused);
      assert.deepEqual([calls.length, sleeps], [1, []]);
      assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
      assert.deepEqual(names(dir), ['data.json']);
      t.mock.restoreAll();
    }
  });

  test(`${form.name}: with retries on, a refused rename is tried again after 10, 20, 40 ms and so on, seven times in all`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    fs.writeFileSync(target, 'old\n');
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      const sleeps = [];
      const calls = renames(t, (count) => { if (count <= 2) throw refusal(code); });
      await run(form, target, `new ${code}\n`, { retry: true, sleep: (ms) => { sleeps.push(ms); } });
      assert.equal(fs.readFileSync(target, 'utf8'), `new ${code}\n`);
      assert.deepEqual([calls.length, sleeps], [3, [10, 20]]);
      assert.deepEqual(names(dir), ['data.json']);
      t.mock.restoreAll();
    }

    // One that stays refused ends in the sentence replaceFile always gave.
    fs.writeFileSync(target, 'old\n');
    const sleeps = [];
    const calls = renames(t, () => { throw refusal('EBUSY'); });
    const error = await failure(form, target, 'new\n', { retry: true, sleep: (ms) => { sleeps.push(ms); } });
    assert.equal(error.message, `${target} could not be replaced (EBUSY): another program may have it open. Nothing was saved.`);
    assert.deepEqual([calls.length, sleeps], [7, [10, 20, 40, 80, 160, 320]]);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(names(dir), ['data.json']);
    t.mock.restoreAll();

    // Any other failure is not waited on.
    const full = Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
    const once = renames(t, () => { throw full; });
    assert.equal(await failure(form, target, 'new\n', { retry: true, sleep: () => { throw new Error('must not wait'); } }), full);
    assert.equal(once.length, 1);
    assert.deepEqual(names(dir), ['data.json']);
  });

  test(`${form.name} waits by itself between attempts when it is given no clock`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    const calls = renames(t, (count) => { if (count === 1) throw refusal('EBUSY'); });
    await run(form, target, 'new\n', { retry: true });
    assert.equal(calls.length, 2);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
    assert.deepEqual(names(dir), ['data.json']);
  });
}

// ------------------------------- the file's mode -------------------------------

for (const form of FORMS) {
  test(`${form.name}: a mode is that of the temporary file from its first moment, and so of the file in place`, async (t) => {
    // Windows has no permission bits for owner, group and others to read back.
    if (process.platform === 'win32') return;
    const dir = tempDir(t);
    const target = path.join(dir, 'secret.json');
    fs.writeFileSync(target, 'old\n');
    assert.equal(mode(target), '644');
    let before = null;
    await run(form, target, 'private\n', { mode: 0o600, beforeRename: () => {
      const [temporary] = names(dir).filter((name) => name !== 'secret.json');
      before = [mode(path.join(dir, temporary)), mode(target)];
    } });
    assert.deepEqual(before, ['600', '644']);
    assert.equal(mode(target), '600');

    // Without one the file is as this process makes any file.
    await run(form, target, 'open\n');
    assert.equal(mode(target), '644');
    assert.deepEqual(names(dir), ['secret.json']);
  });
}

// ------------------------------- flushing to the disk -------------------------------

// Makes the flush fail, the blocking one and the other.
async function breakFlush(t) {
  const broken = () => Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
  t.mock.method(fs, 'fsyncSync', () => { throw broken(); });
  const handle = await fs.promises.open(__filename, 'r');
  const kind = Object.getPrototypeOf(handle);
  await handle.close();
  t.mock.method(kind, 'sync', async () => { throw broken(); });
}

for (const form of FORMS) {
  test(`${form.name}: with flush, the new content is flushed to the disk before the rename; a flush that fails replaces nothing`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'session.v1');
    fs.writeFileSync(target, 'old\n');
    await breakFlush(t);
    // Not asked for: not done.
    await run(form, target, 'unflushed\n');
    assert.equal(fs.readFileSync(target, 'utf8'), 'unflushed\n');
    const calls = renames(t);
    assert.equal((await failure(form, target, 'new\n', { flush: true })).code, 'EIO');
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(target, 'utf8'), 'unflushed\n');
    assert.deepEqual(names(dir), ['session.v1']);

    t.mock.restoreAll();
    await run(form, target, 'flushed\n', { flush: true, mode: 0o600 });
    assert.equal(fs.readFileSync(target, 'utf8'), 'flushed\n');
    assert.deepEqual(names(dir), ['session.v1']);
    // The mode holds on this path too. (Not on Windows: it has no such bits.)
    if (process.platform !== 'win32') assert.equal(mode(target), '600');
  });
}

// ------------------------------- the temporary file's name -------------------------------

for (const form of FORMS) {
  test(`${form.name} writes to the temporary file the caller names, or to one of its own beside the target`, async (t) => {
    const dir = tempDir(t);
    const reply = path.join(dir, 'reply');
    const pending = path.join(dir, 'pending');
    let seen = null;
    await run(form, reply, 'answer\n', { temporary: pending, beforeRename: () => { seen = [names(dir), fs.readFileSync(pending, 'utf8')]; } });
    assert.deepEqual(seen, [['pending'], 'answer\n']);
    assert.equal(fs.readFileSync(reply, 'utf8'), 'answer\n');
    assert.deepEqual(names(dir), ['reply']);

    // Its own name: the target's, this process, twelve random digits.
    await run(form, reply, 'again\n', { beforeRename: () => { seen = names(dir); } });
    assert.equal(seen.length, 2);
    assert.match(seen.find((name) => name !== 'reply'), new RegExp(`^reply\\.${process.pid}\\.[0-9a-f]{12}\\.tmp$`));

    // A named one is removed as well when the file cannot be replaced.
    renames(t, () => { throw refusal('EPERM'); });
    await failure(form, reply, 'never\n', { temporary: pending, retry: false });
    assert.equal(fs.readFileSync(reply, 'utf8'), 'again\n');
    assert.deepEqual(names(dir), ['reply']);
  });

  test(`${form.name}: what an interrupted write left under the temporary file's name is removed, not written into`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'result.json');
    const temporary = `${target}.tmp`;
    fs.writeFileSync(temporary, 'half of something much longer than what follows');
    await run(form, target, 'whole\n', { temporary, mode: 0o600 });
    assert.equal(fs.readFileSync(target, 'utf8'), 'whole\n');
    assert.deepEqual(names(dir), ['result.json']);
    // A file that was written into would have kept the mode it had, and a
    // link would have been written through. (POSIX matters, both.)
    if (process.platform === 'win32') return;
    assert.equal(mode(target), '600');
    const precious = path.join(dir, 'precious.txt');
    fs.writeFileSync(precious, 'precious');
    fs.symlinkSync(precious, temporary);
    await run(form, target, 'again\n', { temporary });
    assert.equal(fs.readFileSync(precious, 'utf8'), 'precious');
    assert.equal(fs.readFileSync(target, 'utf8'), 'again\n');
    assert.equal(fs.lstatSync(target).isSymbolicLink(), false);
    assert.deepEqual(names(dir), ['precious.txt', 'result.json']);
  });

  test(`${form.name}: something under the temporary file's name that is no left-over file is refused and left alone`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'result.json');
    fs.writeFileSync(target, 'old\n');
    const temporary = `${target}.tmp`;
    fs.mkdirSync(path.join(temporary, 'inside'), { recursive: true });
    const calls = renames(t);
    const error = await failure(form, target, 'new\n', { temporary });
    // EEXIST wherever a file system says so; Windows may name it otherwise.
    assert.match(String(error.code), /^E(EXIST|ISDIR|PERM|ACCES)$/);
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(names(dir), ['result.json', 'result.json.tmp']);
    assert.deepEqual(names(temporary), ['inside']);
  });

  test(`${form.name}: a file that already has the name it picked for itself is not its own: refused, and left as it is`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    fs.writeFileSync(target, 'old\n');
    // Only chance decides the name, so chance is what is stood in for here.
    t.mock.method(crypto, 'randomBytes', (size) => Buffer.alloc(size, 0xab));
    const taken = `${target}.${process.pid}.abababababab.tmp`;
    fs.writeFileSync(taken, 'someone else\'s');
    const calls = renames(t);
    assert.equal((await failure(form, target, 'new\n')).code, 'EEXIST');
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(taken, 'utf8'), 'someone else\'s');
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(names(dir), ['data.json', path.basename(taken)]);
  });
}

// ------------------------------- the step before the rename -------------------------------

for (const form of FORMS) {
  test(`${form.name} runs the caller's step when the new content is whole and the target is still the old one; a step that throws replaces nothing`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    fs.writeFileSync(target, 'old\n');
    const temporary = `${target}.next`;
    const seen = [];
    await run(form, target, 'new\n', { temporary, beforeRename: (...args) => { seen.push([args.length, fs.readFileSync(temporary, 'utf8'), fs.readFileSync(target, 'utf8')]); } });
    assert.deepEqual(seen, [[0, 'new\n', 'old\n']]);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');

    const calls = renames(t);
    // Its error is the caller's own, whatever it looks like: never waited on.
    const cancelled = Object.assign(new Error('cancelled'), { code: 'EBUSY' });
    assert.equal(await failure(form, target, 'never\n', { retry: true, sleep: () => { throw new Error('must not wait'); }, beforeRename: () => { throw cancelled; } }), cancelled);
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
    assert.deepEqual(names(dir), ['data.json']);
  });

  test(`${form.name} runs the caller's step before every attempt, so a change cancelled while Windows refuses the rename is not made`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    fs.writeFileSync(target, 'old\n');
    let steps = 0;
    let calls = renames(t, (count) => { if (count === 1) throw refusal('EBUSY'); });
    await run(form, target, 'new\n', { retry: true, sleep: () => {}, beforeRename: () => { steps += 1; } });
    assert.deepEqual([steps, calls.length], [2, 2]);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
    t.mock.restoreAll();

    // Cancelled during the first attempt: the second is never made.
    const cancelled = new Error('cancelled');
    let stop = false;
    calls = renames(t, () => { stop = true; throw refusal('EBUSY'); });
    assert.equal(await failure(form, target, 'never\n', { retry: true, sleep: () => {}, beforeRename: () => { if (stop) throw cancelled; } }), cancelled);
    assert.equal(calls.length, 1);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
    assert.deepEqual(names(dir), ['data.json']);
  });
}

for (const form of FORMS.filter((item) => item.promise)) {
  test(`${form.name} waits for a step that answers later`, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, 'data.json');
    fs.writeFileSync(target, 'old\n');
    const order = [];
    renames(t, () => { order.push('rename'); });
    await run(form, target, 'new\n', { beforeRename: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      order.push('step');
    } });
    assert.deepEqual(order, ['step', 'rename']);
    t.mock.restoreAll();

    const cancelled = new Error('cancelled');
    const calls = renames(t);
    assert.equal(await failure(form, target, 'never\n', { beforeRename: async () => { throw cancelled; } }), cancelled);
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
    assert.deepEqual(names(dir), ['data.json']);
  });
}

// ------------------------------- never blocking -------------------------------

test('replaceFileAsync makes no call that blocks: not to write, not to flush, not to rename, not to clear up', async (t) => {
  const dir = tempDir(t);
  // Every blocking call on a path in the folder fails while this is on.
  let on = true;
  for (const name of ['writeFileSync', 'appendFileSync', 'openSync', 'renameSync', 'copyFileSync', 'linkSync', 'unlinkSync', 'rmSync', 'fsyncSync']) {
    const real = fs[name];
    t.mock.method(fs, name, function (...args) {
      if (on && (name === 'fsyncSync' || args.slice(0, 2).some((arg) => String(arg).startsWith(dir)))) throw new Error(`${name} blocks`);
      return real.apply(this, args);
    });
  }
  const target = path.join(dir, 'dump.json');
  await filelock.replaceFileAsync(target, 'one\n', { mode: 0o600 });
  assert.equal(fs.readFileSync(target, 'utf8'), 'one\n');

  // With everything asked for, and a left-over to remove first.
  const temporary = path.join(dir, 'pending');
  await fs.promises.writeFile(temporary, 'half');
  let steps = 0;
  await filelock.replaceFileAsync(target, 'two\n', { mode: 0o600, flush: true, temporary, retry: true, beforeRename: () => { steps += 1; } });
  assert.equal(steps, 1);
  assert.equal(fs.readFileSync(target, 'utf8'), 'two\n');
  assert.deepEqual(names(dir), ['dump.json']);

  // And when it fails: something that cannot be replaced by a file is there.
  const occupied = path.join(dir, 'occupied');
  await fs.promises.mkdir(path.join(occupied, 'inside'), { recursive: true });
  await assert.rejects(filelock.replaceFileAsync(occupied, 'never\n'), { syscall: 'rename' });
  assert.deepEqual(names(dir), ['dump.json', 'occupied']);
  on = false;
});

// The gateway does not wait for its failure dump, and its tests know the dump
// is done with when no file call on its path is under way any more
// (test/p0-gateway-dump.test.js). That holds only while each step starts in
// the turn in which the one before ends.
test('replaceFileAsync without flush leaves no moment between its steps in which no file call is under way', async (t) => {
  const dir = tempDir(t);
  let going = 0;
  let calls = 0;
  let over = true;
  let gaps = 0;
  for (const name of Object.keys(fs.promises).filter((key) => typeof fs.promises[key] === 'function')) {
    const real = fs.promises[name];
    t.mock.method(fs.promises, name, function (...args) {
      const result = real.apply(this, args);
      if (over || typeof result?.then !== 'function') return result;
      calls += 1;
      going += 1;
      const ended = () => {
        going -= 1;
        // Looked at in a later turn: by then the next step has to be going.
        setImmediate(() => { if (!over && going === 0) gaps += 1; });
      };
      result.then(ended, ended);
      return result;
    });
  }
  const watched = async (work) => {
    over = false;
    await work().then(() => { over = true; }, () => { over = true; });
    await new Promise((resolve) => setImmediate(resolve));
  };
  // What the watcher saw of one replacement: whether it saw any file call at
  // all, and how often it found none under way before the work was over.
  const seen = () => {
    const found = { watched: calls > 0, gaps };
    calls = 0;
    gaps = 0;
    return found;
  };
  const target = path.join(dir, 'dump.json');
  await watched(() => filelock.replaceFileAsync(target, 'one\n', { mode: 0o600 }));
  assert.equal(fs.readFileSync(target, 'utf8'), 'one\n');
  assert.deepEqual(names(dir), ['dump.json']);
  assert.deepEqual(seen(), { watched: true, gaps: 0 });

  // The same when the file cannot be replaced and the temporary one is removed.
  const occupied = path.join(dir, 'occupied');
  fs.mkdirSync(path.join(occupied, 'inside'), { recursive: true });
  let refused = null;
  await watched(() => filelock.replaceFileAsync(occupied, 'never\n', { mode: 0o600 }).catch((error) => { refused = error; }));
  assert.equal(refused?.syscall, 'rename');
  assert.deepEqual(names(dir), ['dump.json', 'occupied']);
  assert.deepEqual(names(occupied), ['inside']);
  assert.deepEqual(seen(), { watched: true, gaps: 0 });
});
