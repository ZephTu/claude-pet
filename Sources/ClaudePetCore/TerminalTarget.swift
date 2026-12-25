import Foundation

/// The parsing and validation half of "jump to the terminal this session runs
/// in". Lives in Core, away from AppKit, so it can be tested without a window
/// server — the same reason PetLayout does.
public enum TerminalTarget {
    /// Works out which terminal tab a shell is running in, from that shell's own
    /// environment.
    ///
    /// TERM_PROGRAM is consulted first and is the whole point of this function.
    /// Both handle variables are ordinary exported variables, so they are
    /// inherited by anything launched from that shell — a shell running under
    /// iTerm2 can still carry a stale ORCA_TERMINAL_HANDLE from whatever started
    /// it, and jumping on that would raise a completely unrelated Orca tab.
    /// TERM_PROGRAM names the terminal that actually owns the shell, so it is the
    /// tie-breaker — and, when it names a terminal we cannot address, it is also
    /// a reason to give up rather than fall back. A shell under Terminal.app that
    /// inherited ORCA_TERMINAL_HANDLE would otherwise offer a jump that raises
    /// some unrelated Orca tab. Bare presence is consulted only when TERM_PROGRAM
    /// is absent entirely, which is the one case where we have nothing better.
    /// - Parameter cwd: the session's directory. Only an editor's terminal
    ///   needs it: the editor has no handle for a terminal, so the jump goes to
    ///   the window that has this directory open instead.
    /// - Parameter tty: the session's controlling terminal, as a device path.
    ///   Only Ghostty needs it: the variable it exports per tab
    ///   (`GHOSTTY_SURFACE_ID`) is not the id its AppleScript interface answers
    ///   to, and tty is the one field both sides agree on.
    public static func identify(environment env: [String: String], cwd: String = "",
                                tty: String = "") -> TerminalRef? {
        let program = env["TERM_PROGRAM"] ?? ""
        let orca = env["ORCA_TERMINAL_HANDLE"] ?? ""
        let iterm = env["ITERM_SESSION_ID"] ?? ""

        switch program {
        case "iTerm.app":
            return iterm.isEmpty ? nil : TerminalRef(kind: "iterm2", handle: iterm)
        case "Orca":
            return orca.isEmpty ? nil : TerminalRef(kind: "orca", handle: orca)
        case "ghostty":
            // Ghostty exposes no stale-able handle of its own: GHOSTTY_SURFACE_ID
            // is an address, and its AppleScript `terminal` objects are keyed by
            // a uuid the shell never sees. Both do agree on tty, and a tty is
            // reassigned only after the tab that held it is gone.
            return isSafeTTYPath(tty) ? TerminalRef(kind: "ghostty", handle: tty) : nil
        case "Apple_Terminal":
            // Terminal.app exports no per-tab id at all, but its AppleScript `tab` objects
            // carry a `tty` property — the same field Ghostty is addressed by.
            return isSafeTTYPath(tty) ? TerminalRef(kind: "terminal", handle: tty) : nil
        case "vscode":
            // VS Code and everything forked from it — Cursor, Windsurf — say
            // "vscode" here. Which one it actually is comes from the app.
            guard let app = editorApp(environment: env), !cwd.isEmpty else { return nil }
            return TerminalRef(kind: "vscode", handle: app + "|" + cwd)
        case "":
            break  // nothing told us; fall through to bare presence
        default:
            return nil  // a terminal we cannot address — any handle here is stale
        }

        if !orca.isEmpty { return TerminalRef(kind: "orca", handle: orca) }
        if !iterm.isEmpty { return TerminalRef(kind: "iterm2", handle: iterm) }
        return nil
    }

    /// Is this a background session (`claude --bg`)? One runs under Claude Code's daemon, in no
    /// terminal at all, yet keeps the environment of whatever started the daemon: started by the
    /// pet, that is the pet's own, which holds the terminal tab the pet was opened from — a handle
    /// that has nothing to do with the session, and is soon gone. The daemon outlives the pet, so
    /// a pet reinstalled from somewhere else doesn't clear it either.
    /// Claude Code marks the session's process (CLAUDE_CODE_SESSION_KIND=bg) but takes that
    /// marker out of what its hooks inherit. What a hook still sees: the session's process runs
    /// under a `claude bg-pty-host`, and its job folder (CLAUDE_JOB_DIR) is named after the
    /// session's short id.
    /// - Parameter parentArguments: the command line of the Claude Code process's parent.
    public static func isBackgroundSession(environment env: [String: String], sessionId: String,
                                           parentArguments: String?) -> Bool {
        if env["CLAUDE_CODE_SESSION_KIND"] == "bg" { return true }
        if let a = parentArguments, a.contains(" bg-pty-host") || a.hasPrefix("bg-pty-host") { return true }
        if let dir = env["CLAUDE_JOB_DIR"], sessionId.count >= 8,
           URL(fileURLWithPath: dir).lastPathComponent == String(sessionId.prefix(8)) { return true }
        return false
    }

