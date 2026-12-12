import AVKit
import SwiftUI
import UniformTypeIdentifiers

struct TaskDetailView: View {
    let taskId: String
    /// Closes this task and goes back to the list.
    var close: () -> Void = {}
    /// After a card is answered: the next task that waits for the person opens (else the list).
    var next: (() -> Void)? = nil
    /// Opens another task (Undo's or Next's task of the note after a decision).
    var openTask: (String) -> Void = { _ in }
    @EnvironmentObject var store: Store
    @State private var events: [ChatEvent]
    /// The chat from the Mac is in (until then the saved copy or the loading look shows).
    @State private var loaded = false
    /// The ETag of the chat the view has (the 2.5-second poll mostly gets a 304 with it).
    @State private var eventsEtag: String?
    /// The topic bar shows the whole title (else two lines).
    // `-demoTopicOpen 1` (debug builds): the topic bar opens whole, for the screenshots.
    @State private var topicOpen = Self.demoTopicOpen
    /// The globe in the toolbar: the server browser's live view, on the tab it has open.
    @State private var showBrowser = false
    /// The pages the agent opened in the preview (Previews.swift): the one page, or their list.
    @State private var showPreviews = false
    /// Two pages on screen (TaskListView): the previews open on the right page, next to this chat.
    @Environment(\.previewBeside) private var previewBeside
    /// The page the full-screen previews open at (its url; nil: the only page, or the list).
    @State private var previewStart: String?
    /// The newest preview this chat knows about (its time): a newer one is a page the agent just opened.
    @State private var seenPreviewAt: Double?
    /// The newest page opened on this phone (PreviewSeen, kept per task): a newer one waits in the "Open preview" row.
    @State private var previewOpenedAt: Double?
    /// A tapped link that is a file on the server and none of the task's previews: a short note says so.
    @State private var serverFileNote = false
    /// Two pages on screen (TaskListView): the browser opens on the right page, this chat moves to the left one.
    @Environment(\.browserBeside) private var browserBeside
    /// Sent replies that the chat from the Mac does not show yet: they show at once, marked "Sending…".
    @State private var outbox: [Outgoing] = []
    /// The reply box's text lives in a class the chat does not observe; only the reply box does (DraftObserving). As
    /// plain state every keystroke built the whole chat again, and typing lagged.
    @State private var draftBox: DraftBox
    private var draft: String {
        get { draftBox.text }
        nonmutating set { draftBox.text = newValue }
    }
    /// Reply to one earlier message (Quote.swift, like WhatsApp): the quote above the reply box until it is sent or
    /// removed, kept per task next to the draft.
    @State private var quote: QuoteDrafts.Saved?
    /// Bumped by a tap on a quote: the chat scrolls to that message.
    @State private var quoteJump: (id: String, n: Int)?
    @StateObject private var files = AttachmentDraft()
    @State private var sending = false
    @State private var error: String?
    @State private var poll: Timer?
    /// The app came back to the front: the chat loads at once and its poll starts again (#1322).
    @Environment(\.scenePhase) private var phase
    /// The chat could not load yet (no events from the server or the cache): an error with Try again instead of
    /// endless placeholders (#1322).
    @State private var loadError: String?
    @FocusState private var focused: Bool
    /// Files dragged over the chat (iPad): the drop target shows.
    @State private var dropTarget = false
    /// The open card folded to one line (CardFold): a card folded at once by a tap here (an Explain), and the card the
    /// person opened again with how many of their messages were after it then.
    @State private var cardFold: String?
    @State private var cardOpened: String?
    @State private var cardOpenedAt = 0
    /// Cards unfolded in the chat. The open card is the chat's last item (one scrolling pane, docs/cards.md §1): its
    /// height and where its top is in the visible chat; once it is out of sight, a line above the reply box leads back.
    @State private var unfolded: Set<String> = []
    /// Queued replies whose Send now was tapped: they show "Sending now…" at once, until the agent reads them.
    @State private var sendingNow: Set<String> = []
    /// Voice bubbles whose Cancel or Transcribe again was tapped and has not come back yet.
    @State private var voiceBusy: Set<String> = []
    @State private var viewHeight: CGFloat = 700
    @State private var insetHeight: CGFloat = 0
    @State private var dockHeight: CGFloat = 0
    /// Any part of the open card is in the visible chat (above the reply box). A Bool, not the card's position: the
    /// position changed on every frame of a scroll and redrew the whole chat each frame (the chat stuttered).
    @State private var cardInSight = true
    /// Bumped by the line above the reply box: the chat scrolls to the card's top.
    @State private var cardJump = 0
    /// While earlier messages load: the row that was at the top, so the chat stays on it.
    @State private var earlierAnchor: String?
    /// Earlier pages load only after the chat first scrolled to its newest part (not while it lays out at the top).
    @State private var pagingReady = false
    @State private var spinnerNear = false
    @State private var showRemindPicker = false
    /// The ⋯ menu's Model… (ModelPicker) and Rename (an alert with the title), as Android's chat menu.
    @State private var showModels = false
    @State private var renaming = false
    @State private var newTitle = ""
    /// A decision moved the screen on to the next task (a late error then shows as an alert there).
    @State private var moved = false
    /// The limit row's account switch (pending "limit").
    @State private var showAccounts = false
    /// A Bot's page (BotSheet.swift): a tap on its stat tiles.
    @State private var showBot = false
    /// The bug report sheet (BugReport.swift): from the menu (…), or an offer card's "See it first".
    @State private var bugReport: BugReportRequest?
    // Held, not observed: their changes (mic level, finger, live text) must not redraw the chat. The composer row
    // observes them through VoiceObserving, the mic and the recording bar observe the fast parts themselves.
    @State private var dictation = Dictation()
    @State private var voice = VoiceNote()
    /// Voice messages on their way (and unsent ones with Retry): they show in the chat like the outbox.
    @ObservedObject private var voiceOutbox = VoiceOutbox.shared
    /// Dictated texts still being written down (DictationJobs): they survive leaving the task.
    @ObservedObject private var dictationJobs = DictationJobs.shared

    init(taskId: String, close: @escaping () -> Void = {}, next: (() -> Void)? = nil, openTask: @escaping (String) -> Void = { _ in }) {
        self.taskId = taskId
        self.close = close
        self.next = next
        self.openTask = openTask
        _events = State(initialValue: ChatCache.get(taskId) ?? [])
        _draftBox = State(initialValue: DraftBox(taskId: taskId))
        _quote = State(initialValue: QuoteDrafts.get(taskId))
    }

    private struct Outgoing: Identifiable {
        let event: ChatEvent
        /// Replies from the person in the chat when this one was sent; one more means the Mac has it.
        let before: Int
        var accepted = false
        var id: String { event.id }
    }

    private var task: TaskItem? { store.task(taskId) }
    /// This task's voice messages that the chat from Taskdesk does not show yet.
    private var myVoice: [VoiceOutbox.Item] {
        let shown = Set(events.compactMap { $0.voice?.id })
        return voiceOutbox.items(for: taskId).filter { $0.voiceId.map { !shown.contains($0) } ?? true }
    }

    /// Cards the person replied to on this iPhone: they leave the dock at once, before the Mac confirms, so the sent reply shows below them.
    @State private var repliedCards: Set<String> = []
    private var openAsks: [ChatEvent] { let v = voiceAnswered; return events.filter { $0.kind == "ask" && $0.answered != true && !repliedCards.contains($0.id) && !v.contains($0.id) && shownToMe($0) } }
    /// A Bot takeover offer shows only to the person it is offered to (Takeover.shown); every other card to everyone.
    private func shownToMe(_ e: ChatEvent) -> Bool { e.proposal == nil || Takeover.shown(e.proposal, me: store.me?.person) }
    /// The open question cards a voice message on its way answers (web/dock.ts `voiceAnswered`): Taskdesk marks the card
    /// only when the transcript is ready, so until then it already counts as answered and moves into the chat above it.
    private var voiceAnswered: Set<String> {
        guard let last = events.lastIndex(where: { $0.kind == "user" && $0.explain != true && $0.by != "system" && $0.by != "orchestrator" && $0.voice?.state == "pending" }) else { return [] }
        return Set(events[..<last].filter { $0.kind == "ask" && $0.answered != true && $0.closed == nil && $0.proposal == nil }.map(\.id))
    }
    /// The agent is idle and no card is open: a small Archive under its last text, whatever the turn ended with (a
    /// reply, also one that asks something, a stop, an error, a card not on the screen), so the person can always end
    /// the task in one click; an open question card keeps the place to itself (web/dock.ts `replyArchiveOf`).
    private var replyArchive: Bool {
        guard own, !isWorking, task?.status == "input", openAsks.isEmpty, dockIds.isEmpty, outbox.isEmpty, myVoice.isEmpty else { return false }
        return events.last(where: { ["user", "ask", "done", "assistant"].contains($0.kind) })?.kind == "assistant"
    }

    // MARK: The dock (docs/cards.md §1)

    /// The open questions of the agent: not answered, not closed, not still with the orchestrator, no proposal.
    private var dockAsks: [ChatEvent] { openAsks.filter { $0.proposal == nil && $0.closed == nil && $0.deciding != true } }
    /// The focused tab: the one the person tapped, else the newest card.
    /// The one open question card: the server keeps one open (a new card replaces the older one); old data with
    /// several shows the newest, then the next after an answer.
    private var focusedAsk: ChatEvent? { dockAsks.last }
    /// An open merge, split, move or Mac card: the "Taskdesk suggests" bar.
    private var dockProposal: ChatEvent? { openAsks.last { $0.proposal != nil && $0.closed == nil && $0.deciding != true } }
    /// The open done card: the newest done card that no person message came after (other than a question only, mode
    /// "wait", an Explain, or a question the agent only answered: `asks`) and whose next step was not chosen
    /// (web/dock.ts `openDoneOf`).
    private var dockDone: ChatEvent? {
        guard let i = events.lastIndex(where: { $0.kind == "done" }) else { return nil }
        let d = events[i]
        guard d.chosen == nil, !repliedCards.contains(d.id) else { return nil }
        let after = events[(i + 1)...].contains { e in
            e.kind == "user" && (e.handover == true || (e.by != "system" && e.by != "orchestrator")) && e.explain != true && e.asks != true && e.mode != "wait"
        }
        return after ? nil : d
    }
    /// What the dock shows, in this order: questions, else a proposal, else the done card.
    private var dockIds: Set<String> {
        if !dockAsks.isEmpty { return Set(dockAsks.map(\.id) + [dockProposal?.id].compactMap { $0 }) }
        return Set([dockProposal?.id, dockDone?.id].compactMap { $0 })
    }
    /// A picked option or step never takes the reply box's text along: the text stays in the box until
    /// the person sends or deletes it. So the cards never read "X + note".
    private var hasNote: Bool { false }
    /// The focused card asks for a written answer: the reply box becomes its answer field.
    private var answerMode: Bool {
        guard let a = focusedAsk else { return false }
        return a.input != nil || ((a.options ?? []).allSatisfy(\.isRemind) && (a.commands ?? []).isEmpty && (a.browser ?? "").isEmpty)
    }

    /// What each answered question card was answered with: the next message of a person after it, read as the
    /// picked option(s) and the note, or as a written answer (web/dock.ts `cardAnswers`).
    private var askAnswers: [String: PastAnswer] {
        var out: [String: PastAnswer] = [:]
        var open: [ChatEvent] = []
        for e in events {
            if e.kind == "ask", e.answered == true, e.closed == nil, e.proposal == nil { open.append(e) }
            else if e.kind == "user", e.by != "system", e.by != "orchestrator", e.explain != true, !open.isEmpty {
                let t = Attachments.split(e.text ?? "").body
                // A side question the card stayed open for (stamped `asks`) answers no card: the pick after it does.
                var left: [ChatEvent] = []
                for a in open {
                    if e.asks == true, PastAnswer.sideQuestion(card: a, text: t) { left.append(a); continue }
                    out[a.id] = PastAnswer.read(eventId: e.id, options: a.options ?? [], text: t)
                }
                open = left
            }
        }
        return out
    }

    /// Messages that only picked an option of a card (with or without a note): the folded card shows them, so they
    /// are not shown a second time as a bubble. A written answer stays a message of its own.
    private var pickMessages: Set<String> {
        Set(askAnswers.values.filter { !$0.picked.isEmpty }.map(\.eventId) + doneAnswers.values.map(\.eventId))
    }

