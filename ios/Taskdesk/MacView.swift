import LocalAuthentication
import SwiftUI

/// Settings › Your Mac (server mode): everything about the person's Mac in one place. The channel's state and
/// "Run on my Mac without asking" (server/macchannel.ts), and the Mac guard (server/macguard.ts, MacGuard.swift):
/// pairing this iPhone with the Mac, how long one approval lasts, the Mac's open requests and its access now. The one
/// pairing also covers the Mac's website-logins key: right after it this iPhone adds that key (one Face ID), so on-request
/// logins can be approved on the Mac with Touch ID too (WebLogins.swift, docs/logins.md "On the Mac").
/// A Mac request's push (open: "mac") and a waiting request when the app comes to the front open this page.
struct MacView: View {
    @EnvironmentObject var store: Store
    @State private var mac: MacPage?
    @State private var guardState: VaultMac?
    @State private var logins: WebLoginsPage?
    @State private var triedAdd = false
    /// Paired: the Mac's logins key and the code, until the person says here that the Mac showed that code.
    @State private var confirmLogins: (key: String, code: String)?
    @State private var error: String?
    @State private var busy: String?
    @State private var note: (ok: Bool, text: String)?
    @State private var pairCode: String?
    /// This iPhone's Mac guard key (nil: none made yet), to tell whether the Mac's paired iPhone is this one.
    @State private var myKey: String? = MacGuardKey.existingPublicKey()
    @AppStorage(MacGuardKey.windowKey) private var macWindow = 120
    /// A load is under way: the 3-second poll skips its turn instead of piling up requests behind a slow one.
    @State private var loading = false

