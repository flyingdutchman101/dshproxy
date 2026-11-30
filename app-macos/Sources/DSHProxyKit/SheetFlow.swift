// The rule for a sheet that can overlap with another: docs/work/0034-mac-sheet-flow/spec.md. One value
// that knows which sheet is up and who showed it, so the Apply task cannot replace or close a sheet the
// person opened from the menu bar or a page button. The app keeps its `sheet` as it was and tells this
// model what it did; every other sheet site still writes `sheet` directly (the person's actions).

/// Who showed the sheet that is up.
public enum SheetActor: Equatable {
    /// The Apply task's own steps (busy, result). It may replace only a sheet it showed.
    case task
    /// The person: a menu bar item, a page button. Their sheet is theirs.
    case person
    /// A yes/no question the task waits on (the Apply checklist, the wait for DeepSeek Harness to quit).
    case decision
}

/// Decides who may show and clear the sheet on screen.
public struct SheetFlow: Equatable {
    /// The sheet that is up and who showed it.
    public struct Shown: Equatable {
        public let id: String
        public let by: SheetActor

        public init(id: String, by: SheetActor) {
            self.id = id
            self.by = by
        }
    }

    public private(set) var current: Shown?

    public init() {}

    /// Whether `actor` may put a sheet on screen: the person always; the task only over nothing or its own
    /// sheet; a decision over nothing, the task's sheet or another decision's.
    public func allows(_ actor: SheetActor) -> Bool {
        guard let current else { return true }
        switch (current.by, actor) {
        case (_, .person): return true
        case (.task, .task), (.task, .decision), (.decision, .decision): return true
        case (.person, .task), (.person, .decision), (.decision, .task): return false
        }
    }

    /// Puts `id` up when `actor` may, and says whether it did. A refused step is not an error: its caller goes
    /// on without the sheet (the log keeps the record), and the sheet that is up stays.
    @discardableResult
    public mutating func show(_ id: String, by actor: SheetActor) -> Bool {
        guard allows(actor) else { return false }
        current = Shown(id: id, by: actor)
        return true
    }

    /// Tells the model what is on screen before it acts. A sheet the model did not put there is the person's:
    /// the app's other sheet sites are buttons and menu items, never the task. `nil` (nothing up) forgets the
    /// old sheet, so a later step can show again once the person has closed theirs.
    public mutating func observe(onScreen id: String?) {
        guard let id else { current = nil; return }
        if current?.id != id { current = Shown(id: id, by: .person) }
    }

    /// Clears `id` only while it is the sheet that is up: a late dismissal cannot close a newer sheet.
    public mutating func dismiss(_ id: String) {
        if current?.id == id { current = nil }
    }

    /// A decision's yes keeps its sheet on screen until the task's next step replaces it, so the sheet becomes
    /// the task's. The handover is explicit: a task may otherwise replace only a sheet it showed itself.
    public mutating func handToTask(_ id: String) {
        guard current?.id == id, current?.by == .decision else { return }
        current = Shown(id: id, by: .task)
    }
}
