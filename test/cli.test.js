require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const CLI = path.join(__dirname, "..", "bin", "dshproxy.js");

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-cli-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

// Runs the real CLI in its own process, with its data in a temporary folder.
function run(home, args, input = "") {
  return spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, DSHPROXY_HOME: home, DSH_HOME: path.join(home, "no-deepseek-harness") }
  });
}

test("an API key given to the CLI is stored encrypted, is usable, and is never shown", (t) => {
  const home = tempHome(t);
  const key = "sk-test-key-that-must-not-leak-0123456789";

  const set = run(home, ["key", "set", "deepseek"], `${key}\n`);
  assert.equal(set.status, 0, set.stderr);
  assert.ok(!set.stdout.includes(key) && !set.stderr.includes(key));
  for (const name of fs.readdirSync(home)) {
    const file = path.join(home, name);
    if (fs.statSync(file).isFile()) assert.ok(!fs.readFileSync(file, "utf8").includes(key), `${name} holds the key in the clear`);
  }

  // The saved key decrypts in a fresh process: its models are offered.
  const models = run(home, ["models"]);
  assert.equal(models.status, 0, models.stderr);
  assert.match(models.stdout, /^deepseek\/deepseek-v4-pro /m);
  assert.match(models.stdout, /^lane-main /m);
  assert.ok(!models.stdout.includes(key));

  const list = run(home, ["key", "list"]);
  assert.match(list.stdout, /^deepseek: DeepSeek - saved \(international\)/m);
  assert.ok(!list.stdout.includes(key));
});

test("the status for the Windows app is one JSON document without key values", (t) => {
  const home = tempHome(t);
  // A port nothing listens on, so a gateway running on this machine is not seen.
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port: 65431, backendPort: 65432 }));
  const key = "sk-test-json-status-must-not-leak-9876543210";
  assert.equal(run(home, ["key", "set", "deepseek"], `${key}\n`).status, 0);
  const result = run(home, ["status", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(key));
  const status = JSON.parse(result.stdout);
  assert.equal(status.running, false);
  assert.deepEqual(status.apiKeys.readable, [{ provider: "deepseek", region: "international" }]);
  assert.deepEqual(status.loginProviders.map((item) => item.key), ["codex", "claude", "antigravity", "kimi"]);
  const main = status.lanes.find((lane) => lane.name === "main");
  assert.deepEqual(main.ladder.find((rung) => rung.model === "deepseek/deepseek-v4-pro"), { model: "deepseek/deepseek-v4-pro", available: true, coolingUntil: null });
  assert.equal(main.ladder.find((rung) => rung.model === "gpt-6.2-sol").available, false);
  assert.ok(status.models.includes("lane-main"));
});

// ------------------------------- dshproxy login -------------------------------
// A data folder as a running gateway leaves it, with the backend program
// already there, so nothing is downloaded. No key here is a real key.
const PROVIDER_KEY = "sk-test-provider-key-must-not-reach-the-sign-in-0123456789";
const CUSTOM_KEY = "sk-test-custom-key-must-not-reach-the-sign-in-9876543210";

