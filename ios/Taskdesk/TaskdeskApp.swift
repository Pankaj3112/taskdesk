import BackgroundTasks
import Combine
import SwiftUI

@main
struct TaskdeskApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    /// The app's Store. Held, not observed: the root (`RootView`) reads only whether the app is paired, so a change of
    /// the list never runs this body again (its sheets, alerts and the link action). Made in `init`, after the keys
    /// are migrated.
    @State private var store: Store
    // The app's language (I18n.swift): a change draws every view again in the new language.
    @ObservedObject private var l10n = L10n.shared
    @Environment(\.scenePhase) private var phase
    @State private var offer: Pairing?
    /// A computer's join code opened from the Camera app: a short note instead of nothing.
    @State private var computerLink = false
    @State private var code: CodeLink?
    /// The Store polls (started on `.active` after the background, stopped only in the background).
    @State private var running = false
    /// When the app went into the background (nil: it was not, since the last start).
    @State private var leftAt: Date?

    init() {
        KeychainNames.migrate()  // before anything reads a key: older builds named the items differently
        URLProtocol.registerClass(DemoURLProtocol.self) // the demo's calls through URLSession.shared too (push, vault)
        PerfMetrics.start() // MetricKit's daily numbers and hang stacks, kept for a bug report (Perf.swift)
        #if DEBUG
        // Simulator walkthroughs: `-demoPair taskdesk://pair?…` pairs without the alert (debug builds only).
        if let s = UserDefaults.standard.string(forKey: "demoPair"), let url = URL(string: s), let p = Pairing.from(url: url) { p.save() }
        // `-demoApp 1`: the built-in demo ("Try the demo"), so screenshots need no Taskdesk of their own.
        if UserDefaults.standard.bool(forKey: "demoApp") { Demo.reset(); Demo.pairing.save() }
        #endif
        _store = State(initialValue: Store())
    }

    var body: some Scene {
        WindowGroup {
            RootView(store: store)
            .environmentObject(store)
            .id(l10n.lang)
            .environment(\.locale, l10n.locale)
            .tint(Palette.ink)
            // Every link (cards, messages): Safari, or Safari's in-app view when Settings › Behavior says so.
            .environment(\.openURL, RootLinks.open)
            .onOpenURL { url in
                // otpauth://: a verification code to keep (a site's QR code, iOS's "Set Up Verification Codes Using").
                if url.scheme?.lowercased() == "otpauth" {
                    if store.pairing != nil { code = CodeLink(url: url.absoluteString) }
                    return
                }
                // A share link (`taskdesk://netshare/<id>`, the older `taskdesk://share/<id>`; NetLinks): the shared
                // page in the preview. The share extension's `taskdesk://share?id=…` has no id in its path: below.
                if url.scheme?.lowercased() == "taskdesk", case .share = NetLinks.route(url.absoluteString, .none) {
                    if store.pairing != nil { NetOpen.open(url.absoluteString) }
                    return
                }
                // The share sheet's Taskdesk (TaskdeskShare): New task with what was shared.
                if url.scheme?.lowercased() == "taskdesk", url.host == "share" {
                    store.takeShared(id: URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "id" }?.value)
                    return
                }
                offer = Pairing.from(url: url)
                computerLink = offer == nil && Pairing.isComputerJoin(url)
            }
            .sheet(item: $code) { c in
                if let link = PwOtpLink(c.url) { AddCodeSheet(link: link).environmentObject(store) }
                else { BadCodeLink() }
            }
            .alert(tr("Not a phone code"), isPresented: $computerLink) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(Pairing.computerCodeHint)
            }
            .alert(tr("Connect to this Taskdesk?"), isPresented: Binding(get: { offer != nil }, set: { if !$0 { offer = nil } }), presenting: offer) { p in
                Button(tr("Connect")) { store.pair(p) }
                Button(tr("Cancel"), role: .cancel) {}
            } message: { p in
                Text(tr("Taskdesk at {address}. Connect only to your own Taskdesk or your team's server.", ["address": p.label]))
            }
            .onChange(of: phase, initial: true) { _, p in
                switch p {
                case .active:
                    // A share the extension could not open the app for: it waits in the App Group.
                    store.takeShared()
                    // Back from `.inactive` only (Control Center, Face ID, the app switcher): nothing was stopped, so
                    // nothing starts again.
                    if running { return }
                    running = true
                    // A short look at another app: the connections and who the phone is are still good (Store.start).
                    let quick = leftAt.map { Date().timeIntervalSince($0) < Store.quickReturn } ?? false
                    leftAt = nil
                    WarmNetwork.back()
                    MeshNet.cameToFront()
                    store.start(quick: quick)
                    if let p = store.pairing, !p.isDemo {
                        // The approval poll reads the open requests at once; the Mac's logins key check after a real stay away.
                        if !quick { Task { await Push.shared.checkVault() } }
                        ApprovalCenter.shared.start()
                    }
                    LiveText.removeOldModel()
                    #if DEBUG
                    Dictation.runDemoIfRequested()
                    #endif
                case .background:
                    running = false
                    leftAt = Date()
                    store.stop()
                    ApprovalCenter.shared.stop()
                    // The Taskdesk network's node ends in the background (the next request starts it again), after
                    // a short while: a quick look at another app comes back to a running node and a current list.
                    WarmNetwork.leave()
                    BackgroundRefresh.schedule()
                default:
                    break // `.inactive`: the app is still on screen (a sheet of iOS over it); the polls go on
                }
            }
        }
    }
}

