import SwiftUI
import SafariServices

enum Section4: String, CaseIterable, Identifiable {
    // Workflows last: it is the view looked at least (they wait there between runs).
    // `todos`: Your to-dos, the open to-dos of my tasks; no task is "in" it (TaskItem.view).
    case input = "Needs input", working = "Working", reminders = "Reminders", archived = "Archived", workflows = "Workflows", todos = "To-dos"
    var id: String { rawValue }

    /// The chips in their order (docs/cards.md §6). Active (`input`) holds Needs you and, below it, Working: one view
    /// instead of two tabs to switch between. `working` stays a task's view (TaskItem.view) but has no chip.
    static let chips: [Section4] = [.input, .reminders, .archived, .workflows]
    /// The person's setting "Working as its own chip" (Settings, `workingChip` on the server): Needs you and Working
    /// as two chips, as before Active.
    static let splitChips: [Section4] = [.input, .working, .reminders, .archived, .workflows]
}

/// Follows the open task and tab for LastOpen (its own modifier, so the long body of TaskListView stays as it is).
private struct LastOpenTracking: ViewModifier {
    let selected: String?
    let tab: MainTab
    let fetched: Bool
    let reopen: @MainActor () -> Void
    let save: @MainActor () -> Void
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .onAppear { reopen() }
            .onChange(of: fetched) { _, got in if got { reopen() } }
            .onChange(of: selected) { _, _ in save() }
            .onChange(of: tab) { _, _ in save() }
            .onChange(of: phase) { _, p in if p == .background { LastOpen.touch() } }
    }
}

/// The tabs (a standard TabView, so the system places its bar: at the bottom of an iPhone, in the side strip of
/// the iPhone Duo). New task is not a place: it is the compose button in the Tasks page's bar, as in Mail and Notes.
enum MainTab: String, Hashable { case tasks, todos, issues, browser, settings }

struct TaskListView: View {
    @EnvironmentObject var store: Store
    /// The open tab: Tasks, To-dos, Issues, Browser or Settings.
    @State private var tab: MainTab = .tasks
    @ObservedObject private var push = Push.shared
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// Where the person was is opened again once per launch (LastOpen), not each time this view comes back.
    private static var reopenTried = false
    @State private var section: Section4 = .input
    @State private var showNew = false
    /// "Share to…" (SharePicker.swift): something another app shared, for New task or one of my tasks.
    @State private var showShare = false
    /// What "Share to…" picked, done once its sheet is gone (New task is a sheet of its own).
    @State private var afterShare: (() -> Void)?
    @State private var showSettings = false
    @State private var showLogins = false
    @State private var showVault = false
    @State private var showMac = false
    @State private var showBrowser = false
    /// The quick link (Settings › Behavior › Quick link, e.g. the team intranet): opens in an in-app Safari view, not the server browser.
    @AppStorage(QuickLink.key) private var quickLink = QuickLink.fallback
    @State private var showQuickLink = false
    /// The page the server browser opens on (nil: what is open there).
    @State private var browserURL: String?
    /// The open task: the detail column of the split view (on one page it is pushed over the list).
    @State private var selected: String?
    /// Two columns: list and chat, or the chat alone over the full width (the button in the chat's top bar).
    @State private var columns: NavigationSplitViewVisibility = .all
    /// Settings › Behavior: a task opens with the chat full width (the list hidden), e.g. for the Duo turned.
    @AppStorage(Store.chatFullscreenKey) private var chatFullscreen = false
    /// Two columns: the server browser in the detail column; the open task's chat then moves to the list column.
    @State private var beside: Beside?
    /// Two columns side by side (regular width: the open iPhone Duo, an iPad). The split view decides it itself;
    /// this follows the same size class for what changes with it (the browser next to the chat).
    private var split: Bool { sizeClass == .regular }
    /// The column the split view shows while it is collapsed to one page (the closed iPhone Duo, an iPhone, a narrow
    /// iPad window): the list, or the open task's chat pushed over it. Always read from the open task, never kept:
    /// the system writes `.sidebar` into it when the Duo unfolds, and a kept value then showed the list on the next
    /// fold, whose list selection closed the task. Only a back on one page (the swipe) closes the task.
    private var compactColumn: Binding<NavigationSplitViewColumn> {
        Binding(get: { selected == nil ? .sidebar : .detail },
                set: { c in if c == .sidebar && !split { selected = nil } })
    }
    /// The priority heads-up: the task whose new card shows in the banner at the top (PriorityHeadsUp), nil: none.
    @State private var headsUp: String?
    /// The priority cards already seen (nil until the first list from the server: what waited then gets no banner;
    /// a push brought it already).
    @State private var seenCards: Set<CardKey>?

    /// One card of a priority task in Needs you: a new card changes its time in the list, its kind or its question.
    /// Only my own tasks (not a teammate's that shows under Everyone).
    struct CardKey: Hashable { let id: String; let at: Double; let pending: String?; let preview: String? }
    private var priorityCards: [CardKey] {
        store.needsInput.filter { $0.isPriority && !store.isTeammates($0) }.map { CardKey(id: $0.id, at: $0.listTime, pending: $0.pending, preview: $0.preview) }
    }

    struct Beside: Equatable {
        var url: String?
        /// Opened from the chat: the chat shows on the left page while the browser is open (else the list stays there).
        var fromTask: Bool
        /// The open task's previews (Previews.swift) instead of the server browser; `url` is the page to show.
        var preview = false
        var id = UUID()
    }

    /// Working as its own chip (the person's setting); off: Active holds Needs you and Working.
    private var workingChip: Bool { store.me?.workingChip == true }
    /// The view a task is in, as a chip: Working falls into Active unless it has its own chip.
    private func chipOf(_ v: Section4) -> Section4 { v == .working && !workingChip ? .input : v }
    /// Active: Needs you, then Working.
    private var list: [TaskItem] { store.listed(section) }
    /// My Pinned group (web/pins.ts): on top of every view but Archive; its tasks are left out below it.
    private var pins: [TaskItem] { section == .archived || section == .todos ? [] : store.pinnedTasks }
    private func unpinned(_ l: [TaskItem]) -> [TaskItem] { pins.isEmpty ? l : l.filter { !store.isPinned($0) } }
    private var taskOpen: Bool { selected != nil }

    /// The To-dos tab: the board (Issues.swift) while the server has it, else the plain list.
    private var todosTab: MainTab { store.issueList != nil ? .issues : .todos }

