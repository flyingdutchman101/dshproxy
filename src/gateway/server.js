const { carriesImage } = require("./content");
const http = require("http");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { prepareBody } = require("./request");
const { needsBody } = require("./failover");
const { replaceFileAsync } = require("../filelock");

// The HTTP server DeepSeek Harness talks to. It forwards everything to
// CLIProxyAPI and adds one thing: a request for a lane is tried on each rung
// of the lane's ladder until one serves it.

const HOP_BY_HOP = ["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer"];
const STATUS_PATH = "/dshproxy/status";
// Error replies are small. Anything larger is passed on without being judged.
const MAX_JUDGED_BYTES = 64 * 1024;
const MAX_JUDGED_TEXT = 1024 * 1024;
// Requests carry whole conversations with images, so the limit is generous.
const MAX_BODY_BYTES = 256 * 1024 * 1024;

const DECODERS = {
  gzip: zlib.gunzipSync,
  "x-gzip": zlib.gunzipSync,
  deflate: zlib.inflateSync,
  br: zlib.brotliDecompressSync,
  zstd: zlib.zstdDecompressSync
};

function withoutHopByHop(headers) {
  const kept = { ...headers };
  for (const name of HOP_BY_HOP) delete kept[name];
  return kept;
}

function sendJson(res, status, value) {
  if (res.destroyed) return;
  const text = JSON.stringify(value);
  if (!res.headersSent) res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

// Reads a whole response of at most MAX_JUDGED_BYTES. Resolves to null (and
// leaves the stream paused with what was read in `chunks`) when it is larger.
function readSmall(stream, chunks) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const onData = (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= MAX_JUDGED_BYTES) return;
      stream.pause();
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      resolve(null);
    };
    const onEnd = () => resolve(Buffer.concat(chunks));
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", reject);
  });
}

// Text of an error reply, or undefined when it cannot be decoded. The client
// still receives the original bytes.
function decodedText(buffer, encoding) {
  if (!encoding) return buffer.toString("utf8");
  const decode = DECODERS[String(encoding).trim().toLowerCase()];
  if (!decode) return undefined;
  try {
    return decode(buffer, { maxOutputLength: MAX_JUDGED_TEXT }).toString("utf8");
  } catch {
    return undefined;
  }
}

// `resolve(modelId)` returns { lane, ladder }: the lane name (or null) and the
// models to try in order. `describe(model)` returns { efforts, upstream } for
// a model the catalog knows, or {} otherwise. `sessions` keeps a conversation
// on the rung that served it.
// `control(req, res)` handles the app's control calls and returns true when it
// took the request.
// A compact description of a model request: enough to tell a normal turn from a
// pathological one (huge images, absurd token budgets, unexpected shape).
// `text` is the body as text: the caller has it already, and a body can be
// hundreds of megabytes, so it is not decoded again here.
function describeRequest(parsed, raw, text) {
  let images = 0;
  let imageBytes = 0;
  // Only the payload of a data URL is image data. Whatever follows it in the
  // request (the rest of the conversation) is not.
  for (const match of text.matchAll(/data:[^;,]{1,40};base64,([A-Za-z0-9+/=]*)/g)) {
    images += 1;
    imageBytes += match[1].length;
  }
  const messages = Array.isArray(parsed?.messages) ? parsed.messages.length : 0;
  const tools = Array.isArray(parsed?.tools) ? parsed.tools.length : 0;
  const system = typeof parsed?.system === "string" ? parsed.system.length : 0;
  const maxTokens = parsed?.max_tokens ?? parsed?.max_completion_tokens ?? null;
  return `bytes=${raw.length} messages=${messages} tools=${tools} images=${images} imageMB=${(imageBytes / 1048576).toFixed(1)} systemChars=${system} maxTokens=${maxTokens} stream=${Boolean(parsed?.stream)}`;
}
// The request's structure without its text: which keys the harness sends, the
// role/type mix of the conversation and the tool names. Enough to spot an
// unexpected shape without storing the conversation itself.
function describeShape(parsed) {
  const shape = {
    keys: parsed && typeof parsed === "object" ? Object.keys(parsed) : [],
    roles: {},
    parts: {},
    tools: Array.isArray(parsed?.tools) ? parsed.tools.map((tool) => tool?.function?.name || tool?.name || tool?.type || "?").slice(0, 40) : [],
    toolCalls: 0,
    toolResults: 0
  };
  for (const message of Array.isArray(parsed?.messages) ? parsed.messages : []) {
    const role = message?.role || "?";
    shape.roles[role] = (shape.roles[role] || 0) + 1;
    const content = Array.isArray(message?.content) ? message.content : [];
    for (const part of content) {
      const type = part?.type || "text";
      shape.parts[type] = (shape.parts[type] || 0) + 1;
    }
    if (Array.isArray(message?.tool_calls)) shape.toolCalls += message.tool_calls.length;
    if (role === "tool") shape.toolResults += 1;
  }
  return shape;
}
// A model the usage report shows as used up is asked again after this long at
// most, so a limit that was raised or reset early is noticed.
const QUOTA_RECHECK_MS = 60 * 60 * 1000;

