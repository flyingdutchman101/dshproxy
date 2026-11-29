// What the app knows about `dshproxy agy …` (docs/work/0022-antigravity-first-run/contract.md): the replies
// (plan, status, progress lines), the consent shown for a plan, the sentence and the one action for each ending,
// and the setup flow itself. Nothing here shows anything or starts a process; the app supplies both.

import Foundation

/// Reply of `dshproxy agy plan`: what setup would do, and the digest that stands for a yes to exactly that.
/// Made only by decoding the helper's reply.
public struct AntigravityCLIPlan: Decodable, Equatable {
    /// The download setup would make; absent when a CLI is already on this computer.
    public struct Install: Decodable, Equatable {
        public let version: String
        public let url: String
        public let bytes: Int
        public let executable: String

        public init(version: String, url: String, bytes: Int, executable: String) {
            self.version = version
            self.url = url
            self.bytes = bytes
            self.executable = executable
        }
    }

    public let installed: Bool
    public let enabled: Bool
    public let executable: String
    public let install: Install?
    /// 64 hexadecimal digits.
    public let consent: String

    private enum CodingKeys: String, CodingKey { case installed, enabled, executable, install, consent }

    public init(from decoder: Decoder) throws {
        let object = try decoder.container(keyedBy: CodingKeys.self)
        installed = try object.decode(Bool.self, forKey: .installed)
        enabled = try object.decode(Bool.self, forKey: .enabled)
        executable = try object.decode(String.self, forKey: .executable)
        // The field must be there, as null or as the whole install: a plan that leaves it out is not shown.
        install = try object.decode(Install?.self, forKey: .install)
        consent = try object.decode(String.self, forKey: .consent)
        guard consent.utf8.count == 64, consent.utf8.allSatisfy({ ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) || ($0 >= 0x41 && $0 <= 0x46) }) else {
            throw DecodingError.dataCorruptedError(forKey: .consent, in: object, debugDescription: "The plan's digest is not 64 hexadecimal digits.")
        }
    }

    /// The plan `agy plan` printed; nil unless it exited 0 and its last line is a whole plan.
    public static func read(code: Int32?, stdout: String) -> AntigravityCLIPlan? {
        AntigravityCLISetup.lastLine(code: code, stdout: stdout)
    }
}

/// Successful reply from dshproxy agy status, setup, connect or off. `stage` (setup only) names how setup
/// ended; a name this app does not know is kept as it is and treated as "did not finish". `detail` is Google's
/// own short wording, shown as quoted plain text only.
public struct AntigravityCLIStatus: Decodable {
    public struct Model: Decodable {
        public let id: String
        public let name: String
    }
    public let installed: Bool
    public let enabled: Bool
    public let executable: String?
    public let models: [Model]
    public let stage: String?
    public let detail: String?

    private enum CodingKeys: String, CodingKey { case installed, enabled, executable, models, stage, detail }

    public init(from decoder: Decoder) throws {
        let object = try decoder.container(keyedBy: CodingKeys.self)
        installed = try object.decode(Bool.self, forKey: .installed)
        enabled = try object.decode(Bool.self, forKey: .enabled)
        executable = try object.decode(String?.self, forKey: .executable)
        models = try object.decode([Model].self, forKey: .models)
        stage = try object.decodeIfPresent(String.self, forKey: .stage)
        detail = try object.decodeIfPresent(String.self, forKey: .detail)
    }

    /// The status a command printed last; nil unless it exited 0 and its last line is a whole status. A
    /// non-zero exit, a killed helper and a last line that is something else all mean there is no status.
    public static func read(code: Int32?, stdout: String) -> AntigravityCLIStatus? {
        AntigravityCLISetup.lastLine(code: code, stdout: stdout)
    }
}

/// One `{"progress":"…"}` line of `agy setup --progress`.
public struct AntigravityCLIProgressLine: Decodable, Equatable {
    public let progress: String

    /// Nil for any line that is not a progress line (the final status line, for one).
    public init?(line: String) {
        guard let decoded = try? JSONDecoder().decode(AntigravityCLIProgressLine.self, from: Data(line.utf8)) else { return nil }
        self = decoded
    }

    /// What to show while this step runs; nil for a step this app does not know.
    public var sentence: String? { AntigravityCLISetup.progressSentence(progress) }
}

/// The one question before setup, built from the plan alone.
public struct AntigravityCLIConsent: Equatable {
    public struct Step: Equatable {
        public let text: String
        /// Lines under the step: where the download comes from, its size and where it goes, or the program used.
        public let details: [String]

