// Antigravity CLI on the Accounts page, and its first-run setup as docs/work/0022-antigravity-first-run/
// contract.md describes it: the app asks once in its own window, hands the answer to the helper on standard
// input, shows each step while the helper runs, and names how it ended. The sentences, the consent's content
// and the flow are DSHProxyKit's (AntigravityCLISetup); this file shows them and starts the commands.

import DSHProxyKit
import SwiftUI

struct AntigravityCLIControls: View {
    @ObservedObject var store: AppStore

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Antigravity CLI").font(.headline)
            if store.antigravityCLI?.enabled == true {
                Text("Choose Refresh models to discover models available to your current CLI sign-in.")
            } else {
                Text("Choose Connect to use Google's official CLI for Harness. You see what setup will do and are asked once before anything starts. You can also enter /antigravity-setup in Harness chat.")
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let status = store.antigravityCLI {
                Text("\(status.installed ? "Installed" : "Not installed") · \(status.enabled ? "Enabled" : "Off")")
                if let executable = status.executable { Text(executable).textSelection(.enabled) }
                if !status.models.isEmpty { Text(status.models.map(\.name).joined(separator: ", ")) }
            }
            if !store.antigravityNote.isEmpty { Text(store.antigravityNote).font(.callout) }
            AntigravitySetupNote(store: store)
            HStack {
                Button("Check status") { Task { await store.runAntigravity(.status) } }
                if store.antigravityCLI?.enabled == true {
                    Button("Refresh models") { Task { await store.runAntigravity(.refresh) } }
                } else {
                    Button("Connect…") { Task { await store.setUpAntigravity() } }
                }
                Button("Turn off") { Task { await store.runAntigravity(.off) } }
            }.disabled(store.antigravityBusy || store.isSample)
            Text("Setup does not approve chat. In Harness, use Ask: approve each turn and each CLI permission request separately. The command and models require the DSHProxy plugin (listed as the video plugin). Enable it on the DeepSeek Harness tab; if you install it there, restart Harness.")
                .font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading).card()
        .task { await store.runAntigravity(.status) }
        .antigravityConsent(store, at: .accountsPage)
    }
}

/// While setup runs: the sentence for its current step and Cancel. Afterwards: how it ended and its one action.
struct AntigravitySetupNote: View {
    @ObservedObject var store: AppStore
    /// False where the surrounding sheet's own Done button is the Done action.
    var ownDone = true

    var body: some View {
        if store.antigravitySetup != nil {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small).accessibilityLabel("Antigravity CLI setup is running")
                Text(verbatim: store.antigravityProgress).font(.callout).fixedSize(horizontal: false, vertical: true)
                Button("Cancel") { store.antigravitySetup?.cancel() }
                    .accessibilityLabel("Cancel Antigravity CLI setup")
            }
        } else if let ending = store.antigravityEnding {
            // Google's own wording can be part of the sentence: plain text, never markup.
            Text(verbatim: ending.sentence).font(.callout).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            if ending.action.startsSetup || ownDone {
                Button(ending.action.label) { store.antigravityEndingAction() }
                    .disabled(store.antigravityBusy || store.isSample)
            }
        }
    }
}

/// The one question before setup, as a sheet on the window the person is using. Cancel is the default button
/// and the Escape action; nothing closes it but an answer.
struct AntigravityConsentSheet: View {
    @ObservedObject var store: AppStore
    let request: AntigravityConsentRequest

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            SheetTitle(title: request.content.title, symbol: "questionmark.circle")
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(request.content.steps.enumerated()), id: \.offset) { number, step in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: "\(number + 1).").monospacedDigit()
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: step.text).fixedSize(horizontal: false, vertical: true)
                            ForEach(step.details, id: \.self) { detail in
                                Text(verbatim: detail).font(.callout).foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                            }
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            HStack {
                // A button takes one shortcut: this unseen one gives Escape to Cancel, whose own is Return.
                Button(request.content.cancel) { answer(false) }
                    .keyboardShortcut(.cancelAction)
                    .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
                Spacer()
                Button(request.content.confirm) { answer(true) }
                Button(request.content.cancel) { answer(false) }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(22)
        .frame(width: 560)
        .interactiveDismissDisabled()
        .onExitCommand { answer(false) }
        // Taken away without an answer (its window went, the app is quitting): that is a no.
        .onDisappear { answer(false) }
    }

    private func answer(_ yes: Bool) { store.answerAntigravityConsent(yes, id: request.id) }
}

