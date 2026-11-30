import AppKit
import DSHProxyKit
import SwiftUI

extension AppStore {
    /// Reads the models from `voice list` (local: it contacts no one). Not in render mode, where the sample is set.
    func loadVoiceModels() async {
        guard kit != nil else { return }
        guard let result = await cli(VoiceModels.listArguments, timeout: 20) else { return }
        switch VoiceModels.read(code: result.code, stdout: result.stdout, stderr: result.stderr) {
        case .failure(let error):
            voiceModels = nil
            voiceModelsError = VoiceModels.unreadable
            addLog("Voice: could not list the voice models: " + error.description, .warn)
        case .success(let models):
            voiceModels = models
            voiceModelsError = nil
        }
    }
}

/// File-based voice operations only. Opening this view never contacts ElevenLabs.
struct VoicePage: View {
    @ObservedObject var store: AppStore
    @State private var modelID = ""
    @State private var speaker = ""
    @State private var input = ""
    @State private var output = ""
    @State private var busy = false
    @State private var result = "Nothing has been sent."
    /// The chosen model; the first in Node's order until one is picked.
    private var model: VoiceModel? { store.voiceModels?.first { $0.id == modelID } ?? store.voiceModels?.first }
    private var operation: String { model?.operation ?? "" }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("ElevenLabs Voice").font(.title2.bold())
                ProviderPickerControls(store: store, voice: true)
                Text("Uses the same elevenlabs API key as Video. No automatic generation, retry or provider fallback. Your input is sent only after you confirm a paid request.").foregroundStyle(.secondary)
                Button("Manage shared ElevenLabs key") { store.go(.video, .apiKeys) }
                Link("Browse official ElevenLabs voice library", destination: URL(string: "https://elevenlabs.io/app/voice-library")!)
                if let models = store.voiceModels {
                    Picker("Model", selection: Binding(get: { model?.id ?? "" }, set: { modelID = $0 })) {
                        ForEach(models) { Text($0.id).tag($0.id) }
                    }
                } else {
                    Text(store.voiceModelsError ?? "Reading the voice models\u{2026}").foregroundStyle(store.voiceModelsError == nil ? Color.secondary : Color.red)
                }
                if operation == "live" { Text("Live transcription input: raw PCM16 little-endian, mono, 16 kHz; 2 to 30 seconds. No speaker ID required.").foregroundStyle(.secondary) }
                // Node's list has no field for this; the medical model is the one whose ID says so.
                if model?.id.contains("medical") == true { Text("Medical use requires appropriate agreements, including a BAA for PHI. Provider retention defaults apply; this app makes no compliance guarantee.").foregroundStyle(.orange) }
                if model != nil && operation != "transcribe" && operation != "live" { TextField("Speaker / voice ID (not the model)", text: $speaker) }
                HStack {
                    TextField(operation == "tts" ? "UTF-8 text file" : "Audio file", text: $input)
                    Button("Choose input…") {
                        let panel = NSOpenPanel(); panel.canChooseDirectories = false
                        if panel.runModal() == .OK { input = panel.url?.path ?? "" }
                    }
                }
                HStack {
                    TextField("Output file path", text: $output)
                    Button("Choose output…") {
                        let panel = NSSavePanel(); panel.nameFieldStringValue = (operation == "transcribe" || operation == "live") ? "transcript.json" : "speech.mp3"
                        if panel.runModal() == .OK { output = panel.url?.path ?? "" }
                    }
                }
                Text("Output must be a new file. Transcription uses audio; TTS uses a text file and a separate speaker ID; voice changing uses audio and a target speaker.").font(.callout).foregroundStyle(.secondary)
                Button(busy ? "Request in progress…" : "Review paid request…") { Task { await submit() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy || store.isSample || model == nil || input.isEmpty || output.isEmpty || (operation != "transcribe" && operation != "live" && speaker.isEmpty))
                Text(result).textSelection(.enabled)
            }.padding(24).disabled(busy)
        }
        .task { if store.voiceModels == nil { await store.loadVoiceModels() } }
    }
    private func submit() async {
        guard !busy, !store.isSample, let model else { return }
        guard FileManager.default.fileExists(atPath: input), !FileManager.default.fileExists(atPath: output),
              let args = VoiceRequest.arguments(model: model, speaker: speaker, input: input, output: output) else {
            result = "Choose an existing input, a new absolute output path, and a valid speaker ID when required."
            return
        }
        busy = true
        defer { busy = false }
        guard await store.confirm("Paid ElevenLabs request", "Send this input to ElevenLabs using \(model.id)?\n\nInput: \(input)\nOutput: \(output)\n\nCharges depend on your ElevenLabs account. This is not a price quote. The request is sent once; an uncertain result is never retried automatically.", yes: "Send paid request") else { return }
        guard let answer = await store.cli(args, timeout: 180) else { result = "No result. Check your ElevenLabs history before trying again."; return }
        result = answer.code == 0 ? AppStore.text(answer) : "Request did not complete successfully. Check ElevenLabs history before retrying.\n" + AppStore.text(answer)
    }
}
