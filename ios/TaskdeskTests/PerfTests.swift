import XCTest
@testable import Taskdesk

/// The performance record a bug report carries (Perf.swift): MetricKit's day, the last hangs and their stacks.
final class PerfTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func testNewerDayWinsOlderDoesNot() {
        var r = PerfRecord()
        r.take(PerfDay(from: t0, to: t0.addingTimeInterval(86_400), hitchMsPerS: 4))
        r.take(PerfDay(from: t0.addingTimeInterval(-86_400), to: t0, hitchMsPerS: 9))
        XCTAssertEqual(r.day?.hitchMsPerS, 4)
        r.take(PerfDay(from: t0.addingTimeInterval(86_400), to: t0.addingTimeInterval(2 * 86_400), hitchMsPerS: 2.5))
        XCTAssertEqual(r.day?.hitchMsPerS, 2.5)
    }

    func testKeepsTheLastThreeHangsOnce() {
        var r = PerfRecord()
        for i in 0 ..< 5 { r.take(PerfHang(at: t0.addingTimeInterval(Double(i)), ms: 300, stack: ["Taskdesk +0x\(i)"])) }
        r.take(PerfHang(at: t0.addingTimeInterval(4), ms: 300, stack: ["Taskdesk +0x4"]))
        XCTAssertEqual(r.hangs.count, PerfRecord.maxHangs)
        XCTAssertEqual(r.hangs.map(\.stack), [["Taskdesk +0x2"], ["Taskdesk +0x3"], ["Taskdesk +0x4"]])
    }

    func testLines() {
        var r = PerfRecord()
        XCTAssertEqual(r.lines, [])
        var d = PerfDay(from: t0, to: t0.addingTimeInterval(86_400), build: "42", hitchMsPerS: 4.2)
        d.hangs = [.init(fromMs: 0, toMs: 250, count: 0), .init(fromMs: 250, toMs: 500, count: 3)]
        d.launchMs = PerfDay.mean([.init(fromMs: 0, toMs: 1000, count: 1), .init(fromMs: 1000, toMs: 2000, count: 1)])
        r.take(d)
        r.take(PerfHang(at: t0, ms: 1250, stack: ["Taskdesk +0x1a", "SwiftUI +0x2b"]))
        XCTAssertEqual(r.lines.count, 2)
        XCTAssertTrue(r.lines[0].contains("build 42: scroll hitches 4.2 ms/s, launch 1000 ms, hangs 250–500 ms ×3"), r.lines[0])
        XCTAssertTrue(r.lines[1].hasSuffix(" 1250 ms: Taskdesk +0x1a < SwiftUI +0x2b"), r.lines[1])
        XCTAssertNil(PerfDay.mean([]))
    }

    func testFramesFollowTheAttributedThreadAndTheMostSamples() throws {
        let json = """
        {"callStackPerThread": true, "callStacks": [
          {"threadAttributed": false, "callStackRootFrames": [{"binaryName": "Other", "offsetIntoBinaryTextSegment": 1, "sampleCount": 9}]},
          {"threadAttributed": true, "callStackRootFrames": [
            {"binaryName": "Taskdesk", "offsetIntoBinaryTextSegment": 255, "sampleCount": 10, "subFrames": [
              {"binaryName": "SwiftUI", "offsetIntoBinaryTextSegment": 16, "sampleCount": 2},
              {"binaryName": "UIKitCore", "offsetIntoBinaryTextSegment": 4096, "sampleCount": 8, "subFrames": [
                {"binaryName": "libdyld.dylib", "offsetIntoBinaryTextSegment": 10, "sampleCount": 8}]}]}]}]}
        """
        let frames = PerfRecord.frames(Data(json.utf8))
        XCTAssertEqual(frames, ["Taskdesk +0xff", "UIKitCore +0x1000", "libdyld.dylib +0xa"])
        XCTAssertEqual(PerfRecord.frames(Data(json.utf8), max: 1), ["Taskdesk +0xff"])
        XCTAssertEqual(PerfRecord.frames(Data("not json".utf8)), [])
    }
}