/// A question waiting for its answer, and the view that shows it.
struct AntigravityConsentRequest: Identifiable {
    enum Place { case signInSheet, accountsPage }
    let id = UUID()
    let content: AntigravityCLIConsent
    let place: Place
    let answer: (Bool) -> Void
}

/// Makes a view the one that shows the setup question asked at `place`, for as long as it is on screen.
struct AntigravityConsentHost: ViewModifier {
    @ObservedObject var store: AppStore
    let place: AntigravityConsentRequest.Place

    func body(content: Content) -> some View {
        content
            .sheet(item: Binding(get: { store.antigravityConsent.flatMap { $0.place == place ? $0 : nil } },
                                 set: { if $0 == nil { store.answerAntigravityConsent(false, place: place) } })) { request in
                AntigravityConsentSheet(store: store, request: request)
            }
            .onAppear { store.antigravityConsentPlaces.insert(place) }
            .onDisappear {
                store.antigravityConsentPlaces.remove(place)
                store.answerAntigravityConsent(false, place: place)
            }
    }
}

extension View {
    func antigravityConsent(_ store: AppStore, at place: AntigravityConsentRequest.Place) -> some View {
        modifier(AntigravityConsentHost(store: store, place: place))
    }
}

enum AntigravityAction { case status, refresh, off }

extension AppStore {
    /// Check status, Refresh models and Turn off. None of them asks anything or installs anything.
    func runAntigravity(_ action: AntigravityAction) async {
        guard !antigravityBusy, !isSample else { return }
        antigravityBusy = true
        defer { antigravityBusy = false }
        switch action {
        case .refresh:
            antigravityEnding = nil
            antigravityApproved = nil
            antigravityNote = "Refreshing models…"
            if let result = await AntigravityCLISetup.refresh(run: antigravityRequest) {
                antigravityCLI = result
                antigravityNote = result.enabled ? "Models refreshed." : "Antigravity CLI is off."
            } else {
                antigravityNote = "Could not refresh models. The list shown is from the last successful check."
            }
        case .status, .off:
            if action == .off {
                antigravityEnding = nil
                antigravityApproved = nil
            }
            antigravityNote = action == .status ? "Checking local status…" : "Turning off…"
            antigravityCLI = await antigravityRequest(["agy", action == .status ? "status" : "off"])
            antigravityNote = antigravityCLI == nil ? "Could not confirm the CLI setting. Check status to retry." : ""
        }
    }

    /// Connect… and the offer right after an Antigravity proxy sign-in (`reusingAnswer` false: always asks), and
    /// an ending's Set up…, Try again or Check again (`reusingAnswer` true: asks again unless a fresh plan has
    /// the digest already answered). Whatever happens here, the proxy account is not touched.
    func setUpAntigravity(reusingAnswer: Bool = false) async {
        guard !antigravityBusy, !isSample else { return }
        antigravityBusy = true
        defer { antigravityBusy = false }
        let approved = reusingAnswer ? antigravityApproved : nil
        antigravityNote = ""
        antigravityEnding = nil
        antigravityProgress = ""
        var started = false
        let outcome = await AntigravityCLISetup.run(approved: approved, command: { [self] arguments, input, onLine in
            if arguments == AntigravityCLISetup.setupArguments {
                started = true
                return await antigravityStream(arguments, input: input, onLine: onLine)
            }
            guard let reply = await cli(arguments, input: input, timeout: 30) else { return nil }
            return (reply.code, reply.stdout)
        }, ask: { [self] consent in
            await askAntigravity(consent)
        }, progress: { [weak self] sentence in
            // Lines arrive on a background thread, in order; the main queue keeps that order.
            DispatchQueue.main.async {
                guard let self, self.antigravitySetup != nil else { return }
                self.antigravityProgress = sentence
            }
        })
        antigravityProgress = ""
        antigravityApproved = outcome.approved
        antigravityEnding = outcome.ending
        if let ending = outcome.ending { addLog("Antigravity CLI: " + ending.sentence) }
        if let status = outcome.status {
            antigravityCLI = status
        } else if started || (outcome.ending == nil && antigravityCLI?.enabled != true) {
            // A run that was ended may have got part of the way, and an "already enabled" answer is news to
            // this page: show what is there now. Reading the status changes nothing.
            if let status = await antigravityRequest(["agy", "status"]) { antigravityCLI = status }
        }
    }

