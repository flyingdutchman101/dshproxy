// KitChecks, 3. StatusProbe. Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

@MainActor func checkStatusProbe() async {
    await check("StatusProbe: a JSON object from the stand-in -> the object") {
        let server = try startServer()
        let status = await StatusProbe.fetch(origin: server.origin)
        try expectEqual(status?["version"] as? String, "stand-in", "version")
        try expectEqual(status?["origin"] as? String, server.origin.absoluteString, "origin")
    }

    await check("StatusProbe: nothing listening -> nil quickly") {
        let started = Date()
        let status = await StatusProbe.fetch(origin: silentOrigin())
        try expect(status == nil, "got \(String(describing: status))")
        try expect(Date().timeIntervalSince(started) < 1, "took \(Date().timeIntervalSince(started)) s")
    }

    await check("StatusProbe: not JSON, a JSON array, HTTP 503, no answer within the timeout -> nil") {
        for mode in ["text", "array", "unavailable", "silent"] {
            let server = try startServer(mode)
            let started = Date()
            let status = await StatusProbe.fetch(origin: server.origin, timeout: 0.5)
            try expect(status == nil, "\(mode): got \(String(describing: status))")
            try expect(Date().timeIntervalSince(started) < 2, "\(mode): took \(Date().timeIntervalSince(started)) s")
        }
    }
}
