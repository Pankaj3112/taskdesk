import Foundation

/// One Server-Sent Events parser (the push stream, server/mobilestream.ts). Fed line by line (without the newline);
/// an empty line ends an event. Comments (`: hb`, the heartbeat) and other fields (`retry:`, `id:`) give nothing.
struct SSEParser {
    struct Event: Equatable {
        var event: String
        var data: String
    }

    private var event = ""
    private var data: [String] = []

    mutating func line(_ raw: String) -> Event? {
        var l = Substring(raw)
        if l.hasSuffix("\r") { l = l.dropLast() }
        if l.isEmpty {
            defer { event = ""; data = [] }
            guard !event.isEmpty || !data.isEmpty else { return nil }
            return Event(event: event.isEmpty ? "message" : event, data: data.joined(separator: "\n"))
        }
        if l.hasPrefix(":") { return nil }
        var field = l
        var value: Substring = ""
        if let i = l.firstIndex(of: ":") {
            field = l[..<i]
            value = l[l.index(after: i)...]
            if value.hasPrefix(" ") { value = value.dropFirst() }
        }
        switch field {
        case "event": event = String(value)
        case "data": data.append(String(value))
        default: break
        }
        return nil
    }

    /// The task id of an `event: task` (`{"id":"…"}`).
    static func taskId(_ data: String) -> String? { object(data)?["id"] as? String }

    /// The server's heartbeat in seconds from its `hello` (`{"hb":<ms>}`).
    static func heartbeat(_ data: String) -> TimeInterval? {
        guard let ms = (object(data)?["hb"] as? NSNumber)?.doubleValue, ms > 0 else { return nil }
        return ms / 1000
    }

    private static func object(_ data: String) -> [String: Any]? {
        guard let d = data.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
    }
}

/// The push stream (GET /api/stream on the phone listener, server/mobilestream.ts): the server says when the list or a
/// chat changed, and the app loads it then (with its ETags) instead of polling every few seconds. While it is
/// connected the polls only run as a fallback (`Store.listFallback`, `ChatModel.chatFallback`); while it is down they
/// run as before. It goes through the same connection as every request (`API.request`, `ready`, `fresh`: the bearer
/// token, the Taskdesk network's node and secret), on a session of its own without the 12 s wait of the requests.
/// Pauses (`paused`, the polls run meanwhile): an older server without the route (404) or a token it refuses (401) for
/// an hour, `replaced` (a newer stream of the same person took its place) for 5 minutes; coming back to the front
/// ends a pause. It runs only while the app is in front (`Store.start` / `stop`).
@MainActor
final class LiveStream {
    /// An `event: task`: the task's chat changed (object: its id), or the stream (re)connected (object: nil, every open
    /// chat loads, it may have missed changes while it was down). `ChatModel` listens.
    nonisolated static let taskChanged = Notification.Name("LiveStream.taskChanged")

    /// Connected now (the server's `hello` came, the stream did not break since).
    private(set) var connected = false
    /// The task list changed, or the stream connected (a change may have been missed while it was down).
    var onList: () -> Void = {}

    private var task: Task<Void, Never>?
    /// Counts up with every start: a stopped stream's loop that ends later changes nothing of the new one's.
    private var gen = 0
    /// No stream for this pairing until then (the polls run as before).
    private var paused: (pairing: Pairing, until: Date)?
    /// The server's heartbeat (its `hello`), for the next connection's idle wait.
    private var heartbeat: TimeInterval = 20

