// KitChecks, 6. IdleStop. Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

@MainActor func idleStop(_ mode: String, waitSeconds: Int = 300) async throws -> (IdleStopOutcome, StandIn) {
    let standIn = try makeStandIn()
    try standIn.setMode("stop-mode", mode)
    let outcome = await IdleStop(runner: CommandRunner(locations: standIn.locations)).run(waitSeconds: waitSeconds)
    return (outcome, standIn)
}

@MainActor func checkIdleStop() async {
    await check("IdleStop: {\"stopped\":true} exit 0 -> .stopped, arguments `stop --when-idle --wait N`") {
        let (outcome, standIn) = try await idleStop("stopped", waitSeconds: 7)
        try expectEqual(outcome, .stopped, "outcome")
        try expectEqual(try standIn.record()["args"] as? [String] ?? [], ["stop", "--when-idle", "--wait", "7"], "arguments")
    }

    await check("IdleStop: exit 2 {\"stopped\":false,\"inFlight\":3} -> .stillBusy(3)") {
        let (outcome, _) = try await idleStop("busy")
        try expectEqual(outcome, .stillBusy(inFlight: 3), "outcome")
    }

    await check("IdleStop: anything else -> .failed(first standard-error line)") {
        let (outcome, _) = try await idleStop("fail")
        try expectEqual(outcome, .failed("The gateway is not running on http://127.0.0.1:1. Nothing was stopped."), "outcome")
    }

    await check("IdleStop: cancel() -> .cancelled and the command (and its child) is gone") {
        let standIn = try makeStandIn()
        try standIn.setMode("stop-mode", "hang")
        let idle = IdleStop(runner: CommandRunner(locations: standIn.locations))
        let task = Task { await idle.run() }
        try expect(await waitUntil(5) { standIn.pids() != nil }, "the command did not start")
        let pids = standIn.pids()!
        let started = Date()
        idle.cancel()
        let outcome = await task.value
        try expectEqual(outcome, .cancelled, "outcome")
        try expect(Date().timeIntervalSince(started) < 4, "cancel took \(Date().timeIntervalSince(started)) s")
        try expect(await waitUntil(1) { !alive(pids.parent) && !alive(pids.child) }, "still running: command \(alive(pids.parent)), child \(alive(pids.child))")
    }
}
