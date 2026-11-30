// What "one atomic write layer" means, as two rules about the source tree
// (docs/work/0026-persistence/spec.md). They read the files under src/; they
// do not judge behaviour, which the other tests do.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "src");

function sources(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.(c|m)?js$/.test(entry.name) ? [full] : [];
  });
}
const relative = (file) => path.relative(path.join(SRC, ".."), file).split(path.sep).join("/");
// Comments may speak of renaming; only code counts.
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((line) => line.replace(/^\s*\/\/.*$/, ""));

// Rule A. Replacing a file by "write a temporary file, then rename it over the
// target" is done in one place, src/filelock.js. Every other rename under src/
// has to be one of these, which move something and replace no file's content:
//   src/settings.js              the data folder ~/.dshgate -> ~/.dshproxy, and its log
//   src/app.js                   the log's rotation to .old
//   src/backend/install.js       the downloaded binary inside its staging folder, and that folder to its place
//   src/self-update/desktop-host.js  the app bundle and node_modules swaps, and their way back
const MOVES = {
  "src/settings.js": 2,
  "src/app.js": 1,
  "src/backend/install.js": 2,
  "src/self-update/desktop-host.js": 4
};

test("a file is replaced by temporary-file-and-rename only in src/filelock.js", () => {
  const found = {};
  for (const file of sources()) {
    const name = relative(file);
    if (name === "src/filelock.js") continue;
    const lines = code(fs.readFileSync(file, "utf8"));
    const hits = lines.map((line, index) => (/\.rename(Sync)?\s*\(/.test(line) ? index + 1 : 0)).filter(Boolean);
    if (hits.length) found[name] = hits;
  }
  const problems = [];
  for (const [name, hits] of Object.entries(found)) {
    const allowed = MOVES[name] || 0;
    if (hits.length > allowed) problems.push(`${name}: ${hits.length} rename call(s) at line(s) ${hits.join(", ")}; ${allowed} allowed`);
  }
  assert.deepEqual(problems, [], "write through src/filelock.js instead");
});

// Rule B. No module under src/ requires itself through others, also not by a
// require() placed inside a function to get around the load order.
test("no require cycle under src/", () => {
  const graph = new Map();
  for (const file of sources()) {
    const text = code(fs.readFileSync(file, "utf8")).join("\n");
    const targets = [];
    for (const match of text.matchAll(/\brequire\(\s*(["'])(\.{1,2}\/[^"']+)\1\s*\)/g)) {
      const base = path.resolve(path.dirname(file), match[2]);
      const hit = [base, `${base}.js`, `${base}.cjs`, path.join(base, "index.js")].find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (hit && hit.startsWith(SRC + path.sep)) targets.push(hit);
    }
    graph.set(file, targets);
  }
  const cycles = [];
  const state = new Map();
  const walk = (file, trail) => {
    if (state.get(file) === "done") return;
    if (state.get(file) === "open") {
      cycles.push(trail.slice(trail.indexOf(file)).concat(file).map(relative).join(" -> "));
      return;
    }
    state.set(file, "open");
    for (const next of graph.get(file) || []) walk(next, trail.concat(file));
    state.set(file, "done");
  };
  for (const file of graph.keys()) walk(file, []);
  assert.deepEqual(cycles, []);
});

// On Windows the sources are checked out with CRLF line ends, and a comment
// line that ends in a carriage return is not recognised as one by code(). The
// rules below judge names, so a comment that speaks of renaming must not
// count: they read the source with the carriage returns taken out.
const plain = (text) => code(text.replace(/\r/g, ""));

// Rule A, tightened after review: the call can also be reached without a dot
// before it (`const { renameSync } = require("fs")`, `fs["renameSync"]`). So
// outside src/filelock.js and the files that hold the listed moves, the names
// themselves do not appear in code at all.
test("outside src/filelock.js and the listed moves, no source under src/ names rename or renameSync", () => {
  const named = [];
  for (const file of sources()) {
    const name = relative(file);
    if (name === "src/filelock.js" || MOVES[name]) continue;
    const lines = plain(fs.readFileSync(file, "utf8")).map((line) => line.replace(/\s\/\/ .*$/, ""));
    lines.forEach((line, index) => {
      if (/\brename(Sync)?\b/.test(line)) named.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(named, [], "write through src/filelock.js instead");
});

// In the files that hold the listed moves, each rename is one of those moves:
// the count is exact, so a move cannot be swapped for a file replace unnoticed
// without this list being changed in the same commit, where a reviewer sees it.
test("the files that move things hold exactly the listed number of renames", () => {
  const counts = {};
  for (const name of Object.keys(MOVES)) {
    const lines = plain(fs.readFileSync(path.join(SRC, "..", name), "utf8")).map((line) => line.replace(/\s\/\/ .*$/, ""));
    counts[name] = lines.filter((line) => /\brename(Sync)?\b/.test(line)).length;
  }
  assert.deepEqual(counts, MOVES);
});

// The programs under bin/ and the Harness plugin are outside src/. They replace
// no file today; if one ever has to, it does so through the layer as well.
test("nothing under bin/ or the plugin's lib/ names rename or renameSync", () => {
  const named = [];
  for (const folder of ["bin", "integrations/dsh-video/lib"]) {
    for (const file of sources(path.join(SRC, "..", folder))) {
      const lines = plain(fs.readFileSync(file, "utf8")).map((line) => line.replace(/\s\/\/ .*$/, ""));
      lines.forEach((line, index) => {
        if (/\brename(Sync)?\b/.test(line)) named.push(`${relative(file)}:${index + 1}`);
      });
    }
  }
  assert.deepEqual(named, []);
});
