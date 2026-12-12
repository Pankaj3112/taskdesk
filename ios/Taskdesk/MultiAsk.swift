import SwiftUI

// A card with several questions (ask_user `more`), like the web's DockPages (web/multiask.ts): one page per question
// ("1 of 3"), radio buttons or tick boxes, "Other" with a text field, Skip, and Next / Submit. All answers go to the
// agent as one message in the web's format. The rules run every case of web/multiask.cases.json (MultiAskTests).

/// One question of the card (ask_user `more`, and the card's own question as page 1).
struct AskPage: Codable, Hashable {
    var question: String
    var options: [Option]
    var multi: Bool?
}

/// One page's state: the picked option indices, the Other text (`other` non-nil: Other is picked) and Skip.
struct AskPageState: Equatable {
    var picked: [Int] = []
    var other: String? = nil
    var skipped = false
}

enum MultiAsk {
    /// The pages of a card: its own question first (reminders are not answers), then the `more` questions.
    static func pages(question: String, options: [Option], multi: Bool?, more: [AskPage]?) -> [AskPage] {
        let own = AskPage(question: question, options: options.filter { !$0.isRemind }, multi: multi)
        return [own] + (more ?? []).map { AskPage(question: $0.question, options: $0.options.filter { !$0.isRemind }, multi: $0.multi) }
    }

    static func pages(_ e: ChatEvent) -> [AskPage] { pages(question: e.question ?? "", options: e.options ?? [], multi: e.multi, more: e.more) }

    /// A card that shows as pages: it has `more` questions and options of its own (web Dock.tsx `paged`).
    static func paged(_ e: ChatEvent) -> Bool { !(e.more ?? []).isEmpty && (e.options ?? []).contains { !$0.isRemind } && e.proposal == nil }

    /// Picks option `i` (or Other, i = -1): a single-choice page keeps only it, a multi page toggles it.
    static func pick(_ page: AskPage, _ s: AskPageState, _ i: Int) -> AskPageState {
        if page.multi != true {
            return i < 0 ? AskPageState(picked: [], other: s.other ?? "", skipped: false) : AskPageState(picked: [i], other: nil, skipped: false)
        }
        var n = s
        n.skipped = false
        if i < 0 { n.other = s.other == nil ? "" : nil; return n }
        n.picked = s.picked.contains(i) ? s.picked.filter { $0 != i } : (s.picked + [i]).sorted()
        return n
    }

    private static func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// A page counts as answered when it has a pick, a written Other, or was skipped.
    static func answered(_ s: AskPageState) -> Bool { s.skipped || !s.picked.isEmpty || !trim(s.other ?? "").isEmpty }

    /// What one page says: the picks' replies (or labels), the Other text, or "(skipped)".
    static func answer(_ page: AskPage, _ s: AskPageState) -> String {
        if s.skipped || !answered(s) { return "(skipped)" }
        var parts = s.picked.compactMap { page.options[safe: $0] }.map { trim(($0.reply?.isEmpty == false ? $0.reply! : $0.label)) }
        if let o = s.other, !trim(o).isEmpty { parts.append(trim(o)) }
        return parts.joined(separator: "; ")
    }

    private static func strip(_ q: String) -> String {
        q.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    /// The one message to the agent: each question with its answer.
    static func text(_ pages: [AskPage], _ states: [AskPageState]) -> String {
        pages.enumerated().map { i, p in "\(i + 1). \(strip(p.question))\n→ \(answer(p, states[safe: i] ?? AskPageState()))" }.joined(separator: "\n\n")
    }

    /// The message Submit sends for this card (`text`): it repeats the questions, so it holds a "?" but answers the
    /// card; never a side question (web/multiask.ts `isPagedAnswer`).
    static func isPagedAnswer(_ e: ChatEvent, _ text: String) -> Bool {
        guard !(e.more ?? []).isEmpty else { return false }
        return text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("1. \(strip(e.question ?? ""))\n→ ")
    }
}

/// The pages of a several-questions card in the dock: the question, "‹ 1 of 3 ›", the options as radio buttons or
/// tick boxes, Other with a text field, Skip, and Next / Submit. Submit sends once.
struct DockPages: View {
    let event: ChatEvent
    let send: (String) -> Void
    @State private var at = 0
    @State private var states: [AskPageState] = []
    @State private var sent = false
    @FocusState private var otherFocused: Bool