        public init(text: String, details: [String] = []) {
            self.text = text
            self.details = details
        }
    }

    public let title = "Set up Google Antigravity CLI?"
    public let steps: [Step]
    /// The default button and the Escape action.
    public let cancel = "Cancel"
    public let confirm = "Set up"
    /// The plan's digest: a yes is a yes to this plan only.
    public let digest: String

    public init(plan: AntigravityCLIPlan) {
        let first: Step
        if let install = plan.install {
            first = Step(text: "Download and install Google Antigravity CLI \(install.version)",
                         details: ["Source: \(install.url)", "Download size: \(install.bytes) bytes", "Install at: \(install.executable)"])
        } else {
            first = Step(text: "Use the Google Antigravity CLI already installed", details: ["Program: \(plan.executable)"])
        }
        steps = [first,
                 Step(text: "Open Google's sign-in if you are not signed in. You sign in yourself; DSHProxy does not see your password."),
                 Step(text: "Read your account's model list."),
                 Step(text: "Send one short test message. This uses a little of your Google quota.")]
        digest = plan.consent
    }

    /// The steps as numbered text, detail lines indented under their step.
    public var message: String {
        steps.enumerated().map { number, step in
            (["\(number + 1). \(step.text)"] + step.details.map { "   " + $0 }).joined(separator: "\n")
        }.joined(separator: "\n")
    }
}

/// How a setup ended, for the person: one sentence and one action.
public struct AntigravityCLIEnding: Equatable {
    public enum Action: Equatable {
        case done, setUp, tryAgain, checkAgain

        public var label: String {
            switch self {
            case .done: return "Done"
            case .setUp: return "Set up\u{2026}"
            case .tryAgain: return "Try again"
            case .checkAgain: return "Check again"
            }
        }

        /// Every action but Done starts setup again.
        public var startsSetup: Bool { self != .done }
    }

    public let sentence: String
    public let action: Action
}

/// What the setup flow came to.
public struct AntigravityCLISetupOutcome {
    /// The helper's final status line, when setup ran and ended with one.
    public let status: AntigravityCLIStatus?
    /// What to tell the person; nil when the plan said the CLI is already enabled and nothing was asked or run.
    public let ending: AntigravityCLIEnding?
    /// The plan digest the person has said yes to, to hand to a retry as `approved`; nil after Cancel.
    public let approved: String?
}

public enum AntigravityCLISetup {
    /// What a command gave back: its exit code (nil when it was ended or never started) and standard output.
    public typealias Reply = (code: Int32?, stdout: String)

    public static let planArguments = ["agy", "plan"]
    /// `--progress` chooses the output format only. The answer travels on standard input, never here.
    public static let setupArguments = ["agy", "setup", "--progress"]
    public static let refreshArguments = ["agy", "connect"]
    /// Sign-in has no deadline of its own; this is the only one.
    public static let setupTimeout: TimeInterval = 30 * 60

    /// Standard input for `agy setup --progress`: the answer to the plan with this digest.
    public static func input(consent digest: String) -> String {
        let encoded = (try? JSONEncoder().encode(["consent": digest])).map { String(decoding: $0, as: UTF8.self) }
        return encoded ?? "{\"consent\":\"\"}"
    }

    /// The sentence for a `progress` value; nil for a value this app does not know.
    public static func progressSentence(_ progress: String) -> String? {
        switch progress {
        case "installing": return "Downloading and installing Google's CLI\u{2026}"
        case "checking": return "Checking the CLI\u{2026}"
        case "signing-in": return "Waiting for you to sign in to Google in your browser\u{2026}"
        case "testing": return "Sending a test message\u{2026}"
        default: return nil
        }
    }