// `ending`: how the stand-in sign-in program ends: an exit code, or "killed".
// On macOS the program is a script that notes how it was started and keeps a
// copy and a listing of the configuration it was given. On Windows it is a
// file that cannot be run, so only what the command writes can be checked.
function signInHome(t, ending = 0) {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port: 65435, backendPort: 65436 }));
  assert.equal(run(home, ["key", "set", "deepseek"], `${PROVIDER_KEY}\n`).status, 0);
  assert.equal(run(home, ["key", "custom", "add", "litellm", "http://127.0.0.1:4000/v1", "m1"], `${CUSTOM_KEY}\n`).status, 0);
  const lock = require("../backend.lock.json");
  const seen = path.join(home, "bin", lock.version);
  fs.mkdirSync(seen, { recursive: true });
  const end = ending === "killed" ? "kill -9 $$" : `exit ${Number(ending)}`;
  fs.writeFileSync(path.join(seen, process.platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api"),
    `#!/bin/sh\nprintf "%s\\n" "$@" > ./started-with\ncp "$2" ./given-config.yaml\nls -l "$2" > ./given-listing\n${end}\n`, { mode: 0o700 });
  // The file the running backend uses: with the Management API key, the
  // provider key and the custom endpoint.
  const { render } = require("../src/backend/config");
  const live = render({
    host: "127.0.0.1",
    port: 65436,
    authDir: path.join(home, "auth"),
    providers: { deepseek: { region: "international", apiKey: PROVIDER_KEY } },
    custom: [{ name: "litellm", baseUrl: "http://127.0.0.1:4000/v1", apiKey: CUSTOM_KEY, models: ["m1"] }],
    managementKey: "k".repeat(64)
  });
  const liveFile = path.join(home, "backend-config.yaml");
  fs.writeFileSync(liveFile, live);
  // Each sign-in has a configuration of its own, named after its process.
  // `left()`: the sign-in configurations in the data folder right now.
  // `old`: the one name earlier versions used for every sign-in.
  const ownOf = (pid) => path.join(home, `login-config.${pid}.yaml`);
  const left = () => fs.readdirSync(home).filter((name) => name.startsWith("login-config")).sort();
  return { home, seen, live, liveFile, ownOf, left, old: path.join(home, "login-config.yaml") };
}

