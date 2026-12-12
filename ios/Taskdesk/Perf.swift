import Foundation
import MetricKit
import os

/// Stutter and hang measurement (.claude/rules/mobile-smooth.md, "Measuring it").
///
/// 1. Signposts: intervals around the work that can cost a frame (the list's decode and publish, the Store's derived
///    lists, a Markdown parse, an image decode). Instruments (os_signpost, subsystem = the bundle id, category "perf")
///    and XCTest's metrics read them. Nothing is logged; while nobody traces, `isEnabled` is false and each call is one
///    check.
/// 2. MetricKit (`PerfMetrics`): the phone's own daily numbers (scroll hitches, hang times, launch) and hang
///    diagnostics with their call stacks, kept small on disk (`PerfStore`) and sent only inside a bug report the person
///    sends ("Errors and logs"). MetricKit delivers at most once a day, on a real device (TestFlight builds), never in
///    the simulator.
enum Perf {
    static let signposter = OSSignposter(subsystem: Bundle.main.bundleIdentifier ?? "dev.taskdesk.mobile", category: "perf")

    /// `body` as one interval named `name`.
    @inline(__always)
    static func interval<T>(_ name: StaticString, _ body: () throws -> T) rethrows -> T {
        guard signposter.isEnabled else { return try body() }
        return try signposter.withIntervalSignpost(name, id: signposter.makeSignpostID(), around: body)
    }

    /// The start of an interval that spans an `await` (end it with `end`); nil while nobody traces.
    @inline(__always)
    static func begin(_ name: StaticString) -> OSSignpostIntervalState? {
        guard signposter.isEnabled else { return nil }
        return signposter.beginInterval(name, id: signposter.makeSignpostID())
    }

    @inline(__always)
    static func end(_ name: StaticString, _ state: OSSignpostIntervalState?) {
        if let state { signposter.endInterval(name, state) }
    }
}

// MARK: - What is kept

/// The numbers of the last MetricKit day (a payload covers about 24 hours).
struct PerfDay: Codable, Equatable {
    var from: Date
    var to: Date
    var build: String?
    /// Time spent in scroll hitches, ms per s of scrolling (`MXAnimationMetric.scrollHitchTimeRatio`).
    var hitchMsPerS: Double?
    /// The hang time histogram (`MXAppResponsivenessMetric.histogrammedApplicationHangTime`).
    var hangs: [Bucket] = []
    /// Mean time to the first frame after a launch, and to resume from the background (from their histograms).
    var launchMs: Double?
    var resumeMs: Double?

    struct Bucket: Codable, Equatable {
        var fromMs: Double
        var toMs: Double
        var count: Int
    }

    /// The mean of a histogram, each bucket counted at its middle; nil when it is empty.
    static func mean(_ buckets: [Bucket]) -> Double? {
        let n = buckets.reduce(0) { $0 + $1.count }
        guard n > 0 else { return nil }
        return buckets.reduce(0.0) { $0 + ($1.fromMs + $1.toMs) / 2 * Double($1.count) } / Double(n)
    }
}

/// One hang MetricKit reported: when, how long, the main thread's stack (trimmed, one "Binary +0xoffset" per frame).
struct PerfHang: Codable, Equatable {
    var at: Date
    var ms: Double
    var stack: [String]
}

/// What the app keeps: the last day and the last few hangs. A few KB at most.
struct PerfRecord: Codable, Equatable {
    static let maxHangs = 3
    static let maxFrames = 30
    static let maxLine = 1900

    var day: PerfDay?
    var hangs: [PerfHang] = []

    /// A newer day replaces the kept one; an older one (MetricKit's past payloads at start) does not.
    mutating func take(_ d: PerfDay) {
        if let old = day, old.to > d.to { return }
        day = d
    }

    mutating func take(_ h: PerfHang) {
        guard !hangs.contains(h) else { return }
        hangs.append(h)
        hangs.sort { $0.at < $1.at }
        if hangs.count > Self.maxHangs { hangs.removeFirst(hangs.count - Self.maxHangs) }
    }

    /// The lines a bug report carries (`clientPerf`) and the report sheet shows; empty when nothing came yet.
    var lines: [String] {
        let f = ISO8601DateFormatter()
        var out: [String] = []
        if let d = day {
            var parts: [String] = []
            if let h = d.hitchMsPerS { parts.append("scroll hitches \(Self.num(h)) ms/s") }
            if let l = d.launchMs { parts.append("launch \(Self.num(l)) ms") }
            if let r = d.resumeMs { parts.append("resume \(Self.num(r)) ms") }
            let hung = d.hangs.filter { $0.count > 0 }
            parts.append(hung.isEmpty ? "no hangs" : "hangs " + hung.map { "\(Self.num($0.fromMs))–\(Self.num($0.toMs)) ms ×\($0.count)" }.joined(separator: ", "))
            let build = d.build.map { " build \($0)" } ?? ""
            out.append("day \(f.string(from: d.from)) – \(f.string(from: d.to))\(build): " + parts.joined(separator: ", "))
        }
        for h in hangs {
            let line = "hang \(f.string(from: h.at)) \(Self.num(h.ms)) ms: " + h.stack.joined(separator: " < ")
            out.append(line.count > Self.maxLine ? String(line.prefix(Self.maxLine)) + "…" : line)
        }
        return out
    }

