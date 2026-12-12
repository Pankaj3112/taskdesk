import CryptoKit
import LocalAuthentication
import SwiftUI

/// Taskdesk's own vaults on the phone (server/pwstore.ts, docs/passwords.md): Settings › Protected › Passwords. One Face ID
/// opens this phone's keep copy of every vault's key; then the vaults read and change here, and the secrets never pass
/// the server in the clear (the phone seals every changed field itself). A lower level needs the vault's key, so only
/// this phone can make a vault less protected. Opening also hands the logins to iOS AutoFill (TaskdeskAutoFill).
@MainActor final class PwSession: ObservableObject {
    @Published var page: PwPage?
    @Published var error: String?
    @Published var busy = false
    /// Opened vaults: slug → (token, key). Only in memory, gone when the screen goes.
    @Published private(set) var opened: [String: (token: String, key: P256.KeyAgreement.PrivateKey)] = [:]
    /// Opened fields: "<slug>/<item>/<field>" → value.
    private var plain: [String: String] = [:]

    var unlocked: Bool { !opened.isEmpty }

    /// Pages of these vaults on screen (the list and a vault pushed from it). Pushing a vault hides the list, so the
    /// list's onDisappear alone must not lock: only leaving all of them (or the app going to the background) does.
    private var shown = 0
    func appeared() { shown += 1 }
    func disappeared() {
        shown -= 1
        // A push shows the new page before or after the old one leaves; look again once the move is done.
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(600))
            if shown <= 0 { lock() }
        }
    }

    func load(_ api: API?) async {
        guard let api else { return }
        await PwShared.sendSaves(api)
        do {
            page = try JSONDecoder().decode(PwPage.self, from: await api.send("/api/vault/passwords", timeout: 15))
            error = nil
            if let page { PwShared.save(page, keyBlob: LoginsKey.secureEnclaveBlob()) }
        } catch { self.error = error.localizedDescription }
    }

    /// One Face ID, every vault this phone holds a keep copy for.
    func unlock() async {
        guard let page, let blob = LoginsKey.secureEnclaveBlob() else { error = PwCrypto.Failure.noKey.localizedDescription; return }
        let ctx = LAContext()
        ctx.touchIDAuthenticationAllowableReuseDuration = 10
        do {
            try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: tr("Open your Taskdesk vaults"))
        } catch {
            // Cancelled by the person: nothing to say. Anything else (no passcode, biometry locked) must show, or the
            // button looks dead.
            let code = (error as? LAError)?.code
            if code != .userCancel && code != .systemCancel && code != .appCancel { self.error = error.localizedDescription }
            return
        }
        var out: [String: (String, P256.KeyAgreement.PrivateKey)] = [:]
        var problems: [String] = []
        for v in page.vaults {
            do {
                let token = try PwCrypto.openKeep(v, person: page.person, blob: blob, context: ctx)
                out[v.slug] = (token, try PwCrypto.key(fromToken: token, person: page.person, vault: v))
            } catch { problems.append("\(v.name): \(error.localizedDescription)") }
        }
        opened = out.mapValues { (token: $0.0, key: $0.1) }
        plain = [:]
        error = problems.isEmpty ? nil : problems.joined(separator: "\n")
        publishAutoFill()
    }

    func lock() {
        opened = [:]
        plain = [:]
    }

    func value(_ v: PwVault, _ it: PwItem, _ field: String) -> String? {
        let k = "\(v.slug)/\(it.id)/\(field)"
        if let s = plain[k] { return s }
        guard let page, let key = opened[v.slug]?.key, let s = it.fields[field] else { return nil }
        let got = try? PwCrypto.open(s, key: key, person: page.person, vault: v.slug, item: it.id, field: field)
        plain[k] = got
        return got
    }

    /// The username of a login: from the opened vault, else the one this phone kept at the last unlock
    /// (PwShared.users), so a list tells accounts of one site apart (several Google logins) while the vaults are shut.
    func user(_ v: PwVault, _ it: PwItem) -> String? {
        if let u = value(v, it, "username"), !u.isEmpty { return u }
        return cachedUsers["\(v.slug)/\(it.id)"].flatMap { $0.isEmpty ? nil : $0 }
    }
    private lazy var cachedUsers = PwShared.users()

    /// The usernames for the logins iOS offers above the keyboard (only after an unlock: they are sealed).
    private func publishAutoFill() {
        guard let page else { return }
        var entries: [PwShared.Entry] = []
        for v in page.vaults where opened[v.slug] != nil {
            for it in v.items where !it.archived && it.kind == "login" && (it.fields["password"] != nil || it.fields["otp"] != nil) {
                let user = value(v, it, "username") ?? ""
                for h in it.hosts { entries.append(.init(host: h, user: user, record: "\(v.slug)/\(it.id)", title: it.title, password: it.fields["password"] != nil, code: it.fields["otp"] != nil)) }
            }
            for it in v.items where !it.archived && it.kind == "passkey" {
                guard let pk = value(v, it, "passkey").flatMap({ try? PwPasskey.parse($0) }) else { continue }
                entries.append(.init(host: pk.rpId, user: pk.userName, record: "\(v.slug)/\(it.id)", title: it.title, password: false, code: false, passkey: pk))
            }
        }
        PwShared.publish(entries)
        // Every login's username, also those iOS does not offer (no password or code yet), for the lists.
        var u = PwShared.users()
        for v in page.vaults where opened[v.slug] != nil {
            for it in v.items where !it.archived { if let n = value(v, it, "username"), !n.isEmpty { u["\(v.slug)/\(it.id)"] = n } }
        }
        PwShared.setUsers(u)
        cachedUsers = u
    }

    /// Saves an item: only the changed fields go, each sealed here to the vault's key.
    func save(_ api: API?, vault v: PwVault, item: PwItem?, title: String, url: String, values: [String: String]) async -> Bool {
        guard let api, let page else { return false }
        let id = item?.id ?? PwCrypto.newId()
        var fields: [String: Any] = [:]
        error = nil
        do {
            for (f, val) in values {
                let was = item.flatMap { value(v, $0, f) } ?? ""
                if val == was { continue }
                if val.isEmpty { fields[f] = NSNull() } else {
                    let s = try PwCrypto.seal(val, vault: v, person: page.person, item: id, field: f)
                    fields[f] = ["v": s.v, "epk": s.epk, "box": s.box, "kid": s.kid]
                }
                plain["\(v.slug)/\(id)/\(f)"] = val
            }
            var body: [String: Any] = ["vault": v.slug, "id": id, "title": title, "fields": fields]
            if item?.urls.first ?? "" != url { body["urls"] = url.isEmpty ? [] : [url] }
            if item == nil { body["kind"] = "login" }
            busy = true
            defer { busy = false }
            _ = try await api.send("/api/vault/passwords/item", method: "POST", body: body)
            await load(api)
            publishAutoFill()
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    func delete(_ api: API?, vault v: PwVault, item: PwItem) async {
        guard let api else { return }
        do {
            _ = try await api.send("/api/vault/passwords/delete", method: "POST", body: ["vault": v.slug, "id": item.id])
            await load(api)
            publishAutoFill()
        } catch { self.error = error.localizedDescription }
    }

    /// A new level. Up works without the key; down hands the key this phone opened over for this one change.
    func setLevel(_ api: API?, vault v: PwVault, level: String) async {
        guard let api else { return }
        var body: [String: Any] = ["vault": v.slug, "level": level]
        if PwLevel.rank(level) < PwLevel.rank(v.level) {
            // Less protected needs the vault's key: open the vaults first instead of failing quietly.
            if opened[v.slug] == nil { await unlock() }
            guard let token = opened[v.slug]?.token else { error = tr("Open the vaults with {biometry} first: only this phone can make a vault less protected.", ["biometry": Biometry.name]); return }
            body["token"] = token
        }
        do {
            _ = try await api.send("/api/vault/passwords/level", method: "POST", body: body)
            await load(api)
        } catch { self.error = error.localizedDescription }
    }
}

enum PwLevel {
    static let all = ["free", "approval", "never"]
    static func rank(_ l: String) -> Int { all.firstIndex(of: l) ?? 0 }
    static func name(_ l: String) -> String { l == "free" ? tr("Free for agents") : l == "approval" ? tr("Agents ask first") : tr("Never for agents") }
    static func icon(_ l: String) -> String { l == "free" ? "lock.open" : l == "approval" ? "faceid" : "hand.raised" }
    static func detail(_ l: String) -> String {
        l == "free" ? tr("Agents fill its logins at once.") : l == "approval" ? tr("Agents ask, you approve here with {biometry}.", ["biometry": Biometry.name]) : tr("Only you, here and in Taskdesk; agents never get them.")
    }
}

/// The row in Settings › Protected.
struct PasswordVaultsLink: View {
    var body: some View {
        Section {
            NavigationLink { PasswordVaultsView() } label: { Label(tr("Passwords"), systemImage: "key.horizontal") }
        } footer: {
            Text(tr("Your vaults in Taskdesk: open, change, and set how much agents may use them."))
        }
    }
}

struct PasswordVaultsView: View {
    @EnvironmentObject var store: Store
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var s = PwSession()

    var body: some View {
        List {
            if let e = s.error { Section { Text(e).foregroundStyle(.red).font(.subheadline) } }
            if let page = s.page {
                Section {
                    if page.vaults.isEmpty { Text(tr("No vaults yet. Make one in Taskdesk: Settings › Passwords.")).foregroundStyle(.secondary) }
                    ForEach(page.vaults) { v in
                        NavigationLink { PwVaultView(s: s, slug: v.slug) } label: {
                            HStack {
                                Image(systemName: PwLevel.icon(v.level)).frame(width: 24).foregroundStyle(v.level == "free" ? Color.secondary : Color.green)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(v.name).font(.subheadline.weight(.medium))
                                    Text("\(PwLevel.name(v.level)) · " + tr("{n} items", ["n": v.items.filter { !$0.archived }.count]) + (v.from?.sync == true ? " · " + tr("synced") : "")).font(.caption).foregroundStyle(.secondary) // i18n-ignore
                                }
                            }
                        }
                    }
                } footer: {
                    Text(s.unlocked ? tr("Open until you leave this page.") : tr("To fill passwords in Safari and other apps: iOS Settings › General › AutoFill & Passwords › turn on Taskdesk."))
                }
                Section {
                    if s.unlocked {
                        Button(tr("Lock")) { s.lock() }
                    } else {
                        Button { Task { await s.unlock() } } label: { Label(tr("Open with {biometry}", ["biometry": Biometry.name]), systemImage: "faceid") }
                    }
                }
                // Secrets (docs/secrets.md): keys for programs live on the web page; their approvals come here.
                Section { } footer: { Text(tr("Keys and tokens for agents, connectors and models are on Settings › Secrets in Taskdesk on your computer or the web. Keys that ask you are approved here.")) }
            } else if s.error == nil {
                ProgressView()
            }
        }
        .navigationTitle(tr("Passwords"))
        .task { await s.load(store.api) }
        .refreshable { await s.load(store.api) }
        .onAppear { s.appeared() }
        .onDisappear { s.disappeared() }
        .onChange(of: scenePhase) { _, p in if p == .background { s.lock() } }
    }
}

