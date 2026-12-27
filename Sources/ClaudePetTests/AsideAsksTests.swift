import ClaudePetCore
import Foundation

/// The questions of tasks put aside: which the pet leaves out (AsideAsks).
enum AsideAsksTests {
    static func run(_ t: Harness) {
        print("\n-- questions of tasks put aside")

        let focus: [String: Any] = ["focus": ["T-1"], "parked": [
            "T-1": ["at": "2026-12-27T10:00:00+08:00"], "T-2": ["at": "2026-12-27T10:00:00+08:00"], "T-3": ["how": "hand"],
        ]]
        let early = AsideAsks.date("2026-12-27T01:00:00+00:00"), late = AsideAsks.date("2026-12-27T03:00:00+00:00")
        t.check("one open when its task was put aside is left out", AsideAsks.quiet(focus: focus, asks: [("T-2", early)]) == ["T-2"])
        t.check("one asked after that counts, and the task's others with it", AsideAsks.quiet(focus: focus, asks: [("T-2", early), ("T-2", late)]).isEmpty)
        t.check("another task's new question doesn't count for it", AsideAsks.quiet(focus: focus, asks: [("T-1", late)]) == ["T-2"])
        t.check("one in Focus, or with no time, is never left out", AsideAsks.quiet(focus: focus, asks: [("T-1", early), ("T-3", early), ("T-2", late)]).isEmpty)
        t.check("no list, or a damaged one, leaves nothing out", AsideAsks.quiet(focus: nil, asks: [("T-2", early)]).isEmpty && AsideAsks.quiet(focus: ["parked": 3], asks: []).isEmpty)
    }
}
