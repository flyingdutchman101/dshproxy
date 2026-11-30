// KitChecks: the checks of DSHProxyKit (KIT.md, "What KitChecks shows").
// `swift run --package-path app-macos KitChecks [word]` prints one line per check,
// then how many ran, and last "N passed, M failed"; it exits 0 when all pass, 1
// otherwise. With a word, only the checks whose name contains it run (case is
// ignored). Everything runs in temporary folders, with stand-in scripts and a
// stand-in gateway on free loopback ports; nothing here touches ~/.dshproxy, a
// real gateway, the Keychain or the network.
//
// This file is the harness and the runner; the checks are in one file per
// subject (Locations.swift ... DisplayContract.swift), run in the order below.
import DSHProxyKit
import Foundation

// MARK: - Harness

struct CheckFailure: Error, CustomStringConvertible { let description: String }

func expect(_ condition: Bool, _ message: @autoclosure () -> String) throws {
    if !condition { throw CheckFailure(description: message()) }
}

func expectEqual<T: Equatable>(_ actual: T, _ expected: T, _ what: String) throws {
    if actual != expected { throw CheckFailure(description: "\(what): expected \(expected), got \(actual)") }
}

// API catalog fixtures contain no live provider data.
var passed = 0
var failed = 0
var skipped = 0
var cleanups: [() -> Void] = []

/// The optional argument: only checks whose name contains it run.
let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.count > 1 {
    FileHandle.standardError.write(Data("Usage: KitChecks [word]  (runs the checks whose name contains word; none: all)\n".utf8))
    exit(2)
}
let nameFilter: String? = arguments.first.flatMap { $0.isEmpty ? nil : $0 }

@MainActor func check(_ name: String, _ body: @MainActor () async throws -> Void) async {
    if let nameFilter, !name.localizedCaseInsensitiveContains(nameFilter) {
        skipped += 1
        return
    }
    let started = Date()
    do {
        try await body()
        passed += 1
        print(String(format: "ok    %@ (%.1f s)", name, Date().timeIntervalSince(started)))
    } catch {
        failed += 1
        print("FAIL  \(name): \(error)")
    }
    fflush(stdout)
}

let fm = FileManager.default
let nodePath: String = {
    for folder in (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init) + ["/opt/homebrew/bin", "/usr/local/bin"] {
        let candidate = "\(folder)/node"
        if fm.isExecutableFile(atPath: candidate) { return candidate }
    }
    return "/opt/homebrew/bin/node"
}()

/// A fresh temporary folder, removed when the checks end.
@MainActor func temporaryFolder(_ label: String) throws -> URL {
    let url = fm.temporaryDirectory.appendingPathComponent("kitchecks-\(label)-\(UUID().uuidString)", isDirectory: true)
    try fm.createDirectory(at: url, withIntermediateDirectories: true)
    cleanups.append { try? fm.removeItem(at: url) }
    return url
}

func write(_ text: String, to url: URL, executable: Bool = false) throws {
    try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try text.write(to: url, atomically: true, encoding: .utf8)
    if executable { try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path) }
}

// The display contract exactly as Node produces it (test/fixtures/display-contract*.json, written by
// scripts/display-contract.js): the Swift side is checked against Node's own answer, not a hand-written copy.
let checkoutFolder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

func contractFixture(_ name: String = "display-contract.json") throws -> [String: Any] {
    let url = checkoutFolder.appendingPathComponent("test/fixtures/\(name)")
    guard let data = fm.contents(atPath: url.path), let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        throw CheckFailure(description: "cannot read \(url.path)")
    }
    return object
}

/// A part of a fixture as the JSON text a command prints.
func jsonText(_ value: Any?) throws -> String {
    guard let value else { throw CheckFailure(description: "fixture part missing") }
    return String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
}

/// `display`, read the way the app reads it: through `status --json`.
func contractDisplay(_ name: String = "display-contract.json") throws -> DisplayContract {
    guard let display = try contractFixture(name)["display"], let status = FullStatus.parse(try jsonText(["display": display])) else {
        throw CheckFailure(description: "status with the fixture's display did not parse")
    }
    return status.display
}

// MARK: - Runner (one call per subject file, in the order the checks have always run)

await checkLocations()          // Locations.swift
setenv("KITCHECKS_MARKER", "inherited", 1)   // read back by the CommandRunner checks (StandIns.swift has the stand-ins)
await checkCommandRunner()      // CommandRunner.swift
await checkStatusProbe()        // StatusProbe.swift
await checkControlClient()      // ControlClient.swift
await checkGatewayProcess()     // GatewayProcess.swift
await checkIdleStop()           // IdleStop.swift
await checkStreamingCommand()   // StreamingCommand.swift
await checkLoginItem()          // LoginItem.swift
await checkMapping()            // Mapping.swift
await checkDisplayContract()    // DisplayContract.swift
await checkSheetFlow()          // SheetFlow.swift

// MARK: - End

for cleanup in cleanups.reversed() { cleanup() }
let ran = passed + failed
if let nameFilter {
    print("\(ran) of \(ran + skipped) checks ran (names containing \"\(nameFilter)\").")
    if ran == 0 { print("No check name contains \"\(nameFilter)\".") }
} else {
    print("\(ran) checks ran.")
}
print("\(passed) passed, \(failed) failed")
exit(failed == 0 && ran > 0 ? 0 : 1)
