import AppKit
import ClaudePetCore

/// Starts the sessions asked for from a session (`task!: …` in its hq-update): hq writes each request to
/// `<root>/secretary/starts.json`, and this takes them whenever hq's files change. hq hands each out
/// once; one that can't be started is said on its card and by the pet, and not tried again.
@MainActor
final class StartsController {
    static let shared = StartsController()
    /// Says how one went: the text, and the task it is about.
    var say: ((String, String) -> Void)?
    private var running = false
    private let bridge = BoardBridge()

    func start() {
        NotificationCenter.default.addObserver(forName: BoardEvents.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { await self?.check() } }
        }
        Task { await check() }
    }

    private struct Ask: Decodable { let task, title, dir, prompt: String }

    private var waiting: Bool {
        guard BoardBridge.hqInstalled, let root = BoardEvents.hqRoot() else { return false }
        return FileManager.default.fileExists(atPath: root + "/secretary/starts.json")
    }

    private func check() async {
        guard !running, waiting else { return }
        running = true
        var any = false
        while waiting {
            // Taken only when it can be started at once: hq checks then that nobody has started it by hand.
            await BoardBridge.waitWhileTyping()
            let r = await BoardBridge.hq(["starts", "--json", "--", "take"])
            guard let text = r.0 as? String, let a = (try? JSONDecoder().decode([Ask].self, from: Data(text.utf8)))?.first else { break }
            any = true
            if let why = await bridge.startAsked(task: a.task, title: a.title, dir: a.dir, prompt: a.prompt) {
                _ = await BoardBridge.hq(["starts", "--", "failed", a.task, why])
                say?(L("No session on \(a.task): \(why)", "\(a.task) 没开成 session：\(why)"), a.task)
            } else {
                say?(L("Started a session on \(a.task) \(a.title)", "已在 \(a.task) \(a.title) 上开了 session"), a.task)
            }
        }
        running = false
        guard any else { return }
        await SharedReads.shared.changed()
        BoardEvents.shared.nudge()
    }
}