    private static func num(_ v: Double) -> String {
        v >= 100 || v == v.rounded() ? String(Int(v.rounded())) : String(format: "%.1f", v)
    }

    /// The frames of the hang's main thread from `MXCallStackTree.jsonRepresentation()`: the thread the hang is
    /// attributed to (else the first), down the frame with the most samples at each level, at most `max` frames.
    static func frames(_ json: Data, max: Int = maxFrames) -> [String] {
        guard let obj = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
              let stacks = obj["callStacks"] as? [[String: Any]], !stacks.isEmpty else { return [] }
        let thread = stacks.first { $0["threadAttributed"] as? Bool == true } ?? stacks[0]
        var level = thread["callStackRootFrames"] as? [[String: Any]] ?? []
        var out: [String] = []
        while out.count < max, let frame = level.max(by: { ($0["sampleCount"] as? Int ?? 0) < ($1["sampleCount"] as? Int ?? 0) }) {
            let name = frame["binaryName"] as? String ?? "?"
            let offset = (frame["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value ?? 0
            out.append("\(name) +0x\(String(offset, radix: 16))")
            level = frame["subFrames"] as? [[String: Any]] ?? []
        }
        return out
    }
}

/// The record on disk (Application Support/perf.json). MetricKit calls in on its own queue; the bug report reads it.
enum PerfStore {
    private static let lock = NSLock()
    private static var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("perf.json")
    }

    static func read() -> PerfRecord {
        lock.lock()
        defer { lock.unlock() }
        return load()
    }

    static func update(_ change: (inout PerfRecord) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        var r = load()
        let before = r
        change(&r)
        guard r != before, let data = try? JSONEncoder().encode(r) else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }

    static var lines: [String] { read().lines }

    private static func load() -> PerfRecord {
        guard let data = try? Data(contentsOf: file) else { return PerfRecord() }
        return (try? JSONDecoder().decode(PerfRecord.self, from: data)) ?? PerfRecord()
    }
}

// MARK: - MetricKit

/// Registered once at launch (`TaskdeskApp.init`). Sends nothing of its own: it only keeps the numbers for a report.
final class PerfMetrics: NSObject, MXMetricManagerSubscriber {
    static let shared = PerfMetrics()

    @MainActor static func start() {
        let m = MXMetricManager.shared
        m.add(shared)
        // What came while the app was not running (the last few days): taken as if it came now.
        let past = m.pastPayloads, pastDiagnostics = m.pastDiagnosticPayloads
        DispatchQueue.global(qos: .utility).async {
            if !past.isEmpty { shared.didReceive(past) }
            if !pastDiagnostics.isEmpty { shared.didReceive(pastDiagnostics) }
        }
    }

    func didReceive(_ payloads: [MXMetricPayload]) {
        let days = payloads.map(Self.day)
        guard !days.isEmpty else { return }
        PerfStore.update { r in for d in days { r.take(d) } }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        var hangs: [PerfHang] = []
        for p in payloads {
            for h in p.hangDiagnostics ?? [] {
                hangs.append(PerfHang(at: p.timeStampEnd, ms: h.hangDuration.converted(to: .milliseconds).value,
                                      stack: PerfRecord.frames(h.callStackTree.jsonRepresentation())))
            }
        }
        guard !hangs.isEmpty else { return }
        PerfStore.update { r in for h in hangs { r.take(h) } }
    }

    private static func day(_ p: MXMetricPayload) -> PerfDay {
        var d = PerfDay(from: p.timeStampBegin, to: p.timeStampEnd, build: p.metaData?.applicationBuildVersion)
        if let r = p.animationMetrics?.scrollHitchTimeRatio { d.hitchMsPerS = r.value }
        if let h = p.applicationResponsivenessMetrics?.histogrammedApplicationHangTime { d.hangs = buckets(h) }
        if let l = p.applicationLaunchMetrics {
            d.launchMs = PerfDay.mean(buckets(l.histogrammedTimeToFirstDraw))
            d.resumeMs = PerfDay.mean(buckets(l.histogrammedApplicationResumeTime))
        }
        return d
    }

    private static func buckets(_ h: MXHistogram<UnitDuration>) -> [PerfDay.Bucket] {
        h.bucketEnumerator.allObjects.compactMap { o -> PerfDay.Bucket? in
            guard let b = o as? MXHistogramBucket<UnitDuration> else { return nil }
            return PerfDay.Bucket(fromMs: b.bucketStart.converted(to: .milliseconds).value,
                                  toMs: b.bucketEnd.converted(to: .milliseconds).value, count: b.bucketCount)
        }
    }
}
