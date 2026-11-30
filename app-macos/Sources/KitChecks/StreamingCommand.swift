// KitChecks, 6b. StreamingCommand (the Krea sign-in: the first line before the end, cancel). Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

@MainActor func checkStreamingCommand() async {
    await check("StreamingCommand: each standard-output line arrives as it is printed, before the command ends; then the result") {
        let standIn = try makeStandIn()
        try standIn.setMode("login-mode", "finish")
        let lines = Box<[String]>([])
        let firstBeforeEnd = Box(false)
        let result: CommandResult = await withCheckedContinuation { continuation in
            let command = StreamingCommand(runner: CommandRunner(locations: standIn.locations))
            command.start(.krea, ["login"], timeout: 20, onLine: { line in lines.update { $0.append(line) } },
                          completion: { result in firstBeforeEnd.update { $0 = !lines.get().isEmpty }; continuation.resume(returning: result) })
        }
        try expectEqual(lines.get(), ["https://www.krea.ai/consent?client=stand-in", "second line"], "lines")
        try expect(firstBeforeEnd.get(), "no line before the end")
        try expectEqual(result.code, Int32(0), "exit code")
    }

    await check("StreamingCommand: cancel() after the first line ends the command and its child; code nil") {
        let standIn = try makeStandIn()
        let command = StreamingCommand(runner: CommandRunner(locations: standIn.locations))
        let gotLine = Box(false)
        let task = Task { () -> CommandResult in
            await withCheckedContinuation { continuation in
                command.start(.krea, ["login"], timeout: 60, onLine: { _ in gotLine.update { $0 = true } }, completion: { continuation.resume(returning: $0) })
            }
        }
        try expect(await waitUntil(5) { gotLine.get() && standIn.pids() != nil }, "no first line")
        let pids = standIn.pids()!
        command.cancel()
        let result = await task.value
        try expectEqual(result.code, nil as Int32?, "code")
        try expectEqual(result.timedOut, false, "timedOut")
        try expect(await waitUntil(3) { !alive(pids.parent) && !alive(pids.child) }, "still running: command \(alive(pids.parent)), child \(alive(pids.child))")
    }

    await check("StreamingCommand: a command that does not end is ended at its timeout") {
        let standIn = try makeStandIn()
        let started = Date()
        let result: CommandResult = await withCheckedContinuation { continuation in
            StreamingCommand(runner: CommandRunner(locations: standIn.locations))
                .start(.krea, ["login"], timeout: 1, onLine: { _ in }, completion: { continuation.resume(returning: $0) })
        }
        try expect(result.timedOut, "not timed out")
        try expect(Date().timeIntervalSince(started) < 5, "took \(Date().timeIntervalSince(started)) s")
    }
}
