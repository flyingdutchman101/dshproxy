// The failure dump: the file in the temporary folder that holds the last
// model request the gateway had to answer with an error.
const fs = require("fs");
const os = require("os");
const path = require("path");

// Every test has a temporary folder of its own, so no dump written here ever
// replaces the one of a gateway that is in use on this machine.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p0-dump-"));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
const useTemporaryFolder = (folder) => {
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = folder;
};
useTemporaryFolder(root);
// Files are made readable by everyone unless their maker says otherwise.
if (process.platform !== "win32") process.umask(0o022);

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");

const { createGateway } = require("../src/gateway/server");
const { createFailover } = require("../src/gateway/failover");

const DUMP = "dshproxy-last-failed.json";
const REJECTION = { error: { message: "tools.0.input_schema: field required" } };
const posix = process.platform === "win32" ? "permissions and links are POSIX matters" : false;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await pause(5);
  }
}
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

// A gateway in front of a backend that rejects every request, and a
// temporary folder that is this test's alone.
async function start(t) {
  const folder = fs.mkdtempSync(path.join(root, "tmp-"));
  useTemporaryFolder(folder);
  assert.equal(fs.realpathSync(os.tmpdir()), fs.realpathSync(folder));
  const backend = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify(REJECTION));
    });
  });
  const gateway = createGateway({ upstream: { host: "127.0.0.1", port: await listen(backend) }, resolve: (id) => ({ lane: null, ladder: [id] }), failover: createFailover() });
  const port = await listen(gateway);
  t.after(() => {
    for (const server of [gateway, backend]) {
      server.closeAllConnections();
      server.close();
    }
  });
  const file = path.join(folder, DUMP);
  // The dump of the request made here, once it can be read at its path.
  const dumped = () => until(() => {
    try {
      const dump = JSON.parse(fs.readFileSync(file, "utf8"));
      return dump.model === "only-model" ? dump : null;
    } catch {
      return null;
    }
  }, "the failure dump");
  const reject = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "only-model", messages: [{ role: "user", content: "hi" }] }) });
    return [response.status, await response.json()];
  };
  return { folder, file, dumped, reject };
}

test("a failed request is dumped with what is needed to trace it, in a file only its owner can read", { skip: posix }, async (t) => {
  const g = await start(t);
  assert.deepEqual(await g.reject(), [400, REJECTION]);
  const dump = await g.dumped();
  assert.deepEqual([dump.code, dump.url, dump.served, dump.lane], [400, "/v1/messages", "only-model", null]);
  assert.match(dump.error, /field required/);
  assert.equal((fs.statSync(g.file).mode & 0o777).toString(8), "600");
  // Nothing else is left in the folder.
  assert.deepEqual(fs.readdirSync(g.folder), [DUMP]);
});

test("the failure dump replaces a symbolic link at its path instead of writing through it", { skip: posix }, async (t) => {
  const g = await start(t);
  const elsewhere = fs.mkdtempSync(path.join(root, "elsewhere-"));
  const target = path.join(elsewhere, "precious.txt");
  fs.writeFileSync(target, "precious");
  fs.symlinkSync(target, g.file);
  assert.deepEqual(await g.reject(), [400, REJECTION]);
  await g.dumped();
  assert.equal(fs.readFileSync(target, "utf8"), "precious", "the file the link points at is not written");
  assert.equal(fs.lstatSync(g.file).isSymbolicLink(), false);
  assert.equal((fs.statSync(g.file).mode & 0o777).toString(8), "600");
});

test("the failure dump replaces a file left at its path, whatever its permissions and links", { skip: posix }, async (t) => {
  const g = await start(t);
  fs.writeFileSync(g.file, "left by someone else");
  fs.chmodSync(g.file, 0o666);
  // A second name for the same file, as someone who wants to read later dumps would keep.
  const kept = path.join(g.folder, "second-name");
  fs.linkSync(g.file, kept);
  assert.deepEqual(await g.reject(), [400, REJECTION]);
  await g.dumped();
  assert.equal(fs.readFileSync(kept, "utf8"), "left by someone else", "the dump is not written into the file that was there");
  assert.equal((fs.statSync(g.file).mode & 0o777).toString(8), "600");
});

test("the failure dump is not written with a call that blocks the gateway", async (t) => {
  const g = await start(t);
  const blocking = [];
  for (const name of ["writeFileSync", "appendFileSync", "openSync", "renameSync", "copyFileSync"]) {
    const real = fs[name];
    t.mock.method(fs, name, function (...args) {
      if (String(args[0]).startsWith(g.folder) || String(args[1]).startsWith(g.folder)) blocking.push(`${name} ${path.basename(String(args[0]))}`);
      return real.apply(this, args);
    });
  }
  assert.deepEqual(await g.reject(), [400, REJECTION]);
  // Read with a call the test does not watch.
  await until(() => fs.existsSync(g.file), "the failure dump");
  assert.deepEqual(blocking, []);
});

test("a failure dump that cannot be written is ignored", async (t) => {
  const problems = [];
  const note = (error) => problems.push(String(error?.stack || error));
  process.on("unhandledRejection", note);
  process.on("uncaughtException", note);
  t.after(() => {
    process.removeListener("unhandledRejection", note);
    process.removeListener("uncaughtException", note);
  });

  // The gateway writes the dump after its answer, with calls that do not
  // block. Each such call on a path under `folder` is counted here from its
  // start to its end, so the test knows when the gateway has done with the
  // dump: it made such calls, and none is still going. (The next call of a
  // chain starts in the same turn as the one before ends, so the count is
  // never seen at zero in between.)
  const watched = [];
  const watch = (folder) => {
    const work = { folder, calls: 0, going: 0 };
    watched.push(work);
    return work;
  };
  for (const name of Object.keys(fs.promises).filter((key) => typeof fs.promises[key] === "function")) {
    const real = fs.promises[name];
    t.mock.method(fs.promises, name, function (...args) {
      const result = real.apply(this, args);
      const work = watched.find(({ folder }) => args.slice(0, 2).some((arg) => typeof arg === "string" && arg.startsWith(folder)));
      if (!work || typeof result?.then !== "function") return result;
      work.calls += 1;
      work.going += 1;
      const ended = () => { work.going -= 1; };
      result.then(ended, ended);
      return result;
    });
  }
  const done = (work) => until(() => work.calls > 0 && work.going === 0, `the gateway to have done with the dump in ${work.folder}`);

  // The temporary folder is gone.
  const missing = await start(t);
  const missingWork = watch(missing.folder);
  fs.rmSync(missing.folder, { recursive: true });
  assert.deepEqual(await missing.reject(), [400, REJECTION]);
  await done(missingWork);

  // Something that cannot be replaced by a file sits at the dump's path.
  const blocked = await start(t);
  const blockedWork = watch(blocked.folder);
  fs.mkdirSync(path.join(blocked.file, "inside"), { recursive: true });
  assert.deepEqual(await blocked.reject(), [400, REJECTION]);
  await done(blockedWork);

  // One more turn: a failure nobody handled would have been reported by now.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(problems, []);
  assert.equal(fs.existsSync(missing.folder), false);
  // No half-written dump is left beside the one that could not be replaced.
  assert.deepEqual(fs.readdirSync(blocked.folder), [DUMP]);
  assert.deepEqual(fs.readdirSync(blocked.file), ["inside"]);
});
