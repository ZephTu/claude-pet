import AppKit
import ClaudePetCore

/// Tells sessions about the builds and PRs their tasks watch (`hq watch`): every few minutes hq
/// looks them up and names whom to tell what; this sends it, as the user typing it would. A session
/// that has ended is left alone — its card on the board shows the result, and a button to resume it.
@MainActor
final class WatchController {
    static let shared = WatchController()
    static let prefKey = "hq-watch"
    /// Between looks. A message put off (the session waits on a prompt, or you are typing in its
    /// terminal) is tried again sooner, from what hq already knows.
    private static let every: TimeInterval = 300
    private static let soon: TimeInterval = 60

    private var timer: Timer?
    private var running = false
    private var again = false
    private let bridge = BoardBridge()

    static var isOn: Bool { BoardPrefs.current[prefKey] != "0" }

    func start() {
        schedule(20)
    }

    /// Look now: a link was just added, or the board's setting was turned on.
    func checkSoon() { schedule(1) }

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
        var next = Self.every
        if Self.isOn, BoardBridge.hqInstalled {
            let r = await BoardBridge.hq(["watch", "--json", "--lang=\(UILanguage.isChinese ? "zh" : "en")", "--", "run"], timeout: 120)
            if let text = r.0 as? String, let data = text.data(using: .utf8),
               let doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               doc["busy"] as? Bool != true {
                var told = false
                for t in doc["tell"] as? [[String: Any]] ?? [] {
                    guard t["live"] as? Bool == true, let sid = t["session"] as? String,
                          let message = t["text"] as? String, let ids = t["ids"] as? [String], !ids.isEmpty else { continue }
                    switch await bridge.tell(session: sid, text: message) {
                    case true?:
                        _ = await BoardBridge.hq(["watch", "--session=\(sid)", "--", "sent"] + ids)
                        told = true
                    case false?: next = Self.soon
                    case nil: break     // nothing the pet can type into: the board shows the result
                    }
                }
                if told || (doc["asked"] as? Int ?? 0) > 0 {
                    // The cards' dots: every open board reads again.
                    await SharedReads.shared.changed()
                    BoardEvents.shared.nudge()
                }
            }
        }
        running = false
        if again { again = false; next = 1 }
        schedule(next)
    }
}