    /// The message that picked a past done card's next step(s), and the note with it (web/dock.ts `doneAnswers`).
    private var doneAnswers: [String: PastAnswer] {
        var out: [String: PastAnswer] = [:]
        var waiting: ChatEvent? = nil
        for e in events {
            if e.kind == "done" { waiting = (e.chosen != nil || !(e.chosenMany ?? []).isEmpty) ? e : nil; continue }
            guard let d = waiting, e.kind == "user", e.by != "system", e.by != "orchestrator", e.explain != true else { continue }
            waiting = nil
            let steps = d.nextSteps ?? []
            let idx = (d.chosenMany ?? []).isEmpty ? [d.chosen ?? -1] : (d.chosenMany ?? [])
            let here = idx.compactMap { steps[safe: $0] }.filter { $0.kind != "new" && $0.kind != "remind" }
            let t = Attachments.split(e.text ?? "").body.trimmingCharacters(in: .whitespacesAndNewlines)
            var note: String? = nil
            if (t.components(separatedBy: "\n").first ?? "").range(of: "picked several next steps at once", options: .caseInsensitive) != nil {
                note = t.components(separatedBy: "\n\n").dropFirst().joined(separator: "\n\n")
            } else if here.count == 1 {
                let r = ((here[0].reply ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? here[0].label : here[0].reply!).trimmingCharacters(in: .whitespacesAndNewlines)
                if t == r || t.hasPrefix(r + "\n\n") { note = String(t.dropFirst(r.count)) }
            }
            if let n = note {
                let clean = n.components(separatedBy: "\n\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("(Started as their own tasks") }
                    .joined(separator: "\n\n").trimmingCharacters(in: .whitespacesAndNewlines)
                out[d.id] = PastAnswer(eventId: e.id, text: t, picked: idx, note: clean)
            }
        }
        return out
    }

    /// The chat without the cards in the dock; tool calls in a row fold into one line.
    private var rows: [ChatRow] {
        let pinned = dockIds
        var out: [ChatRow] = []
        // A task just started: its prompt is the first message at once, before the server's chat has it.
        if let first = firstMessage { out.append(.event(first)) }
        // An answered card stays where it was while it was open (at the bottom): right above the message that
        // answered it, not up above the text the agent wrote after asking.
        let isReply = { (e: ChatEvent) in e.kind == "user" && e.by != "orchestrator" }
        var held: [ChatRow] = []
        let lastReply = events.lastIndex(where: isReply)
        let picks = pickMessages
        let byVoice = voiceAnswered
        for (i, e) in events.enumerated() {
            if isReply(e), !held.isEmpty { out += held; held = [] }
            if picks.contains(e.id), e.queued != true { continue }
            // The step list's own tool calls: the steps line above the reply box shows them (Steps.swift).
            if e.kind == "tool", Plan.tools.contains(e.name ?? "") { continue }
            guard !pinned.contains(e.id), !(e.kind == "user" && e.by == "system"), e.kind != "status" else { continue }
            // Someone else's Bot takeover offer: not even folded (the activity row says what happened).
            if e.kind == "ask", !shownToMe(e) { continue }
            if e.kind == "tool", case let .tools(list)? = out.last {
                out[out.count - 1] = .tools(list + [e])
            } else if e.kind == "ask", e.answered == true || repliedCards.contains(e.id) || byVoice.contains(e.id), (lastReply.map { $0 > i } ?? false) || !outbox.isEmpty || !myVoice.isEmpty {
                held.append(.event(e))
            } else {
                out.append(e.kind == "tool" ? .tools([e]) : .event(e))
            }
        }
        out += held
        for o in outbox { out.append(.event(o.event)) }
        for v in myVoice { out.append(.event(v.event)) }
        return out
    }

    /// Only the newest rows render; older ones come in pages.
    private static let pageSize = 60
    @State private var shown = TaskDetailView.pageSize
    private var hiddenRows: Int { max(0, rows.count - shown) }
    private var visibleRows: ArraySlice<ChatRow> { let r = rows; return r.suffix(shown) }

    /// Shared server: the owner of a teammate's task (nil for my own tasks).
    private var teammate: PersonItem? { task.flatMap { store.teammate($0) } }
    /// Owner-only actions (archive, remind, place) show only for my own tasks; reply, answer, next, stop and resume stay.
    /// The previews: beside the chat on two pages (that page, or the list), else full screen.
    private func openPreview(_ url: String?) {
        let list = task?.previews ?? []
        // The page that opens counts as seen (the newest when the list opens: it is on top there).
        let opened: TaskPreview? = url.flatMap { u in list.first(where: { $0.url == u }) } ?? list.first
        if let opened { markPreviewSeen(opened.at) }
        if let previewBeside { previewBeside(url) } else { previewStart = url; showPreviews = true }
    }

    private func markPreviewSeen(_ at: Double) {
        PreviewSeen.mark(taskId, at: at)
        withAnimation(.snappy) { previewOpenedAt = PreviewSeen.seen(taskId) }
    }

    /// The agent's newest page while it was not opened on this phone (#1413).
    private var unseenPreview: TaskPreview? {
        PreviewSeen.unseen(task?.previews ?? [], seen: previewOpenedAt, since: PreviewSeen.since)
    }

    /// A tapped link in the chat or on a card: a server path opens the task's preview of it, or says it is on the
    /// server (#1413); anything else as before (Settings › Behavior › Open links).
    private func openLink(_ url: URL) -> OpenURLAction.Result {
        switch PreviewTap.of(url.absoluteString, previews: task?.previews ?? []) {
        case let .open(p): openPreview(p.url); return .handled
        case .serverFile: serverFileNote = true; return .handled
        case .other: return LinkOpening.handle(url)
        }
    }

    private var own: Bool { store.canOwn(task) }

    /// Multiplayer: the name above a message someone else typed ("Alice").
    private func author(_ e: ChatEvent) -> String? {
        guard store.multiplayer, e.kind == "user", e.by == "person", let p = e.person, p != store.me?.person else { return nil }
        return store.personName(p)
    }

    /// Multiplayer: who answered each question card, when it was someone else ("Answered by Alice"): the next message a person typed.
    private var answeredBy: [String: String] {
        guard store.multiplayer else { return [:] }
        var out: [String: String] = [:]
        var open: [String] = []
        for e in events {
            if e.kind == "ask", e.answered == true { open.append(e.id) }
            else if e.kind == "user", e.by == "person", !open.isEmpty {
                if let p = e.person, p != store.me?.person, let n = store.personName(p) { for id in open { out[id] = n } }
                open = []
            }
        }
        return out
    }

    /// The agent's step list (Plan.swift), the same rules as the web's.
    private var steps: [PlanItem]? { Plan.of(events) }

    private var isWorking: Bool { task?.busy == true || task?.status == "working" || outbox.contains { $0.accepted } }
    private var showSkeleton: Bool { !loaded && events.isEmpty && firstMessage == nil && loadError == nil }

    /// The task's prompt as the first message while the server's chat has no message of the person yet (a task this
    /// phone or the Mac just started): the chat shows it at once instead of after the server's first answer.
    private var firstMessage: ChatEvent? {
        // A task started with a voice message: its bubble (VoiceOutbox) shows instead, with the typed part.
        guard let t = task, let p = t.prompt?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty, myVoice.isEmpty,
              Date().timeIntervalSince1970 * 1000 - (t.createdAt ?? 0) < 600_000, // only a task started minutes ago
              !events.contains(where: { $0.kind == "user" && $0.by != "orchestrator" && $0.by != "system" }) else { return nil }
        return ChatEvent(id: Self.localPrefix + "first-" + t.id, at: t.createdAt ?? t.updatedAt, kind: "user", text: p, by: "person", mode: "continue", person: t.owner)
    }

    var body: some View {
        // The height comes from a GeometryReader around everything: it is what the screen gives (below the navigation
        // bar, above the keyboard) and never what the content asks for. Measured on the view itself it grew with a
        // full dock taller than the screen, and the dock then grew with it: a card that could not scroll and a reply
        // box pushed off the screen.
        // The rows once per redraw (each pass goes over the whole chat), not once for each place that needs them.
        let allRows = rows
        GeometryReader { geo in
        ScrollViewReader { proxy in
            ScrollView {
                // A plain VStack: a LazyVStack with a bottom anchor drops rows and jumps while the keyboard or a card changes height.
                VStack(alignment: .leading, spacing: 14) {
                    Color.clear.frame(height: 0).id("top")
                    if showSkeleton { ChatSkeleton().transition(.opacity) }
                    if !loaded, events.isEmpty, firstMessage == nil, let loadError {
                        ChatLoadFailed(message: loadError) { Task { await load() } }
                    }
                    // Scrolled up to the oldest shown row: the next page loads by itself, and the chat stays where it was.
                    // (Where it really is on screen, not onAppear: in this plain VStack every row "appears" at once.)
                    if allRows.count > shown {
                        ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.vertical, 6)
                            .onGeometryChange(for: Bool.self, of: { $0.frame(in: .scrollView).maxY > -300 }) { near in
                                spinnerNear = near
                                loadEarlierIfNear()
                            }
                    }
                    let answers = answeredBy
                    let asked = askAnswers
                    let dones = doneAnswers
                    let picks = pickMessages
                    let limit = cardLimit
                    ForEach(allRows.suffix(shown)) { r in
                        switch r {
                        case let .event(e) where (e.kind == "ask" || e.kind == "done") && !e.id.hasPrefix(Self.localPrefix):
                            // Answered and closed cards (and older done cards) fold to one line.
                            FoldedCard(event: e, answer: e.kind == "done" ? dones[e.id] : asked[e.id], open: unfolded.contains(e.id), owner: teammate?.name, answeredBy: answers[e.id]) {
                                if unfolded.contains(e.id) { _ = unfolded.remove(e.id) } else { _ = unfolded.insert(e.id) }
                            }
                            .equatable()
                        case let .event(e) where e.id.hasPrefix(VoiceOutbox.prefix):
                            // A voice message on its way; one that finally failed offers Retry and Delete (its WAV is kept).
                            let item = voiceOutbox.item(event: e.id)
                            EventView(event: e, sending: item?.failed == nil, notSent: item?.failed,
                                      retry: item.map { it in { voiceOutbox.retry(it.id, store: store) } },
                                      discard: item.map { it in { withAnimation { voiceOutbox.discard(it.id) } } })
                            .equatable()
                        case let .event(e) where e.id.hasPrefix(Self.localPrefix):
                            // Same height as the sent message, so nothing moves when Taskdesk's copy replaces it.
                            EventView(event: e, sending: true).equatable()
                        case let .event(e): EventView(event: e, author: author(e), answeredBy: answers[e.id], owner: teammate?.name,
                                                      sendingNow: sendingNow.contains(e.id),
                                                      sendNow: e.queued == true ? { queuedAction("send-now", e) } : nil,
                                                      cancelQueued: e.queued == true ? { queuedAction("cancel-queued", e) } : nil,
                                                      voiceBusy: voiceBusy.contains(e.id),
                                                      voiceCancel: { voiceAction("voice-cancel", e) },
                                                      voiceRetry: { voiceAction("voice-retry", e) },
                                                      reply: quotable(e, picks: picks) ? { startQuote(e) } : nil,
                                                      showQuote: { q in showQuoted(q) })
                            .equatable()
                        case let .tools(list): ToolGroup(tools: list)
                        }
                    }
                    if isWorking { workingLine }
                    if let t = task, t.pending == "limit", t.status == "input" { limitRow(login: t.limitLogin == true, noModel: t.limitNoModel == true) }
                    if let t = task, !t.busy, t.status == "input", t.pending == "error" || t.pending == "stopped" { resumeLine(error: t.pending == "error") }
                    if dockIds.isEmpty, replyArchive { replyArchiveRow }
                    // The open card, at the end of the chat: it scrolls with the messages like any of them. Folded to one
                    // line once the person sent something while it stays open, so their message and the answer show.
                    if !dockIds.isEmpty, dockFolded, let id = openCardId {
                        DockLine(text: dockLineText, icon: "chevron.up") {
                            cardFold = nil; cardOpened = id; cardOpenedAt = sentAfterCard
                            cardJump += 1
                        }
                        .accessibilityHint(tr("Shows the whole card"))
                        .id("card")
                        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { dockHeight = $0 }
                        .onGeometryChange(for: Bool.self, of: { $0.frame(in: .scrollView).minY < limit }) { cardInSight = $0 }
                    } else if !dockIds.isEmpty {
                        dockContent
                            .disabled(store.offline)
                            .opacity(store.offline ? 0.55 : 1)
                            .id("card")
                            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { dockHeight = $0 }
                            .onGeometryChange(for: Bool.self, of: { $0.frame(in: .scrollView).minY < limit }) { cardInSight = $0 }
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
                // A wide screen (iPad, the chat full width): the chat keeps a readable line length in the middle.
                .frame(maxWidth: Readable.width).frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom) // opens at the newest message, no visible scroll
            .background(Palette.bg)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: isWorking) { _, _ in withAnimation { scrollToNewest(proxy) } }
            .onChange(of: allRows.count) { old, _ in
                if old == 0 { scrollToNewest(proxy) } else { withAnimation { scrollToNewest(proxy) } }
            }
            // A new card: the chat shows it (its top when it is taller than the screen).
            .onChange(of: dockIds) { was, now in
                guard !now.isEmpty, was != now else { return }
                DispatchQueue.main.async { withAnimation { scrollToNewest(proxy) } }
            }
            .onChange(of: shown) { _, _ in
                guard let a = earlierAnchor else { return }
                DispatchQueue.main.async {
                    proxy.scrollTo(a, anchor: .top)
                    // Let the scroll settle before the next page may load (the spinner is off screen again).
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { earlierAnchor = nil; loadEarlierIfNear() }
                }
            }
            .onChange(of: cardJump) { _, _ in withAnimation(.snappy) { proxy.scrollTo("card", anchor: .top) } }
            // A tap on a quote: the quoted message in the middle of the screen (an older page loads first).
            .onChange(of: quoteJump?.n) { _, _ in
                guard let id = quoteJump?.id else { return }
                if let i = rows.firstIndex(where: { $0.id == id }), rows.count - i > shown { shown = rows.count - i + 5 }
                DispatchQueue.main.async { withAnimation(.snappy) { proxy.scrollTo(id, anchor: .center) } }
            }
            .task(id: loaded) {
                guard loaded else { return }
                try? await Task.sleep(for: .milliseconds(150))
                scrollToNewest(proxy)
                try? await Task.sleep(for: .milliseconds(300))
                pagingReady = true
                loadEarlierIfNear()
                #if DEBUG
                // `-demoScrollTop 1`: the chat scrolled to its start (the line back to the card shows).
                if UserDefaults.standard.bool(forKey: "demoScrollTop") { try? await Task.sleep(for: .milliseconds(400)); proxy.scrollTo("top", anchor: .top) }
                // `-demoQuote <event id>`: that message quoted above the reply box (no keyboard), for the screenshots.
                if let q = UserDefaults.standard.string(forKey: "demoQuote"), let e = events.first(where: { $0.id == q }) { startQuote(e, focus: false) }
                #endif
            }
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 6) {
                if store.offline { OfflineNote().padding(.horizontal, 12).padding(.top, 6) }
                // The agent's newest page, until it is opened here (#1413).
                if let p = unseenPreview {
                    PreviewPending(preview: p) { openPreview(p.url) }
                        .padding(.horizontal, 12).padding(.top, 6)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
                // Offline: view only. The cards and the reply box show, but nothing can be picked or sent.
                Group {
                    dockArea
                    // The agent's steps (Claude Code's own list), from two on, while one is open.
                    // Only while the agent works, like the web (web/Chat.tsx): an idle task has no step in progress to show.
                    if isWorking, let s = steps, Plan.shows(s) { StepStrip(plan: s).padding(.horizontal, 12) }
                    composer
                }
                .disabled(store.offline)
                .opacity(store.offline ? 0.55 : 1)
            }
            // The same width as the chat above it.
            .frame(maxWidth: Readable.width).frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { insetHeight = $0 }
            .animation(.snappy, value: cardInSight)
            // Solid from the top of the dock down past the home indicator: no chat text shows between the cards,
            // the reply box and the screen's edge while the chat scrolls behind them.
            .background {
                Palette.bg.ignoresSafeArea(edges: .bottom)
                    .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 0.5) }
            }
        }
        // The task's whole topic under the top bar (the bar itself has no room next to its buttons): one line, a tap
        // shows all of it.
        // iPad: files and pictures dragged in from another app (Files, Photos, Safari) attach to the reply, as a paste does.
        .onDrop(of: [.image, .data], isTargeted: $dropTarget) { providers in
            guard !store.offline, voice.phase == .idle else { return false }
            files.addPasted(providers, api: store.api)
            return true
        }
        .overlay {
            if dropTarget {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Palette.ink.opacity(0.5), style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                    .padding(8).allowsHitTesting(false)
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                topicBar
                    // The note after a decision ("Sent · nothing else needs you", Undo, Next) as a small pill in the title
                    // line for 3 s: it covers no button of the top bar and no option of a card. A swipe or a tap on it
                    // puts it away at once.
                    .overlay {
                        if let f = store.flash {
                            FlashBar(flash: f, undo: {
                                store.flash = nil
                                f.undo?()
                                if let id = f.reopen, id != taskId { openTask(id) }
                            }, next: {
                                store.flash = nil
                                if let id = f.next { openTask(id) }
                            }, compact: true)
                            .padding(.horizontal, 12).padding(.bottom, 3)
                            .gesture(DragGesture(minimumDistance: 8).onEnded { _ in store.flash = nil })
                            .onTapGesture { store.flash = nil }
                            .transition(.opacity.combined(with: .scale(scale: 0.95)))
                            .task(id: f.id) {
                                try? await Task.sleep(for: .seconds(3))
                                if store.flash?.id == f.id { store.flash = nil }
                            }
                        }
                    }
                    .animation(.snappy, value: store.flash)
            }
        }
        // The visible chat: this height less the reply box (the keyboard makes it smaller).
        .onChange(of: geo.size.height, initial: true) { _, h in viewHeight = h }
        }
        .navigationTitle(task?.title ?? tr("Task"))
        .navigationBarTitleDisplayMode(.inline)
        // The topic bar's background covers the bar's area; no second material of the bar's own on top.
        .toolbarBackground(.hidden, for: .navigationBar)
        // The title shows whole in the topic bar below; the bar's own title would only show a few letters. Removed,
        // not covered by an empty title item: the iPhone Duo's side strip has no place for such an item, and the
        // system left it at the bottom of the screen as an empty glass circle (scripts/duo-poses.sh).
        .modifier(NoBarTitle())
        .toolbar {
            // iOS 17: an empty title item instead (no `.toolbar(removing: .title)` there; no Duo either).
            if #unavailable(iOS 18) {
                ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
            }
            // Later and Archive: small buttons in the top bar (the bottom holds only the reply box and the mic).
            if own, let t = task {
                ToolbarItem(placement: .topBarTrailing) { laterButton(t) }
                ToolbarItem(placement: .topBarTrailing) {
                    // ⌃⌘A on a keyboard, as Archive in Mail.
                    if t.status == "archived" {
                        Button { Task { await store.run(taskId, "unarchive") } } label: { Label(tr("Unarchive"), systemImage: "tray.and.arrow.up") }
                            .keyboardShortcut("a", modifiers: [.control, .command])
                    } else {
                        Button { archive() } label: { Label(ArchiveWord.shown(t.archiveLabel), systemImage: "archivebox") }
                            .keyboardShortcut("a", modifiers: [.control, .command])
                    }
                }
            }
            // The pages the agent opened in the preview: their button is in the topic line below (`PreviewButton`),
            // always in sight; this bar folds its buttons into ⋯ where it has no room (#1413).
            if store.hasBrowser {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { if let browserBeside { browserBeside(nil) } else { showBrowser = true } } label: { Label(tr("Server browser"), systemImage: "globe") }
                }
            }
            // The ⋯ menu is the system's own overflow (secondaryAction), not a Menu of ours: where the bar has no room
            // (the closed Duo's side strip) the other buttons join that same menu, so each action stays one tap away
            // instead of sitting in a nested, folded "⋯" row.
            ToolbarItemGroup(placement: .secondaryAction) { menuItems }
        }
        .sheet(isPresented: $showAccounts) { AccountSwitchView(login: task?.limitLogin == true) }
        .sheet(isPresented: $showBot) { BotSheet(taskId: taskId).environmentObject(store) }
        #if DEBUG
        // Simulator shots: `-demoBotSheet 1` opens the Bot's page.
        .task { if UserDefaults.standard.bool(forKey: "demoBotSheet") { try? await Task.sleep(for: .seconds(1)); showBot = true } }
        #endif
        .sheet(item: $bugReport, onDismiss: { Task { await load() } }) { r in BugReportSheet(request: r).environmentObject(store) }
        .sheet(isPresented: $showModels) {
            if let t = task, let api = store.api {
                ModelPicker(task: t, api: api) { provider, model in
                    showModels = false
                    setModel(provider, model)
                }
            }
        }
        .alert(tr("Rename"), isPresented: $renaming) {
            TextField(tr("Title"), text: $newTitle)
            Button(tr("Cancel"), role: .cancel) {}
            Button(tr("Rename")) { rename(newTitle) }
        }
        // "Remind at…": any day and time.
        .sheet(isPresented: $showRemindPicker) {
            RemindPicker { date in setReminder(date.timeIntervalSince1970 * 1000) }
                .presentationDetents([.large])
        }
        // A card that asks for a written answer: the reply box is its field (its placeholder says so). No keyboard by
        // itself: on a phone it would cover the dock and the options.
        // Leaving the task stops the pending "Up next" (it would open another task later).
        // A page the agent opens while this chat is open (`ui` open_artifact): beside the chat on two pages, as the
        // desktop app opens its pane; on one page the "Open preview" row at the bottom offers it until it is opened
        // (PreviewSeen, #1413).
        .onChange(of: taskId, initial: true) { _, id in previewOpenedAt = PreviewSeen.seen(id) }
        .onChange(of: task?.previews?.first?.at, initial: true) { _, at in
            guard let t = task else { return }
            let newest = at ?? 0
            guard let seen = seenPreviewAt else { seenPreviewAt = newest; return }
            guard newest > seen, let p = t.previews?.first else { return }
            seenPreviewAt = newest
            if let previewBeside { markPreviewSeen(p.at); previewBeside(p.url) }
        }
        .fullScreenCover(isPresented: $showPreviews) { PreviewsSheet(previews: task?.previews ?? [], api: store.api, start: previewStart) }
        // Links in the chat and on the cards: a path on the server opens its preview or says why it cannot (#1413).
        .environment(\.openURL, OpenURLAction { openLink($0) })
        .alert(tr("This file is on the server; ask the agent to open it in the preview."), isPresented: $serverFileNote) {
            Button(tr("OK"), role: .cancel) {}
        }
        .fullScreenCover(isPresented: $showBrowser) { if let api = store.api { LiveBrowserView(api: api, url: nil) } }
        .task { await load(); await store.loadPlaces(); if loaded, let t = task, store.isUnread(t) { await store.markSeen(t, unread: false) } }
        #if DEBUG
        // Screenshots: `-demoPreviews 1` opens the task's previews once they are in (`-demoPreviewPage <n>` one of them).
        .task {
            guard UserDefaults.standard.bool(forKey: "demoPreviews") else { return }
            var tries = 0
            while (task?.previews ?? []).isEmpty, tries < 40 { try? await Task.sleep(for: .milliseconds(250)); tries += 1 }
            if let p = task?.previews, !p.isEmpty {
                let n = Int(UserDefaults.standard.string(forKey: "demoPreviewPage") ?? "")
                openPreview(n.flatMap { p.indices.contains($0) ? p[$0].url : nil })
            }
        }
        #endif
        .onAppear {
            startPoll()
            #if DEBUG
            // Simulator walkthroughs: `-demoDraft <text>` fills the reply box, `-demoAttach <paths>` attaches files, `-demoSend 1` sends it after 2 s, `-demoDictation recording` shows that state.
            let d = UserDefaults.standard
            if let t = d.string(forKey: "demoDraft") { draft = t }
            // `-demoAttach "/path/a.png,/path/b.pdf"`: attaches these files (uploads them) as the paperclip would.
            if let list = d.string(forKey: "demoAttach"), files.isEmpty { files.addFiles(list.split(separator: ",").map { URL(fileURLWithPath: String($0)) }, api: store.api) }
            if let t = d.string(forKey: "demoType") { // types the text letter by letter with the keyboard open, then sends with `-demoSend 1`
                focused = true
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    for c in t { draft.append(c); try? await Task.sleep(for: .milliseconds(90)) }
                    if d.bool(forKey: "demoSend") { try? await Task.sleep(for: .seconds(0.6)); await sendDraft() }
                }
            } else if d.bool(forKey: "demoSend"), !Self.demoSent {
                // Once per launch: the task that opens next ("Up next") must not send the same text.
                Self.demoSent = true
                Task { try? await Task.sleep(for: .seconds(2)); await sendDraft() }
            }
            if d.string(forKey: "demoDictation") == "recording" { dictation.state = .recording; dictation.level = 0.6 }
            // `-demoVoice locked`: the recording state for screenshots (no microphone in the simulator).
            if let v = d.string(forKey: "demoVoice") {
                if v == "hint" { voice.showHint(for: 60) } else {
                    voice.begin()
                    voice.started = Date().addingTimeInterval(-7)
                    for i in 0 ..< 120 {
                        let x = Double(i)
                        let a: Double = abs(sin(x * 0.37))
                        let b: Double = 0.5 + 0.5 * abs(cos(x * 0.11))
                        voice.push(Float(0.15 + 0.7 * a * b))
                    }
                    dictation.state = .recording
                    dictation.level = 0.5
                    switch v {
                    case "cancel": voice.drag = CGSize(width: -70, height: 0)
                    case "lock": voice.drag = CGSize(width: 0, height: -45)
                    case "locked": voice.phase = .locked
                    default: break
                    }
                }
            }
            if d.bool(forKey: "demoArchive"), !Self.demoArchived {
                Self.demoArchived = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { archive() }
            }
            if let f = d.string(forKey: "demoDictateUI") {
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    try? await dictation.playDemo(f)
                    if d.bool(forKey: "demoSendWhileLive") {
                        Dictation.demoLog("demo send while live, box: \(draft)")
                        await sendDraft()
                    } else if let t = await dictation.finish(api: store.api) { draft = t }
                }
            }
            #endif
        }
        .onDisappear { poll?.invalidate(); poll = nil; DictationJobs.shared.hide(taskId) }
        // A dictated text that is ready goes into the box while it shows (else into the saved draft, DictationJobs).
        .onAppear { DictationJobs.shared.show(taskId) { said in draft = LiveSpeech.join(draft, said) } }
        // Back in front (from the background or another app): the poll may have stopped or hung on the old network,
        // so it starts again and the chat loads at once (#1322).
        .onChange(of: phase) { _, p in
            guard p == .active else { return }
            startPoll()
            Task { @MainActor in await load() }
        }
        // The phone changed networks: load the chat at once and again while the new path forms (MeshNet.changed).
        .onReceive(NotificationCenter.default.publisher(for: MeshNet.changed)) { _ in
            startPoll()
            Task { @MainActor in
                for wait in [0.3, 1, 1.5, 2, 3] {
                    try? await Task.sleep(for: .seconds(wait))
                    await load()
                    if error == nil { return }
                }
            }
        }
        .onChange(of: quote) { _, q in QuoteDrafts.set(taskId, q) }
        // Shared into this task ("Share to…", SharePicker.swift): the files attached, the text in the box, ready for my message.
        .onChange(of: store.sharedInto, initial: true) { _, s in takeShared(s) }
    }

    private func takeShared(_ s: Store.SharedInto?) {
        guard let s, s.task == taskId else { return }
        store.sharedInto = nil
        if !s.draft.text.isEmpty { draft = draft.isEmpty ? s.draft.text : draft + "\n\n" + s.draft.text }
        if !s.draft.files.isEmpty {
            files.addFiles(s.draft.files, api: store.api)
            for f in s.draft.files { try? FileManager.default.removeItem(at: f) }
        }
        focused = true
    }

    // MARK: Reply to one message (Quote.swift)

    /// The messages a reply can quote: the agent's and the people's as the chat shows them (no picks, no system lines,
    /// no reply that is still on its way).
    private func quotable(_ e: ChatEvent, picks: Set<String>) -> Bool {
        guard !e.id.hasPrefix(Self.localPrefix), !e.id.hasPrefix(VoiceOutbox.prefix) else { return false }
        guard e.kind == "assistant" || (e.kind == "user" && e.by != "system" && e.by != "orchestrator" && !picks.contains(e.id)) else { return false }
        return !Quotes.excerpt(e.text ?? "").isEmpty
    }

    /// Reply (a message's menu): the quote goes above the reply box, and the box gets the keyboard.
    private func startQuote(_ e: ChatEvent, focus: Bool = true) {
        let who = Quotes.who(kind: e.kind, by: e.by, person: e.person, me: store.me?.person) { store.personName($0) ?? $0 }
        withAnimation(.snappy) { quote = .init(quote: Quote(who: who, excerpt: Quotes.excerpt(e.text ?? "")), eventId: e.id) }
        if focus { focused = true }
    }

    /// A tap on a quote: the chat scrolls to that message (by id, else the newest message with that excerpt).
    private func showQuoted(_ q: Quote, id: String? = nil) {
        let target = id.flatMap { i in events.contains { $0.id == i } ? i : nil } ?? Quotes.source(events.filter { $0.kind == "user" || $0.kind == "assistant" }, q)?.id
        guard let target else { return }
        quoteJump = (target, (quoteJump?.n ?? 0) + 1)
    }

    // MARK: Views

    /// The Working line with what the agent does right now (Task.now) and Stop.
    private var workingLine: some View {
        HStack(spacing: 8) {
            WorkWave().frame(height: 16)
            let busy = task?.busy == true || outbox.contains { $0.accepted }
            if let wait = task?.placeWait, task?.busy != true {
                // Waiting for room (server/placement.ts): the web's chip and its Start now.
                Text(wait.reason.isEmpty ? tr("Waiting for room") : tr("Waiting for room: {reason}", ["reason": wait.reason])).font(.footnote).foregroundStyle(Palette.inkMuted).lineLimit(2)
            } else if busy, let now = task?.now {
                Text(now.text).font(.footnote).foregroundStyle(Palette.inkMuted).lineLimit(1)
                if let step = now.stepText { Text("· \(step)").font(.caption).foregroundStyle(Palette.inkFaint).fixedSize() }
            } else {
                // Between turns: a message no turn has picked up yet (a new task) is a turn starting; after the
                // agent's own text it is the orchestrator deciding (web Chat.tsx `turnStarting`).
                let starting = events.last(where: { ["user", "assistant", "ask", "done", "tool"].contains($0.kind) }).map { $0.kind == "user" } ?? true
                Text(busy ? tr("Working…") : starting ? tr("Starting…") : tr("Waiting for the orchestrator…")).font(.footnote).foregroundStyle(Palette.inkMuted)
            }
            Spacer(minLength: 6)
            if task?.placeWait != nil, task?.busy != true {
                Button { Task { await store.run(taskId, "start-now") } } label: {
                    Label(tr("Start now"), systemImage: "play.fill").font(.caption.weight(.semibold))
                        .padding(.horizontal, 10).frame(height: 26)
                        .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 1))
                        .foregroundStyle(Palette.ink)
                }
                .buttonStyle(PressStyle())
                .accessibilityHint(tr("Starts the task on the server now"))
            } else if task?.busy == true {
                Button { Task { await store.run(taskId, "stop") } } label: {
                    Label(tr("Stop"), systemImage: "stop.fill").font(.caption.weight(.semibold))
                        .padding(.horizontal, 10).frame(height: 26)
                        .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 1))
                        .foregroundStyle(Palette.ink)
                }
                .buttonStyle(PressStyle())
                .accessibilityHint(tr("Stops the agent"))
            }
        }
    }

    /// The agent stopped (the person's Stop, or an error it could not get past after its own tries): Resume lets it go
    /// on where it was (POST /api/tasks/:id/resume), the web's "The agent stopped · Resume X" line.
    private func resumeLine(error: Bool) -> some View {
        HStack(spacing: 8) {
            Text(error ? tr("The agent stopped after an error") : tr("The agent stopped")).font(.footnote).foregroundStyle(Palette.inkMuted)
            Spacer(minLength: 6)
            Button { Task { await store.run(taskId, "resume") } } label: {
                Label(tr("Resume"), systemImage: "play.fill").font(.caption.weight(.semibold))
                    .padding(.horizontal, 10).frame(height: 26)
                    .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 1))
                    .foregroundStyle(Palette.ink)
            }
            .buttonStyle(PressStyle())
            .accessibilityHint(tr("Lets the agent go on where it stopped"))
        }
    }

    /// The task waits for a usage limit or an expired Claude login: the same row as the web's, with the account switch.
    private func limitRow(login: Bool, noModel: Bool = false) -> some View {
        Notice(tone: .danger) { VStack(alignment: .leading, spacing: 10) {
            Label(noModel ? tr("No AI model is connected yet. Connect one (a Claude account, Codex, OpenRouter or a local model), then reply to go on.")
                  : login ? tr("The Claude login expired. Sign in again (or switch the account), then reply to go on.")
                        : tr("The Claude account hit its usage limit. Switch the account and the task goes on."),
                  systemImage: login ? "person.crop.circle.badge.exclamationmark" : "gauge.with.dots.needle.100percent")
                .font(.footnote).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
            Button { showAccounts = true } label: {
                Text(noModel ? tr("Connect a model") : login ? tr("Sign in again") : tr("Switch account")).font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 14).frame(height: 34)
                    .background(Palette.ink, in: Capsule())
                    .foregroundStyle(Palette.onInk)
            }
            .buttonStyle(PressStyle())
        } }
    }

    /// The small Archive under a plain reply: quiet, not a card.
    private var replyArchiveRow: some View {
        Button { archive() } label: {
            Label(ArchiveWord.shown(task?.archiveLabel ?? "Archive"), systemImage: "archivebox").font(.footnote.weight(.medium))
                .padding(.horizontal, 12).frame(height: 30)
                .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 1))
                .foregroundStyle(Palette.inkMuted)
        }
        .buttonStyle(PressStyle())
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Between the chat and the reply box: the line back to the open card while the card is out of sight (scrolled
    /// up into the chat).
    @ViewBuilder private var dockArea: some View {
        // An approval this task waits for (Face ID): its own card with the button that starts it.
        ApprovalsCard(taskId: taskId).padding(.horizontal, 12)
        if !dockIds.isEmpty, !cardInSight {
            DockLine(text: dockLineText) { cardJump += 1 }
                .padding(.horizontal, 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    /// The next page of earlier rows, when the oldest shown row is (nearly) on screen and no page is loading.
    private func loadEarlierIfNear() {
        guard spinnerNear, pagingReady, earlierAnchor == nil, hiddenRows > 0 else { return }
        earlierAnchor = visibleRows.first?.id
        shown += Self.pageSize
    }

    /// Where the visible chat ends (above the reply box): the card is in sight while its top is above it.
    private var cardLimit: CGFloat { viewHeight - insetHeight - 4 }

    /// The newest part of the chat: the card's top when the card is taller than the visible chat, else the end.
    private func scrollToNewest(_ proxy: ScrollViewProxy) {
        if !dockIds.isEmpty, dockHeight > viewHeight - insetHeight - 24 {
            proxy.scrollTo("card", anchor: .top)
        } else {
            proxy.scrollTo("bottom", anchor: .bottom)
        }
    }

    /// The open card (the one dockContent draws).
    private var openCardId: String? { focusedAsk?.id ?? dockProposal?.id ?? dockDone?.id }
    private var sentAfterCard: Int { openCardId.map { CardFold.sentAfter(events, card: $0) } ?? 0 }
    /// The open card shows as its folded line (CardFold, web/dock.ts cardFolded).
    private var dockFolded: Bool {
        guard let id = openCardId else { return false }
        return CardFold.folded(card: id, sent: sentAfterCard, fold: cardFold, opened: cardOpened.map { (id: $0, n: cardOpenedAt) })
    }

    /// What the line back to the card says.
    private var dockLineText: String {
        if let a = focusedAsk { return a.question ?? tr("Needs you") }
        if let p = dockProposal { return tr("Taskdesk suggests") + " · " + (p.question ?? "") }
        if let d = dockDone { return tr("Done") + " · " + (d.summary ?? "").replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "") }
        return tr("Needs you")
    }

    @ViewBuilder private var dockContent: some View {
        if let a = focusedAsk {
            DockAskCard(event: a, owner: teammate?.name, note: hasNote,
                        pick: { i in pickOption(a, i) }, pickMany: { idx in pickOptions(a, idx) },
                        explain: { i in explain(a.id, i) },
                        remindOption: own ? { i in remindFrom(["askId": a.id, "option": i], at: a.options?[safe: i]?.at) } : nil,
                        run: { i in try await runCommand(a, i) },
                        answer: { text in if send(text, askId: a.id, note: nil) { decided(tr("Sent")) } })
                .id(a.id)
        } else if let p = dockProposal {
            SuggestBar(event: p) { i in pickProposal(p, i) }
        } else if let d = dockDone {
            DockDoneCard(event: d, canArchive: own && task?.status != "archived", archiveLabel: task?.archiveLabel ?? "Archive", note: hasNote,
                         archive: { archive() }, next: { i in pickNext(i, d) }, nextMany: { idx in pickNextMany(idx, d) },
                         tick: { i, done in tickTodo(i, done) }, explain: { i in explain(d.id, i) },
                         remind: own ? { i in remindFrom(["step": i], at: d.nextSteps?[safe: i]?.at) } : nil)
                .id(d.id)
        }
    }

    // MARK: Decisions and the inbox flow (docs/cards.md §3)

    /// After a decision the chat stays open: a note says what happened, with Undo when it can be taken
    /// back and Next for the task in Needs you that waits longest. With "Open the next task" on (Settings, this device)
    /// the screen goes on to that task (or the list) at once instead.
    private func decided(_ text: String, undo: (() -> Void)? = nil) {
        guard let next else { return }
        guard store.autoNext else {
            let n = store.nextNeedsYou(after: taskId)
            store.show(n != nil ? text : tr("{what} · Nothing else needs you", ["what": text]), undo: undo, reopen: nil, next: n?.id, icon: "checkmark")
            return
        }
        focused = false
        moved = true
        let more = store.nextNeedsYou(after: taskId) != nil
        store.show(more ? text : tr("{what} · Nothing else needs you", ["what": text]), undo: undo, reopen: undo == nil ? nil : taskId, icon: "checkmark")
        next()
    }

    /// No note with a pick any more (see hasNote); the callers keep their note paths for the day it comes back.
    private var noteText: String? { nil }

    /// An option of the dock's card: sent at once; the reply box's text goes along as its note.
    private func pickOption(_ a: ChatEvent, _ i: Int) {
        guard let o = a.options?[safe: i] else { return }
        let note = noteText
        if send(o.reply ?? o.label, askId: a.id, note: note) { decided(tr("Sent")) }
    }

    /// Several options of a `multi` card, as one answer.
    private func pickOptions(_ a: ChatEvent, _ idx: [Int]) {
        let opts = a.options ?? []
        let replies = idx.filter { $0 < opts.count && !opts[$0].isRemind }.map { opts[$0].reply ?? opts[$0].label }
        guard !replies.isEmpty else { return }
        let note = noteText
        if send(Picks.combine(replies), askId: a.id, note: note) { decided(tr("Sent")) }
    }

    /// A button of a "Taskdesk suggests" bar: only its buttons answer it.
    private func pickProposal(_ p: ChatEvent, _ i: Int) {
        guard let o = p.options?[safe: i] else { return }
        if p.proposal?.kind == "bug" { pickBug(p, i, o); return }
        let st = store
        let id = taskId
        guard let api = st.api else { return }
        if st.offline { error = APIError.viewOnly.errorDescription; return }
        repliedCards.insert(p.id)
        Task {
            do {
                try await st.mutate(id, nil) { try await api.reply(id, text: o.reply ?? o.label, mode: "continue", askId: p.id) }
                await load()
                await st.refresh()
            } catch {
                repliedCards.remove(p.id)
                self.error = error.localizedDescription
                if moved { st.notice = error.localizedDescription }
            }
        }
        decided(SuggestBar.result(p, i))
    }

    /// The bug report sheet about this task, with a screenshot of the screen as it is (taken after the menu closed,
    /// before the sheet comes up). `offer`: an offered report (its card's "See it first").
    private func openReport(offer: String? = nil) {
        let id = taskId
        Task {
            try? await Task.sleep(for: .milliseconds(450))
            bugReport = BugReportRequest(task: id, offer: offer, shot: Screenshot.capture())
        }
    }

    /// A bug report offer card (server bugreport.ts offerReport): "See it first" opens the sheet for that report and
    /// leaves the card open; the others answer it (Send privately sends `client` along; Fix it on GitHub starts a new
    /// task, which then opens).
    private func pickBug(_ p: ChatEvent, _ i: Int, _ o: Option) {
        let choice = o.reply ?? o.label
        let st = store, id = taskId
        guard let api = st.api else { return }
        if st.offline { error = APIError.viewOnly.errorDescription; return }
        var body: [String: Any] = ["text": choice, "mode": "continue", "askId": p.id]
        if choice == "bug-look" {
            Task {
                do {
                    let data = try await api.send("/api/tasks/\(id)/reply", method: "POST", body: body)
                    let r = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
                    guard let report = r["report"] as? String ?? p.proposal?.report else { return }
                    openReport(offer: report)
                } catch {
                    self.error = error.localizedDescription
                }
            }
            return
        }
        if choice == "bug-send" { body["client"] = BugReport.client() }
        repliedCards.insert(p.id)
        Task {
            do {
                let data = try await api.send("/api/tasks/\(id)/reply", method: "POST", body: body, timeout: 40)
                if choice == "bug-github" {
                    let r = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
                    await st.refresh()
                    if let t = r["newTaskId"] as? String { Push.shared.openTask = t }
                    await load()
                    return
                }
                if choice == "bug-send" {
                    let r = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
                    let status = (r["report"] as? [String: Any])?["status"] as? String
                    if status != "sent" { st.show(BugReport.sentText(status), undo: nil, reopen: nil, icon: "checkmark") }
                }
                await load()
                await st.refresh()
            } catch {
                repliedCards.remove(p.id)
                self.error = error.localizedDescription
                if moved { st.notice = error.localizedDescription }
            }
        }
        decided(SuggestBar.result(p, i))
    }

    /// Runs a command of the card on the server (or approves it for the Mac): what happened, in a few words.
    private func runCommand(_ a: ChatEvent, _ i: Int) async throws -> String {
        guard let api = store.api else { throw APIError.notPaired }
        let data = try await api.send("/api/tasks/\(taskId)/card-command", method: "POST", body: ["askId": a.id, "index": i])
        let body = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        Task { try? await Task.sleep(for: .seconds(2)); await load() }
        return body["mac"] != nil ? tr("Approved · runs on your computer") : tr("Running {where}", ["where": Host.on])
    }

    /// The task's topic below the top bar: one line with "…", a tap shows all of it.
    private var topicBar: some View {
        HStack(alignment: .center, spacing: 0) {
        Button { withAnimation(.snappy) { topicOpen.toggle() } } label: {
            // The model the session runs on, always (also with Automatic): small, at the right of the topic.
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(task?.title ?? "")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
                    .lineLimit(topicOpen ? nil : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let m = task?.modelText {
                    Text(m).font(.caption).foregroundStyle(.secondary).lineLimit(1).fixedSize()
                }
            }
            .padding(.leading, 16).padding(.trailing, task?.previews?.isEmpty == false ? 8 : 16).padding(.top, 2).padding(.bottom, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(task?.title ?? tr("Task"))
        .accessibilityAddTraits(.isHeader)
        // The pages the agent opened in the preview (on the web: the pane next to the chat), in sight at all times.
        if let p = task?.previews, !p.isEmpty {
            PreviewButton(count: p.count, unseen: unseenPreview != nil) { openPreview(nil) }
                .padding(.trailing, 16).padding(.bottom, 6)
        }
        }
        // One solid head from the screen's top edge down to the topic's line: the chat never shows through above it
        // (behind the top bar's buttons) while the topic itself is solid.
        .background {
            Palette.bg.ignoresSafeArea(edges: .top)
                .overlay(alignment: .bottom) { Rectangle().fill(Palette.line).frame(height: 0.5) }
        }
    }

    #if DEBUG
    private static var demoTopicOpen: Bool { UserDefaults.standard.bool(forKey: "demoTopicOpen") }
    #else
    private static let demoTopicOpen = false
    #endif

    private var composer: some View {
        VoiceObserving(voice: voice, dictation: dictation) { DraftObserving(box: draftBox) { composerContent } }
    }

    private var composerContent: some View {
        VStack(spacing: 4) {
            if let error { Text(error).font(.caption).foregroundStyle(Palette.danger) }
            DictationStatus(dictation: dictation, quietWhileRecording: true)
            DictationJobStatus(box: taskId)
            if let q = quote {
                QuoteBlock(quote: q.quote, onTap: { showQuoted(q.quote, id: q.eventId) }, onRemove: { withAnimation(.snappy) { quote = nil } })
                    .padding(.horizontal, 4)
                    .transition(.opacity)
            }
            // The files, typed text and live on-device dictation preview stay in view while recording and transcribing.
            AttachmentChips(files: files)
            let pendingPreview = dictationJobs.preview(taskId)
            let liveNow = voice.phase != .idle ? dictation.live.trimmingCharacters(in: .whitespacesAndNewlines) : ""
            let livePreview = [pendingPreview, liveNow].filter { !$0.isEmpty }.joined(separator: " ")
            let typedTrimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            if voice.phase != .idle {
                let previewText: Text = {
                    if typedTrimmed.isEmpty && livePreview.isEmpty {
                        return Text(placeholder).foregroundColor(Palette.inkFaint)
                    }
                    if typedTrimmed.isEmpty {
                        return Text(livePreview).foregroundColor(Palette.inkFaint)
                    }
                    if livePreview.isEmpty {
                        return Text(draft).foregroundColor(Palette.ink)
                    }
                    let sep = draft.last?.isWhitespace == true ? "" : " "
                    return Text(draft).foregroundColor(Palette.ink) + Text(sep + livePreview).foregroundColor(Palette.inkFaint)
                }()
                previewText
                    .font(.body)
                    .lineLimit(1 ... 4).truncationMode(.head)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 12)
                    .frame(minHeight: Composer.row)
                    .background(Palette.surface, in: RoundedRectangle(cornerRadius: Composer.row / 2, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Composer.row / 2, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
                    .accessibilityLabel(tr("Typed text, sent with the voice reply"))
                    .transition(.opacity)
            }
            HStack(alignment: .bottom, spacing: 8) {
                if voice.phase == .idle {
                    // One big reply box with the paperclip at its left end, then the mic (or send): nothing else
                    // sits in the bottom bar; archive and remind are in the top bar.
                    HStack(alignment: .bottom, spacing: 0) {
                        AttachButton(files: files, api: store.api, inField: true)
                        VStack(alignment: .leading, spacing: 2) {
                            ZStack(alignment: .topLeading) {
                                if draft.isEmpty, !livePreview.isEmpty {
                                    Text(livePreview)
                                        .font(.body).foregroundStyle(Palette.inkFaint)
                                        .lineLimit(1 ... 4).truncationMode(.head)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .allowsHitTesting(false)
                                }
                                TextField(livePreview.isEmpty ? placeholder : "", text: Binding(get: { draftBox.text }, set: { draftBox.text = $0 }), axis: .vertical)
                                    .lineLimit(1 ... 4)
                                    // Up to 4 lines always show before the box scrolls: the full card above gives way, not the box.
                                    .fixedSize(horizontal: false, vertical: true)
                                    .focused($focused)
                                    .pastesFiles(into: files, api: store.api, focused: focused)
                            }
                            if !draft.isEmpty, !livePreview.isEmpty {
                                Text(livePreview)
                                    .font(.body).foregroundStyle(Palette.inkFaint)
                                    .lineLimit(1 ... 4).truncationMode(.head)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                        .padding(.trailing, 14).padding(.vertical, 12)
                        .frame(minHeight: Composer.row) // one line: the same height as the buttons' row, so all centers line up
                    }
                    .background(Palette.surface, in: RoundedRectangle(cornerRadius: Composer.row / 2, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Composer.row / 2, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
                } else {
                    // One pill: × · time · waveform · ✓. ✓ puts the text into the box to edit; while it is written
                    // down ("Transcribing…" above the box), ↑ sends it once ready.
                    VoiceRecordingBar(voice: voice, dictation: dictation, done: stopToBox)
                    .transition(.opacity)
                }
                // As in WhatsApp: the mic while no text is typed (attached files stay and go with the voice reply);
                // the send button when there is something to send. Files alone: both, so they can go without a word.
                let noText = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                // Voice input off (Settings › Behavior, the person's own): no mic, only the send button.
                // While a dictated text is still being written down, the send button shows: it sends it once ready.
                // While recording, the pill's ✓ takes the mic's place.
                let mic = store.me?.micShown != false && voice.phase == .idle && noText && !sending && !dictation.busy && !dictationJobs.working(taskId)
                if mic {
                    VoiceMicButton(voice: voice, dictation: dictation, prepare: { focused = false; dictation.prefix = draft }, stop: stopToBox)
                        .composerSlot()
                }
                if voice.phase == .idle && (!mic || !files.ready.isEmpty) {
                    Button {
                        if voice.phase == .locked { withAnimation { voice.reset() } }
                        Task { await sendDraft() }
                    } label: {
                        Image(systemName: sending || dictation.busy ? "hourglass" : "arrow.up")
                            .font(.system(size: 18, weight: .bold))
                            .frame(width: Composer.knob, height: Composer.knob)
                            .background(Palette.ink, in: Circle())
                            .foregroundStyle(Palette.onInk)
                            .contentShape(.hoverEffect, Circle())
                            .hoverEffect(.highlight)
                    }
                    .composerSlot()
                    // ⌘↵ on a keyboard (↵ alone adds a line).
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(sending || dictation.busy || files.uploading)
                    .accessibilityLabel(tr("Send"))
                }
            }
            .animation(.easeOut(duration: 0.18), value: voice.phase)
        }
        .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 6)
    }

    private var placeholder: String {
        if let a = focusedAsk {
            if answerMode { return a.input?.placeholder?.isEmpty == false ? a.input!.placeholder! : tr("Your answer…") }
            return tr("Note or own answer…")
        }
        if dockDone != nil { return tr("Reply to keep going…") }
        return tr("Reply…")
    }

    /// The overflow menu's items. Labels with text everywhere in the bar: a button that moves into the overflow shows
    /// its name there, not a bare icon.
    @ViewBuilder private var menuItems: some View {
        if let t = task {
            Section {
                if t.busy || t.status == "working" {
                    Button(tr("Stop"), systemImage: "stop.circle") { Task { await store.run(taskId, "stop") } }
                } else {
                    Button(tr("Resume"), systemImage: "play.circle") { Task { await store.run(taskId, "resume") } }
                }
                // A Claude session that got long: summarize it now and go on from the summary (/compact in Claude Code).
                if (t.provider ?? "claude") == "claude", t.incognito != true, !t.busy, t.status != "working" {
                    Button(tr("Compact session"), systemImage: "arrow.down.right.and.arrow.up.left") { Task { await store.run(taskId, "compact") } }
                }
                if store.me?.caps?.bots == true, own, let b = store.bot(taskId), !b.isAssistant {
                    Button(tr("Bot settings and routines"), systemImage: "person.crop.circle.badge.clock") { showBot = true }
                }
            }
            if own { ownerActions(t) }
            Section {
                Button(tr("Report a bug"), systemImage: "ladybug") { openReport() }
            }
            Section {
                if let who = teammate { Text(tr("{name}'s task", ["name": who.name])) }
                Text(t.cwd)
            }
        }
    }

    /// The clock in the top bar: Later (remind) with its times, or Unremind.
    @ViewBuilder private func laterButton(_ t: TaskItem) -> some View {
        if t.isReminded {
            Button { Task { await store.run(taskId, "unremind") } } label: { Label(tr("Unremind"), systemImage: "bell.slash") }
        } else {
            Menu {
                Button(tr("In 1 hour"), systemImage: "clock") { setReminder(remindIn(hours: 1)) }
                Button(tr("In 3 hours"), systemImage: "clock") { setReminder(remindIn(hours: 3)) }
                Button(tr("Tomorrow 9:00"), systemImage: "sunrise") { setReminder(tomorrowMorning()) }
                Button(tr("Monday 9:00"), systemImage: "calendar") { setReminder(RemindTime.nextMonday()) }
                Button(tr("At…"), systemImage: "calendar.badge.clock") { showRemindPicker = true }
            } label: { Label(tr("Later"), systemImage: "clock") }
        }
    }

    /// Priority and moving to another place: the owner's alone (server/authz.ts), so they show only on my own tasks.
    /// Later and Archive are in the top bar.
    @ViewBuilder private func ownerActions(_ t: TaskItem) -> some View {
        // Rename and the model: the task action `rename` / `model` (server routes/tasks.ts), as Android's chat menu.
        Section {
            Button(tr("Rename"), systemImage: "pencil") { newTitle = t.title; renaming = true }
            if t.status != "archived", t.incognito != true {
                Button(tr("Model…"), systemImage: "cpu") { showModels = true }
            }
        }
        // Priority: pinned on top of its list with an amber ⚡, its cards push as time-sensitive (server routes/tasks.ts).
        // The same choices as the web (web/priority.ts PRIORITY_CHOICES).
        Section {
            if t.isPriority {
                Button(tr("Priority off"), systemImage: "bolt.slash") { setPriority(nil) }
            } else {
                Menu {
                    Button(tr("Until I turn it off"), systemImage: "bolt.fill") { setPriority(0) }
                    Button(tr("For 1 hour"), systemImage: "clock") { setPriority(60) }
                    Button(tr("For 2 hours"), systemImage: "clock") { setPriority(120) }
                    Button(tr("For 4 hours"), systemImage: "clock") { setPriority(240) }
                } label: { Label(tr("Make priority"), systemImage: "bolt.fill") }
            }
        }
        let places = store.places.filter { !$0.isAuto }
        // An incognito task stays in its box on the server: no other place to pick.
        if places.count > 1 && t.incognito != true {
            // Every place right in the menu, the current one ticked (no submenu: one tap moves the task); a move takes
            // effect from the next message (server/routes/tasks.ts).
            Section {
                ForEach(places) { p in
                    Button { move(to: p, t) } label: {
                        if p.id == (t.place ?? "mac") { Label(p.name, systemImage: "checkmark") } else { Text(p.name) }
                    }
                }
            } header: { Text(tr("Runs on")) }
        }
    }

    /// The task's model: one model of a provider, or Automatic (`provider` "auto"). From the next turn on.
    private func setModel(_ provider: String, _ model: String?) {
        let id = taskId
        let st = store
        let body: [String: Any] = provider == "auto" ? ["provider": "auto"] : ["provider": provider, "model": model ?? ""]
        Task {
            if await st.run(id, "model", body: body) {
                st.show(tr("Model changed"), undo: nil, reopen: nil, icon: "cpu")
                await load()
            }
        }
    }

    /// A new title (the list shows it at once, Optimistic.swift); an empty one changes nothing.
    private func rename(_ title: String) {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t != task?.title else { return }
        let id = taskId
        Task { await store.run(id, "rename", body: ["title": t]) }
    }

    /// Priority on (`minutes`: 0 = until turned off) or off (nil). The list pins it at once (Optimistic.swift).
    private func setPriority(_ minutes: Int?) {
        let id = taskId
        let st = store
        var body: [String: Any] = ["on": minutes != nil]
        if let minutes, minutes > 0 { body["minutes"] = minutes }
        Task {
            if await st.run(id, "priority", body: body) {
                st.show(minutes == nil ? tr("Priority off") : tr("Priority on"), undo: nil, reopen: nil, icon: minutes == nil ? "bolt.slash" : "bolt.fill")
            }
        }
    }

    /// Moves the task to another place; picking the current one does nothing.
    private func move(to p: PlaceItem, _ t: TaskItem) {
        guard p.id != (t.place ?? "mac") else { return }
        Task { await store.run(taskId, "place", body: ["place": p.id]); await load() }
    }

    /// "Explain" next to an option or a next step: the agent explains it in the chat. Nothing is picked; the card stays
    /// open, folded to one line below the answer until the person taps it (server/routes/tasks.ts, action "explain").
    private func explain(_ cardId: String, _ index: Int) {
        // The card folds at once: the click and then the agent's answer show right above its line.
        cardFold = cardId
        let id = taskId
        let st = store
        Task {
            await st.run(id, "explain", body: ["cardId": cardId, "index": index])
            await load()
        }
    }

    /// Remind me (a card or the ⋯ menu): hide the task until then. It goes to Reminders, so the chat closes and the
    /// list says when it comes back (with Undo). nil removes the reminder.
    private func setReminder(_ until: Double?) {
        let id = taskId
        let st = store
        guard let until else { Task { await st.run(id, "unremind") }; return }
        Task { await st.run(id, "remind", body: ["until": until]) }
        if next != nil {
            decided(tr("Reminder set · back {when}", ["when": RemindTime.text(until)])) { Task { await st.run(id, "unremind") } }
            return
        }
        st.show(tr("Reminder set · back {when}", ["when": RemindTime.text(until)]), undoTask: id)
        close()
    }

    /// The agent's own remind step or option: the Mac resolves its time and keeps its follow-up.
    private func remindFrom(_ from: [String: Any], at: String?) {
        let id = taskId
        let st = store
        var body = from
        let until = at.flatMap { RemindTime.of($0) }
        body["until"] = until ?? 0
        if next != nil {
            Task { await st.run(id, "remind", body: body, patch: until.map { TaskPatch.remind($0, archived: false) } ?? TaskPatch()) }
            decided(until.map { tr("Reminder set · back {when}", ["when": RemindTime.text($0)]) } ?? tr("Reminder set")) { Task { await st.run(id, "unremind") } }
            return
        }
        st.show(until.map { tr("Reminder set · back {when}", ["when": RemindTime.text($0)]) } ?? tr("Reminder set"), undoTask: id)
        Task {
            await st.run(id, "remind", body: body, patch: until.map { TaskPatch.remind($0, archived: false) } ?? TaskPatch())
            // A time only the Mac reads ("mon 9:00"): the note gets it once the Mac has set the reminder.
            if until == nil, let r = st.task(id)?.remindAt, st.flash?.reopen == id { st.show(tr("Reminder set · back {when}", ["when": RemindTime.text(r)]), undoTask: id) }
        }
        close()
    }

    /// A next step of the done card: "here" goes on in this task; "new" archives it, starts the new task and goes back to the list.
    private func pickNext(_ i: Int, _ done: ChatEvent) {
        guard let steps = done.nextSteps, i < steps.count else { return }
        let s = steps[i]
        if s.kind == "remind" { remindFrom(["step": i], at: s.at); return }
        let id = taskId
        let st = store
        // The reply box's text goes along as the note; the step folds the card.
        var body: [String: Any] = ["index": i]
        // The box empties at once; text that was not sent comes back (it is never lost).
        let box = draft
        if let n = noteText { body["note"] = n; draft = "" }
        repliedCards.insert(done.id)
        Task {
            if await st.run(id, "next", body: body, patch: s.kind == "new" ? .archive : .reply("continue")) {
                if body["note"] != nil { files.clear() }
            } else {
                repliedCards.remove(done.id)
                if body["note"] != nil { Drafts.restore(id, box); draft = draft.isEmpty ? box : draft.contains(box) ? draft : box + "\n\n" + draft }
            }
            await load()
        }
        if next != nil { decided(s.kind == "new" ? tr("Started as a new task") : tr("Sent")) } else if s.kind == "new" { close() }
    }

    /// Several next steps at once: the "here" ones go on in this task as one message; each "new" one starts its own task.
    /// The Mac archives this task only when every pick was a new task: then the app goes back to the list.
    private func pickNextMany(_ idx: [Int], _ done: ChatEvent) {
        guard let steps = done.nextSteps else { return }
        let picks = idx.filter { $0 >= 0 && $0 < steps.count }
        guard !picks.isEmpty else { return }
        let allNew = picks.allSatisfy { steps[$0].kind == "new" }
        let id = taskId
        let st = store
        var body: [String: Any] = ["indices": picks]
        let box = draft
        if let n = noteText { body["note"] = n; draft = "" }
        repliedCards.insert(done.id)
        Task {
            if await st.run(id, "next", body: body, patch: allNew ? .archive : .reply("continue")) {
                if body["note"] != nil { files.clear() }
            } else {
                repliedCards.remove(done.id)
                if body["note"] != nil { Drafts.restore(id, box); draft = draft.isEmpty ? box : draft.contains(box) ? draft : box + "\n\n" + draft }
            }
            await load()
        }
        if next != nil { decided(tr("Sent")) } else if allNew { close() }
    }

    /// Ticks or unticks a to-do of the done card. Archive shows only when none is open.
    private func tickTodo(_ i: Int, _ done: Bool) {
        let id = taskId
        let st = store
        Task {
            await st.run(id, "todo", body: ["index": i, "done": done])
            await load()
        }
    }

    /// Archives the task: the chat stays open with Undo and Next (or, with "Open the next task" on, the next task opens).
    private func archive() {
        let id = taskId
        let s = store
        let note = task?.isWorkflow == true ? tr("Back in Workflows") : tr("Archived")
        Task { await s.run(id, "archive") }
        if next != nil {
            decided(note) { Task { await s.run(id, "unarchive") } }
            return
        }
        s.show(note, undo: { Task { await s.run(id, "unarchive") } }, reopen: id, icon: "archivebox")
        close()
    }

    #if DEBUG
    private static var demoArchived = false
    private static var demoSent = false
    #endif

    /// Send now / Cancel on a queued reply. Cancel hides it at once; a failed call shows the error and the next load brings it back.
    private func queuedAction(_ name: String, _ e: ChatEvent) {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        // Hidden here at once: the next load must bring the server's whole chat (not a 304), so a failed Cancel shows it again.
        if name == "cancel-queued" { eventsEtag = nil; withAnimation { events.removeAll { $0.id == e.id } } }
        else { withAnimation { _ = sendingNow.insert(e.id) } }
        Task {
            do { try await store.api?.action(taskId, name, body: ["eventId": e.id]) } catch {
                self.error = error.localizedDescription
                sendingNow.remove(e.id)
            }
            await load()
        }
    }

    /// A voice bubble's Cancel (it transcribes: the engine stops, the agent gets the audio, the task goes on) or
    /// Transcribe again (it failed, was cancelled or heard nothing): POST voice-cancel / voice-retry {event}, as on the web.
    private func voiceAction(_ name: String, _ e: ChatEvent) {
        guard !voiceBusy.contains(e.id) else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        voiceBusy.insert(e.id)
        Task {
            do { try await store.api?.action(taskId, name, body: ["event": e.id]) } catch { self.error = error.localizedDescription }
            voiceBusy.remove(e.id)
            await load()
        }
    }

    /// The chat's poll every 2.5 s; a running one is replaced, so there is never more than one (#1322).
    private func startPoll() {
        poll?.invalidate()
        poll = Timer.scheduledTimer(withTimeInterval: 2.5, repeats: true) { _ in Task { @MainActor in await load(); if loaded, let t = task, store.isUnread(t) { await store.markSeen(t, unread: false) } } }
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            // Only once the view has the server's chat: an etag of its own (a copy from the cache has none).
            let got = try await api.events(taskId, etag: loaded && !events.isEmpty ? eventsEtag : nil)
            if eventsEtag != got.etag { eventsEtag = got.etag }
            guard var list = got.events else {
                // Unchanged (304): nothing to decode or draw again. A reply or voice message sent meanwhile may already be in it.
                settleOutbox()
                voiceOutbox.settle(taskId: taskId, events: events)
                if error != nil { error = nil }
                if loadError != nil { loadError = nil }
                return
            }
            #if DEBUG
            // `-demoVoiceBubbles 1`: the voice bubble's states at the end of the chat (screenshots).
            if UserDefaults.standard.bool(forKey: "demoVoiceBubbles") { list += VoiceBubble.demoEvents }
            #endif
            // Each poll sets only what changed, so an unchanged chat is not drawn again every 2.5 s.
            let changed = list != events
            withAnimation(loaded ? nil : .easeOut(duration: 0.2)) {
                if changed { events = list }
                if !loaded { loaded = true }
                settleOutbox()
            }
            voiceOutbox.settle(taskId: taskId, events: list)
            ChatCache.set(taskId, list, updatedAt: task?.updatedAt)
            if error != nil { error = nil }
            if loadError != nil { loadError = nil }
        } catch {
            // A load the view itself ended (it closed) is no failure.
            if error is CancellationError { return }
            // A new task this phone just started (it opens with its own id at once) may not be on the server yet: its
            // 404 is "not there yet", not an error; the next poll reads it (#1106). Its "seen" waits for that too.
            if case APIError.http(404, _) = error, !loaded, task != nil { return }
            let message = error.localizedDescription
            // Into the bug report's error log once per failure, not every 2.5 s while it lasts.
            if self.error != message { ErrorLog.add(ChatLoad.logLine(taskId: taskId, loaded: loaded, error: error)) }
            self.error = message
            if !loaded { loadError = message }
        }
    }

    private static let localPrefix = "local-"
    private var replyCount: Int { events.filter { $0.kind == "user" && $0.by != "orchestrator" && $0.by != "system" }.count }

    /// A sent reply leaves the outbox when the chat from the Mac shows it.
    private func settleOutbox() {
        let n = replyCount
        let texts = Set(events.filter { $0.kind == "user" }.compactMap { $0.text?.trimmingCharacters(in: .whitespacesAndNewlines) })
        let gone: (Outgoing) -> Bool = { o in texts.contains(o.event.text ?? "") || (o.accepted && n > o.before) }
        if outbox.contains(where: gone) { outbox.removeAll(where: gone) }
    }

    /// ✓ in the recording pill: the recording stops and its text comes into the box to edit (DictationJobs: it goes on
    /// when the person leaves the task, and then waits in the task's saved draft).
    private func stopToBox() {
        withAnimation { voice.reset() }
        guard let file = dictation.finishRecording() else { return }
        let id = taskId
        DictationJobs.shared.start(box: id, file: file, heard: dictation.lastHeard, before: draft, api: store.api) { said in
            Drafts.set(id, LiveSpeech.join(Drafts.get(id), said))
        }
    }

    /// Send while dictated text is still being written down (↑ in the recording bar, or the send button while
    /// "Transcribing…"): the box goes now with the dictated text once it is ready. The chat shows the message at once
    /// ("Transcribing…"); VoiceOutbox sends it in the background, so leaving the task loses nothing. Text typed in the
    /// box and the ready attachments go along. Only silence: nothing is sent, the box keeps its text.
    private func sendDictated() {
        withAnimation { voice.reset() }
        var recs = DictationJobs.shared.take(taskId).map { (file: $0.file, heard: $0.heard, voiceId: $0.voiceId) }
        if dictation.state == .recording, let file = dictation.finishRecording() { recs.append((file, dictation.lastHeard, nil)) }
        guard !recs.isEmpty else { return }
        let typed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let sentFiles = files.ready.map(\.id)
        // The quote goes first (Quotes.with), the files' list after the text.
        let text = files.compose(Quotes.with(typed, quote?.quote))
        quote = nil
        for f in sentFiles { files.remove(f) }
        dictation.prefix = ""
        draft = ""
        error = nil
        // The card it answers, and the open done card (it ends with any reply), as `send` does.
        let askId = focusedAsk?.id
        let answers = [askId, dockDone?.id].compactMap { $0 }
        repliedCards.formUnion(answers)
        // Several recordings (rare): the typed text goes with the first, each its own message in order.
        for (i, r) in recs.enumerated() {
            voiceOutbox.send(taskId: taskId, file: r.file, typed: i == 0 ? text : "", askId: i == 0 ? askId : nil, store: store,
                             asText: true, heard: r.heard, voiceId: r.voiceId) { message in
                repliedCards.subtract(answers)
                self.error = tr("Not sent: {error}", ["error": message])
            }
        }
        if askId != nil { decided(tr("Sent")) }
    }

    /// Send while you dictate: first the full transcription and clean-up, then that text goes out (never the raw live text).
    private func sendDraft() async {
        if dictation.state == .recording || dictationJobs.working(taskId) { return sendDictated() }
        if dictation.busy {
            sending = true
            let said = await dictation.finish(api: store.api)
            draft = dictation.boxText(said)
            sending = false
        }
        // The box answers the focused card of the dock (docs/cards.md §1), never silently the newest one.
        send(draft, askId: focusedAsk?.id, attach: true)
    }

    /// `attach`: the box's attachments go with it (a card's answer button sends only its text). True when it was sent.
    /// `note`: the reply box's text sent along with a picked option; the box empties.
    @discardableResult
    private func send(_ text: String, askId: String?, attach: Bool = false, note: String? = nil) -> Bool {
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let sentFiles = attach || note != nil ? files.ready.map(\.id) : []
        // The box's quote goes first (Quotes.with), then the text, then the files' list. A quote alone sends nothing.
        let sentQuote = attach && (!typed.isEmpty || !sentFiles.isEmpty) ? quote : nil
        let composed = attach ? files.compose(Quotes.with(typed, sentQuote?.quote)) : typed
        // The chat shows what the agent reads: the option, then the note (server asks.ts withNote).
        let t = note.map { composed + "\n\n" + $0.trimmingCharacters(in: .whitespacesAndNewlines) } ?? composed
        guard !t.isEmpty, let api = store.api else { return false }
        if store.offline { error = APIError.viewOnly.errorDescription; return false }
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "demoSendWhileLive") { Dictation.demoLog("demo sent: \(t)"); draft = ""; return true } // dry run: no agent turn
        #endif
        // Show the reply at once and empty the box; the Mac's chat replaces it when it has the reply.
        let mode = "continue"
        let local = ChatEvent(id: Self.localPrefix + UUID().uuidString, at: Date().timeIntervalSince1970 * 1000, kind: "user", text: t, by: "person", mode: mode, person: store.me?.person)
        let fromBox = note != nil || typed == draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let boxText = note != nil ? draft : typed
        // The card it answers, and the open done card (it ends with any reply).
        let answers = [askId, dockDone?.id].compactMap { $0 }
        // No animation: the card moves from the bottom into the chat and the reply appears below it in one step.
        outbox.append(Outgoing(event: local, before: replyCount))
        repliedCards.formUnion(answers)
        if fromBox { draft = "" }
        if sentQuote != nil { quote = nil }
        error = nil
        // The network runs behind the screen: the reply is already in the chat, and a decision moves on at once.
        let st = store, id = taskId, reply = note == nil ? t : typed
        Task {
            do {
                // In the task's send order: it waits for a voice message sent before it (SendOrder in VoiceOutbox.swift).
                try await SendOrder.run(id) { try await st.mutate(id, .reply(mode)) { try await api.reply(id, text: reply, mode: mode, askId: askId, note: note) } }
                if let i = outbox.firstIndex(where: { $0.id == local.id }) { outbox[i].accepted = true }
                for f in sentFiles { files.remove(f) }
                await load()
                await st.refresh()
            } catch {
                // Not sent: take it out of the chat and put the text back into the box. When the screen already
                // moved on to the next task, say so there.
                outbox.removeAll { $0.id == local.id }
                repliedCards.subtract(answers)
                // Not sent: the text goes back into the box, in front of what was typed since (also when this
                // screen is gone: the saved draft gets it).
                if fromBox { Drafts.restore(id, boxText); draft = draft.isEmpty ? boxText : draft.contains(boxText) ? draft : boxText + "\n\n" + draft }
                // Its quote comes back above the box too, unless another one is there by now.
                if let sentQuote, quote == nil { quote = sentQuote; QuoteDrafts.set(id, sentQuote) }
                self.error = error.localizedDescription
                if st.task(id) != nil, moved { st.notice = tr("Not sent: {error}", ["error": error.localizedDescription]) }
            }
        }
        // A card was answered and the agent goes on: on to the next task that waits (inbox style). The option
        // buttons do it themselves; a typed answer to a card does it here.
        if note == nil, attach, askId != nil { decided(tr("Sent")) }
        return true
    }
}

// MARK: - Chat rows

/// Something done to the task without a message (server/activity.ts): one quiet pill, icon + text + time. The task it
/// names opens on a tap.
struct ActivityRow: View {
    let event: ChatEvent

    private var icon: String {
        switch event.act {
        case "split": return "arrow.triangle.branch"
        case "kept": return "minus.circle"
        case "merge": return "arrow.triangle.merge"
        case "closed": return "xmark.square"
        case "account": return "person.crop.circle"
        case "provider": return "cpu"
        case "place": return "server.rack"
        case "schedule", "unschedule": return "repeat"
        case "remind", "reminded": return "bell"
        case "unremind": return "bell.slash"
        case "archive": return "archivebox"
        case "unarchive": return "tray.and.arrow.up"
        case "reply": return "bubble.left"
        case "stop": return "stop.fill"
        case "resume": return "play"
        case "rename": return "pencil"
        case "access": return "lock"
        default: return "clock"
        }
    }

    private var time: String {
        Calendar.current.isDateInToday(event.date) ? event.date.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(L10n.shared.locale)) : event.date.formatted(.dateTime.day().month(.abbreviated).hour().minute().locale(L10n.shared.locale))
    }

    private var line: AttributedString {
        var s = AttributedString(event.text ?? "")
        if let ref = event.ref {
            var link = AttributedString(" " + ref.title)
            link.underlineStyle = .single
            link.foregroundColor = Palette.inkMuted
            s += link
        }
        if let who = event.who { s += AttributedString(" " + who) }
        var t = AttributedString(" · " + time)
        t.foregroundColor = Palette.inkFaint.opacity(0.75)
        s += t
        return s
    }

    var body: some View {
        let row = HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: icon).font(.system(size: 10, weight: .medium))
            Text(line).lineLimit(2).multilineTextAlignment(.center)
        }
        .font(.caption)
        .foregroundStyle(Palette.inkFaint)
        .padding(.horizontal, 10).padding(.vertical, 4)
        .background(Palette.surfaceHover, in: Capsule())
        if let ref = event.ref {
            Button { Push.shared.openTask = ref.id } label: { row }.buttonStyle(.plain).accessibilityHint(tr("Opens {title}", ["title": ref.title]))
        } else {
            row
        }
    }
}

/// A compaction of the session (server/runner.ts): one quiet line with the sizes; a tap shows the summary the agent
/// keeps from now on (the same row as on the web).
struct CompactRow: View {
    let event: ChatEvent
    @State private var open = false

    private func size(_ n: Int?) -> String {
        guard let n else { return "?" }
        return n >= 1_000_000 ? String(format: "%.1fM", Double(n) / 1_000_000) : "\(Int((Double(n) / 1000).rounded()))k"
    }

    private var line: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrow.down.right.and.arrow.up.left").font(.system(size: 10, weight: .medium))
            Text(event.trigger == "manual" ? tr("Compacted") : tr("Auto-compacted")).font(.caption)
            Text(event.after == nil ? tr("{n} tokens", ["n": size(event.before)]) : tr("{before} → {after} tokens", ["before": size(event.before), "after": size(event.after)])).font(.caption).foregroundStyle(Palette.inkFaint)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // The row comes with the boundary, the summary follows: without one it is a plain line (no chevron).
            Button { withAnimation(.snappy) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    line
                    if event.summary != nil {
                        Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .foregroundStyle(Palette.inkFaint)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(event.summary == nil)
            if open {
                Text(event.summary ?? "")
                    .font(.caption)
                    .textSelection(.enabled)
                    .foregroundStyle(Palette.inkMuted)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .frame(maxWidth: .infinity)
    }
}

enum ChatRow: Identifiable {
    case event(ChatEvent)
    case tools([ChatEvent])
    var id: String {
        switch self {
        case let .event(e): return e.id
        case let .tools(list): return "tools-" + (list.first?.id ?? "")
        }
    }
}

struct EventView: View {
    let event: ChatEvent
    /// A reply that is not yet in Taskdesk's chat: faded, with a clock, at the same height as the sent one.
    var sending = false
    /// Shared server: who typed this message, when it was not me ("Alice").
    var author: String? = nil
    /// Shared server: who answered this question card, when it was not me.
    var answeredBy: String? = nil
    /// Shared server: the owner of a teammate's task (the cards then speak about them, not "you").
    var owner: String? = nil
    /// A queued reply (the agent has not read it yet): "Send now" stops the agent's current step, "Cancel" takes it back.
    /// Send now was tapped on this device (the server's `sendingNow` says the same for every device).
    var sendingNow = false
    var sendNow: (() -> Void)? = nil
    var cancelQueued: (() -> Void)? = nil
    /// A voice message on Taskdesk: Cancel while it transcribes, Transcribe again once it failed or heard nothing
    /// (`VoiceBubble.look` decides which); `voiceBusy` while that call runs.
    var voiceBusy = false
    var voiceCancel: (() -> Void)? = nil
    var voiceRetry: (() -> Void)? = nil
    /// A voice message that could not be sent (VoiceOutbox): why, and Retry / Delete under the bubble.
    var notSent: String? = nil
    var retry: (() -> Void)? = nil
    var discard: (() -> Void)? = nil
    /// Reply to this message (its long-press menu): nil when it cannot be quoted.
    var reply: (() -> Void)? = nil
    /// A tap on the quote a reply carries: the chat shows the quoted message.
    var showQuote: ((Quote) -> Void)? = nil

    var body: some View {
        switch event.kind {
        case "user":
            HStack(alignment: .bottom, spacing: 6) {
                Spacer(minLength: 48)
                if sending { Image(systemName: "clock").font(.caption2).foregroundStyle(Palette.inkFaint).padding(.bottom, 10) }
                VStack(alignment: .trailing, spacing: 3) {
                    if event.by == "orchestrator" { Text(tr("Orchestrator")).font(.caption2).foregroundStyle(Palette.inkFaint) }
                    if event.by == "coordinator" { Label(tr("from Coordinator"), systemImage: "safari").font(.caption2.weight(.semibold)).foregroundStyle(Palette.info) }
                    if let author { Text(author).font(.caption2.weight(.semibold)).foregroundStyle(Palette.inkMuted) }
                    let whole = Attachments.split(event.text ?? "")
                    // A reply to an earlier message (Quote.swift): the quote shows as a block above the text.
                    let split = Quotes.split(whole.body)
                    // Elements picked in the preview (Previews.swift): a short list under the text, never the block the agent reads.
                    let picked = PickedBlock.split(split.body)
                    let msg = (body: picked.body, files: whole.files, refs: whole.refs)
                    let shown = split.quote == nil ? msg.body : msg.body.trimmingCharacters(in: .whitespacesAndNewlines)
                    let media = Media.unique(msg.files.filter(Media.isMedia) + Media.inText(shown))
                    if let v = event.voice {
                        if let q = split.quote { quoteBlock(q) }
                        VoiceBubble(voice: v, text: shown, fill: userFill, busy: voiceBusy, cancel: voiceCancel, retry: voiceRetry)
                    } else if !shown.isEmpty || split.quote != nil {
                        VStack(alignment: .leading, spacing: 6) {
                            if let q = split.quote { quoteBlock(q) }
                            if !shown.isEmpty {
                                Group {
                                    if msg.refs.isEmpty { Text(Markdown.inline(shown)) } else { RefText(text: shown, refs: msg.refs, paths: media) }
                                }
                                .selectableUnless(reply != nil)
                            }
                        }
                            .padding(.horizontal, 14).padding(.vertical, 9)
                            .foregroundStyle(userInk)
                            .background(userFill, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 18, style: .continuous))
                            .replyMenu(reply, copy: shown)
                    }
                    if !picked.picks.isEmpty { PickedList(picks: picked.picks) }
                    MediaList(paths: media)
                    ForEach(msg.files.filter { !Media.isMedia($0) }, id: \.self) { f in
                        Label((f as NSString).lastPathComponent, systemImage: "doc").font(.caption).foregroundStyle(Palette.inkMuted)
                    }
                    if event.mode == "wait" { Text(tr("Agent waits")).font(.caption2).foregroundStyle(Palette.inkFaint) }
                    if let notSent { VoiceNotSent(message: notSent, retry: retry, discard: discard) }
                    if event.queued == true, !sending { QueuedBar(sendingNow: sendingNow || event.sendingNow == true, sendNow: sendNow, cancel: cancelQueued) }
                }
                .opacity(sending ? 0.55 : 1)
            }
        case "assistant":
            VStack(alignment: .leading, spacing: 10) {
                // With a Reply menu the long press opens it (Reply, Copy) instead of the text's own selection.
                Markdown(text: event.text ?? "").font(.callout)
                    .environment(\.textSelectable, reply == nil)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .replyMenu(reply, copy: event.text ?? "")
                MediaList(paths: Media.inText(event.text ?? ""))
            }
        case "ask":
            AskCard(event: event, owner: owner, answeredBy: answeredBy)
        case "done":
            DoneCard(event: event)
        case "activity":
            ActivityRow(event: event).frame(maxWidth: .infinity)
        case "compact":
            CompactRow(event: event)
        case "orchestrator":
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "arrow.triangle.branch").font(.caption2)
                Text(tr("Orchestrator") + " · " + (event.text ?? "")).font(.caption).lineLimit(3)
            }
            .foregroundStyle(Palette.inkFaint)
        case "command":
            Label((event.label ?? tr("Command")) + " · " + tr("exit {code}", ["code": event.exitCode.map(String.init) ?? "…"]), systemImage: "terminal")
                .font(.caption).foregroundStyle(event.exitCode.map { $0 != 0 } ?? false ? Palette.danger : Palette.inkFaint)
        case "error":
            Notice(tone: .danger) { Label(event.text ?? "", systemImage: "exclamationmark.triangle").font(.callout) }
        default:
            Text(event.text ?? "").font(.caption).foregroundStyle(Palette.inkFaint)
        }
    }

    private func quoteBlock(_ q: Quote) -> some View {
        QuoteBlock(quote: q, onTap: showQuote.map { f in { f(q) } })
    }

    private var userFill: Color { event.by == "orchestrator" ? Palette.surfaceHover : Palette.bubble }
    private var userInk: Color { Palette.ink }
}

/// A message redraws only when what it shows changed (`.equatable()` in the chat). The chat view redraws on every key
/// typed into the reply box, every poll and every scroll step that moves the card; its closures are new each time, so
/// without this every message (Markdown, quotes, media) was laid out again each time: the chat stuttered while
/// scrolling and typing. The closures act the same as long as the message is the same, so only whether there is one counts.
extension EventView: Equatable {
    static func == (a: EventView, b: EventView) -> Bool {
        a.event == b.event && a.sending == b.sending && a.author == b.author && a.answeredBy == b.answeredBy
            && a.owner == b.owner && a.sendingNow == b.sendingNow && a.voiceBusy == b.voiceBusy && a.notSent == b.notSent
            && (a.sendNow == nil) == (b.sendNow == nil) && (a.cancelQueued == nil) == (b.cancelQueued == nil)
            && (a.voiceCancel == nil) == (b.voiceCancel == nil) && (a.voiceRetry == nil) == (b.voiceRetry == nil)
            && (a.retry == nil) == (b.retry == nil) && (a.discard == nil) == (b.discard == nil)
            && (a.reply == nil) == (b.reply == nil) && (a.showQuote == nil) == (b.showQuote == nil)
    }
}

/// Tool calls in a row as one quiet line ("4 steps · Edited SlotGrid.tsx"); tap to see each step.
struct ToolGroup: View {
    let tools: [ChatEvent]
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { withAnimation(.snappy) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).rotationEffect(.degrees(open ? 90 : 0))
                    Text(title).font(.footnote).lineLimit(1)
                    if tools.contains(where: { $0.isError == true }) { Dot(tone: .bad, size: .sm) }
                }
                .foregroundStyle(Palette.inkFaint)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(tools) { t in
                        Text(t.summary ?? t.name ?? "").font(.caption).foregroundStyle(t.isError == true ? Palette.danger : Palette.inkMuted).lineLimit(2)
                    }
                }
                .padding(.leading, 15)
            }
        }
    }

    private var title: String {
        let last = tools.last?.summary ?? tools.last?.name ?? ""
        return tools.count == 1 ? last : tr("{n} steps · {last}", ["n": tools.count, "last": last])
    }
}

