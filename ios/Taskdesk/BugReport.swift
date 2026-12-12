import SwiftUI
import UIKit

// Bug reports to the Taskdesk team (docs/bug-reports.md, server/routes/reports.ts): the report sheet, the app's own
// last errors, the screenshot, and the list of sent reports. Entry points: Settings › Report a bug, a task's menu (…),
// and an offer card's "See it first" (TaskDetailView pickBug).

// MARK: - Models

/// GET /api/bug-reports: the person's sent reports, whether offers on errors are on, whether sending is on, the
/// repository a report goes to on GitHub and the person's GitHub login (nil: not signed in).
struct BugReportsPage: Codable, Equatable {
    var sending: Bool
    var offers: Bool
    var repo: String?
    var github: String?
    var reports: [BugReportRow]

    /// Settings › Bug reports, the GitHub row.
    var githubText: String {
        if let g = github, !g.isEmpty { return tr("Signed in as {name}", ["name": g]) }
        return tr("Not signed in (the agent asks when needed)")
    }
}

struct BugReportRow: Codable, Identifiable, Equatable {
    let id: String
    var at: Double
    var kind: String
    var source: String
    var status: String
    var text: String
    var summary: String?
    var task: String?
    /// status "github": the task that takes it to GitHub.
    var githubTask: String?

    /// The state in a few words.
    var statusText: String {
        switch status {
        case "github": return tr("Taken to GitHub")
        case "sent": return tr("Sent")
        case "pending": return tr("Sending")
        case "kept": return tr("Kept, sent later")
        case "refused": return tr("Refused")
        default: return status.capitalized
        }
    }
    /// What the row says: the person's text, else the error's summary.
    var title: String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { return t }
        if let s = summary, !s.isEmpty { return s }
        return kind == "idea" ? tr("Idea") : tr("Bug report")
    }
}

/// What the sheet opens for: a task (its steps may go along), an offered report (from an offer card), the screenshot
/// taken before the sheet came up.
struct BugReportRequest: Identifiable {
    let id = UUID()
    var task: String?
    var offer: String?
    var shot: Data?
}

// MARK: - The app's last errors

/// The app's last errors, one line each (time + message), at most `size`. The same message right again only counts
/// once (a poll that fails every few seconds would push everything else out).
struct ErrorRing: Equatable {
    static let size = 10
    static let maxLength = 300
    private(set) var entries: [Entry] = []
    struct Entry: Equatable { var at: Date; var message: String }

    mutating func add(_ message: String, at date: Date) {
        let one = message.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        guard !one.isEmpty else { return }
        let text = one.count > Self.maxLength ? String(one.prefix(Self.maxLength)) + "…" : one
        if let last = entries.last, last.message == text { entries[entries.count - 1].at = date; return }
        entries.append(Entry(at: date, message: text))
        if entries.count > Self.size { entries.removeFirst(entries.count - Self.size) }
    }

    var lines: [String] {
        let f = ISO8601DateFormatter()
        return entries.map { "\(f.string(from: $0.at)) \($0.message)" }
    }
}

/// The app's error log, in memory only: failed requests (API.send, upload) and lists that did not decode. Sent as
/// `clientErrors` when "Errors and logs" is on.
enum ErrorLog {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var ring = ErrorRing()

    static func add(_ message: String) {
        lock.lock()
        ring.add(message, at: Date())
        lock.unlock()
    }

    static var lines: [String] {
        lock.lock()
        defer { lock.unlock() }
        return ring.lines
    }
}

// MARK: - Screenshot and client

enum Screenshot {
    static let maxSide: CGFloat = 2000
    static let maxBytes = 1_500_000
    static let qualities: [CGFloat] = [0.75, 0.6, 0.45, 0.3, 0.2]

    /// The render scale so the longest side in pixels is at most `maxSide` (never above the screen's own scale).
    static func scale(for size: CGSize, screenScale: CGFloat, maxSide: CGFloat = maxSide) -> CGFloat {
        let longest = max(size.width, size.height)
        guard longest > 0 else { return screenScale }
        return min(screenScale, maxSide / longest)
    }