    var body: some View {
        // The tab bar's own taps go through this binding (a tab switched in code does not): only they tick.
        TabView(selection: Binding(get: { tab }, set: { t in if t != tab { Haptics.selection() }; tab = t })) {
            tasksPage
                .tabItem { Label(tr("Tasks"), systemImage: "tray") }
                .badge(store.needsInput.count)
                .tag(MainTab.tasks)
            // To-dos: the board and list of Issues.swift while the server has it, else the plain list (older servers).
            if store.issueList != nil {
                NavigationStack { IssuesView(openTask: { id in tab = .tasks; openFromTodo(id) }) }
                    .tabItem { Label(tr("To-dos"), systemImage: "checklist") }
                    .tag(MainTab.issues)
            } else {
                NavigationStack { todosList }
                    .tabItem { Label(tr("To-dos"), systemImage: "checklist") }
                    .badge(store.todoEntries.count)
                    .tag(MainTab.todos)
            }
            if store.hasBrowser {
                // The live view starts only while its tab is open (it holds a connection to the server browser).
                Group {
                    if tab == .browser, let api = store.api { LiveBrowserView(api: api, url: nil, onClose: { tab = .tasks }) } else { Palette.bg }
                }
                .tabItem { Label(tr("Browser"), systemImage: "globe") }
                .tag(MainTab.browser)
            }
            NavigationStack { SettingsView(inTab: true) }
                .tabItem { Label(tr("Settings"), systemImage: "gearshape") }
                .badge(store.brokenLogins > 0 ? Text("!") : nil)
                .tag(MainTab.settings)
        }
        // A priority task that needs me while I look elsewhere: a banner at the top, on every tab.
        .overlay(alignment: .top) {
            ZStack(alignment: .top) {
            if let id = headsUp, let t = store.task(id) {
                PriorityHeadsUp(task: t, open: {
                    headsUp = nil
                    showNew = false; showSettings = false
                    section = chipOf(t.view)
                    open(id)
                }, later: { headsUp = nil })
                .padding(.horizontal, 12).padding(.top, 4)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
            }
            // Only the banner animates with it, not the whole app below it.
            .animation(.snappy, value: headsUp)
        }
        .onChange(of: priorityCards, initial: true) { _, keys in noticeCards(keys) }
        .onChange(of: selected) { _, id in if id != nil, id == headsUp { headsUp = nil } }
        // A priority push while the app is open: load the list now (the banner comes from it), not at the next poll.
        .onChange(of: push.priorityCard) { _, id in
            guard id != nil else { return }
            push.priorityCard = nil
            Task { await store.refresh() }
        }
        // The tracker went away (an older server after a switch): back to Tasks instead of an empty tab.
        .onChange(of: store.issueList == nil) { _, gone in if gone && tab == .issues { tab = .todos } else if !gone && tab == .todos { tab = .issues } }
        .background { keyboardShortcuts }
        // The tab bar stays under an open chat, as in Apple's apps. It does not shrink on scroll
        // (`tabBarMinimizeBehavior`): on the closed iPhone Duo the bar lives in the side strip, and the shrunk bar left
        // two empty glass capsules under the reply box.
        .onChange(of: split) { _, on in if !on { beside = nil } }
        // A task's previews belong to it: another task picked closes them.
        .onChange(of: selected) { _, _ in if beside?.preview == true { beside = nil } }
        // Opening a task goes full width when that is the default; no open task shows the list again.
        .onChange(of: selected) { old, new in
            if new == nil { columns = .all } else if old == nil && chatFullscreen { columns = .detailOnly }
        }
        .sheet(isPresented: $showNew) { NewTaskView { id in open(id) } }
        // Text, links or files shared from another app (TaskdeskShare): "Share to…" picks New task or one of my tasks,
        // like WhatsApp's chat picker (as on Android). A share while New task is open goes into it (NewTaskView).
        .onChange(of: store.shared, initial: true) { _, s in
            guard s != nil, !showNew, !showShare else { return }
            showSettings = false; showLogins = false; showVault = false; showMac = false
            tab = .tasks
            showShare = true
        }
        .sheet(isPresented: $showShare, onDismiss: {
            let then = afterShare
            afterShare = nil
            if let then { then() } else if store.shared != nil { store.dropShared() }
        }) {
            if let s = store.shared {
                SharePicker(share: s, newTask: {
                    afterShare = { showNew = true }
                    showShare = false
                }, into: { id in
                    store.sharedInto = Store.SharedInto(task: id, draft: s)
                    store.shared = nil
                    afterShare = {
                        section = chipOf(store.task(id)?.view ?? .input)
                        open(id)
                    }
                    showShare = false
                }, cancel: { showShare = false })
                .environmentObject(store)
            }
        }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .fullScreenCover(isPresented: $showQuickLink) { if let u = QuickLink.url(quickLink) { SafariView(url: u).ignoresSafeArea() } }
        .fullScreenCover(isPresented: $showBrowser) { if let api = store.api { LiveBrowserView(api: api, url: browserURL) } }
        .sheet(isPresented: $showLogins) { NavigationStack { LoginsView().toolbar { ToolbarItem(placement: .confirmationAction) { Button(tr("Done")) { showLogins = false } } } } }
        .sheet(isPresented: $showVault) { NavigationStack { VaultView().toolbar { ToolbarItem(placement: .confirmationAction) { Button(tr("Done")) { showVault = false } } } } }
        .sheet(isPresented: $showMac) { NavigationStack { MacView().toolbar { ToolbarItem(placement: .confirmationAction) { Button(tr("Done")) { showMac = false } } } } }
        .sheet(item: $editingTodo) { e in TodoEditor(entry: e, openTask: { id in openFromTodo(id) }).environmentObject(store) }
        .sheet(isPresented: $newTodo) { TodoEditor(entry: nil, defaultGroup: todoFilter == "all" ? nil : todoFilter).environmentObject(store) }
        // A tapped to-do reminder: the To-dos list.
        .onChange(of: push.openTodos, initial: true) { _, on in
            guard on else { return }
            push.openTodos = false
            showNew = false; showSettings = false
            tab = todosTab
        }
        // A tapped Mac guard request: Your Mac, where Face ID decides.
        .onChange(of: push.openMac, initial: true) { _, on in
            guard on else { return }
            push.openMac = false
            showNew = false; showSettings = false; showLogins = false; showVault = false
            showMac = true
        }
        // A tapped protected-account request: Protected accounts, where Face ID decides.
        .onChange(of: push.openVault, initial: true) { _, on in
            guard on else { return }
            push.openVault = false
            showNew = false; showSettings = false; showLogins = false
            showVault = true
        }
        // A tapped "login needs you" notification: Logins.
        .onChange(of: push.openLogins, initial: true) { _, on in
            guard on else { return }
            push.openLogins = false
            showNew = false; showSettings = false
            showLogins = true
        }
        // A tapped notification: open its task (also when the tap started the app).
        .onChange(of: push.openTask, initial: true) { _, id in
            guard let id else { return }
            push.openTask = nil
            showNew = false; showSettings = false
            tab = .tasks
            section = chipOf(store.task(id)?.view ?? .input)
            open(id)
        }
        .alert(tr("Not allowed"), isPresented: Binding(get: { store.notice != nil }, set: { if !$0 { store.notice = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(store.notice ?? "") }
        // A new task that did not start (NewTaskView starts it in the background): its text waits in New task.
        .alert(tr("Not started"), isPresented: Binding(get: { store.failure != nil }, set: { if !$0 { store.failure = nil } })) {
            Button(tr("Open New task")) { showNew = true }
            Button(tr("Later"), role: .cancel) {}
        } message: { Text(store.failure ?? "") }
        // Where the person was (LastOpen): saved on every change, opened again on a cold start.
        .modifier(LastOpenTracking(selected: selected, tab: tab, fetched: store.fetched, reopen: reopenLast, save: saveLast))
        #if DEBUG
        .onAppear(perform: demo)
        #endif
    }

    private func saveLast() {
        guard Self.reopenTried, !LastOpen.off else { return }
        LastOpen.save(task: selected, tab: tab == .browser ? nil : tab.rawValue)
    }

    /// A cold start within the hour: the tab and the chat that were open, over the saved list. Not when a tapped
    /// notification or link already opened something, and only once the list knows whether the task still exists.
    private func reopenLast() {
        guard !Self.reopenTried else { return }
        guard !LastOpen.off else { Self.reopenTried = true; return }
        // No list yet (no saved copy): wait for the first one from the server (onChange of fetched).
        guard store.fetched else { return }
        Self.reopenTried = true
        guard selected == nil, push.openTask == nil, !push.openTodos,
              let last = LastOpen.restore(LastOpen.load(), exists: { store.task($0) != nil }) else { return }
        if let id = last.task {
            section = chipOf(store.task(id)?.view ?? .input)
            open(id)
        } else if let t = last.tab.flatMap(MainTab.init(rawValue:)) {
            tab = t == .todos || t == .issues ? todosTab : t
        }
    }

    /// A keyboard on an iPad: ⌘1–⌘4 switch the tabs, ⌘R loads again. Holding ⌘ lists them (the buttons' titles).
    /// Invisible buttons only carry the shortcuts; the tabs and the list stay the way to reach the same.
    private var keyboardShortcuts: some View {
        Group {
            Button(tr("Tasks")) { tab = .tasks }.keyboardShortcut("1")
            Button(tr("To-dos")) { tab = todosTab }.keyboardShortcut("2")
            if store.hasBrowser { Button(tr("Browser")) { tab = .browser }.keyboardShortcut("3") }
            Button(tr("Settings")) { tab = .settings }.keyboardShortcut(store.hasBrowser ? "4" : "3")
            Button(tr("Refresh")) { Task { await store.refresh() } }.keyboardShortcut("r")
        }
        .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
    }

    /// New priority cards: the newest one not on screen gets the heads-up; one already shown goes once it is answered.
    private func noticeCards(_ keys: [CardKey]) {
        guard store.fetched else { return }
        if let h = headsUp, !keys.contains(where: { $0.id == h }) { headsUp = nil }
        guard let seen = seenCards else { seenCards = Set(keys); return }
        seenCards = seen.union(keys)
        // Not for the task I look at right now.
        guard let card = keys.first(where: { !seen.contains($0) && !(tab == .tasks && selected == $0.id) }) else { return }
        headsUp = card.id
        Haptics.warning()
    }

    /// Undo's or Next's task from the note after a decision (the list's bar or the open task's pill).
    private func openFromFlash(_ id: String) {
        guard store.task(id) != nil else { return }
        section = .input
        open(id)
    }

    private func open(_ id: String) {
        tab = .tasks
        selected = id
        // A task picked while the browser was opened from the list: its chat comes back to the detail column.
        if beside?.fromTask == false { beside = nil }
    }

    /// Tasks: one standard split view for every width. Two columns on a wide screen (the open Duo, an iPad; partly
    /// folded, the system keeps them clear of the fold); on a narrow one (an iPhone, the closed Duo, a narrow iPad
    /// window) the system collapses it to one page with the chat pushed over the list.
    /// Never two different navigation views swapped by width: every swap threw away the bars that own the chat's
    /// buttons, and on the Duo those buttons were left behind as empty glass circles (docs/cards.md).
    private var tasksPage: some View {
        NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: compactColumn) {
            leftPage
                .animation(.snappy, value: beside)
                // The list is hidden and shown by our own button in the chat's top bar.
                .toolbar(removing: .sidebarToggle)
                // Room for two-line titles; partly folded, the system moves the columns clear of the fold.
                .navigationSplitViewColumnWidth(min: 320, ideal: 400)
        } detail: {
            rightPage
                .animation(.snappy, value: beside)
        }
        .navigationSplitViewStyle(.balanced)
        // After a decision that left a task (archive, reminder, a sent answer), with Undo where it can be taken back.
        // In the list at the bottom. An open task shows it itself, as a small pill in its title line (TaskDetailView's
        // topic bar), so it never lies over the top bar's buttons or a card's options.
        .overlay(alignment: .bottom) {
            ZStack(alignment: .bottom) {
            if let f = store.flash, !taskOpen {
                FlashBar(flash: f, undo: {
                    store.flash = nil
                    f.undo?()
                    if let id = f.reopen { openFromFlash(id) }
                }, next: {
                    store.flash = nil
                    if let id = f.next { openFromFlash(id) }
                })
                .padding(.bottom, 16).padding(.horizontal, 16)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            }
            .animation(.snappy, value: store.flash)
        }
    }

    /// The left page: the list, or the chat while the browser it opened is on the right page.
    @ViewBuilder private var leftPage: some View {
        if let b = beside, b.fromTask, let id = selected {
            detail(id)
                .environment(\.browserBeside, { url in beside = Beside(url: url, fromTask: true) })
                .environment(\.previewBeside, { url in beside = Beside(url: url, fromTask: true, preview: true) })
                .transition(.move(edge: .trailing))
        } else {
            decorated(ScrollViewReader { proxy in
                List(selection: $selected) { rows }
                    // Simulator shots: `-demoScrollBots 1` scrolls to the Bots section once it is there.
                    .onChange(of: store.bots.count) { _, n in
                        guard n > 0, UserDefaults.standard.bool(forKey: "demoScrollBots") else { return }
                        guard let first = Self.botGroups(store.bots).first?.name else { return }
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { proxy.scrollTo("bots-\(first)", anchor: .top) }
                    }
            })
                // The list's status (old copy, offline, an error, a slow update) stays out of the rows, so they never move.
                .safeAreaInset(edge: .bottom, spacing: 0) { statusBar }
                .task(id: store.updating) {
                    // "Updating…" only when it takes a while: a quick update shows nothing.
                    guard store.updating else { if slowUpdate { slowUpdate = false }; return }
                    try? await Task.sleep(for: .seconds(1))
                    if store.updating && !Task.isCancelled { slowUpdate = true }
                }
                .environment(\.browserBeside, split ? { url in beside = Beside(url: url, fromTask: false) } : nil)
                .transition(.move(edge: .leading))
        }
    }

    /// The right page: the open task's chat, or the server browser.
    @ViewBuilder private var rightPage: some View {
        if let b = beside, b.preview, let id = selected {
            PreviewPane(taskId: id, start: b.url, onClose: { beside = nil })
                .transition(.move(edge: .trailing))
        } else if let b = beside, !b.preview, let api = store.api {
            LiveBrowserView(api: api, url: b.url, onClose: { beside = nil }, inline: true)
                .id(b.id)
                .transition(.move(edge: .trailing))
        } else {
            // The detail column has its own bar; no stack of ours inside it.
            Group {
                if let id = selected {
                    detail(id)
                        // One page: our own back button instead of the system's. On the iPhone Duo (iOS 27.1) the
                        // system's back button, made when the split view first collapses after an unfolded launch,
                        // stays an empty glass circle at the bottom instead of going to the side strip; bar buttons
                        // of our own always go there (scripts/duo-poses.sh checks it).
                        .navigationBarBackButtonHidden(!split)
                        .toolbar {
                            if !split {
                                ToolbarItem(placement: .topBarLeading) {
                                    Button { selected = nil } label: { Label(tr("Tasks"), systemImage: "chevron.backward") }
                                        .keyboardShortcut("[", modifiers: .command)
                                }
                            }
                            if split {
                                ToolbarItem(placement: .topBarLeading) {
                                    Button {
                                        withAnimation(.snappy) { columns = columns == .detailOnly ? .all : .detailOnly }
                                    } label: {
                                        Label(columns == .detailOnly ? tr("Show the list") : tr("Chat full width"),
                                              systemImage: columns == .detailOnly ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                                    }
                                    // ⌃⌘S, the shortcut iPad apps use to show and hide the sidebar.
                                    .keyboardShortcut("s", modifiers: [.control, .command])
                                }
                            }
                        }
                } else {
                    ContentUnavailableView(tr("No task open"), systemImage: "rectangle.stack", description: Text(tr("Pick a task on the left.")))
                        .background(Palette.bg)
                }
            }
            .environment(\.browserBeside, split ? { url in beside = Beside(url: url, fromTask: true) } : nil)
            .environment(\.previewBeside, split ? { url in beside = Beside(url: url, fromTask: true, preview: true) } : nil)
            .transition(.move(edge: .leading))
        }
    }

    /// Your to-dos: the To-dos tab.
    private var todosList: some View {
        List { todoRows }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Palette.bg)
            .listRowSpacing(8)
            .refreshable { await store.refresh() }
            .navigationTitle(tr("To-dos"))
            // New to-do sits where New task sits on the Tasks page: top right in the bar (on the closed iPhone Duo
            // the system moves it into the side strip), not as a row in the list.
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { newTodo = true } label: { Label(tr("New to-do"), systemImage: "plus") }
                        .keyboardShortcut("n")
                }
            }
    }

    private func detail(_ id: String) -> some View {
        TaskDetailView(taskId: id, close: { beside = nil; selected = split ? neighbour(of: id) : nil }, next: { openNext(after: id) }, openTask: { openFromFlash($0) }).id(id)
    }

    /// "Open the next task" is on (Settings): after answering a task the next one in Needs input opens (the newest other one), else back to the list.
    private func openNext(after id: String) {
        let next = store.nextNeedsYou(after: id)
        section = .input
        if let next { open(next.id) } else { selected = nil; beside = nil }
    }

    /// iPad: the task that opens when the open one leaves the list (a reminder, archive): the next row, else the one above.
    private func neighbour(of id: String) -> String? {
        let l = list
        let rest = l.filter { $0.id != id }
        guard let i = l.firstIndex(where: { $0.id == id }) else { return rest.first?.id }
        return (i < rest.count ? rest[i] : rest.last)?.id
    }

    @ViewBuilder private var rows: some View {
        picker
        if store.multiplayer { whoseFilter }
        if store.shadowing {
            // The list on screen is old and a new one is on its way (Store.shadowing): shadow rows in its place.
            ForEach(0 ..< 8, id: \.self) { i in
                TaskRowSkeleton(index: i)
                    .listRowBackground(Palette.surface)
                    .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 14))
            }
            .transition(.opacity)
        } else {
            listRows
        }
    }

