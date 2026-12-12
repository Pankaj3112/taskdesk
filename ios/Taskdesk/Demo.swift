import Foundation

/// The demo: "Try the demo" on the pairing screen. A phone listener inside the app with sample tasks, so the app can be
/// tried (and reviewed in the App Store and TestFlight) without a Taskdesk of one's own. Every request to `Demo.host`
/// is answered here by `DemoURLProtocol`; nothing leaves the phone. A reply or a picked next step sets the task to work
/// and, a few seconds later, it comes back with a done card, like an agent would. The same demo as Android's Demo.kt.
enum Demo {
    static let host = "demo.taskdesk.invalid"
    static let pairing = Pairing(host: host, port: 5272, token: "demo")
    private static let dir = "/home/alice/Source/"
    private static let workMs = 6_000.0
    private static let lock = NSLock()
    nonisolated(unsafe) private static var state: State?

    private typealias Obj = [String: Any]

    private final class State {
        var tasks: [Obj] = []
        var events: [String: [Obj]] = [:]
        var todos: [Obj] = []
        var issues: [Obj] = []
        let issueGroups: [Obj] = [["id": "ig1", "name": "Web app", "color": "#2b6cb0", "key": "WA", "shared": true], ["id": "ig2", "name": "Infra", "color": "#c05621", "key": "INF", "shared": true], ["id": "ig3", "name": "Company", "color": "#2f855a", "key": "CO", "shared": true]]
        let issueLabels: [Obj] = [["name": "bug", "color": "#e53e3e"], ["name": "ui", "color": "#2b6cb0"], ["name": "ios", "color": "#d69e2e"], ["name": "in person", "color": "#10b981"], ["name": "post", "color": "#f59e0b"]]
        let groups: [Obj] = [["id": "g1", "name": "Home", "color": "#2f855a"], ["id": "g2", "name": "Work", "color": "#2b6cb0"]]
        var me: Obj = ["person": "demo", "name": "Alice", "multiplayer": false, "workingChip": false, "voice": false,
                       "caps": ["vault": false, "logins": false, "bots": false]]
        /// `-demoTeam 1` (simulator shots, SHOTS_ONLY=bots): a shared server with two more people and two Bots, one of
        /// them offered to Alice (the takeover card, Bot settings' Owner and People). Never in the demo people try.
        var people: [Obj] = [["id": "demo", "name": "Alice"]]
        var workUntil: [String: Double] = [:]
        var bugOffers = true
        var reports: [Obj] = []
        var n = 100