/// A past question from the agent, unfolded from its line in the chat (answered or closed): a quiet outline. Open
/// questions are in the dock (Dock.swift).
struct AskCard: View {
    let event: ChatEvent
    /// Shared server: the owner of a teammate's task ("Asked Alice"); nil for my own tasks.
    var owner: String? = nil
    /// Shared server: who answered, when it was not me ("Answered by Alice").
    var answeredBy: String? = nil
    /// How it was answered: the picked option is ticked, the note shows below the options.
    var answer: PastAnswer? = nil
    /// Folds it back to its line in the chat.
    var fold: (() -> Void)? = nil

    private var title: String { event.closed != nil ? tr("No longer needed") : (owner.map { tr("Asked {name}", ["name": $0]) } ?? tr("Asked you")) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                CardHead(icon: "questionmark", title: title, strong: false)
                Spacer(minLength: 8)
                if let answeredBy, event.closed == nil { Text(tr("Answered by {name}", ["name": answeredBy])).font(.caption).foregroundStyle(Palette.inkFaint) }
                if let fold {
                    Button(action: fold) {
                        Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(Palette.inkFaint)
                    }
                    .buttonStyle(.plain).accessibilityLabel(tr("Fold the card"))
                }
            }
            Markdown(text: event.question ?? "").font(.body.weight(.medium))
            if let why = event.closed, !why.isEmpty {
                Text(why).font(.footnote).foregroundStyle(Palette.inkMuted)
            }
            if let c = event.context, !c.isEmpty {
                Markdown(text: c).font(.subheadline).foregroundStyle(Palette.inkMuted)
            }
            // The options as they were, the picked one ticked; the note or "answered below" after them.
            let opts = (event.options ?? []).enumerated().filter { !$0.element.isRemind }
            if !opts.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(opts, id: \.offset) { i, o in
                        let on = answer?.picked.contains(i) == true
                        HStack(spacing: 8) {
                            Image(systemName: on ? "checkmark" : "circle.fill").font(.system(size: on ? 11 : 5, weight: .bold))
                                .frame(width: 14).foregroundStyle(on ? Palette.ink : Palette.line)
                            Text(o.label).font(.subheadline.weight(on ? .semibold : .regular)).foregroundStyle(on ? Palette.ink : Palette.inkFaint)
                        }
                    }
                }
            }
            if event.closed == nil, event.approval?.done != nil {
                Label(tr("Approved with your passkey"), systemImage: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(Palette.ink)
            } else if event.closed == nil, let a = answer {
                if !a.picked.isEmpty {
                    if !a.note.isEmpty {
                        Text(a.note).font(.subheadline).foregroundStyle(Palette.inkMuted)
                            .padding(.leading, 10).overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: 2) }
                    }
                } else {
                    Text(tr("You replied below")).font(.footnote).foregroundStyle(Palette.inkMuted)
                }
            }
            // Video, links and commands stay after the answer, as on the Mac; only the answer buttons go.
            MediaList(paths: event.mediaPaths)
            LinkChips(links: event.plainLinks)
            if let cmds = event.commands, !cmds.isEmpty { CommandList(commands: cmds) }
        }
        .modifier(CardChrome())
    }
}

