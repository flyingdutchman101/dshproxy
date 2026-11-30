// Writes the display-contract fixtures the Node, Swift and C# tests read:
//
//   test/fixtures/display-contract.json           what Node produces today
//   test/fixtures/display-contract-tolerant.json  the same, with additions a newer
//                                                 Node could make: an unknown field
//                                                 at each level, an unknown reason code
//
// Run `node scripts/display-contract.js` after an intended change to the
// contract; test/p3-contract-fixture.test.js fails until the files match.
// Nothing here reads or writes the real data folder or asks a running gateway:
// the commands run in a throwaway folder, and `display` is built directly
// (test/p3-contract-fixture.test.js checks that `status --json` sends the same).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const CLI = path.join(ROOT, "bin", "dshproxy.js");
const FIXTURE = path.join(ROOT, "test", "fixtures", "display-contract.json");
const TOLERANT = path.join(ROOT, "test", "fixtures", "display-contract-tolerant.json");

function command(home, args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, DSHPROXY_HOME: home, DSH_HOME: path.join(home, "no-deepseek-harness") }
  });
  if (result.status !== 0) throw new Error(`dshproxy ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return JSON.parse(result.stdout);
}

// { display, videoSettings, voiceList } for an empty data folder.
async function produce() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-display-contract-"));
  try {
    return {
      display: require("../src/display").build(),
      videoSettings: command(home, ["video", "settings"]),
      voiceList: command(home, ["voice", "list"])
    };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// The contract as a later Node might send it. A table keyed by code gets no new
// key, except the reasons, which get one code no app knows; every record gets
// one field no app knows.
function tolerant(contract) {
  const copy = JSON.parse(JSON.stringify(contract));
  const extra = (object) => Object.assign(object, { addedLater: "a field this reader does not know" });
  extra(copy);
  extra(copy.display);
  copy.display.reasons["a reason added later"] = "Hidden: a reason this reader does not know";
  extra(copy.display.services.claude);
  extra(copy.display.limits);
  extra(copy.display.apiCatalog);
  extra(copy.display.apiCatalog.publishers);
  extra(copy.display.video);
  extra(copy.display.video.routeInfo.krea);
  extra(copy.display.video.models["wan-3.0"]);
  extra(copy.videoSettings);
  extra(copy.videoSettings.models[0]);
  extra(copy.voiceList);
  extra(copy.voiceList.models[0]);
  return copy;
}

const text = (value) => `${JSON.stringify(value, null, 2)}\n`;

async function write() {
  const contract = await produce();
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  fs.writeFileSync(FIXTURE, text(contract));
  fs.writeFileSync(TOLERANT, text(tolerant(contract)));
  return [FIXTURE, TOLERANT];
}

if (require.main === module) {
  write().then(
    (files) => console.log(files.map((file) => path.relative(ROOT, file)).join("\n")),
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    }
  );
}

module.exports = { produce, tolerant, write };