        init(now: Double) {
            let day0 = (now / 86_400_000).rounded(.down) * 86_400_000
            func at9(_ d: Double) -> Double { day0 + d * 86_400_000 + 8 * 3_600_000 }
            func task(_ id: String, _ title: String, _ folder: String, _ ago: Double, _ extra: Obj = [:]) {
                var t: Obj = ["id": id, "title": title, "cwd": Demo.dir + folder, "status": "input", "busy": false, "updatedAt": now - ago]
                t.merge(extra) { _, b in b }
                tasks.append(t)
            }
            task("t1", "Upgrade to Postgres 17", "api", 2 * 60_000, ["preview": "Where should the new database run?", "pending": "ask", "asking": true])
            task("t2", "Register for VAT", "admin", 9 * 60_000, ["preview": "Filed. The VAT ID comes by letter.", "pending": "done",
                                                                                "openTodos": [["i": 0, "text": "Wait for the tax office's letter"]]])
            task("t3", "Translate the pricing page", "docs", 21 * 60_000, ["preview": "Which languages first?", "pending": "ask", "asking": true])
            task("t4", "Fix the flaky login test", "web-app", 30_000, ["status": "working", "busy": true, "now": ["text": "Running the login suite", "step": 3, "of": 5]])
            task("t5", "Add rate limiting to the public API", "api", 70_000, ["status": "working", "busy": true, "now": ["text": "Writing the middleware"]])
            task("t6", "Nightly dependency check", "infra", 7 * 3_600_000, ["pins": ["": now - 86_400_000], "preview": "No updates needed tonight.", "workflow": ["jobs": [["cron": "0 3 * * *", "id": "j1"]]]])
            task("t7", "Rotate the staging keys", "infra", 3 * 3_600_000, ["preview": "Staging keys rotated. Production next week.", "pending": "done", "remindAt": at9(1)])
            task("t8", "Review the onboarding emails", "docs", 26 * 3_600_000, ["preview": "Five emails drafted, waiting for a read.", "pending": "done", "remindAt": at9(3)])
            func user(_ id: String, _ text: String) -> Obj { ["id": id, "at": 1, "kind": "user", "text": text, "by": "person", "mode": "continue"] }
            func said(_ id: String, _ text: String) -> Obj { ["id": id, "at": 2, "kind": "assistant", "text": text] }
            func option(_ label: String, _ extra: Obj = [:]) -> Obj { var o: Obj = ["label": label]; o.merge(extra) { _, b in b }; return o }
            events["t1"] = [
                user("a1", "Upgrade the database to Postgres 17 and move it to managed hosting."),
                said("a2", "The upgrade runs cleanly on a copy of production. All 312 migrations pass and the slow report query is 4x faster.\n\nOne decision is left before I switch over."),
                ["id": "a3", "at": 5, "kind": "ask", "question": "Where should the new database run?",
                 "context": "Most of your customers are in the US. Both regions cost the same.",
                 "options": [option("US · Virginia (Recommended)", ["reply": "US", "description": "Closest to most customers"]),
                             option("EU · Frankfurt", ["reply": "EU", "description": "Next to the analytics jobs"]),
                             option("Ask me tomorrow", ["kind": "remind", "at": "tomorrow 9:00"])],
                 "links": [Any](), "commands": [Any]()],
            ]
            events["t2"] = [
                user("c1", "Register the company for VAT."),
                said("c2", "The registration form is filled in with the company's details and filed online. The tax office confirmed the receipt."),
                ["id": "c3", "at": 4, "kind": "done",
                 "summary": "**Filed with the tax office.** The VAT ID comes by letter in about two weeks.",
                 "links": [Any](), "todos": [["text": "Wait for the tax office's letter"]],
                 "nextSteps": [option("Add the VAT ID to invoices", ["kind": "here", "description": "As soon as the letter is here"]),
                               option("Draft the first VAT return", ["kind": "here"]),
                               option("Check for the letter", ["kind": "remind", "at": "+2w"])]],
            ]
            events["t3"] = [
                user("b1", "Translate the pricing page"),
                ["id": "b2", "at": 2, "kind": "ask", "question": "Which languages first?", "multi": true,
                 "options": [option("German"), option("French"), option("Spanish"), option("Japanese")], "links": [Any](), "commands": [Any]()],
            ]
            // The agent's step list (Plan.swift): step 3 of 5 in progress, as the phone listener sends it.
            func step(_ id: String, _ name: String, _ args: String, _ result: String? = nil, summary: String? = nil) -> Obj {
                var e: Obj = ["id": id, "at": 2, "kind": "tool", "name": name, "summary": summary ?? args, "args": args]
                if let result { e["result"] = result }
                return e
            }
            let plan = [("Reproduce the failure", "Reproducing the failure"), ("Find the race in the session setup", "Finding the race"),
                        ("Run the login suite 50 times", "Running the login suite"), ("Fix the token refresh", "Fixing the token refresh"),
                        ("Add a regression test", "Adding a regression test")]
            var t4: [Obj] = [user("d1", "The login test fails about once in ten runs. Find out why and fix it.")]
            for (i, p) in plan.enumerated() {
                t4.append(step("dp\(i)", "TaskCreate", #"{"subject":"\#(p.0)","activeForm":"\#(p.1)"}"#, "Task #\(i + 1) created successfully", summary: p.0))
            }
            for n in ["1", "2"] {
                t4.append(step("du\(n)a", "TaskUpdate", #"{"taskId":"\#(n)","status":"in_progress"}"#))
                t4.append(step("du\(n)b", "TaskUpdate", #"{"taskId":"\#(n)","status":"completed"}"#))
            }
            t4.append(step("du3", "TaskUpdate", #"{"taskId":"3","status":"in_progress"}"#))
            t4.append(["id": "d2", "at": 2, "kind": "tool", "name": "Bash", "summary": "pnpm test login --repeat 50"])
            events["t4"] = t4
            events["t5"] = [user("e1", "Add rate limiting to the public API, 100 requests a minute per key.")]
            events["t6"] = [said("f1", "No updates needed tonight. All 214 packages are current.")]
            events["t7"] = [said("g1", "Staging keys rotated. Production next week.")]
            events["t8"] = [said("h1", "Five emails drafted, waiting for a read.")]
            todos = [["id": "o1", "text": "Sign the lease", "at": now - 5000, "group": "g1"],
                     ["id": "o2", "text": "Pick up the parcel at the post office", "at": now - 4000],
                     ["id": "o3", "text": "Water the neighbours' plants", "at": now - 3000, "notes": "Until Sunday"]]
            func issue(_ id: String, _ key: String, _ text: String, _ status: String, _ priority: Int, _ group: String, _ assignee: Any, _ labels: [String], _ ago: Double, _ extra: Obj = [:]) {
                var i: Obj = ["id": id, "key": key, "text": text, "status": status, "priority": priority, "group": group, "assignee": assignee, "labels": labels, "creator": "demo", "at": now - ago, "updatedAt": now - ago, "order": -ago]
                i.merge(extra) { _, x in x }
                issues.append(i)
            }
            issue("i1", "WA-12", "The login test fails about once in ten runs", "progress", 1, "ig1", "agent", ["bug"], 9000, ["agentTask": "t4"])
            issue("i2", "INF-4", "Rate limiting for the public API", "progress", 2, "ig2", "agent", [], 8000, ["agentTask": "t5"])
            issue("i3", "WA-11", "Dark mode for the settings page", "backlog", 3, "ig1", NSNull(), ["ui"], 7000)
            issue("i4", "CO-3", "Show your passport at the bank branch", "todo", 2, "ig3", "demo", ["in person"], 6000, ["due": TodoRules.dayString(Date(timeIntervalSince1970: (now + 86_400_000) / 1000))])
            issue("i5", "CO-4", "Wait for the VAT ID letter from the tax office", "todo", 4, "ig3", "demo", ["post"], 5000)
            issue("i6", "WA-9", "Share button on the phone app", "backlog", 0, "ig1", NSNull(), ["ios"], 4000)
            issue("i8", "INF-5", "Upgrade to Postgres 17", "progress", 2, "ig2", "agent", [], 8500, ["agentTask": "t1"])
            issue("i7", "INF-2", "Rotate the staging keys", "done", 3, "ig2", "agent", [], 3000, ["doneAt": now - 3000])
            issue("i9", "CO-2", "Sign the bank's account forms", "done", 4, "ig3", "demo", ["in person"], 20 * 86_400_000, ["doneAt": now - 20 * 86_400_000])
            for id in ["t4", "t5"] { workUntil[id] = now + 20_000 }
            if UserDefaults.standard.bool(forKey: "demoTeam") { team(now) }
            // `-demoLong 1` (ScrollPerfTests, the CI's scroll measurement): a long chat of 80 rows (markdown, code,
            // tables, tool steps) on top, and 40 more tasks, so both the chat and the list scroll for a while.
            if UserDefaults.standard.bool(forKey: "demoLong") {
                let areas = ["billing", "search", "onboarding", "the API", "sign-in", "exports", "the mobile app", "settings"]
                var long: [Obj] = [user("l0", "Write the release notes for v2.5 from the merged pull requests, one section per area.")]
                for k in 0 ..< 16 {
                    let area = areas[k % areas.count]
                    long.append(step("l\(k)r", "Read", #"{"file_path":"/home/alice/Source/web-app/CHANGELOG.md"}"#, "412 lines", summary: "CHANGELOG.md"))
                    long.append(step("l\(k)b", "Bash", "git log --oneline v2.4..HEAD -- \(area)",
                                     (1 ... 6).map { "a1b2c3\($0) Fix \(area) step \($0)" }.joined(separator: "\n")))
                    let head = area.prefix(1).uppercased() + String(area.dropFirst())
                    var text = "## \(head)\n\n"
                    text += "**\(k + 3) changes** since v2.4. The ones people notice:\n\n"
                    text += "- Faster loading of `\(area)` pages, about **2x** on a slow phone\n- A clearer error when a request fails, with a *Try again* button\n- Fixed: the list jumped after an update ([#\(1200 + k)](https://example.com/pr/\(1200 + k)))\n\n"
                    if k % 2 == 0 { text += "```ts\nexport function load(id: string) {\n  return api.get(`/\(k)/${id}`, { cache: 'no-store' });\n}\n```\n\n" }
                    if k % 4 == 1 { text += "| Change | Before | After |\n| --- | --- | --- |\n| First load | 1.8 s | 0.9 s |\n| Memory | 210 MB | 160 MB |\n\n" }
                    text += "> Next: the migration notes for \(area)."
                    long.append(said("l\(k)s", text))
                    long.append(step("l\(k)e", "Edit", #"{"file_path":"/home/alice/Source/web-app/docs/release-2.5.md"}"#, "Updated", summary: "release-2.5.md"))
                    long.append(k % 3 == 0 ? user("l\(k)u", "Good. Keep it short for \(area).") : said("l\(k)n", "Section \(k + 1) of 16 is written."))
                }
                long.append(said("lend", "That is the whole release, ready for a read."))
                events["t9"] = long
                tasks.insert(["id": "t9", "title": "Write the v2.5 release notes", "cwd": Demo.dir + "web-app", "status": "input", "busy": false,
                              "updatedAt": now - 20_000, "preview": "That is the whole release, ready for a read."], at: 0)
                let jobs = ["Check the invoices", "Answer the support mail", "Update the docs", "Review the pull request", "Plan the sprint"]
                for i in 0 ..< 40 {
                    let id = "lt\(i)"
                    task(id, "\(jobs[i % jobs.count]) #\(i + 1)", ["api", "web-app", "docs", "infra", "admin"][i % 5], Double(40 + i * 30) * 60_000,
                         ["preview": "Done. Take a look when you have a minute.", "pending": "done"])
                    events[id] = [said(id + "a", "Done. Take a look when you have a minute.")]
                }
            }
        }

        /// The shared-server flavour: Bob and Carol, Alice's Bot with Bob on its team, and Bob's Bot offered to Alice.
        private func team(_ now: Double) {
            me["multiplayer"] = true
            me["caps"] = ["vault": false, "logins": false, "bots": true]
            people = [["id": "demo", "name": "Alice"], ["id": "bob", "name": "Bob"], ["id": "carol", "name": "Carol"]]
            for i in tasks.indices where tasks[i]["owner"] == nil { tasks[i]["owner"] = "demo" }
            let jobs: Obj = ["jobs": [["id": "rj1", "cron": "0 */3 * * *", "about": "CI on the trunk, open fix PRs, the last deploy", "nextRunAt": now + 5_400_000]]]
            tasks.insert(["id": "b1", "title": "Release Manager", "cwd": Demo.dir + "web-app", "status": "input", "busy": false, "updatedAt": now - 40_000, "owner": "demo",
                          "workflow": jobs,
                          "bot": ["name": "Release Manager", "face": "g:planet:blue", "job": "Keep the trunk green and ship: fix failing CI, write release notes, check every deploy.",
                                  "budget": 0, "level": 2, "company": "Acme", "unit": "Engineering / Platform", "team": ["bob"], "manager": "bob", "notify": "manager",
                                  "metric": ["text": "Trunk green 6 days · v2.4 shipped", "at": now]]], at: 0)
            tasks.insert(["id": "b2", "title": "Inbound Manager", "cwd": Demo.dir + "docs", "status": "input", "busy": false, "pending": "ask", "asking": true,
                          "updatedAt": now - 20_000, "owner": "bob", "ownerOffer": ["to": "demo", "from": "bob", "at": now - 25_000],
                          "preview": "Take over Inbound Manager?",
                          "bot": ["name": "Inbound Manager", "face": "g:coffee:teal", "job": "Answer support mails, contact forms and new leads fast and well.",
                                  "budget": 0, "level": 0, "company": "Acme", "unit": "Customers", "team": ["demo"],
                                  "metric": ["text": "14 mails answered today", "at": now]]], at: 1)
            events["b1"] = [["id": "rb1", "at": now - 40_000, "kind": "assistant", "text": "Wake-up done: the trunk is green, v2.4 is live and its release notes are in the changelog."]]
            events["b2"] = [
                ["id": "ib1", "at": now - 60_000, "kind": "assistant", "text": "Morning round done: 14 mails answered, 2 leads added to the CRM, one bug filed as an issue."],
                ["id": "ib2", "at": now - 25_000, "kind": "activity", "act": "schedule", "text": "Offered to Alice: it is theirs once they take it over", "who": "Bob"],
                ["id": "ib3", "at": now - 25_000, "kind": "ask", "question": "Take over Inbound Manager?",
                 "context": "Bob hands this Bot over to you. It then runs as you, with your accounts and logins; its cards, approvals and to-dos come to you, and Bob leaves it. The open tasks it started for Bob come along. Its routines pause: resume them after a look.",
                 "options": [["label": "Take it over", "reply": Takeover.yes], ["label": "No", "reply": Takeover.no]],
                 "links": [Any](), "commands": [Any](), "proposal": ["kind": "takeover", "to": "demo", "from": "bob"]],
            ]
        }

        /// The Bots with their stats, as GET /api/bots sends them (a demo has no spend).
        var bots: [Obj] {
            tasks.compactMap { t -> Obj? in
                guard let bot = t["bot"] as? Obj else { return nil }
                return ["id": t["id"] ?? "", "title": t["title"] ?? "", "bot": bot, "spent": 0, "budget": bot["budget"] ?? 0, "budgetState": "ok",
                        "shipped": 3, "needsYou": t["asking"] as? Bool == true, "working": t["busy"] as? Bool == true, "lastWake": t["updatedAt"] ?? 0] as Obj
            }
        }

        /// A Bot's offer ends: taken over (Alice owns it now) or declined; its card closes.
        func endOffer(_ ti: Int, taken: Bool, _ now: Double) {
            guard let id = tasks[ti]["id"] as? String else { return }
            let from = (tasks[ti]["ownerOffer"] as? Obj)?["from"] as? String
            tasks[ti]["ownerOffer"] = NSNull()
            tasks[ti].merge(["pending": NSNull(), "asking": false, "preview": NSNull()]) { _, x in x }
            if taken, var bot = tasks[ti]["bot"] as? Obj {
                tasks[ti]["owner"] = "demo"
                // The old owner stays on its team; the new owner is no longer on it (server handover.ts).
                bot["team"] = ((bot["team"] as? [String] ?? []).filter { $0 != "demo" }) + [from].compactMap { $0 }
                tasks[ti]["bot"] = bot
            }
            var list = events[id] ?? []
            for i in list.indices where (list[i]["proposal"] as? Obj)?["kind"] as? String == "takeover" && list[i]["answered"] as? Bool != true {
                list[i]["answered"] = true
                list[i]["closed"] = taken ? "Taken over." : "The offer ended."
            }
            n += 1
            list.append(["id": "act\(n)", "at": now, "kind": "activity", "act": "schedule", "who": "Alice",
                         "text": taken ? "Alice took over the Bot" : "Alice said no to the handover"])
            events[id] = list
        }

        func index(_ id: String?) -> Int? { tasks.firstIndex { $0["id"] as? String == id } }
    }

    struct Failure: Error { let code: Int; let message: String }

    /// Start the demo again from its sample tasks (each time it is opened).
    static func reset() {
        lock.lock(); defer { lock.unlock() }
        state = State(now: Date().timeIntervalSince1970 * 1000)
    }

    /// One call of the phone listener, answered here: the JSON the server would send.
    static func handle(path: String, method: String, body: Data?) throws -> Data {
        lock.lock(); defer { lock.unlock() }
        let now = Date().timeIntervalSince1970 * 1000
        let s = state ?? State(now: now)
        state = s
        finishWork(s, now)
        let url = String(path.split(separator: "?", maxSplits: 1).first ?? "")
        let p = url.split(separator: "/").map(String.init)
        func q(_ name: String) -> String? { URLComponents(string: path)?.queryItems?.first { $0.name == name }?.value }
        if method == "GET" {
            switch url {
            case "/api/tasks": return encode(s.tasks)
            case "/api/tasks/archive": return encode(["tasks": s.tasks.filter { $0["status"] as? String == "archived" }, "next": NSNull()] as [String: Any])
            case "/api/me": return encode(s.me)
            case "/api/models": return encode([["provider": "claude", "id": "claude-opus-5-5", "label": "Opus 5.5"], ["provider": "claude", "id": "claude-sonnet-5-5", "label": "Sonnet 5.5"]])
            case "/api/todos": return encode(["todos": s.todos, "groups": s.groups])
            case "/api/issues": return encode(["issues": s.issues, "groups": s.issueGroups, "labels": s.issueLabels, "people": [["id": "demo", "name": "Alice"]], "me": "demo"])
            case "/api/bots": return encode(s.me["multiplayer"] as? Bool == true ? s.bots : [Any]())
            case "/api/people": return encode(s.people)
            // No server browser in the demo: its live view needs a real server.
            case "/api/browser": return encode(["enabled": false, "profiles": [Any]()])
            case "/api/bug-reports": return encode(["sending": false, "offers": s.bugOffers, "reports": s.reports, "repo": "taskdeskdev/taskdesk"])
            case "/api/accounts": return encode([["id": "a1", "email": "alice@example.com", "plan": "Max", "active": true,
                                                  "usage": ["fiveHour": ["pct": 42, "resetsAt": now + 2 * 3_600_000], "sevenDay": ["pct": 71, "resetsAt": now + 3 * 86_400_000]]]])
            case "/api/providers": return encode(["providers": [["id": "claude", "kind": "claude", "name": "Claude", "ready": true, "status": "ok"]]])
            case "/api/usage": return usage(now)
            case "/api/folders": return encode(["api", "web-app", "admin", "infra", "docs"].enumerated().map { ["path": dir + $1, "recent": $0 < 2] })
            case "/api/places": return encode([["id": "auto", "name": "Auto", "default": true], ["id": "server", "name": "This server", "default": false, "tasks": 3, "status": ["ok": true, "memAvailableMb": 41_000, "memTotalMb": 64_000]]])
            case "/api/mesh": return encode(["on": true, "devices": [["id": "1", "name": "work-laptop", "ip": "100.64.0.2", "online": true], ["id": "2", "name": "phone", "ip": "100.64.0.3", "online": false, "lastSeen": "2026-12-01T09:00:00Z"]]])
            default:
                if p.count == 4, p[1] == "tasks", p[3] == "events" { return encode(s.events[p[2]] ?? []) }
                throw Failure(code: 404, message: tr("Not in the demo"))
            }
        }
        let b = (body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? Obj) ?? [:]
        switch url {
        case "/api/push", "/api/push/remove": return ok
        case "/api/settings/working-chip": s.me["workingChip"] = b["on"] as? Bool == true; return encode(["on": s.me["workingChip"]!])
        case "/api/settings/voice": return encode(["on": false])
        case "/api/settings/language": s.me["language"] = b["language"] as? String ?? "en"; return encode(["language": s.me["language"]!])
        // Bug reports: nothing leaves the demo; a sent one shows in the list as kept.
        case "/api/settings/bug-offers": s.bugOffers = b["on"] as? Bool == true; return encode(["on": s.bugOffers])
        case "/api/bug-reports/preview":
            var r = b; r["screenshot"] = nil; r["schema"] = "taskdesk.bug-report/1"
            return encode(["report": r, "sending": false])
        case "/api/bug-reports/github":
            let text = b["text"] as? String ?? ""
            let t = githubTask(s, now, text)
            s.n += 1
            s.reports.insert(["id": "demo-\(s.n)", "at": now, "kind": b["kind"] ?? "bug", "source": "manual", "status": "github", "text": String(text.prefix(140)), "githubTask": t], at: 0)
            return encode(["ok": true, "task": t])
        case "/api/bug-reports":
            s.n += 1
            let id = "demo-\(s.n)"
            s.reports.insert(["id": id, "at": now, "kind": b["kind"] ?? "bug", "source": "manual", "status": "kept", "text": String((b["text"] as? String ?? "").prefix(140))], at: 0)
            return encode(["id": id, "status": "kept"])
        case "/api/upload": return encode(["path": "/home/alice/.taskdesk/uploads/" + (q("name") ?? "file"), "name": q("name") ?? "file", "size": 0])
        case "/api/voice", "/api/dictate", "/api/dictate/cleanup": throw Failure(code: 400, message: tr("Voice is off in the demo."))
        case "/api/tasks":
            if let todo = b["todo"] as? Obj, let id = todo["id"] as? String, let i = s.issues.firstIndex(where: { $0["id"] as? String == id }) {
                let t = newTask(s, now, s.issues[i]["text"] as? String ?? "New task", b["cwd"])
                s.issues[i].merge(["assignee": "agent", "status": "progress", "agentTask": t["id"] ?? NSNull()]) { _, x in x }
                return encode(t)
            }
            if let todo = b["todo"] as? Obj, let id = todo["id"] as? String, let i = s.todos.firstIndex(where: { $0["id"] as? String == id }) {
                return encode(newTask(s, now, s.todos[i]["text"] as? String ?? "New task", b["cwd"]))
            }
            return encode(newTask(s, now, (b["prompt"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "New task", b["cwd"]))
        default: break
        }
        // Issues: a new one goes into the backlog (or to the person); changes merge in, "title" is the text.
        if p.count >= 2, p[1] == "issues" {
            var f = b
            if let t = f.removeValue(forKey: "title") { f["text"] = t }
            f["tidy"] = nil
            if p.count == 2 {
                s.n += 1
                var i: Obj = ["id": "i\(s.n)", "key": "WA-\(s.n)", "status": "backlog", "priority": 0, "labels": [String](), "group": "ig1", "assignee": NSNull(), "creator": "demo", "at": now, "updatedAt": now, "order": -now]
                i.merge(f) { _, x in x }
                s.issues.append(i)
                return encode(i)
            }
            guard let i = s.issues.firstIndex(where: { $0["key"] as? String == p[2] || $0["id"] as? String == p[2] }) else { throw Failure(code: 404, message: tr("No such issue.")) }
            if f["status"] as? String == "done" { f["doneAt"] = now }
            f["updatedAt"] = now
            s.issues[i].merge(f) { _, x in x }
            return encode(s.issues[i])
        }
        if p.count >= 2, p[1] == "todos" {
            let id = p.count > 2 ? p[2] : nil
            if method == "DELETE" { s.todos.removeAll { $0["id"] as? String == id } }
            else if id == "groups" { return encode(["id": "g\(s.n + 1)", "name": b["name"] ?? "Group", "color": "#6b46c1"]) }
            else if id == nil { s.n += 1; var t: Obj = ["id": "o\(s.n)", "at": now]; t.merge(b) { _, x in x }; s.todos.append(t) }
            else if let i = s.todos.firstIndex(where: { $0["id"] as? String == id }) { s.todos[i].merge(b) { _, x in x } }
            return ok
        }
        guard p.count >= 4, p[1] == "tasks", let ti = s.index(p[2]) else { throw Failure(code: 404, message: tr("No such task")) }
        let id = p[2]
        var list = s.events[id] ?? []
        func work() {
            s.tasks[ti].merge(["busy": true, "status": "working", "pending": NSNull(), "asking": false, "remindAt": NSNull(), "now": ["text": "Working on it"]]) { _, x in x }
            s.workUntil[id] = now + workMs
        }
        func answer(_ askId: Any?) { if let a = askId as? String, let i = list.firstIndex(where: { $0["id"] as? String == a }) { list[i]["answered"] = true } }
        let lastDone = list.lastIndex { $0["kind"] as? String == "done" }
        switch p[3] {
        case "reply" where b["text"] as? String == Takeover.yes || b["text"] as? String == Takeover.no:
            // The takeover card's buttons (server answerTakeover): the offer ends, no agent turn.
            s.events[id] = list
            s.endOffer(ti, taken: b["text"] as? String == Takeover.yes, now)
            list = s.events[id] ?? []
        case "take-bot":
            s.events[id] = list
            s.endOffer(ti, taken: b["no"] as? Bool != true, now)
            list = s.events[id] ?? []
        case "bot":
            // Bot settings: the fields given change; `owner` offers it (or, back to the owner, takes the offer back).
            guard var bot = s.tasks[ti]["bot"] as? Obj else { break }
            if b["off"] as? Bool == true { s.tasks[ti]["bot"] = NSNull(); break }
            for k in ["face", "name", "job", "budget", "level", "company", "unit", "team", "manager", "notify"] where b[k] != nil { bot[k] = b[k] }
            s.tasks[ti]["bot"] = bot
            if let o = b["owner"] as? String {
                if o == s.tasks[ti]["owner"] as? String { s.tasks[ti]["ownerOffer"] = NSNull() } else { s.tasks[ti]["ownerOffer"] = ["to": o, "from": "demo", "at": now] as Obj }
            }
        case "reply":
            answer(b["askId"])
            // An offer card's "Fix it on GitHub": the card is answered and a new task takes it to GitHub.
            if b["text"] as? String == "bug-github" { s.events[id] = list; return encode(["ok": true, "newTaskId": githubTask(s, now, "")]) }
            s.n += 1
            list.append(["id": "u\(s.n)", "at": now, "kind": "user", "text": b["text"] as? String ?? "", "by": "person", "mode": b["mode"] ?? "continue"])
            if b["mode"] as? String != "wait" { work() }
        case "next":
            guard let d = lastDone else { return ok }
            let steps = list[d]["nextSteps"] as? [Obj] ?? []
            let picked = (b["indices"] as? [Int]) ?? [b["index"] as? Int].compactMap { $0 }
            list[d]["chosen"] = picked.first ?? NSNull()
            if picked.count > 1 { list[d]["chosenMany"] = picked }
            let labels = picked.compactMap { $0 < steps.count ? steps[$0]["label"] as? String : nil }
            s.n += 1
            list.append(["id": "u\(s.n)", "at": now, "kind": "user", "by": "person", "mode": "continue",
                         "text": labels.count > 1 ? "Do all of these:\n" + labels.enumerated().map { "\($0 + 1). \($1)" }.joined(separator: "\n") : labels.first ?? ""])
            work()
        case "todo":
            if let d = lastDone, var todos = list[d]["todos"] as? [Obj], let i = b["index"] as? Int, i < todos.count {
                todos[i]["done"] = b["done"] as? Bool == true
                list[d]["todos"] = todos
                s.tasks[ti]["openTodos"] = todos.enumerated().filter { $1["done"] as? Bool != true }.map { ["i": $0, "text": $1["text"] ?? ""] }
            }
        case "explain":
            let i = b["index"] as? Int ?? 0
            s.n += 1
            list.append(["id": "x\(s.n)", "at": now, "kind": "assistant", "explain": true,
                         "text": "Option \(i + 1), in more detail: on your own Taskdesk the agent explains its option here, and the card stays open until you pick one."])
        case "archive": s.tasks[ti].merge(["status": "archived", "pending": NSNull(), "busy": false, "archivedAt": now]) { _, x in x }
        case "unarchive": s.tasks[ti].merge(["status": "input", "pending": "done", "archivedAt": NSNull()]) { _, x in x }
        case "remind": s.tasks[ti]["remindAt"] = (b["until"] as? Double) ?? now + 86_400_000
        case "unremind": s.tasks[ti]["remindAt"] = NSNull()
        case "rename": s.tasks[ti]["title"] = b["title"] ?? s.tasks[ti]["title"]
        case "priority":
            if b["on"] as? Bool == true {
                let until: Any = (b["minutes"] as? Int).map { now + Double($0) * 60_000 } ?? NSNull()
                s.tasks[ti]["priority"] = ["at": now, "until": until] as Obj
            } else {
                s.tasks[ti]["priority"] = NSNull()
            }
        case "pin":
            // Single-user keys: the demo person is "".
            var pins = s.tasks[ti]["pins"] as? [String: Double] ?? [:]
            if b["on"] as? Bool == true { pins[""] = pins[""] ?? now } else { pins[""] = nil }
            s.tasks[ti]["pins"] = pins
        case "model": s.tasks[ti]["provider"] = b["provider"]; s.tasks[ti]["model"] = b["model"]
        case "stop":
            s.tasks[ti].merge(["busy": false, "status": "input", "pending": "stopped", "now": NSNull()]) { _, x in x }
            s.workUntil[id] = nil
        case "resume": work()
        default: break
        }
        s.events[id] = list
        s.tasks[ti]["updatedAt"] = now
        return ok
    }

    private static func newTask(_ s: State, _ now: Double, _ prompt: String, _ cwd: Any?) -> Obj {
        s.n += 1
        let id = "t\(s.n)"
        let t: Obj = ["id": id, "title": String((prompt.split(separator: "\n").first ?? "New task").prefix(48)), "cwd": cwd as? String ?? dir + "api",
                      "status": "working", "busy": true, "updatedAt": now, "now": ["text": "Reading the code"]]
        s.tasks.insert(t, at: 0)
        s.events[id] = [["id": "u\(s.n)", "at": now, "kind": "user", "text": prompt, "by": "person", "mode": "continue"]]
        s.workUntil[id] = now + workMs
        return t
    }

    /// The task "Take it to GitHub" starts; its id.
    private static func githubTask(_ s: State, _ now: Double, _ text: String) -> String {
        let prompt = "Take this bug report to GitHub: open an issue and, when you can, a pull request with the fix." + (text.isEmpty ? "" : "\n\n\(text)")
        var t = newTask(s, now, prompt, dir + "taskdesk")
        t["title"] = "Bug report on GitHub"
        s.tasks[0] = t
        return t["id"] as! String
    }

    /// A task whose demo work is over comes back with a done card, as an agent would.
    private static func finishWork(_ s: State, _ now: Double) {
        for (id, until) in s.workUntil where until <= now {
            s.workUntil[id] = nil
            guard let i = s.index(id), s.tasks[i]["busy"] as? Bool == true else { continue }
            s.n += 1
            s.events[id, default: []].append([
                "id": "r\(s.n)", "at": now, "kind": "done",
                "summary": "**Done.** This is the demo, so nothing ran. On your own Taskdesk an agent does the work on your computer or server and reports back here.",
                "links": [Any](), "todos": [Any](),
                "nextSteps": [["label": "Open a pull request", "kind": "here"], ["label": "Check it again tomorrow", "kind": "remind", "at": "tomorrow 9:00"]],
            ])
            s.tasks[i].merge(["busy": false, "status": "input", "pending": "done", "now": NSNull(), "preview": "Done.", "updatedAt": now]) { _, x in x }
        }
    }

    /// Settings › Usage in the demo: a week of sample numbers (one person, one Claude account on Max).
    private static func usage(_ now: Double) -> Data {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        let days = (0 ..< 7).reversed().map { f.string(from: Date(timeIntervalSince1970: now / 1000 - Double($0) * 86_400)) }
        let costs = [31.0, 44.5, 27.2, 52.8, 38.1, 61.4, 22.9]
        func share(_ id: String, _ label: String, _ cost: Double, _ calls: Int) -> Obj { ["id": id, "label": label, "cost": cost, "share": cost / 278, "calls": calls] }
        return encode([
            "from": now - 7 * 86_400_000, "to": now, "days": 7, "scope": "mine",
            "total": ["cost": 278.0, "paid": 46.6, "perUse": 0.0, "subscriptions": 46.6, "calls": 3120, "tokens": 0],
            "fees": [["id": "a1", "vendor": "claude", "label": "Claude subscription", "plan": "max_20x", "planName": "Max 20x", "source": "api", "monthly": 200.0, "inPeriod": 46.6]],
            "feesEditable": true,
            "plans": ["claude": ["fetched": now, "source": "claude.com/pricing"]],
            "paid": [Any](), "prices": ["fetched": now - 3 * 3_600_000, "source": "openrouter"],
            "people": [Any](),
            "kinds": [share("task", "Task turns", 201, 2200), share("workflow", "Workflow runs", 52, 640), share("subagent", "Subagents", 25, 280)],
            "categories": [share("coding", "Coding", 190, 2000), share("ops", "Ops, DevOps", 58, 700), share("research", "Research, planning", 30, 420)],
            "models": [Any](),
            "daily": days.enumerated().map { ["day": $1, "cost": costs[$0], "paid": 6.66, "byPerson": ["demo": costs[$0]]] },
            "top": [
                ["id": "demo:1", "title": "Fix the login redirect", "category": "coding", "cost": 48.2, "calls": 410, "avgContext": 180_000, "cacheHit": 0.93, "why": "Opus, long context"],
                ["id": "demo:2", "title": "Nightly dependency check", "category": "ops", "cost": 19.7, "calls": 220, "avgContext": 60_000, "cacheHit": 0.88, "why": "Runs every hour"],
            ],
            "stats": ["cacheHit": 0.91, "over400k": 0.12, "over400kCalls": 0.04, "opusShare": 0.72, "avgContext": 140_000,
                      "contexts": [["label": "<50k", "calls": 900, "cost": 30.0, "perCall": 0.03], ["label": "100–200k", "calls": 1600, "cost": 160.0, "perCall": 0.1],
                                   ["label": "400–700k", "calls": 120, "cost": 34.0, "perCall": 0.28]],
                      "parts": ["input": 12.0, "output": 41.0, "cacheRead": 160.0, "cacheWrite": 65.0], "night": 0.14],
            "unsorted": 0, "classifying": false,
        ])
    }

    private static let ok = Data(#"{"ok":true}"#.utf8)
    private static func encode(_ v: Any) -> Data { (try? JSONSerialization.data(withJSONObject: v)) ?? Data("null".utf8) }
}

/// Answers every request to the demo's host from `Demo` (registered for the app's sessions and URLSession.shared).
final class DemoURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == Demo.host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        var path = url.path
        if let q = url.query { path += "?" + q }
        let code: Int, data: Data
        do {
            data = try Demo.handle(path: path, method: request.httpMethod ?? "GET", body: request.httpBody ?? Self.read(request.httpBodyStream))
            code = 200
        } catch let f as Demo.Failure {
            code = f.code
            data = (try? JSONSerialization.data(withJSONObject: ["error": f.message])) ?? Data()
        } catch {
            code = 500
            data = Data()
        }
        let resp = HTTPURLResponse(url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: ["content-type": "application/json"])!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func read(_ stream: InputStream?) -> Data? {
        guard let stream else { return nil }
        stream.open(); defer { stream.close() }
        var out = Data(), buf = [UInt8](repeating: 0, count: 16_384)
        while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; out.append(buf, count: n) }
        return out
    }
}
