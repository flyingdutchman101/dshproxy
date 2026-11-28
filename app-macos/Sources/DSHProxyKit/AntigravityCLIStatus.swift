import Foundation

/// Successful reply from dshproxy agy status, connect or off.
public struct AntigravityCLIStatus: Decodable {
    public struct Model: Decodable {
        public let id: String
        public let name: String
    }
    public let installed: Bool
    public let enabled: Bool
    public let executable: String?
    public let models: [Model]

    private enum CodingKeys: String, CodingKey { case installed, enabled, executable, models }

    public init(from decoder: Decoder) throws {
        let object = try decoder.container(keyedBy: CodingKeys.self)
        installed = try object.decode(Bool.self, forKey: .installed)
        enabled = try object.decode(Bool.self, forKey: .enabled)
        executable = try object.decode(String?.self, forKey: .executable)
        models = try object.decode([Model].self, forKey: .models)
    }
}
