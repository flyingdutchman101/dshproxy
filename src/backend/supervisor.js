// Runs CLIProxyAPI as a child process and restarts it if it dies.

const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const { spawn, execFile } = require("child_process");
const { systemRoot, windowsPrograms } = require("../platform");

const RESTART_WINDOW_MS = 5 * 60 * 1000;
const MAX_RESTARTS = 5;

function portInUse(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(1500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
}

function answers(host, port) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: "/v1/models", timeout: 2000 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Full path of a running process's program, or null when there is no such
// process or Windows will not say.
function windowsProcessPath(pid) {
  const exe = windowsPrograms(systemRoot("fallback")).powershell;
  return new Promise((resolve) => {
    execFile(exe, ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue).Path`], { windowsHide: true, timeout: 15000 }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim() || null);
    });
  });
}

// On macOS: the path the program was started with, as `ps` shows it. DSHProxy
// starts the backend by its full path, so its own backend shows that path.
function macProcessPath(pid) {
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-ww", "-o", "comm=", "-p", String(Number(pid))], { timeout: 15000, env: {} }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim() || null);
    });
  });
}

// Windows compares paths without case. macOS compares the real paths (links
// such as /var -> /private/var resolved) exactly; a path that does not exist
// any more is nobody's.
function samePathWindows(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}
function samePathMac(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}
const samePath = process.platform === "win32" ? samePathWindows : samePathMac;
const defaultProcessPath = process.platform === "win32" ? windowsProcessPath : macProcessPath;

// A gateway that was killed leaves its backend running and holding the port.
// The backend's process ID is recorded when it starts; it is stopped here only
// when that process is still this gateway's own backend program. A process ID
// that now belongs to anything else (including another program's
// cli-proxy-api.exe) is left alone.
async function reclaimOrphan({ pidFile, binary, processPath = defaultProcessPath, kill = (pid) => process.kill(pid) }) {
  let pid;
  try {
    pid = Number(fs.readFileSync(pidFile, "utf8").trim());
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const running = await processPath(pid);
  if (!running || !samePath(running, binary)) return false;
  try {
    kill(pid);
    return true;
  } catch {
    return false;
  }
}

function createSupervisor({ binary, configPath, host, port, pidFile = null, log = () => {}, processPath = defaultProcessPath, kill }) {
  let child = null;
  let stopping = false;
  let restartTimer = null;
  let spawnError = null;
  // Tells start() that the process it is waiting for has gone.
  let gone = () => {};
  // The stop under way, while there is one.
  let stopped = null;
  const restarts = [];

  const recordPid = (pid) => {
    if (!pidFile || !pid) return;
    try {
      fs.writeFileSync(pidFile, `${pid}\n`);
    } catch {
      // Without the record a killed gateway's backend has to be stopped by hand.
    }
  };

  function launch() {
    const proc = spawn(binary, ["-config", configPath], { cwd: path.dirname(binary), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child = proc;
    recordPid(proc.pid);
    const relay = (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) log(`backend: ${line.trim()}`);
    };
    proc.stdout.on("data", relay);
    proc.stderr.on("data", relay);
    proc.on("error", (error) => {
      log(`backend could not start: ${error.message}`);
      // A program that could not be spawned has no process ID and never
      // reports an exit, so it is given up here.
      if (proc.pid || child !== proc) return;
      child = null;
      spawnError = error;
      gone();
    });
    proc.on("exit", (code) => {
      if (child === proc) {
        child = null;
        gone();
      }
      if (stopping) return;
      log(`backend exited with code ${code}`);
      scheduleRestart();
    });
    return proc;
  }

  // Stops retrying when the backend keeps dying, so a broken setup does not
  // loop forever.
  function scheduleRestart() {
    const now = Date.now();
    while (restarts.length && now - restarts[0] > RESTART_WINDOW_MS) restarts.shift();
    if (restarts.length >= MAX_RESTARTS) {
      log("backend keeps exiting; not restarting again. Fix the cause, then restart DSHProxy.");
      return;
    }
    restarts.push(now);
    restartTimer = setTimeout(() => {
      if (!stopping) launch();
    }, 1000 * restarts.length);
  }

  // Never stops another program to free the port: VeryCuteDroidProxy or a
  // second DSHProxy may own it.
  async function start({ timeoutMs = 30000 } = {}) {
    if (pidFile && await reclaimOrphan({ pidFile, binary, processPath, ...(kill ? { kill } : {}) })) {
      log("stopped a backend left running by an earlier DSHProxy");
      for (let attempt = 0; attempt < 20 && await portInUse(host, port); attempt += 1) await sleep(250);
    }
    if (await portInUse(host, port)) throw new Error(`Port ${port} is already in use. Stop the program using it or change "backendPort" in settings.json.`);
    stopping = false;
    spawnError = null;
    // A process that has gone ends the wait for its answer and the pause after
    // it, so it is reported then and not when they would have ended.
    const left = new Promise((resolve) => {
      gone = () => resolve(false);
    });
    const proc = launch();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (child !== proc && spawnError) throw new Error(`The backend program could not be started: ${spawnError.message}.`);
      if (child !== proc) throw new Error("The backend exited while starting. See the log lines above.");
      if (await Promise.race([answers(host, port), left])) {
        log(`backend ready on ${host}:${port} (PID ${proc.pid})`);
        return;
      }
      if (child === proc) await Promise.race([sleep(300), left]);
    }
    // The caller is told only once the process has gone, so the port is free.
    await stop();
    throw new Error(`The backend did not answer on ${host}:${port} within ${Math.round(timeoutMs / 1000)}s.`);
  }

  // Resolves once the backend process has exited. A backend that has not
  // exited 10 s after the stop signal ignores it: it is killed, so it cannot
  // keep the port, and the wait ends 2 s later at most. Asked again while a
  // stop is under way, it resolves when that stop does.
  function stop() {
    stopping = true;
    clearTimeout(restartTimer);
    const exiting = child;
    if (child) child.kill();
    child = null;
    if (pidFile) fs.rmSync(pidFile, { force: true });
    if (!exiting || exiting.exitCode !== null) return stopped || Promise.resolve();
    const exited = new Promise((resolve) => {
      let timer = setTimeout(() => {
        exiting.kill("SIGKILL");
        timer = setTimeout(resolve, 2000);
      }, 10000);
      const end = () => {
        clearTimeout(timer);
        resolve();
      };
      exiting.once("exit", end);
      // A program that could not be spawned never reports an exit: its error
      // is the end of it.
      if (!exiting.pid) exiting.once("error", end);
    });
    const mine = Promise.all([stopped, exited]).then(() => {
      if (stopped === mine) stopped = null;
    });
    stopped = mine;
    return mine;
  }

  return { start, stop, state: () => ({ running: Boolean(child), pid: child?.pid ?? null, restarts: restarts.length }) };
}

module.exports = { createSupervisor, reclaimOrphan, portInUse };
