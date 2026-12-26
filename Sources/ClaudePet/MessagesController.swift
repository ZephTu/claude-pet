import AppKit
import ClaudePetCore

/// The board's Messages page (`hq messages`): fetches Zulip every few minutes while the page is on, and
/// sends a draft (a Zulip message, a Jira or Confluence comment) once its countdown has run out. Everything else is one `hq messages` call. The countdown
/// runs here, not in the page, so a phone put away or a board closed right after the click still sends.
/// After a fetch it also tells a task's running session what came in about it, for the tasks the user
/// turned that on for (`hq messages auto`).
/// Quitting the pet meanwhile sends nothing: hq keeps the draft and says so.
@MainActor
final class MessagesController {
    static let shared = MessagesController()
    private static let every: TimeInterval = 180

    private var timer: Timer?
    private var fetching = false
    private var watchingWaits = false
    /// By conversation, while it waits: the session hq said can take it (its own may have ended), and how
    /// often it could not be sent though nothing was in the way.
    private var takers: [String: String] = [:], failures: [String: Int] = [:]
    private let bridge = BoardBridge()

    func start() {
        schedule(15)
        settle(after: 25)       // a countdown the last run left behind
        watchWaits()
    }

    /// What the page shows: a file hq writes with every change, so reading it starts no process. Without
    /// one, whether there is a zuliprc to turn the page on with; "{}" hides the page.
    static func view() -> String {
        // (`unused`: a review for GitHub made the file, and the page was never on.)
        let file = viewFile.flatMap { try? String(contentsOfFile: $0, encoding: .utf8) }
        if let file, viewDoc()?["unused"] == nil { return file }
        let rc = ProcessInfo.processInfo.environment["HQ_ZULIPRC"] ?? NSHomeDirectory() + "/.zuliprc"
        let there = FileManager.default.fileExists(atPath: rc)
        if var doc = viewDoc() {
            doc["unused"] = there
            return (try? JSONSerialization.data(withJSONObject: doc)).flatMap { String(data: $0, encoding: .utf8) } ?? file ?? "{}"
        }
        return BoardEvents.hqRoot() != nil && there ? #"{"on":false}"# : "{}"
    }

    private static var viewFile: String? { BoardEvents.hqRoot().map { $0 + "/secretary/messages/view.json" } }

