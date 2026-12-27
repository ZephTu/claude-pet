import Foundation

/// Which subagent it is that asks for permission: what it was sent to do, in the few words the main
/// session gave it ("Review the diff"), and its type ("Explore").
public enum AgentName {
    /// Claude Code keeps both beside the subagent's conversation, in
    /// `<session>/subagents/agent-<id>.meta.json`. Not documented, so it may move: then `name` is
    /// the type, or "" when that isn't known either.
    public static func of(_ id: String, transcript: String, type: String = "") -> (name: String, type: String) {
        var name = "", kind = type
        if let meta = meta(id, transcript: transcript) {
            name = meta["description"] as? String ?? ""
            if kind.isEmpty { kind = meta["agentType"] as? String ?? "" }
        }
        name = short(name)
        kind = short(kind)
        return (name.isEmpty ? kind : name, kind)
    }

    private static func meta(_ id: String, transcript: String) -> [String: Any]? {
        guard transcript.hasSuffix(".jsonl"), !id.isEmpty,
              id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        let file = (id.hasPrefix("agent-") ? id : "agent-" + id) + ".meta.json"
        let main = URL(fileURLWithPath: String(transcript.dropLast(".jsonl".count))).appending(path: "subagents").appending(path: file)
        // The conversation named may be the subagent's own, in that folder.
        let beside = URL(fileURLWithPath: transcript).deletingLastPathComponent().appending(path: file)
        for url in [main, beside] {
            if let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size < 100_000,
               let data = try? Data(contentsOf: url), let d = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { return d }
        }
        return nil
    }

    private static func short(_ s: String) -> String {
        let flat = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return flat.count > 60 ? String(flat.prefix(59)) + "…" : flat
    }
}