    /// The offer after an Antigravity proxy account was connected. The Accounts page may be reading the status
    /// at this moment; that is waited for. A setup already running or asking stays as it is.
    func offerAntigravityAfterSignIn() async {
        guard !isSample else { return }
        let deadline = Date().addingTimeInterval(150)
        while antigravityBusy && antigravitySetup == nil && antigravityConsent == nil && Date() < deadline {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        await setUpAntigravity()
    }

    /// The button under an ending: Done puts the note away, every other one starts setup again.
    func antigravityEndingAction() {
        guard let ending = antigravityEnding else { return }
        guard ending.action.startsSetup else {
            antigravityEnding = nil
            antigravityApproved = nil
            return
        }
        Task { await setUpAntigravity(reusingAnswer: true) }
    }

    /// Closing the sign-in sheet with its Done button is the Done of an ending that has no other action.
    func antigravityEndingSeen() {
        if antigravityEnding?.action.startsSetup == false { antigravityEndingAction() }
    }

    /// Answers the question on screen, once. With `id` or `place`, only if it is that question.
    func answerAntigravityConsent(_ yes: Bool, id: UUID? = nil, place: AntigravityConsentRequest.Place? = nil) {
        guard let request = antigravityConsent, id == nil || id == request.id, place == nil || place == request.place else { return }
        antigravityConsent = nil
        request.answer(yes)
    }

    /// Shows the question where the person is: on the sign-in sheet while it is open, otherwise on the Accounts
    /// page. With neither on screen nobody is asked, and that is a no.
    private func askAntigravity(_ consent: AntigravityCLIConsent) async -> Bool {
        let place: AntigravityConsentRequest.Place
        if antigravityConsentPlaces.contains(.signInSheet), sheet == .addAccount { place = .signInSheet }
        else if antigravityConsentPlaces.contains(.accountsPage), sheet == nil { place = .accountsPage }
        else { return false }
        guard antigravityConsent == nil, !quitting else { return false }
        return await withCheckedContinuation { continuation in
            antigravityConsent = AntigravityConsentRequest(content: consent, place: place) { continuation.resume(returning: $0) }
        }
    }

    private func antigravityRequest(_ arguments: [String]) async -> AntigravityCLIStatus? {
        let timeout: TimeInterval = arguments == AntigravityCLISetup.refreshArguments ? 120 : 30
        guard let reply = await cli(arguments, timeout: timeout) else { return nil }
        return AntigravityCLIStatus.read(code: reply.code, stdout: reply.stdout)
    }

    /// `agy setup --progress`: lines while it runs, Cancel through `antigravitySetup`, and at the latest after
    /// `AntigravityCLISetup.setupTimeout` the helper and everything it started is ended.
    private func antigravityStream(_ arguments: [String], input: String?, onLine: @escaping (String) -> Void) async -> AntigravityCLISetup.Reply? {
        guard let kit else { return nil }
        let command = StreamingCommand(runner: kit.runner)
        antigravitySetup = command
        busy += 1
        let result: CommandResult = await withCheckedContinuation { continuation in
            command.start(.dshproxy, arguments, input: input, timeout: AntigravityCLISetup.setupTimeout, onLine: onLine,
                          completion: { continuation.resume(returning: $0) })
        }
        busy -= 1
        antigravitySetup = nil
        return (result.code, result.stdout)
    }
}