    /// The key window as it is now, as a JPEG under `maxBytes` (nil when there is no window or it stays too big).
    @MainActor static func capture() -> Data? {
        guard let w = keyWindow else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale(for: w.bounds.size, screenScale: w.traitCollection.displayScale)
        format.opaque = true
        let image = UIGraphicsImageRenderer(bounds: w.bounds, format: format).image { _ in
            _ = w.drawHierarchy(in: w.bounds, afterScreenUpdates: false)
        }
        for q in qualities {
            if let d = image.jpegData(compressionQuality: q), d.count <= maxBytes { return d }
        }
        return nil
    }

    @MainActor static var keyWindow: UIWindow? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return windows.first(where: \.isKeyWindow) ?? windows.first
    }
}

enum BugReport {
    /// `client` of a report: the app's version, the device and the screen.
    @MainActor static func client() -> [String: Any] {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        var sys = utsname()
        uname(&sys)
        let model = withUnsafePointer(to: &sys.machine) { $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) } }
        var out: [String: Any] = [
            "platform": "ios",
            "version": "\(version) (\(build))",
            "device": "\(model) · \(UIDevice.current.systemName) \(UIDevice.current.systemVersion)",
        ]
        if let w = Screenshot.keyWindow {
            out["screen"] = "\(Int(w.bounds.width))×\(Int(w.bounds.height)) @\(Int(w.traitCollection.displayScale))x"
        }
        return out
    }

    /// The toast after Take it to GitHub (sheet) or Fix it on GitHub (offer card).
    static var githubText: String { tr("Taken to GitHub") }

    /// The line above the sheet's buttons: what Take it to GitHub does.
    static func githubNote(repo: String?, signedIn: Bool) -> String {
        var s = repo.map { tr("Preferred: an agent opens a public issue in {repo} by its contribution guide and, when it can, a pull request with the fix. You see the text before it posts.", ["repo": $0]) }
            ?? tr("Preferred: an agent opens a public issue in the Taskdesk repository by its contribution guide and, when it can, a pull request with the fix. You see the text before it posts.")
        if !signedIn { s += " " + tr("It asks you to sign in to GitHub first.") }
        return s
    }

    /// The toast after Send.
    static func sentText(_ status: String?) -> String {
        status == "sent" ? tr("Sent to the Taskdesk team") : tr("Kept: Taskdesk sends it when the team's server answers")
    }
}

// MARK: - The report sheet

