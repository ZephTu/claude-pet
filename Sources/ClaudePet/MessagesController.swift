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
    private let bridge = BoardBridge()

    func start() {
        schedule(15)
        settle(after: 25)       // a countdown the last run left behind
    }

    /// What the page shows: a file hq writes with every change, so reading it starts no process. Without
    /// one, whether there is a zuliprc to turn the page on with; "{}" hides the page.
    static func view() -> String {
        if let file = viewFile, let text = try? String(contentsOfFile: file, encoding: .utf8) { return text }
        let rc = ProcessInfo.processInfo.environment["HQ_ZULIPRC"] ?? NSHomeDirectory() + "/.zuliprc"
        return BoardEvents.hqRoot() != nil && FileManager.default.fileExists(atPath: rc) ? #"{"on":false}"# : "{}"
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
            pass("task", "title", "note", "url", "seen")
            if let aim = body["aim"] as? String { options.append("--do=\(aim)") }     // "do" says which operation
            options.append(Self.lang)
        case "lookup": timeout = 90
        case "edit", "queue", "opened": pass("text", "to", "shown", "subject")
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
        if r.1 != nil { settle(after: 20) }
    }

    /// hq turns a countdown nobody finished back into a draft (15 s past its end, `MSG_LATE`), but only when
    /// it is run: without this the card would say "Sending…" until the next fetch.
    private func settle(after delay: TimeInterval) {
        Task {
            try? await Task.sleep(for: .seconds(delay))
            guard Self.isOn, BoardBridge.hqInstalled else { return }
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

    private func changed() async {
        await SharedReads.shared.changed(BoardPush.staleReads)
        BoardEvents.shared.nudge()
    }

    private static func object(_ r: Any?) -> [String: Any]? {
        (r as? String).flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }
}