/// A past done card, unfolded from its line in the chat: the summary, the to-dos as they were ticked and the picked
/// next steps. The open done card is in the dock (Dock.swift `DockDoneCard`).
struct DoneCard: View {
    let event: ChatEvent

    private var steps: [NextStep] { event.nextSteps ?? [] }
    private var todos: [TodoItem] { event.todos ?? [] }
    private var openTodos: Int { todos.filter { $0.done != true }.count }
    /// The indexes of every picked step of an answered card (several when they were sent together).
    private var picked: [Int] {
        let many = event.chosenMany ?? []
        return many.isEmpty ? (event.chosen.map { [$0] } ?? []) : many
    }

    /// The first sentence of a summary as plain text, for a one-line preview (web/Chat.tsx `headline`).
    static func headline(_ md: String) -> String {
        let line = md.split(separator: "\n").lazy.map { l in
            String(l).replacingOccurrences(of: #"^[#>*\-\s]+"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
                .replacingOccurrences(of: #"[*_`]"#, with: "", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces)
        }.first { !$0.isEmpty } ?? ""
        if let r = line.range(of: #"^.+?[.!?](?=\s|$)"#, options: .regularExpression) { return String(line[r]) }
        return line
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            CardHead(icon: "checkmark", title: tr("Done"), strong: false)
            Markdown(text: event.summary ?? "").font(.callout)
            MediaList(paths: event.mediaPaths)
            LinkChips(links: event.plainLinks)
            if !todos.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(openTodos > 0 ? tr("Your to-dos · {n} open", ["n": openTodos]) : tr("Your to-dos · all done"))
                        .font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                    ForEach(Array(todos.enumerated()), id: \.offset) { _, t in
                        let done = t.done == true
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: done ? "checkmark.square.fill" : "square")
                                .foregroundStyle(done ? Palette.ink : Palette.inkMuted)
                            Text(t.text).font(.callout).multilineTextAlignment(.leading)
                                .strikethrough(done).foregroundStyle(done ? Palette.inkMuted : Palette.ink)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 12).padding(.vertical, 9)
                        .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            }
            // The next steps as they were offered, not tappable; the picked one(s) ticked (as AskCard's options).
            if !steps.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(tr("Next steps")).font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                    ForEach(Array(steps.enumerated()), id: \.offset) { i, c in
                        let on = picked.contains(i)
                        HStack(spacing: 8) {
                            Image(systemName: on ? "checkmark" : "circle.fill").font(.system(size: on ? 11 : 5, weight: .bold))
                                .frame(width: 14).foregroundStyle(on ? Palette.ink : Palette.line)
                            Text(c.label + (c.kind == "new" ? " · " + tr("new task") : c.kind == "remind" ? " · " + tr("reminder") : ""))
                                .font(.subheadline.weight(on ? .semibold : .regular)).foregroundStyle(on ? Palette.ink : Palette.inkFaint)
                        }
                    }
                }
            }
        }
        .modifier(CardChrome())
    }
}