/// Pairing or the task list: it follows only whether the app is paired, not every change of the Store.
struct RootView: View {
    let store: Store
    @State private var paired: Bool

    @MainActor init(store: Store) {
        self.store = store
        _paired = State(initialValue: store.pairing != nil)
    }

    var body: some View {
        Group {
            if paired { TaskListView() } else { PairView() }
        }
        .onReceive(store.$pairing.map { $0 != nil }.removeDuplicates()) { p in if p != paired { paired = p } }
    }
}

/// The root's one link action (made once, not on every redraw).
@MainActor
enum RootLinks {
    static let open = OpenURLAction { LinkOpening.handle($0) }
}

/// First start: pair with Taskdesk (a computer or a shared server). ⇧I in Taskdesk there shows a QR code of a
/// taskdesk://pair?… link; this screen scans it with the camera right away. Typing the values in is the fallback below
/// (opened by itself when the camera is off or denied).
struct PairView: View {
    @EnvironmentObject var store: Store
    @Environment(\.scenePhase) private var phase
    @State private var camera = CameraAccess.current
    @State private var manual = false
    @State private var notPairing = false
    @State private var badLink = false
    /// The last code scanned or pasted was a computer's join code (Pairing.isComputerJoin): say how to get a phone code.
    @State private var computerCode = false
    @State private var host = ""
    @State private var port = "5272"
    @State private var token = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    // LocalizedStringKey keeps the **bold** of the key cap.
                    Text(LocalizedStringKey(tr("Scan the phone code from Settings › Taskdesk network › Add a phone, on a computer that is in already. The join link of your server's setup is for a computer: join with the desktop app there first. No Tailscale needed. Server in your tailnet instead? Press **⇧I** on your computer and scan that code, with Tailscale on, on this {device} too.", ["device": Device.name])))
                        .font(.callout)
                    scanner
                        .listRowInsets(EdgeInsets())
                    if computerCode && camera == .granted {
                        Text(Pairing.computerCodeHint).font(.footnote).foregroundStyle(Palette.danger)
                    }
                }
                Section {
                    DisclosureGroup(tr("Enter the details instead"), isExpanded: $manual) {
                        TextField(tr("Address, e.g. 100.64.0.1"), text: $host).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField(tr("Port"), text: $port).keyboardType(.numberPad)
                        SecureField("Token", text: $token).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button(tr("Connect")) {
                            store.pair(Pairing(host: host.trimmingCharacters(in: .whitespaces), port: Int(port) ?? 5272, token: token.trimmingCharacters(in: .whitespaces)))
                        }
                        .disabled(!Pairing.isTailnet(host.trimmingCharacters(in: .whitespaces)) || token.count < 32)
                        Button(tr("Paste the link")) { pasteLink() }
                        if badLink {
                            Text(computerCode ? Pairing.computerCodeHint : tr("The clipboard holds no connection link of a Taskdesk on your tailnet or a Taskdesk network."))
                                .font(.footnote).foregroundStyle(Palette.danger)
                        }
                    }
                }
                Section {
                    Button(tr("Try the demo")) { store.startDemo() }
                } footer: {
                    Text(tr("No Taskdesk yet? The demo shows the app with sample tasks. Nothing runs and nothing leaves this {device}; leave it in Settings.", ["device": Device.name]))
                }
            }
            .navigationTitle(tr("Connect to Taskdesk"))
            .task {
                camera = await CameraAccess.request()
                if camera != .granted { manual = true }
            }
            // Back from Settings with the camera allowed: scan at once.
            .onChange(of: phase) { _, p in if p == .active { camera = CameraAccess.current } }
        }
    }

    @ViewBuilder private var scanner: some View {
        switch camera {
        case .granted:
            QRScanner { code in scanned(code) }
                .aspectRatio(1, contentMode: .fit)
                .overlay(alignment: .bottom) {
                    if notPairing && !computerCode {
                        Text(tr("Not a Taskdesk connection code"))
                            .font(.footnote.weight(.semibold))
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(.regularMaterial, in: Capsule())
                            .padding(12)
                    }
                }
                .accessibilityLabel(tr("Camera, scanning for the connection QR code"))
        case .unknown:
            Color.black.aspectRatio(1, contentMode: .fit)
        case .denied:
            VStack(alignment: .leading, spacing: 8) {
                Text(tr("Taskdesk may not use the camera, so it cannot scan the code. Allow it in Settings, or enter the details below."))
                    .font(.callout).foregroundStyle(Palette.inkMuted)
                Button(tr("Open Settings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
            }
            .padding()
        case .unavailable:
            Text(tr("This {device} has no camera to scan with. Enter the details below.", ["device": Device.name]))
                .font(.callout).foregroundStyle(Palette.inkMuted)
                .padding()
        }
    }

    /// A code in the picture: a pairing link pairs at once (scanning it here is the person's own choice, unlike a link
    /// opened from elsewhere, which asks first in `TaskdeskApp`); anything else shows a short note and scanning goes on.
    private func scanned(_ code: String) {
        let link = URL(string: code.trimmingCharacters(in: .whitespacesAndNewlines))
        guard let url = link, let p = Pairing.from(url: url) else {
            notPairing = true
            computerCode = link.map(Pairing.isComputerJoin) ?? false
            return
        }
        notPairing = false
        computerCode = false
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        store.pair(p)
    }

    private func pasteLink() {
        let link = UIPasteboard.general.string.flatMap { URL(string: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        if let link, let p = Pairing.from(url: link) {
            badLink = false
            computerCode = false
            store.pair(p)
        } else {
            badLink = true
            computerCode = link.map(Pairing.isComputerJoin) ?? false
        }
    }
}

/// An otpauth:// link the app was opened with (AddCodeSheet).
struct CodeLink: Identifiable { var url: String; var id: String { url } }

struct BadCodeLink: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ContentUnavailableView(tr("Not a code Taskdesk can keep"), systemImage: "exclamationmark.triangle", description: Text(tr("Only time-based one-time codes (TOTP) work. Ask the site for an authenticator-app code.")))
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("OK") { dismiss() } } }
        }
    }
}

