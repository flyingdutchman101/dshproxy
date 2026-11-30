// KitChecks, 1. Locations.find. Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

let missingCheckout = "DSHProxy.app does not know where the DSHProxy folder is. Build it again with app-macos/build.sh in that folder."

let missingNode = "Node.js was not found. Install Node.js 22 or later."

func findError(_ body: () throws -> Locations) -> String? {
    do { _ = try body(); return nil } catch { return "\(error)" }
}

@MainActor func checkLocations() async {
    await check("API catalog: readiness, custom providers, regions, warnings and search") {
        let shown = try contractDisplay()
        let statuses = ["ready", "needsKey", "otherRegion", "catalogOnly"]
        let catalog = try APICatalog.parse(["models": statuses.map {
            ["id": "synthetic-\($0)", "provider": "custom-example", "status": $0, "regions": ["eu"]] as [String: Any]
        }, "warnings": ["Synthetic refresh warning"]])
        try expectEqual(catalog.models.map { $0.status.rawValue }, statuses, "exact readiness")
        let routed = try APICatalog.parse(["models": ["openrouter/moonshotai/kimi", "qwen/glm-5.3", "custom/model"].map { ["id": $0, "provider": String($0.split(separator: "/")[0]), "status": "ready", "regions": []] as [String: Any] }, "warnings": []])
        try expect(routed.models[0].matches("Moonshot AI", shown) && routed.models[1].matches("Z.ai", shown), "search attributed publishers")
        try expectEqual(catalog.warnings, ["Synthetic refresh warning"], "warnings")
        try expect(catalog.models.allSatisfy { $0.matches("CUSTOM", shown) && $0.matches("eu", shown) && !$0.matches("absent", shown) }, "search includes custom providers and regions")
        try expectEqual(catalog.models.last?.status.guidance(shown), "Catalog only — not currently available to route", "catalog-only guidance")
        do {
            _ = try APICatalog.parse(["models": [["id": "x", "provider": "x", "status": "unknown", "regions": []]], "warnings": []])
            throw CheckFailure(description: "Unknown readiness accepted")
        } catch is DecodingError { }
    }

    await check("Locations: checkout from DSHPROXY_CHECKOUT, then from the recorded path, missing -> the sentence") {
        let base = try temporaryFolder("locations")
        let fromVariable = base.appendingPathComponent("from variable")
        let recorded = base.appendingPathComponent("recorded")
        let empty = base.appendingPathComponent("empty")
        try write("", to: fromVariable.appendingPathComponent("bin/dshproxy.js"))
        try write("", to: recorded.appendingPathComponent("bin/dshproxy.js"))
        try fm.createDirectory(at: empty, withIntermediateDirectories: true)
        let nodeFolder = base.appendingPathComponent("node")
        try write("#!/bin/sh\n", to: nodeFolder.appendingPathComponent("node"), executable: true)
        let home = base.appendingPathComponent("user")

        let a = try Locations.find(environment: ["DSHPROXY_CHECKOUT": fromVariable.path, "PATH": nodeFolder.path], recordedCheckout: recorded.path, nodeFolders: [], homeDirectory: home)
        try expectEqual(a.checkout.path, fromVariable.path, "checkout from the variable")
        let b = try Locations.find(environment: ["PATH": nodeFolder.path], recordedCheckout: recorded.path, nodeFolders: [], homeDirectory: home)
        try expectEqual(b.checkout.path, recorded.path, "checkout from the recorded path")
        let c = findError { try Locations.find(environment: ["DSHPROXY_CHECKOUT": empty.path, "PATH": nodeFolder.path], recordedCheckout: nil, nodeFolders: [], homeDirectory: home) }
        try expectEqual(c, missingCheckout, "folder without bin/dshproxy.js")
        let d = findError { try Locations.find(environment: ["PATH": nodeFolder.path], recordedCheckout: nil, nodeFolders: [], homeDirectory: home) }
        try expectEqual(d, missingCheckout, "nothing recorded")
    }

    await check("Locations: node from PATH (first executable file), from the Homebrew folders when PATH lacks it, missing -> the sentence") {
        let base = try temporaryFolder("node")
        let checkout = base.appendingPathComponent("checkout")
        try write("", to: checkout.appendingPathComponent("bin/dshproxy.js"))
        let notExecutable = base.appendingPathComponent("plain")
        try write("", to: notExecutable.appendingPathComponent("node"))
        let directory = base.appendingPathComponent("dir")
        try fm.createDirectory(at: directory.appendingPathComponent("node"), withIntermediateDirectories: true)
        let first = base.appendingPathComponent("first")
        let second = base.appendingPathComponent("second")
        let brew = base.appendingPathComponent("brew")
        for folder in [first, second, brew] { try write("#!/bin/sh\n", to: folder.appendingPathComponent("node"), executable: true) }
        let nowhere = base.appendingPathComponent("nowhere")
        let home = base.appendingPathComponent("user")

        let path = [nowhere.path, notExecutable.path, directory.path, first.path, second.path].joined(separator: ":")
        let a = try Locations.find(environment: ["PATH": path], recordedCheckout: checkout.path, nodeFolders: [brew.path], homeDirectory: home)
        try expectEqual(a.node.path, first.appendingPathComponent("node").path, "node from PATH")
        let b = try Locations.find(environment: ["PATH": "\(nowhere.path):\(notExecutable.path)"], recordedCheckout: checkout.path, nodeFolders: [nowhere.path, brew.path], homeDirectory: home)
        try expectEqual(b.node.path, brew.appendingPathComponent("node").path, "node from the Homebrew folders")
        let c = try Locations.find(environment: [:], recordedCheckout: checkout.path, nodeFolders: [brew.path], homeDirectory: home)
        try expectEqual(c.node.path, brew.appendingPathComponent("node").path, "node without PATH")
        let d = findError { try Locations.find(environment: ["PATH": directory.path], recordedCheckout: checkout.path, nodeFolders: [nowhere.path, notExecutable.path], homeDirectory: home) }
        try expectEqual(d, missingNode, "no node anywhere")
        try expectEqual(Locations.defaultNodeFolders, ["/opt/homebrew/bin", "/usr/local/bin"], "default node folders")
    }

    await check("Locations: home from DSHPROXY_HOME, else ~/.dshproxy") {
        let base = try temporaryFolder("home")
        let checkout = base.appendingPathComponent("checkout")
        try write("", to: checkout.appendingPathComponent("bin/dshproxy.js"))
        let nodeFolder = base.appendingPathComponent("node")
        try write("#!/bin/sh\n", to: nodeFolder.appendingPathComponent("node"), executable: true)
        let user = base.appendingPathComponent("user")
        let data = base.appendingPathComponent("my data")
        let a = try Locations.find(environment: ["PATH": nodeFolder.path, "DSHPROXY_HOME": data.path], recordedCheckout: checkout.path, homeDirectory: user)
        try expectEqual(a.home.path, data.path, "home from DSHPROXY_HOME")
        let b = try Locations.find(environment: ["PATH": nodeFolder.path], recordedCheckout: checkout.path, homeDirectory: user)
        try expectEqual(b.home.path, user.appendingPathComponent(".dshproxy").path, "default home")
    }
}
