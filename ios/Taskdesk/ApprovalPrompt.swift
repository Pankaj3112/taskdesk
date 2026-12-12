import Combine
import SwiftUI
import UIKit

/// The approval popup, like a bank app's TAN approval: every request that waits for Face ID (a protected connector,
/// a website login, a card payment, a change in 1Password, an SMS code, your Mac) pops up over whatever is on screen,
/// one at a time, with what it is, who asks and why, and two big buttons: Approve with Face ID and Deny. It opens
/// from the request's push, when the app comes to the front, and while the app is open. "Later" hides that request
/// here; it stays on Settings › Protected / Your Mac until it is decided or runs out. The decisions run the same code
/// as those pages (ApproveActions.swift).
@MainActor
final class ApprovalCenter: ObservableObject {
    static let shared = ApprovalCenter()

    /// The open requests, oldest kind first; the popup shows the first one not put off with Later.
    @Published private(set) var items: [PendingApproval] = []
    @Published private(set) var later: Set<String> = []
    /// The last decision, shown in the popup for a moment (then the next request, or the popup closes). A failure stays
    /// until the person picks Try again or Later.
    @Published var result: (id: String, note: ApproveActions.Note, denied: Bool, failed: PendingApproval?)?
    private var window: UIWindow?
    private var poll: AnyCancellable?
    private var loading = false
    /// The last answer of GET /api/vault as it came (JSON): the one copy every reader of the open requests uses (the
    /// popup here, a task's ApprovalsCard, Push.checkVault), so only this poll asks the server.
    @Published private(set) var vault: Data?
    /// Its ETag (an unchanged answer is a 304, server mobile.ts) and when it was last asked.
    private var vaultEtag: String?
    private var loadedAt: Date?

    var shown: [PendingApproval] { items.filter { !later.contains($0.id) } }

    /// Polls while the app is in front, so a request also pops up without its push (push off, or no push key).
    func start() {
        #if DEBUG
        // Simulator shots: `-demoApproval login|card|mac|sms|connector` shows that request with demo data.
        if let k = UserDefaults.standard.string(forKey: "demoApproval") {
            items = Self.demo(k)
            update()
            return
        }
        #endif
        guard poll == nil else { return }
        poll = Timer.publish(every: 6, on: .main, in: .common).autoconnect().sink { [weak self] _ in Task { @MainActor in await self?.refresh() } }
        Task { await refresh() }
    }

    func stop() {
        poll = nil
    }

    /// Reads the open requests from Taskdesk and shows or hides the popup. `force`: a push or a tap asked for it, so a
    /// request put off with Later comes back.
    func refresh(force: Bool = false) async {
        #if DEBUG
        if UserDefaults.standard.string(forKey: "demoApproval") != nil { return }
        #endif
        // `loading` is set before the request: a poll while one is under way is skipped (a push or a tap still goes).
        guard force || !loading, let pairing = Pairing.load() else { return }
        loading = true
        defer { loading = false }
        // A forced read takes the whole answer: a request put off with Later comes back even when nothing changed.
        guard let r = try? await API(pairing: pairing).exchange("/api/vault", timeout: 10, ifNoneMatch: force ? nil : vaultEtag) else { return }
        loadedAt = Date()
        vaultEtag = r.etag
        if r.notModified { return }
        let data = r.data
        if vault != data { vault = data }
        let page = try? JSONDecoder().decode(VaultPage.self, from: data)
        let logins = (try? JSONDecoder().decode(LoginsEnvelope.self, from: data))?.logins
        if let logins { ItemVaults.learn(logins) }
        var list: [PendingApproval] = []
        for g in page?.mac?.grants ?? [] where g.state == "pending" { list.append(.mac(g)) }
        if let logins { for g in logins.grants where g.state == "pending" { list.append(.login(g, logins)) } }
        if let page { for g in page.grants where g.state == "pending" { list.append(.connector(g, page)) } }
        for r in page?.sms ?? [] where r.state == "pending" { list.append(.sms(r)) }
        if force { later.removeAll() }
        later.formIntersection(list.map(\.id))
        // A request on screen keeps its object while the person looks at it (only its decided state ends it).
        items = list
        update()
    }

    /// For a reader that polls too (ApprovalsCard): reads again only when the copy here is older than `age` seconds.
    func refresh(olderThan age: TimeInterval) async {
        if let at = loadedAt, Date().timeIntervalSince(at) < age { return }
        await refresh()
    }

