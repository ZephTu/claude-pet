import Foundation

/// Sessions a network failure cut off, and which to start again when the network is back.
///
/// Claude Code ends such a turn with an error in the transcript and waits for the user. Only a failure on the way to the
/// API counts: no connection, a reply that broke off, a VPN or proxy the API refuses (403, "blocked before it reached").
/// One the user has to deal with (a usage limit, an expired login) is left to them.
public enum Revive {
    /// A turn that ended in an error, as the transcript's last message.
    public struct Stop: Equatable, Sendable {
        public let text: String
        public let network: Bool
        public init(text: String, network: Bool) { self.text = text; self.network = network }
        /// The API was reached and refused where the request came from: mostly a VPN that dropped.
        public var refused: Bool { text.lowercased().contains("blocked before it reached") }
    }

    public static func isNetwork(_ text: String) -> Bool {
        let t = text.lowercased()
        return ["blocked before it reached", "can't reach the api", "can’t reach the api", "connection lost", "connection error", "connection closed",
                "stopped arriving", "check your internet", "enotfound", "econnreset", "econnrefused", "etimedout", "enetunreach",
                "ehostunreach", "epipe", "eai_again", "socket hang up", "fetch failed", "network error", "request timed out"].contains { t.contains($0) }
    }

    /// The error the conversation ends with, from the end of its transcript (a JSON object a line; the first may be cut
    /// short). Nil when it ends with anything else: a reply, a prompt, a tool's result.
    public static func stop(transcriptTail: Data) -> Stop? {
        for line in transcriptTail.split(separator: UInt8(ascii: "\n")).reversed() {
            guard let o = try? JSONSerialization.jsonObject(with: Data(line)) as? [String: Any],
                  let type = o["type"] as? String, type == "assistant" || type == "user",
                  o["isSidechain"] as? Bool != true, o["isMeta"] as? Bool != true else { continue }
            guard type == "assistant", o["isApiErrorMessage"] as? Bool == true else { return nil }
            let content = (o["message"] as? [String: Any])?["content"]
            let text = content as? String
                ?? (content as? [[String: Any]])?.compactMap { $0["text"] as? String }.joined(separator: " ") ?? ""
            return Stop(text: text, network: isNetwork(text))
        }
        return nil
    }

    /// Whether an answer to a request with no login is the API's own: it asks for a login. Anything else — a captive
    /// portal's page, a refusal of where the request came from — is not the way back yet.
    public static func reached(status: Int, body: Data) -> Bool {
        guard status == 401, let o = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return false }
        return (o["error"] as? [String: Any])?["type"] as? String == "authentication_error"
    }

    // MARK: - Whom to start, and when

    public static let keep: TimeInterval = 24 * 3600        // a stop older than this is left alone
    public static let maxTries = 2                          // in a row, then the user is told
    public static let again: TimeInterval = 300             // after a try that failed
    public static let patience: TimeInterval = 600          // for the first one to show that it works

    /// A session the network cut off.
    public struct Row: Equatable, Sendable {
        public let id: String
        public let stoppedAt: Date
        /// Times it was started again since it last got anywhere, and when.
        public let tries: Int
        public let lastTry: Date?
        public init(id: String, stoppedAt: Date, tries: Int = 0, lastTry: Date? = nil) {
            self.id = id; self.stoppedAt = stoppedAt; self.tries = tries; self.lastTry = lastTry
        }
        public var gaveUp: Bool { tries >= Revive.maxTries }
    }

    public enum Step: Equatable, Sendable {
        /// Nothing to do now.
        case wait
        /// Ask the API whether it can be reached; if so, start one, alone: the first of these that takes it.
        case probe([String])
        /// The network is known to be back: start these.
        case send([String])
    }

    /// - Parameter worked: when a session last got an answer from Claude after being started again.
    /// - Parameter trial: when the one that goes first was started, while it hasn't shown yet whether it works.
    public static func step(rows: [Row], worked: Date?, trial: Date?, now: Date) -> Step {
        if let trial, now.timeIntervalSince(trial) < patience { return .wait }
        let ready = rows.filter { r in
            !r.gaveUp && now.timeIntervalSince(r.stoppedAt) < keep && (r.lastTry.map { now.timeIntervalSince($0) >= again } ?? true)
        }.sorted { $0.stoppedAt > $1.stoppedAt }
        guard !ready.isEmpty else { return .wait }
        let proven = worked.map { w in ready.filter { $0.stoppedAt <= w }.map(\.id) } ?? []
        return proven.isEmpty ? .probe(ready.map(\.id)) : .send(proven)
    }

    /// How long until the next look while something is stopped: soon at first, then every five minutes.
    public static func pause(since stop: Date, now: Date) -> TimeInterval {
        now.timeIntervalSince(stop) < 1800 ? 60 : 300
    }
}