    /// "Updating…" waited a second: the update is slow enough to say so.
    @State private var slowUpdate = false

    /// What the status bar says (nil: nothing); one value, so the bar fades between them instead of jumping.
    private enum Status: Equatable { case stale(Date), updating, offline(Date?), error(String) }
    private var status: Status? {
        // The shadow rows say it already; the list's bar at the bottom shows the note after a decision instead.
        if store.shadowing || (store.flash != nil && !taskOpen) { return nil }
        if !store.offline, let since = store.staleSince() { return .stale(since) }
        if store.updating { return slowUpdate ? .updating : nil }
        if store.offline { return .offline(store.staleSince()) }
        if let err = store.error { return .error(err) }
        return nil
    }

    /// The list's status above the tab bar, over the list's end (a safe area inset): it never pushes the rows.
    private var statusBar: some View {
        ZStack {
            switch status {
            case .stale(let since)?: StaleNote(since: since).transition(.opacity)
            case .updating?:
                Label(tr("Updating…"), systemImage: "arrow.triangle.2.circlepath").font(.footnote).foregroundStyle(Palette.inkMuted)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(Palette.surfaceStrong, in: Capsule())
                    .transition(.opacity)
            case .offline(let since)?: OfflineNote(since: since).transition(.opacity)
            case .error(let err)?:
                Label(err, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(Palette.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Palette.surfaceStrong, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .transition(.opacity)
            case nil: EmptyView()
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, status == nil ? 0 : 8)
        .animation(.snappy, value: status)
    }

    @ViewBuilder private var listRows: some View {
        if list.isEmpty && store.loaded && !store.updating {
            Text(empty).font(.subheadline).foregroundStyle(Palette.inkFaint).frame(maxWidth: .infinity).padding(.vertical, 40)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
        }
        // First load (no list from the server yet, also while the app retries): shadow rows in the shape of task cards.
        if list.isEmpty && !store.fetched && (store.updating || store.error == nil) {
            ForEach(0 ..< 6, id: \.self) { i in
                TaskRowSkeleton(index: i)
                    .listRowBackground(Palette.surface)
                    .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 14))
            }
            .transition(.opacity)
        }
        if !pins.isEmpty { Section { ForEach(pins) { t in row(t) } } header: { listHead(tr("Pinned"), pins.count) } }
        if section == .input && !workingChip {
            nowRows
        } else {
            let rest = unpinned(store.list(section))
            if !rest.isEmpty {
                // One section, with a head only under Pinned: it is never made anew when the pins come or go.
                Section { ForEach(rest) { t in row(t) }; archiveMore } header: { if !pins.isEmpty { listHead(tr("Tasks"), rest.count) } }
            }
            if section == .archived {
                // The archive comes in pages (Store.loadArchive): the first when it opens, the next at its end.
                Color.clear.frame(height: 0).listRowBackground(Color.clear).listRowSeparator(.hidden)
                    .task { await store.loadArchive(first: true) }
            }
        }
    }

    /// The end of the Archive while more pages wait: it loads the next one when it scrolls into view.
    @ViewBuilder private var archiveMore: some View {
        if section == .archived && store.archiveMore {
            HStack { Spacer(); ProgressView(); Spacer() }
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
                .onAppear { Task { await store.loadArchive() } }
        }
    }

    /// Active: what needs me on top, what works below it, each under a small head. Needs you is one section in one
    /// place whether or not something works (a task that starts or stops never makes it anew); while something works
    /// and nothing needs me it says so.
    @ViewBuilder private var nowRows: some View {
        let needs = unpinned(store.needsInput), working = unpinned(store.working)
        if !needs.isEmpty || !working.isEmpty {
            Section {
                ForEach(needs) { t in row(t) }
                if needs.isEmpty && store.loaded {
                    Text(store.multiplayer && !store.onlyMine ? tr("Nothing waits for anyone.") : tr("Nothing needs you."))
                        .font(.subheadline).foregroundStyle(Palette.inkFaint).frame(maxWidth: .infinity).padding(.vertical, 8)
                        .listRowBackground(Palette.surface)
                }
            } header: { listHead(tr("Needs you"), needs.count) }
        }
        if !working.isEmpty {
            Section { ForEach(working) { t in row(t) } } header: { listHead(tr("Working"), working.count) }
        }
        botRows
    }

    /// Bots (docs/bots.md): below Needs you and Working, each with its face, status line and company spend.
    /// A Bot that needs the person is also in Needs you, like every task. Tap opens its chat.
    @ViewBuilder private var botRows: some View {
        let bots = store.me?.caps?.bots == true ? store.bots : []
        let groups = Self.botGroups(bots)
        ForEach(groups, id: \.name) { g in
            let key = g.name.isEmpty ? "Bots" : g.name
            let folded = foldedBotGroups.split(separator: "|").contains { $0 == key }
            Section {
                if !folded { ForEach(g.bots) { b in
                    Group {
                        // The Personal Assistant lives in WhatsApp: its row only shows how it is doing.
                        if b.isAssistant { BotRow(b: b) } else { NavigationLink(value: b.id) { BotRow(b: b) } }
                    }
                    .listRowBackground(rowCard(b.id))
                    .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 14))
                } }
            } header: {
                // A tap folds the group or opens it again (remembered on this device).
                Button {
                    withAnimation(.snappy) {
                        var set = Set(foldedBotGroups.split(separator: "|").map(String.init))
                        if folded { set.remove(key) } else { set.insert(key) }
                        foldedBotGroups = set.sorted().joined(separator: "|")
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(folded ? 0 : 90))
                        listHead(g.name.isEmpty ? "Bots" : tr("Bots: {name}", ["name": Self.groupName(g.name)]), g.bots.count)
                        Spacer()
                    }
                    .foregroundStyle(Palette.inkMuted)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(folded ? tr("Bots: {name}, {n}, folded", ["name": Self.groupName(key), "n": g.bots.count]) : tr("Bots: {name}, {n}", ["name": Self.groupName(key), "n": g.bots.count]))
                .accessibilityHint(folded ? tr("Shows the group") : tr("Folds the group"))
            }
            // One id per group whatever its place: a group that comes first is not made anew.
            .id("bots-\(g.name)")
        }
    }

    /// The Bots by company (`bot.company`, the web's sideGroups): one group without names while no Bot has a company,
    /// else Personal (the assistant), the companies A-Z, then Other.
    static func botGroups(_ bots: [BotStats]) -> [(name: String, bots: [BotStats])] {
        guard !bots.isEmpty else { return [] }
        let company = { (b: BotStats) in (b.bot.company ?? "").trimmingCharacters(in: .whitespaces) }
        // "Personal": the person's own matters; these Bots group with the assistant.
        let personal = { (b: BotStats) in company(b).lowercased() == "personal" }
        let plain = bots.filter { !$0.isAssistant }
        let named: [String] = plain.filter { !personal($0) }.map(company).filter { !$0.isEmpty }
        let names: [String] = Set(named).sorted { $0.localizedCompare($1) == .orderedAscending }
        if names.isEmpty && !plain.contains(where: personal) { return [("", bots)] }
        var groups: [(name: String, bots: [BotStats])] = []
        let mine: [BotStats] = bots.filter { $0.isAssistant } + plain.filter(personal)
        groups.append(("Personal", mine))
        for n in names {
            let inCompany: [BotStats] = plain.filter { company($0) == n }
            groups.append((n, inCompany))
        }
        let other: [BotStats] = plain.filter { company($0).isEmpty }
        groups.append(("Other", other))
        return groups.filter { !$0.bots.isEmpty }
    }

    /// A group's name as shown: Personal and Other in the app's language, a company as written.
    static func groupName(_ name: String) -> String { name == "Personal" || name == "Other" ? tr(name) : name }

    /// The row's cell in its group; on two columns the task open in the detail column is shaded.
    private func rowCard(_ id: String) -> some View {
        (split && selected == id ? Palette.surfaceStrong : Palette.surface)
    }

    /// A grouped section's head, as in iOS Settings: small capitals above the rounded group.
    private func listHead(_ title: String, _ n: Int) -> some View {
        Text("\(title) · \(n)").font(.footnote.weight(.medium)).foregroundStyle(Palette.inkMuted)
            .accessibilityAddTraits(.isHeader)
    }

    /// To-dos ticked here that the server's list does not show yet: they leave at once.
    @State private var ticked: Set<String> = []
    @State private var showDone = false
    /// The to-do the editor shows (nil: closed); `newTodo` opens it empty.
    @State private var editingTodo: TodoEntry?
    /// The to-do row being handed to an agent right now (one at a time).
    @State private var handing: String?
    @State private var newTodo = false
    /// The group filter of the to-do list ("all" or a group id), on this device.
    @AppStorage("todoGroupFilter") private var todoFilter = "all"
    /// Folded headings of the to-do list (Overdue, Today, …), "|"-separated, on this device.
    @AppStorage("todoFoldedBuckets") private var foldedBuckets = ""
    /// By due date (default) or by priority (web/todos.ts `todos:by`), on this device.
    @AppStorage("todoGroupBy") private var todoBy = "due"
    /// Folded groups of the Bots section (a company, or "Bots" while there are no companies), "|"-separated, on this device.
    @AppStorage("botFoldedGroups") private var foldedBotGroups = ""

    /// Your to-dos (docs/todos.md): group chips, then the open ones under Overdue, Today, Next 7 days, Later, No date;
    /// a tap opens the editor, the box ticks it. Done (folded): the ticked ones, one tap brings one back.
    @ViewBuilder private var todoRows: some View {
        let all = store.todoEntries.filter { !ticked.contains($0.id) }
        let rows = all.filter { todoFilter == "all" || $0.group == todoFilter }
        TodoGroupChips(filter: $todoFilter)
            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
            .listRowBackground(Color.clear).listRowSeparator(.hidden)
        let now = Date()
        let byPrio = todoBy == "priority"
        if !rows.isEmpty {
            Picker(tr("Group the to-dos"), selection: Haptics.ticking($todoBy)) {
                Text(tr("By due date")).tag("due")
                Text(tr("By priority")).tag("priority")
            }
            .pickerStyle(.segmented)
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            .listRowBackground(Color.clear).listRowSeparator(.hidden)
        }
        // Each to-do's heading worked out once, not once per heading.
        let bucketOf = Dictionary(rows.map { ($0.id, byPrio ? TodoRules.prioBucket($0.priority) : TodoRules.bucket($0.due, now: now)) }, uniquingKeysWith: { a, _ in a })
        ForEach(byPrio ? TodoRules.prioBuckets : TodoRules.buckets, id: \.self) { b in
            let inB = rows.filter { bucketOf[$0.id] == b }
            if !inB.isEmpty {
                let folded = foldedBuckets.split(separator: "|").contains { $0 == b }
                Button {
                    withAnimation(.snappy) {
                        var set = Set(foldedBuckets.split(separator: "|").map(String.init))
                        if folded { set.remove(b) } else { set.insert(b) }
                        foldedBuckets = set.sorted().joined(separator: "|")
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(folded ? 0 : 90))
                        Text(tr(b).uppercased(with: L10n.shared.locale)).font(.caption.weight(.semibold))
                        if folded { Text("\(inB.count)").font(.caption) }
                        Spacer()
                    }
                    .foregroundStyle(b == "Overdue" || b == "Urgent" ? Palette.danger : Palette.inkFaint)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(folded ? tr("{name}, {n}, folded", ["name": tr(b), "n": inB.count]) : tr(b))
                .accessibilityAddTraits(.isHeader)
                .listRowInsets(EdgeInsets(top: 10, leading: 20, bottom: 0, trailing: 16))
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
                if !folded { ForEach(inB) { r in todoRow(r) } }
            }
        }
        let doneOwn = store.doneOwnTodos.filter { todoFilter == "all" || $0.group == todoFilter }
        let doneCards = todoFilter == "all" ? store.doneTodos : []
        let doneCount = doneOwn.count + doneCards.count
        if doneCount > 0 {
            Button {
                withAnimation(.snappy) { showDone.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Text(tr("Done {n}", ["n": doneCount])).font(.footnote.weight(.semibold))
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(showDone ? 90 : 0))
                    Spacer()
                }
                .foregroundStyle(Palette.inkFaint)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(showDone ? tr("Hide done to-dos") : tr("Show done to-dos"))
            .listRowInsets(EdgeInsets(top: 10, leading: 20, bottom: 0, trailing: 16))
            .listRowBackground(Color.clear).listRowSeparator(.hidden)
            if showDone {
                ForEach(doneOwn.prefix(30)) { t in
                    let e = TodoEntry(id: "own:\(t.id)", text: t.text, notes: t.notes, due: t.due, remind: t.remind ?? [], group: t.group, at: t.at, own: t)
                    doneRow(e)
                }
                ForEach(doneCards) { r in
                    doneRow(TodoEntry(id: r.id, text: r.text, remind: [], at: 0, task: r.task, index: r.i))
                }
            }
        }
    }

    private func todoRow(_ r: TodoEntry) -> some View {
        Button { editingTodo = r } label: {
            TodoRowView(entry: r, group: store.todoGroup(r.group), agent: store.agentTask(of: r),
                        handOff: handing == r.id ? nil : { handOff(r) },
                        openAgent: { if let a = store.agentTask(of: r) { openFromTodo(a.id) } }) {
                Haptics.light()
                withAnimation(.snappy) { _ = ticked.insert(r.id) }
                Task {
                    await store.tickTodo(r, done: true)
                    ticked.remove(r.id)
                }
            }
        }
        .buttonStyle(.plain)
        .listRowBackground(Color.clear.raisedCard())
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 10, leading: 12, bottom: 10, trailing: 14))
    }

    /// "Let an agent do it" from a row: a new task does the to-do; its chat opens at once.
    private func handOff(_ r: TodoEntry) {
        guard handing == nil else { return }
        handing = r.id
        Haptics.light()
        Task {
            if let id = await store.handTodoToAgent(r) { openFromTodo(id) }
            handing = nil
        }
    }

    private func openFromTodo(_ id: String) { section = chipOf(store.task(id)?.view ?? .input); open(id) }

    private func doneRow(_ r: TodoEntry) -> some View {
        TodoRowView(entry: r, group: store.todoGroup(r.group), done: true) {
            Haptics.light()
            Task { await store.tickTodo(r, done: false) }
        }
        .listRowBackground(Color.clear.raisedCard())
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 10, leading: 12, bottom: 10, trailing: 14))
    }

    private func decorated(_ list: some View) -> some View {
        list
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(Palette.bg)
            .environment(\.defaultMinListRowHeight, 56)
            .refreshable { await store.refresh() }
            .navigationTitle(tr("Tasks"))
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                if let u = QuickLink.url(quickLink) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { showQuickLink = true } label: { Label(u.host ?? tr("Quick link"), systemImage: "building.2") }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showNew = true } label: { Label(tr("New task"), systemImage: "square.and.pencil") }
                        .keyboardShortcut("n")
                }
            }
    }

    /// Shared server: mine (default) or everyone's tasks.
    private var whoseFilter: some View { WhoFilter() }

    #if DEBUG
    /// Simulator walkthroughs: `-demoSection working`, `-demoOpen <taskId>`, `-demoNew 1`, `-demoSettings 1`, `-demoMine 1`,
    /// `-demoInApp 1 -demoTab issues` (the Issues tab on the in-app demo, `-demoIssue <key>` opens one),
    /// `-demoBrowser <url>` (the server browser's live view on that page), `-demoInAppLink <url>` (a link in the in-app
    /// browser, InAppBrowser.swift) (debug builds only).
    private func demo() {
        let d = UserDefaults.standard
        if let s = d.string(forKey: "demoSection"), let v = Section4.allCases.first(where: { "\($0)" == s }) { if v == .todos { tab = todosTab } else { section = chipOf(v) } }
        if let id = d.string(forKey: "demoOpen") { open(id) }
        // `-demoShare <text>` (with `-demoShareFile <path>`): "Share to…" as after a share from another app; `-demoShareInto
        // <task id>` then picks that task (SHOTS_ONLY=share).
        if let text = d.string(forKey: "demoShare"), store.shared == nil {
            var files: [URL] = []
            if let f = d.string(forKey: "demoShareFile") {
                let to = FileManager.default.temporaryDirectory.appendingPathComponent((f as NSString).lastPathComponent)
                try? FileManager.default.removeItem(at: to)
                if (try? FileManager.default.copyItem(at: URL(fileURLWithPath: f), to: to)) != nil { files.append(to) }
            }
            let share = Store.SharedDraft(text: text, files: files)
            if let id = d.string(forKey: "demoShareInto") {
                Task {
                    try? await Task.sleep(for: .seconds(3))
                    store.sharedInto = Store.SharedInto(task: id, draft: share)
                    section = chipOf(store.task(id)?.view ?? .input)
                    open(id)
                }
            } else { store.shared = share }
        }
        // `-demoCloseWatch 1`: the open task closes when the file `demoCloseNow` turns up in the app's tmp folder, as back,
        // archive or "nothing else needs you" close it (scripts/duo-poses.sh puts it there between pose changes); the file
        // `demoTabNow` switches the tab.
        if d.bool(forKey: "demoCloseWatch"), !Self.demoWatching {
            Self.demoWatching = true
            Task {
                while true {
                    try? await Task.sleep(for: .seconds(1))
                    let f = FileManager.default.temporaryDirectory.appendingPathComponent("demoCloseNow")
                    if FileManager.default.fileExists(atPath: f.path) {
                        try? FileManager.default.removeItem(at: f)
                        selected = nil; beside = nil
                    }
                    // `demoTabNow` with a tab's name (tasks, todos, settings): that tab, as a tap on the tab bar.
                    let t = FileManager.default.temporaryDirectory.appendingPathComponent("demoTabNow")
                    if let name = try? String(contentsOf: t, encoding: .utf8) {
                        try? FileManager.default.removeItem(at: t)
                        switch name.trimmingCharacters(in: .whitespacesAndNewlines) {
                        case "todos": tab = todosTab
                        case "settings": tab = .settings
                        default: tab = .tasks
                        }
                    }
                }
            }
        }
        if d.bool(forKey: "demoNew") { showNew = true }
        if d.bool(forKey: "demoSettings") { tab = .settings }
        // `-demoInApp 1`: the in-app demo (Demo.swift) instead of the shots' server; `-demoTab issues`: the Issues tab
        // once the list is there (it shows only while the server has the tracker).
        if d.bool(forKey: "demoInApp"), store.pairing?.isDemo != true { store.startDemo() }
        if d.string(forKey: "demoTab") == "issues" {
            Task {
                for _ in 0..<40 where store.issueList == nil { try? await Task.sleep(for: .milliseconds(250)) }
                tab = .issues
            }
        }
        if let u = d.string(forKey: "demoBrowser") { browserURL = u.isEmpty ? nil : u; showBrowser = true }
        if d.object(forKey: "demoMine") != nil { store.who = d.bool(forKey: "demoMine") ? .mine : .all }
        if let s = d.string(forKey: "demoInAppLink"), let u = URL(string: s), !Self.demoLinkShown {
            Self.demoLinkShown = true
            Task { try? await Task.sleep(for: .seconds(3)); LinkOpening.present(u) }
        }
        // `-demoActions "t2:archive,t3:remind"`: list actions one after another, as a swipe would run them.
        if let list = d.string(forKey: "demoActions"), !Self.demoRan {
            Self.demoRan = true
            Task {
                for item in list.split(separator: ",") {
                    try? await Task.sleep(for: .seconds(2.5))
                    let p = item.split(separator: ":").map(String.init)
                    guard p.count == 2 else { continue }
                    if p[1] == "remind" { await store.run(p[0], "remind", body: ["until": remindIn(hours: 1)]) } else { await store.run(p[0], p[1]) }
                }
            }
        }
    }
    #endif

    /// The views as a segmented control (Active · Later · Archive · Flows), as in iOS.
    private var picker: some View { ViewChips(section: $section) }

    #if DEBUG
    private static var demoRan = false
    private static var demoLinkShown = false
    private static var demoWatching = false
    #endif

    private func row(_ t: TaskItem) -> some View {
        // Archive and remind are the owner's: a teammate's task has no swipe actions.
        let own = store.canOwn(t)
        // The list's selection opens it: in the detail column, or pushed over the list on one page.
        return Group {
            // A link with the task's id as its value: the split view's list selection (a chevron only on one page).
            NavigationLink(value: t.id) { TaskRow(task: t, owner: store.rowOwner(t), unread: store.isUnread(t)).equatable() }
        }
            .listRowBackground(rowCard(t.id))
            .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 14))
            .listRowSeparator(.hidden)
            .swipeActions(edge: .trailing) {
                if !own {
                    EmptyView()
                } else if t.status == "archived" {
                    Button(tr("Unarchive")) { Haptics.selection(); Task { await store.run(t.id, "unarchive") } }.tint(Palette.swipeQuiet)
                } else {
                    Button(t.isWorkflow ? tr("To Workflows") : tr("Archive##verb")) { Haptics.selection(); Task { await store.run(t.id, "archive") } }.tint(Palette.swipe)
                }
            }
            // iPad: a right click (or a long press) on a row offers what the swipes do; a pointer cannot swipe.
            // A long press (a right click on an iPad) offers Pin for everyone and, on my own tasks, what the swipes do.
            .contextMenu { rowMenu(t, own: own) }
            .swipeActions(edge: .leading) {
                if !own {
                    EmptyView()
                } else if t.isReminded {
                    Button(tr("Unremind")) { Haptics.selection(); Task { await store.run(t.id, "unremind") } }.tint(Palette.swipeQuiet)
                } else if t.status != "archived" {
                    Button(tr("Remind 1h")) {
                        Haptics.selection()
                        let until = remindIn(hours: 1)
                        Task { await store.run(t.id, "remind", body: ["until": until]) }
                        store.show(tr("Reminder set · back {when}", ["when": RemindTime.text(until)]), undoTask: t.id)
                    }.tint(Palette.swipeQuiet)
                }
            }
    }

    /// The row's menu (long press; right click on an iPad): Pin, and on my own tasks the swipe actions as buttons.
    @ViewBuilder private func rowMenu(_ t: TaskItem, own: Bool) -> some View {
        if t.status != "archived" {
            if store.isPinned(t) {
                Button(tr("Unpin"), systemImage: "pin.slash") { Haptics.selection(); Task { await store.setPin(t, false) } }
            } else {
                Button(tr("Pin"), systemImage: "pin") { Haptics.selection(); Task { await store.setPin(t, true) } }
            }
        }
        if t.status != "archived" {
            if store.isUnread(t) {
                Button(tr("Mark as read"), systemImage: "envelope.open") { Task { await store.markSeen(t, unread: false) } }
            } else {
                Button(tr("Mark as unread"), systemImage: "envelope.badge") { Task { await store.markSeen(t, unread: true) } }
            }
        }
        if own { ownMenu(t) }
    }

    @ViewBuilder private func ownMenu(_ t: TaskItem) -> some View {
        if t.isReminded {
            Button(tr("Unremind"), systemImage: "bell.slash") { Task { await store.run(t.id, "unremind") } }
        } else if t.status != "archived" {
            Button(tr("Remind in 1 hour"), systemImage: "clock") {
                let until = remindIn(hours: 1)
                Task { await store.run(t.id, "remind", body: ["until": until]) }
                store.show(tr("Reminder set · back {when}", ["when": RemindTime.text(until)]), undoTask: t.id)
            }
        }
        if t.status == "archived" {
            Button(tr("Unarchive"), systemImage: "tray.and.arrow.up") { Task { await store.run(t.id, "unarchive") } }
        } else {
            Button(t.isWorkflow ? tr("To Workflows") : tr("Archive##verb"), systemImage: "archivebox") { Task { await store.run(t.id, "archive") } }
        }
    }

    private var empty: String { Self.emptyNote(section, store) }

    /// What an empty view says (the list and "Share to…").
    static func emptyNote(_ section: Section4, _ store: Store) -> String {
        let workingChip = store.me?.workingChip == true
        switch section {
        case .todos: return tr("No open to-dos. Add one with New to-do; the open ones of your done cards land here too.")
        case .input where workingChip: return store.multiplayer && !store.onlyMine ? tr("Nothing waits for anyone.") : tr("Nothing needs you.")
        case .input: return store.multiplayer && !store.onlyMine ? tr("Nothing waits for anyone, and nothing is working.") : tr("Nothing needs you, and no task is working.")
        case .working: return tr("No task is working.")
        case .workflows: return tr("No workflows. They wait here between runs.")
        case .reminders: return tr("No reminders.")
        case .archived: return tr("No archived tasks.")
        }
    }
}

