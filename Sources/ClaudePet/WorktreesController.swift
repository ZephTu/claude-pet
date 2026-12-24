import ClaudePetCore
import Foundation

/// Has hq look for git worktrees that finished work left behind (`hq worktrees`), so the board can
/// offer to remove them: once a day, and soon after a task is closed. hq says whether a look is due;
/// asking costs a tenth of a second. Only looks — removing is the user's click on the board.
@MainActor
final class WorktreesController {
    static let shared = WorktreesController()
    static let prefKey = "hq-worktrees"
    private static let every: TimeInterval = 900
    private static let hoursBetweenLooks = 24

    static var isOn: Bool { BoardPrefs.current[prefKey] != "0" }

    func start() { schedule(120) }

    private func schedule(_ delay: TimeInterval) {
        Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { await self?.check() } }
        }
    }

    private func check() async {
        if Self.isOn, BoardBridge.hqInstalled {
            let r = await BoardBridge.hq(["worktrees", "--json", "--older=\(Self.hoursBetweenLooks)", "--", "scan"], timeout: 300)
            if let text = r.0 as? String, let doc = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
               doc["looked"] != nil {
                await SharedReads.shared.changed()
                BoardEvents.shared.nudge()
            }
        }
        schedule(Self.every)
    }
}
