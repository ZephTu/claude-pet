import Foundation

/// The pure parts of typing a board message into a session's terminal (BoardBridge.send).
public enum BoardSend {
    /// The message as it is typed: one line, with nothing that a terminal would act on.
    ///
    /// Lines are joined with spaces (a newline would submit early). Every other C0 control
    /// character except tab, and DEL, is removed: typed into the tab, ESC would start an escape
    /// sequence — even end the bracketed paste the text is wrapped in — and ^C, ^D, ^U… would
    /// act as keys in Claude Code's input.
    public static func typeable(_ text: String) -> String {
        let flat = text.components(separatedBy: .newlines).joined(separator: " ")
        return String(String.UnicodeScalarView(flat.unicodeScalars.filter { s in
            s == "\t" || (s.value >= 0x20 && s.value != 0x7F)
        }))
    }

    /// The message as typed inside a bracketed paste, its lines kept: there a line break is part
    /// of the pasted text, not the Return that submits — as when the user pastes several lines.
    /// Each line is `typeable` with tabs made spaces (typed as a key, a tab asks Claude Code to
    /// complete) and trailing spaces gone; runs of blank lines become one, and blank lines at
    /// either end go. Line breaks are CR, what a terminal sends for a pasted line break.
    public static func pasteable(_ text: String) -> String {
        var lines: [String] = []
        for raw in text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: .newlines) {
            var line = typeable(raw).replacingOccurrences(of: "\t", with: " ")
            while line.hasSuffix(" ") { line.removeLast() }
            if line.isEmpty && (lines.last?.isEmpty ?? true) { continue }
            lines.append(line)
        }
        while lines.last?.isEmpty == true { lines.removeLast() }
        return lines.joined(separator: "\r")
    }

    /// The shell line the board types into a terminal tab to run `command` in `dir` (with
    /// `HQ_ROOT` passed on when the board has one). Every word is single-quoted and stripped of
    /// what a terminal or the shell's line editor would act on while it is typed: newlines, tabs
    /// (completion) and every other C0 control character and DEL become a space — a ^U or ^C in a
    /// task title, a todo or a prompt would otherwise cut the line short and start a new one. The
    /// shell exits after the command, so the tab closes with the session (`exit 0`, and `;` so a
    /// failed `cd` doesn't leave it either).
    /// `promptFile`: a file whose text is the command's last word — a message of any length, its
    /// line breaks kept, that never passes through the terminal as typed keys.
    public static func shellLine(dir: String, command: [String], hqRoot: String? = nil, promptFile: String? = nil) -> String {
        var line = "cd \(shellQuote(dir)) && "
        if let hqRoot { line += "HQ_ROOT=\(shellQuote(hqRoot)) " }
        let prompt = promptFile.map { " \"$(cat \(shellQuote($0)))\"" } ?? ""
        return line + command.map(shellQuote).joined(separator: " ") + prompt + "; exit 0"
    }

    /// One word of a typed shell line: control characters made spaces, then single-quoted.
    public static func shellQuote(_ word: String) -> String {
        let clean = String(String.UnicodeScalarView(word.unicodeScalars.map { s in
            s.value < 0x20 || s.value == 0x7F ? " " : s
        }))
        return "'" + clean.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    /// An AppleScript that types into a tab, made to say how far it got when it fails: `body` runs
    /// `scriptTypes` just before it types. It answers "ok", "notfound", "failed …" (nothing was typed)
    /// or "maybe …" (the text may be in).
    public static func typingScript(_ body: String) -> String {
        """
        set hqTyping to false
        try
        \(body)
        on error m number n
          if hqTyping then return "maybe (" & n & ") " & m
          return "failed (" & n & ") " & m
        end try
        return "notfound"
        """
    }
    public static let scriptTypes = "set hqTyping to true"

    public static func scriptTyped(status: Int32, out: String) -> Bool {
        status == 0 && out.trimmingCharacters(in: .whitespacesAndNewlines) == "ok"
    }

    /// Whether a `typingScript` that didn't answer "ok" may have typed all the same. One that said
    /// nothing was cut off, unless osascript complained: then it never compiled.
    public static func scriptMayHaveTyped(out: String, err: String) -> Bool {
        let out = out.trimmingCharacters(in: .whitespacesAndNewlines)
        return out.isEmpty ? err.isEmpty : out.hasPrefix("maybe")
    }

    /// Whether an `orca terminal send --json` that failed may have typed all the same: not when Orca
    /// says it refused. (Orca offers a --retry-request with every failure, a refusal too, so that says
    /// nothing.) Anything it doesn't say outright may be in.
    public static func orcaMayHaveTyped(out: String, err: String = "") -> Bool {
        let root = [out, err].lazy.compactMap { s in
            s.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        }.first
        guard let root else { return true }
        if root["ok"] as? Bool == true {
            let sent = (root["result"] as? [String: Any])?["send"] as? [String: Any]
            return sent?["accepted"] as? Bool != false
        }
        guard let error = root["error"] as? [String: Any] else { return true }
        if (error["data"] as? [String: Any])?["deliveryOutcome"] as? String == "unknown" { return true }
        if (error["message"] as? String)?.lowercased().contains("no input was sent") == true { return false }
        return !orcaRefusals.contains(error["code"] as? String ?? "")
    }
    private static let orcaRefusals: Set<String> = [
        "agent_prompt_blocked", "terminal_handle_stale", "terminal_not_writable", "terminal_exited", "terminal_gone",
        "no_active_terminal", "selector_not_found", "selector_ambiguous", "invalid_argument", "denied_by_plugin",
    ]

    /// Orca's `terminal send --json` receipt for an agent prompt lists the stages it has seen:
    /// `input_accepted`, then `turn_started`. True when there is such a receipt and it stops short
    /// of a turn (typed, but not shown to have gone in — `--wait-submit` timing out still exits
    /// 0). False for anything else: an older Orca without receipts, or output that isn't JSON.
    public static func orcaTurnUnproven(_ output: String) -> Bool {
        guard let data = output.data(using: .utf8), let root = try? JSONSerialization.jsonObject(with: data) else { return false }
        func receipt(_ v: Any) -> [String: Any]? {
            if let d = v as? [String: Any] {
                if d["stages"] is [String] { return d }
                for x in d.values { if let r = receipt(x) { return r } }
            } else if let a = v as? [Any] {
                for x in a { if let r = receipt(x) { return r } }
            }
            return nil
        }
        guard let r = receipt(root), let stages = r["stages"] as? [String] else { return false }
        if let provider = r["provider"] as? String, provider == "old-host" || provider == "unsupported" { return false }
        return !stages.contains("turn_started")
    }

    /// Does typing this text start a turn the board can watch for? A slash command runs inside
    /// Claude Code and a `!` line runs in its shell mode; neither submits a prompt, so the
    /// pet's `lastPromptAt` would never move and waiting for it would only report a false error.
    public static func startsTurn(_ text: String) -> Bool {
        !(text.hasPrefix("/") || text.hasPrefix("!"))
    }

    /// May the board press Return again for a message that was typed in but started no turn? Only in a
    /// session between turns: on a prompt the Return would answer it, and mid-turn the message is in
    /// Claude Code's queue. Claude Code's own status says which; the pet's record can say idle in a turn
    /// (after a Stop hook sent the reply back) and busy after an Esc, so it decides only when there is
    /// no status. Not while the user types in a terminal: it would send what they have half written.
    public static func mayPressAgain(state: SessionActivity?, claudeStatus: String?, typing: Bool) -> Bool {
        !typing && state != .waiting && (claudeStatus.map { $0 == "idle" } ?? (state != .busy))
    }

    /// Is the session in a turn, so that a message typed into it waits in its queue? After an Esc the
    /// pet's record stays busy; Claude Code's own "idle" is believed over it.
    public static func inTurn(state: SessionActivity?, claudeStatus: String?) -> Bool {
        claudeStatus != "idle" && (state == .busy || claudeStatus == "busy")
    }

    /// How long a typed message gets to start its turn before Return is pressed again, in seconds. Well
    /// past the time Claude Code needs to take the paste in (longer for a long text and for images it
    /// reads from disk): a second Return before that is what leaves a message unsent.
    public static func submitWait(_ text: String) -> Double {
        let low = text.lowercased()
        let images = [".png", ".jpg", ".jpeg", ".gif", ".webp"].reduce(0) { $0 + low.components(separatedBy: $1).count - 1 }
        return min(12, 5 + Double(text.count) / 2_000 + Double(images))
    }

    /// How long iTerm2 waits between the text and its Return: long enough for Claude Code to
    /// have taken the whole text in, so the Return is a key of its own. 0.3 s, plus about 1 s
    /// per 20,000 characters, at most 1.5 s.
    public static func returnDelay(characters: Int) -> Double {
        min(1.5, 0.3 + Double(max(0, characters)) / 20_000)
    }

    /// `returnDelay` as an AppleScript number (always with a dot, whatever the locale).
    public static func returnDelayLiteral(characters: Int) -> String {
        String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), returnDelay(characters: characters))
    }

    /// The AppleScript expression for `literal` (already passed through
    /// `IdleTab.appleScriptLiteral`) wrapped in bracketed-paste markers, ESC[200~ … ESC[201~.
    /// Claude Code then takes the text as one paste, and the key after the end marker as a key —
    /// a Return there submits instead of becoming a newline in the input. ESC is built with
    /// `character id 27` outside the literal, so neither the literal's escaping nor `typeable`
    /// (which runs on the user's text before this) can remove the markers.
    public static func bracketedPaste(literal: String) -> String {
        #"(character id 27) & "[200~" & "\#(literal)" & (character id 27) & "[201~""#
    }

    /// Must the board refuse to type into a session in this state? A session waiting on a
    /// permission prompt or a question menu takes typed keys as the answer: the Return would
    /// pick the highlighted option ("Yes") for something the user has not seen.
    public static func refuses(state: SessionActivity?) -> Bool {
        state == .waiting
    }

    /// Would a message to this session be tried now? `typable`: it is in a terminal the pet types into;
    /// any other takes one only between turns. `typing`: the user is typing in a terminal.
    public static func takesText(state: SessionActivity?, typable: Bool, typing: Bool) -> Bool {
        !refuses(state: state) && !(typable ? typing : state == .busy)
    }

    /// May the board press Esc in this session's terminal? Only mid-turn: there Esc interrupts
    /// the turn (on a prompt it declines it, as in the terminal). Between turns it would do
    /// nothing useful, and a second one opens Claude Code's rewind menu, out of the board's sight.
    /// `claudeStatus` is Claude Code's own status for the session (`ClaudeSessionStatus`), which
    /// turns "idle" the moment a turn ends — an Esc included — while the pet's record stays
    /// "busy" until it notices. Nil when it can't be read: the pet's state decides alone, and
    /// `quiet` (StateAggregator.isQuiet — no Stop hook comes after an Esc) rules out a turn that
    /// already ended. Not `waiting`: an Esc there would decline a prompt the user never saw.
    public static func mayInterrupt(state: SessionActivity?, claudeStatus: String? = nil, quiet: Bool = false) -> Bool {
        state == .busy && !quiet && claudeStatus != "idle"
    }

    /// Slash commands that open a menu in the terminal when given no argument. Typed from the
    /// board, the session would sit in that menu where the board can't see it, so the board
    /// sends them only with an argument (`/model opus`, which switches without a menu).
    public static let menuWithoutArgument: Set<String> = ["/model"]

    /// Would typing this open a terminal menu the board can't answer?
    public static func opensMenu(_ text: String) -> Bool {
        menuWithoutArgument.contains(text.trimmingCharacters(in: .whitespaces).lowercased())
    }
}
