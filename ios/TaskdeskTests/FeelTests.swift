import XCTest
@testable import Taskdesk

/// The feel pack's rules: when the open chat taps (Haptics.turnEnded) and when a cold start reopens a chat (LastOpen).
final class FeelTests: XCTestCase {
    private func task(_ id: String = "a", status: String, busy: Bool = false, pending: String? = nil, asking: Bool? = nil) throws -> TaskItem {
        var o: [String: Any] = ["id": id, "title": "a", "cwd": "/", "status": status, "busy": busy, "updatedAt": 0]
        if let pending { o["pending"] = pending }
        if let asking { o["asking"] = asking }
        return try JSONDecoder().decode(TaskItem.self, from: JSONSerialization.data(withJSONObject: o))
    }

    func testTurnEndedOnlyWhenWorkStops() throws {
        let working = try task(status: "working", busy: true)
        // Done with a card, a stop, or a plain answer: a tap.
        XCTAssertTrue(Haptics.turnEnded(before: working, after: try task(status: "input", pending: "done")))
        XCTAssertTrue(Haptics.turnEnded(before: working, after: try task(status: "input", pending: "reply")))
        XCTAssertTrue(Haptics.turnEnded(before: working, after: try task(status: "input", pending: "error")))
        // A question card while the agent still works.
        XCTAssertTrue(Haptics.turnEnded(before: working, after: try task(status: "working", busy: true, asking: true)))
        // Still working, put away, another task, or nothing seen before (the first load): no tap.
        XCTAssertFalse(Haptics.turnEnded(before: working, after: working))
        XCTAssertFalse(Haptics.turnEnded(before: working, after: try task(status: "archived")))
        XCTAssertFalse(Haptics.turnEnded(before: working, after: try task("b", status: "input", pending: "done")))
        XCTAssertFalse(Haptics.turnEnded(before: nil, after: try task(status: "input", pending: "done")))
        // It already waited: a poll that changes nothing else taps no second time.
        let waiting = try task(status: "input", pending: "done")
        XCTAssertFalse(Haptics.turnEnded(before: waiting, after: waiting))
    }

    func testLastOpenRestoresOnlyRecentAndExisting() throws {
        let d = try XCTUnwrap(UserDefaults(suiteName: "FeelTests"))
        d.removePersistentDomain(forName: "FeelTests")
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertNil(LastOpen.load(defaults: d))
        LastOpen.save(task: "t1", tab: "tasks", defaults: d, now: t0)
        let saved = LastOpen.load(defaults: d)
        XCTAssertEqual(saved, LastOpen.Saved(task: "t1", tab: "tasks", at: t0))
        // Within the hour and still there: the chat opens again.
        XCTAssertEqual(LastOpen.restore(saved, now: t0.addingTimeInterval(600), exists: { _ in true })?.task, "t1")
        // Gone: only the tab.
        let gone = LastOpen.restore(saved, now: t0.addingTimeInterval(600), exists: { _ in false })
        XCTAssertNil(gone?.task)
        XCTAssertEqual(gone?.tab, "tasks")
        // Over an hour away: the list as usual.
        XCTAssertNil(LastOpen.restore(saved, now: t0.addingTimeInterval(3700), exists: { _ in true }))
        // Leaving the app restarts the clock.
        LastOpen.touch(defaults: d, now: t0.addingTimeInterval(3000))
        XCTAssertEqual(LastOpen.restore(LastOpen.load(defaults: d), now: t0.addingTimeInterval(3700), exists: { _ in true })?.task, "t1")
        // Nothing open and no tab: nothing to restore.
        LastOpen.save(task: nil, tab: nil, defaults: d, now: t0)
        XCTAssertNil(LastOpen.restore(LastOpen.load(defaults: d), now: t0, exists: { _ in true }))
        d.removePersistentDomain(forName: "FeelTests")
    }
}