    /// Brings one request to the front of the popup (a task's approval card), also one put off with Later.
    func show(_ id: String) async {
        later.remove(id)
        if !items.contains(where: { $0.id == id }) { await refresh() }
        if let n = items.firstIndex(where: { $0.id == id }) { items.insert(items.remove(at: n), at: 0) }
        update()
    }

    func putOff(_ id: String) {
        later.insert(id)
        update()
    }

    func finished(_ id: String, _ note: ApproveActions.Note?, denied: Bool = false, failed: PendingApproval? = nil) {
        items.removeAll { $0.id == id }
        if let note {
            result = (id, note, denied, failed)
            // A failure waits for the person (Try again or Later); it never turns into a request whose only way out is Deny.
            if failed != nil {
                update()
                Task { await refresh() }
                return
            }
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(note.ok ? 1.4 : 3.5))
                guard let self, self.result?.id == id else { return }
                self.result = nil
                self.update()
            }
        }
        update()
        Task { await refresh() }
    }

    /// After a failure: Later closes it (a request that is still open on Taskdesk, an SMS code or the Mac, waits under
    /// Later; a login or an account request ended with the failure, and the agent was told it may ask again).
    func dismissFailure() {
        guard let r = result else { return }
        if let a = r.failed { later.insert(a.id) }
        result = nil
        update()
    }

    /// Try again after a failure. A login, card, change or account request ended with the failure, so Taskdesk opens
    /// the same request once more and the popup shows it; an SMS code or a Mac request is still open and shows again.
    func tryAgain() async {
        guard let r = result, let a = r.failed else { return }
        switch a {
        case .login, .connector:
            guard let pairing = Pairing.load() else { return }
            switch await ApproveActions.retry(api: API(pairing: pairing), path: a.path) {
            case .success(let id):
                result = nil
                await refresh(force: true)
                await show(a.isConnector ? "c:\(id)" : "l:\(id)")
            case .failure(let e):
                result = (r.id, (false, e.localizedDescription), false, nil)
                update()
            }
        case .sms, .mac:
            later.remove(a.id)
            result = nil
            await refresh(force: true)
            await show(a.id)
        }
    }

    /// The popup lives in a window of its own above the app, so it shows over any sheet or full-screen view.
    private func update() {
        let want = !shown.isEmpty || result != nil
        if want, window == nil {
            guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive })
                ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
                // Right at launch the scene is not connected yet: try again in a moment.
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .milliseconds(300))
                    self?.update()
                }
                return
            }
            let w = PassThroughWindow(windowScene: scene)
            w.windowLevel = .alert + 1
            w.backgroundColor = .clear
            let host = UIHostingController(rootView: ApprovalPrompt(center: self))
            host.view.backgroundColor = .clear
            w.rootViewController = host
            w.makeKeyAndVisible()
            window = w
        } else if !want, let w = window {
            window = nil
            w.isHidden = true
            // The app's own window takes the keyboard again.
            w.windowScene?.windows.first { $0 !== w && !$0.isHidden }?.makeKey()
        }
    }
}

