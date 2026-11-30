'use strict';
// The two files the self-update worker writes: the result of the update, and
// the answer it leaves in the mailbox of the desktop that asked for it. Both
// are replaced as a whole through src/filelock.js
// (docs/work/0026-persistence/spec.md, criterion B3). The worker is a process
// of its own that outlives the checkout it was started from being switched to
// the new revision, so where it loads its code from is checked here too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

// Files are made readable by everyone unless their maker says otherwise.
if (process.platform !== 'win32') process.umask(0o022);

const { runInstall } = require('../src/self-update/install-worker');
const { main } = require('../src/self-update/desktop-worker');
const { createInstaller, readResult } = require('../src/self-update/install');

const RESULT = 'dshproxy-update-result.json';
const NOT_STAGED = 'Update could not be staged or the gateway remained busy. The installed revision was not switched.';
const LOCKED_OUT = 'Another update is in progress or the update lock is unavailable.';
const platform = process.platform === 'win32' ? 'win32' : 'darwin';
const modeOf = (file) => (fs.statSync(file).mode & 0o777).toString(8);

// A new folder in the temporary folder, under the name the system itself
// gives it. The update refuses a checkout whose path is not that name
// (src/self-update/install.js, preflight), and on Windows the temporary
// folder is usually given in its short form (C:\Users\RUNNER~1\...), which
// only the system's own lookup writes out in full.
function tempFolder(t, prefix) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  return base;
}

// An installed checkout with one newer revision to update to.
function checkout(t) {
  const base = tempFolder(t, 'dshproxy-p1-worker-');
  const root = path.join(base, 'install');
  fs.mkdirSync(root);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture');
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin', 'dshproxy.js'), '');
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
  fs.writeFileSync(path.join(root, platform === 'darwin' ? 'DSHProxy.app' : 'DSHProxy.exe'), 'old');
  fs.writeFileSync(path.join(root, 'revision'), 'old');
  git('add', '.'); git('commit', '-m', 'old');
  const previous = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'revision'), 'new');
  git('commit', '-am', 'new');
  const sha = git('rev-parse', 'HEAD');
  git('checkout', '--detach', previous);
  return { root, sha, previous, platform, state: path.join(root, '.git') };
}
// What an update has left in the checkout's .git folder.
const left = (f) => fs.readdirSync(f.state).filter((name) => name.startsWith('dshproxy-')).sort();

// A desktop whose build fails: the update is recorded as started and then as
// failed, and nothing of the installation is touched.
const hostThatCannotBuild = () => ({
  async preflight() {},
  async build() { throw new Error('no build in this test'); },
  async gatewayRunning() { return false; },
  async stopWhenIdle() { return { stopped: true }; },
  async quit() {},
  async activate() {},
  async launch() {},
  async verify() { return false; },
  async rollback() {}
});

test('the result of an update is one whole file, private to the account, with nothing left beside it', async (t) => {
  const f = checkout(t);
  const result = await runInstall(f, hostThatCannotBuild());
  assert.deepEqual(result, { status: 'failed', message: NOT_STAGED });
  assert.deepEqual(await readResult(f), result);
  assert.deepEqual(left(f), [RESULT]);
  if (process.platform === 'win32') return; // Windows has no permission bits
  assert.equal(modeOf(path.join(f.state, RESULT)), '600');
});

test('what an interrupted update left under the result\'s temporary name does not stop the next update from recording its result', async (t) => {
  const f = checkout(t);
  // As the worker itself leaves it when it is ended between writing and renaming.
  fs.writeFileSync(path.join(f.state, `${RESULT}.tmp`), '{"status":"star', { mode: 0o600 });
  const result = await runInstall(f, hostThatCannotBuild());
  assert.deepEqual(result, { status: 'failed', message: NOT_STAGED });
  assert.deepEqual(await readResult(f), result);
  assert.deepEqual(left(f), [RESULT]);
  if (process.platform === 'win32') return; // Windows has no permission bits
  assert.equal(modeOf(path.join(f.state, RESULT)), '600');
});

