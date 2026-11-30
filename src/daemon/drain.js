// Requests in flight on the gateway, and stopping it: at once, or at a moment
// with nothing in flight, and the stop call of the control interface.

// How long a stop waits for a moment with nothing in flight when it is not
// told, and the longest wait the control interface accepts.
const IDLE_WAIT_SECONDS = 300;
const MAX_IDLE_WAIT_SECONDS = 24 * 60 * 60;
// The longest delay a timer can hold.
const MAX_TIMER_MS = 2 ** 31 - 1;
// After the answer to a stop call the process ends once the caller has hung
// up. A caller that keeps the connection open is cut off after this long.
const HANG_UP_MS = 2000;

// Counts the requests in flight on an HTTP server: those for which
// `counted(req)` holds, from the moment their head has been read until their
// answer has ended. `ended(count)` is called each time one ends.
//
// The count rises in the server's "request" event itself, before the handler
// has done anything, so a request the server has taken is never missed. It
// falls when the response closes or the connection does, whichever comes
// first: a response that ends normally, a client that goes away, a backend
// that fails and a connection that is destroyed all end in one of the two. A
// request waiting behind another on the same connection has no response
// stream of its own yet, so only the connection tells when it is over.
function countRequests(server, counted, ended) {
  let count = 0;
  server.prependListener("request", (req, res) => {
    const socket = req.socket;
    if (!counted(req) || !socket || socket.closed) return;
    count += 1;
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      res.removeListener("close", end);
      socket.removeListener("close", end);
      count -= 1;
      ended(count);
    };
    res.once("close", end);
    socket.once("close", end);
  });
  return () => count;
}

// `release()` lets go of everything but the port and the backend, in the tick
// the stop begins; `stopBackend()` resolves once the backend has exited and is
// called right after the port is closed. `exit()` ends the process; it is
// called once, after a stop asked for over the control interface has been
// answered and its caller has hung up. `attach(server, counted)` starts
// counting on the gateway, before it listens.
function createDrain({ log, exit = null, release = () => {}, stopBackend = async () => {} }) {
  let server = null;
  let count = () => 0;
  const connections = new Set();
  // Stops that wait for an idle moment; the connections of the control calls
  // among them, which outlive the stop until they are answered.
  const waiting = new Set();
  const answering = new Set();
  let stopping = null;
  let exited = false;
  const inFlight = () => count();

  function attach(gateway, counted) {
    server = gateway;
    count = countRequests(gateway, counted, (left) => {
      // The moment a stop is waiting for. The port is closed before this tick
      // ends, so no request can be taken between the count and the stop.
      if (left === 0 && waiting.size && !stopping) {
        log("stopping at a moment with no request in flight");
        stopNow();
      }
    });
    gateway.on("connection", (socket) => {
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
    });
  }

  // Stops at once, cutting whatever is in flight. Resolves once the gateway
  // port is closed and the backend has exited. Asked again, it gives the same
  // answer: there is one stop.
  function stopNow() {
    if (stopping) return stopping;
    release();
    // The port stops accepting here, not later.
    server.close();
    const closed = [...connections].filter((socket) => !answering.has(socket)).map((socket) => new Promise((resolve) => {
      socket.once("close", resolve);
      socket.destroy();
    }));
    stopping = Promise.all([Promise.all(closed), stopBackend()]);
    for (const wait of [...waiting]) wait.settle(stopping.then(() => ({ stopped: true })));
    return stopping;
  }

  // Keeps serving until a moment with nothing in flight and stops then.
  // Resolves { stopped: true } once stopped, or { stopped: false, inFlight }
  // when `waitMs` passed, or `signal` was aborted, first: nothing changed then.
  function stopWhenIdle(waitMs, signal = null) {
    const stopped = () => ({ stopped: true });
    if (stopping) return stopping.then(stopped);
    if (signal?.aborted) return Promise.resolve({ stopped: false, inFlight: inFlight() });
    if (inFlight() === 0) {
      log("stopping at a moment with no request in flight");
      return stopNow().then(stopped);
    }
    if (!(waitMs > 0)) return Promise.resolve({ stopped: false, inFlight: inFlight() });
    return new Promise((resolve) => {
      const wait = {
        settle(value) {
          clearTimeout(timer);
          if (signal) signal.removeEventListener("abort", giveUp);
          waiting.delete(wait);
          resolve(value);
        }
      };
      const giveUp = () => wait.settle({ stopped: false, inFlight: inFlight() });
      const timer = setTimeout(giveUp, Math.min(waitMs, MAX_TIMER_MS));
      if (signal) signal.addEventListener("abort", giveUp, { once: true });
      waiting.add(wait);
    });
  }

  // `stop()` stops at once. `stop({ whenIdle: true, waitMs, signal })` waits
  // for an idle moment, for `waitMs` at most (five minutes when not given);
  // aborting `signal` calls the wait off.
  const stop = (options) => (options?.whenIdle ? stopWhenIdle(options.waitMs === undefined ? IDLE_WAIT_SECONDS * 1000 : Number(options.waitMs), options.signal || null) : stopNow());

  // The control call: stops this gateway at a moment with nothing in flight,
  // waiting at most `waitSeconds` for one. Answers { stopped: true } once the
  // port is closed and the backend has exited; the process ends when the
  // caller has hung up. Answers { stopped: false, inFlight } when the wait ran
  // out: nothing changed.
  async function answerStop(res, waitSeconds = IDLE_WAIT_SECONDS) {
    if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > MAX_IDLE_WAIT_SECONDS) throw new Error(`waitSeconds must be a whole number from 0 to ${MAX_IDLE_WAIT_SECONDS}.`);
    // A caller that goes away is not waited for: the gateway would stop
    // later with nobody there to start it again.
    const caller = new AbortController();
    const gone = () => caller.abort();
    if (res.destroyed) caller.abort();
    else res.once("close", gone);
    // The stop closes every connection but this one, which carries the answer.
    const socket = res.socket;
    answering.add(socket);
    if (inFlight()) log(`stop when idle requested: waiting up to ${waitSeconds} s (${inFlight()} in flight)`);
    const result = await stop({ whenIdle: true, waitMs: waitSeconds * 1000, signal: caller.signal });
    res.removeListener("close", gone);
    if (!result.stopped) {
      answering.delete(socket);
      log(caller.signal.aborted ? "stop when idle: the caller went away; the gateway keeps running" : `stop when idle: still ${result.inFlight} in flight after ${waitSeconds} s; the gateway keeps running`);
      return result;
    }
    // The process must not end while this connection is open. Windows
    // resets the connections of a process that ends, and a reset throws
    // away what the other side has not read yet: a caller that is slow to
    // read would lose the answer and not know that the gateway stopped.
    // So the gateway does not hang up after the answer, whatever the
    // caller asked for: the caller does, once it has read it, and the
    // process ends when the connection has closed. A caller that does not
    // hang up is not waited for long.
    res.setHeader("connection", "keep-alive");
    const leave = () => {
      clearTimeout(limit);
      answering.delete(socket);
      if (!answering.size && exit && !exited) {
        exited = true;
        exit();
      }
    };
    const limit = setTimeout(() => {
      log(`stop when idle: the caller did not close its connection within ${HANG_UP_MS / 1000} s of the answer; closing it`);
      socket.destroy();
    }, HANG_UP_MS);
    if (socket.closed) setImmediate(leave);
    else socket.once("close", leave);
    return result;
  }

  return { attach, inFlight, stop, answerStop };
}

module.exports = { createDrain, IDLE_WAIT_SECONDS };