struct PwVaultView: View {
    @EnvironmentObject var store: Store
    @ObservedObject var s: PwSession
    let slug: String
    @State private var query = ""
    @State private var editing: PwItem?
    @State private var adding = false

    private var vault: PwVault? { s.page?.vaults.first { $0.slug == slug } }

    var body: some View {
        List {
            // Errors of this page (level, delete, Face ID) show here: the list page's error line is out of sight.
            if let e = s.error { Section { Text(e).foregroundStyle(.red).font(.subheadline) } }
            if let v = vault {
                Section {
                    Picker(selection: Binding(get: { v.level }, set: { l in Task { await s.setLevel(store.api, vault: v, level: l) } })) {
                        ForEach(PwLevel.all, id: \.self) { l in Label(PwLevel.name(l), systemImage: PwLevel.icon(l)).tag(l) }
                    } label: { Text(tr("Agents")) }
                } footer: { Text(PwLevel.detail(v.level) + (s.unlocked ? "" : " " + tr("Making it less protected needs the vault open."))) }
                let items = v.items.filter { !$0.archived && (query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) || (s.user(v, $0)?.localizedCaseInsensitiveContains(query) ?? false) || $0.hosts.contains { $0.localizedCaseInsensitiveContains(query) }) }.sorted {
                    let t = $0.title.localizedCaseInsensitiveCompare($1.title)
                    return t != .orderedSame ? t == .orderedAscending : (s.user(v, $0) ?? "").localizedCaseInsensitiveCompare(s.user(v, $1) ?? "") == .orderedAscending
                }
                Section {
                    ForEach(items) { it in
                        Button { editing = it } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(it.title).font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                                    if let u = s.user(v, it) { Text(u).font(.subheadline).foregroundStyle(.primary).lineLimit(1).truncationMode(.middle) }
                                    Text((it.kind == "passkey" ? "Passkey · " : "") + (it.kind == "card" ? "•••• \(it.last4 ?? "")" : it.hosts.first ?? it.kind)).font(.caption).foregroundStyle(.secondary) // i18n-ignore
                                }
                                Spacer()
                                if it.fields["otp"] != nil { PwCodeChip(s: s, vault: v, item: it) }
                            }
                        }
                        .swipeActions { Button(tr("Delete"), role: .destructive) { Task { await s.delete(store.api, vault: v, item: it) } } }
                    }
                }
            }
        }
        .searchable(text: $query)
        .navigationTitle(vault?.name ?? "")
        .onAppear { s.appeared() }
        .onDisappear { s.disappeared() }
        .toolbar {
            // Shut: a Face ID button instead of nothing, so opening (and then adding) is one tap here.
            if s.unlocked {
                Button { adding = true } label: { Image(systemName: "plus") }.accessibilityLabel(tr("New login"))
            } else {
                Button { Task { await s.unlock() } } label: { Image(systemName: Biometry.name == "Touch ID" ? "touchid" : "faceid") }
                    .accessibilityLabel(tr("Open with {biometry}", ["biometry": Biometry.name]))
            }
        }
        .sheet(item: $editing) { it in if let v = vault { PwItemEditor(s: s, vault: v, item: it).environmentObject(store) } }
        .sheet(isPresented: $adding) { if let v = vault { PwItemEditor(s: s, vault: v, item: nil).environmentObject(store) } }
    }
}

