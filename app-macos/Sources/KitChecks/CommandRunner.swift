// KitChecks, 2. CommandRunner. Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

@MainActor func checkCommandRunner() async {
    await check("CommandRunner: arguments as a list, working directory the checkout, environment the app's own, exit code and both streams") {
        let standIn = try makeStandIn()
        let tricky = "a folder/with spaces; $(touch pwned) & `id` 'q' \"dq\" *"
        let result = await CommandRunner(locations: standIn.locations).run(["record", tricky, "--json"], timeout: 20)
        try expectEqual(result.code, 3, "exit code")
        try expectEqual(result.stdout, "out line\n", "standard output")
        try expectEqual(result.stderr, "err line\n", "standard error")
        try expectEqual(result.timedOut, false, "timed out")
        let record = try standIn.record()
        try expectEqual(record["args"] as? [String] ?? [], ["record", tricky, "--json"], "arguments")
        try expectEqual(realPath(record["cwd"] as? String ?? ""), realPath(standIn.checkout.path), "working directory")
        let env = record["env"] as? [String: String] ?? [:]
        try expectEqual(env["KITCHECKS_MARKER"], "inherited", "inherited variable")
        try expectEqual(env["PATH"], ProcessInfo.processInfo.environment["PATH"], "PATH")
        try expectEqual(record["stdin"] as? String, "", "standard input without input")
        try expect(!fm.fileExists(atPath: standIn.checkout.appendingPathComponent("pwned").path), "a shell ran the arguments")
    }

    await check("CommandRunner: a key given as input is in standard input only, not in the arguments or the environment") {
        let standIn = try makeStandIn()
        let key = "sk-kitchecks-\(UUID().uuidString)"
        let result = await CommandRunner(locations: standIn.locations).run(["record", "openai"], input: key + "\n", timeout: 20)
        try expectEqual(result.code, 3, "exit code")
        let record = try standIn.record()
        try expectEqual(record["stdin"] as? String, key + "\n", "standard input")
        let args = record["args"] as? [String] ?? []
        try expect(!args.contains { $0.contains(key) }, "the key is in the arguments")
        let env = record["env"] as? [String: String] ?? [:]
        try expect(!env.contains { $0.key.contains(key) || $0.value.contains(key) }, "the key is in the environment")
    }

    await check("CommandRunner: the krea script runs bin/dshproxy-krea.js") {
        let standIn = try makeStandIn()
        let result = await CommandRunner(locations: standIn.locations).run(.krea, ["record", "status"], timeout: 20)
        try expectEqual(result.code, 3, "exit code")
        try expectEqual(try standIn.record("dshproxy-krea.js")["args"] as? [String] ?? [], ["record", "status"], "arguments")
        try expect(!standIn.hasRecord("dshproxy.js"), "bin/dshproxy.js ran")
    }

    await check("CommandRunner: a command that hangs (ignoring SIGTERM) is ended with its child within timeout + 3 s") {
        let standIn = try makeStandIn()
        let started = Date()
        let result = await CommandRunner(locations: standIn.locations).run(["hang"], timeout: 1.5)
        let elapsed = Date().timeIntervalSince(started)
        try expect(result.timedOut, "not timed out: \(result)")
        try expectEqual(result.code, nil, "exit code")
        try expect(elapsed < 4.5, "took \(elapsed) s")
        guard let pids = standIn.pids() else { throw CheckFailure(description: "the stand-in did not start its child") }
        try expect(await waitUntil(1) { !alive(pids.parent) && !alive(pids.child) }, "still running: command \(alive(pids.parent)), child \(alive(pids.child))")
    }
}
