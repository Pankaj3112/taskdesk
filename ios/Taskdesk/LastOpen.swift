import Foundation

/// Where the person was: the open task and tab, so a cold start (iOS ended the app in the background, or it was swiped
/// away) opens that chat again on top of the saved list. Only within `window` of leaving the app, only while the task
/// still exists, and never when a tapped notification started the app (that opens its own task). This device only.
enum LastOpen {
    static let taskKey = "taskdesk-last-task"
    static let tabKey = "taskdesk-last-tab"
    static let atKey = "taskdesk-last-at"
    /// Longer away than this: the app starts on the list as usual.
    static let window: TimeInterval = 3600

    struct Saved: Equatable {
        var task: String?
        var tab: String?
        var at: Date
    }

    static func save(task: String?, tab: String?, defaults: UserDefaults = .standard, now: Date = Date()) {
        defaults.set(task, forKey: taskKey)
        defaults.set(tab, forKey: tabKey)
        defaults.set(now.timeIntervalSince1970, forKey: atKey)
    }

    /// The app goes to the background: the clock starts from now.
    static func touch(defaults: UserDefaults = .standard, now: Date = Date()) {
        guard defaults.object(forKey: atKey) != nil else { return }
        defaults.set(now.timeIntervalSince1970, forKey: atKey)
    }

    static func load(defaults: UserDefaults = .standard) -> Saved? {
        guard let at = defaults.object(forKey: atKey) as? Double else { return nil }
        return Saved(task: defaults.string(forKey: taskKey), tab: defaults.string(forKey: tabKey), at: Date(timeIntervalSince1970: at))
    }

    /// What to open again: the saved state when it is recent enough; the task only while `exists` says it is still there.
    static func restore(_ s: Saved?, now: Date = Date(), exists: (String) -> Bool) -> Saved? {
        guard var s, now.timeIntervalSince(s.at) >= 0, now.timeIntervalSince(s.at) < window else { return nil }
        if let t = s.task, !exists(t) { s.task = nil }
        return s.task == nil && s.tab == nil ? nil : s
    }

    /// Simulator shots and UI tests start the app in a set state: nothing saved from an earlier run may change it.
    static var off: Bool {
        ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("-demo") || $0.hasPrefix("-UITest") }
    }
}
