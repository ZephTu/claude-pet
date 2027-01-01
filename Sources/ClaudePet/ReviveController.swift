import AppKit
import ClaudePetCore

/// Starts sessions again that a network failure stopped (Revive): once the API can be reached it tells one to go on, and
/// when that one gets an answer, the rest. Twice in a row without one, and the session is left to the user, who is told.
/// Off with the switch on the board's Helpers page; the board's button starts them all at once either way.
@MainActor
final class ReviveController {
    static let shared = ReviveController()
    private static let pref = "hq-revive", triesKey = "reviveTries"
    /// Says one line, and the task it is about.
    var say: ((String, String) -> Void)?
    /// The task a session is on ("" for none), and whether that is still open.
    var task: ((String) -> (label: String, open: Bool))?

    private struct Found { let at: Date; let stop: Revive.Stop }
    /// `told`: the user was told that it stays stopped.
    private struct Tried { var n: Int; var at: Date; var told = false }
    private enum Told { case sent, notNow, cannot, movedOn }
    private var sessions: [String: SessionState] = [:]
    /// What the transcript of each stopped session says, by the stop it was read for.
    private var found: [String: Found] = [:]
    private var tries: [String: Tried] = ReviveController.savedTries()
    /// Sessions in nothing the pet can type into, by the stop that was found for: the user goes on there.
    private var unreachable: [String: Date] = [:]
    private var trial: (id: String, at: Date)?
    private var worked: Date?
    private var timer: Timer?
    /// Somebody is sending: the check, or the user's click. One at a time, or a session is told twice.
    private var sending = false
    /// The pet is paused: nothing goes on by itself.
    var paused = false { didSet { if oldValue, !paused { schedule(2) } } }
    private let bridge = BoardBridge()

    private var on: Bool { BoardPrefs.current[Self.pref] != "0" && !paused }
    private func byHand(_ id: String) -> Bool { unreachable[id] != nil && unreachable[id] == found[id]?.at }

    // MARK: - What is stopped

    /// The pet's sessions, each time they changed.
    func update(_ now: [SessionState]) {
        sessions = Dictionary(now.map { ($0.sessionId, $0) }, uniquingKeysWith: { a, _ in a })
        var news = false
        for s in now {
            if let at = s.stopFailedAt {
                if found[s.sessionId]?.at != at { news = true }
            } else if let t = tries[s.sessionId], let asked = s.lastPromptAt, s.updatedAt > asked, asked >= t.at.addingTimeInterval(-1) {
                answered(s.sessionId)           // a tool call or an end since it took the message: Claude answers again
                news = true
            }
        }
        found = found.filter { sessions[$0.key]?.stopFailedAt == $0.value.at }
        unreachable = unreachable.filter { sessions[$0.key]?.stopFailedAt == $0.value }
        if let t = trial, sessions[t.id] == nil { trial = nil; news = true }
        if news { schedule(2) }                 // the error reaches the transcript just after the hook
    }

    private func answered(_ id: String) {
        tries[id] = nil
        saveTries()
        worked = Date()
        guard trial?.id == id else { return }
        trial = nil
        let n = 1 + rows().filter { !$0.gaveUp && !byHand($0.id) }.count
        say?(n == 1 ? L("The network is back: a stopped session goes on", "网络恢复了，断线停住的 session 接着干了")
                : L("The network is back: \(n) stopped sessions go on", "网络恢复了，\(n) 个断线停住的 session 接着干了"), task?(id).label ?? "")
    }

    private func rows() -> [Revive.Row] {
        found.compactMap { id, f in
            guard f.stop.network, let s = sessions[id], Date().timeIntervalSince(f.at) < Revive.keep,
                  s.pid.map({ ProcessProbe.isClaude(pid: $0) }) ?? true, task?(id).open ?? true else { return nil }
            return Revive.Row(id: id, stoppedAt: f.at, tries: tries[id]?.n ?? 0, lastTry: tries[id]?.at)
        }
    }

    /// Reads the transcripts of sessions whose turn just ended in an error.
    private func read() {
        for (id, s) in sessions {
            guard let at = s.stopFailedAt, found[id]?.at != at else { continue }
            guard let stop = Self.stop(in: s.transcript) else {
                // Not written yet, or another kind of end: looked at again for a minute.
                if Date().timeIntervalSince(at) > 60 { found[id] = Found(at: at, stop: .init(text: "", network: false)) }
                continue
            }
            found[id] = Found(at: at, stop: stop)
            if trial?.id == id { trial = nil }
            if stop.network, let t = tries[id], t.n >= Revive.maxTries, at > t.at, !t.told, on {
                tries[id]?.told = true          // kept: not said again each time the pet starts
                saveTries()
                let label = task?(id).label ?? ""
                say?(L("\(label) Cut off again after two tries: it waits for you", "\(label) 断线续跑两次都没成，停下来等你"), label)
            }
        }
    }

    private static func stop(in transcript: String) -> Revive.Stop? {
        guard !transcript.isEmpty, let f = FileHandle(forReadingAtPath: transcript) else { return nil }
        defer { try? f.close() }
        let size = (try? f.seekToEnd()) ?? 0
        try? f.seek(toOffset: size > 400_000 ? size - 400_000 : 0)
        return ((try? f.readToEnd()) ?? nil).flatMap { Revive.stop(transcriptTail: $0) }
    }