/// Past cards in the chat are a thin outline; the open ones are raised in the dock.
struct CardChrome: ViewModifier {
    func body(content: Content) -> some View {
        content.padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
            .opacity(0.85)
    }
}

struct CommandList: View {
    let commands: [CommandItem]
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(commands, id: \.self) { c in
                VStack(alignment: .leading, spacing: 4) {
                    Text(c.where == "mac" ? tr("On your computer · {label}", ["label": c.label]) : c.label).font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                    Text(c.command).font(.caption.monospaced()).textSelection(.enabled)
                        .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 8))
                }
            }
            if commands.contains(where: { $0.where == "mac" }) {
                Text(tr("Runs on your computer after your OK (the card's buttons, or Run on computer on the web). Approved while the computer is offline, it runs when the computer is back.")).font(.caption2).foregroundStyle(Palette.inkFaint)
            }
            if commands.contains(where: { $0.where != "mac" }) {
                Text(tr("Commands run {where}, not on this device.", ["where": Host.on])).font(.caption2).foregroundStyle(Palette.inkFaint)
            }
        }
    }
}

// MARK: - Media (walkthrough videos and screenshots from the Mac), as in the Mac app

enum Media {
    static let exts: Set<String> = ["mp4", "webm", "mov", "png", "jpg", "jpeg", "gif", "webp"]
    static func isMedia(_ p: String) -> Bool { exts.contains((p as NSString).pathExtension.lowercased()) }
    static func isVideo(_ p: String) -> Bool { ["mp4", "webm", "mov"].contains((p as NSString).pathExtension.lowercased()) }

