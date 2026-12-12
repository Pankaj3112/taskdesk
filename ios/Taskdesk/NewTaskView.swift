import SwiftUI

struct NewTaskView: View {
    let onCreated: (String) -> Void
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var prompt = ""
    /// The id of a new task that did not start, with its text: the same text sent again keeps the id (and so the
    /// Idempotency-Key), so a try whose answer was lost never becomes a second task (#984).
    @State private var kept: (id: String, text: String)?
    @State private var folders: [Folder] = []
    /// "auto": Taskdesk picks the folder from the task, or makes a new one. The default for every new task.
    @State private var cwd = "auto"
    @State private var place = ""
    /// Incognito: the agent runs in an empty box and knows nothing of the person. No folder, no place.
    @State private var incognito = false
    @State private var error: String?
    @FocusState private var focused: Bool
    // Held, not observed (see TaskDetailView): only the voice row below observes them.
    @State private var dictation = Dictation()
    @State private var voice = VoiceNote()
    @StateObject private var files = AttachmentDraft()
    /// Voice tasks whose start failed: their recordings wait here to be sent again.
    @ObservedObject private var voiceOutbox = VoiceOutbox.shared
    @ObservedObject private var dictationJobs = DictationJobs.shared

    var body: some View {
        NavigationStack {
            Form {
                if store.offline { Section { OfflineNote() }.listRowBackground(Color.clear).listRowInsets(EdgeInsets()) }
                Section(tr("Task")) {
                    // As in the reply box: tap the mic to speak the task, live grey text shows while recording and
                    // transcribing, ✓ puts the cleaned text into the box to edit, and Start sends it once ready.
                    VoiceObserving(voice: voice, dictation: dictation) {
                        let livePreview = [dictationJobs.preview(DictationJobs.newTask), voice.phase != .idle ? dictation.live : ""]
                            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { !$0.isEmpty }
                            .joined(separator: " ")
                        VStack(alignment: .leading, spacing: 4) {
                            ZStack(alignment: .topLeading) {
                                if prompt.isEmpty, !livePreview.isEmpty {
                                    Text(livePreview)
                                        .font(.body).foregroundStyle(Palette.inkFaint)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .allowsHitTesting(false)
                                }
                                TextField(livePreview.isEmpty ? tr("What should the agent do?") : "", text: $prompt, axis: .vertical)
                                    .lineLimit(4 ... 12).focused($focused)
                                    .pastesFiles(into: files, api: store.api, focused: focused)
                            }
                            if !prompt.isEmpty, !livePreview.isEmpty {
                                Text(livePreview)
                                    .font(.body).foregroundStyle(Palette.inkFaint)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .center, spacing: 8) {
                                if voice.phase == .idle {
                                    AttachButton(files: files, api: store.api).composerSlot()
                                    DictationStatus(dictation: dictation, quietWhileRecording: true)
                                    Spacer()
                                } else {
                                    VoiceRecordingBar(voice: voice, dictation: dictation, done: stopToBox)
                                }
                                if dictation.busy && voice.phase == .idle {
                                    ProgressView().frame(width: 34, height: 34)
                                } else if store.me?.micShown != false && voice.phase == .idle {
                                    VoiceMicButton(voice: voice, dictation: dictation, prepare: { focused = false; dictation.prefix = prompt },
                                                   stop: stopToBox)
                                    .composerSlot()
                                }
                            }
                            .animation(.easeOut(duration: 0.18), value: voice.phase)
                            DictationJobStatus(box: DictationJobs.newTask)
                        }
                    }
                    if !files.isEmpty { AttachmentChips(files: files) }
                }
                if !voiceOutbox.unsentNewTasks.isEmpty {
                    Section {
                        ForEach(voiceOutbox.unsentNewTasks) { it in unsentRow(it) }
                    } header: { Text(tr("Not started")) } footer: {
                        Text(tr("These voice tasks could not start. The recordings are kept on this {device} until you send or delete them.", ["device": Device.name]))
                    }
                }
                if store.me?.incognito == true {
                    Section {
                        Toggle(isOn: $incognito) { Label(tr("Incognito"), systemImage: "eyeglasses") }
                            .tint(Palette.live) // the global tint (ink) is near white in dark mode: the white knob would vanish
                    } footer: {
                        Text(incognito ? tr("The agent runs in an empty box. It knows nothing of you, your files, memory or connectors, and nothing of the server.") : tr("An agent that knows nothing of you."))
                    }
                }
                if !incognito {
                Section {
                    Picker(tr("Folder"), selection: $cwd) {
                        Text(tr("Automatic")).tag("auto")
                        ForEach(folders, id: \.path) { f in
                            Text((f.path as NSString).lastPathComponent + (f.recent ? "" : " ·")).tag(f.path)
                        }
                    }
                    .pickerStyle(.navigationLink)
                    if !cwd.isEmpty && cwd != "auto" { Text(cwd).font(.caption).foregroundStyle(.secondary) }
                } footer: {
                    if cwd == "auto" { Text(tr("Taskdesk picks the folder from the task, or makes a new one.")) }
                }
                }
                if store.places.count > 1 && !incognito {
                    Section {
                        Picker(tr("Runs on"), selection: $place) {
                            ForEach(store.places) { p in
                                VStack(alignment: .leading) {
                                    Text(p.name)
                                    Text(p.subtitle).font(.caption).foregroundStyle(.secondary)
                                }.tag(p.id)
                            }
                        }
                        .pickerStyle(.navigationLink)
                    } header: { Text(tr("Place")) } footer: {
                        Text(tr("Every place has the same account, connectors and logins."))
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle(tr("New task"))
            .scrollDismissesKeyboard(.interactively)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Start##verb")) { start() }
                        .disabled((prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !dictationJobs.working(DictationJobs.newTask) && voice.phase == .idle) || cwd.isEmpty || store.offline)
                }
            }
            // A share that came while New task is open already.
            .onChange(of: store.shared) { _, _ in takeShared() }
            // A dictated text that is ready goes into the box while New task shows (DictationJobs).
            .onAppear { DictationJobs.shared.show(DictationJobs.newTask) { said in prompt = LiveSpeech.join(prompt, said) } }
            .onDisappear { DictationJobs.shared.hide(DictationJobs.newTask) }
            .task {
                if let d = store.newTaskDraft, prompt.isEmpty {
                    prompt = d
                    if let id = store.newTaskDraftId { kept = (id, d) }
                    store.newTaskDraft = nil
                    store.newTaskDraftId = nil
                }
                takeShared()
                #if DEBUG
                // `-demoNewVoice holding|locked`: the voice states on this screen for screenshots (no microphone in the simulator).
                if let v = UserDefaults.standard.string(forKey: "demoNewVoice") {
                    voice.begin()
                    voice.started = Date().addingTimeInterval(-5)
                    for i in 0 ..< 80 { voice.push(Float(0.2 + 0.6 * abs(sin(Double(i) * 0.41)))) }
                    dictation.state = .recording
                    if v == "locked" { voice.phase = .locked }
                    return
                }
                #endif
                focused = true
                guard let api = store.api else { return }
                do {
                    folders = try await api.folders()
                } catch { self.error = error.localizedDescription }
                await store.loadPlaces()
                if place.isEmpty { place = store.places.first { $0.default }?.id ?? store.places.first?.id ?? "" }
            }
        }
    }

    /// What another app shared: its text goes into the box (after what is there), its files are attached and uploaded.
    private func takeShared() {
        guard let s = store.shared else { return }
        store.shared = nil
        if !s.text.isEmpty { prompt = prompt.isEmpty ? s.text : prompt + "\n\n" + s.text }
        if !s.files.isEmpty {
            files.addFiles(s.files, api: store.api)
            for f in s.files { try? FileManager.default.removeItem(at: f) }
        }
    }

    /// ✓ in the recording pill: the text comes into the box to edit (DictationJobs; with New task closed it waits as
    /// the next New task's text).
    private func stopToBox() {
        withAnimation { voice.reset() }
        guard let file = dictation.finishRecording() else { return }
        let st = store
        DictationJobs.shared.start(box: DictationJobs.newTask, file: file, heard: dictation.lastHeard, before: prompt, api: store.api) { said in
            st.newTaskDraft = LiveSpeech.join(st.newTaskDraft ?? "", said)
        }
    }

    /// Start: with dictated text still being written down (or a recording running), the task starts at once and its
    /// text follows when it is ready (VoiceOutbox with `asText`); else as typed.
    private func start() {
        if voice.phase != .idle || dictationJobs.working(DictationJobs.newTask) { return sendDictated() }
        create()
    }

    /// ↑ in the recording bar (or Start while "Transcribing…"): the task starts now with the typed text, and the
    /// dictated text follows once it is written down. Only silence: nothing starts, the box keeps its text.
    private func sendDictated() {
        withAnimation { voice.reset() }
        var recs = DictationJobs.shared.take(DictationJobs.newTask).map { (file: $0.file, heard: $0.heard, voiceId: $0.voiceId) }
        if dictation.state == .recording, let file = dictation.finishRecording() { recs.append((file, dictation.lastHeard, nil)) }
        guard let first = recs.first else { return }
        // A second recording still being written down at the same moment (rare): the task takes the first one.
        for r in recs.dropFirst() { try? FileManager.default.removeItem(at: r.file) }
        create(voice: first)
    }

    /// A voice task that did not start: Send tries it again (same task id, so it never starts twice), Delete drops it.
    private func unsentRow(_ it: VoiceOutbox.Item) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "waveform").font(.system(size: 12, weight: .bold)).foregroundStyle(Palette.info)
                .frame(width: 26, height: 26).background(Palette.info.opacity(0.14), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(it.typed.isEmpty ? tr("Voice message · {time}", ["time": VoiceBubble.clock(it.seconds)]) : it.typed).lineLimit(1)
                Text(it.failed ?? "").font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
            Button(tr("Delete")) { withAnimation { voiceOutbox.discard(it.id) } }.buttonStyle(.borderless).foregroundStyle(Palette.inkMuted)
            Button(tr("Send")) {
                guard let n = it.newTask else { return }
                store.add(pendingTask(id: it.taskId, text: it.typed, voice: true, cwd: n.cwd, place: n.place ?? "", incognito: n.incognito))
                voiceOutbox.retry(it.id, store: store)
                dismiss()
                onCreated(it.taskId)
            }
            .buttonStyle(.borderless).fontWeight(.semibold).disabled(store.offline)
        }
    }

    /// The task as the list shows it until Taskdesk has it.
    private func pendingTask(id: String, text: String, voice: Bool, cwd: String, place: String, incognito: Bool) -> TaskItem {
        let now = Date().timeIntervalSince1970 * 1000
        let cleaned = text.replacing(#/\[image[ \u{00A0}]#\d+\]/#, with: " ")
        let first = cleaned.split(separator: "\n", omittingEmptySubsequences: true)
            .map { $0.replacing(#/[ \t]+/#, with: " ").trimmingCharacters(in: .whitespaces) }
            .first(where: { !$0.isEmpty }) ?? ""
        // The server's title for a voice task until its transcript is in (routes/tasks.ts VOICE_TITLE).
        let title = first.count > 80 ? String(first.prefix(77)) + "…" : (first.isEmpty ? (voice ? "Voice message" : "New task") : first)
        return TaskItem(id: id, title: title, prompt: text, cwd: cwd == "auto" || incognito ? "~" : cwd, status: "working", busy: true, pending: nil, updatedAt: now, createdAt: now, place: place.isEmpty || incognito ? nil : place, owner: store.me?.person, incognito: incognito ? true : nil)
    }

    /// Instant: the task shows and opens at once; uploads still running and the create call go on in the background
    /// (the app picks the task id, like web/NewSession.tsx). A failure takes it out again and brings the text back.
    /// `voice`: a recording (Dictation.finishRecording) that goes with the task; VoiceOutbox sends it, and keeps it when
    /// the task cannot start.
    private func create(voice rec: (file: URL, heard: String, voiceId: String?)? = nil) {
        let file = rec?.file
        let text = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let id = kept.flatMap { $0.text == text ? $0.id : nil } ?? String(format: "%08x", UInt32.random(in: .min ... .max))
        let t = pendingTask(id: id, text: text, voice: file != nil, cwd: cwd, place: place, incognito: incognito)
        let files = self.files
        let cwd = self.cwd, place = self.place, incognito = self.incognito
        if let file {
            let st = store
            store.add(t)
            dismiss()
            onCreated(id)
            Task {
                let full = await files.composeWhenReady(text)
                VoiceOutbox.shared.send(taskId: id, file: file, typed: full, newTask: .init(cwd: cwd, place: place.isEmpty ? nil : place, incognito: incognito), store: st,
                                        asText: true, heard: rec?.heard ?? "", voiceId: rec?.voiceId)
            }
            return
        }
        guard let api = store.api else { return }
        store.add(t)
        dismiss()
        onCreated(id)
        Task {
            do {
                let full = await files.composeWhenReady(text)
                _ = try await api.newTask(prompt: full, cwd: incognito ? "" : cwd, place: place.isEmpty ? nil : place, id: id, incognito: incognito)
                _ = await store.refresh()
            } catch {
                // The answer may be what got lost: when the server knows the id, the task did start.
                if await api.taskExists(id) == true {
                    _ = await store.refresh()
                    return
                }
                store.drop(id)
                store.newTaskDraft = text
                store.newTaskDraftId = id
                store.failure = tr("The task did not start: {message}", ["message": error.localizedDescription])
            }
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject var store: Store
    @ObservedObject private var push = Push.shared
    /// Usage limits across Claude accounts and other providers (it lived in the list's toolbar; it is looked at rarely).
    @State private var showUsage = false
    @AppStorage(Store.autoNextKey) private var autoNext = false
    @AppStorage(Store.chatFullscreenKey) private var chatFullscreen = false
    @AppStorage(LinkOpening.key) private var linksInApp = false
    /// Settings › Behavior (every switch of how Taskdesk acts, on one page). `-demoBehavior 1` opens it (screenshots).
    @State private var showBehavior = UserDefaults.standard.bool(forKey: "demoBehavior")
    /// Settings › Notifications (the main switch and one switch per kind). `-demoNotifications 1` opens it (screenshots).
    @State private var showNotifications = UserDefaults.standard.bool(forKey: "demoNotifications")
    /// Server mode: the Mac's state for the Your Mac row (the page itself is MacView).
    @State private var mac: MacPage?
    /// The server's updates, for the Server row's short state (ServerInfo.summary).
    @State private var serverUpdate: ServerUpdate?
    /// SERVER = DESKTOP = MOBILE: set when this app is not on the server's channel (server/track.ts).
    @State private var track: TrackReport?
    @Environment(\.dismiss) private var dismiss

    /// In the Settings tab of the list (its own stack is the list's): a large title and no Done.
    var inTab = false

    var body: some View {
        if inTab { content } else { NavigationStack { content } }
    }

    private var content: some View {
            Form {
                // The same groups as the web's Settings: App, AI, Access, Devices, then this phone's connection.
                Section {
                    Button { showBehavior = true } label: {
                        HStack {
                            Label(tr("Behavior"), systemImage: "slider.horizontal.3")
                            Spacer()
                            Text(behaviorSummary).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                        }
                    }
                    .foregroundStyle(Palette.ink)
                    Button { showNotifications = true } label: {
                        HStack {
                            Label(tr("Notifications"), systemImage: "bell.badge")
                            Spacer()
                            Text(notificationSummary).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                        }
                    }
                    .foregroundStyle(Palette.ink)
                } header: { Text(tr("App")) } footer: {
                    Text(tr("How Taskdesk acts for you (cards, the list, voice, links), and which notifications reach this {device}.", ["device": Device.name]))
                }
                // Settings › Care, as on the web: updates, repairs, the nightly care run, bug reports and what failed lately.
                if store.pairing != nil, store.pairing?.isDemo != true {
                    Section {
                        NavigationLink { CareView() } label: { Label(tr("Care"), systemImage: "stethoscope") }
                    } footer: {
                        Text(tr("How Taskdesk keeps itself healthy: updates, repairs at once, the nightly care run, bug reports and what failed lately."))
                    }
                } else if store.pairing != nil {
                    BugReportsSection()
                }
                Section {
                    Button { showUsage = true } label: {
                        HStack {
                            Label(tr("Usage"), systemImage: "gauge.with.dots.needle.50percent")
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                        }
                    }
                    .foregroundStyle(Palette.ink)
                } header: { Text(tr("AI")) } footer: {
                    Text(tr("Your AI accounts and providers: how much of each limit is used, and what the work cost."))
                }
                if store.multiplayer || store.showProtected {
                Section {
                    if store.multiplayer {
                        NavigationLink { LoginsView() } label: {
                            HStack {
                                Label(tr("Connectors"), systemImage: "point.3.connected.trianglepath.dotted")
                                Spacer()
                                if store.brokenLogins > 0 { Text(tr("{n} need you", ["n": store.brokenLogins])).font(.caption.weight(.semibold)).foregroundStyle(.red) }
                            }
                        }
                    }
                    if store.showProtected {
                        NavigationLink { VaultView() } label: { Label(tr("Protected"), systemImage: "lock.shield") }
                    }
                } header: { Text(tr("Access")) } footer: {
                    let protectedNote = tr("Protected: your private accounts. Nothing reaches them without your {biometry}.", ["biometry": Biometry.name])
                    Text(store.multiplayer
                        ? tr("Connectors: everything your agents use on the server (mail, payments, code), by how it signs in. Fix a login or replace a key here.") + (store.showProtected ? " " + protectedNote : "")
                        : store.showProtected ? protectedNote : "")
                }
                }
                Section {
                    // Only with a paired computer: pairing starts on the computer, and without one this row has nothing to do.
                    if Host.isServer, let m = mac, m.paired != nil {
                        NavigationLink { MacView() } label: {
                            HStack {
                                Label(tr("Your computer"), systemImage: "laptopcomputer")
                                Spacer()
                                Text(m.online == true ? tr("Connected") : tr("Offline")).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    NavigationLink { DevicesView() } label: { Label(tr("Places"), systemImage: "desktopcomputer.and.iphone") }
                } header: { Text(tr("Devices")) } footer: {
                    Text(tr("Your computer: Run on my computer without asking and the Computer guard. Places: where agents run, and your computers and phones on the Taskdesk network."))
                }
                if store.pairing?.isDemo == true {
                    Section {
                        Text(tr("The demo: sample tasks, nothing runs."))
                        Button(tr("Leave the demo"), role: .destructive) { store.unpair(); dismiss() }
                    } header: { Text("Demo") } footer: {
                        Text(tr("To use your own Taskdesk, leave the demo and connect to it: press ⇧I in Taskdesk on your computer and scan the code."))
                    }
                } else if store.pairing != nil {
                    // One row for the server (or the computer) this phone is connected to: ServerView has the connection,
                    // the version, updates and Disconnect (Android's ServerPage is the same page).
                    Section {
                        NavigationLink { ServerView() } label: {
                            HStack {
                                Label(Host.isServer ? "Server" : "Taskdesk", systemImage: "server.rack")
                                Spacer()
                                if track?.mismatch == true {
                                    Text(tr("Not on the server's channel")).font(.caption).foregroundStyle(Color.orange).lineLimit(1)
                                } else {
                                    Text(ServerInfo.summary(offline: store.offline, update: serverUpdate, behind: serverUpdate?.version?.behind))
                                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                }
                            }
                        }
                    } header: { Text("Server") } footer: {
                        Text(Host.isServer
                            ? tr("The server this {device} is connected to: how it is reached, its version and updates. Disconnect there, also to switch to another server.", ["device": Device.name])
                            : tr("The Taskdesk this {device} is connected to: how it is reached, its version and updates. Disconnect there, also to switch to another server.", ["device": Device.name]))
                    }
                }
                // The privacy policy, always reachable in the app (as Android's Settings, ui/Privacy.kt).
                Section {
                    Link(destination: Privacy.url) { Label(tr("Privacy policy"), systemImage: "hand.raised") }
                }
            }
            .navigationTitle(tr("Settings"))
            .task { await push.refreshPermission() }
            .task { if Host.isServer, let api = store.api { mac = try? await api.mac() } }
            .task { if Host.isServer, store.pairing?.isDemo != true, let api = store.api { serverUpdate = try? await api.serverUpdate() } }
            .task { if store.pairing?.isDemo != true, let api = store.api { track = try? await api.track() } }
            .sheet(isPresented: $showUsage) { UsageView() }
            .navigationDestination(isPresented: $showBehavior) { BehaviorView() }
            .navigationDestination(isPresented: $showNotifications) { NotificationsView() }
            .navigationBarTitleDisplayMode(inTab ? .large : .inline)
            .toolbar { if !inTab { ToolbarItem(placement: .confirmationAction) { Button(tr("Done")) { dismiss() } } } }
    }

    /// The Behavior row's hint: what differs from the defaults, else "Default".
    private var behaviorSummary: String {
        var on: [String] = []
        if L10n.shared.lang == .de { on.append("Deutsch") } // i18n-ignore: a language's own name
        if autoNext { on.append(tr("Next task")) }
        if store.me?.workingChip == true { on.append(tr("Working chip")) }
        if store.me?.voice == false { on.append(tr("Voice off")) }
        if linksInApp { on.append(tr("Links in app")) }
        return on.isEmpty ? tr("Default") : on.joined(separator: " · ")
    }

    /// The Notifications row's hint: off, a problem, or how many kinds are off.
    private var notificationSummary: String {
        if push.permission == .denied { return tr("Off in iOS Settings") }
        if !push.enabled { return tr("Off") }
        if push.buildHasNoPush { return tr("Not in this build") }
        let off = Push.kinds.filter { push.off.contains($0.id) }.count
        return off == 0 ? tr("All") : tr("{n} of {total}", ["n": Push.kinds.count - off, "total": Push.kinds.count])
    }
}

/// Settings › Notifications: this phone's main switch and one switch per kind (they made the Settings list long).
struct NotificationsView: View {
    @ObservedObject private var push = Push.shared
    @State private var testResult: String?

    var body: some View {
        Form {
            Section {
                Toggle(tr("Notifications"), isOn: Binding(get: { push.enabled && push.permission != .denied }, set: { on in
                    if on && push.permission == .denied {
                        if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
                    } else {
                        testResult = nil
                        Task { await push.setEnabled(on) }
                    }
                }))
                .tint(Palette.live) // the global tint (ink) is near white in dark mode: the white knob would vanish
                if let problem = pushProblem { LabeledContent(tr("Status"), value: problem) }
                if push.permission == .denied {
                    Button(tr("Open iOS Settings")) { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }
                } else if push.enabled && !push.buildHasNoPush {
                    Button(tr("Send a test notification")) { Task { testResult = await push.test() } }
                }
            } footer: {
                Text(testResult ?? (push.buildHasNoPush
                    ? tr("This build of the app has no push notifications (it was built without a paid Apple developer team). Everything else works: open the app to see what needs you. For push, build it with a paid team and give Taskdesk an Apple push key (docs/iphone.md).")
                    : push.serverReady == false && push.enabled
                    ? tr("Taskdesk cannot reach this phone: it has no Apple push key for this app and its push relay is off or not reachable. Its admin adds a key with scripts/push-key.sh or leaves TASKDESK_PUSH_RELAY on (docs/iphone.md). Open the app to see what needs you.")
                    : push.enabled ? tr("A tap opens the task or the request.") : tr("Off: Taskdesk sends this {device} no notifications. Requests for your computer and protected accounts still wait in the app.", ["device": Device.name])))
            }
            if push.enabled && push.permission != .denied && !push.buildHasNoPush {
                Section {
                    ForEach(Push.kinds) { k in
                        Toggle(isOn: Binding(get: { !push.off.contains(k.id) }, set: { on in Task { await push.setKind(k.id, on: on) } })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(k.title)
                                Text(k.detail).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .tint(Palette.live)
                    }
                } header: { Text(tr("What reaches this {device}", ["device": Device.name])) } footer: {
                    Text(tr("Each kind on its own, for this {device} only. What you turn off still waits in the app.", ["device": Device.name]))
                }
            }
        }
        .navigationTitle(tr("Notifications"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await push.refreshPermission() }
    }

    /// Only what needs saying next to the switch (nil: all fine).
    private var pushProblem: String? {
        switch push.permission {
        case .denied: return tr("Off in iOS Settings")
        case .notDetermined: return push.enabled ? tr("Not asked yet") : nil
        default:
            if !push.enabled { return nil }
            if push.buildHasNoPush { return tr("Not in this build") }
            if let p = push.problem { return tr("No push: {problem}", ["problem": p]) }
            if push.serverReady == false { return tr("Taskdesk has no push key") }
            return nil
        }
    }
}

/// Settings › Behavior: every switch of how Taskdesk acts, on one page (they used to fill the Settings list).
struct BehaviorView: View {
    @EnvironmentObject var store: Store
    @ObservedObject private var liveText = LiveText.shared
    @AppStorage(Store.autoNextKey) private var autoNext = false
    @AppStorage(Store.chatFullscreenKey) private var chatFullscreen = false
    @AppStorage(LinkOpening.key) private var linksInApp = false
    @AppStorage(QuickLink.key) private var quickLink = QuickLink.fallback
    @AppStorage(SpeechToText.key) private var speechToText = SpeechToText.standard
    @AppStorage(Haptics.key) private var haptics = true
    @State private var chipError: String?
    @State private var voiceError: String?
    @State private var languageError: String?
    @ObservedObject private var l10n = L10n.shared

    var body: some View {
        Form {
            Section {
                Picker(tr("Language"), selection: Binding(get: { l10n.lang }, set: { l in Task { await setLanguage(l) } })) {
                    Text("English").tag(Lang.en) // i18n-ignore: a language's own name, the same in every language
                    Text("Deutsch").tag(Lang.de) // i18n-ignore
                }
            } footer: {
                if let languageError { Text(languageError) }
            }
            Section {
                Toggle(tr("Open the next task after a decision"), isOn: $autoNext)
                    .tint(Palette.live)
            } header: { Text(tr("After a decision")) } footer: {
                Text(tr("Off (default): after an answer, Archive or a reminder the chat stays open, and the note has a Next button. On: the next task that needs you opens by itself. This device only."))
            }
            Section {
                Toggle(tr("Chat full width by default"), isOn: $chatFullscreen)
                    .tint(Palette.live)
            } header: { Text(tr("Wide screen")) } footer: {
                Text(tr("On a wide screen (the Duo opened or turned, an iPad) a task opens with the chat over the full width and the list hidden. The button at the top left of the chat shows the list again. Off (default): list and chat side by side. This device only."))
            }
            Section {
                Toggle(tr("Haptics"), isOn: $haptics)
                    .tint(Palette.live)
            } footer: {
                Text(tr("On (default): a light tap when you send, a firmer one when you answer a card, and one when the open task needs you or is done. Off: no taps from Taskdesk. The system's own haptics setting still applies. This device only."))
            }
            if store.me != nil {
                Section {
                    Toggle(tr("Working as its own chip"), isOn: Binding(get: { store.me?.workingChip == true }, set: { on in Task { await setWorkingChip(on: on) } }))
                        .tint(Palette.live)
                } header: { Text(tr("List")) } footer: {
                    Text(chipError ?? tr("On: the list has the chips Needs you and Working. Off (default): one chip, Active, with Working below Needs you. Your own setting, on all your devices."))
                }
                Section {
                    Toggle(tr("Voice input"), isOn: Binding(get: { store.me?.voice != false }, set: { on in Task { await setVoice(on: on) } }))
                        .tint(Palette.live)
                    if store.me?.voice != false {
                        Picker(tr("Live text"), selection: $liveText.language) { ForEach(LiveText.languages, id: \.id) { Text($0.name).tag($0.id) } }
                        Picker(tr("Speech to text"), selection: $speechToText) {
                            Text(Host.isServer ? tr("Taskdesk (server)") : tr("Taskdesk (your computer)")).tag(SpeechToText.taskdesk)
                            Text(SpeechToText.deviceAvailable ? tr("This {device} (Apple, on device)", ["device": Device.name]) : tr("This {device} · Needs iOS 26", ["device": Device.name])).tag(SpeechToText.device)
                        }
                        .disabled(!SpeechToText.deviceAvailable)
                    }
                } header: { Text(tr("Voice")) } footer: {
                    Text(voiceError ?? tr("The mic in the reply box and in New task, ⌃⌥R and hold fn in the desktop app. Off when you dictate with another tool or the keyboard's own mic. Your own setting, on all your devices. Live text: while you speak, this {device} shows a quick preview in this language; the final text from {host} replaces it.", ["device": Device.name, "host": Host.name])
                        + "\n\n" + speechToTextNote)
                }
            }
            if store.me != nil { BugOffersSection() }
            Section {
                Picker(tr("Open links"), selection: $linksInApp) {
                    Text(tr("In your browser")).tag(false)
                    Text(tr("In the app")).tag(true)
                }
            } header: { Text(tr("Links")) } footer: {
                Text(tr("Links on cards and in messages. In your browser (default): they open in your default browser, e.g. Safari or Chrome. In the app: they open above the chat, with an X at the top to close them again. Hold a link on a card to open it the other way once. This device only."))
            }
            Section {
                TextField("https://…", text: $quickLink).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            } header: { Text(tr("Quick link")) } footer: {
                Text(tr("A page one tap away in the list (the building icon), e.g. your intranet. It opens here in the app, not in the server browser. Empty: no button."))
            }
        }
        .navigationTitle(tr("Behavior"))
        .navigationBarTitleDisplayMode(.inline)
    }

    /// The footer's words on Speech to text.
    private var speechToTextNote: String {
        let note = tr("Speech to text: who makes the final text of a dictation. This {device}: Apple's speech to text makes it on this {device} (the first time in a language it downloads Apple's speech model); Taskdesk gets only the text, for the clean-up. Voice messages are always transcribed by Taskdesk. This device only.", ["device": Device.name])
        return SpeechToText.deviceAvailable ? note : note + " " + tr("Needs iOS 26.")
    }

    /// The app's language, the person's own setting on the server (the same as the web's). Instant: the app switches
    /// at once; a failed call switches it back and shows the error.
    private func setLanguage(_ next: Lang) async {
        let before = l10n.lang
        guard next != before else { return }
        languageError = nil
        L10n.shared.set(next)
        store.me?.language = next.rawValue
        guard let api = store.api, store.me != nil else { return }
        do {
            try await api.setLanguage(next.rawValue)
        } catch {
            L10n.shared.set(before)
            store.me?.language = before.rawValue
            languageError = error.localizedDescription
        }
    }

    /// Instant like setWorkingChip.
    private func setVoice(on: Bool) async {
        guard let api = store.api, store.me != nil else { return }
        let before = store.me?.voice
        store.me?.voice = on
        voiceError = nil
        do {
            store.me?.voice = try await api.setVoice(on: on)
        } catch {
            store.me?.voice = before
            voiceError = error.localizedDescription
        }
    }

    /// Instant: the switch moves at once; a failed call moves it back and shows the error.
    private func setWorkingChip(on: Bool) async {
        guard let api = store.api, let before = store.me?.workingChip else { return }
        store.me?.workingChip = on
        chipError = nil
        do {
            store.me?.workingChip = try await api.setWorkingChip(on: on)
        } catch {
            store.me?.workingChip = before
            chipError = error.localizedDescription
        }
    }
}

/// The privacy policy's address (the same page as Android's ui/Privacy.kt and the website's privacy.html).
enum Privacy {
    static let url = URL(string: "https://taskdesk.dev/privacy.html")!
}