    var body: some View {
        List {
            if let note {
                Section { Label(note.text, systemImage: note.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill").foregroundStyle(note.ok ? Color.green : Color.red).font(.subheadline) }
            }
            if let error {
                Section { Text(error).foregroundStyle(.red).font(.subheadline) }
            }
            if let m = mac, let waiting = m.pendingList, !waiting.isEmpty {
                Section(tr("Waits for your OK")) { ForEach(waiting) { c in pairingRow(c) } }
            }
            if let m = mac, let refused = m.refused, !refused.isEmpty {
                Section {
                    ForEach(refused) { c in refusedRow(c) }
                } header: { Text(tr("Refused")) } footer: {
                    Text(tr("A refused computer cannot ask again. Forget lets it ask once more."))
                }
            }
            if let g = guardState {
                let open = g.grants.filter { $0.state == "pending" }
                if !open.isEmpty { Section(tr("Asks for your computer")) { ForEach(open) { r in macRequestRow(r) } } }
                let active = g.grants.filter { $0.state == "active" }
                if !active.isEmpty { Section(tr("Computer access now")) { ForEach(active) { r in macActiveRow(r) } } }
            }
            Section {
                if let m = mac {
                    LabeledContent(tr("Computer"), value: m.paired == nil ? tr("Not set up") : "\(m.host ?? m.paired?.name ?? tr("Computer")) · \(m.online == true ? tr("Connected") : tr("Offline"))") // i18n-ignore
                } else {
                    ProgressView()
                }
            } footer: {
                if mac != nil && mac?.paired == nil { Text(tr("Connect your computer in Taskdesk on the computer first (⇧D on the web).")) }
            }
            if let m = mac, m.paired != nil {
                Section {
                    Toggle(tr("Run on my computer without asking"), isOn: Binding(get: { m.auto?.on ?? false }, set: { on in Task { await setMacAuto(on: on) } }))
                        .tint(Palette.live) // the global tint (ink) is near white in dark mode: the white knob would vanish
                } footer: {
                    Text(tr("On: your agents' commands and moving a task to your computer run at once, without a card. While the computer is offline they wait and run when it is back. Every run is in the log (⇧D on the web)."))
                }
            }
            if let m = mac, m.paired != nil, m.online == true {
                Section {
                    Button { Task { await closing() } } label: {
                        Label(tr("I'm closing my computer"), systemImage: "laptopcomputer.slash")
                    }
                    .disabled(busy == "closing")
                } footer: {
                    Text(tr("Every task on your computer finishes its current step, pushes its work to its branch and goes on on the server. No new tasks go there until it connects again."))
                }
            }
            if let g = guardState { guardSection(g) }
        }
        .navigationTitle(tr("Your computer"))
        .navigationBarTitleDisplayMode(.inline)
        // Reads again every 3 s while the page is open: a loop in .task (ends with the page), not a Timer.publish kept in
        // the view, which started over each time the parent drew it again.
        .task {
            await load()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                if !loading { await load(quiet: true) }
            }
        }
    }

    /// This iPhone is the one the Mac trusts (the Mac's hello names the key; a hacked server could only lie about the
    /// display here, never about a grant).
    private func pairedHere(_ g: VaultMac) -> Bool { g.paired && g.phone != nil && g.phone == myKey }

    @ViewBuilder private func guardSection(_ g: VaultMac) -> some View {
        let here = pairedHere(g)
        let on = g.on ?? g.paired
        Section {
            LabeledContent(tr("Computer guard")) {
                // Offline: what the Mac said last (the server keeps it), so a paired iPhone still shows as paired.
                Text(g.id == nil ? tr("Computer offline") : g.connected ? (on ? tr("On") : tr("Off")) : "\(on ? tr("On") : tr("Off")) · " + tr("Computer offline")).foregroundStyle(on ? Color.green : .secondary) // i18n-ignore
            }
            // The phone app is paired with Taskdesk already; this row only says which phone approves the guard's requests.
            if g.paired || g.unpairQueued == true {
                LabeledContent(tr("Approvals"), value: here ? tr("On this phone") : g.unpairQueued == true ? tr("Ending (the computer hears it when back)") : tr("On another phone"))
            }
            if here && on {
                Picker(tr("One approval lasts"), selection: $macWindow) {
                    ForEach(MacGuardKey.windows, id: \.minutes) { w in Text(tr(w.label)).tag(w.minutes) }
                }
            }
            if here {
                if let c = confirmLogins {
                    // The server's "paired" alone proves nothing to this iPhone: only the person saw the Mac's dialog.
                    VStack(alignment: .leading, spacing: 8) {
                        Text(tr("Did your computer show exactly {code}, and did you click Trust there?", ["code": c.code])).font(.subheadline)
                        Text(tr("Then your computer can approve website logins with Touch ID too: {biometry} once, this phone seals your on-request vaults to the computer's key.", ["biometry": Biometry.name])).font(.caption).foregroundStyle(.secondary)
                        HStack {
                            Button {
                                MacGuardKey.pairedLoginsKey = c.key
                                confirmLogins = nil
                                triedAdd = true
                                Task { await addMacLogins(c.key, code: c.code) }
                            } label: { Label(tr("Yes, the same code"), systemImage: "faceid").frame(maxWidth: .infinity) }
                                .buttonStyle(InkButtonStyle())
                            Button(tr("No"), role: .destructive) {
                                confirmLogins = nil
                                note = (false, tr("Then something between your phone and your computer is wrong: nothing was sealed. Stop approvals on this phone below and turn them on again."))
                            }
                            .buttonStyle(.bordered)
                        }
                    }
                    .padding(.vertical, 4)
                } else if let k = MacGuardKey.pairedLoginsKey, g.loginsMac != k, logins?.macToAdd != nil {
                    // The pairing covered the Mac's logins key; adding it here needs only Face ID (no other code).
                    Button {
                        Task { await addMacLogins(k) }
                    } label: {
                        if busy == "logins" { ProgressView() } else { Label(tr("Approve website logins on the computer too"), systemImage: "faceid") }
                    }
                    .disabled(busy != nil)
                } else if g.loginsMac == nil, g.pair2 == true, logins != nil {
                    // Paired before 28.11.2026 (that code did not cover the Mac's logins key), or the Mac was removed:
                    // pairing once more covers it.
                    pairButton(g, label: tr("Confirm again for website logins on the computer"))
                    pairCodeView
                }
                if on {
                    Button(tr("Turn Computer guard off"), role: .destructive) { Task { await unpairMac(g, keep: false) } }
                        .disabled(busy != nil || !g.connected)
                }
            } else {
                pairButton(g, label: g.paired ? tr("Approve on this phone instead") : on ? tr("Approve on this phone too") : tr("Link with your computer"))
                if !g.connected { Text(tr("Your computer must be online for this.")).font(.caption).foregroundStyle(.secondary) }
                pairCodeView
            }
            if here && g.unpairQueued != true {
                // Only for the phone that approves: without it there is nothing to stop (turning on again replaces a half-done key).
                Button(tr("Stop approvals on this phone"), role: .destructive) { Task { await unpairMac(g, keep: true) } }
                    .disabled(busy != nil)
            }
        } header: { Text(tr("Computer guard")) } footer: {
            Text(guardFooter(g, here: here, on: on))
        }
    }

    private func guardFooter(_ g: VaultMac, here: Bool, on: Bool) -> String {
        let set = tr("You can also turn the guard on or off on your computer (⇧D or ⌘K in Taskdesk there), each time with Touch ID.")
        if !g.connected && g.id != nil && here { return tr("Your computer is offline right now; this is what it said last. This phone approves its requests again as soon as it is back.") + " " + set }
        if on && here {
            return macWindow == 0
                ? tr("Your computer runs nothing for the server (commands, sessions, Cua) without your approval: Touch ID on the computer, or {biometry} here, one for every step. The computer checks it itself, so a hacked server cannot get past it.", ["biometry": Biometry.name]) + " " + set
                : tr("Your computer runs nothing for the server (commands, sessions, Cua) without your approval: Touch ID on the computer, or {biometry} here. One approval opens it for all tasks for {time}; then it asks again. The computer checks the signature and the time itself.", ["biometry": Biometry.name, "time": MacGuardKey.windowText(macWindow)]) + " " + set
        }
        if on { return tr("On: your computer runs nothing for the server without Touch ID there. With “Approve on this phone too” you approve here with {biometry} as well, and website logins on the computer.", ["biometry": Biometry.name]) + " " + set }
        if here { return tr("Off: the server may use your computer without asking. Linked: you share your vaults, and once the guard is on this phone approves the computer's requests too.") + " " + set }
        return (g.connected ? tr("Off: the server may use your computer without asking. The guard is a switch on your computer. Link this phone to share your vaults with the computer and, with the guard on, to approve its requests here with {biometry}.", ["biometry": Biometry.name]) : tr("Your computer is not connected to Taskdesk right now.")) + " " + set
    }

    private func pairButton(_ g: VaultMac, label: String) -> some View {
        Button {
            Task { await pairMac(g) }
        } label: {
            // A filled button: as a plain list row it did not look like something to tap.
            if busy == "pair" { ProgressView().frame(maxWidth: .infinity) } else { Label(label, systemImage: "laptopcomputer.and.iphone").frame(maxWidth: .infinity) }
        }
        .buttonStyle(InkButtonStyle())
        .disabled(busy != nil || !g.connected)
    }

    @ViewBuilder private var pairCodeView: some View {
        if let pairCode {
            VStack(alignment: .leading, spacing: 4) {
                Text(pairCode).font(.title3.monospaced().weight(.semibold))
                Text(tr("Your computer shows a dialog now. Click Trust there only if it shows exactly this code.")).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func macRequestRow(_ g: MacGrantItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(tr("Your computer")).font(.subheadline.weight(.semibold))
                Spacer()
                Text(g.scopeText).font(.caption2.weight(.bold)).foregroundStyle(.red)
            }
            Text(g.reason).font(.body.monospaced()).lineLimit(10)
            Text("\(g.taskTitle) · " + (macWindow == 0 ? tr("this step only") : tr("all tasks for {time}", ["time": MacGuardKey.windowText(macWindow)]))).font(.caption).foregroundStyle(.secondary)
            HStack {
                Button {
                    Task { await approveMac(g) }
                } label: {
                    if busy == g.id { ProgressView().frame(maxWidth: .infinity) } else { Label(tr("Approve"), systemImage: "faceid").frame(maxWidth: .infinity) }
                }
                .buttonStyle(InkButtonStyle())
                Button(tr("Deny"), role: .destructive) { Task { await macAct(g, "deny") } }.buttonStyle(.bordered)
            }
            .disabled(busy != nil)
        }
        .padding(.vertical, 4)
    }

    private func macActiveRow(_ g: MacGrantItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(g.allTasks == true ? tr("Your computer: open for all tasks") : tr("Your computer: {scope}", ["scope": g.scopeText])).font(.subheadline.weight(.semibold))
                Spacer()
                if let until = g.until { Text(Date(timeIntervalSince1970: until / 1000), style: .timer).font(.caption.monospacedDigit()).foregroundStyle(.secondary) }
            }
            Text(g.allTasks == true ? tr("Approved for {task}", ["task": g.taskTitle]) + ": \(g.reason)" : "\(g.taskTitle): \(g.reason)").font(.caption).foregroundStyle(.secondary)
            Button(tr("End now"), role: .destructive) { Task { await endMac(g) } }.buttonStyle(.bordered)
        }
        .padding(.vertical, 4)
    }