    static func unique(_ paths: [String]) -> [String] {
        var seen = Set<String>()
        return paths.filter { seen.insert($0).inserted }
    }

    /// Video and image paths written in a message ("Video: /Users/…/ui-walkthroughs/…/walkthrough.mp4", also file:// links).
    /// Only the folders the Mac serves (~/ui-walkthroughs, ~/.taskdesk/uploads).
    static func inText(_ text: String) -> [String] {
        guard text.contains("ui-walkthroughs") || text.contains(".taskdesk/uploads") else { return [] }
        let re = /(?:file:\/\/)?(\/Users\/[^\/\s]+\/(?:ui-walkthroughs|\.taskdesk\/uploads)\/[^\s)\]"'`<>]+?\.(?i:mp4|webm|mov|png|jpe?g|gif|webp))(?=$|[\s)\]"'`<>.,;:!?])/
        return unique(text.matches(of: re).map { String($0.1).removingPercentEncoding ?? String($0.1) })
    }
}

extension ChatEvent {
    /// The card's media plus file:// links to a video or image (as on the Mac).
    var mediaPaths: [String] {
        let fromLinks = (links ?? []).filter { $0.url.hasPrefix("file://") && Media.isMedia($0.url) }
            .map { String($0.url.dropFirst("file://".count)).removingPercentEncoding ?? String($0.url.dropFirst("file://".count)) }
        return Media.unique((media ?? []) + fromLinks)
    }

