// R3 fix round 1, F5: one route whose catalog entries bill in two units must
// not break `status --json` (display.build() calls routeInfo()). Such a route's
// unit is "unknown"; every other route keeps its own.
const test = require("node:test");
const assert = require("node:assert/strict");

const video = require("../src/video/catalog");

test("a route whose entries mix units is billed in unknown units, and the rest are unchanged", () => {
  const list = video.entries();
  const route = list.find((entry) => entry.unit === "USD").route;
  const mixed = list.map((entry, index) => (entry.route === route && index === list.findIndex((e) => e.route === route))
    ? { ...entry, unit: "plan_credits" }
    : entry);

  let info;
  assert.doesNotThrow(() => { info = video.routeInfo(mixed); });
  assert.deepEqual(info[route], { label: video.routeInfo()[route].label, unit: "unknown" });
  for (const [other, value] of Object.entries(video.routeInfo())) {
    if (other !== route) assert.deepEqual(info[other], value);
  }
});

test("with no list given, routeInfo answers from the catalog as before", () => {
  assert.deepEqual(video.routeInfo(), video.routeInfo(video.entries()));
});