    /// The variables that tie a process to the terminal tab it was started in. An app opened
    /// from a terminal (`open`, as scripts/install.sh does) inherits them, and so does everything
    /// it starts: a session the pet starts would point at the tab the pet was installed from.
    /// The pet drops them at launch.
    public static func inheritedTerminalKeys(_ env: [String: String]) -> [String] {
        let exact: Set<String> = ["TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID",
                                  "ITERM_SESSION_ID", "ITERM_PROFILE", "LC_TERMINAL", "LC_TERMINAL_VERSION"]
        // Not VSCODE_*: without TERM_PROGRAM nothing reads them as a terminal, and git's askpass
        // helper (GIT_ASKPASS, kept) needs them to reach the editor.
        let prefixes = ["ORCA_", "GHOSTTY_", "KITTY_"]
        return env.keys.filter { k in exact.contains(k) || prefixes.contains { k.hasPrefix($0) } }.sorted()
    }

    /// Kinds this build knows how to act on. Anything else — including a kind
    /// written by a future pet-emit this binary predates — makes the row
    /// non-clickable rather than giving the user a dead click.
    public static func canJump(kind: String) -> Bool {
        kind == "orca" || kind == "iterm2" || kind == "vscode" || kind == "ghostty" || kind == "terminal"
    }

    // MARK: - Ghostty

    /// Is this a tty device path, and therefore safe to paste into the
    /// AppleScript that asks Ghostty for it?
    ///
    /// Same reasoning as `isSafeITermUUID`: the value is read from one process's
    /// environment, written to a file, and read back by another that puts it
    /// inside a script it executes. A quote or a newline would close the literal
    /// and run the rest as code. Real paths are `/dev/ttys003`, so letters and
    /// digits after `/dev/tty` is all that needs to be allowed.
    public static func isSafeTTYPath(_ path: String) -> Bool {
        let prefix = "/dev/tty"
        guard path.hasPrefix(prefix) else { return false }
        let rest = path.dropFirst(prefix.count)
        return !rest.isEmpty && rest.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }

    // MARK: - VS Code and its forks

    /// Which editor owns this terminal: its bundle id, or failing that the path
    /// of its .app.
    ///
    /// macOS sets __CFBundleIdentifier for every app it launches and the
    /// integrated terminal inherits it, so it names Cursor and VS Code apart
    /// even though both report TERM_PROGRAM=vscode. The git askpass helper the
    /// editor injects lives inside its own .app, which is the fallback for an
    /// editor started some other way.
    static func editorApp(environment env: [String: String]) -> String? {
        if let id = env["__CFBundleIdentifier"], isSafeBundleID(id) { return id }
        for key in ["VSCODE_GIT_ASKPASS_NODE", "VSCODE_GIT_ASKPASS_MAIN"] {
            guard let path = env[key], let end = path.range(of: ".app/") else { continue }
            let app = String(path[..<end.lowerBound]) + ".app"
            if app.hasPrefix("/"), !app.contains("|") { return app }
        }
        return nil
    }

