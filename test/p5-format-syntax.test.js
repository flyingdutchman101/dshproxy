'use strict';
// The syntax-tree check of docs/work/0031-plugin-cleanup (F1): a file that is
// only reformatted parses to the same tree as at a git revision; a file with
// one token changed does not, and the script names it. The revision is a
// commit in a throwaway repository, never this checkout's HEAD.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-same-syntax.js');
const node = (args, cwd) => spawnSync(process.execPath, ['--expose-internals', ...args], { cwd, encoding: 'utf8' });

test('the script tells a reformatted file from a changed one', (t) => {
  // Node's own parser is reachable only through --expose-internals; a Node
  // that refuses it cannot run the check, so there is nothing to test here.
  if (node(['-e', "require('internal/deps/acorn/acorn/dist/acorn')"]).status !== 0) return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p5-format-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.js'), "'use strict';\nconst f=(x)=>{if(x)return x+1;return 'no'};module.exports={f};\n");
  git('add', 'a.js');
  git('commit', '-q', '-m', 'fixture');

  fs.writeFileSync(path.join(dir, 'a.js'), "'use strict';\nconst f = (x) => {\n  if (x) return x + 1;\n  return \"no\";\n};\nmodule.exports = { f };\n");
  const same = node([SCRIPT, 'HEAD', 'a.js'], dir);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /same: a\.js/);

  fs.writeFileSync(path.join(dir, 'a.js'), "'use strict';\nconst f = (x) => {\n  if (x) return x + 2;\n  return \"no\";\n};\nmodule.exports = { f };\n");
  const different = node([SCRIPT, 'HEAD', 'a.js'], dir);
  assert.equal(different.status, 1);
  assert.match(different.stderr, /different: a\.js/);
});
