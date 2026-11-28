import DSHProxyKit
import SwiftUI

struct AntigravityCLIControls: View {
    @ObservedObject var store: AppStore
    @State private var status: AntigravityCLIStatus?
    @State private var busy = false
    @State private var message = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Antigravity CLI").font(.headline)
            Text("For first-time setup, enter /antigravity-setup in Harness chat. It guides you through sign-in and asks before installing the official CLI if needed. You normally do not need a terminal. For manual setup, install the official CLI, sign in with agy, then choose Connect here.")
            if let status {
                Text("\(status.installed ? "Installed" : "Not installed") · \(status.enabled ? "Enabled" : "Off")")
                if let executable = status.executable { Text(executable).textSelection(.enabled) }
                if !status.models.isEmpty { Text(status.models.map(\.name).joined(separator: ", ")) }
            }
            if !message.isEmpty { Text(message).font(.callout) }
            HStack {
                Button("Check status") { Task { await run("status") } }
                Button("Connect") { Task { await run("connect") } }
                Button("Turn off") { Task { await run("off") } }
            }.disabled(busy || store.isSample)
            Text("The command and models require the DSHProxy plugin (listed as the video plugin). Enable it on the DeepSeek Harness tab; if you install it there, restart Harness.")
                .font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading).card()
        .task { await run("status") }
    }

    @MainActor private func run(_ action: String) async {
        guard !busy, !store.isSample else { return }
        busy = true
        defer { busy = false }
        message = action == "connect" ? "Discovering models…" : action == "off" ? "Turning off…" : "Checking local status…"
        guard let result = await store.cli(["agy", action], timeout: action == "connect" ? 120 : 30), result.code == 0,
              let value = try? JSONDecoder().decode(AntigravityCLIStatus.self, from: Data(result.stdout.utf8)) else {
            status = nil
            message = action == "connect" ? "Could not confirm a connection. Check your agy sign-in, then try Connect again." : "Could not confirm the CLI setting. Check status to retry."
            return
        }
        status = value
        message = ""
    }
}
