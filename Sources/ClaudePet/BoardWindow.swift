import AppKit
import ClaudePetCore
import WebKit

/// The HQ task board: tasks, the asks ledger, and live sessions in one window.
///
/// Unlike the pet's own panel this is an ordinary window that takes the
/// keyboard — the board is for typing notes and messages, so it must be key.
/// Everything it shows and changes goes through the `hq` CLI (see hq/README.md);
/// this file only renders a page and relays a short, fixed list of operations.
/// No task logic lives in Swift.
@MainActor
extension NSWindow {
    /// The pet has no main menu (it is an accessory app), so the standard editing shortcuts have
    /// no menu item to fire: copy and paste simply do nothing unless a window routes them by
    /// hand. Every window with text in it does, from its `performKeyEquivalent`.
    ///
    /// Sent along this window's own responder chain rather than to the key window's: the
    /// quick-note panel is non-activating, so the app it belongs to is usually not active.
    func performEditShortcut(_ event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
        var action: String?
        if flags == .command {
            action = ["c": "copy:", "v": "paste:", "x": "cut:", "a": "selectAll:", "z": "undo:"][key]
        } else if flags == [.command, .shift], key == "z" {
            action = "redo:"
        }
        guard let action else { return false }
        return (firstResponder ?? self).tryToPerform(Selector(action), with: self)
    }
}

final class BoardWindow: NSWindow {
    private let webView: WKWebView
    /// Retained for as long as the web view: WKWebView does not own it.
    private let scheme: PetSchemeHandler?
    private let bridge = BoardBridge()
    /// Whether the page has finished loading. Until then a script run on it finds none of its
    /// functions: what `present` asks for waits in `pending` (the last ask wins) — otherwise the
    /// first click after launch, or after a language change, opened the board but not the task.
    private var loaded = false
    private var pending: String?

