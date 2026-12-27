import Foundation

/// The decisions behind the board's Stop and its messages to background sessions, kept pure so
/// they can be tested without a running Claude Code. Every unclear case comes out as "don't":
/// a process that might be another session is not signalled, and a session that might be
/// mid-turn is not interrupted.
public enum SessionControl {
    /// The session a running Claude Code process is on now, from its own
    /// `~/.claude/sessions/<pid>.json`. That file follows /clear (the same process moves to a
    /// new session) and is rewritten by whichever process holds the pid, so it answers both
    /// "which session is this process" and "is this pid still the one we recorded".
    public static func currentSession(sessionsFile data: Data?) -> String? {
        guard let data, let doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = doc["sessionId"] as? String, !id.isEmpty else { return nil }
        return id
    }

    public static func currentSession(pid: Int32) -> String? {
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/sessions/\(pid).json")
        return currentSession(sessionsFile: try? Data(contentsOf: file))
    }

    /// May the Claude Code process `pid` (already known to be Claude Code) be treated as
    /// `session`? Its sessions file decides when there is one. Without it, a command line that
    /// names a different session says no; one that names none leaves the pet's record to decide.
    /// `arguments` is the process's command line as one string.
    public static func processIsSession(_ session: String, sessionsFile: Data?, arguments: String?) -> Bool {
        if let current = currentSession(sessionsFile: sessionsFile) { return current == session }
        if let args = arguments, args.contains("--session-id") || args.contains("--resume") {
            return args.contains(session)
        }
        return true
    }

    /// What `claude agents --json` says about one session.
    public enum Listing: Equatable {
        /// The command failed or printed something unreadable — nothing is known.
        case unknown
        /// It ran, and the session is not among the running ones.
        case absent
        case running(status: String)
    }

    public static func listing(exitStatus: Int32, output: String, session: String) -> Listing {
        guard exitStatus == 0, let data = output.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return .unknown }
        guard let row = rows.first(where: { ($0["sessionId"] as? String) == session }) else { return .absent }
        return .running(status: status(of: row))
    }

    /// A row's status. One whose process has gone to rest between turns has only a `state` — "blocked" when
    /// its last reply left something to the user, "done" — and no process: idle, there is no turn to break off.
    /// (board.js, agentState, reads the rows the same way.)
    static func status(of row: [String: Any]) -> String {
        if let status = row["status"] as? String, !status.isEmpty { return status.lowercased() }
        let state = (row["state"] as? String ?? "").lowercased()
        return pid(of: row) == nil && ["blocked", "done", "stopped", "failed"].contains(state) ? "idle" : state
    }

    private static func pid(of row: [String: Any]) -> Int32? {
        (row["pid"] as? NSNumber).map(\.int32Value).flatMap { $0 > 1 ? $0 : nil }
    }

    /// The process a listed session runs in, if it has one.
    public static func pid(output: String, session: String) -> Int32? {
        agentRows(output).first { ($0["sessionId"] as? String) == session }.flatMap(pid(of:))
    }

    public static func agentRows(_ output: String) -> [[String: Any]] {
        output.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } ?? []
    }

    /// The short id of the copy that `claude --bg --resume` started in place of continuing the session
    /// (whose own is `bgId`): it does when it takes the session to be running still. Nil: continued as itself.
    public static func copied(output: String, from bgId: String) -> String? {
        for pattern in [#"backgrounded\s*\S\s*([0-9a-f]{8})\b"#, #"started a copy as ([0-9a-f]{8})\b"#] {
            guard let re = try? NSRegularExpression(pattern: pattern),
                  let m = re.firstMatch(in: output, range: NSRange(output.startIndex..., in: output)),
                  let r = Range(m.range(at: 1), in: output) else { continue }
            return output[r] == bgId ? nil : String(output[r])
        }
        return nil
    }

    /// The rows of `claude agents --json`, each with the HQ task its session is bound to (`bindings`: hq's
    /// state/sessions.json): one whose process is at rest is in no record of the pet's, which has the task.
    public static func withTasks(_ output: String, bindings: Data?) -> String {
        guard let bindings, let known = (try? JSONSerialization.jsonObject(with: bindings)) as? [String: Any] else { return output }
        let rows = agentRows(output).map { row -> [String: Any] in
            guard let sid = row["sessionId"] as? String, let task = (known[sid] as? [String: Any])?["task"] as? String else { return row }
            return row.merging(["task": task]) { $1 }
        }
        guard !rows.isEmpty, let data = try? JSONSerialization.data(withJSONObject: rows) else { return output }
        return String(decoding: data, as: UTF8.self)
    }

    /// Only a session that says it is idle is between turns. "waiting" is a turn held open by a
    /// permission prompt or a question; stopping it there would throw that turn away.
    public static func betweenTurns(_ status: String) -> Bool { status.lowercased() == "idle" }
}