struct PwItemEditor: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var s: PwSession
    let vault: PwVault
    let item: PwItem?
    @State private var title = ""
    @State private var url = ""
    @State private var username = ""
    @State private var password = ""
    @State private var otp = ""
    @State private var notes = ""
    @State private var show = false
    @State private var loaded = false
    @State private var copied = false

    private var canRead: Bool { s.unlocked }

    var body: some View {
        NavigationStack {
            Form {
                // Save and Face ID errors show here too: the vault page's error line is under this sheet.
                if let e = s.error { Section { Text(e).foregroundStyle(.red).font(.subheadline) } }
                Section {
                    TextField(tr("Title"), text: $title)
                    if item?.kind == "passkey" { LabeledContent(tr("Website"), value: url) } else {
                        TextField(tr("Website"), text: $url).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                if item?.kind == "passkey" {
                    Section {
                        LabeledContent(tr("Account"), value: canRead ? (s.value(vault, item!, "username") ?? "") : "••••")
                    } footer: { Text(tr("A passkey for {site}. Taskdesk signs in with it when the site asks (Settings › General › AutoFill & Passwords › Taskdesk). Agents never use it.", ["site": item?.hosts.first ?? tr("this site")])) }
                } else if item?.kind == "card" {
                    Section { Text(tr("Cards: •••• {card}. Change cards in Taskdesk.", ["card": (item?.last4 ?? "") + (item?.exp.map { " · \($0)" } ?? "")])).font(.caption).foregroundStyle(.secondary) }
                } else if canRead {
                    Section {
                        TextField(tr("Username"), text: $username).textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.username)
                        HStack {
                            if show { TextField(tr("Password"), text: $password).textInputAutocapitalization(.never).autocorrectionDisabled().font(.body.monospaced()) } else { SecureField(tr("Password"), text: $password) }
                            Button { show.toggle() } label: { Image(systemName: show ? "eye.slash" : "eye") }.buttonStyle(.borderless)
                            Button { PwCopy.copy(password) { copied = $0 } } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc") }
                                .buttonStyle(.borderless).accessibilityLabel(copied ? tr("Copied") : tr("Copy password"))
                        }
                        Button(tr("Generate a strong password")) { password = PwCrypto.generate(); show = true }
                        if let sp = try? PwTotp.spec(otp) { PwLiveCode(spec: sp) }
                        TextField(tr("One-time code secret"), text: $otp).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                    Section(tr("Notes")) { TextField(tr("Notes"), text: $notes, axis: .vertical).lineLimit(3 ... 10) }
                } else if let item {
                    // Shut: what is saved shows as dots, so nothing looks empty; Face ID opens it.
                    Section {
                        if let u = s.user(vault, item) { LabeledContent(tr("Username"), value: u) } else if item.fields["username"] != nil { LabeledContent(tr("Username"), value: "••••••••") }
                        if item.fields["password"] != nil { LabeledContent(tr("Password"), value: "••••••••••") }
                        if item.fields["otp"] != nil { LabeledContent(tr("One-time code"), value: "••• •••").font(.body.monospaced()) }
                        if item.fields["notes"] != nil { LabeledContent(tr("Notes"), value: "••••••") }
                        Button { Task { await s.unlock() } } label: { Label(tr("Show with {biometry}", ["biometry": Biometry.name]), systemImage: Biometry.name == "Touch ID" ? "touchid" : "faceid") }
                    } footer: { Text(tr("Saved and sealed. Open the vaults to see and change them.")) }
                }
                if let n = item?.versions, n > 0 { Section { Text(n == 1 ? tr("1 earlier version kept in Taskdesk.") : tr("{n} earlier versions kept in Taskdesk.", ["n": n])).font(.caption).foregroundStyle(.secondary) } }
            }
            .navigationTitle(item == nil ? tr("New login") : item!.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Save")) {
                        Task {
                            let values = canRead && item?.kind != "card" && item?.kind != "passkey" ? ["username": username, "password": password, "otp": otp, "notes": notes] : [:]
                            if await s.save(store.api, vault: vault, item: item, title: title, url: url, values: values) { dismiss() }
                        }
                    }
                    .disabled(s.busy || title.trimmingCharacters(in: .whitespaces).isEmpty && url.isEmpty && username.isEmpty)
                }
            }
            .onAppear {
                guard !loaded else { return }
                loaded = true
                s.error = nil
                title = item?.title ?? ""
                url = item?.urls.first ?? ""
                fill()
            }
            .onChange(of: s.unlocked) { _, open in if open { fill() } }
        }
    }
}

