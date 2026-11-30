// How often a DeepSeek Harness profile is read (docs/work/0026-persistence,
// defect D3). verify() read each profile three times, so a profile that could
// not be read was reported three times with the same sentence; an automatic
// sync read each applied profile three times before it wrote it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const profile = require("../src/dsh/profile");

const ORIGIN = "http://127.0.0.1:8417";
const LANES = { main: ["gemini-4-carbon-high"] };

const model = (id, api) => ({ id, name: id, api, contextWindow: 200000, maxTokens: 64000, efforts: ["low", "high"] });
const MODELS = [model("lane-main", "lanes"), model("claude-fable-5-2", "claude"), model("gpt-6-astra", "openai"), model("gemini-4-carbon-high", "compat")];
const OFFERED = MODELS.map((entry) => ({ id: entry.id, api: entry.api }));

function tempHome(t, names = ["desktop"]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p1-profile-"));
  for (const name of names) fs.mkdirSync(path.join(home, "profiles", name), { recursive: true });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

const patchPath = (home, name = "desktop") => path.join(home, "profiles", name, "cordis.patch.yml");
const verify = (home) => profile.verify({ origin: ORIGIN, lanes: LANES, models: OFFERED, home });
const problemsOf = (report, name) => report.profiles.find((item) => item.profile === name).problems;

// Counts the reads of each profile's file while `work` runs. The reads
// themselves are the real ones: nothing is stood in for.
function countingReads(t, home, names, work) {
  const spy = t.mock.method(fs, "readFileSync");
  try {
    work();
  } finally {
    spy.mock.restore();
  }
  const read = spy.mock.calls.map((call) => path.resolve(String(call.arguments[0])));
  return Object.fromEntries(names.map((name) => [name, read.filter((file) => file === path.resolve(patchPath(home, name))).length]));
}

const UNREADABLE = [
  {
    what: "has YAML errors",
    make: (file) => fs.writeFileSync(file, "- id: llm-pi-ai\n  config: [unclosed\n"),
    expected: /^web\/cordis\.patch\.yml has YAML errors \(.+\); left unchanged\.$/s
  },
  {
    what: "is not a list of entries",
    make: (file) => fs.writeFileSync(file, "providers:\n  some: thing\n"),
    expected: /^web\/cordis\.patch\.yml is not a list of patch entries; left unchanged\.$/
  },
  // What the system says about a folder differs between systems; that it is
  // said once does not.
  { what: "cannot be opened as a file", make: (file) => fs.mkdirSync(file), expected: /\S/ }
];
for (const { what, make, expected } of UNREADABLE) {
  test(`verify reports a profile that ${what} once, and the profile beside it as it is`, (t) => {
    const home = tempHome(t, ["desktop", "web"]);
    profile.apply(MODELS, ORIGIN, home, { lanes: LANES, only: ["desktop"] });
    make(patchPath(home, "web"));
    const report = verify(home);
    assert.equal(report.ok, false);
    const problems = problemsOf(report, "web");
    assert.equal(problems.length, 1, `reported ${problems.length} times: ${JSON.stringify(problems)}`);
    assert.match(problems[0], expected);
    assert.deepEqual(problemsOf(report, "desktop"), []);
  });
}

test("verify reads each profile once", (t) => {
  const home = tempHome(t, ["desktop", "web"]);
  profile.apply(MODELS, ORIGIN, home, { lanes: LANES });
  let report;
  const reads = countingReads(t, home, ["desktop", "web"], () => {
    report = verify(home);
  });
  assert.deepEqual(reads, { desktop: 1, web: 1 });
  assert.equal(report.ok, true);
  assert.deepEqual(report.profiles.map((item) => item.problems), [[], []]);
});

// One read finds every problem the three reads found: the routes, the default
// model, and what tools name.
test("verify still reports every kind of problem from its one read", (t) => {
  const home = tempHome(t);
  profile.apply(MODELS, ORIGIN, home, { lanes: LANES });
  const file = patchPath(home);
  const text = fs.readFileSync(file, "utf8")
    .replace(`baseURL: ${ORIGIN}\n`, "baseURL: http://127.0.0.1:9999\n")
    .replace(/(- id: agent-default-model[\s\S]*?model: )lane-[a-z-]+/, "$1lane-nowhere");
  fs.writeFileSync(file, `${text}- id: tool-reviewer\n  config:\n    agentOptions:\n      provider: dshproxy-compat\n      model: gemini-9-gone\n- id: tool-clips\n  config:\n    agentOptions:\n      provider: dshproxy-video\n      model: seedance\n`);
  let report;
  const reads = countingReads(t, home, ["desktop"], () => {
    report = verify(home);
  });
  assert.deepEqual(reads, { desktop: 1 });
  assert.deepEqual(report.profiles[0].problems, [
    "dshproxy-lanes.baseURL is http://127.0.0.1:9999, expected http://127.0.0.1:8417",
    "agent-default-model names model lane-nowhere, which is not offered",
    "tool-reviewer names dshproxy-compat/gemini-9-gone, which this profile does not define (the tool would fail)",
    "tool-clips at config.agentOptions names dshproxy-video/seedance: the paid video route must not be selectable for agents. Remove it there."
  ]);
});

// The gateway's own sync. A profile is read once to decide, with every other
// profile and before anything is written, and once more just before its own
// write, so that what is written is built on the file as it is then.
test("an automatic sync reads a profile once to decide and once to write it", (t) => {
  const home = tempHome(t, ["desktop", "web"]);
  profile.apply(MODELS, ORIGIN, home, { lanes: LANES, only: ["desktop"] });
  const untouched = "- id: ui-chat\n  config:\n    transcriptView: standard\n";
  fs.writeFileSync(patchPath(home, "web"), untouched);
  let result;
  const reads = countingReads(t, home, ["desktop", "web"], () => {
    result = profile.apply([...MODELS, model("claude-opus-5", "claude")], ORIGIN, home, { lanes: LANES, onlyApplied: true });
  });
  assert.deepEqual(reads, { desktop: 2, web: 1 });
  assert.deepEqual(result.profiles.map((item) => [item.profile, item.changed]), [["desktop", true]]);
  assert.match(fs.readFileSync(patchPath(home), "utf8"), /- id: claude-opus-5\n/);
  assert.equal(fs.readFileSync(patchPath(home, "web"), "utf8"), untouched);
});