// `quotaReset(model)` resolves to the time (ms) the provider's usage report
// says the model's quota returns, or null when it is not used up or unknown.
// `spreads(lane, model)` is true for the rungs of a lane that share its load:
// a new conversation starts on the least busy of them instead of always on the
// first, so parallel workers (a swarm) do not all queue on one model. Rungs it
// is false for keep their place in the ladder, so billed backups stay last.
function createGateway({ upstream, resolve, describe = () => ({}), failover, sessions = null, log = () => {}, status = () => ({}), control = null, supportsImages = null, accountOf = () => null, retryDelays = [2000, 5000, 12000, 20000], quotaReset = null, quotaLookupMs = 4000, quotaLeft = null, lowQuotaPercent = 10, proactiveLowPercent = 5, firstByteTimeoutMs = 0, maxBodyBytes = MAX_BODY_BYTES, spreads = () => false }) {
  // Requests each model, and each account, is answering right now. Models of
  // one account share its rate limit, so the account counts first.
  const busy = new Map();
  const lastServed = new Map();
  const recent = [];
  const MAX_RECENT = 50;
  const recordRecent = (entry) => {
    recent.unshift(entry);
    if (recent.length > MAX_RECENT) recent.length = MAX_RECENT;
  };
  const resolveTtftMs = () => {
    const value = typeof firstByteTimeoutMs === "function" ? firstByteTimeoutMs() : firstByteTimeoutMs;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  };
  const bump = (key, by) => {
    const left = (busy.get(key) || 0) + by;
    if (left > 0) busy.set(key, left);
    else busy.delete(key);
  };
  const accountKey = (model) => {
    const account = accountOf(model);
    return account ? `account:${account}` : null;
  };
  const hold = (model) => {
    const keys = [`model:${model}`, accountKey(model)].filter(Boolean);
    for (const key of keys) bump(key, 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      for (const key of keys) bump(key, -1);
    };
  };
  const load = (model) => [busy.get(accountKey(model)) || 0, busy.get(`model:${model}`) || 0];
  const remaining = (model) => {
    if (!quotaLeft) return null;
    try {
      const value = quotaLeft(model);
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  };
  const spread = (lane, rungs) => {
    const shared = rungs.filter((model) => spreads(lane, model));
    if (shared.length < 2) return rungs;
    // A stable sort: avoid accounts below lowQuotaPercent first, then prefer
    // least busy account/model, then higher remaining quota headroom.
    const sorted = [...shared].sort((a, b) => {
      const qa = remaining(a);
      const qb = remaining(b);
      const lowA = qa !== null && qa < lowQuotaPercent ? 1 : 0;
      const lowB = qb !== null && qb < lowQuotaPercent ? 1 : 0;
      if (lowA !== lowB) return lowA - lowB;
      const [accountA, modelA] = load(a);
      const [accountB, modelB] = load(b);
      if (accountA !== accountB) return accountA - accountB;
      if (modelA !== modelB) return modelA - modelB;
      if (qa !== null && qb !== null && qa !== qb) return qb - qa;
      return 0;
    });
    let next = 0;
    return rungs.map((model) => (spreads(lane, model) ? sorted[next++] : model));
  };
  // For new conversations on non-spread lanes, shift subscription rungs with
  // very low remaining quota (< proactiveLowPercent) behind healthy ones, while
  // keeping paid API rungs (quota unknown / null) in their original tail slot.
  const deprioritizeLowQuota = (rungs) => {
    if (!quotaLeft || rungs.length < 2) return rungs;
    const healthy = [];
    const low = [];
    const tail = [];
    for (const model of rungs) {
      const q = remaining(model);
      if (q === null) tail.push(model);
      else if (q < proactiveLowPercent) low.push(model);
      else healthy.push(model);
    }
    return healthy.length && low.length ? [...healthy, ...low, ...tail] : rungs;
  };
  // A 429 that carries no time may be a throttle that passes in a minute or a
  // weekly limit that is used up. The usage report tells them apart. Never
  // rejects, and gives up after `quotaLookupMs`.
  const usedUpUntil = (model) => {
    if (!quotaReset) return Promise.resolve(null);
    let timer;
    const tooSlow = new Promise((done) => {
      timer = setTimeout(done, quotaLookupMs, null);
    });
    const asked = Promise.resolve()
      .then(() => quotaReset(model))
      .then((reset) => (Number.isFinite(reset) && reset > Date.now() ? reset : null), () => null);
    return Promise.race([asked, tooSlow]).finally(() => clearTimeout(timer));
  };

  const forward = (req, headers, body, track, timeoutMs = 0) => new Promise((resolvePromise, reject) => {
    const out = http.request({
      host: upstream.host,
      port: upstream.port,
      method: req.method,
      path: req.url,
      headers: { ...headers, "content-length": String(body.length), host: `${upstream.host}:${upstream.port}` }
    }, (res) => {
      if (timeoutMs > 0) out.setTimeout(0);
      resolvePromise(res);
    });
    if (timeoutMs > 0) {
      out.setTimeout(timeoutMs, () => {
        const err = Object.assign(new Error(`upstream did not answer within ${timeoutMs}ms`), { code: "DSHPROXY_TTFT_TIMEOUT" });
        out.destroy(err);
      });
    }
    out.on("error", reject);
    track(out);
    out.end(body);
  });

  async function handle(req, res, raw) {
    const headers = withoutHopByHop(req.headers);

    // Stop the upstream work when the client goes away.
    let active = null;
    res.on("close", () => {
      if (active) active.destroy();
    });
    const track = (item) => {
      active = item;
    };
    // `read` holds the part of the reply that was already taken off the stream.
    const relay = (upstreamRes, extra = {}, read = null) => {
      active = upstreamRes;
      if (res.destroyed) {
        upstreamRes.destroy();
        return;
      }
      // A reply that breaks off part-way must end the client's request too;
      // otherwise the client waits for the rest forever.
      upstreamRes.on("error", () => res.destroy());
      upstreamRes.on("close", () => {
        if (!upstreamRes.complete && !res.writableEnded) res.destroy();
      });
      res.writeHead(upstreamRes.statusCode || 502, { ...withoutHopByHop(upstreamRes.headers), ...extra });
      if (read) for (const chunk of read) res.write(chunk);
      if (upstreamRes.readableEnded) res.end();
      else {
        upstreamRes.pipe(res);
        upstreamRes.resume();
      }
    };
    const unreachable = (error) => {
      log(`backend did not answer: ${error.message}`);
      sendJson(res, 502, { error: { type: "dshproxy_backend_unreachable", message: `DSHProxy could not reach its backend: ${error.message}` } });
    };

    let parsed = null;
    // One line per model request, so a failing turn can be traced without
    // guessing: what arrived, how big it was, and what came back.
    let trace = "";
    if (req.method === "POST" && raw.length) {
      const text = raw.toString("utf8");
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      if (typeof parsed?.model === "string") trace = describeRequest(parsed, raw, text);
    }

    // Not a model request: forward as-is.
    if (typeof parsed?.model !== "string") {
      try {
        relay(await forward(req, headers, raw, track));
      } catch (error) {
        if (!res.destroyed) unreachable(error);
      }
      return;
    }

    const route = resolve(parsed.model);
    const label = route.lane ? `lane ${route.lane}` : parsed.model;
    const startedAt = Date.now();
    const retries = [...retryDelays];
    const report = (code, model) => {
      log(`${label}: HTTP ${code} in ${Date.now() - startedAt}ms${model ? ` served=${model}` : ""} · ${trace}`);
      // The caller's own output budget: DeepSeek Harness clamps max_tokens to 1 when it believes
      // the conversation no longer fits the context window it was told, and every reply is then
      // cut after a few tokens. Name it once per request, so the cause is visible.
      const budget = parsed?.max_tokens ?? parsed?.max_completion_tokens ?? null;
      if (typeof budget === "number" && budget <= 8) {
        log(`${label}: the caller's output budget is exhausted (max_tokens=${budget}): the conversation no longer fits the context window it was told for this model. Type /compact in the chat or start a new session.`);
      }
    };
    // The temporary folder can be shared with other users. So the dump is
    // written to a new file of its own that only the owner can read, and then
    // moved to its name: a file or link someone left under that name is
    // replaced, never written through. Where the folder is shared and sticky
    // (/tmp), a file another user left under that name cannot be replaced:
    // the move fails and the dump is dropped. Nothing is written through that
    // file then either. The answer does not wait for the disk.
    const dumpFailure = (code, model, text) => {
      try {
        const file = path.join(os.tmpdir(), "dshproxy-last-failed.json");
        const dump = JSON.stringify({ at: new Date().toISOString(), url: req.url, lane: route.lane, model: parsed.model, served: model || null, code, trace, shape: describeShape(parsed), error: (text || "").slice(0, 2000) }, null, 2);
        // Not waited for, and made with calls that do not block. A move that
        // is refused is not tried again: with another user's file in the way
        // it never succeeds, and the dump is dropped as said above.
        replaceFileAsync(file, dump, { mode: 0o600, retry: false }).catch(() => {});
      } catch { /* diagnostics are best effort */ }
    };
    if (!route.ladder.length) {
      log(`${label}: no rung is available`);
      sendJson(res, 503, { error: { type: "dshproxy_no_rung", message: `No model on lane "${route.lane}" is available. Sign in to an account or add an API key, then check \`dshproxy status\`.` } });
      return;
    }

    // An image can only be served by a model that accepts one, so those rungs
    // are the only ones tried. A lane with no such rung is refused here rather
    // than failed over rung by rung.
    if (supportsImages && carriesImage(parsed)) {
      const capable = route.ladder.filter((model) => supportsImages(model));
      if (!capable.length) {
        log(`${label}: no rung accepts images`);
        sendJson(res, 400, { error: { type: "dshproxy_no_image_rung", message: `No model on ${route.lane ? `lane "${route.lane}"` : "this route"} accepts images. Pick a vision model such as claude-opus-5-5 or gemini-4-carbon-high.` } });
        return;
      }
      route.ladder = capable;
    }

    // A conversation stays on the rung that last served it, while that rung is
    // still serving. A forced model is the only rung: what the caller selected is
    // what runs, and its failure is returned as it is.
    const forced = route.lane ? null : route.ladder[0];
    // Inside a lane, an account that is being rate-limited is skipped as a whole
    // instead of being walked model by model.
    const laneRungs = route.lane ? route.ladder.filter((model) => !failover.isAccountCooling(accountOf(model))) : route.ladder;
    const candidates = route.lane && laneRungs.length ? laneRungs : route.ladder;
    let rungs = failover.order(candidates);
    if (route.lane) rungs = spread(route.lane, rungs);
    const sessionKey = route.lane && sessions ? sessions.keyFor(route.lane, headers, parsed) : null;
    const pinned = sessionKey ? sessions.get(sessionKey) : null;
    if (pinned && rungs.includes(pinned) && failover.coolingUntil(pinned) === null) rungs = [pinned, ...rungs.filter((model) => model !== pinned)];
    else if (route.lane && !rungs.some((model) => spreads(route.lane, model))) rungs = deprioritizeLowQuota(rungs);

    // A model counts as busy from its attempt until the client's response
    // closes, or until the request moves on to another rung.
    // A client that left before the first attempt has nothing to answer, and
    // its 'close' has already fired, so nothing would release a hold.
    if (res.destroyed) return;
    let release = null;
    res.once("close", () => release?.());
    let failovers = 0;
    const pinnedUsed = Boolean(pinned && rungs[0] === pinned);
    for (let index = 0; index < rungs.length; index += 1) {
      const model = rungs[index];
      const next = rungs[index + 1];
      release?.();
      release = hold(model);
      let upstreamRes;
      const attemptStarted = Date.now();
      try {
        const ttftLimit = resolveTtftMs();
        const stallMs = route.lane && next && ttftLimit > 0 ? ttftLimit : 0;
        upstreamRes = await forward(req, { ...headers }, prepareBody(raw, model, describe(model)), track, stallMs);
      } catch (error) {
        // The client left and the attempt was cancelled: that says nothing
        // about the model.
        if (res.destroyed) return;
        const verdict = failover.report(model, 0);
        if ((verdict.failover || error?.code === "DSHPROXY_TTFT_TIMEOUT") && next) {
          failovers += 1;
          log(`${label}: ${model} ${error?.code === "DSHPROXY_TTFT_TIMEOUT" ? "stalled before first byte" : verdict.reason}; using ${next}`);
          continue;
        }
        recordRecent({ at: new Date().toISOString(), lane: route.lane || null, model, status: 502, ttftMs: Date.now() - attemptStarted, failovers, sticky: pinnedUsed && model === pinned });
        unreachable(error);
        return;
      }

      // A rejection is judged by its text, which is read only when another
      // rung could take the request.
      const code = upstreamRes.statusCode;
      let read = null;
      let text;
      if (next && needsBody(code)) {
        read = [];
        let whole;
        try {
          whole = await readSmall(upstreamRes, read);
        } catch (error) {
          if (!res.destroyed) unreachable(error);
          return;
        }
        if (whole) text = decodedText(whole, upstreamRes.headers["content-encoding"]);
      }

      const verdict = failover.report(model, code, upstreamRes.headers["retry-after"], text);
      const tripped = code === 429 && route.lane ? failover.strikeAccount(accountOf(model), model) : null;
      if (tripped) log(`account ${accountOf(model)} is rate-limiting: ${tripped.strikes} models answered 429, skipping it for ${tripped.seconds}s`);
      // The provider gave no time with its 429: look the model up in the usage
      // report. A lane does not wait for the answer; it only makes the model
      // sit out longer than the ten-minute guess.
      const learned = code === 429 && verdict.source === "default"
        ? usedUpUntil(model).then((reset) => {
          if (reset === null) return null;
          const until = failover.coolUntil(model, Math.min(reset, Date.now() + QUOTA_RECHECK_MS));
          log(`${label}: ${model} is out of quota until about ${new Date(reset).toLocaleString()}, checked again at ${until.toLocaleTimeString()}`);
          return reset;
        }).catch(() => null)
        : Promise.resolve(null);
      if (verdict.failover && next && !res.destroyed) {
        // Nobody reads this answer any more. It is closed, not read to its
        // end: a body that stalls would otherwise stay open at the backend.
        upstreamRes.destroy();
        failovers += 1;
        log(`${label}: ${model} ${verdict.reason}${verdict.until ? `, skipped until about ${verdict.until.toLocaleTimeString()}` : ""}; using ${next}`);
        continue;
      }

      // The last attempt: keep its body so a failure can be reported and logged
      // with the provider's own words.
      if (!read && code >= 400) {
        read = [];
        try {
          const whole = await readSmall(upstreamRes, read);
          if (whole) text = decodedText(whole, upstreamRes.headers["content-encoding"]);
        } catch (error) {
          if (!res.destroyed) unreachable(error);
          return;
        }
      }
      // A forced pick is strict about *which* model runs, not about giving up
      // after one refusal: providers throttle an account for a minute at a time,
      // so the same model is retried with growing pauses before failing.
      //
      // Not when the provider says the quota returns after the pauses that are
      // left: then every retry is a wasted call, and the answer is returned now.
      if (verdict.failover && !next && forced && retries.length) {
        const delay = retries.shift();
        const pausesLeft = () => retries.reduce((sum, item) => sum + item, 0);
        let reset = verdict.source === "provider" && verdict.until.getTime() - Date.now() > delay + pausesLeft() ? verdict.until.getTime() : null;
        if (reset === null) {
          log(`${label}: HTTP ${code}, retrying the same model in ${delay / 1000}s`);
          // The pause is never longer for the lookup: an answer that comes
          // later has already set the cool-down, and the next refusal sees it.
          let found = null;
          learned.then((value) => {
            found = value;
          });
          await new Promise((done) => setTimeout(done, delay));
          if (res.destroyed) {
            upstreamRes.destroy();
            return;
          }
          if (found !== null && found - Date.now() > pausesLeft()) reset = found;
        }
        if (reset === null) {
          // An answer too large to judge was left paused part-way: close it.
          upstreamRes.destroy();
          index -= 1;
          continue;
        }
        log(`${label}: HTTP ${code}, ${model} is out of quota until about ${new Date(reset).toLocaleString()}; not retrying`);
      }
      report(code, model);
      if (code >= 400) dumpFailure(code, model, text);
      if (res.destroyed) return;
      if (sessionKey && code < 400) sessions.set(sessionKey, model);
      if (route.lane) lastServed.set(route.lane, { model, at: new Date().toISOString(), status: code, ms: Date.now() - startedAt });
      recordRecent({ at: new Date().toISOString(), lane: route.lane || null, model, status: code, ttftMs: Date.now() - attemptStarted, failovers, sticky: pinnedUsed && model === pinned });
      const extra = { "x-dshproxy-model": model };
      if (route.lane) extra["x-dshproxy-lane"] = route.lane;
      relay(upstreamRes, extra, read);
      return;
    }
  }

  const server = http.createServer((req, res) => {
    // Writing to a client that has gone away must not stop the gateway.
    res.on("error", () => {});
    if (req.method === "GET" && req.url === STATUS_PATH) {
      sendJson(res, 200, status());
      return;
    }
    if (control && req.url.startsWith("/dshproxy/control/")) {
      control(req, res).catch((error) => sendJson(res, 500, { error: error.message }));
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBodyBytes) {
        tooLarge = true;
        chunks.length = 0;
        sendJson(res, 413, { error: { type: "dshproxy_request_too_large", message: `The request is larger than ${maxBodyBytes} bytes.` } });
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => res.destroy());
    req.on("end", () => {
      if (tooLarge) return;
      handle(req, res, Buffer.concat(chunks)).catch((error) => {
        log(`request failed: ${error.message}`);
        sendJson(res, 500, { error: { type: "dshproxy_internal", message: error.message } });
      });
    });
  });
  server.telemetry = () => {
    const inFlightByModel = {};
    for (const [key, count] of busy) {
      if (key.startsWith("model:") && count > 0) inFlightByModel[key.slice(6)] = count;
    }
    return { inFlightByModel, lastServed: Object.fromEntries(lastServed), recent: recent.slice() };
  };
  return server;
}

module.exports = { createGateway, STATUS_PATH };
