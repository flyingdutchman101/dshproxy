// The CLI's side of the running gateway's control interface: the control
// token it wrote when it started, a look at its status address, and the
// calls to its control routes.
const fs = require("fs");
const http = require("http");
const { STATUS_PATH } = require("../gateway/server");
const { PREFIX: CONTROL_PREFIX } = require("../control");

// When the connection that carries the gateway's answer is lost, the command
// looks at the gateway itself for this long, at these intervals.
const LOST_ANSWER_MS = 3000;
const LOST_ANSWER_PAUSE_MS = 150;

// One look at the gateway's address: "running" when its status is answered,
// "closed" when nothing listens there, "unclear" for anything else: no answer
// within `waitMs`, or one that is not a gateway's status. A gateway that is
// busy can be slow to answer, so "unclear" is never taken for "closed".
function lookAt(origin, waitMs = 1000) {
  return new Promise((resolve) => {
    const request = http.get(`${origin}${STATUS_PATH}`, { agent: false, timeout: waitMs }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        let status = null;
        try {
          status = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          // not a gateway's status
        }
        resolve(response.statusCode === 200 && status !== null && typeof status === "object" ? "running" : "unclear");
      });
      response.on("error", () => resolve("unclear"));
      response.on("close", () => resolve("unclear"));
    });
    request.on("timeout", () => request.destroy());
    request.on("error", (error) => resolve(error.code === "ECONNREFUSED" ? "closed" : "unclear"));
  });
}

// What became of a gateway whose answer to the stop call was lost with its
// connection. A gateway that stops closes its port and removes its control
// token before it answers, so both gone means "stopped"; one that answers its
// status is "running". Looks for a few seconds, because a gateway can be in
// the middle of stopping, and says "unknown" when neither shows by then.
async function afterLostAnswer(origin, tokenFile) {
  const deadline = Date.now() + LOST_ANSWER_MS;
  for (;;) {
    const seen = await lookAt(origin);
    if (seen === "running") return "running";
    if (seen === "closed" && !fs.existsSync(tokenFile)) return "stopped";
    if (Date.now() >= deadline) return "unknown";
    await new Promise((resolve) => setTimeout(resolve, LOST_ANSWER_PAUSE_MS));
  }
}

// The control token the gateway wrote to its file when it started, or null
// when the file is missing or does not hold one.
function controlToken(tokenFile) {
  try {
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    return /^[0-9a-f]{64}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

// Asks the running gateway, over its control interface, to stop at a moment
// with nothing in flight. Resolves { status, text } of its answer, and rejects
// with the code ANSWER_LOST when the connection is lost before the whole
// answer has arrived. The token goes into the request header and nowhere else.
//
// The connection is not kept for another request (`agent: false`), so it is
// closed from this side once the answer has been read. A gateway that has
// stopped waits for that before its process ends, and so never ends while its
// answer is still on the way.
function askToStop(origin, token, waitSeconds) {
  const body = JSON.stringify({ waitSeconds });
  return new Promise((resolve, reject) => {
    const lost = () => reject(Object.assign(new Error("The connection to the gateway was lost before it answered."), { code: "ANSWER_LOST" }));
    const request = http.request(`${origin}${CONTROL_PREFIX}stop`, { method: "POST", agent: false, headers: { "x-dshproxy-token": token, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size <= 64 * 1024) chunks.push(chunk);
      });
      response.on("end", () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", lost);
      response.on("close", lost);
    });
    request.on("error", lost);
    // The gateway answers within the wait, plus the time its backend takes to exit.
    request.setTimeout((waitSeconds + 60) * 1000, () => request.destroy());
    request.end(body);
  });
}

// One call to the running gateway's control interface. Resolves the JSON it
// answers; rejects with one sentence for anything else. The token goes into
// the request header and nowhere else.
function askGateway(origin, token, name, timeoutMs, { method = "POST", body = {} } = {}) {
  const payload = method === "GET" ? null : JSON.stringify(body ?? {});
  const headers = { "x-dshproxy-token": token };
  if (payload !== null) {
    headers["content-type"] = "application/json";
    headers["content-length"] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const request = http.request(`${origin}${CONTROL_PREFIX}${name}`, { method, agent: false, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        let value = null;
        try {
          value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          // reported below
        }
        if (response.statusCode === 401) reject(new Error("The running gateway did not accept the control token; it may use another data folder. Nothing was changed."));
        else if (response.statusCode === 404) reject(new Error("The running gateway is an older DSHProxy that cannot do this. Nothing was changed."));
        else if (response.statusCode !== 200 || value === null || typeof value !== "object") reject(new Error(`The running gateway refused: ${value?.error || `HTTP ${response.statusCode}`}`));
        else resolve(value);
      });
      response.on("error", () => reject(new Error("The connection to the gateway was lost before it answered.")));
    });
    request.on("error", (error) => reject(new Error(`The gateway could not be reached (${error.code || error.message}).`)));
    request.setTimeout(timeoutMs, () => request.destroy(new Error("no answer in time")));
    if (payload !== null) request.end(payload);
    else request.end();
  });
}

module.exports = { lookAt, afterLostAnswer, controlToken, askToStop, askGateway };
