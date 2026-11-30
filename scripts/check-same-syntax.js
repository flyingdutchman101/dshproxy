// Shows that reformatting changed no syntax tree: each file is parsed at a git
// revision and in the working tree with Node's own parser, positions and the
// raw spelling of literals are dropped, and the two trees are compared.
//
//   node --expose-internals scripts/check-same-syntax.js <revision> <file>...
//
// Paths are relative to the current directory. Exits 0 when every tree is the
// same, 1 naming the first file whose tree differs, 2 on a usage error.
const fs = require("fs");
const { execFileSync } = require("child_process");

// `raw` is dropped on plain literals only: a tagged template receives the raw
// text of its parts at run time, so there it is compared.
const IGNORED = new Set(["start", "end", "loc", "range"]);

function loadParser() {
  try {
    return require("internal/deps/acorn/acorn/dist/acorn");
  } catch {
    console.error("Run with node --expose-internals: Node's own parser is needed.");
    process.exit(2);
  }
}

function tree(acorn, text, sourceType) {
  return JSON.stringify(acorn.parse(text, { ecmaVersion: "latest", sourceType }), function (key, value) {
    // `this` is the object that holds `key` (a plain function, not an arrow).
    if (IGNORED.has(key)) return undefined;
    if (key === "raw" && this && this.type === "Literal") return undefined;
    if (typeof value === "bigint") return `${value}n`;
    if (value instanceof RegExp) return String(value);
    return value;
  });
}

function main(argv) {
  const [revision, ...paths] = argv;
  if (!revision || !paths.length) {
    console.error("Usage: node --expose-internals scripts/check-same-syntax.js <revision> <file>...");
    return 2;
  }
  const acorn = loadParser();
  for (const file of paths) {
    const sourceType = file.endsWith(".mjs") ? "module" : "script";
    const before = execFileSync("git", ["show", `${revision}:./${file}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const after = fs.readFileSync(file, "utf8");
    if (tree(acorn, before, sourceType) !== tree(acorn, after, sourceType)) {
      console.error(`different: ${file}`);
      return 1;
    }
    console.log(`same: ${file}`);
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
