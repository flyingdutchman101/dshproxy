import Foundation

public struct APICatalog: Decodable {
    public let models: [APICatalogModel]
    public let warnings: [String]

    public static func parse(_ object: [String: Any]) throws -> APICatalog {
        try JSONDecoder().decode(APICatalog.self, from: JSONSerialization.data(withJSONObject: object))
    }
}

public struct APICatalogModel: Decodable, Identifiable {
    public let id: String
    public let provider: String
    public let status: Readiness
    public let regions: [String]
    public let contextWindow: Double?
    public let maxTokens: Double?
    public let efforts: [String]?

    /// Strict on purpose: a status this app does not know refuses the whole catalog.
    public enum Readiness: String, Decodable {
        case ready, needsKey, otherRegion, catalogOnly
        /// Node's guidance sentence, or the status itself.
        public func guidance(_ display: DisplayContract) -> String { display.guidance[rawValue] ?? rawValue }
    }

    /// The "Via (API)" column: Node's name for the provider, as the API keys page shows it.
    public func via(_ display: DisplayContract) -> String { display.apiProviders[provider] ?? provider }
    private var upstreamID: String { id.hasPrefix(provider + "/") ? String(id.dropFirst(provider.count + 1)) : id }
    public var modelName: String {
        if provider == "openrouter", let slash = upstreamID.firstIndex(of: "/") { return String(upstreamID[upstreamID.index(after: slash)...]) }
        return upstreamID
    }
    /// Who made the model. Which key to look up is this app's rule; the names are Node's.
    public func publisher(_ display: DisplayContract) -> String? {
        var key = provider
        if provider == "openrouter" {
            guard let namespace = upstreamID.split(separator: "/", maxSplits: 1).first, upstreamID.contains("/") else { return nil }
            key = display.openRouterAliases[String(namespace)] ?? String(namespace)
            return display.publishers[key] ?? key
        }
        if provider == "qwen" {
            if upstreamID.hasPrefix("glm-") { key = "zai" } else if upstreamID.hasPrefix("deepseek-") { key = "deepseek" } else if upstreamID.hasPrefix("qwen") { key = "alibaba" } else { return nil }
        }
        if provider == "gemini" { key = "google" }
        // Without names from Node (an older checkout) the key stands in, as for an unknown OpenRouter namespace.
        return display.publishers.isEmpty ? key : display.publishers[key]
    }

    public func matches(_ search: String, _ display: DisplayContract) -> Bool {
        search.isEmpty || ([id, provider, via(display), publisher(display) ?? "", status.rawValue, status.guidance(display)] + regions)
            .contains { $0.localizedCaseInsensitiveContains(search) }
    }
}