#if DEBUG
extension ApprovalCenter {
    static func demo(_ kind: String) -> [PendingApproval] {
        func decode<T: Decodable>(_ json: String) -> T { try! JSONDecoder().decode(T.self, from: Data(json.utf8)) }
        let now = Date().timeIntervalSince1970 * 1000
        let logins: WebLoginsPage = decode(#"{"person":"demo","minutes":120,"vaults":[],"grants":[]}"#)
        switch kind {
        case "card":
            let g: LoginGrantItem = decode(#"{"id":"d1","taskTitle":"Book the train to Munich","reason":"Pay the ICE ticket Berlin to Munich on 12 Dec, seat 42","sites":["bahn.de"],"items":[{"vault":"private","id":"x","title":"Visa •••• 4242","host":"bahn.de"}],"vaults":["private"],"vaultNames":{"private":"Private"},"minutes":10,"state":"pending","fills":[],"kind":"card","amount":"€89.90","submit":false}"#)
            return [.login(g, logins)]
        case "mac":
            let g: MacGrantItem = decode(#"{"id":"d2","taskId":"t","taskTitle":"Build the iOS app","mac":"m","scopes":["shell"],"minutes":120,"reason":"xcodebuild -scheme Taskdesk test","state":"pending"}"#)
            return [.mac(g)]
        case "sms":
            let r: SMSRequest = decode("{\"id\":\"d3\",\"taskId\":\"t\",\"taskTitle\":\"Download the tax certificate\",\"reason\":\"Sign in to the bank to download the 2026 tax certificate\",\"site\":\"bank.example\",\"host\":\"bank.example\",\"from\":\"Bank\",\"state\":\"pending\",\"createdAt\":\(now),\"until\":\(now + 300000)}")
            return [.sms(r)]
        case "connector":
            let page: VaultPage = decode(#"{"providers":[],"accounts":[{"id":"a","provider":"google","email":"demo@example.com","connector":"google-private"}],"grants":[{"id":"d4","taskId":"t","taskTitle":"Find the flight booking","account":"a","reason":"Search the mail for the Lufthansa booking of next week","minutes":30,"mode":"read","state":"pending","calls":[]}]}"#)
            return [.connector(page.grants[0], page)]
        default:
            let g: LoginGrantItem = decode(#"{"id":"d5","taskTitle":"Check the electricity bill","reason":"Sign in to download the November invoice","sites":["energy.example"],"items":[{"vault":"private","id":"y","title":"Energy portal","host":"energy.example"}],"vaults":["private"],"vaultNames":{"private":"Private"},"minutes":120,"state":"pending","fills":[]}"#)
            return [.login(g, logins), .sms(decode("{\"id\":\"d6\",\"taskId\":\"t\",\"taskTitle\":\"x\",\"reason\":\"x\",\"site\":\"x\",\"host\":\"x\",\"state\":\"pending\",\"createdAt\":\(now),\"until\":\(now)}"))]
        }
    }
}
#endif

private final class PassThroughWindow: UIWindow {}

/// One waiting request of any kind.
enum PendingApproval: Identifiable {
    case connector(VaultGrant, VaultPage)
    case login(LoginGrantItem, WebLoginsPage)
    case sms(SMSRequest)
    case mac(MacGrantItem)

    var id: String {
        switch self {
        case .connector(let g, _): return "c:\(g.id)"
        case .login(let g, _): return "l:\(g.id)"
        case .sms(let r): return "s:\(r.id)"
        case .mac(let g): return "m:\(g.id)"
        }
    }

    /// The deny call of this request.
    var path: String {
        switch self {
        case .connector(let g, _): return "/api/vault/grants/\(g.id)"
        case .login(let g, _): return "/api/vault/logins/\(g.id)"
        case .sms(let r): return "/api/vault/sms/\(r.id)"
        case .mac(let g): return "/api/vault/mac/\(g.id)"
        }
    }
}

/// What the popup shows of a request: all of it from the request itself (for a login: from the signed text, the same
/// text Face ID signs).
struct ApprovalFace {
    var symbol: String
    var kind: String
    var headline: String
    var big: String?
    var lines: [String] = []
    var rows: [(String, String)] = []
    var reason: String
    var warning: String?
    var danger = false
    var cannot: String?

    @MainActor
    static func of(_ a: PendingApproval) -> ApprovalFace {
        switch a {
        case .connector(let g, let page):
            let write = g.mode == "write"
            return ApprovalFace(symbol: "lock.shield.fill", kind: tr("Protected account"), headline: page.name(g.account),
                                rows: [(tr("Access"), write ? tr("Read and write") : tr("Read only")), (tr("Task"), g.taskTitle), (tr("Lasts"), "\(g.minutes) min")],
                                reason: g.reason, warning: write ? tr("The agent can also send, change and delete.") : nil, danger: write)
        case .mac(let g):
            let window = MacGuardKey.window
            return ApprovalFace(symbol: "laptopcomputer", kind: tr("Your computer"), headline: g.scopeText.prefix(1).uppercased() + g.scopeText.dropFirst(),
                                rows: [(tr("Task"), g.taskTitle), (tr("Lasts"), window == 0 ? tr("This step only") : tr("All tasks, {time}", ["time": MacGuardKey.windowText(window)]))],
                                reason: g.reason, danger: true)
        case .sms(let r):
            return ApprovalFace(symbol: "message.fill", kind: tr("SMS code"), headline: r.site,
                                rows: [(tr("Task"), r.taskTitle)] + (r.from.map { [(tr("SMS from"), $0)] } ?? []),
                                reason: r.reason)
        case .login(let g, _):
            var f: ApprovalFace
            if let s = g.shown {
                let sites = (s.sites ?? []).joined(separator: ", ")
                if s.kind == "logins-change" {
                    let lines = ShownChange.lines(s) ?? []
                    f = ApprovalFace(symbol: "square.and.pencil", kind: tr("Change in 1Password"), headline: lines.first ?? tr("Change"), lines: Array(lines.dropFirst()),
                                     rows: [(tr("Task"), s.task)], reason: s.reason)
                } else if let c = s.card {
                    f = ApprovalFace(symbol: "creditcard.fill", kind: tr("Payment"), headline: sites, big: c.amount.isEmpty ? nil : c.amount,
                                     rows: [(tr("Card"), s.items?.first.map(itemLabel) ?? tr("Card")), (tr("Task"), s.task), (tr("Valid for"), c.submit ? tr("One payment, Taskdesk presses pay") : tr("One payment"))],
                                     reason: s.reason, danger: true)
                } else {
                    f = ApprovalFace(symbol: "key.fill", kind: tr("Website login"), headline: sites,
                                     lines: (s.items ?? []).map { "\(itemLabel($0)) · \(s.vaultName($0.vault))" },
                                     rows: [(tr("Task"), s.task), (tr("Lasts"), tr("{n} h, only these logins", ["n": (s.minutes ?? 120) / 60]))], reason: s.reason)
                }
            } else {
                let card = g.kind == "card"
                f = ApprovalFace(symbol: card ? "creditcard.fill" : g.kind == "change" ? "square.and.pencil" : "key.fill",
                                 kind: card ? tr("Payment") : g.kind == "change" ? tr("Change in 1Password") : tr("Website login"),
                                 headline: g.sites.joined(separator: ", "), big: card ? g.amount : nil,
                                 lines: g.items.map { "\($0.id == nil ? tr("Any login for {host}", ["host": $0.host]) : $0.title) · \(g.vaultNames?[$0.vault] ?? $0.vault)" }, // i18n-ignore
                                 rows: [(tr("Task"), g.taskTitle), (tr("Lasts"), card ? tr("One payment") : "\(g.minutes / 60) h")], reason: g.reason, danger: card)
            }
            if !g.opens.isEmpty { f.warning = tr("Opens the vault token of {vaults} for this fetch.", ["vaults": g.opens.joined(separator: ", ")]) }
            if ApproveActions.loginCannotShow(g) { f.cannot = tr("This change cannot be shown as it would be signed. Update Taskdesk on the server, then look again.") }
            return f
        }
    }
}

struct ApprovalPrompt: View {
    @ObservedObject var center: ApprovalCenter
    @State private var busy = false
    @State private var code = ""
    @State private var auto: (code: String, sender: String?)?
    @State private var appeared = false
    @FocusState private var codeFocus: Bool

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(appeared ? 0.45 : 0).ignoresSafeArea()
            if appeared {
                card
                    .transition(.move(edge: .bottom))
            }
        }
        .animation(.spring(duration: 0.35), value: appeared)
        .onAppear { appeared = true }
    }

    @ViewBuilder private var card: some View {
        VStack(spacing: 0) {
            Capsule().fill(Palette.line).frame(width: 36, height: 5).padding(.top, 8)
            if let r = center.result {
                resultView(r.note, denied: r.denied, failed: r.failed)
            } else if let a = center.shown.first {
                request(a, of: center.shown.count)
                    .id(a.id)
                    .onAppear { prefill(a) }
            }
        }
        .frame(maxWidth: 520)
        // The surface runs to the screen's bottom edge; the content stays above the home indicator and the keyboard.
        .background {
            UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28, style: .continuous)
                .fill(Palette.surface).ignoresSafeArea(.container, edges: .bottom)
        }
    }

    private func resultView(_ n: ApproveActions.Note, denied: Bool, failed: PendingApproval?) -> some View {
        VStack(spacing: 14) {
            Image(systemName: !n.ok ? "xmark.octagon.fill" : denied ? "hand.raised.fill" : "checkmark.circle.fill")
                .font(.system(size: 64)).foregroundStyle(!n.ok ? Palette.danger : denied ? Palette.inkMuted : Palette.live)
                .symbolEffect(.bounce, value: n.text)
            Text(failed != nil ? tr("Approval failed") : !n.ok ? tr("Not done") : denied ? tr("Denied") : tr("Approved")).font(.title2.weight(.bold))
            Text(n.text).font(.callout).foregroundStyle(Palette.inkMuted).multilineTextAlignment(.center)
            if let a = failed {
                // Not a denial: the agent is told what failed and may ask again.
                Text(a.endsOnFailure ? tr("Nothing was denied. The agent is told why and may ask again.") : tr("The request is still open."))
                    .font(.footnote).foregroundStyle(Palette.inkFaint).multilineTextAlignment(.center)
                VStack(spacing: 10) {
                    if canRetry(a) {
                        Button { Task { busy = true; await center.tryAgain(); busy = false } } label: {
                            HStack {
                                if busy { ProgressView().tint(Palette.onInk) } else { Image(systemName: "arrow.clockwise") }
                                Text(tr("Try again"))
                            }
                            .font(.headline).frame(maxWidth: .infinity, minHeight: 52)
                            .foregroundStyle(Palette.onInk)
                            .background(Palette.ink, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .disabled(busy)
                    }
                    Button { center.dismissFailure() } label: {
                        Text(tr("Later")).font(.headline).frame(maxWidth: .infinity, minHeight: 48)
                            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Palette.line, lineWidth: 1))
                    }
                    .disabled(busy)
                }
                .padding(.top, 8)
            }
        }
        .padding(.horizontal, 24).padding(.top, 36).padding(.bottom, failed != nil ? 16 : 36)
        .frame(maxWidth: .infinity)
    }

    /// Try again helps unless Taskdesk said it cannot (a rate limit until a time, a sign-in to redo).
    private func canRetry(_ a: PendingApproval) -> Bool {
        a.endsOnFailure ? ApproveActions.retryable.contains(a.path) : true
    }

    private func request(_ a: PendingApproval, of count: Int) -> some View {
        let f = ApprovalFace.of(a)
        return VStack(spacing: 0) {
            HStack {
                Label(tr("Taskdesk approval"), systemImage: "checkmark.shield.fill").font(.footnote.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                Spacer()
                if count > 1 { Text(tr("1 of {n}", ["n": count])).font(.footnote.monospacedDigit()).foregroundStyle(Palette.inkFaint) }
                Button(tr("Later")) { center.putOff(a.id) }.font(.footnote.weight(.semibold)).padding(.leading, 10).disabled(busy)
            }
            .padding(.horizontal, 20).padding(.top, 10)

            ScrollView {
                VStack(spacing: 14) {
                    ZStack {
                        Circle().fill(f.danger ? Palette.dangerSoft : Palette.infoSoft).frame(width: 72, height: 72)
                        Image(systemName: f.symbol).font(.system(size: 30, weight: .semibold)).foregroundStyle(f.danger ? Palette.danger : Palette.info)
                    }
                    .padding(.top, 14)
                    VStack(spacing: 4) {
                        Text(f.kind.uppercased()).font(.caption.weight(.bold)).tracking(0.8).foregroundStyle(Palette.inkFaint)
                        if let big = f.big, !big.isEmpty { Text(big).font(.system(size: 40, weight: .bold).monospacedDigit()) }
                        Text(f.headline).font(f.big == nil ? .title2.weight(.bold) : .headline).multilineTextAlignment(.center)
                            .lineLimit(a.isMac ? 6 : 3).fontDesign(a.isMac ? .monospaced : .default)
                        ForEach(Array(f.lines.enumerated()), id: \.offset) { _, l in
                            Text(l).font(.subheadline).foregroundStyle(Palette.inkMuted).multilineTextAlignment(.center)
                        }
                    }
                    Text(f.reason).font(.body).multilineTextAlignment(.center).frame(maxWidth: .infinity)
                        .padding(12).background(Palette.bubble, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    VStack(spacing: 0) {
                        ForEach(Array(f.rows.enumerated()), id: \.offset) { n, row in
                            HStack(alignment: .firstTextBaseline) {
                                Text(row.0).foregroundStyle(Palette.inkMuted)
                                Spacer(minLength: 16)
                                Text(row.1).multilineTextAlignment(.trailing).fontWeight(.medium)
                            }
                            .font(.subheadline).padding(.vertical, 8)
                            if n < f.rows.count - 1 { Divider() }
                        }
                    }
                    if let w = f.warning { Label(w, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(f.danger ? Palette.danger : .orange) }
                    if let c = f.cannot { Text(c).font(.footnote).foregroundStyle(Palette.danger) }
                    if case .sms = a { smsField }
                }
                .padding(.horizontal, 20)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: 460)

            VStack(spacing: 10) {
                Button { Task { await approve(a) } } label: {
                    HStack {
                        if busy { ProgressView().tint(Palette.onInk) } else { Image(systemName: Biometry.name == "Touch ID" ? "touchid" : "faceid") }
                        Text(approveLabel(a))
                    }
                    .font(.headline).frame(maxWidth: .infinity, minHeight: 52)
                    .foregroundStyle(Palette.onInk)
                    .background(Palette.ink, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .disabled(busy || f.cannot != nil || (a.isSMS && SMSCode.clean(code).count < 3))
                .opacity(busy || f.cannot != nil || (a.isSMS && SMSCode.clean(code).count < 3) ? 0.5 : 1)
                Button(role: .destructive) { Task { await deny(a) } } label: {
                    Text(tr("Deny")).font(.headline).frame(maxWidth: .infinity, minHeight: 48)
                        .foregroundStyle(Palette.danger)
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Palette.danger.opacity(0.5), lineWidth: 1))
                }
                .disabled(busy)
            }
            .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 12)
        }
    }

    private var smsField: some View {
        VStack(spacing: 6) {
            TextField(tr("Code from the SMS"), text: Binding(get: { code }, set: { code = $0; auto = nil }))
                .textContentType(.oneTimeCode).keyboardType(.numberPad)
                .font(.title2.monospacedDigit().weight(.semibold)).multilineTextAlignment(.center)
                .focused($codeFocus)
                .padding(12).background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            if let s = auto?.sender { Label(tr("From the SMS of {sender}", ["sender": s]), systemImage: "message").font(.caption).foregroundStyle(Palette.inkMuted) }
        }
    }

    private func approveLabel(_ a: PendingApproval) -> String {
        if case .sms = a { return tr("Send with {biometry}", ["biometry": Biometry.name]) }
        return tr("Approve with {biometry}", ["biometry": Biometry.name])
    }

    /// An SMS request: the newest code the Shortcuts automation kept; else the field gets the keyboard (iOS suggests it).
    private func prefill(_ a: PendingApproval) {
        code = ""
        auto = nil
        guard case .sms(let r) = a else { return }
        if let k = SMSInbox.newest(after: Date(timeIntervalSince1970: r.createdAt / 1000)) {
            code = k.code
            auto = (k.code, k.sender)
        } else {
            codeFocus = true
        }
    }

    private func approve(_ a: PendingApproval) async {
        guard let pairing = Pairing.load() else { return }
        let api = API(pairing: pairing)
        busy = true
        defer { busy = false }
        let note: ApproveActions.Note?
        switch a {
        case .connector(let g, let page): note = await ApproveActions.connector(api: api, g, page)
        case .login(let g, let page): note = await ApproveActions.login(api: api, g, page)
        case .sms(let r): note = await ApproveActions.sms(api: api, r, code: SMSCode.clean(code), typed: auto?.code != SMSCode.clean(code), sender: auto?.sender)
        case .mac(let g): note = await ApproveActions.mac(api: api, g)
        }
        // Face ID cancelled: the request stays, nothing happened.
        guard let note else { return }
        Haptics.decided(ok: note.ok)
        center.finished(a.id, note, failed: note.ok ? nil : a)
    }

    private func deny(_ a: PendingApproval) async {
        guard let pairing = Pairing.load() else { return }
        busy = true
        defer { busy = false }
        let failed = await ApproveActions.deny(api: API(pairing: pairing), path: a.path)
        center.finished(a.id, failed ?? (true, tr("The agent is told.")), denied: failed == nil)
    }
}

extension PendingApproval {
    var isSMS: Bool { if case .sms = self { return true } else { return false } }
    var isConnector: Bool { if case .connector = self { return true } else { return false } }
    /// A failed approval ends a login, card, change or account request on Taskdesk (ApproveActions.failed); an SMS
    /// code or a Mac request stays open.
    var endsOnFailure: Bool {
        switch self {
        case .login, .connector: return true
        case .sms, .mac: return false
        }
    }
    var isMac: Bool { if case .mac = self { return true } else { return false } }
}