    private var pages: [AskPage] { MultiAsk.pages(event) }

    var body: some View {
        let pages = pages
        let idx = min(at, pages.count - 1)
        let page = pages[idx]
        let st = states[safe: idx] ?? AskPageState()
        let last = idx == pages.count - 1
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(Markdown.inline(page.question)).font(.body.weight(.semibold)).foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { go(-1) } label: { Image(systemName: "chevron.left").frame(width: 32, height: 32).contentShape(Rectangle()) }
                    .disabled(idx == 0).opacity(idx == 0 ? 0.3 : 1).accessibilityLabel(tr("Previous question"))
                Text(tr("{n} of {count}", ["n": idx + 1, "count": pages.count])).font(.caption.monospacedDigit()).foregroundStyle(Palette.inkMuted)
                Button { go(1) } label: { Image(systemName: "chevron.right").frame(width: 32, height: 32).contentShape(Rectangle()) }
                    .disabled(last).opacity(last ? 0.3 : 1).accessibilityLabel(tr("Next question"))
            }
            .foregroundStyle(Palette.ink)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(page.options.enumerated()), id: \.offset) { k, o in
                    row(page, st, k, label: o.label, description: o.description)
                }
                row(page, st, -1, label: tr("Other"), description: nil)
                if st.other != nil {
                    TextField(tr("Write your own answer"), text: Binding(get: { st.other ?? "" }, set: { v in update { $0.other = v } }), axis: .vertical)
                        .lineLimit(1...6)
                        .focused($otherFocused)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
                        .onAppear { otherFocused = true }
                }
            }
            HStack(spacing: 8) {
                Spacer()
                Button { next(skip: true) } label: {
                    Text(tr("Skip")).font(.subheadline.weight(.medium)).padding(.horizontal, 14).frame(height: 34)
                        .background(Palette.surfaceHover, in: Capsule())
                        .foregroundStyle(Palette.ink)
                }
                .buttonStyle(PressableStyle())
                .disabled(sent)
                    .accessibilityHint(tr("Skip this question"))
                Button { next(skip: false) } label: {
                    Text(sent ? tr("Sent") : last ? tr("Submit") : tr("Next##step"))
                        .font(.subheadline.weight(.semibold)).padding(.horizontal, 16).frame(height: 34)
                        .background(Palette.ink, in: Capsule())
                        .foregroundStyle(Palette.onInk)
                }
                .buttonStyle(PressableStyle())
                .disabled(!MultiAsk.answered(st) || sent)
                .opacity(!MultiAsk.answered(st) || sent ? 0.45 : 1)
            }
        }
        .onAppear { if states.count != pages.count { states = pages.map { _ in AskPageState() } } }
    }

    @ViewBuilder private func row(_ page: AskPage, _ st: AskPageState, _ k: Int, label: String, description: String?) -> some View {
        let on = k < 0 ? st.other != nil : st.picked.contains(k)
        let multi = page.multi == true
        Button { withAnimation(.snappy) { update { $0 = MultiAsk.pick(page, $0, k) } } } label: {
            HStack(alignment: .center, spacing: 10) {
                Image(systemName: multi ? (on ? "checkmark.square.fill" : "square") : (on ? "largecircle.fill.circle" : "circle"))
                    .font(.system(size: 18)).foregroundStyle(on ? Palette.ink : Palette.inkFaint)
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).font(.subheadline.weight(.semibold)).multilineTextAlignment(.leading)
                        .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                    if let d = description, !d.isEmpty {
                        Text(d).font(.caption).opacity(0.72).multilineTextAlignment(.leading)
                            .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .foregroundStyle(Palette.ink)
            .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(on ? Palette.ink : Palette.line, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// Changes the shown page's state (from the newest state: two quick taps in a row both count).
    private func update(_ f: (inout AskPageState) -> Void) {
        let n = pages.count
        if states.count != n { states = Array(repeating: AskPageState(), count: n) }
        let i = min(at, n - 1)
        f(&states[i])
    }

    private func go(_ dir: Int) {
        otherFocused = false
        at = max(0, min(pages.count - 1, at + dir))
    }

    private func next(skip: Bool) {
        guard !sent else { return }
        if skip { update { $0 = AskPageState(skipped: true) } }
        if at < pages.count - 1 { go(1); return }
        sent = true
        otherFocused = false
        send(MultiAsk.text(pages, states))
    }
}