extension PwItemEditor {
    fileprivate func fill() {
        guard let item, s.unlocked else { return }
        username = s.value(vault, item, "username") ?? ""
        password = s.value(vault, item, "password") ?? ""
        otp = s.value(vault, item, "otp") ?? ""
        notes = s.value(vault, item, "notes") ?? ""
    }
}

/// The current one-time code with the seconds left; a tap copies it (expires from the clipboard in 90 s).
struct PwLiveCode: View {
    let spec: PwTotp.Spec
    @State private var copied = false
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { t in
            let code = PwTotp.code(spec, at: t.date)
            let left = spec.period - Int(t.date.timeIntervalSince1970) % spec.period
            Button {
                PwCopy.copy(code) { copied = $0 }
            } label: {
                LabeledContent(copied ? tr("Copied") : tr("Code now")) {
                    HStack(spacing: 8) {
                        Text(PwLiveCode.spaced(code)).font(.title3.monospaced().weight(.semibold)).foregroundStyle(.primary)
                        Text("\(left)s").font(.caption.monospacedDigit()).foregroundStyle(left <= 5 ? .red : .secondary)
                    }
                }
            }
            .accessibilityLabel(tr("One-time code {code}, {n} seconds left. Tap to copy.", ["code": code, "n": left]))
        }
    }
    static func spaced(_ c: String) -> String { let h = (c.count + 1) / 2; return "\(c.prefix(h)) \(c.dropFirst(h))" }
}

