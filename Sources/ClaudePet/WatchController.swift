import AppKit
import ClaudePetCore

/// Tells sessions about the builds and PRs their tasks watch (`hq watch`): every few minutes hq
/// looks them up and names whom to tell what; this sends it, as the user typing it would. A session
/// that has ended is left alone — its card on the board shows the result, and a button to resume it.
/// What a task waits for from other people (hqlib/waits.py) comes the same way, and the pet says it too.
/// The housekeeper goes along (hqlib/house.py): dated todos brought up on their day, next steps that
/// look out of date, tidying once a day; each has its own switch on the board's Helpers page.
@MainActor
final class WatchController {
    static let shared = WatchController()
    /// What `hq watch` can leave out (house.HOUSE_PARTS), and the switch of each.
    static let parts = [("watch", "hq-watch"), ("waits", "hq-waits"), ("wake", "hq-wake"), ("stale", "hq-stale"), ("tidy", "hq-tidy")]
    /// Between looks. A message put off (the session waits on a prompt, or you are typing in its
    /// terminal) is tried again sooner, from what hq already knows: nothing is looked up for it.
    private static let every: TimeInterval = 300
    private static let soon: TimeInterval = 60

    private var timer: Timer?
    private var running = false
    private var again = false
    /// When the builds and PRs are looked up next; until then only what is still to tell is asked for.
    private var lookAt = Date.distantPast
    /// Told, but not written down (hq failed): only that is tried again, never the telling.
    private var unmarked: [String: [String]] = [:]
    private let bridge = BoardBridge()
    /// The pet says one line, and the task it is about ("" for several); set by AppDelegate.
    var say: ((String, String) -> Void)?
    /// How many lines the pet has room for; 0 while it naps or its list is open: hq says it later.
    var room: () -> Int = { 0 }

    private static var off: [String] {
        let prefs = BoardPrefs.current
        return parts.filter { prefs[$0.1] == "0" }.map(\.0)
    }

    func start() {
        // Two pets on one HQ: `hq watch` gives a result to one of them at a time.
        setenv("HQ_WATCH_HOST", "\(ProcessInfo.processInfo.processIdentifier)", 1)
        schedule(20)
    }

    /// Look now: a link was just added, or the board's setting was turned on.
    func checkSoon() {
        lookAt = .distantPast
        schedule(1)
    }

    private func schedule(_ delay: TimeInterval) {
        if running { again = again || delay < Self.soon; return }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { await self?.check() } }
        }
    }

    private func check() async {
        guard !running else { return }
        running = true
        let look = Date() >= lookAt
        if look { lookAt = Date().addingTimeInterval(Self.every) }
        var retry = false
        let off = Self.off
        if off.count < Self.parts.count, BoardBridge.hqInstalled {
            for (sid, ids) in unmarked { await mark(sid, ids) }
            setenv("HQ_WATCH_SAY", String(room()), 1)
            let r = await BoardBridge.hq(["watch", "--json", "--lang=\(UILanguage.isChinese ? "zh" : "en")"]
                + (off.isEmpty ? [] : ["--skip=\(off.joined(separator: ","))"])     // (an hq older than this app has no --skip)
                + ["--", look ? "run" : "pending"], timeout: 120)
            if let text = r.0 as? String, let data = text.data(using: .utf8),
               let doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               doc["busy"] as? Bool != true {
                var told = false
                let news = doc["say"] as? [[String: Any]] ?? []
                for n in news { if let text = n["text"] as? String { say?(text, n["task"] as? String ?? "") } }
                for t in doc["tell"] as? [[String: Any]] ?? [] {
                    guard t["live"] as? Bool == true, let sid = t["session"] as? String,
                          let message = t["text"] as? String, let ids = t["ids"] as? [String], !ids.isEmpty else { continue }
                    if !Set(ids).isDisjoint(with: unmarked[sid] ?? []) { continue }
                    switch await bridge.tell(session: sid, text: message) {
                    case true?:
                        await mark(sid, ids)
                        told = true
                    case false?: retry = true
                    case nil: break     // nothing the pet can type into: the board shows the result
                    }
                }
                if told || !news.isEmpty || (doc["asked"] as? Int ?? 0) > 0 {
                    // The cards' dots: every open board reads again.
                    await SharedReads.shared.changed()
                    BoardEvents.shared.nudge()
                }
            }
        }
        running = false
        let left = max(1, lookAt.timeIntervalSinceNow)
        let next = again ? 1 : retry || !unmarked.isEmpty ? min(Self.soon, left) : left
        again = false
        schedule(next)
    }

    private func mark(_ sid: String, _ ids: [String]) async {
        let r = await BoardBridge.hq(["watch", "--session=\(sid)", "--", "sent"] + ids)
        unmarked[sid] = r.1 == nil ? nil : Array(Set((unmarked[sid] ?? []) + ids))
    }
}