func remindIn(hours: Double) -> Double { (Date().timeIntervalSince1970 + hours * 3600) * 1000 }

func tomorrowMorning() -> Double {
    let cal = Calendar.current
    let d = cal.date(byAdding: .day, value: 1, to: Date())!
    return (cal.date(bySettingHour: 9, minute: 0, second: 0, of: d) ?? d).timeIntervalSince1970 * 1000
}

/// A row of the task list: a status mark, the title with a short time, and one line of what it waits for or does
/// now. The folder, the Linear key and the place show in the task itself, not here.
/// Equatable on what it shows (`.equatable()` in the list): a redraw of the list redraws only the rows that changed.
struct TaskRow: View, Equatable {
    let task: TaskItem
    /// A shared server: whose task it is (every row while Everyone is picked, else a teammate's).
    var owner: PersonItem?
    /// News the person has not seen (web/unread.ts): the title is heavier.
    var unread = false
    /// The priority as of when the row was made (it ends with the clock), part of `==`.
    private let priority: Bool

    init(task: TaskItem, owner: PersonItem? = nil, unread: Bool = false) {
        self.task = task
        self.owner = owner
        self.unread = unread
        priority = task.isPriority
    }

    var body: some View {
        let kind = RowStatus.kind(task.rowInput)
        let text = task.rowText
        let title = task.rowTitle
        let since = task.busy && task.placeWait == nil ? task.turnStartedAt : nil
        // One line, like the desktop sidebar: the icon, the title, a robot glyph for a Bot, then the run time while it works.
        HStack(alignment: .center, spacing: 12) {
            RowMark(mark: RowStatus.mark(task.rowInput))
            if let owner { OwnerBadge(person: owner, showName: false) }
            if priority {
                Image(systemName: "bolt.fill").font(.footnote.weight(.bold)).foregroundStyle(Palette.priority)
                    .padding(.trailing, -6).accessibilityHidden(true)
            }
            Text(title).font(.body.weight(unread ? .heavy : .semibold)).foregroundStyle(Palette.ink).lineLimit(1)
            Spacer(minLength: 4)
            if task.priority?.until != nil { PriorityLeft(task: task) }
            if let since {
                RunTime(since: since).frame(width: 58, alignment: .trailing)
            }
            if task.bot != nil { RobotMark().frame(width: 20, alignment: .trailing) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel((priority ? tr("Priority") + ", " : "") + "\(title), \(text)" + (task.bot != nil ? ", Bot" : ""))
        .accessibilityValue(kind == .work ? tr("working") : "")
    }
}

/// How long a working task's turn has run (12m 04s), ticking once a second. The ticks fall on whole seconds of the
/// clock, so every row's time steps at the same moment, not each on the second it was first drawn.
struct RunTime: View {
    let since: Double
    var body: some View {
        TimelineView(.periodic(from: Date(timeIntervalSinceReferenceDate: Date().timeIntervalSinceReferenceDate.rounded(.up)), by: 1)) { ctx in
            let s = max(0, Int(ctx.date.timeIntervalSince1970 - since / 1000))
            Text(s < 60 ? "\(s)s" : s < 3600 ? "\(s / 60)m \(String(format: "%02d", s % 60))s" : "\(s / 3600)h \(s % 3600 / 60)m")
                .font(.caption.monospacedDigit()).foregroundStyle(Palette.inkFaint).lineLimit(1)
        }
    }
}

/// The status icon at the start of a task row (web/rowstatus.ts `rowMark`, drawn like the desktop's Lucide icons with
/// SF Symbols): a circle ? when it is the person's turn, a key for a passkey, a check when done, an alert
/// circle for an error, a gauge for a limit, and three waving dots while it works. No filled disc.
/// The working wave's shared clock: 0...1 for dot `dot` at time `t`, a smooth up and down every 1.6 s.
enum RowWave {
    static func level(at t: Double, dot: Int) -> Double {
        let period = 1.6
        var p = (t - Double(dot) * 0.2).truncatingRemainder(dividingBy: period) / period
        if p < 0 { p += 1 }
        let tri = p < 0.5 ? p * 2 : (1 - p) * 2
        return tri * tri * (3 - 2 * tri)
    }
}

/// Three waving dots: the app's one sign that an agent works (a task row's mark, the chat's Working line). The wave runs
/// on the wall clock, not on each view's own start, so every working sign waves in step (web `RowMark`: 1.6 s, a dot
/// every 0.2 s).
/// Core Animation draws it (a repeating animation per dot), so no view body runs while it waves: each dot waits until
/// its next start on the wall clock (`RowWave.wait`), then goes up and down for ever. Reduce Motion: still dots.
struct WorkWave: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<3, id: \.self) { i in WaveDot(dot: i, still: reduceMotion) }
        }
        .accessibilityHidden(true)
    }
}

