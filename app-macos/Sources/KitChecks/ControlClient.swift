// KitChecks, 4. ControlClient. Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

func controlError(_ body: () async throws -> [String: Any]) async -> ControlError? {
    do { _ = try await body(); return nil } catch let error as ControlError { return error } catch { return nil }
}

@MainActor func checkControlClient() async {
    await check("ControlClient: token from the file (read fresh) in x-dshproxy-token, no Origin, JSON body, query") {
        let server = try startServer()
        let home = try temporaryFolder("control")
        let tokenFile = home.appendingPathComponent("control.token")
        let first = String(repeating: "a1", count: 32), second = String(repeating: "b2", count: 32)
        try write(first + "\n", to: tokenFile)
        let client = ControlClient(origin: server.origin, home: home)
        let echo = try await client.call("POST", "echo", body: ["file": "acct one.json", "disabled": true])
        try expectEqual(echo["method"] as? String, "POST", "method")
        try expectEqual(echo["url"] as? String, "/dshproxy/control/echo", "path")
        let headers = echo["headers"] as? [String: Any] ?? [:]
        try expectEqual(headers["x-dshproxy-token"] as? String, first, "token header")
        try expect(headers["origin"] == nil, "an Origin header was sent")
        try expect((headers["content-type"] as? String ?? "").hasPrefix("application/json"), "content type \(String(describing: headers["content-type"]))")
        let body = try JSONSerialization.jsonObject(with: Data((echo["body"] as? String ?? "").utf8)) as? [String: Any] ?? [:]
        try expectEqual(body["file"] as? String, "acct one.json", "body file")
        try expectEqual(body["disabled"] as? Bool, true, "body disabled")

        try write(second, to: tokenFile)
        let get = try await client.call("GET", "echo", query: ["id": "a b&c=d"])
        try expectEqual(get["method"] as? String, "GET", "method")
        try expectEqual((get["headers"] as? [String: Any])?["x-dshproxy-token"] as? String, second, "token read again")
        let url = URLComponents(string: "http://x" + (get["url"] as? String ?? ""))
        try expectEqual(url?.path, "/dshproxy/control/echo", "path")
        try expectEqual(url?.queryItems?.first { $0.name == "id" }?.value, "a b&c=d", "query id")
        try expectEqual(get["body"] as? String, "", "GET body")
    }

    await check("ControlClient: no token file -> .notRunning without a request; nothing listening -> .noAnswer") {
        let server = try startServer()
        let home = try temporaryFolder("control")
        let error = await controlError { try await ControlClient(origin: server.origin, home: home).call("POST", "echo", body: [:]) }
        try expectEqual(error, .notRunning, "no token file")
        try expectEqual(error?.description, "The gateway is not running. Press Start first.", "sentence")
        try expectEqual(server.requests().count, 0, "requests made")
        try write(String(repeating: "c3", count: 32), to: home.appendingPathComponent("control.token"))
        let started = Date()
        let silent = await controlError { try await ControlClient(origin: silentOrigin(), home: home).call("GET", "limits", timeout: 3) }
        try expectEqual(silent, .noAnswer, "nothing listening")
        try expectEqual(silent?.description, "The gateway did not answer. Is it running?", "sentence")
        try expect(Date().timeIntervalSince(started) < 2, "took \(Date().timeIntervalSince(started)) s")
    }

    await check("ControlClient: 4xx {error} -> .refused(error); other refusals -> .refused(\"The gateway refused (HTTP n).\")") {
        let server = try startServer()
        let home = try temporaryFolder("control")
        try write(String(repeating: "d4", count: 32), to: home.appendingPathComponent("control.token"))
        let client = ControlClient(origin: server.origin, home: home)
        let refused = await controlError { try await client.call("POST", "refuse", body: ["file": "x"]) }
        try expectEqual(refused, .refused("That account is not known."), "4xx with error")
        try expectEqual(refused?.description, "That account is not known.", "sentence")
        let teapot = await controlError { try await client.call("GET", "teapot") }
        try expectEqual(teapot, .refused("The gateway refused (HTTP 418)."), "4xx without JSON")
    }
}
