import XCTest
@testable import Taskdesk

/// The push stream's parser (LiveStream.swift, server/mobilestream.ts): the events the server sends, line by line.
final class LiveStreamTests: XCTestCase {
    private func feed(_ text: String) -> [SSEParser.Event] {
        var p = SSEParser()
        return text.components(separatedBy: "\n").compactMap { p.line($0) }
    }

    func testHelloTasksAndTask() {
        let got = feed("retry: 2000\nevent: hello\ndata: {\"hb\":20000}\n\nevent: tasks\ndata: {}\n\nevent: task\ndata: {\"id\":\"0a1b2c3d\"}\n\n")
        XCTAssertEqual(got.map(\.event), ["hello", "tasks", "task"])
        XCTAssertEqual(SSEParser.taskId(got[2].data), "0a1b2c3d")
    }

    func testHeartbeatCommentsGiveNothing() {
        XCTAssertEqual(feed(": hb\n\n: hb\n\n"), [])
    }

    func testCarriageReturnsAndDataWithoutSpace() {
        XCTAssertEqual(feed("event: task\r\ndata:{\"id\":\"x\"}\r\n\r\n"), [SSEParser.Event(event: "task", data: "{\"id\":\"x\"}")])
    }

    func testDataWithoutEventIsAMessage() {
        XCTAssertEqual(feed("data: a\ndata: b\n\n"), [SSEParser.Event(event: "message", data: "a\nb")])
    }

    func testTaskIdOfBadDataIsNil() {
        XCTAssertNil(SSEParser.taskId("nope"))
        XCTAssertNil(SSEParser.taskId("{\"v\":1}"))
    }

    func testHeartbeatFromHello() {
        XCTAssertEqual(SSEParser.heartbeat("{\"hb\":20000}"), 20)
        XCTAssertNil(SSEParser.heartbeat("{}"))
        XCTAssertNil(SSEParser.heartbeat("{\"hb\":0}"))
    }

    func testIdleWaitIsTwoAndAHalfHeartbeatsAtLeast45s() {
        XCTAssertEqual(LiveStream.idleWait(heartbeat: 20), 50)
        XCTAssertEqual(LiveStream.idleWait(heartbeat: 5), 45)
    }

    func testReplacedIsAnEvent() {
        XCTAssertEqual(feed("event: replaced\ndata: {}\n\n").map(\.event), ["replaced"])
    }

    func testBackoffEndsAtTenSeconds() {
        XCTAssertEqual(LiveStream.backoff, [1, 2, 5, 10])
    }
}