extension RowWave {
    /// Seconds from `t` until dot `dot` starts its next rise (its level is 0 then), on the same clock as `level`.
    static func wait(at t: Double, dot: Int) -> Double {
        let period = 1.6
        var w = (Double(dot) * 0.2 - t).truncatingRemainder(dividingBy: period)
        if w < 0 { w += period }
        return w
    }
}

/// One dot of the wave: up 3 pt and fully opaque at the top, 0.3 at the bottom.
private struct WaveDot: View {
    let dot: Int
    let still: Bool
    @State private var up = false
    @State private var wait = 0.0

    var body: some View {
        // Reduce Motion: the wave stands still at one moment (the levels of the clock's start).
        let w = still ? RowWave.level(at: 0, dot: dot) : (up ? 1 : 0)
        Circle().fill(Palette.live).frame(width: 5, height: 5)
            .offset(y: -3 * w).opacity(0.3 + 0.7 * w)
            // Only the dot's own offset and opacity animate, never the row around it.
            .animation(still ? nil : .easeInOut(duration: 0.8).repeatForever(autoreverses: true).delay(wait), value: up)
            .onAppear { start() }
            .onDisappear { stop() }
            .onChange(of: still) { _, s in if s { stop() } else { start() } }
    }

    private func start() {
        guard !still else { return }
        wait = RowWave.wait(at: Date().timeIntervalSinceReferenceDate, dot: dot)
        guard up else { up = true; return }
        // Still up from before (no onDisappear came): down first, then up again in the next turn, so a new animation starts.
        stop()
        DispatchQueue.main.async {
            guard !still else { return }
            wait = RowWave.wait(at: Date().timeIntervalSinceReferenceDate, dot: dot)
            up = true
        }
    }