    private func pairingRow(_ c: MacPage.Asking) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(tr("{name} waits for your OK to run your tasks. Allow it if it is yours.", ["name": c.label])).font(.subheadline)
            HStack {
                Button {
                    Task { await pairing(c, allow: true) }
                } label: {
                    if busy == "pairing-\(c.id)" { ProgressView().frame(maxWidth: .infinity) } else { Label(tr("Allow"), systemImage: "checkmark").frame(maxWidth: .infinity) }
                }
                .buttonStyle(InkButtonStyle())
                Button(tr("Refuse"), role: .destructive) { Task { await pairing(c, allow: false) } }.buttonStyle(.bordered)
            }
            .disabled(busy != nil)
        }
        .padding(.vertical, 4)
    }

    private func refusedRow(_ c: MacPage.Asking) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(c.label).font(.subheadline)
            HStack {
                Button(tr("Allow")) { Task { await pairing(c, allow: true) } }.buttonStyle(.bordered)
                Button(tr("Forget"), role: .destructive) { Task { await forgetRefused(c) } }.buttonStyle(.bordered)
            }
            .disabled(busy != nil)
        }
        .padding(.vertical, 4)
    }

    private func pairing(_ c: MacPage.Asking, allow: Bool) async {
        guard let api = store.api else { return }
        busy = "pairing-\(c.id)"
        defer { busy = nil }
        do {
            try await api.macPairing(allow: allow, mac: c.id)
            note = (true, allow ? tr("{name} is paired. It can run your tasks now.", ["name": c.label]) : tr("Refused. {name} stops asking.", ["name": c.label]))
        } catch {
            note = (false, error.localizedDescription)
        }
        await load()
    }

    private func forgetRefused(_ c: MacPage.Asking) async {
        guard let api = store.api else { return }
        busy = "pairing-\(c.id)"
        defer { busy = nil }
        do {
            try await api.macForgetRefused(mac: c.id)
            note = (true, tr("Forgotten. {name} may ask again.", ["name": c.label]))
        } catch {
            note = (false, error.localizedDescription)
        }
        await load()
    }

    /// One pairing for everything (commit, then reveal; server/macguardsig.ts pairCode): this iPhone sends a commitment
    /// to its key and a fresh nonce, the Mac answers with its logins key and its own nonce, then this iPhone reveals
    /// key and nonce and both screens show one code over all of it. After the Mac's Trust the person confirms here that
    /// it was the same code; then one Face ID adds the Mac's logins key (addMacLogins).
    private func pairMac(_ g: VaultMac) async {
        guard let api = store.api else { return }
        busy = "pair"
        defer { busy = nil }
        confirmLogins = nil
        do {
            let key = try MacGuardKey.publicKey()
            let nonce = MacGuardKey.pairNonce()
            let begin = try await api.send("/api/vault/mac/pair/begin", method: "POST", body: ["commit": MacGuardKey.pairCommit(key, nonce: nonce)], timeout: 70)
            let b = (try? JSONSerialization.jsonObject(with: begin) as? [String: Any]) ?? [:]
            guard b["ok"] as? Bool == true, let macNonce = b["macNonce"] as? String else { throw APIError.http(0, (b["error"] as? String) ?? tr("The computer did not answer. Update Taskdesk on the computer.")) }
            let loginsKey = b["loginsKey"] as? String
            // A new pairing replaces what the last one covered.
            MacGuardKey.pairedLoginsKey = nil
            let code = MacGuardKey.pairCode(key, loginsKey: loginsKey, nonce: nonce, macNonce: macNonce)
            pairCode = code
            let data = try await api.send("/api/vault/mac/pair", method: "POST", body: ["publicKey": key, "nonce": nonce], timeout: 330)
            let o = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            pairCode = nil
            if o["ok"] as? Bool == true {
                if let loginsKey {
                    confirmLogins = (loginsKey, code)
                    note = (true, tr("Your computer says yes. Confirm the code below."))
                } else {
                    note = (true, tr("Computer guard is on, if your computer showed {code} and you clicked Trust. Your computer now asks here before it runs anything for the server.", ["code": code]))
                }
            } else {
                note = (false, (o["error"] as? String) ?? tr("The computer did not confirm."))
            }
        } catch {
            pairCode = nil
            note = (false, error.localizedDescription)
        }
        await load()
    }

    /// Face ID once: signs the Mac's logins key (the one the pairing's code covered, kept here) with the Mac guard key,
    /// opens this iPhone's copy of each on-request token and seals it to the Mac key right here. Only the new
    /// ciphertexts and the signature leave the phone.
    private func addMacLogins(_ macKey: String, code: String? = nil) async {
        guard let api = store.api, let page = logins else { return }
        busy = "logins"
        defer { busy = nil }
        triedAdd = true
        let ctx = LAContext()
        let reason = code.map { tr("Let your computer (code {code}) approve website logins with Touch ID too", ["code": $0]) } ?? tr("Let your paired computer approve website logins with Touch ID too")
        ctx.localizedReason = reason
        do {
            do {
                try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
            } catch { return }
            let text = LoginsKey.macKeyText(macKey)
            let signature = try MacGuardKey.sign(text, context: ctx)
            var sealed: [String: Any] = [:]
            for (slug, box) in page.macSeal ?? [:] {
                guard let box, box.kid == LoginsKey.existing().map(LoginsKey.code) else { continue }
                var token = try LoginsKey.open(box, .release, person: page.person, vault: slug, context: ctx)
                let s = try LoginsKey.seal(token, to: macKey, .release, person: page.person, vault: slug)
                token = ""
                sealed[slug] = ["v": s.v, "epk": s.epk, "box": s.box, "kid": s.kid]
            }
            // Linking: this iPhone's own vaults go to the computer too (its keep copies), so both show the same vaults.
            var keep: [String: Any] = [:]
            for (slug, box) in page.macKeep ?? [:] {
                guard let box, box.kid == LoginsKey.existing().map(LoginsKey.code) else { continue }
                var token = try LoginsKey.open(box, .keep, person: page.person, vault: slug, context: ctx)
                let s = try LoginsKey.seal(token, to: macKey, .keep, person: page.person, vault: slug)
                token = ""
                keep[slug] = ["v": s.v, "epk": s.epk, "box": s.box, "kid": s.kid]
            }
            _ = try await api.send("/api/vault/logins/mac/approve", method: "POST", body: ["publicKey": macKey, "text": text, "signature": signature, "sealed": sealed, "keep": keep], timeout: 20)
            note = (true, tr("Website logins on request can now be approved on your computer with Touch ID too."))
        } catch { note = (false, error.localizedDescription) }
        await load()
    }

    /// Unpair (keep: the guard stays as set on the Mac) or turn the guard off: signed here, so only this iPhone can do it
    /// (the Mac checks the signature). Unpairing always works: this iPhone forgets its side at once, and the signed
    /// unpair waits on the server while the Mac is offline. Without a key or a Mac id there is nothing to sign: then only
    /// this iPhone and the server forget.
    private func unpairMac(_ mac: VaultMac, keep: Bool) async {
        guard let api = store.api else { return }
        busy = "pair"
        defer { busy = nil }
        do {
            var signed: (text: String, signature: String)?
            if let id = mac.id, MacGuardKey.existingPublicKey() != nil {
                let text = MacGuardKey.unpairText(mac: id, keep: keep)
                let reason = keep ? tr("Stop approving your computer's requests on this phone") : tr("Turn the Computer guard off: the server may use your computer without asking again")
                signed = (text, try await MacGuardKey.sign(text, reason: reason))
            } else if !keep {
                return
            }
            // This iPhone's side goes now, whatever the Mac says.
            MacGuardKey.pairedLoginsKey = nil
            confirmLogins = nil
            pairCode = nil
            var o: [String: Any] = [:]
            if let signed {
                let data = try await api.send("/api/vault/mac/unpair", method: "POST", body: ["text": signed.text, "signature": signed.signature, "queue": keep], timeout: 40)
                o = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            }
            if o["ok"] as? Bool != true {
                // The server's copy of the pairing goes too (the Mac's logins key it sealed to).
                _ = try? await api.send("/api/vault/logins/mac/remove", method: "POST", body: [:], timeout: 20)
            }
            if o["ok"] as? Bool == true {
                note = (true, o["queued"] as? Bool == true
                    ? tr("Stopped here. Your computer forgets this phone as soon as it is online again.")
                    : keep ? (mac.on == true ? tr("This phone no longer approves. Your Computer guard stays as it is: requests now ask on the computer with Touch ID.") : tr("This phone no longer approves. Your Computer guard stays as it is: off.")) : tr("Computer guard is off."))
            } else if signed == nil {
                note = (true, tr("Stopped here."))
            } else {
                note = (false, tr("Stopped here, but your computer did not take it ({error}). On the computer: Taskdesk ⇧D › Computer guard › Forget the phone (Touch ID). Turning it on again here also replaces it.", ["error": (o["error"] as? String) ?? tr("no answer")]))
            }
        } catch MacGuardKey.Failure.cancelled {
            return
        } catch { note = (false, error.localizedDescription) }
        await load()
    }

    private func approveMac(_ g: MacGrantItem) async {
        guard let api = store.api else { return }
        busy = g.id
        defer { busy = nil }
        guard let n = await ApproveActions.mac(api: api, g) else { return }
        Haptics.decided(ok: n.ok)
        note = n
        await load()
    }

    private func endMac(_ g: MacGrantItem) async {
        guard let api = store.api else { return }
        do {
            let text = MacGuardKey.revokeText(g)
            let signature = try await MacGuardKey.sign(text, reason: tr("End the computer access now"))
            _ = try await api.send("/api/vault/mac/\(g.id)/end", method: "POST", body: ["text": text, "signature": signature], timeout: 40)
        } catch MacGuardKey.Failure.cancelled {
            return
        } catch { note = (false, error.localizedDescription) }
        await load()
    }

    private func macAct(_ g: MacGrantItem, _ action: String) async {
        guard let api = store.api else { return }
        do {
            _ = try await api.send("/api/vault/mac/\(g.id)/\(action)", method: "POST", body: [:], timeout: 20)
        } catch { note = (false, error.localizedDescription) }
        await load()
    }


    private func load(quiet: Bool = false) async {
        guard let api = store.api else { return }
        loading = true
        defer { loading = false }
        do {
            async let m = api.mac()
            async let v = api.send("/api/vault", timeout: 20)
            let (page, data) = try await (m, v)
            mac = page
            guardState = try JSONDecoder().decode(MacGuardPage.self, from: data).mac
            logins = (try? JSONDecoder().decode(LoginsEnvelope.self, from: data))?.logins
            if let logins { ItemVaults.learn(logins) }
            error = nil
            // Paired, but the Mac's logins key is not added yet (Face ID was cancelled, or the app opened for it): ask
            // once per visit, with Face ID only.
            myKey = MacGuardKey.existingPublicKey()
            if !triedAdd, busy == nil, confirmLogins == nil, let g = guardState, pairedHere(g), let k = MacGuardKey.pairedLoginsKey, g.loginsMac != k, logins?.macToAdd != nil {
                triedAdd = true
                Task { await addMacLogins(k) }
            }
        } catch { if !quiet { self.error = error.localizedDescription } }
    }

    private func closing() async {
        guard let api = store.api else { return }
        busy = "closing"
        defer { busy = nil }
        do {
            let r = try await api.macClosing()
            note = (true, r.moving == 0 ? tr("No task runs on your computer: close it whenever you like.") : r.working > 0 ? (r.moving == 1 ? tr("Moving 1 task to the server: working ones finish their step, push and go on there (up to a minute).") : tr("Moving {n} tasks to the server: working ones finish their step, push and go on there (up to a minute).", ["n": r.moving])) : (r.moving == 1 ? tr("Moving 1 task to the server.") : tr("Moving {n} tasks to the server.", ["n": r.moving])))
        } catch {
            note = (false, error.localizedDescription)
        }
    }

    private func setMacAuto(on: Bool) async {
        guard let api = store.api else { return }
        let before = mac?.auto
        mac?.auto = MacAuto(on: on)
        do {
            mac?.auto = try await api.setMacAuto(on: on)
        } catch {
            mac?.auto = before
            note = (false, error.localizedDescription)
        }
    }
}

/// The Mac part of /api/vault.
private struct MacGuardPage: Decodable { var mac: VaultMac? }
