import SwiftUI
import UIKit

/// Every tap the person feels, in one place (docs: .claude/rules/iphone-feel.md). The plan:
/// - `send`: a message sent (light).
/// - `decide`: a card answered, an option or next step picked, an approval (medium).
/// - `success`: the open chat's task needs the person or finished (once per change, never on the first load), a copy,
///   a pairing.
/// - `warning`: a priority card's heads-up, a recording thrown away.
/// - `error`: a send or a decision that failed.
/// - `selection`: swipe actions, Pin, Priority, segmented pickers and chips, the tab bar.
/// - `light` / `medium`: small taps of their own (copy, play, a long press in the live browser).
/// Settings › Behavior › Haptics turns them all off (this device only); the system's own switch still wins.
@MainActor
enum Haptics {
    /// UserDefaults: off when false; nothing saved = on.
    nonisolated static let key = "taskdesk-haptics"

    nonisolated static var on: Bool { UserDefaults.standard.object(forKey: key) as? Bool ?? true }

    // One generator per kind, kept ready for the next tap (a new one per tap can come a frame late).
    private static var impacts: [UIImpactFeedbackGenerator.FeedbackStyle: UIImpactFeedbackGenerator] = [:]
    private static var notifier: UINotificationFeedbackGenerator?
    private static var selector: UISelectionFeedbackGenerator?

    static func send() { impact(.light) }
    static func decide() { impact(.medium) }
    static func light() { impact(.light) }
    static func medium() { impact(.medium) }
    static func success() { notify(.success) }
    static func warning() { notify(.warning) }
    static func error() { notify(.error) }
    /// An approval or a decision that went through (medium) or failed (error).
    static func decided(ok: Bool) { if ok { decide() } else { error() } }

    static func selection() {
        guard on else { return }
        let g = selector ?? UISelectionFeedbackGenerator()
        selector = g
        g.selectionChanged()
        g.prepare()
    }

    /// Readies the generator of a kind ahead of a tap that is about to come (a button shown, a finger down).
    static func prepare(_ style: UIImpactFeedbackGenerator.FeedbackStyle) {
        guard on else { return }
        generator(style).prepare()
    }

    static func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle) {
        guard on else { return }
        let g = generator(style)
        g.impactOccurred()
        g.prepare()
    }

    private static func generator(_ style: UIImpactFeedbackGenerator.FeedbackStyle) -> UIImpactFeedbackGenerator {
        if let g = impacts[style] { return g }
        let g = UIImpactFeedbackGenerator(style: style)
        impacts[style] = g
        return g
    }

    private static func notify(_ type: UINotificationFeedbackGenerator.FeedbackType) {
        guard on else { return }
        let g = notifier ?? UINotificationFeedbackGenerator()
        notifier = g
        g.notificationOccurred(type)
        g.prepare()
    }

    /// The open chat's task went from working to waiting for the person (a card, a stop, a done card): the moment worth
    /// a tap. Pure, for the tests: `before`/`after` are the task as the chat saw it before and now.
    nonisolated static func turnEnded(before: TaskItem?, after: TaskItem?) -> Bool {
        guard let before, let after, before.id == after.id else { return false }
        let wasWorking = !before.needsYou && (before.busy || before.status == "working")
        // A card, a stop, a done card or a plain answer: the agent is not at work any more and the task is not put away.
        let waits = after.needsYou || (!after.busy && after.status == "input")
        return wasWorking && waits
    }
}

extension Haptics {
    /// A picker's binding that ticks when the person picks another value (not when the code sets it).
    static func ticking<V: Equatable>(_ b: Binding<V>) -> Binding<V> {
        Binding(get: { b.wrappedValue }, set: { v in
            if v != b.wrappedValue { selection() }
            b.wrappedValue = v
        })
    }
}