    /// Back to the bottom without an animation (a row scrolled out of sight starts again in step when it comes back).
    private func stop() {
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) { up = false }
    }
}

struct RowMark: View {
    let mark: RowStatus.Mark

    var body: some View {
        Group {
            if mark == .working {
                WorkWave()
            } else {
                let (icon, color) = style
                Image(systemName: icon).font(.system(size: 20, weight: .medium)).foregroundStyle(color)
            }
        }
        .frame(width: 26, height: 26)
        .accessibilityHidden(true)
    }

    private var style: (String, Color) {
        switch mark {
        case .question: return ("questionmark.circle", Palette.turn)
        case .passkey: return ("key", Palette.violet)
        case .error: return ("exclamationmark.circle", Palette.danger)
        case .limit: return ("gauge.with.dots.needle.33percent", Palette.priority)
        case .done: return ("checkmark.circle", Palette.inkFaint)
        case .later: return ("clock", Palette.inkMuted)
        case .workflow: return ("arrow.triangle.2.circlepath", Palette.inkMuted)
        case .archived: return ("archivebox", Palette.inkMuted)
        case .working, .idle: return ("circle", Palette.inkFaint)
        }
    }
}

/// The in-app heads-up for a priority task's new card (amber edge, ⚡, title and its question) with Open and Later;
/// Later only puts the banner away, the task stays in Needs you.
struct PriorityHeadsUp: View {
    let task: TaskItem
    let open: () -> Void
    let later: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "bolt.fill").font(.subheadline.weight(.bold)).foregroundStyle(Palette.priority)
                    .frame(width: 26, height: 26).background(Palette.prioritySoft, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(IssueKey.split(task.title).title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                    Text(line).font(.footnote).foregroundStyle(Palette.inkMuted).lineLimit(2)
                }
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(action: later) {
                    Text(tr("Later")).font(.subheadline.weight(.medium)).foregroundStyle(Palette.inkMuted)
                        .padding(.horizontal, 14).frame(height: 32)
                        .background(Palette.surfaceStrong, in: Capsule())
                }
                Button(action: open) {
                    Text(tr("Open")).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.onInk)
                        .padding(.horizontal, 16).frame(height: 32)
                        .background(Palette.ink, in: Capsule())
                }
            }
            .buttonStyle(PressableStyle())
        }
        .padding(.leading, 16).padding(.trailing, 12).padding(.vertical, 12)
        .background(Palette.surface)
        .overlay(alignment: .leading) { Palette.priority.frame(width: 4) }
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.priority.opacity(0.35), lineWidth: 1))
        .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
        .frame(maxWidth: 560)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("Priority: {title}. {line}", ["title": task.title, "line": line]))
    }

    /// The card's question or summary, else what the list says it waits for.
    private var line: String {
        if let p = task.preview, !p.isEmpty { return p }
        return task.pendingLabel ?? tr("Needs you")
    }
}