struct BugReportSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    let request: BugReportRequest

    @State private var kind = "bug"
    @State private var text = ""
    @State private var contact = ""
    @State private var withScreenshot = true
    @State private var withSystem = true
    @State private var withErrors = true
    @State private var withSteps = true
    /// The offered report's error, in a few words (GET /api/bug-reports/<id>).
    @State private var summary: String?
    /// false: this Taskdesk sends no reports (TASKDESK_REPORT_URL=off); they stay there.
    @State private var sending = true
    /// The repository a report goes to on GitHub, and the person's GitHub login (nil: not signed in).
    @State private var repo: String?
    @State private var github: String?
    /// The screenshot's path on the server once uploaded (POST /api/upload): uploaded once, for preview and send.
    @State private var uploaded: String?
    @State private var preview: String?
    @State private var showPreview = false
    @State private var busy = false
    @State private var error: String?
    /// The phone's own performance numbers and hangs (Perf.swift, MetricKit): sent with "Errors and logs".
    @State private var perf: [String] = []
    @FocusState private var textFocused: Bool

    private var image: UIImage? { request.shot.flatMap { UIImage(data: $0) } }
    private var canSend: Bool {
        !busy && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || request.task != nil || request.offer != nil)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(tr("Kind"), selection: $kind) {
                        Text(tr("Bug")).tag("bug")
                        Text(tr("Idea")).tag("idea")
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
                if let s = summary, !s.isEmpty {
                    Section(tr("The error")) {
                        Text(s).font(.footnote).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                }
                Section {
                    TextField(kind == "idea" ? tr("What would help?") : tr("What happened?"), text: $text, axis: .vertical)
                        .lineLimit(4 ... 10)
                        .focused($textFocused)
                } footer: {
                    if request.offer != nil { Text(tr("Optional: the error is in the report already.")) }
                }
                Section {
                    TextField(tr("Email for a reply (optional)"), text: $contact)
                        .keyboardType(.emailAddress).textContentType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Section {
                    if request.shot != nil {
                        Toggle(isOn: $withScreenshot) {
                            HStack(spacing: 10) {
                                if let image {
                                    Image(uiImage: image).resizable().scaledToFill()
                                        .frame(width: 30, height: 44).clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                                        .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
                                }
                                Text(tr("Screenshot"))
                            }
                        }
                        .tint(Palette.live)
                    }
                    Toggle(tr("Versions and system"), isOn: $withSystem).tint(Palette.live)
                    Toggle(tr("Errors and logs"), isOn: $withErrors).tint(Palette.live)
                    if request.task != nil { Toggle(tr("This task's steps"), isOn: $withSteps).tint(Palette.live) }
                    Button { Task { await loadPreview() } } label: {
                        HStack {
                            Text(tr("See what is sent"))
                            Spacer()
                            if busy { ProgressView().controlSize(.small) }
                        }
                    }
                    .disabled(busy)
                } header: { Text(tr("Sent along")) } footer: {
                    Text(error ?? (sending
                        ? tr("Keys, emails, names, addresses and hosts are masked before it leaves. The task's steps are tool names and errors, never what you or the agent wrote.")
                        : Host.isServer ? tr("Sending is off on the server: the report is kept there.") : tr("Sending is off in Taskdesk: the report is kept there.")))
                        .foregroundStyle(error == nil ? Color.secondary : Palette.danger)
                }
                if withErrors && !perf.isEmpty {
                    Section {
                        ForEach(perf, id: \.self) { line in
                            Text(line).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(4)
                        }
                    } header: { Text(tr("Performance")) } footer: {
                        Text(tr("Measured by this phone, at most once a day. Goes along with Errors and logs."))
                    }
                }
                Section {
                    Button { Task { await takeToGithub() } } label: {
                        Label(tr("Take it to GitHub"), systemImage: "arrow.up.forward.square")
                            .font(.body.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Palette.ink)
                    .controlSize(.large)
                    .disabled(!canSend)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                    Button { Task { await send() } } label: {
                        Text(tr("Send privately")).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .disabled(!canSend)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                } header: {
                    Text(BugReport.githubNote(repo: repo, signedIn: github != nil))
                        .textCase(nil)
                } footer: {
                    Text(request.shot != nil
                        ? tr("Send privately goes to the Taskdesk team only. The screenshot only goes along with Send privately.")
                        : tr("Send privately goes to the Taskdesk team only."))
                }
            }
            .navigationTitle(request.offer != nil ? tr("Report this error") : tr("Report a bug"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() }
                }
            }
            .navigationDestination(isPresented: $showPreview) { BugReportPreview(json: preview ?? "") }
        }
        .task { await load() }
    }

    /// Whether sending is on, and the offered report's summary and text.
    private func load() async {
        perf = await Task.detached(priority: .userInitiated) { PerfStore.lines }.value
        guard let api = store.api else { return }
        if let data = try? await api.send("/api/bug-reports", timeout: 10),
           let page = try? JSONDecoder().decode(BugReportsPage.self, from: data) {
            sending = page.sending
            repo = page.repo
            github = page.github
        }
        guard let id = request.offer else { textFocused = true; return }
        guard let data = try? await api.send("/api/bug-reports/\(id)", timeout: 10),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let report = obj["report"] as? [String: Any] else { return }
        summary = report["summary"] as? String
        if text.isEmpty, let t = report["text"] as? String { text = t }
        if let k = report["kind"] as? String, k == "idea" || k == "bug" { kind = k }
    }

    /// The screenshot uploaded once (POST /api/upload); nil when it is off or there is none.
    private func screenshotPath(_ api: API) async throws -> String? {
        guard withScreenshot, let shot = request.shot else { return nil }
        if let uploaded { return uploaded }
        let up = try await api.upload(shot, name: "screenshot.jpg")
        uploaded = up.path
        return up.path
    }

    /// The input of preview and send (server routes/reports.ts inputOf).
    private func payload(screenshot: String?) -> [String: Any] {
        var b: [String: Any] = [
            "kind": kind,
            "text": text.trimmingCharacters(in: .whitespacesAndNewlines),
            "include": ["system": withSystem, "errors": withErrors, "steps": withSteps && request.task != nil, "screenshot": screenshot != nil],
            "client": BugReport.client(),
        ]
        if let t = request.task { b["task"] = t }
        if withErrors { b["clientErrors"] = ErrorLog.lines }
        if withErrors && !perf.isEmpty { b["clientPerf"] = perf }
        if let screenshot { b["screenshot"] = screenshot }
        return b
    }

    /// Take it to GitHub (the preferred way): a new task's agent opens the issue (and the fix). No screenshot and no
    /// email go along. The sheet closes and the new task opens.
    private func takeToGithub() async {
        guard let api = store.api else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            var body = payload(screenshot: nil)
            if let o = request.offer { body["offer"] = o }
            let data = try await api.send("/api/bug-reports/github", method: "POST", body: body, timeout: 40)
            let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            guard let task = obj["task"] as? String else {
                error = (obj["error"] as? String) ?? tr("The task that takes it to GitHub did not start.")
                return
            }
            store.show(BugReport.githubText, undo: nil, reopen: nil, icon: "checkmark")
            dismiss()
            let st = store
            Task {
                await st.refresh()
                Push.shared.openTask = task
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func loadPreview() async {
        guard let api = store.api else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let body = payload(screenshot: try await screenshotPath(api))
            let data = try await api.send("/api/bug-reports/preview", method: "POST", body: body, timeout: 30)
            let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            let report: Any = obj?["report"] ?? [String: Any]()
            let pretty = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
            preview = String(data: pretty, encoding: .utf8) ?? ""
            showPreview = true
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func send() async {
        guard let api = store.api else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            var body = payload(screenshot: try await screenshotPath(api))
            let mail = contact.trimmingCharacters(in: .whitespacesAndNewlines)
            if !mail.isEmpty { body["contact"] = mail }
            if let o = request.offer { body["offer"] = o }
            let data = try await api.send("/api/bug-reports", method: "POST", body: body, timeout: 40)
            let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            let status = obj["status"] as? String
            if status == "refused" {
                error = (obj["error"] as? String).map { tr("Refused: {error}", ["error": $0]) } ?? tr("The Taskdesk team's server refused this report.")
                return
            }
            store.show(BugReport.sentText(status), undo: nil, reopen: nil, icon: "checkmark")
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// "See what is sent": the report exactly as it leaves, as JSON.
struct BugReportPreview: View {
    let json: String

    var body: some View {
        ScrollView([.vertical, .horizontal]) {
            Text(json)
                .font(.system(.caption, design: .monospaced))
                .textSelection(.enabled)
                .fixedSize(horizontal: true, vertical: true)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(tr("What is sent"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { UIPasteboard.general.string = json } label: { Label(tr("Copy"), systemImage: "doc.on.doc") }
            }
        }
    }
}

// MARK: - Settings: Report a bug and the sent reports

/// Settings › Bug reports: the Report a bug row, GitHub, and one row that opens the person's sent reports.
struct BugReportsSection: View {
    @EnvironmentObject var store: Store
    @State private var page: BugReportsPage?
    @State private var request: BugReportRequest?

    var body: some View {
        Section {
            Button { request = BugReportRequest(task: nil, offer: nil, shot: Screenshot.capture()) } label: {
                HStack {
                    Label(tr("Report a bug"), systemImage: "ladybug")
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
            }
            .foregroundStyle(Palette.ink)
            if let page {
                HStack {
                    Text("GitHub")
                    Spacer()
                    Text(page.githubText).foregroundStyle(.secondary).multilineTextAlignment(.trailing)
                }
            }
            if let reports = page?.reports, !reports.isEmpty {
                NavigationLink { BugReportsList(reports: reports) } label: {
                    HStack {
                        Text(tr("Show all reported bugs"))
                        Spacer()
                        Text("\(reports.count)").foregroundStyle(.secondary)
                    }
                }
            }
        } header: { Text(tr("Bug reports")) } footer: {
            Text(tr("A bug or an idea: best taken to GitHub, where an agent opens the issue and, when it can, the fix. Or sent privately to the Taskdesk team. You see what leaves before it does."))
        }
        .task { await load() }
        .sheet(item: $request, onDismiss: { Task { await load() } }) { r in
            BugReportSheet(request: r).environmentObject(store)
        }
    }

    private func load() async {
        guard let api = store.api, let data = try? await api.send("/api/bug-reports", timeout: 10) else { return }
        if let p = try? JSONDecoder().decode(BugReportsPage.self, from: data) { page = p }
    }
}

struct BugReportRowView: View {
    let row: BugReportRow

    var body: some View {
        if row.status == "github", let t = row.githubTask {
            // Taken to GitHub: a tap opens the task that does it.
            Button { Push.shared.openTask = t } label: {
                HStack {
                    content
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .foregroundStyle(Palette.ink)
            .accessibilityHint(tr("Opens the task that takes it to GitHub"))
        } else {
            content
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(row.title).font(.subheadline).lineLimit(2)
            HStack(spacing: 6) {
                Text(row.kind == "idea" ? tr("Idea") : tr("Bug"))
                Text("·")
                Text(BotStats.when(row.at))
                Text("·")
                Text(row.statusText).foregroundStyle(row.status == "refused" ? Palette.danger : (row.status == "sent" || row.status == "github") ? Palette.live : Color.secondary)
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }
}

struct BugReportsList: View {
    let reports: [BugReportRow]

    var body: some View {
        List(reports) { BugReportRowView(row: $0) }
            .navigationTitle(tr("Bug reports"))
            .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Behavior: offers on errors

/// Settings › Behavior: "Offer bug reports on errors" (the person's own setting on the server, `bugOffers`).
struct BugOffersSection: View {
    @EnvironmentObject var store: Store
    @State private var on: Bool?
    @State private var error: String?

    var body: some View {
        Section {
            if let on {
                Toggle(tr("Offer bug reports on errors"), isOn: Binding(get: { on }, set: { v in Task { await set(v) } }))
                    .tint(Palette.live)
            } else {
                HStack { Text(tr("Offer bug reports on errors")); Spacer(); ProgressView().controlSize(.small) }
            }
        } header: { Text(tr("Bug reports")) } footer: {
            Text(error ?? tr("On (default): when a task ends in an error of Taskdesk itself, a card asks whether to send a report to the Taskdesk team. Nothing leaves without your tap. Your own setting, on all your devices."))
        }
        .task { await load() }
    }

    private func load() async {
        guard let api = store.api, let data = try? await api.send("/api/bug-reports", timeout: 10),
              let p = try? JSONDecoder().decode(BugReportsPage.self, from: data) else { return }
        on = p.offers
    }

    /// Instant: the switch moves at once; a failed call moves it back and shows the error.
    private func set(_ v: Bool) async {
        guard let api = store.api else { return }
        let before = on
        on = v
        error = nil
        do {
            let data = try await api.send("/api/settings/bug-offers", method: "POST", body: ["on": v], timeout: 15)
            if let r = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let now = r["on"] as? Bool { on = now }
        } catch {
            on = before
            self.error = error.localizedDescription
        }
    }
}
