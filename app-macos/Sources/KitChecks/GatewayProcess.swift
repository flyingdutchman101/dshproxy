// KitChecks, 5. GatewayProcess. Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

/// Starts the stand-in gateway, checks what start does, stops it and checks what stop does.
@MainActor func startAndStop(stubborn: Bool) async throws {
    let standIn = try makeStandIn()
    if stubborn { try standIn.setMode("start-mode", "stubborn") }
    let gateway = GatewayProcess(locations: standIn.locations)
    let lines = Box<[String]>([])
    let exits = Box<[Int32]>([])
    gateway.onOutput = { line in lines.update { $0.append(line) } }
    gateway.onExit = { code in exits.update { $0.append(code) } }
    let outcome = await gateway.start(origin: silentOrigin())
    guard case .started(let pid) = outcome else { throw CheckFailure(description: "outcome \(outcome)") }
    try expectEqual(gateway.ownPID, pid, "own pid")
    try expect(await waitUntil(5) { standIn.pids() != nil && lines.get().count >= 2 }, "lines \(lines.get())")
    try expect(lines.get().contains("Gateway stand-in started.") && lines.get().contains("A line on standard error."), "lines \(lines.get())")
    let record = try standIn.record()
    try expectEqual(record["args"] as? [String] ?? [], ["start"], "arguments")
    try expectEqual(realPath(record["cwd"] as? String ?? ""), realPath(standIn.checkout.path), "working directory")
    try expectEqual(record["stdin"] as? String, "", "standard input")
    let pids = standIn.pids()!
    try expectEqual(pids.parent, pid, "pid")
    try expect(alive(pids.child), "the child is not running")
    try expect(exits.get().isEmpty, "onExit before stop")

    let started = Date()
    let stopped = await gateway.stop()
    let elapsed = Date().timeIntervalSince(started)
    try expect(stopped, "stop() returned false")
    try expect(elapsed < (stubborn ? 13 : 3), "stop took \(elapsed) s")
    if stubborn { try expect(elapsed > 9, "stop did not wait for the gateway: \(elapsed) s") }
    try expect(await waitUntil(2) { !alive(pids.parent) && !alive(pids.child) }, "still running: gateway \(alive(pids.parent)), child \(alive(pids.child))")
    try expect(await waitUntil(3) { exits.get().count == 1 }, "onExit calls \(exits.get())")
    try? await Task.sleep(nanoseconds: 300_000_000)
    try expectEqual(exits.get().count, 1, "onExit calls")
    try expectEqual(gateway.ownPID, nil, "own pid after stop")
    let again = await gateway.stop()
    try expect(!again, "a second stop() returned true")
}

@MainActor func checkGatewayProcess() async {
    await check("GatewayProcess: something already answers -> .alreadyRunning, nothing started") {
        let standIn = try makeStandIn()
        let server = try startServer()
        let gateway = GatewayProcess(locations: standIn.locations)
        let outcome = await gateway.start(origin: server.origin)
        try expectEqual(outcome, .alreadyRunning, "outcome")
        try expectEqual(gateway.ownPID, nil, "own pid")
        try? await Task.sleep(nanoseconds: 300_000_000)
        try expect(!standIn.hasRecord(), "the start command ran")
        let stopped = await gateway.stop()
        try expect(!stopped, "stop() without an own gateway returned true")
    }

    await check("GatewayProcess: anything answering HTTP 200 (not JSON too) counts as running, as in the Windows app; nothing started") {
        let standIn = try makeStandIn()
        let server = try startServer("text")
        let gateway = GatewayProcess(locations: standIn.locations)
        try expectEqual(await gateway.start(origin: server.origin), .alreadyRunning, "outcome")
        try? await Task.sleep(nanoseconds: 300_000_000)
        try expect(!standIn.hasRecord(), "the start command ran")
    }

    await check("GatewayProcess: start runs `start` in the checkout, lines reach onOutput; stop ends it and its child, onExit once") {
        try await startAndStop(stubborn: false)
    }

    await check("GatewayProcess: a gateway that ignores SIGTERM is killed with its group after 10 s") {
        try await startAndStop(stubborn: true)
    }
}