    /// Links without the ones shown as media.
    var plainLinks: [LinkItem] { (links ?? []).filter { !($0.url.hasPrefix("file://") && Media.isMedia($0.url)) } }
}

/// The file list the Mac composer appends to a message ("Attached files …").
enum Attachments {
    static let marker = "Attached files (open them with the Read tool):"
    /// A file line's image number ("/x.png (image #2)", web/imagerefs.ts): not part of the path.
    private static let numbered = #/^(.*\S)\s+\(image #(\d+)\)$/#
    /// The typed text, the files, and which file each "[image #n]" in the text names.
    static func split(_ text: String) -> (body: String, files: [String], refs: [Int: String]) {
        guard let r = text.range(of: marker) else { return (text, [], [:]) }
        var refs: [Int: String] = [:]
        let files = text[r.upperBound...].split(separator: "\n")
            .map { line -> String in
                let l = line.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: #"^- "#, with: "", options: .regularExpression)
                guard let m = l.wholeMatch(of: numbered), let n = Int(m.2) else { return l }
                refs[n] = String(m.1)
                return String(m.1)
            }
            .filter { !$0.isEmpty }
        return (String(text[..<r.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines), files, refs)
    }

    /// The scheme of an image label's link inside a message ("taskdesk-image://2").
    static let refScheme = "taskdesk-image"
    /// One piece of a message with image chips: a word with its spaces (keeps its Markdown styling), a line break, or a chip.
    enum RefPiece: Equatable { case text(AttributedString), lineBreak, chip(Int) }

    /// The rendered text cut into words, line breaks and the chips of the image links `refMarkdown` made.
    static func refPieces(_ a: AttributedString) -> [RefPiece] {
        var out: [RefPiece] = []
        for run in a.runs {
            if let url = run.link, url.scheme == refScheme, let n = Int(url.host() ?? "") { out.append(.chip(n)); continue }
            let part = a[run.range]
            var start = part.startIndex
            var i = part.startIndex
            var inSpaces = false
            func flush(_ end: AttributedString.Index) { if start < end { out.append(.text(AttributedString(part[start..<end]))) }; start = end }
            while i < part.endIndex {
                let c = part.characters[i]
                let next = part.characters.index(after: i)
                if c == "\n" { flush(i); out.append(.lineBreak); start = next; inSpaces = false }
                else if c == " " { inSpaces = true }
                else if inSpaces { flush(i); inSpaces = false }
                i = next
            }
            flush(part.endIndex)
        }
        return out
    }

    /// The text with each "[image #n]" of an attached image as a Markdown link, so it becomes one tappable run.
    static func refMarkdown(_ body: String, numbers: Set<Int>) -> String {
        body.replacing(#/\[image #(\d+)\]/#) { m in
            guard let n = Int(m.1), numbers.contains(n) else { return String(m.0) }
            return "[image #\(n)](\(refScheme)://\(n))"
        }
    }
}

/// A sent message's text with each "[image #n]" as a chip: the image's thumbnail and "image #n" on the card colour with
/// a hairline, like the web and Conductor. A tap on a chip opens that image full screen among the message's media.
/// Text cannot hold a view, so the words and chips flow in lines of their own (`WordFlow`).
struct RefText: View {
    let text: String
    let refs: [Int: String]
    /// The message's media, in the order the viewer swipes through them.
    let paths: [String]
    // Not observed: the store's every change (each list poll) built every chip again. Only its api is needed, on load.
    @State private var thumbs: [Int: UIImage] = [:]
    @State private var open: Int?

    var body: some View {
        WordFlow {
            ForEach(Array(Attachments.refPieces(Markdown.inline(Attachments.refMarkdown(text, numbers: Set(refs.keys)))).enumerated()), id: \.offset) { _, piece in
                switch piece {
                case let .text(t): Text(t)
                case .lineBreak: Color.clear.frame(width: 0, height: 0).layoutValue(key: LineBreakKey.self, value: true)
                case let .chip(n): chip(n)
                }
            }
        }
        // Links follow the chat's openURL (TaskDetailView `openLink`: a server path opens its preview, #1413).
        .fullScreenCover(item: Binding(get: { open.map(Opened.init) }, set: { open = $0?.id })) { o in
            MediaViewer(paths: paths, index: o.id)
        }
        .task(id: refs) {
            guard let api = Store.live?.api else { return }
            for (n, p) in refs.sorted(by: { $0.key < $1.key }) where thumbs[n] == nil {
                if let img = await MediaCache.image(p, api: api) { thumbs[n] = img }
            }
        }
    }

    private func chip(_ n: Int) -> some View {
        Button {
            if let p = refs[n], let i = paths.firstIndex(of: p) { open = i }
        } label: {
            HStack(spacing: 4) {
                Group {
                    if let img = thumbs[n] { Image(uiImage: img).resizable().scaledToFill() } else { Palette.surfaceStrong }
                }
                .frame(width: 18, height: 14)
                .clipShape(RoundedRectangle(cornerRadius: 3, style: .continuous))
                Text(tr("image #{n}", ["n": n])).font(.subheadline.weight(.medium))
            }
            .padding(.horizontal, 5).padding(.vertical, 2)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Palette.inkFaint.opacity(0.35), lineWidth: 1))
            .padding(.horizontal, 1)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tr("Image {n}", ["n": n]))
        .accessibilityHint(tr("Opens the image full screen"))
    }
    private struct Opened: Identifiable { let id: Int }
}

/// Marks a forced line break in a `WordFlow`.
struct LineBreakKey: LayoutValueKey { static let defaultValue = false }

/// Words and chips in lines like text: each piece goes on the line while it fits, lines sit on their text baseline.
struct WordFlow: Layout {
    var lineSpacing: CGFloat = 2

    private struct Row { var items: [(index: Int, size: CGSize, ascent: CGFloat)] = []; var width: CGFloat = 0; var ascent: CGFloat = 0; var descent: CGFloat = 0 }