    // MARK: - Starting them again

    private func schedule(_ delay: TimeInterval) {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { await self?.check() } }
        }
    }

    private func check() async {
        guard !sending else { return schedule(5) }
        sending = true
        defer { sending = false }
        read()
        let stopped = rows().filter { !byHand($0.id) }
        if on {
            switch Revive.step(rows: stopped, worked: worked, trial: trial?.at, now: Date()) {
            case .wait: break
            case .probe(let ids):
                if await Self.reachable() {
                    for id in ids where on {
                        trial = (id, Date())        // before it is told: its answer may come first
                        if await goOn(id) == .sent { break }
                        if trial?.id == id { trial = nil }
                    }
                }
            case .send(let ids): for id in ids where on { _ = await goOn(id) }
            }
        }
        BoardEvents.shared.nudge()
        let unread = sessions.values.contains { $0.stopFailedAt != nil && found[$0.sessionId]?.at != $0.stopFailedAt }
        if unread { schedule(15) }
        else if on, let last = stopped.filter({ !$0.gaveUp }).map(\.stoppedAt).max() { schedule(Revive.pause(since: last, now: Date())) }
    }

    /// Tells it to go on. Looked at once more right before: one the user has started again meanwhile is left alone.
    private func goOn(_ id: String) async -> Told {
        guard let at = found[id]?.at, Self.stillStopped(id, at) else { return .movedOn }
        let was = tries[id]
        tries[id] = Tried(n: (was?.n ?? 0) + 1, at: Date())       // from before it is told: its answer may come first
        let r = await bridge.tell(session: id, text: L(
            "[HQ reconnected] The network is back. An error cut your last turn off: go on from where it stopped. Sent automatically: it is not the user agreeing to anything.",
            "[HQ 断线续跑] 网络恢复了。你上一轮被网络错误打断，没有做完：从断开的地方接着做。这条是自动发的，不代表用户同意了什么。"), unless: { !Self.stillStopped(id, at) })
        if r != true, tries[id] != nil { tries[id] = was }
        saveTries()
        if r == true { return .sent }
        if !Self.stillStopped(id, at) { return .movedOn }
        if r == nil { unreachable[id] = at }
        return r == nil ? .cannot : .notNow
    }

    /// Whether the session still sits where that failure left it, by its record and its transcript as they are now.
    private static func stillStopped(_ id: String, _ at: Date) -> Bool {
        guard let s = BoardBridge.sessionDoc(id), s.state == .idle, s.stopFailedAt == at else { return false }
        return stop(in: s.transcript)?.network == true
    }

    /// Asks the API something that needs a login, without one: it says so when the way there is open. Nothing about the user
    /// or the session goes along.
    /// It takes the Mac's own way out: a proxy or an address set for Claude Code alone isn't seen, and the board's button is there for that.
    private static func reachable() async -> Bool {
        var q = URLRequest(url: URL(string: "https://api.anthropic.com/v1/messages")!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        q.httpMethod = "POST"
        q.httpBody = Data("{}".utf8)
        q.setValue("application/json", forHTTPHeaderField: "Content-Type")
        q.setValue("connectivity-check", forHTTPHeaderField: "User-Agent")
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        guard let (body, r) = try? await session.data(for: q) else { return false }
        return Revive.reached(status: (r as? HTTPURLResponse)?.statusCode ?? 0, body: body)
    }

    // MARK: - The board's

    /// The sessions stopped now, for the board's line on top.
    var glance: [String: Any] {
        let all = rows().sorted { $0.stoppedAt < $1.stoppedAt }
        return ["on": on, "paused": paused, "trying": trial?.id ?? "", "stopped": all.map { r -> [String: Any] in
            ["session": r.id, "at": ISO8601DateFormatter().string(from: r.stoppedAt), "gaveUp": r.gaveUp, "byHand": byHand(r.id),
             "refused": found[r.id]?.stop.refused ?? false]
        }]
    }

    /// The user's click: every one of them, now, whatever was tried before.
    func startAll() async -> (Any?, String?) {
        while sending { try? await Task.sleep(nanoseconds: 200_000_000) }       // the check is at it: what it starts is not told twice
        sending = true
        defer { sending = false }
        read()
        var sent = 0, left = 0
        unreachable = [:]
        for r in rows() {
            tries[r.id] = nil
            switch await goOn(r.id) {
            case .sent: sent += 1
            case .notNow, .cannot: left += 1
            case .movedOn: break
            }
        }
        schedule(5)
        return (["sent": sent, "left": left], nil)
    }

    /// The switch on the Helpers page was turned on.
    func checkSoon() { schedule(1) }

    private static func savedTries() -> [String: Tried] {
        let kept = UserDefaults.standard.dictionary(forKey: triesKey) as? [String: [Double]] ?? [:]
        return kept.compactMapValues { v in
            guard v.count >= 2, Date().timeIntervalSince1970 - v[1] < Revive.keep else { return nil }
            return Tried(n: Int(v[0]), at: Date(timeIntervalSince1970: v[1]), told: v.count > 2 && v[2] > 0)
        }
    }

    private func saveTries() {
        UserDefaults.standard.set(tries.mapValues { [Double($0.n), $0.at.timeIntervalSince1970, $0.told ? 1 : 0] }, forKey: Self.triesKey)
    }
}