/// How long a priority with an end still lasts ("42 min"), in amber; it counts down by the minute and is gone at the end.
struct PriorityLeft: View {
    let task: TaskItem
    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { ctx in
            if let left = task.priorityLeft(now: ctx.date.timeIntervalSince1970 * 1000) {
                Text(left).font(.footnote.weight(.semibold).monospacedDigit()).foregroundStyle(Palette.priority)
                    .lineLimit(1).fixedSize()
                    .accessibilityLabel(tr("Priority for {time}", ["time": left]))
            }
        }
    }
}

/// A loading row: the shape of a TaskRow (title, then badge, folder and time), with the chat's shimmer.
struct TaskRowSkeleton: View {
    let index: Int
    private static let titles: [CGFloat] = [0.72, 0.55, 0.84, 0.62, 0.78, 0.5]

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            GeometryReader { g in
                bar(width: g.size.width * Self.titles[index % Self.titles.count], height: 15)
            }
            .frame(height: 15)
            HStack(spacing: 8) {
                if index % 3 == 0 { bar(width: 54, height: 16, radius: 8) }
                bar(width: 70, height: 11)
                Spacer(minLength: 4)
                bar(width: 34, height: 11)
            }
        }
        .padding(.vertical, 3)
        .shimmer()
        .accessibilityElement()
        .accessibilityLabel(Text(tr("Loading tasks")))
    }

    private func bar(width: CGFloat, height: CGFloat, radius: CGFloat = 5) -> some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Palette.surfaceStrong).frame(width: width, height: height)
    }
}

/// Status of a task: black for a question, red for errors, quiet grey for the rest.
struct Badge: View {
    let text: String
    let kind: String
    var body: some View {
        let strong = kind == "ask"
        let bad = kind == "error" || kind == "limit"
        Text(text).font(.caption.weight(.semibold))
            .lineLimit(1).fixedSize() // never wraps letter by letter ("Nee-ds you") on a narrow row
            .padding(.horizontal, 7).padding(.vertical, 2.5)
            .background(strong ? Palette.ink : bad ? Palette.dangerSoft : Palette.surfaceStrong, in: Capsule())
            .foregroundStyle(strong ? Palette.onInk : bad ? Palette.danger : Palette.inkMuted)
    }
}

/// The views as capsule chips, like the Mac app.
struct SectionChips: View {
    @Binding var section: Section4
    var sections: [Section4] = Section4.chips
    let label: (Section4) -> String
    /// A dot after the name: something in that view needs the person.
    var attention: (Section4) -> Bool = { _ in false }

    /// One row that scrolls sideways; the open view's chip scrolls into sight.
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) { chips }
                    .padding(.horizontal, 16).padding(.vertical, 2)
            }
            .onChange(of: section) { _, s in withAnimation(.snappy) { proxy.scrollTo(s, anchor: .center) } }
        }
    }

    @ViewBuilder private var chips: some View {
        ForEach(sections) { s in
            let on = s == section
            Button { if s != section { Haptics.selection() }; withAnimation(.snappy) { section = s } } label: {
                HStack(spacing: 6) {
                    Text(label(s))
                    if attention(s) {
                        Circle().fill(on ? Palette.onInk : Palette.ink).frame(width: 7, height: 7)
                            .accessibilityLabel(tr("needs you"))
                    }
                }
                .font(.subheadline.weight(.medium))
                    .padding(.horizontal, 12).frame(height: 32)
                    .background(on ? Palette.ink : Palette.surface, in: Capsule())
                    .overlay(Capsule().strokeBorder(on ? .clear : Palette.line, lineWidth: 1))
                    .foregroundStyle(on ? Palette.onInk : Palette.inkMuted)
                    .fixedSize()
            }
            .buttonStyle(PressableStyle())
            .id(s)
        }
    }
}