// An installer whose worker is the worker's own program, run in this process
// instead of in a detached one. The desktop's ID is this process's, which the
// worker refuses as "not a desktop" before it starts anything: every update
// here ends as "not staged", or as "locked out" when another one is under way.
// `beforeWorker(plan)` runs when the mailbox is there and the worker is not
// yet; `workers` holds how each worker ended: null, or what it failed with.
function installerFor(f, { beforeWorker = () => {} } = {}) {
  const mailboxes = [];
  const workers = [];
  const installer = createInstaller({
    platform: f.platform,
    async preflight() {},
    async launchWorker(plan) {
      mailboxes.push(plan.mailbox);
      beforeWorker(plan);
      let ended = false;
      workers.push(main(plan).then(() => null, (error) => { ended = true; return error; }));
      // The installer asks whether the worker still runs, by its process ID.
      // A worker that failed without an answer has none: the wait ends there
      // instead of going on for the 22 minutes a real build may take.
      return { get pid() { return ended ? undefined : process.pid; } };
    }
  });
  return { mailboxes, workers, start: () => installer.startInstall({ root: f.root, sha: f.sha, guiPid: process.pid }) };
}

test('the desktop that asked for an update reads the worker\'s answer from its mailbox: one whole file, private to the account', async (t) => {
  const f = checkout(t);
  const { mailboxes, start } = installerFor(f);
  const answer = await start();
  assert.deepEqual(answer, { status: 'unavailable', message: NOT_STAGED });
  assert.deepEqual(await readResult(f), { status: 'failed', message: NOT_STAGED });
  assert.equal(mailboxes.length, 1);
  assert.equal(path.dirname(mailboxes[0]), f.state);
  // The answer and nothing else: no half-written one beside it.
  assert.deepEqual(fs.readdirSync(mailboxes[0]), ['reply']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(mailboxes[0], 'reply'), 'utf8')), answer);
  assert.deepEqual(left(f), [path.basename(mailboxes[0]), RESULT].sort());
  if (process.platform === 'win32') return; // Windows has no permission bits
  assert.equal(modeOf(path.join(mailboxes[0], 'reply')), '600');
  assert.equal(modeOf(path.join(f.state, RESULT)), '600');
});

test('two requests for an update at the same moment have a mailbox each, and each worker answers in its own', async (t) => {
  const f = checkout(t);
  const { mailboxes, start } = installerFor(f);
  const answers = await Promise.all([start(), start()]);
  for (const answer of answers) {
    assert.equal(answer.status, 'unavailable');
    // Which of the two is under way when the other asks is a matter of timing.
    assert.ok([NOT_STAGED, LOCKED_OUT].includes(answer.message), answer.message);
  }
  assert.equal(new Set(mailboxes).size, 2);
  for (const mailbox of mailboxes) assert.deepEqual(fs.readdirSync(mailbox), ['reply']);
  const written = mailboxes.map((mailbox) => fs.readFileSync(path.join(mailbox, 'reply'), 'utf8')).sort();
  assert.deepEqual(written, answers.map((answer) => JSON.stringify(answer)).sort());
});

// The mailbox's `pending` says that an answer is being written. A worker that
// finds one there does not take it away from whoever is writing it.
test('a worker that finds an answer being written in its mailbox fails with the system\'s error and leaves that answer whole', async (t) => {
  const f = checkout(t);
  const FIRST = '{"status":"started","message":"written by the one that came first"}';
  const { mailboxes, workers, start } = installerFor(f, { beforeWorker: (plan) => fs.writeFileSync(path.join(plan.mailbox, 'pending'), FIRST) });
  const answer = await start();
  // The desktop is told that nothing was installed, not left waiting.
  assert.equal(answer.status, 'unavailable');
  assert.equal(workers.length, 1);
  const ended = await workers[0];
  assert.deepEqual([ended?.code, ended?.syscall], ['EEXIST', 'open']);
  assert.deepEqual(fs.readdirSync(mailboxes[0]), ['pending']);
  assert.equal(fs.readFileSync(path.join(mailboxes[0], 'pending'), 'utf8'), FIRST);
  // What the update itself came to is recorded all the same.
  assert.deepEqual(await readResult(f), { status: 'failed', message: NOT_STAGED });
});