/// Copies a secret for 90 s, this phone only, with a tap the person feels and a short "Copied": a silent copy button
/// looks like a dead tap.
enum PwCopy {
    @MainActor static func copy(_ text: String, shown: @escaping @MainActor (Bool) -> Void) {
        guard !text.isEmpty else { return }
        UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: text]], options: [.expirationDate: Date().addingTimeInterval(90), .localOnly: true])
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        shown(true)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            shown(false)
        }
    }
}

/// A list row's code: dots while the vaults are shut, the live code once open.
struct PwCodeChip: View {
    @ObservedObject var s: PwSession
    let vault: PwVault
    let item: PwItem
    var body: some View {
        if let otp = s.value(vault, item, "otp"), let sp = try? PwTotp.spec(otp) {
            TimelineView(.periodic(from: .now, by: 1)) { t in
                Text(PwLiveCode.spaced(PwTotp.code(sp, at: t.date))).font(.subheadline.monospaced()).foregroundStyle(.primary)
            }
        } else {
            Text("••• •••").font(.subheadline.monospaced()).foregroundStyle(.secondary)
        }
    }
}

extension PwShared {
    /// The app's half of saving from other apps: tells the extension where to send a save itself (a Tailscale pairing
    /// only; the Taskdesk network needs the app's node) and sends the saves that waited. Each time the app opens.
    @MainActor static func sendSaves(_ api: API) async {
        let p = api.pairing
        setServer(p.mesh == nil && !p.isDemo ? p.baseURL.map { Server(base: $0.absoluteString, token: p.token) } : nil)
        guard !pending().isEmpty, !p.isDemo else { return }
        let sent = await flush { body in
            do { _ = try await api.send("/api/vault/passwords/item", method: "POST", body: body, timeout: 15) }
            catch APIError.offline(_), APIError.viewOnly, APIError.mesh(_) { throw PwSave.Offline() }
        }
        if sent > 0, let page = try? JSONDecoder().decode(PwPage.self, from: await api.send("/api/vault/passwords", timeout: 15)) {
            save(page, keyBlob: LoginsKey.secureEnclaveBlob())
        }
    }
}
