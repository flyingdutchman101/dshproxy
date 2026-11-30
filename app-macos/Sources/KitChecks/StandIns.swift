// KitChecks, Stand-ins: the stand-in checkout scripts, the stand-in gateway and the helpers the checks of
// sections 2-6c share. No checks here; see KIT.md.
import DSHProxyKit
import Foundation

/// bin/dshproxy.js and bin/dshproxy-krea.js of a stand-in checkout. Each run records its script, arguments,
/// environment, working directory and standard input in <checkout>/<script>.json, then behaves as its first
/// argument (and the mode files a check writes into the checkout) ask.
let standInScript = #"""
const fs = require("fs"), path = require("path"), cp = require("child_process");
const root = path.join(__dirname, "..");
const args = process.argv.slice(2);
const mode = (name) => { try { return fs.readFileSync(path.join(root, name), "utf8").trim(); } catch { return ""; } };
let stdin = null;
try { stdin = fs.readFileSync(0, "utf8"); } catch (error) { stdin = "unreadable: " + error.code; }
fs.writeFileSync(path.join(root, path.basename(__filename) + ".json"), JSON.stringify({ script: path.basename(__filename), args, env: process.env, cwd: process.cwd(), stdin }));
const hangWithChild = (stdio) => {
  const child = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio });
  fs.writeFileSync(path.join(root, "pids.json"), JSON.stringify({ parent: process.pid, child: child.pid }));
  setInterval(() => {}, 1000);
};
switch (args[0]) {
  case "record":
    process.stdout.write("out line\n");
    process.stderr.write("err line\n");
    process.exitCode = 3;
    break;
  case "hang":
    process.on("SIGTERM", () => {}); // only SIGKILL ends this one; its child ends on SIGTERM
    hangWithChild("inherit");
    break;
  case "start":
    if (mode("start-mode") === "stubborn") process.on("SIGTERM", () => {});
    else process.on("SIGTERM", () => process.exit(0)); // leaves its child behind: the Kit ends it
    hangWithChild("ignore");
    console.log("Gateway stand-in started.");
    console.error("A line on standard error.");
    break;
  case "stop": {
    const m = mode("stop-mode");
    if (m === "stopped") { console.log(JSON.stringify({ stopped: true })); process.exitCode = 0; }
    else if (m === "busy") { console.log(JSON.stringify({ stopped: false, inFlight: 3 })); process.exitCode = 2; }
    else if (m === "fail") { console.error("The gateway is not running on http://127.0.0.1:1. Nothing was stopped."); console.error("A second line."); process.exitCode = 1; }
    else hangWithChild("inherit");
    break;
  }
  case "login":
    // As the Krea helper: the consent address first, then it waits for the browser.
    console.log("https://www.krea.ai/consent?client=stand-in");
    if (mode("login-mode") === "finish") setTimeout(() => { console.log("second line"); process.exitCode = 0; }, 300);
    else hangWithChild("ignore");
    break;
  default:
    console.error("stand-in: unknown command " + args[0]);
    process.exitCode = 9;
}
"""#

/// The stand-in gateway: serves /dshproxy/status (as `mode` asks) and the control routes on a free loopback
/// port, prints the port as its first line, and appends each request (method, url, headers, body) to `log`.
let standInServer = #"""
const http = require("http"), fs = require("fs");
const [mode, log] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    const entry = { method: req.method, url: req.url, headers: req.headers, body };
    fs.appendFileSync(log, JSON.stringify(entry) + "\n");
    const send = (status, value, type = "application/json") => {
      res.writeHead(status, { "content-type": type });
      res.end(typeof value === "string" ? value : JSON.stringify(value));
    };
    const route = new URL(req.url, "http://stand-in").pathname;
    if (route === "/dshproxy/status") {
      if (mode === "text") return send(200, "<html>not JSON</html>", "text/html");
      if (mode === "array") return send(200, [1, 2]);
      if (mode === "unavailable") return send(503, { version: "stand-in" });
      if (mode === "silent") return undefined;
      return send(200, { version: "stand-in", inFlight: 0, origin: "http://127.0.0.1:" + server.address().port });
    }
    if (route === "/dshproxy/control/echo") return send(200, entry);
    if (route === "/dshproxy/control/refuse") return send(400, { error: "That account is not known." });
    if (route === "/dshproxy/control/teapot") return send(418, "short and stout", "text/plain");
    return send(404, { error: "Unknown control route." });
  });
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
"""#

struct StandIn {
    let checkout: URL
    let home: URL
    let locations: Locations
    func record(_ script: String = "dshproxy.js") throws -> [String: Any] {
        let data = try Data(contentsOf: checkout.appendingPathComponent("\(script).json"))
        return try JSONSerialization.jsonObject(with: data) as! [String: Any]
    }
    func hasRecord(_ script: String = "dshproxy.js") -> Bool { fm.fileExists(atPath: checkout.appendingPathComponent("\(script).json").path) }
    func pids() -> (parent: Int32, child: Int32)? {
        guard let data = try? Data(contentsOf: checkout.appendingPathComponent("pids.json")),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let parent = object["parent"] as? Int, let child = object["child"] as? Int else { return nil }
        return (Int32(parent), Int32(child))
    }
    func setMode(_ file: String, _ value: String) throws { try write(value, to: checkout.appendingPathComponent(file)) }
}

/// A checkout (its name has spaces and shell characters) with both stand-in scripts, and a data folder.
@MainActor func makeStandIn() throws -> StandIn {
    let base = try temporaryFolder("standin")
    let checkout = base.appendingPathComponent("check out; $(echo no) & 'quoted'", isDirectory: true)
    try write(standInScript, to: checkout.appendingPathComponent("bin/dshproxy.js"))
    try write(standInScript, to: checkout.appendingPathComponent("bin/dshproxy-krea.js"))
    let home = base.appendingPathComponent("data", isDirectory: true)
    try fm.createDirectory(at: home, withIntermediateDirectories: true)
    let locations = try Locations.find(environment: ["DSHPROXY_CHECKOUT": checkout.path, "DSHPROXY_HOME": home.path, "PATH": URL(fileURLWithPath: nodePath).deletingLastPathComponent().path],
                                       recordedCheckout: nil, nodeFolders: [], homeDirectory: base)
    return StandIn(checkout: checkout, home: home, locations: locations)
}

struct Server {
    let origin: URL
    let log: URL
    func requests() -> [[String: Any]] {
        guard let text = try? String(contentsOf: log, encoding: .utf8) else { return [] }
        return text.split(separator: "\n").compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    }
}

/// Starts the stand-in gateway (Foundation's Process) and stops it when the checks end.
@MainActor func startServer(_ mode: String = "json") throws -> Server {
    let folder = try temporaryFolder("server")
    let script = folder.appendingPathComponent("server.js")
    try write(standInServer, to: script)
    let log = folder.appendingPathComponent("requests.log")
    let process = Process()
    process.executableURL = URL(fileURLWithPath: nodePath)
    process.arguments = [script.path, mode, log.path]
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardInput = FileHandle.nullDevice
    try process.run()
    cleanups.append { process.terminate(); process.waitUntilExit() }
    var line = Data()
    while !line.contains(0x0A) {
        let chunk = pipe.fileHandleForReading.availableData
        if chunk.isEmpty { throw CheckFailure(description: "the stand-in gateway did not start") }
        line.append(chunk)
    }
    let port = String(decoding: line, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    return Server(origin: URL(string: "http://127.0.0.1:\(port)")!, log: log)
}

/// A loopback port nothing listens on (bound once by the system, then released).
func freePort() -> UInt16 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    defer { close(fd) }
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    address.sin_port = 0
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, length) } }
    _ = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) } }
    return UInt16(bigEndian: address.sin_port)
}

func silentOrigin() -> URL { URL(string: "http://127.0.0.1:\(freePort())")! }

func alive(_ pid: Int32) -> Bool { kill(pid, 0) == 0 }

/// Waits up to `seconds` for `condition`; true when it became true.
func waitUntil(_ seconds: TimeInterval, _ condition: () -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
        if condition() { return true }
        try? await Task.sleep(nanoseconds: 50_000_000)
    }
    return condition()
}

func realPath(_ path: String) -> String { URL(fileURLWithPath: path).resolvingSymlinksInPath().path }

final class Box<T> {
    private let lock = NSLock()
    private var value: T
    init(_ value: T) { self.value = value }
    func get() -> T { lock.lock(); defer { lock.unlock() }; return value }
    func update(_ change: (inout T) -> Void) { lock.lock(); change(&value); lock.unlock() }
}