    private func rows(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var out: [Row] = [Row()]
        for (i, v) in subviews.enumerated() {
            if v[LineBreakKey.self] { out.append(Row()); continue }
            var size = v.sizeThatFits(.unspecified)
            if size.width > width { size = v.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if out[out.count - 1].width + size.width > width, !out[out.count - 1].items.isEmpty { out.append(Row()) }
            let d = v.dimensions(in: ProposedViewSize(size))
            let ascent = d[VerticalAlignment.firstTextBaseline]
            var r = out[out.count - 1]
            r.items.append((i, size, ascent))
            r.width += size.width
            r.ascent = max(r.ascent, ascent)
            r.descent = max(r.descent, size.height - ascent)
            out[out.count - 1] = r
        }
        return out
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rs = rows(subviews, width: proposal.width ?? .infinity)
        let h = rs.reduce(0) { $0 + $1.ascent + $1.descent } + lineSpacing * CGFloat(max(0, rs.count - 1))
        return CGSize(width: rs.map(\.width).max() ?? 0, height: h)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for r in rows(subviews, width: bounds.width) {
            var x = bounds.minX
            for it in r.items {
                subviews[it.index].place(at: CGPoint(x: x, y: y + r.ascent - it.ascent), proposal: ProposedViewSize(it.size))
                x += it.size.width
            }
            y += r.ascent + r.descent + lineSpacing
        }
    }
}

struct MediaList: View {
    let paths: [String]
    /// The image or video open full screen (its index in `paths`).
    @State private var open: Int?
    var body: some View {
        if !paths.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(paths.enumerated()), id: \.element) { i, p in MediaView(path: p) { open = i } }
            }
            .fullScreenCover(item: Binding(get: { open.map(Opened.init) }, set: { open = $0?.id })) { o in
                MediaViewer(paths: paths, index: o.id)
            }
            #if DEBUG
            // Simulator walkthroughs: `-demoViewer <index>` opens the first media list of the open task full screen, once.
            .task {
                guard let i = UserDefaults.standard.string(forKey: "demoViewer"), let n = Int(i), paths.indices.contains(n) else { return }
                try? await Task.sleep(for: .seconds(2))
                if !MediaViewer.demoShown { open = n }
            }
            #endif
        }
    }
    private struct Opened: Identifiable { let id: Int }
}

/// A video (inline player, starts on tap) or an image, with its name below, like the Mac. A tap on the image, or the
/// expand button on a video, opens it full screen.
struct MediaView: View {
    let path: String
    var onOpen: () -> Void = {}
    // The store is not observed (Store.live, only for its api): each list poll redrew every picture of the chat.
    @State private var image: UIImage?
    @State private var player: AVPlayer?
    /// Plays the video's sound also with the silent switch on, while it plays (MediaAudio).
    @State private var sound: VideoSound?
    @State private var aspect: CGFloat = 16 / 10

    init(path: String, onOpen: @escaping () -> Void = {}) {
        self.path = path
        self.onOpen = onOpen
        // Loaded images stay in memory, so a card that moves in the chat shows its image at once, at the same height.
        if let img = MediaCache.cached(path) {
            _image = State(initialValue: img)
            if img.size.height > 0 { _aspect = State(initialValue: img.size.width / img.size.height) }
        } else if let a = MediaCache.aspect(path) {
            // Let go of to save memory but seen before: its place keeps the image's height while it loads again.
            _aspect = State(initialValue: a)
        }
    }
    @State private var failed = false

    private var name: String { path.split(separator: "/").suffix(2).joined(separator: "/") }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Group {
                if Media.isVideo(path) {
                    if let player {
                        VideoPlayer(player: player).aspectRatio(aspect, contentMode: .fit)
                            .overlay(alignment: .topTrailing) {
                                Button { player.pause(); onOpen() } label: {
                                    Image(systemName: "arrow.up.left.and.arrow.down.right").font(.system(size: 13, weight: .semibold))
                                        .foregroundStyle(.white).frame(width: 32, height: 32).background(.black.opacity(0.45), in: Circle())
                                }
                                .padding(8)
                                .accessibilityLabel(tr("Full screen"))
                            }
                    } else {
                        Palette.surfaceHover.aspectRatio(aspect, contentMode: .fit).overlay { ProgressView() }
                    }
                } else if let image {
                    Image(uiImage: image).resizable().interpolation(.high).antialiased(true).scaledToFit()
                        .contentShape(Rectangle())
                        .onTapGesture { onOpen() }
                        .accessibilityAddTraits(.isButton)
                        .accessibilityHint(tr("Opens the image full screen"))
                } else {
                    Palette.surfaceHover.aspectRatio(aspect, contentMode: .fit).overlay { failed ? AnyView(Image(systemName: "photo").foregroundStyle(Palette.inkFaint)) : AnyView(ProgressView()) }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: 420)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
            Text(name).font(.caption2).foregroundStyle(Palette.inkFaint).lineLimit(1).truncationMode(.middle)
        }
        .task(id: path) { Media.isVideo(path) ? await loadVideo() : await loadImage() }
    }

    private func loadVideo() async {
        guard player == nil, let api = Store.live?.api, let asset = MediaCache.asset(path, api: api) else { return }
        if let track = try? await asset.loadTracks(withMediaType: .video).first, let size = try? await track.load(.naturalSize),
           let t = try? await track.load(.preferredTransform) {
            let s = size.applying(t)
            if abs(s.height) > 0 { aspect = abs(s.width) / abs(s.height) }
        }
        let p = AVPlayer(playerItem: AVPlayerItem(asset: asset))
        await p.seek(to: CMTime(seconds: 0.5, preferredTimescale: 600)) // a frame as the poster, as on the computer
        player = p
        sound = VideoSound(p)
    }

    private func loadImage() async {
        guard image == nil, let api = Store.live?.api else { return }
        if let img = await MediaCache.image(path, api: api) {
            image = img
            if img.size.height > 0 { aspect = img.size.width / img.size.height }
        } else {
            failed = true
        }
    }
}

/// A message's long-press menu: Reply (quote it above the reply box) and Copy. Without Reply the view stays as it is.
private struct ReplyMenu: ViewModifier {
    let reply: (() -> Void)?
    let copy: String
    @ViewBuilder func body(content: Content) -> some View {
        if let reply {
            content.contextMenu {
                Button(tr("Reply"), systemImage: "arrowshape.turn.up.left", action: reply)
                Button(tr("Copy"), systemImage: "doc.on.doc") { UIPasteboard.general.string = copy }
            }
        } else {
            content
        }
    }
}

extension View {
    func replyMenu(_ reply: (() -> Void)?, copy: String) -> some View { modifier(ReplyMenu(reply: reply, copy: copy)) }
    /// Text the person can select, unless the message has a long-press menu of its own (it has Copy then).
    @ViewBuilder func selectableUnless(_ menu: Bool) -> some View {
        if menu { self } else { textSelection(.enabled) }
    }
}

/// The text in the reply box, saved per task, so it stays when you leave the task or the app (also after the app was closed).
/// The text in a task's reply box, saved as it is typed (Drafts). Observed only by the reply box (DraftObserving).
@MainActor final class DraftBox: ObservableObject {
    let taskId: String
    @Published var text: String {
        didSet { if text != oldValue { Drafts.set(taskId, text) } }
    }
    init(taskId: String) {
        self.taskId = taskId
        text = Drafts.get(taskId)
    }
}

/// Builds its content again when the reply box's text changes, and only that part of the screen.
struct DraftObserving<Content: View>: View {
    @ObservedObject var box: DraftBox
    @ViewBuilder var content: () -> Content
    var body: some View { content() }
}

enum Drafts {
    private static func key(_ taskId: String) -> String { "draft.\(taskId)" }
    static func get(_ taskId: String) -> String { UserDefaults.standard.string(forKey: key(taskId)) ?? "" }
    /// Text that was not sent goes back into the saved draft, in front of what is there (the task's screen may be closed).
    static func restore(_ taskId: String, _ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines), now = get(taskId)
        guard !t.isEmpty, !now.contains(t) else { return }
        set(taskId, now.isEmpty ? text : text + "\n\n" + now)
    }
    static func set(_ taskId: String, _ text: String) {
        if text.isEmpty { UserDefaults.standard.removeObject(forKey: key(taskId)) } else { UserDefaults.standard.set(text, forKey: key(taskId)) }
    }
}

/// Reminder times on cards, as in web/when.ts: the four quick picks, and the agent's `at` ("+2h", an ISO time; words
/// such as "mon 9:00" the Mac resolves, so they show as written).
enum RemindTime {
    static func presets(_ now: Date = Date()) -> [(label: String, at: Double)] {
        let cal = Calendar.current
        let ms = now.timeIntervalSince1970 * 1000
        let tomorrow = cal.date(bySettingHour: 9, minute: 0, second: 0, of: cal.date(byAdding: .day, value: 1, to: now)!)!
        var monday = cal.nextDate(after: now, matching: DateComponents(weekday: 2), matchingPolicy: .nextTime)!
        monday = cal.date(bySettingHour: 9, minute: 0, second: 0, of: monday)!
        return [(tr("In 1 h"), ms + 3_600_000), (tr("In 3 h"), ms + 3 * 3_600_000), (tr("Tomorrow 9:00"), tomorrow.timeIntervalSince1970 * 1000), (tr("Monday 9:00"), monday.timeIntervalSince1970 * 1000)]
    }

    /// Next Monday 9:00 in ms (the Later menu's preset; on a Monday the one a week on, as Android's RemindTimes).
    static func nextMonday(_ now: Date = Date()) -> Double { presets(now)[3].at }

    /// The time an agent's `at` means now, in ms; nil when only the Mac can read it.
    static func of(_ at: String, now: Date = Date()) -> Double? {
        let s = at.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("+") {
            let body = s.dropFirst().trimmingCharacters(in: .whitespaces).lowercased()
            let num = body.prefix { $0.isNumber || $0 == "." }
            let unit = body.dropFirst(num.count).trimmingCharacters(in: .whitespaces)
            let secs: Double? = switch unit { case "w": 7 * 86_400; case "d": 86_400; case "h": 3_600; case "m", "min": 60; default: nil }
            if let n = Double(num), n > 0, let secs {
                // Whole days or weeks land at 9:00 that day (web/when.ts remindAtOf); minutes and hours from now.
                if (unit == "d" || unit == "w"), n == n.rounded(),
                   let nine = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: now.addingTimeInterval(n * secs)) {
                    return nine.timeIntervalSince1970 * 1000
                }
                return now.timeIntervalSince1970 * 1000 + n * secs * 1000
            }
            return nil
        }
        let iso = ISO8601DateFormatter()
        if let d = iso.date(from: s) { return d.timeIntervalSince1970 * 1000 }
        return nil
    }

    static func text(_ ms: Double) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let cal = Calendar.current
        let locale = L10n.shared.locale
        let time = d.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(locale))
        if cal.isDateInToday(d) { return tr("today {time}", ["time": time]) }
        if cal.isDateInTomorrow(d) { return tr("tomorrow {time}", ["time": time]) }
        return d.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).hour().minute().locale(locale))
    }

    /// The tag on an agent's remind button: its time, or what the agent wrote.
    static func tag(_ at: String?) -> String { at.flatMap { of($0) }.map(text) ?? at ?? "" }
}


/// Under a queued reply: "Queued", then Send now (stop the agent's step, deliver now) and Cancel.
struct QueuedBar: View {
    /// Send now was tapped: the agent's step is being stopped; no buttons any more.
    var sendingNow = false
    let sendNow: (() -> Void)?
    let cancel: (() -> Void)?

    var body: some View {
        if sendingNow {
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text(tr("Sending now…")).font(.caption.weight(.medium)).foregroundStyle(Palette.inkMuted)
            }
            .padding(.vertical, 5)
            .accessibilityLabel(tr("Sending now: the agent's current step is being stopped"))
        } else { buttons }
    }

    private var buttons: some View {
        HStack(spacing: 6) {
            Text(tr("Queued")).font(.caption2.weight(.medium)).foregroundStyle(Palette.inkFaint)
                .padding(.horizontal, 7).padding(.vertical, 3)
                .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 1))
            if let sendNow {
                Button(tr("Send now"), action: sendNow)
                    .font(.caption.weight(.semibold)).foregroundStyle(Palette.ink)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(Palette.surfaceStrong, in: Capsule())
                    .accessibilityHint(tr("Stops the agent's current step and sends this now"))
            }
            if let cancel {
                Button(tr("Cancel"), action: cancel)
                    .font(.caption).foregroundStyle(Palette.inkMuted)
                    .padding(.horizontal, 8).padding(.vertical, 5)
                    .accessibilityHint(tr("Takes this message back before the agent reads it"))
            }
        }
        .buttonStyle(.plain)
    }
}

/// "Remind at…": a day and a time of the person's choosing (the quick picks are 1 h, 3 h, tomorrow 9:00 and Monday 9:00).
struct RemindPicker: View {
    let set: (Date) -> Void
    @State private var date = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0,
                                                     of: Calendar.current.date(byAdding: .day, value: 1, to: Date())!)!
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                DatePicker(tr("Remind me"), selection: $date, in: Date()..., displayedComponents: [.date, .hourAndMinute])
                    .datePickerStyle(.graphical)
                    .environment(\.locale, L10n.shared.locale)
                Text(tr("The task leaves your list until then, then comes back.")).font(.footnote).foregroundStyle(Palette.inkMuted)
            }
            .navigationTitle(tr("Remind at"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Set")) { set(date); dismiss() }.disabled(date <= Date())
                }
            }
        }
    }
}

/// A Bot's stat tiles under the topic (the web's BotTiles): outcome, shipped, company spend, wake-ups.
struct BotTiles: View {
    let b: BotStats
    /// A tap opens the Bot's page: a chevron says so.
    var more = false
    var body: some View {
        HStack(spacing: 8) {
            tile(tr("Outcome"), b.bot.metric?.text ?? b.stateText)
            tile(tr("Shipped"), b.shipped == 1 ? tr("{n} PR", ["n": b.shipped]) : tr("{n} PRs", ["n": b.shipped]))
            tile(tr("Spend"), b.budget > 0 ? "\(BotStats.money(b.spent)) / \(BotStats.money(b.budget))" : BotStats.money(b.spent), warn: b.budgetState != "ok" && b.budget > 0)
            tile(tr("Next"), b.working ? tr("now") : b.nextWake.map(BotStats.when) ?? tr("none"))
            if more { Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Palette.inkFaint) }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background {
            Palette.bg.overlay(alignment: .bottom) { Rectangle().fill(Palette.line).frame(height: 0.5) }
        }
    }
    private func tile(_ head: String, _ value: String, warn: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(head).font(.caption2).foregroundStyle(Palette.inkFaint).lineLimit(1)
            Text(value).font(.caption.weight(.semibold)).foregroundStyle(warn ? Palette.danger : Palette.ink).lineLimit(2).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
    }
}

/// No title in the navigation bar (the chat's topic bar shows it whole). iOS 18 removes it; iOS 17 keeps an empty
/// principal item in its place (TaskDetailView's toolbar).
private struct NoBarTitle: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18, *) { content.toolbar(removing: .title) } else { content }
    }
}

/// Which model the task runs on: Automatic, or one model of a provider (GET /api/models), grouped by provider; the
/// current one ticked. The same picker as Android's ModelDialog; a pick posts the task action `model`.
struct ModelPicker: View {
    let task: TaskItem
    let api: API
    let onPick: (_ provider: String, _ model: String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var models: [ModelItem]?
    @State private var names: [String: String] = [:]
    @State private var failed: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    row(tr("Automatic"), sub: tr("Taskdesk picks per turn"), on: task.route != nil) { onPick("auto", nil) }
                }
                if let models {
                    ForEach(groups(models), id: \.0) { prov, list in
                        Section(names[prov] ?? prov) {
                            ForEach(list, id: \.key) { m in
                                row(m.name, sub: nil, on: task.route == nil && (task.provider ?? "claude") == prov && task.model == m.id) { onPick(prov, m.id) }
                            }
                        }
                    }
                } else if let failed {
                    Text(failed).foregroundStyle(.secondary)
                } else {
                    HStack { ProgressView(); Text(tr("Loading…")).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle(tr("Model"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("Close")) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .task {
            do { models = try await api.models() } catch { failed = tr("Could not load the models: {error}", ["error": error.localizedDescription]) }
            // The providers' names for the headings ("OpenRouter", "Google Antigravity"); the ids when they do not load.
            if let p = try? await api.providers() { names = Dictionary(p.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a }) }
        }
    }

    /// The models by provider, in the order the server lists them.
    private func groups(_ list: [ModelItem]) -> [(String, [ModelItem])] {
        var order: [String] = []
        var by: [String: [ModelItem]] = [:]
        for m in list {
            if by[m.provider] == nil { order.append(m.provider) }
            by[m.provider, default: []].append(m)
        }
        return order.map { ($0, by[$0]!) }
    }

    private func row(_ label: String, sub: String?, on: Bool, _ pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).foregroundStyle(Palette.ink)
                    if let sub { Text(sub).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                if on { Image(systemName: "checkmark").foregroundStyle(Palette.ink) }
            }
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