    static func isSafeBundleID(_ id: String) -> Bool {
        !id.isEmpty && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }
    }

    /// The two halves of a "vscode" handle: the app, then the session's
    /// directory. Split at the first bar, since a directory may contain one
    /// and neither a bundle id nor an accepted app path can.
    public static func editorTarget(handle: String) -> (app: String, cwd: String)? {
        guard let bar = handle.firstIndex(of: "|") else { return nil }
        let app = String(handle[..<bar])
        let cwd = String(handle[handle.index(after: bar)...])
        guard !app.isEmpty, cwd.hasPrefix("/") else { return nil }
        return (app, cwd)
    }

    /// The folder to ask the editor for, so it raises the window that already
    /// has it open rather than opening a second one.
    ///
    /// The session's own directory is often a subfolder of what the window
    /// has open, and asking for a subfolder opens a NEW window. So: the
    /// deepest workspace folder Claude Code's IDE lock files list that
    /// contains the directory, else the enclosing git repository, else the
    /// directory itself.
    ///
    /// - Parameters:
    ///   - workspaces: every `workspaceFolders` entry from ~/.claude/ide/*.lock.
    ///   - isRepoRoot: whether a directory holds a `.git`, file or folder.
    public static func editorFolder(cwd: String, workspaces: [String],
                                    isRepoRoot: (String) -> Bool) -> String {
        let dir = trimmed(cwd)
        let best = workspaces.map(trimmed)
            .filter { dir == $0 || dir.hasPrefix($0 == "/" ? $0 : $0 + "/") }
            .max { $0.count < $1.count }
        if let best { return best }
        var probe = dir
        while probe.count > 1 {
            if isRepoRoot(probe) { return probe }
            probe = (probe as NSString).deletingLastPathComponent
        }
        return dir
    }

    private static func trimmed(_ path: String) -> String {
        path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
    }

    /// The `workspaceFolders` a lock file lists, or none if it is not one.
    public static func lockWorkspaces(_ data: Data) -> [String] {
        guard
            let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let folders = root["workspaceFolders"] as? [String]
        else { return [] }
        return folders.filter { $0.hasPrefix("/") }
    }

    /// ITERM_SESSION_ID looks like `w0t1p0:0F0C1A5B-…`. The `w`/`t`/`p` prefix is
    /// the tab's position at the moment the shell started and goes stale the
    /// instant tabs are reordered; the uuid after the colon does not. Returns the
    /// input unchanged when there is no colon, so a future format that drops the
    /// prefix keeps working.
    public static func iTermUUID(from sessionID: String) -> String {
        guard let colon = sessionID.firstIndex(of: ":") else { return sessionID }
        return String(sessionID[sessionID.index(after: colon)...])
    }

    /// Presses one key in the iTerm2 session whose id contains `uuid`: the key's lone byte
    /// (`BoardPrompt.Key`), with no newline. Esc mid-turn interrupts the turn; Return on a plan
    /// dialog picks its highlighted option. `uuid` must pass `isSafeITermUUID`.
    public static func iTermKeyScript(uuid: String, key: BoardPrompt.Key) -> String {
        """
        tell application "iTerm2"
          repeat with w in windows
            repeat with t in tabs of w
              repeat with s in sessions of t
                if (id of s as text) contains "\(uuid)" then
                  tell s to write text (character id \(key.rawValue)) newline no
                  return "ok"
                end if
              end repeat
            end repeat
          end repeat
        end tell
        return "notfound"
        """
    }

    /// Types `text` into the iTerm2 session whose id contains `uuid` and then presses Return,
    /// as two writes a moment apart: in one write Claude Code takes the text and the Return as a
    /// single paste, and the Return becomes a newline in its input instead of submitting it.
    /// The text also goes in as a bracketed paste, so even a Return that arrives early is a key
    /// of its own. The pause grows with the text (`BoardSend.returnDelay`).
    /// `uuid` must pass `isSafeITermUUID`; `text` should have been through `BoardSend.typeable`.
    public static func iTermTypeScript(uuid: String, text: String) -> String {
        let paste = BoardSend.bracketedPaste(literal: IdleTab.appleScriptLiteral(text))
        return BoardSend.typingScript("""
        tell application "iTerm2"
          repeat with w in windows
            repeat with t in tabs of w
              repeat with s in sessions of t
                if (id of s as text) contains "\(uuid)" then
                  \(BoardSend.scriptTypes)
                  tell s to write text (\(paste)) newline no
                  delay \(BoardSend.returnDelayLiteral(characters: text.count))
                  tell s to write text (character id 13) newline no
                  return "ok"
                end if
              end repeat
            end repeat
          end repeat
        end tell
        """)
    }

    /// Did `orca terminal switch --json` actually switch anything?
    ///
    /// The CLI exits 0 even when the handle is stale — a closed tab comes back as
    /// `{"ok": false, "error": {"code": "terminal_handle_stale"}}` with status 0.
    /// Trusting the exit status alone would raise Orca to the foreground on some
    /// unrelated tab, which reads as the jump going to the wrong place.
    public static func orcaSwitchSucceeded(_ stdout: String) -> Bool {
        guard
            let data = stdout.data(using: .utf8),
            let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return root["ok"] as? Bool == true
    }

    /// The message of an Orca CLI `--json` error (`{"ok": false, "error": {"message": …}}`), on
    /// one line and cut to 200 characters; nil when the output is no such answer.
    public static func orcaErrorMessage(_ stdout: String) -> String? {
        guard let data = stdout.data(using: .utf8),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              root["ok"] as? Bool != true,
              let msg = (root["error"] as? [String: Any])?["message"] as? String else { return nil }
        let line = msg.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        return line.isEmpty ? nil : String(line.prefix(200))
    }

    /// Is this safe to interpolate into an AppleScript string literal?
    ///
    /// This is the one genuinely dangerous input in the feature: the value comes
    /// from an environment variable, is written to a file by one process, and is
    /// read back by another that pastes it into a script it then executes. A
    /// quote or a newline in it would end the literal and let the rest run as
    /// code. Allowing only hex digits and dashes — the shape of every uuid iTerm2
    /// has ever issued — makes that impossible rather than merely unlikely.
    public static func isSafeITermUUID(_ uuid: String) -> Bool {
        !uuid.isEmpty && uuid.allSatisfy { $0.isHexDigit || $0 == "-" }
    }
}