// The worker is started from the installed checkout and goes on while that
// checkout is switched to the new revision. What it needs it must have loaded
// by then: afterwards the files at those very paths are the new revision's,
// code nobody has approved to run yet (src/self-update/desktop-host.js, at
// its top), and so are the files in the stage beside the checkout.
test('the detached worker loads the write layer when it starts, and writes its result and its answer with that one after the checkout was switched', (t) => {
  const base = tempFolder(t, 'dshproxy-p1-worker-code-');
  const source = path.join(__dirname, '..');
  const installed = path.join(base, 'install');
  // The stage is made beside the installed checkout, as the worker does.
  const stage = path.join(base, '.dshproxy-stage-test');
  const mailbox = path.join(base, 'mailbox');
  const loadedLate = path.join(base, 'loaded-late');
  // The update's result goes into the checkout's .git folder. An empty one
  // is enough here: the update fails at its first look at the checkout.
  for (const dir of [mailbox, path.join(installed, '.git')]) fs.mkdirSync(dir, { recursive: true });
  const shipped = ['src/filelock.js', 'src/platform.js', ...fs.readdirSync(path.join(source, 'src', 'self-update')).filter((name) => name.endsWith('.js')).map((name) => `src/self-update/${name}`)];
  for (const name of shipped) {
    for (const root of [installed, stage]) fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.copyFileSync(path.join(source, name), path.join(installed, name));
    // The new revision's file: it says that it was loaded, and does nothing else.
    fs.writeFileSync(path.join(stage, name), `require('node:fs').appendFileSync(${JSON.stringify(loadedLate)}, __filename + '\\n');\nthrow new Error('code of the new revision was loaded');\n`);
  }
  const worker = path.join(installed, 'src', 'self-update', 'desktop-worker.js');
  const script = `
    const fs = require('node:fs');
    const path = require('node:path');
    const [worker, installed, stage, mailbox] = process.argv.slice(1);
    const { main } = require(worker);
    const layer = require('node:module').createRequire(worker).resolve('../filelock');
    const loaded = Object.keys(require.cache);
    // The switch: every file of the checkout is now the new revision's.
    for (const name of ${JSON.stringify(shipped)}) fs.copyFileSync(path.join(stage, name), path.join(installed, name));
    main({ root: installed, sha: 'a'.repeat(40), previous: 'b'.repeat(40), platform: process.platform === 'win32' ? 'win32' : 'darwin', guiPid: process.ppid, mailbox })
      .then((result) => ({ result }), (error) => ({ failed: String(error && error.stack || error) }))
      .then((ended) => console.log(JSON.stringify({ layer, loaded, ...ended })));`;
  // The worker's working folder is the one above the checkout (desktop-host.js, launchWorker).
  const run = spawnSync(process.execPath, ['-e', script, worker, installed, stage, mailbox], { cwd: base, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  // A module missing here means the worker needs more than the files copied
  // above: it has to be in both lists, this one and the kit's (scripts/package-windows.py).
  assert.equal(run.status, 0, run.stderr);
  const { layer, loaded, result, failed } = JSON.parse(run.stdout);
  assert.equal(failed, undefined);
  assert.equal(path.relative(installed, layer).split(path.sep).join('/'), 'src/filelock.js');
  assert.ok(loaded.includes(layer), `the layer is not loaded when the worker starts: ${loaded.join(', ')}`);
  for (const file of loaded) {
    const inside = path.relative(installed, file);
    assert.ok(inside && !inside.startsWith('..') && !path.isAbsolute(inside), `loaded from outside the installed checkout: ${file}`);
  }
  // Both files were written after the switch, whole, by the layer loaded before it.
  assert.deepEqual(result, { status: 'failed', message: NOT_STAGED });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(installed, '.git', RESULT), 'utf8')), result);
  assert.deepEqual(fs.readdirSync(mailbox), ['reply']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(mailbox, 'reply'), 'utf8')), { status: 'unavailable', message: NOT_STAGED });
  assert.equal(fs.existsSync(loadedLate), false, `code of the new revision was loaded: ${fs.existsSync(loadedLate) ? fs.readFileSync(loadedLate, 'utf8') : ''}`);
});