/// The note at the bottom of the list after a reminder ("Reminder set · back Wed 25 Nov, 19:38") with Undo.
struct FlashBar: View {
    let flash: Store.Flash
    let undo: () -> Void
    var next: () -> Void = {}
    /// The small pill in an open task's title line (one line, smaller type), instead of the list's bar.
    var compact = false
    var body: some View {
        HStack(spacing: compact ? 8 : 12) {
            Image(systemName: flash.icon).font(compact ? .caption2.weight(.bold) : .footnote)
            Text(flash.text).font(compact ? .footnote : .subheadline).lineLimit(compact ? 1 : 2)
            if flash.undo != nil {
                Divider().frame(height: compact ? 14 : 18).overlay(Color.white.opacity(0.3))
                Button(tr("Undo")) { undo() }.font((compact ? Font.footnote : .subheadline).weight(.semibold))
            }
            if flash.next != nil {
                Button { next() } label: {
                    HStack(spacing: 4) { Text(tr("Next##step")); Image(systemName: "arrow.right").font(.caption.weight(.bold)) }
                        .font((compact ? Font.footnote : .subheadline).weight(.semibold)).foregroundStyle(Color(red: 0.11, green: 0.1, blue: 0.09))
                        .padding(.horizontal, compact ? 9 : 12).padding(.vertical, compact ? 3 : 5).background(Capsule().fill(.white))
                }
                .buttonStyle(.plain).accessibilityLabel(tr("Next task that needs you"))
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, compact ? 12 : 16).padding(.vertical, compact ? 4 : 11)
        .background(Capsule().fill(Color(red: 0.11, green: 0.1, blue: 0.09)))
        .overlay(Capsule().strokeBorder(Color.white.opacity(0.14), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.2), radius: 10, y: 4)
        .accessibilityElement(children: .contain)
    }
}

/// One web page a tap away in the list's toolbar (Settings › Behavior › Quick link). It opens in Safari's in-app view, which keeps
/// its sign-ins (Cloudflare Access, Google) between openings, unlike a login in the server browser.
enum QuickLink {
    static let key = "quickLink"
    static let fallback = "" // none: no button until the person sets one
    static func url(_ s: String) -> URL? {
        let t = s.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, let u = URL(string: t.contains("://") ? t : "https://" + t), u.scheme == "https" || u.scheme == "http", u.host != nil else { return nil }
        return u
    }
}

struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let c = SFSafariViewController(url: url)
        c.dismissButtonStyle = .close
        return c
    }
    func updateUIViewController(_ vc: SFSafariViewController, context: Context) {}
}

/// One Bot in the list: face, name, status line (its metric, else its state), the state dot and the spend.
struct BotRow: View {
    let b: BotStats
    private var dot: DotTone { b.stuck != nil ? .bad : b.needsYou ? .info : b.working ? .ok : .muted }
    var body: some View {
        // The icon lines up with the name (first line), is never clipped and has no tile.
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            BotFaceView(face: b.bot.face, size: 20)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Dot(tone: dot)
                    Text(b.bot.name).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                }
                Text(b.isAssistant && b.stuck != nil ? b.stateText : b.bot.metric?.text ?? b.stateText).font(.footnote).foregroundStyle(Palette.inkMuted).lineLimit(1)
                Text(b.isAssistant ? tr("In WhatsApp") : "\(b.levelText) · \(b.spendText)").font(.caption).foregroundStyle(Palette.inkFaint).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The chat on one page has its own back button (TaskListView.rightPage), and a hidden system back button turns off
/// iOS's swipe from the left edge. This keeps that swipe wherever there is a page to go back to.
extension UINavigationController: @retroactive UIGestureRecognizerDelegate {
    override open func viewDidLoad() {
        super.viewDidLoad()
        interactivePopGestureRecognizer?.delegate = self
    }

    public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        gestureRecognizer == interactivePopGestureRecognizer ? viewControllers.count > 1 : true
    }
}

/// Lucide "bot", drawn in the 24-unit grid: marks a Bot's row, left of the run time.
struct RobotMark: View {
    var body: some View {
        Canvas { ctx, size in
            let k = min(size.width, size.height) / 24
            var p = Path()
            p.move(to: CGPoint(x: 12 * k, y: 8 * k)); p.addLine(to: CGPoint(x: 12 * k, y: 4 * k)); p.addLine(to: CGPoint(x: 8 * k, y: 4 * k))
            p.addRoundedRect(in: CGRect(x: 4 * k, y: 8 * k, width: 16 * k, height: 12 * k), cornerSize: CGSize(width: 2 * k, height: 2 * k))
            for (x1, y1, x2, y2) in [(2.0, 14.0, 4.0, 14.0), (20.0, 14.0, 22.0, 14.0), (15.0, 13.0, 15.0, 15.0), (9.0, 13.0, 9.0, 15.0)] {
                p.move(to: CGPoint(x: x1 * k, y: y1 * k)); p.addLine(to: CGPoint(x: x2 * k, y: y2 * k))
            }
            ctx.stroke(p, with: .color(Palette.violet), style: StrokeStyle(lineWidth: 2.2 * k, lineCap: .round, lineJoin: .round))
        }
        .frame(width: 16, height: 16)
        .accessibilityHidden(true)
    }
}

/// The views as a segmented control (Active · Later · Archive · Flows), as in iOS: the task list's and "Share to…"'s
/// (SharePicker.swift).
struct ViewChips: View {
    @EnvironmentObject var store: Store
    @Binding var section: Section4
    private var workingChip: Bool { store.me?.workingChip == true }

    var body: some View {
        Picker(tr("View"), selection: Haptics.ticking($section)) {
            ForEach(shownChips) { s in Text(label(s)).tag(s) }
        }
        .pickerStyle(.segmented)
        .controlSize(.large)
        .onChange(of: workingChip) { _, on in
            if !on && section == .working { section = .input }
            // The shots' `-demoSection working`: the setting loads after the launch.
            if on && UserDefaults.standard.string(forKey: "demoSection") == "working" { section = .working }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 6, trailing: 0))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    /// To-dos, Later and Workflows show only when they hold something (or are the open view).
    private func chipShown(_ s: Section4) -> Bool {
        if s == section { return true }
        switch s {
        case .todos: return !store.todoEntries.isEmpty
        case .reminders: return !store.reminders.isEmpty
        case .workflows: return !store.workflows.isEmpty
        default: return true
        }
    }

    /// The chip names (docs/cards.md: Active · To-dos · Later · Archive · Workflows). Active counts what needs me.
    private func label(_ s: Section4) -> String {
        let n: Int
        switch s {
        case .input: n = store.needsInput.count
        case .working: n = store.working.count
        case .todos: n = store.todoEntries.count
        case .reminders: n = store.reminders.count
        case .archived: return tr("Archive")
        case .workflows:
            n = store.workflows.count
        }
        let name = s == .input ? (workingChip ? tr("Needs you") : tr("Active")) : s == .reminders ? tr("Later") : s == .workflows ? tr("Flows") : tr(s.rawValue)
        // A segment has no room for a dot: a workflow that needs the person shows as "Flows ●".
        if attention(s) { return "\(name) ●" }
        return n > 0 ? "\(name) \(n)" : name
    }

    /// The chips in view order. A view that needs the person comes right after Needs you, so its dot is never
    /// off the screen in the one-row list.
    private var shownChips: [Section4] {
        let all = (workingChip ? Section4.splitChips : Section4.chips).filter { chipShown($0) }
        let urgent = all.filter { $0 != .input && attention($0) }
        guard !urgent.isEmpty else { return all }
        let rest = all.filter { !urgent.contains($0) }
        guard let first = rest.first, first == .input else { return urgent + rest }
        return [first] + urgent + Array(rest.dropFirst())
    }

    /// A dot on the chip: a workflow needs the person.
    private func attention(_ s: Section4) -> Bool {
        s == .workflows && store.workflows.contains(where: \.needsYou)
    }
}

/// Shared server: Mine (default) or Everyone's tasks (Store.shown), in the task list and in "Share to…".
struct WhoFilter: View {
    @EnvironmentObject var store: Store
    var body: some View {
        Picker(tr("Show"), selection: Haptics.ticking($store.who)) {
            ForEach(Store.Who.allCases, id: \.self) { Text(tr($0.rawValue)).tag($0) }
        }
        .pickerStyle(.segmented)
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}