    /// The sentence and action for a stage. No stage, or one this app does not know, is "did not finish".
    /// `detail` is used by `test-failed` only, as quoted plain text.
    public static func ending(stage: String?, detail: String? = nil) -> AntigravityCLIEnding {
        switch stage {
        case "ready":
            return AntigravityCLIEnding(sentence: "Antigravity CLI is ready. In Harness, choose Antigravity CLI (DSHProxy) in the model picker.", action: .done)
        case "test-failed":
            let quoted = (detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return AntigravityCLIEnding(sentence: "Connected, but Google did not answer the test message as expected"
                                            + (quoted.isEmpty ? "" : ": \u{201C}\(quoted)\u{201D}") + ". Try a message in Harness.", action: .done)
        case "plugin-missing":
            return AntigravityCLIEnding(sentence: "Connected, but Harness does not have the DSHProxy plugin yet. Install it on the DeepSeek Harness tab, then restart Harness.", action: .done)
        case "declined":
            return AntigravityCLIEnding(sentence: "Antigravity CLI was not set up. Your proxy account is unchanged.", action: .setUp)
        case "changed":
            return AntigravityCLIEnding(sentence: "Something changed while setup was starting. Try again.", action: .tryAgain)
        case "busy":
            return AntigravityCLIEnding(sentence: "Another Antigravity CLI setup is already running.", action: .done)
        case "install-failed":
            return AntigravityCLIEnding(sentence: "Google's CLI could not be downloaded or installed. Check your connection and try again.", action: .tryAgain)
        case "repair-needed":
            return AntigravityCLIEnding(sentence: "The agy program already on this computer could not be verified. Reinstall Google Antigravity CLI, then try again.", action: .tryAgain)
        case "sign-in-needed":
            return AntigravityCLIEnding(sentence: "Google sign-in did not finish. Try again and complete the sign-in in your browser.", action: .tryAgain)
        case "verification-needed":
            return AntigravityCLIEnding(sentence: "Google needs you to verify your account before it will answer. Open Terminal, run agy, follow \u{201C}Verify your account\u{201D}, then check again.", action: .checkAgain)
        case "no-models":
            return AntigravityCLIEnding(sentence: "Google's CLI is installed but could not list your account's models. Try again.", action: .tryAgain)
        default:
            return AntigravityCLIEnding(sentence: "Setup did not finish. Check status, then try again. Your proxy account is unchanged.", action: .tryAgain)
        }
    }

    /// Refresh models: re-reads the model list of an enabled CLI. Nil when that could not be confirmed, so the
    /// caller keeps the list it has.
    @MainActor public static func refresh(run: ([String]) async -> AntigravityCLIStatus?) async -> AntigravityCLIStatus? {
        await run(refreshArguments)
    }

    /// The whole setup, from the plan to the ending.
    ///
    /// 1. `command(["agy", "plan"], nil, …)`. No readable plan: did not finish, nothing else happens. A plan
    ///    that says `enabled`: stop, with no ending, nothing asked and nothing run.
    /// 2. `ask` with the consent for that plan, unless `approved` (the digest of an answer already given) is
    ///    this plan's digest. A no runs nothing and ends as `declined`.
    /// 3. `command(["agy", "setup", "--progress"], {"consent":"<digest>"}, onLine)`: the digest goes on standard
    ///    input and nowhere else. Each progress line the command hands to `onLine` reaches `progress` as its
    ///    sentence, on the thread the command delivers lines on. The reply's last line is the final status;
    ///    anything else (nothing, a non-zero exit, an ended helper) is "did not finish".
    @MainActor public static func run(approved: String? = nil,
                                      command: (_ arguments: [String], _ input: String?, _ onLine: @escaping (String) -> Void) async -> Reply?,
                                      ask: (AntigravityCLIConsent) async -> Bool,
                                      progress: @escaping (String) -> Void) async -> AntigravityCLISetupOutcome {
        let offered = await command(planArguments, nil, { _ in })
        guard let plan = AntigravityCLIPlan.read(code: offered?.code, stdout: offered?.stdout ?? "") else {
            return AntigravityCLISetupOutcome(status: nil, ending: ending(stage: nil), approved: approved)
        }
        if plan.enabled { return AntigravityCLISetupOutcome(status: nil, ending: nil, approved: nil) }
        if approved != plan.consent {
            guard await ask(AntigravityCLIConsent(plan: plan)) else {
                return AntigravityCLISetupOutcome(status: nil, ending: ending(stage: "declined"), approved: nil)
            }
        }
        let reply = await command(setupArguments, input(consent: plan.consent), { line in
            if let sentence = AntigravityCLIProgressLine(line: line)?.sentence { progress(sentence) }
        })
        let status = AntigravityCLIStatus.read(code: reply?.code, stdout: reply?.stdout ?? "")
        return AntigravityCLISetupOutcome(status: status, ending: ending(stage: status?.stage, detail: status?.detail), approved: plan.consent)
    }

    /// The last line that is not blank, decoded; nil unless the command exited 0.
    static func lastLine<T: Decodable>(code: Int32?, stdout: String) -> T? {
        guard code == 0, let line = stdout.split(whereSeparator: \.isNewline).last(where: { !$0.allSatisfy(\.isWhitespace) }) else { return nil }
        return try? JSONDecoder().decode(T.self, from: Data(line.utf8))
    }
}
