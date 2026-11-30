import Foundation

// How Node's values read on screen: `display` in `status --json`, built by src/display.js. The app holds no copy
// of these tables, so a model, reason or route Node adds shows up without a new app. Reading is tolerant: a
// field this app does not know is ignored, and a key Node does not name (or a whole `display` missing, from an
// older checkout) falls back to the raw key or code, as the pages did before for values they did not know.

public struct DisplayContract: Equatable {
    public struct Service: Equatable {
        public var name: String?
        public var description: String?
    }

    /// Per cent left below which a limit turns amber and red (strictly below).
    public struct Limits: Equatable {
        public var lowBelow: Double
        public var criticalBelow: Double
    }

    public struct Route: Equatable {
        public var label: String?
        /// A key of `units`.
        public var unit: String?
    }

    public struct VideoModelInfo: Equatable {
        public var name: String?
        /// Only where Node's catalog itself names the vendor.
        public var company: String?
    }

    /// Reason code → the Models page's sentence.
    public var reasons: [String: String] = [:]
    /// Account key → service name and sign-in tile line.
    public var services: [String: Service] = [:]
    public var limits: Limits?
    /// API catalog: provider key → name, publisher key → name, OpenRouter namespace → publisher key, status → guidance.
    public var apiProviders: [String: String] = [:]
    public var publishers: [String: String] = [:]
    public var openRouterAliases: [String: String] = [:]
    public var guidance: [String: String] = [:]
    /// Unit key → what "Billed in" says.
    public var units: [String: String] = [:]
    /// Video route key → label and unit.
    public var routes: [String: Route] = [:]
    public var videoModels: [String: VideoModelInfo] = [:]

    /// Nothing known: every lookup gives the raw key or code.
    public static let none = DisplayContract()

    public init() {}

    /// Reads `display`; anything not of the agreed shape is left out, never an error.
    public static func read(_ value: Any?) -> DisplayContract {
        let root = JSONValue.dictionary(value)
        var read = DisplayContract()
        read.reasons = strings(root["reasons"])
        for (key, item) in JSONValue.dictionary(root["services"]) {
            guard let entry = item as? [String: Any] else { continue }
            read.services[key] = Service(name: JSONValue.text(entry["name"]), description: JSONValue.text(entry["description"]))
        }
        let limits = JSONValue.dictionary(root["limits"])
        if let low = JSONValue.number(limits["lowBelow"]), let critical = JSONValue.number(limits["criticalBelow"]) {
            read.limits = Limits(lowBelow: low, criticalBelow: critical)
        }
        let catalog = JSONValue.dictionary(root["apiCatalog"])
        read.apiProviders = strings(catalog["providers"])
        let publishers = JSONValue.dictionary(catalog["publishers"])
        read.publishers = strings(publishers["names"])
        read.openRouterAliases = strings(publishers["openRouterAliases"])
        read.guidance = strings(catalog["status"])
        read.units = strings(root["units"])
        let video = JSONValue.dictionary(root["video"])
        for (key, item) in JSONValue.dictionary(video["routeInfo"]) {
            guard let entry = item as? [String: Any] else { continue }
            read.routes[key] = Route(label: JSONValue.text(entry["label"]), unit: JSONValue.text(entry["unit"]))
        }
        for (key, item) in JSONValue.dictionary(video["models"]) {
            guard let entry = item as? [String: Any] else { continue }
            read.videoModels[key] = VideoModelInfo(name: JSONValue.text(entry["name"]), company: JSONValue.text(entry["company"]))
        }
        return read
    }

    /// The string values of an object; other values are skipped.
    private static func strings(_ value: Any?) -> [String: String] {
        var result: [String: String] = [:]
        for (key, item) in JSONValue.dictionary(value) { if let text = item as? String, !text.isEmpty { result[key] = text } }
        return result
    }

    // MARK: Chat

    /// The Models page's Status column.
    public func reason(_ code: String) -> String { reasons[code] ?? code }

    /// The Models page's Service column.
    public func serviceName(_ account: String) -> String { services[account]?.name ?? account }

    /// The sign-in tile's second line; "" when Node gives none.
    public func serviceDescription(_ account: String) -> String { services[account]?.description ?? "" }

    /// The colour level of a limit with `left` per cent left. Without thresholds from Node nothing is coloured.
    public func level(left: Double) -> LimitLevel {
        guard let limits else { return .ok }
        if left < limits.criticalBelow { return .critical }
        return left < limits.lowBelow ? .low : .ok
    }

    // MARK: Video

    public func routeLabel(_ route: String) -> String { routes[route]?.label ?? route }

    /// The label with the exact name that is saved.
    public func routeName(_ route: String) -> String {
        let label = routeLabel(route)
        return label == route ? route : label + " \u{B7} " + route
    }

    /// What a route bills in; the app never converts between them.
    public func units(route: String) -> String {
        if let unit = routes[route]?.unit, let label = units[unit] { return label }
        return units["unknown"] ?? "units not known to this app"
    }

    /// The company behind a video model, or nil when Node's catalog does not name one.
    public func company(model: String) -> String? { videoModels[model]?.company }
}