    /// Waits before the next try after a break: 1, 2, 5, then every 10 s.
    nonisolated static let backoff: [Double] = [1, 2, 5, 10]
    /// A stream that lived this long starts its waits from 1 s again after it broke (a shorter one keeps backing off).
    nonisolated static let livedLong: TimeInterval = 30
    nonisolated static let pauseUnsupported: TimeInterval = 3600
    nonisolated static let pauseReplaced: TimeInterval = 300
    /// The longest quiet on the stream before it counts as dead: 2.5 heartbeats, at least 45 s.
    nonisolated static func idleWait(heartbeat: TimeInterval) -> TimeInterval { max(45, heartbeat * 2.5) }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        // Each request sets its own idle wait (`idleWait`); this only bounds it.
        c.timeoutIntervalForRequest = 600
        c.timeoutIntervalForResource = 24 * 3600
        c.waitsForConnectivity = false
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.urlCache = nil
        return URLSession(configuration: c)
    }()

    /// Starts the stream for this pairing (nothing when it already runs, for a demo, or while paused). `front`: the app
    /// just came to the front, which ends a pause.
    func start(_ api: API?, front: Bool = false) {
        guard task == nil, let api, !api.pairing.isDemo else { return }
        if let p = paused {
            if front || p.pairing != api.pairing || Date() >= p.until { paused = nil } else { return }
        }
        gen += 1
        let g = gen
        task = Task { [weak self] in await self?.run(api, g) }
    }

    func stop() {
        gen += 1
        task?.cancel()
        task = nil
        if connected { connected = false }
    }

    /// A new network (MeshNet.changed) or a new pairing: the old connection may be dead; a new one at once.
    func restart(_ api: API?) {
        stop()
        start(api)
    }

    private func run(_ api: API, _ g: Int) async {
        var tries = 0
        while !Task.isCancelled, g == gen {
            let began = Date()
            let end = await once(api, g)
            guard !Task.isCancelled, g == gen else { return }
            if connected { connected = false }
            let pause: TimeInterval?
            switch end {
            case .unsupported, .refused: pause = LiveStream.pauseUnsupported
            case .replaced: pause = LiveStream.pauseReplaced
            case .said:
                pause = nil
                if Date().timeIntervalSince(began) >= LiveStream.livedLong { tries = 0 }
            case .failed: pause = nil
            }
            if let pause {
                paused = (api.pairing, Date().addingTimeInterval(pause))
                task = nil
                return
            }
            let wait = LiveStream.backoff[min(tries, LiveStream.backoff.count - 1)]
            tries += 1
            try? await Task.sleep(for: .seconds(wait))
        }
    }

    private enum End { case unsupported, refused, replaced, said, failed }

    private func once(_ api: API, _ g: Int) async -> End {
        var said = false
        do {
            try await api.ready()
            guard var r = api.request("/api/stream") else { return .failed }
            r = api.fresh(r)
            r.timeoutInterval = LiveStream.idleWait(heartbeat: heartbeat)
            r.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            let (bytes, resp) = try await LiveStream.session.bytes(for: r)
            guard let http = resp as? HTTPURLResponse else { return .failed }
            if http.statusCode == 404 { return .unsupported }
            if http.statusCode == 401 { return .refused }
            guard http.statusCode == 200 else {
                ErrorLog.add("GET /api/stream: \(http.statusCode)") // i18n-ignore: log line
                return .failed
            }
            var parser = SSEParser()
            var line: [UInt8] = []
            // By hand, not `bytes.lines`: that drops the empty lines that end each event.
            for try await b in bytes {
                if b != 10 {
                    line.append(b)
                    if line.count > 64 * 1024 { return said ? .said : .failed }
                    continue
                }
                let text = String(decoding: line, as: UTF8.self)
                line.removeAll(keepingCapacity: true)
                guard let ev = parser.line(text) else { continue }
                guard g == gen else { return .failed }
                switch ev.event {
                case "hello":
                    said = true
                    connected = true
                    if let hb = SSEParser.heartbeat(ev.data) { heartbeat = hb }
                    onList()
                    NotificationCenter.default.post(name: LiveStream.taskChanged, object: nil)
                case "tasks":
                    onList()
                case "task":
                    if let id = SSEParser.taskId(ev.data) { NotificationCenter.default.post(name: LiveStream.taskChanged, object: id) }
                case "replaced":
                    return .replaced
                default:
                    break // newer kinds (the agent's text, later) are for a newer app
                }
            }
        } catch {
            if !(error is CancellationError), (error as? URLError)?.code != .cancelled, !said {
                ErrorLog.add("GET /api/stream: \(error.localizedDescription)") // i18n-ignore: log line
            }
        }
        return said ? .said : .failed
    }
}
