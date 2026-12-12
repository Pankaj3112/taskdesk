import XCTest

/// Stutter in numbers (.claude/rules/mobile-smooth.md, "Measuring it"): the demo with a long chat and a long list
/// (`-demoLong 1`, Demo.swift), scrolled with real flings while XCTest counts the hitches, and the time to open the chat.
/// The CI's iOS run (.github/workflows/ios.yml, "Scroll measurement") writes the numbers into its summary. Nothing here
/// fails on a number: the simulator on a shared runner is too noisy for a limit; the numbers are for comparing runs.
final class ScrollPerfTests: XCTestCase {
    private let title = "Write the v2.5 release notes"
    /// A line near the chat's end that the list does not show: the chat is open and drawn once it exists.
    private let chatLine = "Keep it short for settings"

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-demoApp", "1", "-demoLong", "1"]
        app.launch()
        XCTAssertTrue(until(row(app), "hittable == true", timeout: 30), "the long demo task is in the list")
        return app
    }

    /// The row (TaskRow is one combined element: "<title>, <line>").
    private func row(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", title + ",")).firstMatch
    }

    private func inChat(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", chatLine)).firstMatch
    }

    private func until(_ e: XCUIElement, _ format: String, timeout: TimeInterval = 10) -> Bool {
        let done = XCTNSPredicateExpectation(predicate: NSPredicate(format: format), object: e)
        return XCTWaiter().wait(for: [done], timeout: timeout) == .completed
    }

    private func options(_ invocation: XCTMeasureOptions.InvocationOptions = []) -> XCTMeasureOptions {
        let o = XCTMeasureOptions()
        o.iterationCount = 5
        o.invocationOptions = invocation
        return o
    }

    /// The task list: a fling down the list and back up.
    func testListScroll() {
        let app = launch()
        let w = app.windows.firstMatch
        measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: options()) {
            w.swipeUp(velocity: .fast)
            w.swipeDown(velocity: .fast)
        }
    }

    /// The long chat: from its end a fling to older messages and back.
    func testChatScroll() {
        let app = launch()
        row(app).tap()
        XCTAssertTrue(inChat(app).waitForExistence(timeout: 20), "the chat opened")
        sleep(1)
        let w = app.windows.firstMatch
        measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: options()) {
            w.swipeDown(velocity: .fast)
            w.swipeUp(velocity: .fast)
        }
    }

    /// From the tap on the row until the chat's messages are there (the first open loads it, the next ones come from
    /// the chat cache, as on the phone).
    func testChatOpen() {
        let app = launch()
        measure(metrics: [XCTClockMetric()], options: options(.manuallyStop)) {
            self.row(app).tap()
            XCTAssertTrue(self.inChat(app).waitForExistence(timeout: 20), "the chat opened")
            self.stopMeasuring()
            let back = app.navigationBars.buttons["Tasks"].firstMatch
            if back.waitForExistence(timeout: 5) { back.tap() } else { app.navigationBars.buttons.element(boundBy: 0).tap() }
            // Back in the list, and the chat really gone: the next open measures a fresh one.
            XCTAssertTrue(self.until(self.inChat(app), "exists == false"), "the chat closed")
            XCTAssertTrue(self.until(self.row(app), "hittable == true"), "back in the list")
        }
    }
}
