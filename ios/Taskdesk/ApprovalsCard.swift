import SwiftUI

/// A task's open approvals (1Password logins, cards and changes, protected accounts, SMS codes), as a card between the
/// chat and the reply box. Its button opens the approval popup (ApprovalPrompt.swift) with that request in front. The same as the web's in-chat card
/// (web/Mac.tsx SiteLoginRequests with a taskId).
struct ApprovalsCard: View {
    @EnvironmentObject var store: Store
    let taskId: String
    @ObservedObject private var center = ApprovalCenter.shared
    @State private var items: [Item] = []

    struct Item: Identifiable, Equatable {
        var id: String
        var kind: String
        var title: String
        var detail: String
    }

    var body: some View {
        VStack(spacing: 8) {
            ForEach(items) { i in
                VStack(alignment: .leading, spacing: 6) {
                    Text(i.title).font(.subheadline.weight(.semibold))
                    Text(i.detail).font(.caption).foregroundStyle(.secondary).lineLimit(3)
                    Button {
                        // The approval popup (ApprovalPrompt.swift) with this request in front, also after Later.
                        Task { await ApprovalCenter.shared.show((i.kind == "sms" ? "s:" : i.kind == "protected" ? "c:" : "l:") + i.id) }
                    } label: {
                        Label(i.kind == "sms" ? tr("Enter the SMS code") : tr("Approve with {biometry}", ["biometry": Biometry.name]), systemImage: i.kind == "sms" ? "message" : "faceid").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(InkButtonStyle())
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemBackground)))
            }
        }
        // Reads again every 4 s. A loop in .task, not a Timer.publish stored in the view: the view is made anew on every
        // update of the chat, and each new timer started its 4 s over, so while the agent worked it never fired and a
        // decided request stayed on the card. The read is ApprovalCenter's (one poll of /api/vault for the popup and
        // every card), asked again only when its copy is older than 3 s.
        .task(id: taskId) {
            load()
            while !Task.isCancelled {
                await ApprovalCenter.shared.refresh(olderThan: 3)
                load()
                try? await Task.sleep(for: .seconds(4))
            }
        }
        // A decision in the popup (or its poll) changed the open requests: the card goes with it at once.
        .onChange(of: center.vault) { load() }
    }

    private func load() {
        guard let data = center.vault, let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        var out: [Item] = []
        let pending = { (g: [String: Any]) in g["state"] as? String == "pending" && g["taskId"] as? String == taskId }
        for g in ((o["logins"] as? [String: Any])?["grants"] as? [[String: Any]] ?? []) where pending(g) {
            let kind = g["kind"] as? String ?? "login"
            let sites = (g["sites"] as? [String] ?? []).joined(separator: ", ")
            let lines = g["lines"] as? [String] ?? []
            let title = kind == "change" ? tr("Change in 1Password?") : kind == "card" ? tr("Pay on {sites}?", ["sites": sites]) : kind == "secret" ? tr("Use {sites}?", ["sites": sites]) : tr("Login for {sites}?", ["sites": sites])
            let detail = ([kind == "change" ? lines.first : nil, g["reason"] as? String].compactMap { $0 }).joined(separator: " · ")
            out.append(Item(id: g["id"] as? String ?? "", kind: kind, title: title, detail: detail))
        }
        for g in (o["grants"] as? [[String: Any]] ?? []) where pending(g) {
            out.append(Item(id: g["id"] as? String ?? "", kind: "protected", title: tr("Protected account?"), detail: g["reason"] as? String ?? ""))
        }
        for r in (o["sms"] as? [[String: Any]] ?? []) where pending(r) {
            out.append(Item(id: r["id"] as? String ?? "", kind: "sms", title: tr("SMS code for {site}?", ["site": r["site"] as? String ?? ""]), detail: r["reason"] as? String ?? ""))
        }
        if out != items { withAnimation(.snappy) { items = out } }
    }
}
