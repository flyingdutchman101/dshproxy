import Foundation

/// A voice model as `dshproxy voice list` names it.
public struct VoiceModel: Equatable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// The `voice` subcommand that uses it: tts, transcribe, live or change.
    public var operation: String
    public init(id: String, name: String, operation: String) { self.id = id; self.name = name; self.operation = operation }
    /// Whether the Voice page shows its note on medical use: `medical` is one of the underscore-separated
    /// parts of the ID, as on Windows. Node's list has no field for it.
    public var isMedical: Bool { id.split(separator: "_", omittingEmptySubsequences: false).contains("medical") }
}

/// The models come from `voice list`, in Node's order, so the app holds no list of its own.
public enum VoiceModels {
    public static let listArguments = ["voice", "list"]
    /// The subcommands this app knows how to send.
    static let operations: Set<String> = ["tts", "transcribe", "live", "change"]
    /// What the Voice page says instead of offering a model when the list cannot be read.
    public static let unreadable = "DSHProxy could not list the voice models, so none is offered."

    /// Reads what `voice list` prints. Fields this app does not know are ignored; a model Node marks as not
    /// supported, or with an operation this app cannot send, is left out.
    public static func parse(_ text: String) -> Result<[VoiceModel], KitError> {
        guard let data = text.data(using: .utf8), let parsed = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            return .failure(KitError("DSHProxy did not answer with JSON."))
        }
        guard let root = parsed as? [String: Any], let list = root["models"] as? [Any] else { return .failure(KitError("The answer has no list of voice models.")) }
        var models: [VoiceModel] = []
        for item in list {
            let entry = JSONValue.dictionary(item)
            let id = JSONValue.string(entry["id"]), operation = JSONValue.string(entry["operation"])
            guard VideoSettings.isName(id), operations.contains(operation), JSONValue.bool(entry["supported"]),
                  !models.contains(where: { $0.id == id }) else { continue }
            models.append(VoiceModel(id: id, name: JSONValue.string(entry["name"]), operation: operation))
        }
        if models.isEmpty { return .failure(KitError("The answer lists no voice model.")) }
        return .success(models)
    }

    public static func read(code: Int32?, stdout: String, stderr: String) -> Result<[VoiceModel], KitError> {
        guard code == 0 else { return .failure(KitError(VideoSettings.failure(code: code, stderr: stderr))) }
        return parse(stdout)
    }
}

/// Explicit file-based requests; constructing arguments performs no network or disk work.
public enum VoiceRequest {
    public static func arguments(model: VoiceModel, speaker: String, input: String, output: String) -> [String]? {
        let operation = model.operation
        guard VideoSettings.isName(model.id), VoiceModels.operations.contains(operation),
              input.hasPrefix("/"), output.hasPrefix("/"), input != output else { return nil }
        var args = ["voice", operation, model.id]
        if operation != "transcribe" && operation != "live" {
            guard !speaker.isEmpty, speaker.count <= 128, speaker.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else { return nil }
            args += ["--voice", speaker]
        }
        args += [operation == "tts" ? "--text-file" : "--input", input, "--output", output, "--confirm-charge"]
        return args
    }
}