const ENV = (home) => ({ ...process.env, DSHPROXY_HOME: home, DSH_HOME: path.join(home, "no-deepseek-harness") });
// The real CLI again, from a shell that runs `before` first and then becomes
// the CLI. So the CLI has the shell's process ID, which `before` knows as $$.
function runAfter(home, before, args) {
  return spawnSync("/bin/sh", ["-c", `${before}\nexec "$0" "$@"`, process.execPath, CLI, ...args], { encoding: "utf8", env: ENV(home) });
}
async function until(check, what) {
  for (const started = Date.now(); !check();) {
    assert.ok(Date.now() - started < 30000, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const onMacOnly = process.platform === "win32" ? { skip: "the stand-in sign-in program is a shell script" } : {};

test("signing in from the command line leaves the running gateway's backend configuration as it is", (t) => {
  const { home, live, liveFile, left } = signInHome(t);
  const login = run(home, ["login", "claude"]);
  if (process.platform !== "win32") assert.equal(login.status, 0, login.stderr);
  const after = require("yaml").parse(fs.readFileSync(liveFile, "utf8"));
  assert.equal(after.management["secret-key"], "k".repeat(64), "the sign-in removed the Management API key the running gateway uses");
  assert.deepEqual((after["api-keys"]?.["openai-compatibility"] || []).map((group) => group.name), ["deepseek", "litellm"], "the sign-in removed the custom endpoint");
  assert.equal(fs.readFileSync(liveFile, "utf8"), live);
  assert.deepEqual(left(), [], "the sign-in's own configuration was left behind");
});

test("the sign-in program gets a configuration of its own, private to this account and without any API key", onMacOnly, (t) => {
  const { home, seen, liveFile, ownOf } = signInHome(t);
  const login = run(home, ["login", "claude"]);
  assert.equal(login.status, 0, login.stderr);
  assert.match(login.stdout, /Signed in\./);
  // The file is this sign-in's: its name carries the process ID of the command.
  const own = ownOf(login.pid);
  assert.deepEqual(fs.readFileSync(path.join(seen, "started-with"), "utf8").trim().split("\n"), ["-config", own, "-claude-login"]);
  assert.notEqual(own, liveFile);
  const given = fs.readFileSync(path.join(seen, "given-config.yaml"), "utf8");
  assert.ok(!given.includes(PROVIDER_KEY) && !given.includes(CUSTOM_KEY), "the sign-in was given an API key");
  const config = require("yaml").parse(given);
  assert.equal(config["api-keys"], undefined);
  assert.equal(config.management["secret-key"], "");
  // What a sign-in needs: where to save it, and the backend's address.
  assert.equal(config.oauth["auth-dir"], path.join(home, "auth"));
  assert.deepEqual(config.server, { host: "127.0.0.1", port: 65436 });
  assert.match(fs.readFileSync(path.join(seen, "given-listing"), "utf8"), /^-rw-------/);
  assert.equal(login.stdout.includes(PROVIDER_KEY) || login.stderr.includes(PROVIDER_KEY), false);
});

test("the sign-in's own configuration is removed however the sign-in ends", onMacOnly, (t) => {
  // The sign-in program fails.
  const failed = signInHome(t, 3);
  const failure = run(failed.home, ["login", "claude"]);
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Sign-in ended with exit code 3\./);
  assert.equal(fs.existsSync(path.join(failed.seen, "given-config.yaml")), true, "the sign-in program did not run");
  assert.deepEqual(failed.left(), [], "left behind after a failed sign-in");

  // The sign-in program is killed.
  const killed = signInHome(t, "killed");
  const cut = run(killed.home, ["login", "claude"]);
  assert.equal(cut.status, 1);
  assert.match(cut.stderr, /Sign-in ended with exit code 1\./);
  assert.equal(fs.existsSync(path.join(killed.seen, "given-config.yaml")), true, "the sign-in program did not run");
  assert.deepEqual(killed.left(), [], "left behind after a killed sign-in");

  // The command throws: the sign-in program cannot be run, or the provider is unknown.
  const broken = signInHome(t);
  fs.chmodSync(path.join(broken.seen, "cli-proxy-api"), 0o600);
  const refused = run(broken.home, ["login", "claude"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /EACCES/);
  assert.deepEqual(broken.left(), [], "left behind after a sign-in program that could not be run");
  const unknown = run(broken.home, ["login", "nobody"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown provider "nobody"/);
  assert.deepEqual(broken.left(), [], "left behind after an unknown provider");
  for (const { live, liveFile } of [failed, killed, broken]) assert.equal(fs.readFileSync(liveFile, "utf8"), live);
});

test("a link or a leftover file where the sign-in's configuration goes is replaced, never written through", onMacOnly, (t) => {
  const { home, seen, ownOf, left } = signInHome(t);
  const elsewhere = path.join(home, "someone-elses-file");
  fs.writeFileSync(elsewhere, "not to be touched\n");
  // A link is put where this very sign-in's configuration goes, just before it starts.
  const linked = runAfter(home, `ln -s "$DSHPROXY_HOME/someone-elses-file" "$DSHPROXY_HOME/login-config.$$.yaml"`, ["login", "claude"]);
  assert.equal(linked.status, 0, linked.stderr);
  assert.deepEqual(fs.readFileSync(path.join(seen, "started-with"), "utf8").trim().split("\n"), ["-config", ownOf(linked.pid), "-claude-login"]);
  assert.equal(fs.readFileSync(elsewhere, "utf8"), "not to be touched\n");
  assert.match(fs.readFileSync(path.join(seen, "given-listing"), "utf8"), /^-rw-------/);
  assert.deepEqual(left(), []);

  // A file a sign-in that was killed left there (a later process got its ID), readable by others.
  fs.rmSync(path.join(seen, "given-config.yaml"));
  const leftover = runAfter(home, `printf 'left over\\n' > "$DSHPROXY_HOME/login-config.$$.yaml" && chmod 644 "$DSHPROXY_HOME/login-config.$$.yaml"`, ["login", "claude"]);
  assert.equal(leftover.status, 0, leftover.stderr);
  assert.deepEqual(fs.readFileSync(path.join(seen, "started-with"), "utf8").trim().split("\n"), ["-config", ownOf(leftover.pid), "-claude-login"]);
  assert.match(fs.readFileSync(path.join(seen, "given-listing"), "utf8"), /^-rw-------/);
  assert.match(fs.readFileSync(path.join(seen, "given-config.yaml"), "utf8"), /auth-dir/);
  assert.deepEqual(left(), []);
});

// Two sign-ins at the same moment, as from two terminals. The stand-in sign-in
// program of the first waits until the test lets it go on (for half a minute
// at most, so it can never be left running); the second ends at once.
test("two sign-ins at the same time each have a configuration of their own: neither takes the other's away", onMacOnly, async (t) => {
  const { home, seen, ownOf, left } = signInHome(t);
  fs.writeFileSync(path.join(seen, "cli-proxy-api"), [
    "#!/bin/sh",
    "if mkdir ./first 2>/dev/null; then",
    "  printf '%s\\n' \"$2\" > ./first/config-path",
    "  tries=0",
    "  while [ ! -e ./go-on ] && [ $tries -lt 600 ]; do sleep 0.05; tries=$((tries + 1)); done",
    "  cp \"$2\" ./first/given-config.yaml || exit 7",
    "else",
    "  printf '%s\\n' \"$2\" > ./second-config-path",
    "  cp \"$2\" ./second-given-config.yaml || exit 8",
    "fi",
    "exit 0",
    ""
  ].join("\n"), { mode: 0o700 });
  const goOn = () => fs.writeFileSync(path.join(seen, "go-on"), "");

  const first = spawn(process.execPath, [CLI, "login", "claude"], { env: ENV(home), stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  for (const stream of [first.stdout, first.stderr]) stream.on("data", (chunk) => { said += chunk; });
  const firstEnded = new Promise((resolve) => first.once("close", resolve));
  try {
    const firstPath = path.join(seen, "first", "config-path");
    await until(() => fs.existsSync(firstPath) || first.exitCode !== null, "the first sign-in to be under way");
    assert.equal(first.exitCode, null, said);
    const firstConfig = fs.readFileSync(firstPath, "utf8").trim();

    // The second sign-in comes and goes while the first is still under way.
    const second = run(home, ["login", "claude"]);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(fs.existsSync(firstConfig), true, "the second sign-in removed the configuration the first is still using");
    const secondConfig = fs.readFileSync(path.join(seen, "second-config-path"), "utf8").trim();
    assert.deepEqual([firstConfig, secondConfig], [ownOf(first.pid), ownOf(second.pid)]);
    assert.match(fs.readFileSync(path.join(seen, "second-given-config.yaml"), "utf8"), /auth-dir/);
    assert.deepEqual(left(), [path.basename(firstConfig)], "the second sign-in left its configuration behind");

    goOn();
    assert.equal(await firstEnded, 0, said);
    assert.match(fs.readFileSync(path.join(seen, "first", "given-config.yaml"), "utf8"), /auth-dir/);
    assert.deepEqual(left(), []);
  } finally {
    // However the test ends, the first sign-in is not left waiting.
    goOn();
    await firstEnded;
  }
});

// A sign-in that was killed cannot remove its file (it holds no secret). The
// next sign-in clears such files away once they are a day old, and the file of
// earlier versions, which had one name for every sign-in. The process IDs
// here are ones no process has: odd, and above what macOS gives out.
test("a sign-in clears away the configurations of sign-ins long over, and leaves a recent one alone", (t) => {
  const { home, ownOf, left, old } = signInHome(t);
  const hoursAgo = (hours) => new Date(Date.now() - hours * 60 * 60 * 1000);
  const elsewhere = path.join(home, "someone-elses-file");
  fs.writeFileSync(elsewhere, "not to be touched\n");
  fs.writeFileSync(ownOf(9000001), "left two days ago\n");
  fs.utimesSync(ownOf(9000001), hoursAgo(48), hoursAgo(48));
  fs.writeFileSync(ownOf(9000003), "another sign-in, still under way\n");
  fs.utimesSync(ownOf(9000003), hoursAgo(23), hoursAgo(23));
  if (process.platform === "win32") fs.writeFileSync(old, "left by an earlier version\n");
  else {
    // Links are removed, never followed: one under the old name, and an old one under a sign-in's name.
    fs.symlinkSync(elsewhere, old);
    fs.symlinkSync(elsewhere, ownOf(9000005));
    fs.lutimesSync(ownOf(9000005), hoursAgo(48), hoursAgo(48));
  }
  const login = run(home, ["login", "claude"]);
  if (process.platform !== "win32") assert.equal(login.status, 0, login.stderr);
  assert.deepEqual(left(), ["login-config.9000003.yaml"]);
  assert.equal(fs.readFileSync(ownOf(9000003), "utf8"), "another sign-in, still under way\n");
  assert.equal(fs.readFileSync(elsewhere, "utf8"), "not to be touched\n");
});

test("an empty API key is refused and nothing is saved", (t) => {
  const home = tempHome(t);
  const set = run(home, ["key", "set", "deepseek"], "\n");
  assert.equal(set.status, 1);
  assert.match(set.stderr, /No API key was given/);
  assert.equal(fs.existsSync(path.join(home, "settings.json")), false);
});

test("an unknown API-key provider is refused", (t) => {
  const set = run(tempHome(t), ["key", "set", "nobody"], "sk-whatever\n");
  assert.equal(set.status, 1);
  assert.match(set.stderr, /Unknown provider "nobody"/);
});

test("a settings file that cannot be read stops the CLI with its name", (t) => {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, "settings.json"), "{broken");
  const status = run(home, ["status"]);
  assert.equal(status.status, 1);
  assert.match(status.stderr, /settings\.json/);
  assert.equal(fs.readFileSync(path.join(home, "settings.json"), "utf8"), "{broken");
});

test("routing presets can be listed and used from the command line", (t) => {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port: 65433, backendPort: 65434 }));
  const list = run(home, ["preset", "list"]);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /Max performance/);
  assert.match(list.stdout, /Cheap production/);
  assert.match(list.stdout, /\* balanced/);
  for (const lane of ["main:", "scout:", "builder:", "architect:", "reviewer:"]) assert.ok(list.stdout.includes(lane), `list misses ${lane}`);

  const use = run(home, ["preset", "use", "cheap"]);
  assert.equal(use.status, 0, use.stderr);
  const saved = JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8"));
  // Stored as earlier versions stored the cheap preset, read back as today's.
  assert.deepEqual(saved.lanes.reviewer, ["gemini-3.8-flash-high", "deepseek/deepseek-flash", "claude-haiku-5-5"]);
  assert.equal(saved.lanes.auto, undefined);
  assert.deepEqual(require("../src/settings").load(home).lanes, require("../src/presets").get("cheap").lanes);

  const status = JSON.parse(run(home, ["status", "--json"]).stdout);
  assert.deepEqual(status.routing.active, { name: "cheap", label: "Cheap production" });
  assert.equal(status.routing.presets.length, 3);

  const bad = run(home, ["preset", "use", "fastest"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Unknown routing preset "fastest"/);
});

test("the primary account of a provider can be chosen and taken back from the command line", (t) => {
  const home = tempHome(t);
  fs.mkdirSync(path.join(home, "auth"), { recursive: true });
  // Sign-in files as the backend writes them; the tokens are not real.
  fs.writeFileSync(path.join(home, "auth", "claude-old@example.com.json"), JSON.stringify({ type: "claude", email: "old@example.com", access_token: "not-a-real-token" }));
  fs.writeFileSync(path.join(home, "auth", "claude-new@example.com.json"), JSON.stringify({ type: "claude", email: "new@example.com", access_token: "not-a-real-token" }));
  const stored = () => JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")).primary;

  const chosen = run(home, ["accounts", "primary", "claude", "new@example.com"]);
  assert.equal(chosen.status, 0, chosen.stderr);
  assert.match(chosen.stdout, /new@example\.com is the primary Claude account/);
  assert.deepEqual(stored(), { claude: "claude-new@example.com.json" });

  const listed = run(home, ["accounts"]);
  assert.match(listed.stdout, /new@example\.com \(primary\)/);
  assert.doesNotMatch(listed.stdout, /old@example\.com \(primary\)/);
  assert.doesNotMatch(listed.stdout + chosen.stdout, /not-a-real-token/);

  const unknown = run(home, ["accounts", "primary", "claude", "nobody@example.com"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /No Claude account "nobody@example\.com"/);
  assert.deepEqual(stored(), { claude: "claude-new@example.com.json" });

  const cleared = run(home, ["accounts", "primary", "claude", "none"]);
  assert.equal(cleared.status, 0, cleared.stderr);
  assert.deepEqual(stored(), {});

  // The names `dshproxy login` accepts work here too.
  fs.writeFileSync(path.join(home, "auth", "codex-user@example.com.json"), JSON.stringify({ type: "codex", email: "user@example.com", access_token: "not-a-real-token" }));
  const alias = run(home, ["accounts", "primary", "chatgpt", "user@example.com"]);
  assert.equal(alias.status, 0, alias.stderr);
  assert.deepEqual(stored(), { codex: "codex-user@example.com.json" });
});