    private static func viewDoc() -> [String: Any]? {
        viewFile.flatMap { FileManager.default.contents(atPath: $0) }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    private static var isOn: Bool { viewDoc()?["on"] as? Bool == true }

    private static var lang: String { "--lang=\(UILanguage.isChinese ? "zh" : "en")" }

    /// Something done on the page. Every value goes as --name=value, and what it is about after "--":
    /// a text that starts with "-" must not read as an option.
    func act(_ what: String, id: String, body: [String: Any]) async -> (Any?, String?) {
        var options: [String] = []
        func pass(_ names: String...) {
            for k in names { if let v = body[k] as? String { options.append("--\(k)=\(v)") } }
        }
        var timeout: TimeInterval = 30
        switch what {
        case "on", "off", "fetch": timeout = 120
        case "reply", "done", "back", "drop", "restore", "unqueue", "mailed", "auto", "manual": break
        case "hand", "unhand":
            pass("task", "title", "note", "url", "seen", "session", "of")
            if body["wait"] as? Bool == true { options.append("--wait") }
            if let aim = body["aim"] as? String { options.append("--do=\(aim)") }     // "do" says which operation
            options.append(Self.lang)
        case "lookup": timeout = 90
        case "edit", "queue", "opened": pass("text", "to", "shown", "subject", "verdict")
        case "review":
            guard let claude = await BoardBridge.findClaude() else {
                return (nil, L("can't find the claude command", "找不到 claude 命令"))
            }
            options.append("--claude=\(claude)")
            pass("url", "note")
            // Its folder wasn't trusted yet, and the user said to trust it (see BoardBridge.untrusted).
            if body["trust"] as? String == "yes", let folder = body["folder"] as? String { options.append("--trust=\(folder)") }
            options.append(Self.lang)
            timeout = 150
        default: return (nil, L("unknown operation", "未知操作"))      // "send" too: only the countdown's end sends
        }
        let r = await BoardBridge.hq(["messages", "--json"] + options + ["--", what] + (id.isEmpty ? [] : [id]), timeout: timeout)
        if r.1 == nil {
            if what == "on" { schedule(0.1) }
            if what == "hand" { watchWaits() }
            if what == "queue", let d = Self.object(r.0), d["state"] as? String == "queued",
               let did = d["id"] as? String, let at = (d["send_at"] as? NSNumber)?.doubleValue {
                Task { await self.send(did, at: Date(timeIntervalSince1970: at)) }
            }
        }
        return r
    }

    private func send(_ id: String, at: Date) async {
        // A little over: hq refuses to send before the time.
        try? await Task.sleep(for: .seconds(max(0, at.timeIntervalSinceNow) + 0.2))
        let r = await BoardBridge.hq(["messages", "--json", "--", "send", id], timeout: 90)
        await changed()
        // Cut off while sending, it is freed only after `MSG_STUCK`; with the page off no fetch comes to do it.
        if r.1 != nil { settle(after: 20); settle(after: 200) }
    }

    /// hq turns a countdown nobody finished back into a draft (15 s past its end, `MSG_LATE`), but only when
    /// it is run: without this the card would say "Sending…" until the next fetch.
    private func settle(after delay: TimeInterval) {
        Task {
            try? await Task.sleep(for: .seconds(delay))
            // (Not only with the page on: a review for GitHub goes out from here too.)
            guard Self.viewDoc() != nil, BoardBridge.hqInstalled else { return }
            _ = await BoardBridge.hq(["messages", "--json", "--", "settle"], timeout: 30)
            await changed()
        }
    }

    private func schedule(_ delay: TimeInterval) {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { await self?.fetch() } }
        }
    }

    private func fetch() async {
        guard !fetching else { return }
        fetching = true
        if Self.isOn, BoardBridge.hqInstalled {
            // A failure is in the view (its `error`); the page shows it.
            let r = await BoardBridge.hq(["messages", "--json", "--", "fetch"], timeout: 120)
            if r.1 == nil { await handOver() }
            await changed()
            watchWaits()
        }
        fetching = false
        schedule(Self.every)
    }

    /// What came in about a task whose messages go to Claude by themselves: told to its running session,
    /// as the user typing it would. One that can't take it now (a question on its screen, the user typing
    /// in its terminal) is tried after the next fetch; until then it waits on the page like any other.
    /// Written down first: hq refuses the second of two hand-overs, so a click meanwhile can't double it.
    private func handOver() async {
        guard let auto = Self.viewDoc()?["auto"] as? [String], !auto.isEmpty else { return }
        let r = await BoardBridge.hq(["messages", "--json", Self.lang, "--", "pending"], timeout: 30)
        for t in Self.object(r.0)?["tell"] as? [[String: Any]] ?? [] {
            guard let key = t["key"] as? String, let task = t["task"] as? String, let sid = t["session"] as? String,
                  let seen = (t["seen"] as? NSNumber)?.intValue else { continue }
            let options = ["messages", "--json", Self.lang, "--auto", "--task=\(task)"]
            let h = await BoardBridge.hq(options + ["--seen=\(seen)", "--", "hand", key], timeout: 30)
            guard h.1 == nil, let text = Self.object(h.0)?["text"] as? String else { continue }
            if await bridge.tell(session: sid, text: text) != true {
                let back = await BoardBridge.hq(options + ["--", "unhand", key], timeout: 30)
                if back.1 != nil { _ = await BoardBridge.hq(options + ["--", "unhand", key], timeout: 30) }
            }
        }
    }

    /// What the user handed over while the session was stopped on a prompt (`hand --wait`): conversation → session.
    private static func waits() -> [String: String] {
        guard let v = viewDoc(), v["on"] as? Bool == true else { return [:] }
        var out: [String: String] = [:]
        for c in v["convs"] as? [[String: Any]] ?? [] {
            if let key = c["key"] as? String, let w = c["wait"] as? [String: Any], w["off"] == nil { out[key] = w["session"] as? String ?? "" }
        }
        return out
    }

    /// While something waits, looks every few seconds whether its session goes on, and tells it then. A
    /// look reads files; hq runs only once there is something to do.
    private func watchWaits() {
        guard !watchingWaits else { return }
        watchingWaits = true
        Task {
            while true {
                let waits = Self.waits()
                takers = takers.filter { waits[$0.key] != nil }
                failures = failures.filter { waits[$0.key] != nil }
                if waits.isEmpty || !BoardBridge.hqInstalled { break }
                var pause = 3.0
                if waits.contains(where: { bridge.takesText(takers[$0.key] ?? $0.value) }) {
                    pause = await tellWaiting() ? 1 : 15
                }
                try? await Task.sleep(for: .seconds(pause))
            }
            watchingWaits = false
        }
    }

    /// Written down first, as in handOver. False: something couldn't be told yet, or there was nothing to do.
    private func tellWaiting() async -> Bool {
        let base = ["messages", "--json", Self.lang]
        let r = await BoardBridge.hq(base + ["--", "pending"], timeout: 30)
        guard let waits = Self.object(r.0)?["waits"] as? [[String: Any]] else { return false }
        var all = true, any = false
        for w in waits {
            guard let key = w["key"] as? String, let task = w["task"] as? String, let id = w["id"] as? String else { continue }
            func back(_ how: String) async {
                any = true
                for _ in 0..<2 where await BoardBridge.hq(base + ["--task=\(task)", "--of=\(id)", how, "--", "unhand", key], timeout: 30).1 == nil { return }
                all = false
            }
            guard let sid = w["session"] as? String else { await back("--off=\(w["off"] as? String ?? "ended")"); continue }
            // Its process id is another program's by now, which hq can't tell.
            if BoardBridge.hasEnded(sid) { await back("--off=ended"); continue }
            takers[key] = sid
            guard bridge.takesText(sid) else { all = false; continue }
            let h = await BoardBridge.hq(base + ["--waited", "--of=\(id)", "--", "hand", key], timeout: 30)
            any = true
            // Taken back this moment, it stays so: `unhand --of` finds it gone.
            guard h.1 == nil, let text = Self.object(h.0)?["text"] as? String else { await back("--off=failed"); continue }
            if await bridge.tell(session: sid, text: text) != true {
                // A prompt that came up, or the user typing, is no failure; a closed tab would fail for ever.
                if bridge.takesText(sid) { failures[key, default: 0] += 1 }
                await back(failures[key, default: 0] < 3 ? "--auto" : "--off=failed")
                all = false
            }
        }
        if any { await changed() }
        return all && any
    }

    private func changed() async {
        await SharedReads.shared.changed(BoardPush.staleReads)
        BoardEvents.shared.nudge()
    }

    private static func object(_ r: Any?) -> [String: Any]? {
        (r as? String).flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }
}