    init() {
        let config = WKWebViewConfiguration()
        scheme = Bundle.module.url(forResource: "pet", withExtension: nil)
            .map { PetSchemeHandler(root: $0) }
        if let scheme {
            config.setURLSchemeHandler(scheme, forURLScheme: PetSchemeHandler.scheme)
        }
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1180, height: 760), configuration: config)
        super.init(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 760),
                   styleMask: [.titled, .closable, .resizable, .miniaturizable],
                   backing: .buffered, defer: false)
        // A real title bar, painted the board's colour, is what the window is
        // dragged by. The page must not extend under it: WKWebView swallows
        // every mouse event, and `-webkit-app-region` is Electron-only — with
        // the content under the bar the window could not be moved at all.
        title = "HQ"
        titlebarAppearsTransparent = true
        titleVisibility = .hidden
        appearance = NSAppearance(named: .darkAqua)
        backgroundColor = NSColor(calibratedRed: 0.137, green: 0.125, blue: 0.114, alpha: 1)
        isReleasedWhenClosed = false
        minSize = NSSize(width: 760, height: 480)
        contentView = webView
        webView.navigationDelegate = self
        // See PetPanel: handlers go on the view's live configuration copy.
        webView.configuration.userContentController.addScriptMessageHandler(
            bridge, contentWorld: .page, name: "hq")
        webView.configuration.userContentController.installLanguageScript()
        center()
        setFrameAutosaveName("HQBoard")
        // Told when what the board shows may have changed (BoardPush): the page reads again
        // then, and polls only now and then.
        NotificationCenter.default.addObserver(forName: BoardEvents.changed, object: nil, queue: .main) { [weak self] note in
            let n = note.userInfo?["n"] as? Int ?? 0
            MainActor.assumeIsolated {
                guard let self, self.loaded else { return }
                self.webView.evaluateJavaScript("window.hqPush && window.hqPush(\(n));")
            }
        }
        if let url = PetSchemeHandler.url(path: "board/board.html") {
            webView.load(URLRequest(url: url))
        } else {
            NSLog("ClaudePet: board resources missing from bundle")
        }
    }

    /// The language changed: reload whatever page is showing, in the new one.
    func reloadForLanguage() {
        webView.configuration.userContentController.installLanguageScript()
        loaded = false
        webView.reload()
    }

    /// Runs a script on the page now, or once it has loaded.
    private func run(_ script: String) {
        if loaded { webView.evaluateJavaScript(script) } else { pending = script }
    }

    /// Brings the board forward and gives it the keyboard. The pet is an
    /// accessory app, so it has to activate itself for the window to be key.
    /// - Parameter session: with `task`, the session to pick out on that task's card, its
    ///   conversation opened in Peek — a click on it in the pet, see ClickTarget.
    func present(reveal task: String = "", session: String = "") {
        showInDock(true)
        // Minimised, it would stay in the Dock: every way of opening the board restores it.
        if isMiniaturized { deminiaturize(nil) }
        // Activation is only a request on macOS 14+, and an accessory app
        // asking from a menu or a click on a non-activating panel is often
        // refused — the window then opened *behind* the frontmost app, which
        // looked like the first "Task Board…" doing nothing. Order it front
        // regardless, then ask for the keyboard.
        NSApp.activate()
        orderFrontRegardless()
        makeKey()
        if task.isEmpty {
            run("window.hqRefresh && window.hqRefresh();")
        } else if task == "jobs" {
            run("window.hqShowJobs && window.hqShowJobs();")
        } else {
            // Ids look like T-123; anything else is not passed into the page.
            let safe = task.range(of: #"^T-\d+$"#, options: .regularExpression) != nil ? task : ""
            // Session ids are uuids; the same rule.
            let sid = session.range(of: #"^[0-9A-Za-z-]+$"#, options: .regularExpression) != nil ? session : ""
            run("window.hqReveal && window.hqReveal('\(safe)', '\(sid)');")
        }
    }

    // MARK: - Dock and Cmd-Tab while the board is open

    /// The pet lives outside the Dock and Cmd-Tab (an accessory app). While
    /// the board is open it joins both, with the pet as its icon, so the board
    /// can be switched back to like any window; closing the board takes it out
    /// again. A board that is merely behind other windows keeps its place.
    private func showInDock(_ on: Bool) {
        let policy: NSApplication.ActivationPolicy = on ? .regular : .accessory
        if NSApp.activationPolicy() != policy {
            if on { NSApp.mainMenu = Self.boardMenu() }
            NSApp.setActivationPolicy(policy)
        }
        guard on, let icon = Self.dockIcon() else { return }
        // The icon every time: the skin may have changed while the board was open (it is cached).
        // After the policy switch, and once more on the next turn: the bundle has no icon file,
        // and the Dock tile it builds for a newly regular app came up blank (the generic app
        // icon) until a click redrew it, when the icon had been set before the switch.
        NSApp.applicationIconImage = icon
        DispatchQueue.main.async {
            guard NSApp.activationPolicy() == .regular else { return }
            NSApp.applicationIconImage = icon
            NSApp.dockTile.display()
        }
    }

    override func close() {
        super.close()
        showInDock(false)
    }

    override func orderOut(_ sender: Any?) {
        super.orderOut(sender)
        showInDock(false)
    }

    /// A regular app shows a menu bar; this is the least it needs: close the
    /// board (Cmd-W) and quit. Quit carries no Cmd-Q on purpose: Cmd-Q is
    /// pressed by reflex to close a window, and here it would take the pet
    /// away with the board. Quitting from the menu or the Dock is deliberate.
    private static func boardMenu() -> NSMenu {
        let main = NSMenu()
        let appItem = NSMenuItem()
        let app = NSMenu()
        app.addItem(withTitle: L("Close Task Board", "关闭任务看板"), action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        app.addItem(.separator())
        app.addItem(withTitle: L("Quit Claude Pet", "退出 Claude Pet"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        appItem.submenu = app
        main.addItem(appItem)
        return main
    }

    /// The pet as the app icon: the current skin's idle picture on a rounded
    /// tile in the board's colour, drawn once per skin.
    private static var iconCache: (skin: String, image: NSImage)?
    /// The skin the pet wears now (the board draws the secretary with its face).
    static func currentSkin() -> String {
        UserDefaults.standard.string(forKey: "petSkin") ?? PetSkins.defaultID
    }
    private static func dockIcon() -> NSImage? {
        let skin = currentSkin()
        if let cached = iconCache, cached.skin == skin { return cached.image }
        guard let root = Bundle.module.url(forResource: "pet", withExtension: nil) else { return nil }
        let picture = [skin, PetSkins.defaultID].lazy
            .compactMap { NSImage(contentsOf: root.appendingPathComponent("skins/\($0)/assets/idle.png")) }
            .first
        guard let picture else { return nil }
        let side: CGFloat = 512
        let icon = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            // Apple's icon grid: the tile is ~80% of the canvas, corners ~22% of the tile.
            let tile = rect.insetBy(dx: side * 0.1, dy: side * 0.1)
            let path = NSBezierPath(roundedRect: tile, xRadius: tile.width * 0.225, yRadius: tile.width * 0.225)
            NSColor(calibratedRed: 0.137, green: 0.125, blue: 0.114, alpha: 1).setFill()
            path.fill()
            NSGraphicsContext.saveGraphicsState()
            path.addClip()
            picture.draw(in: tile.insetBy(dx: tile.width * 0.06, dy: tile.width * 0.06))
            NSGraphicsContext.restoreGraphicsState()
            return true
        }
        iconCache = (skin, icon)
        return icon
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if pasteImageForPage(event) { return true }
        return performEditShortcut(event) || super.performKeyEquivalent(with: event)
    }

    /// ⌘V with an image on the pasteboard that the web view can't read itself — a BMP, which is
    /// what Deskflow puts there — would paste nothing at all: the image goes to the page as PNG
    /// instead. When no message box has the focus, the page says so and the paste goes on as usual.
    private func pasteImageForPage(_ event: NSEvent) -> Bool {
        guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
              event.charactersIgnoringModifiers?.lowercased() == "v",
              let img = PasteboardImage.forWeb(.general) else { return false }
        let url = "data:\(img.mime);base64,\(img.data.base64EncodedString())"
        webView.evaluateJavaScript("window.pasteImage ? window.pasteImage('\(url)') : false") { [weak self] took, _ in
            guard let self, (took as? Bool) != true else { return }
            _ = (self.firstResponder ?? self).tryToPerform(#selector(NSText.paste(_:)), with: self)
        }
        return true
    }

    /// Renders the live board to a PNG — the development check for layout,
    /// since screen capture needs a permission this app should not ask for.
    /// Waits for the page to load real data through hq, runs an optional
    /// script (expand a task, open a peek), then snapshots.
    func renderPreview(to path: String, script: String, done: @escaping @MainActor (Bool) -> Void) {
        setFrameOrigin(NSPoint(x: 40, y: 40))
        orderFrontRegardless()
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in
            webView.evaluateJavaScript(script.isEmpty ? "null" : script) { _, _ in
                // RENDER_WAIT: seconds to give a script that goes on for longer.
                let wait = Double(ProcessInfo.processInfo.environment["RENDER_WAIT"] ?? "") ?? 1.5
                DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [self] in
                    webView.takeSnapshot(with: nil) { image, _ in
                        MainActor.assumeIsolated {
                            guard let tiff = image?.tiffRepresentation,
                                  let rep = NSBitmapImageRep(data: tiff),
                                  let png = rep.representation(using: .png, properties: [:])
                            else { return done(false) }
                            done((try? png.write(to: URL(fileURLWithPath: path))) != nil)
                        }
                    }
                }
            }
        }
    }
}

/// Relays the page's requests to `hq` and to the terminals. Every operation is
/// on a fixed list and every argument is passed as a separate argv entry, so
/// nothing the page sends is ever interpreted by a shell.
@MainActor
final class BoardBridge: NSObject, WKScriptMessageHandlerWithReply {
    private static let orcaBundleID = "com.stablyai.orca"
    /// The installed hq a recurring job runs (not the one bundled for the board's own calls).
    static let hqBin = FileManager.default.homeDirectoryForCurrentUser.path + "/.claude/hq/bin/hq"
    /// The pet's unread finishes per session, and how the board marks one session's read.
    /// Set by the app; nil when the board is rendered on its own (`--render-board`).
    static var unreadBySession: (() -> [String: Int])?
    /// What the pet's list draws each session's dot from — the board draws the same dot.
    static var petDots: (() -> [String: [String: Any]])?
    static var onSeen: ((String) -> Void)?
    /// Plans (by askId) the board has pressed Enter on — see approvePlan.
    private static var approvedPlans = Set<String>()
    /// A session's conversation was just opened in Peek. The jump log notes how long before a
    /// jump that was — see JumpLog.
    static var onPeek: ((String) -> Void)?
    /// Settings → "Clicking a Session Opens" ("terminal" or "board"), shared with the pet's
    /// menu: read with the pet's state, set from the board's settings.
    static var clickTarget: (() -> String)?
    static var onClickTarget: ((String) -> Void)?
    /// Answers a session's permission prompt the way the pet's Allow / Deny does — see
    /// PermissionDecision. The askId comes from the pet's own dots, so a click can only answer the
    /// prompt that was on screen; one that has since gone away approves nothing.
    static var onDecide: ((String, String, PermissionDecision.Behavior) -> Void)?
    /// Answers a question or a plan the pet is holding open: session id, then the answer.
    static var onReply: ((String, PermissionDecision.Answer) -> Void)?

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        // Only the board's own page may use the bridge — see BoardNavigation.
        let origin = message.frameInfo.securityOrigin
        guard BoardNavigation.trusted(mainFrame: message.frameInfo.isMainFrame,
                                      scheme: origin.protocol, host: origin.host) else {
            NSLog("ClaudePet: board bridge ignored a message from \(origin.protocol)://\(origin.host)")
            return (nil, L("not from the board", "不是看板发来的"))
        }
        return await handle(message.body as? [String: Any] ?? [:])
    }

    /// One request from the board: from its window on the Mac, or from a phone over the local
    /// network — see BoardServer, which turns away what only the Mac may do first.
    func handle(_ body: [String: Any]) async -> (Any?, String?) {
        // The Mac's window and every phone share the polled reads (SharedReads); anything else
        // may change what they say, so what is kept is dropped before it runs and once it is done.
        let op = body["op"] as? String ?? ""
        guard SharedReads.changes(op) else {
            let r = await perform(body)
            // Leaves hq's answers as they were, but which cards were read is shown on every board
            // (their "updated" marks — BoardSeen): the others hear of it.
            if op == "card-seen" { await MainActor.run { BoardEvents.shared.nudge() } }
            return r
        }
        await SharedReads.shared.changed()
        let r = await perform(body)
        await SharedReads.shared.changed()
        // Every other open board hears of it too — what changed may be in no watched file (a
        // setting, a quick phrase, the secretary's state).
        await MainActor.run { BoardEvents.shared.nudge() }
        return r
    }

    /// A read every open board polls: shared between them for a moment (SharedReads.ttl).
    private func shared(_ op: String, _ args: [String]) async -> (Any?, String?) {
        let a = await SharedReads.shared.read(op, ttl: SharedReads.ttl(op) ?? 0) {
            await Self.hqText(args, timeout: Self.readTimeout)
        }
        return (a.text, a.error)
    }

    private func perform(_ body: [String: Any]) async -> (Any?, String?) {
        func str(_ key: String) -> String { body[key] as? String ?? "" }

        switch body["op"] as? String ?? "" {
        case "board": return await shared("board", ["board", "--json"])
        case "sessions": return await shared("sessions", ["sessions", "--json"])
        // The Focus cards' ⚠ lines (polled about once a minute: it reads each task's sessions).
        case "status": return await shared("status", ["status", "--focus", "--json"])
        case "peek":
            // An open conversation shows the newest reply: that is reading it.
            let r = await hq(["peek", str("session"), "-n", "30", "--json", "--meta"], timeout: Self.readTimeout)
            if r.1 == nil {
                // (Unless it says nobody is looking: a task's window left open behind something else.)
                if body["seen"] as? Bool != false { Self.onSeen?(str("session")) }
                // Opening it, not the refreshes every few seconds while it stays open.
                if body["opened"] as? Bool == true { Self.onPeek?(str("session")) }
            }
            return r
        case "seen":
            // A task's window showed this session's conversation:
            // that is reading them, as a Peek is.
            for sid in body["sessions"] as? [String] ?? [] where !sid.isEmpty { Self.onSeen?(sid) }
            return (["ok": true], nil)
        case "commands":
            // The skills this session can run as slash commands, for the message box's completion.
            return await hq(["peek", str("session"), "--commands", "--json"])
        case "files":
            // The reading area's file list: what a session made, a folder of its, or a search in them.
            return await hq(["files", "--json", "--session=" + str("session"), "--task=" + str("task"),
                             "--dir=" + str("dir"), "--find=" + str("find")], timeout: Self.readTimeout)
        case "find-file":
            // Which file a path in a reply means: often only a name, in a folder the session has left.
            // (`=`, and `--` before the path: a value starting with "-" is no option.)
            return await hq(["find-file", "--json", "--session=" + str("session"), "--task=" + str("task"),
                             "--cwd=" + str("cwd"), "--", str("path")], timeout: Self.readTimeout)
        case "peek-tool":
            // One tool call's full input and output, for a Peek row that was opened.
            return await hq(["peek", str("session"), "--tool", str("id"), "--json"])
        case "pet":
            var pet: [String: Any] = ["unread": Self.unreadBySession?() ?? [:], "dots": Self.petDots?() ?? [:]]
            if let usage = Self.usage?() { pet["usage"] = usage }
            if let target = Self.clickTarget?() { pet["clickTarget"] = target }
            pet["skin"] = BoardWindow.currentSkin()
            pet["prefs"] = BoardPrefs.current
            pet["phrases"] = BoardPhrases.current
            pet["seenCards"] = BoardSeen.current
            pet["secretary"] = SecretaryController.shared.glance
            pet["revive"] = ReviveController.shared.glance
            let data = (try? JSONSerialization.data(withJSONObject: pet, options: [.sortedKeys])) ?? Data("{}".utf8)
            return (String(decoding: data, as: UTF8.self), nil)
        case "board-prefs":
            // How sessions start (skip permissions, where they open) and what finishing a task
            // does to its sessions: one choice for the Mac's board and every phone's — see BoardPrefs.
            BoardPrefs.save(body["prefs"] as? [String: Any] ?? [:])
            if WatchController.parts.contains(where: { (body["prefs"] as? [String: Any])?[$0.1] as? String == "1" }) { WatchController.shared.checkSoon() }
            if (body["prefs"] as? [String: Any])?["hq-revive"] as? String == "1" { ReviveController.shared.checkSoon() }
            return (["ok": true], nil)
        // Every session a network failure stopped, told to go on now (ReviveController).
        case "revive": return await ReviveController.shared.startAll()
        // The PRs the user's todos ask them to merge, and merging one they clicked twice for.
        case "merges": return await hq(["merge", "--json"], timeout: 60)
        case "merge":
            let r = await hq(["merge", "--json", "--head=\(str("head"))", "--base=\(str("base"))", "--", "do", str("url")], timeout: 120)
            if r.1 == nil { WatchController.shared.checkSoon() }        // its todo is ticked, and its session told
            return r
        case "prefs-do":
            // What the user said they want from now on: kept for every task or a project, for this once, or taken back.
            let act = str("action")
            guard ["keep", "project", "once", "undo"].contains(act), !str("id").isEmpty else { return (nil, "unknown prefs action") }
            return await hq(["prefs", "--json", "--", act, str("id")] + (str("text").isEmpty || act == "undo" || act == "once" ? [] : [str("text")]))
        case "card-seen":
            // Cards just read in their task's window (or new to the board): what they
            // look like now — see BoardSeen.
            BoardSeen.save(body["cards"] as? [String: Any] ?? [:])
            return (["ok": true], nil)
        case "phrases":
            // One change at a time, applied to the stored list — one list for the Mac and every phone.
            guard let list = BoardPhrases.change(action: str("action"), text: str("text"),
                                                 at: (body["at"] as? NSNumber)?.intValue) else {
                return (nil, "unknown phrase change")
            }
            return (["phrases": list], nil)
        case "phrase-suggest": return (["suggestions": await BoardPhrases.suggestions()], nil)
        // Phone access (BoardServer): on or off, pairing a phone, the paired ones. The Mac's
        // window only — BoardServer refuses these from a phone.
        case "remote": return (BoardServer.shared.status(), nil)
        case "remote-enable": return BoardServer.shared.setEnabled(body["on"] as? Bool == true)
        case "remote-tailnet": return await BoardServer.shared.setTailnet(body["on"] as? Bool == true)
        case "remote-pair": return BoardServer.shared.pair(overTailnet: body["via"] as? String == "tailnet")
        case "remote-revoke": return BoardServer.shared.revoke(str("id"))
        case "click-target":
            Self.onClickTarget?(str("value"))
            return ("ok", nil)
        case "resolve":
            let r = await hq(["ask", "resolve", str("id"), str("resolution"),
                              "--via", "board", "--note=\(str("note"))"])
            // A yes to one of the secretary's proposals: it carries it out now, not at its next chat.
            // Not "To todo": the user took that one on themselves.
            if r.1 == nil {
                secretary.answered(askID: str("id"), resolution: str("resolution"), toTodo: body["toTodo"] as? Bool == true)
            }
            return r
        case "reopen":
            let r = await hq(["ask", "reopen", str("id"), "--via=board"])
            if r.1 == nil { secretary.reopened(askID: str("id")) }    // an Undo: the secretary leaves it
            return r
        case "snooze":
            // "Later": the ask stays open, out of sight until tomorrow (or `until`; "" brings it back).
            let until = body["until"] as? String
            return await hq(["ask", "snooze", str("id"), "--via=board"] + (until.map { ["--until=\($0)"] } ?? []))
        case "delivered":
            return await hq(["ask", "delivered", str("id"), "--session=\(str("session"))"] + (body["undo"] as? Bool == true ? ["--undo"] : []))
        case "todo":
            let index = (body["index"] as? Int).map(String.init) ?? str("index")
            // The text guards against the card having changed since the board read it.
            let text = str("text").isEmpty ? [] : ["--text=\(str("text"))"]
            return await hq(["todo", str("task"), index, str("state"), "--via=board"] + text)
        case "todo-date":
            // When you want to see it: `due` by a day, `later` not before one, neither: no date.
            let index = (body["index"] as? Int).map(String.init) ?? str("index")
            let dates = ["due", "later"].filter { !str($0).isEmpty }.map { "--\($0)=\(str($0))" }
            return await hq(["todo", str("task"), index, "date", "--text=\(str("text"))"] + dates)
        case "split":
            // An open todo becomes a task of its own, and waits for it.
            let index = (body["index"] as? Int).map(String.init) ?? str("index")
            return await hq(["split", str("task"), index, "--json", "--text=\(str("text"))"])
        case "finish":
            // Closes a task with each open todo as the user chose: on a new card, dropped, or done.
            var args = ["finish", "--json", "--via=board"]
            if !str("status").isEmpty { args.append("--status=\(str("status"))") }
            if !str("title").isEmpty { args.append("--title=\(str("title"))") }
            for k in ["move", "drop", "done"] { args += ((body[k] as? [String]) ?? []).map { "--\(k)=\($0)" } }
            return await hq(args + ["--", str("task")])
        case "watch":
            // A link the task watches: add | drop, or `sent` once an ended session was resumed with
            // its result. A look follows an added one at once (WatchController).
            switch str("action") {
            case "add":
                let r = await hq(["watch", "--", "add", str("task"), str("text")])
                if r.1 == nil { WatchController.shared.checkSoon() }
                return r
            case "drop": return await hq(["watch", "--", "drop", str("task"), str("url")])
            case "sent": return await hq(["watch", "--session=\(str("session"))", "--", "sent"] + ((body["ids"] as? [String]) ?? []))
            // The user has seen news on what the task waits for: HQ goes on looking from here.
            case "seen": return await hq(["watch", "--", "seen"] + ((body["ids"] as? [String]) ?? []))
            default: return (nil, "unknown watch action")
            }
        // The housekeeper's page: what it brings up when, and its record; taking one of those back.
        case "house": return await hq(["house", "--json"])
        case "house-do":
            guard ["undo", "dismiss"].contains(str("action")), !str("id").isEmpty else { return (nil, "unknown house action") }
            return await hq(["house", "--", str("action"), str("id")])
        case "look-do":
            // The user's answer to one of the secretary's proposals, or what they tell it.
            let act = str("action"), what = str(act == "say" ? "text" : "id")
            guard ["take", "refuse", "undo", "say", "unsay", "allow"].contains(act), !what.isEmpty else { return (nil, "unknown look action") }
            let why = ["handled", "minor", "never"].contains(str("reason")) ? ["--reason=\(str("reason"))"] : []
            return await hq(["look", "--json"] + why + ["--", act, what])
        case "review-do":
            // The review queue: start a look, leave a PR alone, draft a reminder, a setting, what the
            // duty remembers, something of the user's own to review. None posts on GitHub.
            let act = str("action"), key = str("key")
            if act == "scan" { return await hq(["intake"], timeout: 300) }
            guard ["start", "check", "uncheck", "leave", "unleave", "nudge", "set", "remember", "decline", "forget", "add", "card"].contains(act), !key.isEmpty else { return (nil, "unknown review action") }
            var args = ["intake", "--lang=\(str("lang") == "zh" ? "zh" : "en")"]
            // Its folder wasn't trusted yet, and the user said to trust it (see `untrusted`).
            if str("trust") == "yes", !str("folder").isEmpty { args.append("--trust=\(str("folder"))") }
            return await hq(args + ["--", act, key] + (act == "set" || act == "forget" ? [str("set")] : []), timeout: 120)
        case "worktrees": return await hq(["worktrees", "--json", "--", "list"])
        case "worktrees-do":
            // Cleaning up after finished work: the user picked it on the board. hq looks at a folder
            // again before removing it, and leaves one that isn't as it was shown (`sig`).
            let act = str("action"), path = str("path")
            if act == "scan" { return await hq(["worktrees", "--json"] + (str("task").isEmpty ? [] : ["--task=\(str("task"))"]) + ["--", "scan"], timeout: 300) }
            guard ["remove", "restore", "keep", "unkeep", "fine", "unfine"].contains(act), !path.isEmpty else { return (nil, "unknown worktrees action") }
            var opts = act == "remove" ? ["--sig=\(str("sig"))"] : []
            if act == "fine" { opts = ((body["files"] as? [String]) ?? []).map { "--file=\($0)" } }     // what the user was shown
            guard act != "fine" || !opts.isEmpty else { return (nil, "no files given") }
            return await hq(["worktrees", "--json"] + opts + ["--", act, path], timeout: 660)
        case "set":
            let fields = (body["fields"] as? [String]) ?? []
            guard !fields.isEmpty else { return (nil, L("no fields", "没有要改的字段")) }
            return await hq(["set", str("task")] + fields)
        case "log": return await hq(["log", str("task"), "--", str("message")])
        case "focus":
            let opts = ["how", "until"].filter { !str($0).isEmpty }.map { "--\($0)=\(str($0))" }
            return await hq(["focus", "--json"] + opts + ["--", str("action")] + ((body["tasks"] as? [String]) ?? []))
        case "project":
            // `project [options] ACTION -- NAMES…`: after "--" a name or a section's text starting with
            // "-" can't read as an option (a Done when list is "- …" lines). Options go before the
            // action: Python 3.9's argparse (the app's python3) fills ACTION alone when an option
            // sits between it and "--", then rejects the names.
            let action = str("action")
            var opts: [String] = []
            if action == "add" {
                for p in (body["paths"] as? [String]) ?? [] { opts.append("--path=\(p)") }
                for k in ["kind", "title", "due", "parent"] where !str(k).isEmpty { opts.append("--\(k)=\(str(k))") }
            }
            if let to = body["to"] as? String { opts.append("--to=\(to)") }
            let names = (body["names"] as? [String]) ?? []
            let r = await hq(["project"] + opts + [action, "--"] + names)
            // A renamed project's recurring work makes its cards under the new name.
            if action == "rename", r.1 == nil, names.count == 2 {
                JobsController.shared.retargetRecurring(from: names[0], to: names[1], hq: Self.hqBin)
            }
            return r
        case "ref": return await hq(["ref", str("action"), str("task"), "--", str("ref")])
        case "workdir": return await hq(["workdir", str("action"), str("task"), "--", str("path")])
        case "continue": return await hq(["continue", str("task"), "--json"])
        case "addtodo": return await hq(["addtodo", str("task"), "--", str("text")])
        case "bind": return await hq(["bind", str("task"), "--session=\(str("session"))"])
        case "unbind": return await hq(["unbind", "--session=\(str("session"))"])
        case "new":
            var args = ["new"]
            if !str("workdir").isEmpty { args.append("--workdir=\(str("workdir"))") }
            if !str("project").isEmpty { args.append("--project=\(str("project"))") }
            for k in ["goal", "template", "phase", "from"] where !str(k).isEmpty { args.append("--\(k)=\(str(k))") }
            if body["focus"] as? Bool == false { args.append("--no-focus") }
            return await hq(args + ["--", str("title")])
        case "recur-save":
            // A duty's recurring work: a shell job that makes a card from one of its templates.
            return await JobsController.shared.saveRecurring(str("id"), hq: Self.hqBin, project: str("project"), template: str("template"),
                                                             start: body["start"] as? Bool == true, schedule: body["schedule"] as? [String: Any] ?? [:])
        case "send":
            let r = await send(session: str("session"), text: str("text"), queue: body["queue"] as? Bool ?? false,
                               bg: str("bg"), outbox: body["outbox"] as? Bool ?? false)
            if r.1 == nil { Self.onSeen?(str("session")) }   // replying means you read it
            return r
        case "interrupt": return await interrupt(session: str("session"), bg: str("bg"))
        case "saveImage": return saveImage(dataURL: str("data"))
        case "note-add":
            return await Self.noteAdd(text: str("text"), images: body["images"] as? [String] ?? [], via: "board")
        case "note-sort": return await Self.noteSort(str("id"))
        case "note-move":
            // Each field as --name=value: a text starting with "-" must not read as an option. Options
            // first and the action word after "--" (see noteAdd).
            // An update's `done` is a list: one --done= per todo it ticks.
            let fields = ["task", "owner", "text", "title", "project", "workdir", "next", "state", "status"]
                .filter { !str($0).isEmpty }.map { "--\($0)=\(str($0))" }
                + ((body["done"] as? [String]) ?? []).map { "--done=\($0)" }
            return await hq(["inbox", "--json"] + fields + ["--", "move", str("id"), str("kind")])
        case "note-drop": return await hq(["inbox", "--json", "--", "drop", str("id")])
        case "note-restore": return await hq(["inbox", "--json", "--", "restore", str("id")])
        // The Messages page: what it shows, and something done on it (MessagesController).
        case "messages": return (MessagesController.view(), nil)
        case "message": return await MessagesController.shared.act(str("do"), id: str("id"), body: body)
        case "launch":
            return await launch(task: str("task"), title: str("title"), dir: str("dir"),
                                place: str("where"), prompt: str("prompt"), skip: body["skip"] as? Bool ?? false,
                                focus: body["focus"] as? Bool ?? true, trust: str("trust"), shown: str("folder"))
        case "history": return await hq(["history", str("task"), "--json"])
        case "resume":
            return await resume(task: str("task"), session: str("session"), dir: str("dir"),
                                place: str("where"), skip: body["skip"] as? Bool ?? false, name: str("name"),
                                focus: body["focus"] as? Bool ?? true, closeOrca: body["closeOrca"] as? Bool ?? false,
                                text: str("text"), trust: str("trust"), shown: str("folder"))
        case "attach": return await openInTerminal(place: str("where"), dir: NSHomeDirectory(),
                                                    command: [await claudePath() ?? "claude", "attach", str("session")],
                                                    title: "attach " + str("session").prefix(8))
        case "stop":
            guard let claude = await claudePath() else { return (nil, L("can't find the claude command", "找不到 claude 命令")) }
            let r = await Self.run(claude, ["stop", str("session")])
            return r.status == 0 ? (["ok": true], nil) : (nil, r.err.isEmpty ? r.out : r.err)
        case "stop-session": return await stopSession(str("session"))
        case "agents":
            // Background sessions have no terminal, so the pet's records can't say what they are;
            // `claude agents --json` can.
            // Shared like the board's own reads, and for longer: it starts a whole Claude Code.
            guard let claude = await claudePath() else { return ("[]", nil) }
            let a = await SharedReads.shared.read("agents", ttl: SharedReads.ttl("agents") ?? 0) {
                let r = await Self.run(claude, ["agents", "--json"], timeout: Self.readTimeout)
                return r.status == 0 ? .init(text: r.out, error: nil) : .init(text: nil, error: "claude agents failed")
            }
            // A failed (or timed-out) read says nothing about which sessions run in the background:
            // keep the last list it gave. An empty one would put a background session back in the
            // terminal its record inherited, and a message could be typed into that tab.
            if let text = a.text { Self.lastAgents = text }
            let bindings = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/hq/state/sessions.json")
            return (SessionControl.withTasks(a.text ?? Self.lastAgents ?? "[]", bindings: try? Data(contentsOf: bindings)), nil)
        case "decide":
            guard let behavior = PermissionDecision.Behavior(rawValue: str("behavior")),
                  !str("session").isEmpty, !str("ask").isEmpty else { return (nil, L("bad decision", "无效的决定")) }
            guard let decide = Self.onDecide else { return (nil, L("answer it in the terminal", "请到终端里回应")) }
            // The prompt the click was for must still be the one the pet can answer: a hold that
            // ended, or a prompt replaced since the board drew it, approves nothing.
            guard (Self.petDots?()[str("session")]?["askId"] as? String) == str("ask") else {
                return (nil, L("that prompt is no longer waiting here — answer it in the terminal", "这个请求已经不在这里等了 — 请到终端里回应"))
            }
            decide(str("session"), str("ask"), behavior)
            return (["ok": true], nil)
        case "prompt": return Self.prompt(session: str("session"))
        case "answer-question":
            let answers = (body["answers"] as? [String: Any] ?? [:]).compactMapValues { $0 as? String }
                .filter { !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            guard !answers.isEmpty else { return (nil, L("pick an answer first", "先选一个回答")) }
            return reply(session: str("session"), ask: str("ask"), kind: "question",
                         PermissionDecision.Answer(askId: str("ask"), behavior: .allow, answers: answers))
        case "plan-feedback":
            let text = str("text").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return (nil, L("say what to change first", "先写下要改什么")) }
            return reply(session: str("session"), ask: str("ask"), kind: "plan",
                         PermissionDecision.Answer(askId: str("ask"), behavior: .deny,
                                                   message: BoardPrompt.planFeedback(text)))
        case "plan-approve": return await approvePlan(session: str("session"), ask: str("ask"), bg: str("bg"))
        case "jump":
            let origin = TerminalJump.Origin(session: str("session"), source: str("from").isEmpty ? "board" : str("from"),
                                             view: str("view"))
            guard let t = terminal(of: str("session"), bg: str("bg")) else {
                // Logged anyway: the log is about why the user wanted the terminal, not whether it worked.
                TerminalJump.record?(origin, "")
                return (nil, str("bg").isEmpty ? L("no terminal recorded for this session", "没有记录这个 session 的终端")
                                               : L("it runs in the background, in no terminal — Attach to open it", "它在后台运行，不在任何终端里 — 用 Attach 打开"))
            }
            // The page says which button: a card's session row, the sessions list, Peek, …
            TerminalJump.jump(kind: t.kind, handle: t.handle, from: origin)
            Self.onSeen?(str("session"))
            return (["ok": true], nil)
        case "copy":
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(str("text"), forType: .string)
            return (["ok": true], nil)
        case "openURL":
            guard let url = URL(string: str("url")),
                  let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme)
            else { return (nil, L("only web links can be opened", "只能打开网页链接")) }
            NSWorkspace.shared.open(url)
            return (["ok": true], nil)
        case "openPath": return openPath(str("path"), cwd: str("cwd"))
        // The board's reading area: a Markdown or text file shown on the board itself.
        case "read-asset":
            return DocReader.assetReply(str("path"), cwd: str("cwd"), page: str("page"), since: (body["since"] as? NSNumber)?.doubleValue)
        case "read-doc": return readDoc(str("path"), cwd: str("cwd"), since: (body["since"] as? NSNumber)?.doubleValue)

        // Scheduled jobs — see JobsController.
        // The secretary's chat (SecretaryController): its state, setting it up, a message, stop.
        case "secretary": return await secretary.status()
        case "secretary-setup": return await secretary.setup(lang: str("lang"))
        case "secretary-send": return await secretary.send(str("text"))
        case "secretary-stop": return secretary.stop()
        case "secretary-reports": return await secretary.setReports(on: body["on"] as? Bool == true)
        case "secretary-feed": return await secretary.setFeed(on: body["on"] as? Bool == true)
        case "secretary-feed-now": return await secretary.feedNow()
        case "secretary-look": return await secretary.setLook(on: body["on"] as? Bool == true)
        case "secretary-look-now": return await secretary.lookNow()
        case "secretary-autoclose": return await secretary.setAutoclose(on: body["on"] as? Bool == true)
        case "secretary-autoclose-now": return await secretary.autocloseNow()
        case "intake-job": return secretary.intakeStatus()
        case "intake-job-set": return await secretary.setIntake(on: body["on"] as? Bool == true)
        case "intake-job-now": return await secretary.intakeNow()
        case "jobs": return (JobsController.shared.list(), nil)
        case "job-save": return await JobsController.shared.save(body["job"] as? [String: Any] ?? [:])
        case "job-enable":
            // One that still asks what it was made with, before there were reports, is brought up to date first.
            if str("id") == SecretaryController.jobID, body["on"] as? Bool == true, let err = await SecretaryController.shared.migrateJob() { return (nil, err) }
            return await JobsController.shared.setEnabled(str("id"), body["on"] as? Bool ?? false)
        case "job-delete": return await JobsController.shared.delete(str("id"))
        case "job-run": return JobsController.shared.runNow(str("id"))
        case "job-stop": return JobsController.shared.stop(str("id"))
        case "job-preview": return (JobsController.shared.preview(body["schedule"] as? [String: Any] ?? [:]), nil)
        case "job-detail": return JobsController.shared.detail(str("id"), run: str("run"))
        case "job-seen":
            JobsController.shared.markSeen()
            return (["ok": true], nil)
        case "job-resume": return await resumeJob(id: str("id"), session: str("session"), place: str("where"),
                                                  skip: body["skip"] as? Bool ?? false, focus: body["focus"] as? Bool ?? true,
                                                  trust: str("trust"), shown: str("folder"))
        case "pick-folder":
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            if !str("message").isEmpty { panel.message = str("message") }
            if !str("path").isEmpty { panel.directoryURL = URL(fileURLWithPath: (str("path") as NSString).expandingTildeInPath) }
            guard panel.runModal() == .OK, let url = panel.url else { return (["path": ""], nil) }
            let home = NSHomeDirectory()
            return (["path": url.path.hasPrefix(home + "/") ? "~" + url.path.dropFirst(home.count) : url.path], nil)
        case "open":
            let path = str("path")
            // A task card, a project's PROJECT.md (the project panel's "Open PROJECT.md"), or one of
            // the secretary's memory files or reports (its window's links).
            guard path.hasSuffix("/TASK.md") || path.hasSuffix("/PROJECT.md") || secretary.isMemoryFile(path),
                  FileManager.default.fileExists(atPath: path) else {
                return (nil, L("not a task card or project file", "不是任务卡或项目文件"))
            }
            NSWorkspace.shared.open(URL(fileURLWithPath: path).resolvingSymlinksInPath())
            return (["ok": true], nil)
        default:
            return (nil, L("unknown operation", "未知操作"))
        }
    }

    // MARK: - Images

    /// An image pasted or dropped into a message box, saved as a file so its path can go into the
    /// message — Claude Code reads an image from a path in the prompt.
    private func saveImage(dataURL: String) -> (Any?, String?) {
        guard dataURL.hasPrefix("data:"), let comma = dataURL.firstIndex(of: ",") else { return (nil, L("not an image", "不是图片")) }
        let header = dataURL[dataURL.index(dataURL.startIndex, offsetBy: 5)..<comma]   // image/png;base64
        let mime = String(header.split(separator: ";").first ?? "")
        guard header.hasSuffix(";base64") else { return (nil, L("unsupported image type \(mime)", "不支持的图片类型 \(mime)")) }
        guard let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])) else { return (nil, L("bad image data", "图片数据有误")) }
        return Self.saveImage(data, mime: mime)
    }
    /// Saves image bytes under ~/.claude/hq/attachments (the quick-note panel pastes there too).
    static func saveImage(_ data: Data, mime: String) -> (Any?, String?) {
        let types = ["image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"]
        guard let ext = types[mime] else { return (nil, L("unsupported image type \(mime)", "不支持的图片类型 \(mime)")) }
        guard data.count <= 20 * 1024 * 1024 else { return (nil, L("image is larger than 20 MB", "图片超过 20 MB")) }
        let dir = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/hq/attachments")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyyMMdd-HHmmss"
        let name = "\(fmt.string(from: Date()))-\(UUID().uuidString.prefix(6).lowercased()).\(ext)"
        let url = dir.appending(path: name)
        do { try data.write(to: url) } catch { return (nil, L("could not save the image: \(error.localizedDescription)", "图片没能保存：\(error.localizedDescription)")) }
        return (["path": url.path], nil)
    }

    // MARK: - Quick notes

    /// Files a quick note (`hq inbox add`): it shows on the board at once, as unsorted.
    static func noteAdd(text: String, images: [String], via: String) async -> (Any?, String?) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !images.isEmpty else { return (nil, L("empty note", "内容是空的")) }
        // Every option before "--" and every positional after it, the action word included: the
        // pet runs hq on /usr/bin/python3 (3.9), whose argparse stops filling `rest` once options
        // come between the action and the text.
        return await hq(["inbox", "--json", "--via=\(via)"] + images.map { "--image=\($0)" } + ["--", "add", text])
    }

    /// Has a cheap model file it (`hq inbox sort`, a few seconds): a new task, a todo or log line on
    /// a task, or the user's own todo — or it stays unsorted when the model isn't sure.
    static func noteSort(_ id: String) async -> (Any?, String?) {
        var args = ["inbox", "--json"]
        if let claude = await findClaude() { args.append("--claude=\(claude)") }
        return await hq(args + ["--", "sort", id])
    }

    // MARK: - New sessions

    /// The claude CLI. The pet runs outside any shell, so PATH doesn't know about it: look in the
    /// usual install places, then ask a login shell once.
    private func claudePath() async -> String? { await Self.findClaude() }
    private static var cachedClaude: String??
    static func findClaude() async -> String? {
        if let c = cachedClaude { return c }
        let home = NSHomeDirectory()
        let candidates = ["\(home)/.local/bin/claude", "\(home)/.claude/local/claude",
                          "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]
        var found = candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
        if found == nil {
            // Off the main thread: a slow shell profile must not freeze the pet.
            let r = await Self.run("/bin/zsh", ["-lic", "command -v claude"])
            let path = r.out.split(separator: "\n").last.map(String.init)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if path.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: path) { found = path }
        }
        cachedClaude = .some(found)
        return found
    }

    /// Single-quoted for a POSIX shell: nothing inside is interpreted.
    /// Starts a Claude Code session for a task: binds a fresh session id to the task first (so the
    /// session starts with the task's rules), then runs `claude --session-id … --name … <prompt>`
    /// in the task's directory — in a new terminal tab, or in the background with `--bg`.
    /// The quota reading the pet uses (5-hour and weekly: percent used, when each resets), from the
    /// app; nil when there is no fresh one — see AppMain.currentUsage.
    static var usage: (() -> [String: Any]?)?

    /// The user's choice on the board: sessions it starts or resumes skip Claude Code's permission prompts.
    private static let skipFlag = "--dangerously-skip-permissions"

    /// Sessions a Resume is under way for, and those whose woken Orca tab is still watched after
    /// Resume answered (see resumeInOrcaPlace): a second Resume of one is turned away.
    private static var resuming = Set<String>()
    private static var watching = Set<String>()

    /// Picks up an earlier session of a task where it left off: `claude --resume <id>` in the
    /// directory it ran in (Claude Code keeps a conversation under that directory), bound to the
    /// task again. A background place opens a terminal instead — there is nothing to attach to.
    ///
    /// In a terminal other than Orca, a tab Orca still keeps the session in, asleep since a
    /// restart, would resume it a second time once its workspace is opened. Then nothing is
    /// done and the answer says `orcaAsleep`: the board asks, and comes back with `closeOrca`
    /// to have those tabs closed first (or resumes in Orca instead).
    ///
    /// `text`: a message for it, given to `claude --resume` as its prompt. `delivered` in the answer
    /// says the command carried it. Without that — Orca wakes a sleeping tab and resumes by itself,
    /// or it was running already — the board sends the message once the session is up.
    private func resume(task: String, session: String, dir rawDir: String, place: String, skip: Bool,
                        name: String = "", focus: Bool = true, closeOrca: Bool = false,
                        text: String = "", trust: String = "", shown: String = "") async -> (Any?, String?) {
        guard session.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"#,
                            options: .regularExpression) != nil else { return (nil, L("not a session id", "不是有效的 session id")) }
        let dir = (rawDir as NSString).expandingTildeInPath
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: dir, isDirectory: &isDir), isDir.boolValue else {
            return (nil, L("no such directory: \(dir)", "没有这个目录：\(dir)"))
        }
        // A second Resume of the same session while the first is still at it (a double click)
        // would wake, type or open a tab twice — and run the session twice.
        guard !Self.resuming.contains(session), !Self.watching.contains(session) else {
            return (nil, L("Already resuming this session — give it a moment", "正在续上这个 session，稍等一下"))
        }
        Self.resuming.insert(session)
        defer { Self.resuming.remove(session) }
        guard let claude = await claudePath() else { return (nil, L("can't find the claude command", "找不到 claude 命令")) }
        if !Self.isLive(session), let held = await untrusted(dir, trust: trust, shown: shown) { return held }
        let into = place == "bg" ? "terminal" : place
        if into != "orca" {
            // Running already — in a terminal the pet records, or in an Orca tab (woken while the
            // board asked about it): a second copy in another terminal would write the same
            // conversation.
            // With a message to deliver that is no error: it goes to the one that runs.
            let running: (Any?, String?) = text.isEmpty ? (nil, Self.runningAlready) : (["ok": true, "session": session, "running": true], nil)
            if Self.isLive(session) { return running }
            let orca = await orcaHold(session: session)
            if orca.running { return running }
            if !orca.asleep.isEmpty {
                guard closeOrca else { return (["ok": false, "session": session, "orcaAsleep": true], nil) }
                if let err = await closeOrcaPlaces(orca.asleep, session: session) { return (nil, err) }
            }
        }
        let bound = await hq(["bind", task, "--session=\(session)"])
        if let err = bound.1 { return (nil, err) }
        let cmd = [claude, "--resume", session] + (skip ? [Self.skipFlag] : [])
        var promptFile: String?
        if !text.isEmpty {
            do { promptFile = try Self.savePrompt(text) }
            catch { return (nil, L("could not save the message: \(error.localizedDescription)", "消息没能保存：\(error.localizedDescription)")) }
        }
        func answer(_ more: [String: Any], delivered: Bool = true) -> (Any?, String?) {
            var r: [String: Any] = ["ok": true, "session": session, "where": into].merging(more) { $1 }
            if promptFile != nil, delivered { r["delivered"] = true }
            return (r, nil)
        }
        // The tab keeps the session's own name, as the pet and the board show it.
        let title = name.isEmpty ? "\(task) \(session.prefix(8))" : String(name.prefix(60))
        // Orca knows which tab it has this session in, asleep after a restart too — go back there.
        if into == "orca", let back = await resumeInOrcaPlace(session: session, dir: dir, command: cmd, focus: focus, promptFile: promptFile) {
            return back
        }
        // A tab this session ran in before — kept by Orca or Terminal across a restart, or left
        // behind by Stop — is reused rather than opening a second one beside it.
        switch await resumeInIdleTab(place: into, title: title, dir: dir, command: cmd, focus: focus, promptFile: promptFile) {
        case .typed(let handle): return answer(["reused": handle])
        // The command may be in that tab: opening another would run the conversation twice.
        case .unsure(let err): return promptFile == nil ? (nil, err) : (["ok": false, "session": session, "unsure": true, "message": err], nil)
        case .none: break
        }
        let opened = await openInTerminal(place: into, dir: dir, command: cmd, title: title, focus: focus, promptFile: promptFile)
        // Orca couldn't make a tab: nothing was typed anywhere, so the board offers the other
        // terminals (only for this failure — after one that may have typed the command, not).
        if into == "orca", let err = opened.1 { return (["ok": false, "session": session, "orcaNoTab": true, "message": err], nil) }
        return opened.1 == nil ? answer([:]) : opened
    }

    /// A message on its way into a resumed session's command line (`shellLine`'s promptFile), in a
    /// folder only the user can read. The shell reads it a moment later, so it isn't deleted here:
    /// the ones a day old go when the next is written.
    /// A message as `claude`'s prompt argument. One that starts with "-" would be read as an option,
    /// and one like "update" or "install it" as a subcommand: a leading space keeps it the prompt.
    static func promptArgument(_ text: String) -> String {
        guard let c = text.unicodeScalars.first, c == "-" || (c.isASCII && c.properties.isAlphabetic) else { return text }
        return " " + text
    }

    private static func savePrompt(_ text: String) throws -> String {
        let fm = FileManager.default
        let dir = fm.homeDirectoryForCurrentUser.appending(path: ".claude/hq/state/prompts")
        try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for f in (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
            let at = (try? f.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
            if let at, Date().timeIntervalSince(at) > 86400 { try? fm.removeItem(at: f) }
        }
        let url = dir.appending(path: UUID().uuidString.lowercased() + ".txt")
        try Data(promptArgument(text).utf8).write(to: url)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        return url.path
    }

    private static var runningAlready: String {
        L("This session is running already — Jump to it instead of resuming it again",
          "这个 session 已经在跑了——用 Jump 过去，不要再续上一份")
    }

    /// The pet records this session live: its record's pid is still a Claude Code process.
    private static func isLive(_ session: String) -> Bool {
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/pet/sessions/\(session).json")
        guard let data = try? Data(contentsOf: file),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = (obj["pid"] as? NSNumber)?.int32Value, pid > 1 else { return false }
        return ProcessProbe.isClaude(pid: pid)
    }

    /// The shell line that runs `command` in `dir`, as `openInTerminal` types it. The shell exits
    /// after it, so when the session ends — Stop, /exit, Ctrl-C twice — its tab closes instead of
    /// piling up at a prompt (Orca and iTerm2 close a tab whose shell exits; Terminal.app does when
    /// its profile says "close if the shell exited cleanly", hence `exit 0`). The `;` also runs it
    /// after a failed `cd`, so a tab the board opened never lingers. Every word — the task title in
    /// `--name`, the prompt with a todo's text in it — is typed, so control characters go
    /// (`BoardSend.shellLine`).
    private static func shellLine(dir: String, command: [String], promptFile: String? = nil) -> String {
        // A board started with HQ_ROOT (tests, a second root) passes it on to the new session.
        BoardSend.shellLine(dir: dir, command: command, hqRoot: ProcessInfo.processInfo.environment["HQ_ROOT"], promptFile: promptFile)
    }

    private enum IdleTyping { case typed(String), unsure(String), none }

    /// Types `command` into a tab titled `title` that sits at a shell prompt with no Claude Code
    /// session in it, and brings it forward. `none` when there is no such tab, or nothing was typed
    /// into it (then the caller opens a new one); `unsure` when the command may be in it. Only Orca
    /// and Terminal.app can tell whether a tab is idle; anything uncertain counts as busy, so a
    /// running program is never typed into.
    private func resumeInIdleTab(place: String, title: String, dir: String, command: [String],
                                 focus: Bool, promptFile: String? = nil) async -> IdleTyping {
        let line = Self.shellLine(dir: dir, command: command, promptFile: promptFile)
        let occupied = Self.liveTerminalHandles()
        switch place {
        case "orca":
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.orcaBundleID) else { return .none }
            let cli = app.appending(path: "Contents/Resources/bin/orca").path
            let list = await Self.run(cli, ["terminal", "list", "--json"])
            guard let data = list.out.data(using: .utf8),
                  let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let terms = (root["result"] as? [String: Any])?["terminals"] as? [[String: Any]]
            else { return .none }
            guard let handle = IdleTab.orca(terminals: terms, title: title, occupied: occupied) else { return .none }
            let sent = await Self.run(cli, ["terminal", "send", "--terminal", handle, "--text", line, "--enter", "--json"])
            guard sent.status == 0, TerminalTarget.orcaSwitchSucceeded(sent.out) else {
                return BoardSend.orcaMayHaveTyped(out: sent.out, err: sent.err) ? .unsure(Self.unsureTyping("Orca")) : .none
            }
            if focus {
                _ = await Self.run(cli, ["terminal", "switch", "--terminal", handle, "--json"])
                NSRunningApplication.runningApplications(withBundleIdentifier: Self.orcaBundleID).first?.activate()
            }
            return .typed(handle)
        case "terminal":
            guard !NSRunningApplication.runningApplications(withBundleIdentifier: TerminalJump.terminalAppBundleID).isEmpty
            else { return .none }   // scripting a stopped Terminal would launch it just to look
            let r = await Self.run("/usr/bin/osascript", ["-e", IdleTab.terminalListScript])
            guard r.status == 0, let tty = IdleTab.terminalApp(listing: r.out, title: title, occupied: occupied),
                  TerminalTarget.isSafeTTYPath(tty) else { return .none }
            let typed = await Self.run("/usr/bin/osascript", ["-e", IdleTab.terminalRunScript(tty: tty, line: line, focus: focus)])
            if BoardSend.scriptTyped(status: typed.status, out: typed.out) { return .typed(tty) }
            return BoardSend.scriptMayHaveTyped(out: typed.out, err: typed.err) ? .unsure(Self.unsureTyping("Terminal")) : .none
        default:
            return .none
        }
    }

    private static func unsureTyping(_ app: String) -> String {
        L("\(app) didn't confirm typing the resume command into the session's tab — check that tab before trying again",
          "\(app) 没确认把续上的命令输进这个 session 的标签页——先看看那个标签页再重试")
    }

    /// Resumes a session in the Orca tab Orca has it in, or nil when Orca has no usable tab for
    /// it (then the caller looks for an idle tab by title, or opens one). Orca may have it in
    /// several panes; `OrcaPlace.choose` picks one. After a restart a tab sleeps until its
    /// workspace is opened, and Orca then resumes the session in it by itself — so a sleeping
    /// tab is woken and nothing is typed (typing too would run the session twice), unless it
    /// wakes to a bare prompt and stays there (Stop had ended it before the restart). A tab Stop
    /// left at a shell prompt gets the resume command; one that already runs the session is only
    /// brought forward; one another session or program runs in is left alone.
    /// The message in `promptFile` goes along only when the command is typed at once; a woken tab
    /// answers without `delivered`, and gets the plain command if it needs one.
    private func resumeInOrcaPlace(session: String, dir: String, command: [String],
                                   focus: Bool, promptFile: String? = nil) async -> (Any?, String?)? {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.orcaBundleID) else { return nil }
        let cli = app.appending(path: "Contents/Resources/bin/orca").path
        let asked = await Self.run(cli, ["agent", "show", session, "--json"], timeout: Self.orcaTimeout)
        guard let id = OrcaPlace.orcaSessionID(showOutput: asked.out) else { return nil }
        let shown = await Self.run(cli, ["agent", "show", "orca_session_id:\(id)", "--json"], timeout: Self.orcaTimeout)
        let places = OrcaPlace.places(showOutput: shown.out)
        guard !places.isEmpty else { return nil }
        func terminals() async -> [[String: Any]]? {
            let list = await Self.run(cli, ["terminal", "list", "--json"], timeout: Self.orcaTimeout)
            guard list.status == 0, let data = list.out.data(using: .utf8),
                  let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
            return (root["result"] as? [String: Any])?["terminals"] as? [[String: Any]]
        }
        func bringForward(_ handle: String) async {
            guard focus else { return }
            _ = await Self.run(cli, ["terminal", "switch", "--terminal", handle, "--json"], timeout: Self.orcaTimeout)
            NSRunningApplication.runningApplications(withBundleIdentifier: Self.orcaBundleID).first?.activate()
        }
        let line = Self.shellLine(dir: dir, command: command)
        /// Types the resume command; an error when Orca doesn't confirm it — falling back to
        /// another tab then could type it twice.
        func type(_ handle: String, _ line: String) async -> String? {
            let sent = await Self.run(cli, ["terminal", "send", "--terminal", handle, "--text", line, "--enter", "--json"],
                                      timeout: Self.orcaSendTimeout)
            guard sent.status == 0, TerminalTarget.orcaSwitchSucceeded(sent.out) else {
                return Self.unsureTyping("Orca")
            }
            return nil
        }
        guard let terms = await terminals() else {
            return (nil, L("Couldn't read Orca's terminals — try Resume again", "读不到 Orca 的终端列表——再点一次 Resume 试试"))
        }
        let done: (String, Bool) -> (Any?, String?) = { handle, woke in
            var r: [String: Any] = ["ok": true, "session": session, "where": "orca", "reused": handle]
            if woke { r["woke"] = true }
            return (r, nil)
        }
        let woken: OrcaPlace.Place
        switch OrcaPlace.choose(places: places, terminals: terms, session: session, recorded: Self.liveSessionsByHandle()) {
        case .bringForward(_, let handle)?:
            await bringForward(handle)
            return done(handle, false)
        case .type(_, let handle)?:
            if let err = await type(handle, Self.shellLine(dir: dir, command: command, promptFile: promptFile)) {
                // With a message in it, the board says it may have gone in rather than that it didn't.
                return promptFile == nil ? (nil, err) : (["ok": false, "session": session, "unsure": true, "message": err], nil)
            }
            await bringForward(handle)
            let typed: [String: Any] = ["ok": true, "session": session, "where": "orca", "reused": handle]
            return (promptFile == nil ? typed : typed.merging(["delivered": true]) { $1 }, nil)
        case nil:
            return nil   // every tab it is in runs something else
        case .wake(let place)?:
            woken = place
        }
        // Asleep: opening its workspace wakes the tab, and Orca resumes the session in it.
        let woke = await Self.run(cli, ["worktree", "activate", "--worktree", OrcaPlace.worktreeSelector(woken), "--json"],
                                  timeout: Self.orcaSendTimeout)
        guard woke.status == 0, TerminalTarget.orcaSwitchSucceeded(woke.out) else {
            return (nil, L("This session sleeps in an Orca tab the board can't wake — open its workspace in Orca and Orca resumes it there",
                           "这个 session 在 Orca 一个休眠的标签页里，board 叫不醒——在 Orca 里打开它所在的工作区，Orca 会在原标签页里恢复它"))
        }
        /// Polls the woken tab for up to 10 s: brought forward once it is live, and given the
        /// resume command if it stays at a bare prompt (see OrcaPlace.WakeWatch). Answers the
        /// tab's handle when one was seen, and the error if typing failed.
        func watch() async -> (handle: String?, error: String?) {
            var w = OrcaPlace.WakeWatch()
            var seen: String?
            for _ in 0..<20 {
                try? await Task.sleep(for: .milliseconds(500))
                guard let terms = await terminals() else { continue }
                let step = w.step(places: places, woken: woken, terminals: terms, session: session,
                                  recorded: Self.liveSessionsByHandle())
                switch step {
                case .arrived(let h):
                    if h != seen { await bringForward(h) }
                    return (h, nil)
                case .type(let h):
                    if h != seen { await bringForward(h) }
                    return (h, await type(h, line))   // once
                case .wait(let h?) where h != seen:
                    seen = h
                    await bringForward(h)
                case .wait:
                    continue
                }
            }
            return (seen, nil)
        }
        // Staying on the board: nothing to switch to, so answer now. The watch still has to run
        // (a tab that wakes to a bare prompt needs the command), so it carries on in the
        // background, and a second Resume of the session is turned away until it is over.
        guard focus else {
            Self.watching.insert(session)
            Task { @MainActor in
                _ = await watch()
                Self.watching.remove(session)
            }
            return (["ok": true, "session": session, "where": "orca", "woke": true], nil)
        }
        let watched = await watch()
        if let err = watched.error { return (nil, err) }
        if let h = watched.handle { return done(h, true) }
        return (["ok": true, "session": session, "where": "orca", "woke": true], nil)
    }

    /// Where Orca keeps this session: the tabs asleep since a restart (OrcaPlace.asleep), and
    /// whether a tab runs it now (OrcaPlace.Live.agent). Nothing when Orca isn't running — the CLI
    /// would start it just to look — doesn't know the session, or doesn't answer in time: a Resume
    /// elsewhere is not held up by an Orca that can't say.
    private func orcaHold(session: String) async -> (asleep: [OrcaPlace.Place], running: Bool) {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.orcaBundleID),
              !NSRunningApplication.runningApplications(withBundleIdentifier: Self.orcaBundleID).isEmpty
        else { return ([], false) }
        let cli = app.appending(path: "Contents/Resources/bin/orca").path
        let asked = await Self.run(cli, ["agent", "show", session, "--json"], timeout: Self.orcaTimeout)
        guard let id = OrcaPlace.orcaSessionID(showOutput: asked.out) else { return ([], false) }
        let shown = await Self.run(cli, ["agent", "show", "orca_session_id:\(id)", "--json"], timeout: Self.orcaTimeout)
        let places = OrcaPlace.places(showOutput: shown.out)
        guard !places.isEmpty, let terms = await Self.orcaTerminals(cli) else { return ([], false) }
        let recorded = Self.liveSessionsByHandle()
        let running = places.contains {
            if case .agent? = OrcaPlace.live(terminals: terms, place: $0, session: session, recorded: recorded) { return true }
            return false
        }
        return (OrcaPlace.asleep(places: places, terminals: terms), running)
    }

    /// Closes sleeping Orca tabs of a session. A sleeping tab has no terminal to close, so its
    /// workspace is opened first (every sleeping tab in it wakes, and Orca starts resuming the
    /// session in this one), and each place is closed once it has been live for two polls in a
    /// row — by then the other panes of its tab have woken too, so `--tab` (which waits until Orca
    /// has dropped the resume record) is used only for a pane really alone in its tab. 20 s in all;
    /// a close that timed out, or a terminal gone after it was seen, counts as closed, and Orca is
    /// then asked again: an error unless it keeps the session asleep nowhere.
    private func closeOrcaPlaces(_ places: [OrcaPlace.Place], session: String) async -> String? {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.orcaBundleID) else { return nil }
        let cli = app.appending(path: "Contents/Resources/bin/orca").path
        let failed = L("Couldn't close the session's sleeping tab in Orca — close it there (open its workspace, then close the tab), then try again",
                       "没能关掉 Orca 里这个 session 休眠的标签页——请在 Orca 里打开它所在的工作区，关掉那个标签页，再试一次")
        for wt in Set(places.map(OrcaPlace.worktreeSelector)) {
            let woke = await Self.run(cli, ["worktree", "activate", "--worktree", wt, "--json"], timeout: Self.orcaSendTimeout)
            guard woke.status == 0, TerminalTarget.orcaSwitchSucceeded(woke.out) else { return failed }
        }
        let deadline = Date().addingTimeInterval(20)
        var left = places
        var seen: [OrcaPlace.Place: (handle: String, wholeTab: Bool)] = [:]
        while !left.isEmpty, Date() < deadline {
            try? await Task.sleep(for: .milliseconds(500))
            guard let terms = await Self.orcaTerminals(cli) else { continue }
            for p in left {
                guard let c = OrcaPlace.closing(p, terminals: terms) else {
                    if seen[p] != nil { left.removeAll { $0 == p } }   // live before, gone now
                    continue
                }
                guard let before = seen[p], before.handle == c.handle, before.wholeTab == c.wholeTab else { seen[p] = c; continue }
                let closed = await Self.run(cli, ["terminal", "close", "--terminal", c.handle] + (c.wholeTab ? ["--tab"] : []) + ["--json"],
                                            timeout: Self.orcaSendTimeout)
                // Orca answers a refusal with status 0 and `"ok": false`; a close still saving at
                // the timeout may well have worked — the check below decides.
                if closed.timedOut || (closed.status == 0 && TerminalTarget.orcaSwitchSucceeded(closed.out)) {
                    left.removeAll { $0 == p }
                }
            }
        }
        guard left.isEmpty else { return failed }
        // Orca must no longer keep the session anywhere asleep, or it would still run twice. A
        // pane closed on its own may take a moment to leave Orca's records.
        for _ in 0..<6 {
            let now = await orcaHold(session: session)
            if now.asleep.isEmpty, !now.running { return nil }
            try? await Task.sleep(for: .milliseconds(500))
        }
        return failed
    }

    /// `orca terminal list --json`'s terminals; nil when Orca didn't answer.
    private static func orcaTerminals(_ cli: String) async -> [[String: Any]]? {
        let list = await run(cli, ["terminal", "list", "--json"], timeout: orcaTimeout)
        guard list.status == 0, let data = list.out.data(using: .utf8),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return (root["result"] as? [String: Any])?["terminals"] as? [[String: Any]]
    }

    /// Orca CLI calls on Resume's path get this long before they are ended — a hung Orca must
    /// not leave Resume (and its in-flight guard) stuck. `terminal send` waits up to 5 s itself
    /// to see the line submitted, and waking a workspace can take a while, so those get longer.
    private static let orcaTimeout: TimeInterval = 5
    private static let orcaSendTimeout: TimeInterval = 10

    /// Terminal handles that a live Claude Code session is recorded in — those tabs are not idle.
    private static func liveTerminalHandles() -> Set<String> { Set(liveSessionsByHandle().keys) }

    /// Which Claude Code session the pet records live in each terminal handle — Orca's own
    /// `agentIdentity` names only the provider, so this is how Resume tells its session's tab
    /// from one another session runs in.
    private static func liveSessionsByHandle() -> [String: String] {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/pet/sessions")
        var out: [String: String] = [:]
        for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        where f.pathExtension == "json" {
            guard let data = try? Data(contentsOf: f),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let pid = (obj["pid"] as? NSNumber)?.int32Value, ProcessProbe.isClaude(pid: pid),
                  obj["background"] as? Bool != true,
                  let handle = (obj["terminal"] as? [String: Any])?["handle"] as? String else { continue }
            out[handle] = (obj["sessionId"] as? String) ?? f.deletingPathExtension().lastPathComponent
        }
        return out
    }

    /// Ends a terminal session's Claude Code process — what Ctrl-C twice would do in its tab.
    /// The conversation is kept and Resume picks it up. A tab the board opened closes with it
    /// (see `shellLine`); one you started yourself stays at its prompt, and Resume reuses it.
    /// The pid comes from the pet's own record and must still be a Claude Code process, so a
    /// reused pid is never signalled.
    private func stopSession(_ session: String) async -> (Any?, String?) {
        guard session.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"#,
                            options: .regularExpression) != nil else { return (nil, L("not a session id", "不是有效的 session id")) }
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/pet/sessions/\(session).json")
        guard let data = try? Data(contentsOf: file),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = (obj["pid"] as? NSNumber)?.int32Value, pid > 1 else {
            return (nil, L("no process recorded for this session", "没有记录这个 session 的进程"))
        }
        // Already ended (by hand, or by another board — the Mac's and a phone's both stop a task's
        // sessions when it is finished): stopped is what was asked for.
        guard ProcessProbe.isClaude(pid: pid) else { return (["ok": true, "gone": true], nil) }
        // Claude Code's own file for the pid names the session it is on now (it follows /clear,
        // and a reused pid has its new owner's file); the command line is the fallback.
        let sessionsFile = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/sessions/\(pid).json")
        guard SessionControl.processIsSession(session, sessionsFile: try? Data(contentsOf: sessionsFile),
                                              arguments: ProcessProbe.arguments(pid: pid)) else {
            return (nil, L("that process is on another session now — stop it in its terminal", "这个进程现在已经是另一个 session 了 — 请在它的终端里停掉"))
        }
        kill(pid, SIGTERM)
        for _ in 0..<30 {
            if !ProcessProbe.isClaude(pid: pid) { return (["ok": true, "pid": Int(pid)], nil) }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        kill(pid, SIGTERM)   // a second interrupt is how Claude Code is told "really quit"
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        return ProcessProbe.isClaude(pid: pid) ? (nil, L("it did not stop — close it in its terminal", "它没有停下 — 请在它的终端里关掉"))
                                               : (["ok": true, "pid": Int(pid)], nil)
    }

    /// Opens a scheduled run's session to carry on talking to it: `claude --resume` in the job's
    /// folder. Not bound to any task — a job belongs to none.
    private func resumeJob(id: String, session: String, place: String, skip: Bool, focus: Bool,
                           trust: String = "", shown: String = "") async -> (Any?, String?) {
        guard let job = JobsController.shared.store.load(id) else { return (nil, L("No such job", "没有这个任务")) }
        guard session.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"#,
                            options: .regularExpression) != nil else { return (nil, L("not a session id", "不是有效的 session id")) }
        guard let claude = await claudePath() else { return (nil, L("can't find the claude command", "找不到 claude 命令")) }
        if let held = await untrusted(job.directory, trust: trust, shown: shown) { return held }
        let cmd = [claude, "--resume", session] + (skip ? [Self.skipFlag] : [])
        let opened = await openInTerminal(place: place == "bg" ? "terminal" : place, dir: job.directory, command: cmd,
                                          title: String(("⏱ " + job.name).prefix(60)), focus: focus)
        return opened.1 == nil ? (["ok": true, "session": session], nil) : opened
    }

    /// Claude Code asks "Trust this folder?" the first time it runs in one, before anything else and
    /// with No selected; a background session can't ask and fails. So nothing is started in such a
    /// folder until the user has said so: the answer says `untrusted`, the board asks, and comes back
    /// with `trust` — "yes" records it as Claude Code's own Yes would (`hq trust --accept`, only for
    /// `shown`, the folder it showed), "terminal" starts anyway, for the user to answer there. Nil: go
    /// ahead. Also when it can't be told (an older hq, an unreadable config): Claude Code then asks by
    /// itself, as before.
    private func untrusted(_ dir: String, trust: String, shown: String) async -> (Any?, String?)? {
        if trust == "terminal" { return nil }
        if trust == "yes" {
            let done = await hq(["trust", "--accept"] + (shown.isEmpty ? [] : ["--shown=\(shown)"]) + ["--", dir], timeout: 15)
            return done.1.map { (nil, L("Couldn't record the trust: \($0)", "没能记下信任：\($0)")) }
        }
        let asked = await hq(["trust", "--", dir], timeout: 10)
        guard let text = asked.0 as? String,
              let said = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              said["trusted"] as? Bool == false else { return nil }
        return (["ok": false, "untrusted": true, "folder": said["folder"] as? String ?? dir,
                 "repo": said["repo"] as? Bool ?? false, "home": said["home"] as? Bool ?? false], nil)
    }

    private func launch(task: String, title: String, dir rawDir: String, place: String, prompt: String,
                        skip: Bool = false, focus: Bool = true, trust: String = "", shown: String = "") async -> (Any?, String?) {
        let dir = (rawDir as NSString).expandingTildeInPath
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: dir, isDirectory: &isDir), isDir.boolValue else {
            return (nil, L("no such directory: \(dir)", "没有这个目录：\(dir)"))
        }
        guard let claude = await claudePath() else { return (nil, L("can't find the claude command", "找不到 claude 命令")) }
        if let held = await untrusted(dir, trust: trust, shown: shown) { return held }
        let name = String("\(task) \(title)".prefix(60))
        if place == "bg" { return await launchBackground(claude: claude, task: task, name: name, dir: dir, prompt: prompt, skip: skip) }
        let sid = UUID().uuidString.lowercased()
        let bound = await hq(["bind", task, "--session=\(sid)"])
        if let err = bound.1 { return (nil, err) }
        var cmd = [claude, "--session-id", sid, "--name", name] + (skip ? [Self.skipFlag] : [])
        cmd.append(prompt)
        let opened = await openInTerminal(place: place, dir: dir, command: cmd, title: name, focus: focus)
        if opened.1 != nil { _ = await hq(["unbind", "--unstarted", "--session=\(sid)"]) }
        return opened.1 == nil ? (["ok": true, "session": sid, "where": place], nil) : opened
    }

    /// Starts a session on a task a session was asked to open and start (StartsController), where the
    /// board would open one, without taking the front. Nil once started, else why not.
    func startAsked(task: String, title: String, dir: String, prompt: String) async -> String? {
        let r = await launch(task: task, title: title, dir: dir, place: Self.launchPlace(), prompt: prompt,
                             skip: BoardPrefs.skip ?? false, focus: false)
        if let error = r.1 { return error }
        if (r.0 as? [String: Any])?["untrusted"] as? Bool == true {
            return L("Claude Code hasn't been told to trust its folder: start it from the board", "Claude Code 还没信任它的目录：请从看板上开")
        }
        return nil
    }

    /// A new tab takes the keys: not in the middle of your typing in a terminal. A minute at most.
    static func waitWhileTyping() async {
        for _ in 0..<20 where launchPlace() != "bg" && typingInTerminal() { try? await Task.sleep(nanoseconds: 3_000_000_000) }
    }

    /// Where the board opens sessions (board.js, launchPlace): as set, else where most of them are.
    private static func launchPlace() -> String {
        if let saved = BoardPrefs.current["hq-launch"], ["orca", "iterm2", "terminal", "bg"].contains(saved) { return saved }
        let dir = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/pet/sessions")
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        let kinds = files.filter { $0.pathExtension == "json" }
            .compactMap { (try? Data(contentsOf: $0)).flatMap { SessionState.decode(from: $0) }?.terminal?.kind }
            .filter { $0 == "orca" || $0 == "iterm2" }
        return Dictionary(grouping: kinds) { $0 }.max { $0.value.count < $1.value.count }?.key ?? "terminal"
    }

    /// `claude --bg` picks its own session id (it ignores --session-id), so a background session
    /// can't be bound before it starts. It is told to bind itself first — that also hands it the
    /// task's rules — and the board binds it too as soon as `claude agents` reports its id.
    private func launchBackground(claude: String, task: String, name: String, dir: String, prompt: String,
                                  skip: Bool = false) async -> (Any?, String?) {
        let first = "Start by running `\(hqPath) bind \(task)` — it binds this background session to the task and prints its rules. Then: "
        let r = await Self.run(claude, ["--bg", "--name", name] + (skip ? [Self.skipFlag] : []) + [first + prompt], cwd: dir)
        // An untrusted folder can't show its trust prompt in the background; claude says so.
        if r.status != 0 || (r.out + r.err).localizedCaseInsensitiveContains("not trusted") {
            return (nil, "claude --bg: " + (r.err.isEmpty ? r.out : r.err).prefix(300))
        }
        guard let short = (r.out + r.err).range(of: #"\b[0-9a-f]{8}\b"#, options: .regularExpression)
            .map({ String((r.out + r.err)[$0]) }) else {
            return (["ok": true, "where": "bg"], nil)
        }
        guard let sid = await backgroundSession(claude, short) else { return (["ok": true, "where": "bg", "id": short], nil) }
        let who = await hq(["whoami", "--session=\(sid)"])
        if (who.0 as? String)?.contains(task) != true { _ = await hq(["bind", task, "--session=\(sid)"]) }
        return (["ok": true, "session": sid, "where": "bg", "id": short], nil)
    }

    /// The session behind the short id `claude --bg` printed, once `claude agents` lists it.
    private func backgroundSession(_ claude: String, _ short: String) async -> String? {
        for _ in 0..<10 {
            let list = await Self.run(claude, ["agents", "--json", "--all"])
            if let data = list.out.data(using: .utf8),
               let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]],
               let sid = rows.first(where: { ($0["id"] as? String) == short })?["sessionId"] as? String { return sid }
            try? await Task.sleep(nanoseconds: 300_000_000)
        }
        return nil
    }

    /// Runs a command in a new tab of the chosen terminal, in `dir`.
    /// `focus: false` opens the tab in the background and leaves the terminal app where it was —
    /// the user carries on from the board (its conversation window), not the terminal.
    private func openInTerminal(place: String, dir: String, command: [String], title: String,
                                focus: Bool = true, promptFile: String? = nil) async -> (Any?, String?) {
        let line = Self.shellLine(dir: dir, command: command, promptFile: promptFile)
        switch place {
        case "orca":
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.orcaBundleID) else {
                return (nil, L("Orca is not installed", "没有安装 Orca"))
            }
            let cli = app.appending(path: "Contents/Resources/bin/orca").path
            // In the Orca workspace for that folder when there is one, else in the current one.
            let front = focus ? ["--focus"] : []
            var r = await Self.run(cli, ["terminal", "create", "--worktree", "path:\(dir)", "--title", title,
                                         "--command", line] + front + ["--json"])
            if r.status != 0 {
                r = await Self.run(cli, ["terminal", "create", "--title", title, "--command", line] + front + ["--json"])
            }
            if r.status == 0, focus { NSRunningApplication.runningApplications(withBundleIdentifier: Self.orcaBundleID).first?.activate() }
            guard r.status != 0 else { return (["ok": true], nil) }
            // Orca's own words, out of its JSON when it answered with one ("no active worktree"
            // when it has no workspace for the folder and none open to fall back to).
            let said = TerminalTarget.orcaErrorMessage(r.out) ?? String((r.err.isEmpty ? r.out : r.err).prefix(300))
            return (nil, L("Orca couldn't open a tab for it — \(said). Open its folder as a workspace in Orca, or resume it in another terminal",
                           "Orca 开不了标签页——\(said)。在 Orca 里把它的目录开成工作区，或者改在别的终端续上"))
        case "iterm2", "terminal":
            let esc = line.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
            let script = place == "iterm2" ? """
            tell application "iTerm2"
              \(focus ? "activate" : "")
              set was to missing value
              if (count of windows) = 0 then
                create window with default profile
              else
                set was to current tab of current window
                tell current window to create tab with default profile
              end if
              tell current session of current window to write text "\(esc)"
              \(focus ? "" : "try\n if was is not missing value then tell was to select\n end try")
            end tell
            """ : """
            tell application "Terminal"
              \(focus ? "activate" : "")
              set t to do script "\(esc)"
              set custom title of t to "\(IdleTab.appleScriptLiteral(BoardSend.typeable(title)))"
            end tell
            """
            // iTerm2 comes to the front on its own when it makes a window or tab (and when it has
            // to launch), even without `activate`; in the background, the app that was in front
            // — the board — is brought back.
            let before = NSWorkspace.shared.frontmostApplication
            let r = await Self.run("/usr/bin/osascript", ["-e", script])
            if !focus, let before { await Self.keepInFront(before) }
            return r.status == 0 ? (["ok": true], nil) : (nil, "\(place): " + (r.err.isEmpty ? r.out : r.err).prefix(300))
        default:
            return (nil, L("unknown place to open: \(place)", "不知道要在哪里打开：\(place)"))
        }
    }

    private static let terminalBundleIDs: Set<String> = ["com.googlecode.iterm2", TerminalJump.terminalAppBundleID]

    /// Puts `app` back in front whenever iTerm2 or Terminal takes the front during the next
    /// `seconds` — a terminal can activate itself after osascript has returned (while it
    /// launches, or once its new window is up). Only a terminal is pushed back: once the user
    /// switches to any other app, the watch ends and that app is left alone.
    private static func keepInFront(_ app: NSRunningApplication, seconds: Double = 1.5) async {
        let end = Date().addingTimeInterval(seconds)
        var lastTry = Date.distantPast
        while true {
            if let front = NSWorkspace.shared.frontmostApplication, front != app {
                guard let id = front.bundleIdentifier, terminalBundleIDs.contains(id) else { return }
                // Activation takes a moment to show in frontmostApplication; don't ask again
                // on every tick while the first request is still landing.
                if Date().timeIntervalSince(lastTry) >= 0.3 {
                    bringBack(app)
                    lastTry = Date()
                }
            }
            if Date() >= end { return }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    /// Activates `app`. The pet itself is an accessory app asking from the background, where a
    /// plain `activate()` is only a request that macOS 14+ often refuses — so it insists, and
    /// orders the board window front regardless (as BoardWindow.present does).
    private static func bringBack(_ app: NSRunningApplication) {
        guard app.processIdentifier == ProcessInfo.processInfo.processIdentifier else {
            app.activate()
            return
        }
        NSApp.activate(ignoringOtherApps: true)
        if let board = NSApp.windows.first(where: { $0 is BoardWindow && $0.isVisible }) {
            board.orderFrontRegardless()
            board.makeKey()
        }
    }

    // MARK: - Files

    /// A document for the reading area (DocReader): its text, or just "unchanged" when the board
    /// already shows the version on disk (`since`, the mtime it read).
    private func readDoc(_ raw: String, cwd: String, since: Double?) -> (Any?, String?) {
        switch DocReader.read(raw, cwd: cwd, since: since) {
        case .success(.text(let path, let text, let mtime, let size)):
            return (["path": path, "text": text, "mtime": mtime, "size": size], nil)
        case .success(.unchanged(let path, let mtime)):
            return (["path": path, "mtime": mtime, "unchanged": true], nil)
        case .failure(.relativeWithoutDir):
            return (nil, L("relative path and no working directory", "是相对路径，但没有工作目录"))
        case .failure(.notFound(let p)): return (nil, L("not found: \(p)", "找不到：\(p)"))
        case .failure(.notDocument(let p)): return (nil, L("not a document the reading area shows: \(p)", "阅读区不能显示这种文件：\(p)"))
        case .failure(.tooBig(let p)): return (["path": p, "tooBig": true], nil)   // (the board opens it with its own app)
        case .failure(.unreadable(let p)): return (nil, L("can't read \(p)", "读不了 \(p)"))
        }
    }

    /// Opens a path mentioned in a conversation with its default app. Paths
    /// come from transcript text, so anything that could run — an app, a
    /// script, an executable — is only revealed in Finder, never opened.
    private func openPath(_ raw: String, cwd: String) -> (Any?, String?) {
        var path = raw.trimmingCharacters(in: .whitespaces)
        if let r = path.range(of: #":\d+(:\d+)?$"#, options: .regularExpression) { path.removeSubrange(r) }
        if path.hasPrefix("~") { path = (path as NSString).expandingTildeInPath }
        if !path.hasPrefix("/") {
            guard !cwd.isEmpty else { return (nil, L("relative path and no working directory", "是相对路径，但没有工作目录")) }
            path = (cwd as NSString).appendingPathComponent(path)
        }
        let url = URL(fileURLWithPath: path).standardizedFileURL
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else {
            return (nil, L("not found: \(url.path)", "找不到：\(url.path)"))
        }
        // A path from a conversation is shown in Finder, not opened, if opening it could run
        // something: apps, installers, scripts, executables, link files, and any bundle.
        let risky: Set<String> = ["app", "command", "tool", "sh", "zsh", "bash", "terminal", "pkg", "mpkg",
                                  "dmg", "workflow", "scpt", "scptd", "applescript", "jar", "jnlp", "py", "rb",
                                  "pl", "prefpane", "action", "fileloc", "webloc", "inetloc", "url", "mobileconfig"]
        let ext = url.pathExtension.lowercased()
        let bundle = isDir.boolValue && NSWorkspace.shared.isFilePackage(atPath: url.path)
        if risky.contains(ext) || bundle || (!isDir.boolValue && FileManager.default.isExecutableFile(atPath: url.path)) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
            return (["ok": true, "revealed": true], nil)
        } else {
            NSWorkspace.shared.open(url)
        }
        return (["ok": true], nil)
    }

    // MARK: - hq

    /// The secretary, running hq the way the board does.
    private var secretary: SecretaryController {
        let s = SecretaryController.shared
        if s.hq == nil {
            s.hq = { [weak self] args in
                guard let self else { return (nil, "closed") }
                let r = await self.hq(args)
                return (r.0 as? String, r.1)
            }
        }
        return s
    }

    private var hqPath: String { Self.hqPath }
    private nonisolated static var hqPath: String {
        // HQ_BIN: a worktree's hq for `--render-board` while developing; the installed one otherwise.
        if let dev = ProcessInfo.processInfo.environment["HQ_BIN"], !dev.isEmpty { return dev }
        return FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/hq/bin/hq").path
    }

    /// How long a read the board polls may take before it is given up: a stuck `hq` or
    /// `claude agents` must not hold the board's refresh (and every phone's) for good.
    static let readTimeout: TimeInterval = 15
    /// The last list `claude agents` gave — see the "agents" op.
    private static var lastAgents: String?

    private func hq(_ args: [String], timeout: TimeInterval? = nil) async -> (Any?, String?) {
        await Self.hq(args, timeout: timeout)
    }
    /// Runs hq and hands its stdout back as text; the page parses JSON itself.
    static func hq(_ args: [String], timeout: TimeInterval? = nil) async -> (Any?, String?) {
        let a = await hqText(args, timeout: timeout)
        return (a.text, a.error)
    }
    nonisolated static func hqText(_ args: [String], timeout: TimeInterval? = nil) async -> SharedReads.Answer {
        let hqPath = Self.hqPath
        guard FileManager.default.isExecutableFile(atPath: hqPath) else {
            return .init(text: nil, error: L("HQ is not installed — run hq/install.sh --root <dir>", "没有安装 HQ — 运行 hq/install.sh --root <dir>"))
        }
        let r = await Self.run(hqPath, args, timeout: timeout)
        if r.timedOut {
            return .init(text: nil, error: L("hq \(args.first ?? "") took over \(Int(timeout ?? 0))s — gave up; trying again shortly",
                                             "hq \(args.first ?? "") 超过 \(Int(timeout ?? 0)) 秒没有返回——已放弃，稍后重试"))
        }
        if r.status != 0 {
            return .init(text: nil, error: r.err.isEmpty ? L("hq exited \(r.status)", "hq 退出码 \(r.status)") : r.err.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return .init(text: r.out, error: nil)
    }

    // MARK: - Terminals

    private struct Terminal { let kind: String; let handle: String }

    /// `bg`: the board has it as a background session (`claude agents` lists it), so it is in no
    /// terminal, whatever its record says.
    private func terminal(of session: String, bg: String = "") -> Terminal? {
        guard bg.isEmpty, !session.isEmpty, !session.contains("/") else { return nil }
        let file = FileManager.default.homeDirectoryForCurrentUser
            .appending(path: ".claude/pet/sessions/\(session).json")
        guard let data = try? Data(contentsOf: file),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              obj["background"] as? Bool != true,   // in no terminal, whatever one it inherited
              let t = obj["terminal"] as? [String: Any],
              let kind = t["kind"] as? String, let handle = t["handle"] as? String
        else { return nil }
        return Terminal(kind: kind, handle: handle)
    }

    /// Types the message into the session's terminal and presses Enter — to
    /// Claude it is indistinguishable from the user typing it.
    /// `queue`: the session is busy, so the message waits in Claude Code's queue until the turn
    /// ends — no turn will start within seconds, so don't sit watching for one.
    /// `outbox`: the board's send queue is asking. It must tell "not sent" (an error: safe to send
    /// again) from "typed in, but no turn was seen to start" (sending again could deliver it
    /// twice), so the second comes back as a result marked `unsure` instead of an error.
    private func send(session: String, text: String, queue: Bool = false, bg: String = "",
                      outbox: Bool = false) async -> (Any?, String?) {
        func unsure(_ msg: String) -> (Any?, String?) { outbox ? (["ok": false, "unsure": true, "error": msg], nil) : (nil, msg) }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return (nil, L("empty message", "消息是空的")) }
        // `/model` alone opens a menu in the terminal that the board can't see or answer.
        if BoardSend.opensMenu(text) {
            return (nil, L("give it a model: /model opus, /model sonnet, … — alone it opens a menu in the terminal",
                           "要带上模型名：/model opus、/model sonnet……——不带参数会在终端里打开一个菜单"))
        }
        // `claude agents` lists it as a background session: it is in no terminal, whatever its
        // record says (one started by a pet opened from a terminal inherited that tab's handle).
        if !bg.isEmpty { return await sendBackground(session: session, bgId: bg, text: text, busy: queue) }
        guard let t = terminal(of: session) else {
            return (nil, L("no terminal recorded for this session", "没有记录这个 session 的终端"))
        }
        // Typing into a tab whose session has ended would hand the message to the shell as a
        // command. The board's list can be seconds old, so check the process itself.
        if let pid = Self.recordedPid(session) {
            guard ProcessProbe.isClaude(pid: pid),
                  SessionControl.processIsSession(session, sessionsFile: try? Data(contentsOf:
                      FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/sessions/\(pid).json")),
                                                  arguments: ProcessProbe.arguments(pid: pid))
            else { return (nil, L("that session is not running any more — Resume it first", "这个 session 已经不在运行了 — 先 Resume 它")) }
        }
        // A permission prompt or a question menu takes typed keys as its answer: the Return would
        // pick the highlighted option ("Yes") for something the user has not seen. The board
        // disables Send for such a session; this is the backstop for a list seconds old.
        if BoardSend.refuses(state: Self.currentState(session)) {
            return (nil, L("it is waiting on a prompt in its terminal — answer it there (Jump) first",
                           "它在终端里等你确认或回答 — 先去那里（跳转）处理"))
        }
        // The board's "busy" outlives an Esc; a session that is idle by its own account takes the message now.
        let queue = queue && Self.claudeStatus(session) != "idle"
        let nth = Self.sends[session, default: 0] + 1
        Self.sends[session] = nth
        switch t.kind {
        case "terminal":
            guard TerminalTarget.isSafeTTYPath(t.handle) else { return (nil, L("unexpected Terminal tty", "Terminal 的 tty 不对劲")) }
            guard !NSRunningApplication.runningApplications(withBundleIdentifier: TerminalJump.terminalAppBundleID).isEmpty
            else { return (nil, L("Terminal is not running", "Terminal 没有在运行")) }
            // Terminal.app types `do script` text into the tab as if from the keyboard: one line,
            // with no control characters, as a bracketed paste, and presses Return itself
            // (IdleTab.terminalTypeScript).
            let typed = BoardSend.typeable(text)
            guard !typed.trimmingCharacters(in: .whitespaces).isEmpty else { return (nil, L("empty message", "消息是空的")) }
            let before = Self.lastPromptAt(session)
            let r = await Self.run("/usr/bin/osascript", ["-e", IdleTab.terminalTypeScript(tty: t.handle, text: typed)])
            guard BoardSend.scriptTyped(status: r.status, out: r.out) else {
                if r.out.contains("notfound") { return (nil, L("its Terminal tab is gone", "它的 Terminal 标签页已经没了")) }
                let msg = "Terminal: " + (r.err.isEmpty ? r.out : r.err).prefix(200)
                return BoardSend.scriptMayHaveTyped(out: r.out, err: r.err) ? unsure(msg) : (nil, msg)
            }
            if queue { return (["ok": true, "queued": true], nil) }
            if !BoardSend.startsTurn(typed) { return (["ok": true], nil) }
            if await turnStarted(session, in: t, since: before, text: typed, send: nth) { return (["ok": true], nil) }
            if Self.inTurn(session) { return (["ok": true, "queued": true], nil) }
            return unsure(L("typed into its Terminal tab, but no turn started — check the tab and press Return there", "已经输入到它的 Terminal 标签页，但没有开始新一轮 — 去那个标签页看看，在那里按回车"))
        case "orca":
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.orcaBundleID) else {
                return (nil, L("Orca is not installed", "没有安装 Orca"))
            }
            let cli = app.appending(path: "Contents/Resources/bin/orca").path
            let r = await Self.run(cli, ["terminal", "send", "--terminal", t.handle, "--text", text,
                                         "--enter", "--json"] + (queue ? [] : ["--wait-submit", "5"]))
            if r.status == 0 {
                // Typed, but Orca saw no turn start within the 5 s: queued behind a turn it is in,
                // or the Return didn't submit. Only the outbox asks; the others go on as sent.
                if outbox, !queue, BoardSend.orcaTurnUnproven(r.out) {
                    if Self.inTurn(session) { return (["ok": true, "queued": true], nil) }
                    return unsure(L("typed into its Orca terminal, but no turn started — check it and press Return there", "已经输入到它的 Orca 终端，但没有开始新一轮 — 去那里看看，在那里按回车"))
                }
                return (["ok": true, "queued": queue, "detail": r.out], nil)
            }
            let msg = "orca: \(r.err.isEmpty ? r.out : r.err)".prefix(300).description
            return BoardSend.orcaMayHaveTyped(out: r.out, err: r.err) ? unsure(msg) : (nil, msg)
        case "iterm2":
            let uuid = TerminalTarget.iTermUUID(from: t.handle)
            guard TerminalTarget.isSafeITermUUID(uuid) else { return (nil, L("unexpected iTerm2 session id", "iTerm2 session id 不对劲")) }
            // One line, with no control characters. The text and its Return go in separately:
            // arriving together, Claude Code takes them as one paste and the Return becomes a
            // newline in its input instead of submitting it (TerminalTarget.iTermTypeScript).
            let typed = BoardSend.typeable(text)
            guard !typed.trimmingCharacters(in: .whitespaces).isEmpty else { return (nil, L("empty message", "消息是空的")) }
            let before = Self.lastPromptAt(session)
            let r = await Self.run("/usr/bin/osascript", ["-e", TerminalTarget.iTermTypeScript(uuid: uuid, text: typed)])
            guard BoardSend.scriptTyped(status: r.status, out: r.out) else {
                if r.out.contains("notfound") { return (nil, L("iTerm2 session not found", "找不到 iTerm2 session")) }
                let msg = "iTerm2: " + (r.err.isEmpty ? r.out : r.err).prefix(200)
                return BoardSend.scriptMayHaveTyped(out: r.out, err: r.err) ? unsure(msg) : (nil, msg)
            }
            if queue { return (["ok": true, "queued": true], nil) }
            if !BoardSend.startsTurn(typed) { return (["ok": true], nil) }
            if await turnStarted(session, in: t, since: before, text: typed, send: nth) { return (["ok": true], nil) }
            if Self.inTurn(session) { return (["ok": true, "queued": true], nil) }
            return unsure(L("typed into its iTerm2 session, but no turn started — check it and press Return there", "已经输入到它的 iTerm2 session，但没有开始新一轮 — 去那里看看，在那里按回车"))
        default:
            return (nil, L("sending to \(t.kind) terminals is not supported yet — use Jump", "还不支持给 \(t.kind) 终端发消息 — 请用跳转"))
        }
    }

    /// Presses Esc in the session's terminal, as the user would to interrupt a turn. Only while
    /// it is mid-turn (`BoardSend.mayInterrupt`), and only in a terminal that can take a lone key
    /// (`press`); Terminal.app is left to Jump.
    private func interrupt(session: String, bg: String = "") async -> (Any?, String?) {
        guard let t = terminal(of: session, bg: bg) else {
            return (nil, L("no terminal recorded for this session", "没有记录这个 session 的终端"))
        }
        guard let pid = Self.sessionRunning(session)
        else { return (nil, L("that session is not running any more", "这个 session 已经不在运行了")) }
        let quiet = Self.sessionDoc(session).map { StateAggregator.isQuiet($0, now: Date()) } ?? false
        guard BoardSend.mayInterrupt(state: Self.currentState(session),
                                     claudeStatus: ClaudeSessionStatus.read(pid: pid, sessionId: session)?.status,
                                     quiet: quiet) else {
            return (nil, L("it is not in a turn — nothing to interrupt", "它不在一轮里——没有可中断的"))
        }
        return await press(.escape, in: t) ?? (nil, L("interrupting a session in \(t.kind) is not supported — Jump and press Esc there",
                                                      "还不支持中断 \(t.kind) 里的 session——跳过去在那里按 Esc"))
    }

    /// Presses one key in the terminal: Orca writes the lone byte to the PTY as is (no --enter),
    /// iTerm2 writes it with no newline. Nil for a terminal that can't take a lone key —
    /// Terminal.app's `do script` always adds a line ending of its own.
    private func press(_ key: BoardPrompt.Key, in t: Terminal) async -> (Any?, String?)? {
        switch t.kind {
        case "orca":
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.orcaBundleID) else {
                return (nil, L("Orca is not installed", "没有安装 Orca"))
            }
            let cli = app.appending(path: "Contents/Resources/bin/orca").path
            let r = await Self.run(cli, ["terminal", "send", "--terminal", t.handle, "--text", key.text, "--json"])
            return r.status == 0 ? (["ok": true], nil)
                                 : (nil, "orca: \(r.err.isEmpty ? r.out : r.err)".prefix(300).description)
        case "iterm2":
            let uuid = TerminalTarget.iTermUUID(from: t.handle)
            guard TerminalTarget.isSafeITermUUID(uuid) else { return (nil, L("unexpected iTerm2 session id", "iTerm2 session id 不对劲")) }
            let r = await Self.run("/usr/bin/osascript", ["-e", TerminalTarget.iTermKeyScript(uuid: uuid, key: key)])
            guard r.status == 0, r.out.contains("ok") else {
                return (nil, r.out.contains("notfound") ? L("iTerm2 session not found", "找不到 iTerm2 session") :
                        "iTerm2: " + (r.err.isEmpty ? r.out : r.err).prefix(200))
            }
            return (["ok": true], nil)
        default:
            return nil
        }
    }

    /// Is the Claude Code process the pet recorded still this session? An Enter or an Esc in a
    /// tab whose session has ended goes to the shell, or to whatever runs there now.
    private static func sessionRunning(_ session: String) -> Int32? {
        guard let pid = recordedPid(session), ProcessProbe.isClaude(pid: pid),
              SessionControl.processIsSession(session, sessionsFile: try? Data(contentsOf:
                  FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/sessions/\(pid).json")),
                                              arguments: ProcessProbe.arguments(pid: pid))
        else { return nil }
        return pid
    }

    /// The question menu or plan the session has up, for the board to show: only while a
    /// pet-emit holds it open, so what the board draws can still be answered.
    private static func prompt(session: String) -> (Any?, String?) {
        guard !session.isEmpty, !session.contains("/"),
              let data = try? Data(contentsOf: FileManager.default.homeDirectoryForCurrentUser
                  .appending(path: ".claude/pet/sessions/\(session).json")),
              let s = SessionState.decode(from: data), !s.askKind.isEmpty, s.askAnswerable(now: Date()),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return (nil, L("it isn't waiting on a question or a plan any more", "它已经不在等回答问题或批准计划了")) }
        var out: [String: Any] = ["kind": s.askKind, "ask": s.askId]
        if let plan = obj["plan"] as? String { out["plan"] = plan }
        if let questions = obj["questions"] { out["questions"] = questions }
        return (out, nil)
    }

    /// Hands a question's picks or a plan's feedback to the pet-emit holding that prompt.
    private func reply(session: String, ask: String, kind: String, _ answer: PermissionDecision.Answer) -> (Any?, String?) {
        guard let send = Self.onReply else { return (nil, L("answer it in the terminal", "请到终端里回应")) }
        guard BoardPrompt.matches(dot: Self.petDots?()[session], ask: ask, kind: kind) else {
            return (nil, L("that prompt is no longer waiting here — answer it in the terminal", "这个请求已经不在这里等了 — 请到终端里回应"))
        }
        send(session, answer)
        Self.onSeen?(session)
        return (["ok": true], nil)
    }

    /// Approves the plan the session has up: Enter in its terminal, which picks the dialog's
    /// first option. A hook can't do it — Claude Code ignores "allow" for ExitPlanMode.
    private func approvePlan(session: String, ask: String, bg: String = "") async -> (Any?, String?) {
        guard BoardPrompt.matches(dot: Self.petDots?()[session], ask: ask, kind: "plan") else {
            return (nil, L("that plan is no longer waiting here — look in its terminal", "这个计划已经不在这里等了 — 去它的终端里看看"))
        }
        guard let t = terminal(of: session, bg: bg) else {
            return (nil, L("no terminal to press Enter in — Attach and approve it there", "没有可以按回车的终端 — 用 Attach 打开后在那里批准"))
        }
        guard Self.sessionRunning(session) != nil else { return (nil, L("that session is not running any more", "这个 session 已经不在运行了")) }
        // One Enter per plan: until the next hook clears the prompt from the dots, a second
        // Approve would press Enter again in whatever the session shows next.
        guard !Self.approvedPlans.contains(ask) else {
            return (nil, L("already approved — Enter was pressed in its terminal", "已经批准过了——终端里按过回车"))
        }
        let r = await press(.enter, in: t) ?? (nil, L("approving in \(t.kind) is not supported — Jump and approve it there",
                                                     "还不支持在 \(t.kind) 里批准——跳过去在那里批准"))
        if r.1 == nil { Self.approvedPlans.insert(ask); Self.onSeen?(session) }
        return r
    }

    /// The Claude Code process the pet recorded for the session, if it recorded one.
    private static func recordedPid(_ session: String) -> Int32? {
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/pet/sessions/\(session).json")
        guard let data = try? Data(contentsOf: file),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = (obj["pid"] as? NSNumber)?.int32Value, pid > 1 else { return nil }
        return pid
    }

    /// How many messages were typed into each session: a second Return is only for the last of them.
    private static var sends: [String: Int] = [:]

    /// Claude Code's own status for the session ("idle", "busy", …); nil when it can't be read.
    private static func claudeStatus(_ session: String) -> String? {
        recordedPid(session).flatMap { ClaudeSessionStatus.read(pid: $0, sessionId: session)?.status }
    }
    private static func inTurn(_ session: String) -> Bool {
        BoardSend.inTurn(state: currentState(session), claudeStatus: claudeStatus(session))
    }

    /// Did the message just typed into `t` start a turn? When none is seen in `BoardSend.submitWait` the
    /// Return may not have submitted it, so it is pressed once more (`BoardSend.mayPressAgain`) —
    /// unless another message (`send` counts them) has been typed in since.
    private func turnStarted(_ session: String, in t: Terminal, since before: String, text: String, send: Int) async -> Bool {
        if await Self.turnStarted(session, since: before, seconds: BoardSend.submitWait(text)) { return true }
        let script = t.kind == "terminal" ? IdleTab.terminalReturnScript(tty: t.handle)
                                          : TerminalTarget.iTermKeyScript(uuid: TerminalTarget.iTermUUID(from: t.handle), key: .enter)
        // Checked right before the key; a terminal that doesn't answer isn't left to press it much later.
        guard Self.sends[session] == send, Self.sessionRunning(session) != nil,
              BoardSend.mayPressAgain(state: Self.currentState(session), claudeStatus: Self.claudeStatus(session),
                                      typing: Self.typingInTerminal()) else { return false }
        _ = await Self.run("/usr/bin/osascript", ["-e", script], timeout: 3)
        return await Self.turnStarted(session, since: before, seconds: 5)
    }

    /// Like Orca's --wait-submit: watches up to `seconds` for the session to take a new prompt.
    private static func turnStarted(_ session: String, since before: String, seconds: Double) async -> Bool {
        for _ in 0..<Int(seconds * 5) {
            if lastPromptAt(session) != before { return true }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        return false
    }

    static var hqInstalled: Bool { FileManager.default.isExecutableFile(atPath: hqPath) }

    /// Sends a watched result to a live session (WatchController). False: not now, try again —
    /// a prompt is up in it, it is a background session in a turn, or you are typing in its terminal's
    /// app, where the words would land in the middle of yours. Nil: it is in nothing the pet can type into.
    /// `unless` is asked last, right before the text goes in: true, and nothing is sent.
    func tell(session: String, text: String, unless: () -> Bool = { false }) async -> Bool? {
        let state = Self.currentState(session)
        if BoardSend.refuses(state: state) { return false }
        var bg = ""
        if !isTypable(session) {
            // In no terminal the pet can type into: a background session, if `claude agents` has it.
            let r = await handle(["op": "agents"])
            let rows = (r.0 as? String)?.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] }
            guard let id = rows?.first(where: { $0["sessionId"] as? String == session && $0["kind"] as? String == "background" })?["id"] as? String
            else { return nil }
            if state == .busy { return false }
            bg = id
        } else if Self.typingInTerminal() {
            return false
        }
        if unless() { return false }
        let r = await send(session: session, text: text, queue: state == .busy, bg: bg, outbox: true)
        // `unsure` counts as sent: the text is in its terminal, and sending again could double it.
        return r.1 == nil
    }

    /// The session's process has ended (its id may be another program's by now).
    static func hasEnded(_ session: String) -> Bool {
        recordedPid(session).map { !ProcessProbe.isClaude(pid: $0) } ?? false
    }

    /// Whether `tell` would try now: no prompt is up in the session and nobody is typing in a terminal. A
    /// session that is gone counts too: there is nothing left to wait for.
    func takesText(_ session: String) -> Bool {
        Self.hasEnded(session) || BoardSend.takesText(state: Self.currentState(session), typable: isTypable(session), typing: Self.typingInTerminal())
    }

    private func isTypable(_ session: String) -> Bool {
        terminal(of: session).map { ["terminal", "iterm2", "orca"].contains($0.kind) } ?? false
    }

    /// A terminal is in front and a key went down in the last half minute.
    private static func typingInTerminal() -> Bool {
        let terminals = ["com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", orcaBundleID]
        guard let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier, terminals.contains(front) else { return false }
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown) < 30
    }

    /// The session's state as the pet shows it now. A recorded wait that has since been approved,
    /// or that Claude Code has closed, counts as what it became — a stale "waiting" in the file
    /// must not lock the board out of a session that has moved on. Nil when nothing is recorded.
    /// After a send, busy with no new prompt means the message went into Claude Code's queue
    /// behind a turn the board did not know had started.
    private static func currentState(_ session: String) -> SessionActivity? {
        guard let s = sessionDoc(session) else { return nil }
        if StateAggregator.wasApproved(s) { return .busy }
        return (StateAggregator.waitEnded(s) ?? s).state
    }

    /// The pet's record of the session, as pet-emit last wrote it.
    static func sessionDoc(_ session: String) -> SessionState? {
        guard !session.isEmpty, !session.contains("/"),
              let data = try? Data(contentsOf: FileManager.default.homeDirectoryForCurrentUser
                  .appending(path: ".claude/pet/sessions/\(session).json")) else { return nil }
        return SessionState.decode(from: data)
    }

    /// When the session last took a prompt, per the pet's record — changes when a message lands.
    private static func lastPromptAt(_ session: String) -> String {
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/pet/sessions/\(session).json")
        guard let data = try? Data(contentsOf: file),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return "" }
        return (obj["lastPromptAt"] as? String) ?? ""
    }

    /// A background session has no terminal to type into. One that is not mid-turn takes the
    /// message the way `claude --bg --resume` allows: it is stopped (its conversation is kept)
    /// and continued in the background, under the same id, with the message as its prompt. It keeps
    /// the options it was started with, its permissions among them: any flag given here (skip
    /// permissions, say) makes Claude Code start a copy instead, a session of its own that the
    /// task's card knows nothing of.
    private func sendBackground(session: String, bgId: String, text: String, busy: Bool) async -> (Any?, String?) {
        guard session.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"#,
                            options: .regularExpression) != nil,
              bgId.range(of: #"^[0-9a-f]{8}$"#, options: .regularExpression) != nil else { return (nil, L("not a session id", "不是有效的 session id")) }
        if busy { return (nil, L("it is busy — try again when its turn ends", "它正忙 — 等这一轮结束再试")) }
        guard let claude = await claudePath() else { return (nil, L("can't find the claude command", "找不到 claude 命令")) }
        var pid: Int32?
        func listing() async -> SessionControl.Listing {
            let list = await Self.run(claude, ["agents", "--json"])
            pid = pid ?? SessionControl.pid(output: list.out, session: session)
            return SessionControl.listing(exitStatus: list.status, output: list.out, session: session)
        }
        // Resuming a session that is still running starts a second copy of it, so "can't tell"
        // is never read as "not running".
        switch await listing() {
        case .unknown:
            return (nil, L("couldn't check whether it is running (claude agents failed) — try again", "没法确认它是否在运行（claude agents 失败）— 请再试一次"))
        case .absent:
            break
        case .running(let st):
            guard SessionControl.betweenTurns(st) else {
                return (nil, st == "waiting" ? L("it is waiting on a prompt in its turn — Attach to answer it", "它在等一个确认或回答，这一轮还没结束 — 用 Attach 去回答")
                                             : L("it is busy — try again when its turn ends", "它正忙 — 等这一轮结束再试"))
            }
            _ = await Self.run(claude, ["stop", bgId])
            var stopped = false
            for _ in 0..<25 {
                if await listing() == .absent { stopped = true; break }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
            if !stopped { return (nil, L("it did not stop to take the message — Attach to talk to it", "它没有停下来接收消息 — 用 Attach 和它对话")) }
            // Off the list at once, but its process takes a moment more; until then it counts as
            // running, and what is resumed is a copy.
            for _ in 0..<50 {
                guard let pid, kill(pid, 0) == 0 else { break }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
        }
        var dir = Self.sessionCwd(session)
        if dir == nil {   // a background session the pet never saw: `claude agents` knows its folder
            let all = await Self.run(claude, ["agents", "--json", "--all"])
            if let data = all.out.data(using: .utf8),
               let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]],
               let cwd = rows.first(where: { ($0["sessionId"] as? String) == session })?["cwd"] as? String,
               FileManager.default.fileExists(atPath: cwd) { dir = cwd }
        }
        guard let dir else { return (nil, L("can't tell which folder that session ran in", "不知道那个 session 是在哪个文件夹运行的")) }
        let r = await Self.run(claude, ["--bg", "--resume", session, Self.promptArgument(text)], cwd: dir)
        guard r.status == 0 else { return (nil, "claude --bg --resume: " + (r.err.isEmpty ? r.out : r.err).prefix(300)) }
        // A copy after all: that one works on the task now, and the board goes over to it.
        if let short = SessionControl.copied(output: r.out + "\n" + r.err, from: bgId) {
            guard let copy = await backgroundSession(claude, short) else {
                return (["ok": true, "unsure": true, "error": L("it went on in a copy, \(short), which isn't listed yet", "它在副本 \(short) 里接着跑，但还没列出来")], nil)
            }
            let who = (await hq(["whoami", "--session=\(session)"])).0 as? String ?? ""
            if let task = who.range(of: #"T-\d+"#, options: .regularExpression).map({ String(who[$0]) }) {
                _ = await hq(["bind", task, "--session=\(copy)"])
            }
            return (["ok": true, "resumed": true, "session": copy], nil)
        }
        return (["ok": true, "resumed": true], nil)
    }

    private static func sessionCwd(_ session: String) -> String? {
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".claude/pet/sessions/\(session).json")
        guard let data = try? Data(contentsOf: file),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cwd = obj["cwd"] as? String, FileManager.default.fileExists(atPath: cwd) else { return nil }
        return cwd
    }

    // MARK: - Process

    private struct Result: Sendable {
        let status: Int32; let out: String; let err: String
        /// It was still running at its timeout and was ended.
        var timedOut = false
    }
    private final class DataBox: @unchecked Sendable { var value = Data() }
    /// Answers a continuation once: the tool finishing, or its timeout, whichever comes first.
    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        private(set) var expired = false
        func expire() { lock.lock(); expired = true; lock.unlock() }
        func claim() -> Bool {
            lock.lock(); defer { lock.unlock() }
            if done { return false }
            done = true
            return true
        }
    }

    /// Runs a tool to the end. With a `timeout`, a tool still running then is ended (SIGTERM,
    /// then SIGKILL a second later) and answers whatever it printed, with its signal status.
    /// Its answer comes by then even if its output never closes (a child it left behind keeps
    /// the pipe open): a few seconds after the timeout the call returns, timed out, with nothing.
    private nonisolated static func run(_ tool: String, _ args: [String], cwd: String? = nil,
                                        timeout: TimeInterval? = nil) async -> Result {
        await withCheckedContinuation { (continuation: CheckedContinuation<Result, Never>) in
            let once = Once()
            let answer: @Sendable (Result) -> Void = { r in if once.claim() { continuation.resume(returning: r) } }
            if let timeout {
                DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout + 3) {
                    answer(Result(status: -1, out: "", err: "timed out", timedOut: true))
                }
            }
            DispatchQueue.global(qos: .userInitiated).async {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: tool)
                p.arguments = args
                if let cwd { p.currentDirectoryURL = URL(fileURLWithPath: cwd) }
                var env = ProcessInfo.processInfo.environment
                // If the pet itself was started from inside a Claude Code session, don't let its
                // children look like part of that session (claude refuses to nest; hq would think
                // a board-side bind came from inside the session).
                for key in env.keys where key == "CLAUDECODE" || key == "CLAUDE_PID" || key.hasPrefix("CLAUDE_CODE_") {
                    env.removeValue(forKey: key)
                }
                env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "")
                p.environment = env
                let out = Pipe(), err = Pipe()
                p.standardInput = FileHandle.nullDevice
                p.standardOutput = out
                p.standardError = err
                do {
                    try p.run()
                    if let timeout {
                        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout) {
                            guard p.isRunning else { return }
                            once.expire()
                            p.terminate()
                            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 1) {
                                if p.isRunning { kill(p.processIdentifier, SIGKILL) }
                            }
                        }
                    }
                    // Drain both pipes while the child runs, or a full one blocks it forever.
                    let errData = DataBox()
                    let drained = DispatchGroup()
                    drained.enter()
                    DispatchQueue.global(qos: .userInitiated).async {
                        errData.value = err.fileHandleForReading.readDataToEndOfFile()
                        drained.leave()
                    }
                    let o = out.fileHandleForReading.readDataToEndOfFile()
                    drained.wait()
                    let e = errData.value
                    p.waitUntilExit()
                    answer(Result(
                        status: p.terminationStatus,
                        out: String(data: o, encoding: .utf8) ?? "",
                        err: String(data: e, encoding: .utf8) ?? "",
                        timedOut: once.expired))
                } catch {
                    answer(Result(status: -1, out: "", err: error.localizedDescription))
                }
            }
        }
    }
}

extension BoardWindow: WKNavigationDelegate {
    /// The window shows the board's own pages only: a web link opens in the browser, anything
    /// else goes nowhere — see BoardNavigation.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        let url = navigationAction.request.url
        // No target frame: a link or script asking for a new window, which the board doesn't open.
        switch BoardNavigation.decide(url: url, mainFrame: navigationAction.targetFrame?.isMainFrame ?? true) {
        case .allow: return .allow
        case .openOutside:
            if let url { NSWorkspace.shared.open(url) }
            return .cancel
        case .cancel:
            NSLog("ClaudePet: board window refused to go to \(url?.absoluteString.prefix(200) ?? "nil")")
            return .cancel
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        // Changes are pushed to this page: its timer can slow down (see BoardEvents).
        if BoardEvents.shared.running { webView.evaluateJavaScript("window.hqPushOn && window.hqPushOn();") }
        if let script = pending {
            pending = nil
            webView.evaluateJavaScript(script)
        }
    }
}
