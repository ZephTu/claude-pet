import Foundation

/// Which tasks' questions the pet leaves out of its number and its list: those of a task put aside
/// (focus.json's `parked`), unless one was asked, or came back from Later, after that. As the
/// board's askTasks (today.js).
public enum AsideAsks {
    /// `focus`: focus.json as read. `asks`: the open ones, each with its task and when it was asked.
    public static func quiet(focus: Any?, asks: [(task: String, at: Date?)]) -> Set<String> {
        guard let file = focus as? [String: Any], let parked = file["parked"] as? [String: Any] else { return [] }
        let on = Set(file["focus"] as? [String] ?? [])
        var out: Set<String> = []
        for (task, entry) in parked where !on.contains(task) {
            guard let since = ((entry as? [String: Any])?["at"] as? String).flatMap(date) else { continue }
            if !asks.contains(where: { $0.task == task && ($0.at ?? .distantPast) > since }) { out.insert(task) }
        }
        return out
    }

    /// A time as hq writes it, with its zone: `2026-12-27T09:30:00+08:00`.
    public static func date(_ text: String) -> Date? {
        ISO8601DateFormatter().date(from: text)
    }
}
