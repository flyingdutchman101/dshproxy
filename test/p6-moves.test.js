// The move check of the desktop split (scripts/check-csharp-moves.js,
// docs/work/0032-desktop-split/spec.md R2) on a tiny fixture: moving whole
// members and types passes; a lost member, a changed token or a changed using
// block does not.
const test = require("node:test");
const assert = require("node:assert/strict");
const { cut, compare } = require("../scripts/check-csharp-moves.js");

const USINGS = "using System;\nusing System.Windows.Forms;\n";
const BEFORE = {
  "DSHProxyApp.cs": `// The app.
${USINGS}
namespace DSHProxy
{
    internal static class Json
    {
        public static string Brace = "{";
        public static char Close = '}';
        public static string Path = @"C:\\dir\\"" { ";
    }

    internal sealed partial class MainForm : Form
    {
        private readonly Label title = new Label { Text = "}" };

        // ---------- status ----------

        // Shows the status.
        private void ShowStatus()
        {
            // a } in a comment
            title.Text = "ok";
        }

        private void Quit()
        {
            Close();
        }
    }

    // Asks for a key.
    internal static class KeyDialog
    {
        public static string Ask() { return @"""{"""; }
    }
}
`,
};

const AFTER = {
  "DSHProxyApp.cs": `// The app.
${USINGS}
namespace DSHProxy
{
    internal static class Json
    {
        public static string Brace = "{";
        public static char Close = '}';
        public static string Path = @"C:\\dir\\"" { ";
    }
}
`,
  "MainForm.cs": `${USINGS}
namespace DSHProxy
{
    internal sealed partial class MainForm : Form
    {
        private readonly Label title = new Label { Text = "}" };

        private void Quit()
        {
            Close();
        }
    }
}
`,
  "MainForm.Status.cs": `${USINGS}
namespace DSHProxy
{
    internal sealed partial class MainForm
    {
        // ---------- status ----------

        // Shows the status.
        private void ShowStatus()
        {
            // a } in a comment
            title.Text = "ok";
        }
    }
}
`,
  "Dialogs.cs": `${USINGS}
namespace DSHProxy
{
    // Asks for a key.
    internal static class KeyDialog
    {
        public static string Ask() { return @"""{"""; }
    }
}
`,
};

test("braces in strings, verbatim strings, chars and comments do not cut a chunk", () => {
  const parts = cut(BEFORE["DSHProxyApp.cs"], "DSHProxyApp.cs");
  assert.equal(parts.namespace, "namespace DSHProxy");
  assert.equal(parts.usings, "using System;\nusing System.Windows.Forms;");
  assert.deepEqual(parts.chunks.map((chunk) => chunk.text.split("\n").find((line) => line.trim() && !/^\s*\/\//.test(line)) || chunk.text), [
    "// The app.",
    "    internal static class Json",
    "        private readonly Label title = new Label { Text = \"}\" };",
    "        // ---------- status ----------",
    "        private void ShowStatus()",
    "        private void Quit()",
    "    internal static class KeyDialog",
  ]);
  assert.match(parts.chunks[4].text, /^        \/\/ Shows the status\.\n/, "a member carries the comment directly above it");
  assert.match(parts.chunks[6].text, /^    \/\/ Asks for a key\.\n/);
});

test("moving whole members and types into new files is only a move", () => {
  assert.deepEqual(compare(BEFORE, AFTER), []);
  // Line endings and spaces at line ends do not count.
  const crlf = Object.fromEntries(Object.entries(AFTER).map(([name, text]) => [name, text.replace(/\n/g, "  \r\n")]));
  assert.deepEqual(compare(BEFORE, crlf), []);
});

test("a lost member is reported", () => {
  const lost = { ...AFTER, "MainForm.cs": AFTER["MainForm.cs"].replace("\n        private void Quit()\n        {\n            Close();\n        }\n", "") };
  assert.notEqual(lost["MainForm.cs"], AFTER["MainForm.cs"]);
  assert.deepEqual(compare(BEFORE, lost), ["only before: DSHProxyApp.cs:27: private void Quit()"]);
});

test("a changed token is reported on both sides", () => {
  const changed = { ...AFTER, "MainForm.Status.cs": AFTER["MainForm.Status.cs"].replace('title.Text = "ok";', 'title.Text = "OK";') };
  assert.deepEqual(compare(BEFORE, changed), [
    "only before: DSHProxyApp.cs:20: private void ShowStatus()",
    "only after: MainForm.Status.cs:10: private void ShowStatus()",
  ]);
});

test("a changed comment above a moved type is reported", () => {
  const changed = { ...AFTER, "Dialogs.cs": AFTER["Dialogs.cs"].replace("// Asks for a key.", "// Asks for the key.") };
  assert.equal(compare(BEFORE, changed).length, 2);
});

test("a new file must start with the using block of DSHProxyApp.cs", () => {
  const changed = { ...AFTER, "Dialogs.cs": AFTER["Dialogs.cs"].replace("using System.Windows.Forms;\n", "") };
  assert.deepEqual(compare(BEFORE, changed), ["Dialogs.cs: using block differs from DSHProxyApp.cs before"]);
});

test("MainForm keeps its base class on one declaration", () => {
  const changed = { ...AFTER, "MainForm.cs": AFTER["MainForm.cs"].replace("MainForm : Form", "MainForm") };
  assert.deepEqual(compare(BEFORE, changed), ["only before: DSHProxyApp.cs:14: internal sealed partial class MainForm : Form"]);
});