/// The Taskdesk network after the app leaves the front: it keeps running `keep` seconds (a background task), so
/// coming back from a quick look at another app needs no new start (about 5 s on a good network). Then it ends.
@MainActor
enum WarmNetwork {
    static let keep: TimeInterval = 20
    private static var gen = 0
    private static var task: UIBackgroundTaskIdentifier = .invalid

    static func leave() {
        gen += 1
        let g = gen
        end()
        task = UIApplication.shared.beginBackgroundTask(withName: "Taskdesk network") {
            MainActor.assumeIsolated { MeshNet.stop(); end() }
        }
        Task {
            try? await Task.sleep(for: .seconds(keep))
            guard gen == g else { return }
            MeshNet.stop()
            end()
        }
    }

    /// The app is in front again: the node stays.
    static func back() {
        gen += 1
        end()
    }

    private static func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

/// iOS's background refresh (BGAppRefreshTask): now and then, while the app is in the background, it loads the newest
/// list (Store.backgroundRefresh), so the app opens on a current list. iOS decides when (often every 15 min to hours).
enum BackgroundRefresh {
    static let id = "dev.taskdesk.refresh"

    /// In application(_:didFinishLaunchingWithOptions:), before the launch ends (iOS's rule).
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: nil) { task in
            schedule()
            let work = Task { @MainActor in
                let ok = await (Store.live ?? Store()).backgroundRefresh()
                task.setTaskCompleted(success: ok)
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    static func schedule() {
        let r = BGAppRefreshTaskRequest(identifier: id)
        r.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(r)
    }
}
