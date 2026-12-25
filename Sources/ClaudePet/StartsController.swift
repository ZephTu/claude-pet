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

    private struct Ask: Decodable {
        let task: String
        let title, dir, prompt, refused: String?
        /// Why hq wouldn't have it started (starts.py, REFUSED).
        var no: String? {
            switch refused {
            case nil: return nil
            case "closed": return L("the task is closed", "任务已经关了")
            case "has-one": return L("it has a session already", "它已经有 session 了")
            case "old": return L("it was asked for while the pet wasn't running", "要开的时候小猫没在运行")
            case "no-folder": return L("the task has no folder to start in", "任务没有工作目录")
            default: return refused
            }
        }
    }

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
            let title = a.title ?? ""
            if let no = a.no {              // said on its card by hq
                say?(L("No session on \(a.task): \(no)", "\(a.task) 没开成 session：\(no)"), a.task)
            } else if let why = await bridge.startAsked(task: a.task, title: title, dir: a.dir ?? "", prompt: a.prompt ?? "") {
                _ = await BoardBridge.hq(["starts", "--", "failed", a.task, why])
                say?(L("No session on \(a.task): \(why)", "\(a.task) 没开成 session：\(why)"), a.task)
            } else {
                say?(L("Started a session on \(a.task) \(title)", "已在 \(a.task) \(title) 上开了 session"), a.task)
            }
        }
        running = false
        guard any else { return }
        await SharedReads.shared.changed()
        BoardEvents.shared.nudge()
    }
}
