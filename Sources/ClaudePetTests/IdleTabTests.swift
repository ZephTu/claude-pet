import ClaudePetCore
import Foundation

/// Resume reuses a tab only when it is surely idle: same title, at a shell prompt, nobody in it.
enum IdleTabTests {
    static func run(_ t: Harness) {
        print("\n-- idle tabs (Resume reuses one instead of opening another)")

        t.check("a zsh prompt is a shell prompt", IdleTab.atShellPrompt("Last login: Sat\nzhefu@mac smart-agent % "))
        t.check("a bash prompt is a shell prompt", IdleTab.atShellPrompt("bash-5.2$ \n\n"))
        t.check("a themed prompt is a shell prompt", IdleTab.atShellPrompt("~/code on main ❯"))
        t.check("Claude Code's context bar is not", !IdleTab.atShellPrompt("  Context ▓▓░░░ 12%"))
        t.check("Claude Code's box is not", !IdleTab.atShellPrompt("╰──────────────────╯"))
        t.check("program output is not", !IdleTab.atShellPrompt("Compiling ClaudePet\nBuilding..."))
        t.check("an empty screen is not", !IdleTab.atShellPrompt("\n  \n"))
        t.check("a progress bar ending in % is not", !IdleTab.atShellPrompt("######## 100.0%"))
        t.check("a download percentage is not", !IdleTab.atShellPrompt("Downloading 42%"))
        t.check("a psql prompt is not", !IdleTab.atShellPrompt("postgres=#") && !IdleTab.atShellPrompt("postgres-#"))
        t.check("a root prompt still is", IdleTab.atShellPrompt("root@box:~# "))
        t.check("a macOS bash prompt still is", IdleTab.atShellPrompt("Mac:~ zhefu$ "))
        #if os(Windows)
        t.check("a PowerShell prompt is a shell prompt", IdleTab.atShellPrompt("Windows PowerShell\nPS D:\\DailyWork\\claude-pet> "))
        t.check("a cmd prompt is a shell prompt", IdleTab.atShellPrompt("D:\\DailyWork\\claude-pet>"))
        t.check("a Git Bash prompt is a shell prompt", IdleTab.atShellPrompt("me@pc MINGW64 /d/work (main)\n$"))
        t.check("a REPL's > is not", !IdleTab.atShellPrompt("> ") && !IdleTab.atShellPrompt(">>>")
                && !IdleTab.atShellPrompt("Welcome to Node.js\n>"))
        t.check("a PowerShell continuation prompt is not", !IdleTab.atShellPrompt(">> "))
        t.check("output with a redirect in it is not", !IdleTab.atShellPrompt("D:\\x> echo hi > out.txt"))
        let ended = "Press Ctrl-C again to exit\nResume this session with:\nclaude --resume 3e9620af-89f1-4790-a999-6e3f55ae29c6\nPS D:\\work>"
        t.check("a tab a session ended in is found by its resume hint",
                IdleTab.endedHere(session: "3e9620af-89f1-4790-a999-6e3f55ae29c6", preview: ended))
        t.check("not for another session", !IdleTab.endedHere(session: "11111111-89f1-4790-a999-6e3f55ae29c6", preview: ended))
        t.check("not once something else ran there",
                !IdleTab.endedHere(session: "3e9620af-89f1-4790-a999-6e3f55ae29c6", preview: ended + " dir\nfoo\nbar\nbaz\nPS D:\\work>"))
        t.check("not while a program runs", !IdleTab.endedHere(session: "3e9620af-89f1-4790-a999-6e3f55ae29c6",
                                                               preview: ended + " python\n>>>"))
        #endif

        let idle: [String: Any] = ["handle": "term_a", "title": "T-071 claude-pet", "connected": true,
                                   "writable": true, "orphaned": false, "preview": "x % "]
        t.check("an idle Orca tab with the session's title is reused",
                IdleTab.orca(terminals: [idle], title: "T-071 claude-pet", occupied: []) == "term_a")
        t.check("a differently titled Orca tab is not",
                IdleTab.orca(terminals: [idle], title: "T-072 other", occupied: []) == nil)
        t.check("an Orca tab a live session is recorded in is not",
                IdleTab.orca(terminals: [idle], title: "T-071 claude-pet", occupied: ["term_a"]) == nil)
        var gone = idle; gone["orphaned"] = true
        var off = idle; off["connected"] = false
        var busy = idle; busy["preview"] = "Context ▓▓░ 40%"
        t.check("an orphaned, disconnected or busy Orca tab is not",
                IdleTab.orca(terminals: [gone, off, busy], title: "T-071 claude-pet", occupied: []) == nil)
        var agent = idle; agent["agentIdentity"] = "claude"
        t.check("an Orca tab Orca says has an agent in it is not",
                IdleTab.orca(terminals: [agent], title: "T-071 claude-pet", occupied: []) == nil)
        var noAgent = idle; noAgent["agentIdentity"] = NSNull()
        t.check("an Orca tab with a null agentIdentity is still idle",
                IdleTab.orca(terminals: [noAgent], title: "T-071 claude-pet", occupied: []) == "term_a")
        var other = idle; other["handle"] = "term_b"
        t.check("the first usable Orca tab wins",
                IdleTab.orca(terminals: [busy, other], title: "T-071 claude-pet", occupied: []) == "term_b")

        let listing = """
        /dev/ttys001\tT-071 claude-pet\ttrue\tlogin,-zsh,claude
        /dev/ttys002\tT-071 claude-pet\tfalse\tlogin,-zsh
        /dev/ttys003\tT-072 other\tfalse\tlogin,-zsh
        """
        t.check("an idle Terminal.app tab with the title is reused, a busy one skipped",
                IdleTab.terminalApp(listing: listing, title: "T-071 claude-pet", occupied: []) == "/dev/ttys002")
        t.check("a Terminal.app tab a live session is recorded in is not",
                IdleTab.terminalApp(listing: listing, title: "T-071 claude-pet", occupied: ["/dev/ttys002"]) == nil)
        t.check("a tab running something other than a shell is not",
                IdleTab.terminalApp(listing: "/dev/ttys004\tT\tfalse\tlogin,-zsh,vim", title: "T", occupied: []) == nil)
        t.check("a short row is ignored",
                IdleTab.terminalApp(listing: "/dev/ttys004\tT", title: "T", occupied: []) == nil)

        t.check("AppleScript literals escape quotes and backslashes",
                IdleTab.appleScriptLiteral(#"a "b" \c"#) == #"a \"b\" \\c"#)
        t.check("AppleScript literals cannot break a line",
                !IdleTab.appleScriptLiteral("a\nb\rc").contains(where: { $0 == "\n" || $0 == "\r" }))
        let typed = IdleTab.terminalTypeScript(tty: "/dev/ttys002", text: "say \"hi\"")
        let marked = #"(character id 27) & "[200~" & "say \"hi\"" & (character id 27) & "[201~""#
        t.check("Terminal: the tab is found by tty", typed.contains(#"if tty of t is "/dev/ttys002""#))
        t.check("Terminal: the text goes in as a bracketed paste; the only Return is the one do script adds",
                typed.contains("do script (\(marked)) in t") && !typed.contains("& return") && !typed.contains("character id 13"))
        let lone = IdleTab.terminalReturnScript(tty: "/dev/ttys002")
        t.check("Terminal: a lone Return is an empty do script in the same tab",
                lone.contains(#"if tty of t is "/dev/ttys002""#) && lone.contains(#"do script "" in t"#))
        func again(_ state: SessionActivity?, _ status: String?, typing: Bool = false) -> Bool {
            BoardSend.mayPressAgain(state: state, claudeStatus: status, typing: typing)
        }
        t.check("Return is pressed again between turns, by Claude Code's own status when there is one",
                again(.idle, "idle") && again(.busy, "idle") && again(.idle, nil) && again(nil, nil))
        t.check("Return is not pressed again mid-turn, on a prompt or while the user types",
                !again(.idle, "busy") && !again(.idle, "waiting") && !again(.idle, "shell") && !again(.busy, nil)
                    && !again(.waiting, "idle") && !again(.waiting, nil) && !again(.idle, "idle", typing: true))
        t.check("in a turn: busy, unless Claude Code says idle (after an Esc)",
                BoardSend.inTurn(state: .busy, claudeStatus: nil) && BoardSend.inTurn(state: .idle, claudeStatus: "busy")
                    && !BoardSend.inTurn(state: .busy, claudeStatus: "idle") && !BoardSend.inTurn(state: .idle, claudeStatus: nil))
        t.check("the wait before a second Return: 5 s, more for images and long texts, at most 12 s",
                BoardSend.submitWait("hi") < 5.01 && BoardSend.submitWait("/a/x.PNG /a/y.jpg") > 7
                    && BoardSend.submitWait(String(repeating: "x", count: 50_000)) == 12)
        t.check("Terminal: the paste markers are built outside the quoted literal",
                !typed.contains("\u{1B}") && typed.components(separatedBy: "character id 27").count == 3)
        let it = TerminalTarget.iTermTypeScript(uuid: "ABCD-1234", text: "say \"hi\" there")
        t.check("iTerm2: the text goes in as a bracketed paste, quoted, without a newline",
                it.contains(#"write text ((character id 27) & "[200~" & "say \"hi\" there" & (character id 27) & "[201~") newline no"#))
        t.check("iTerm2: Return goes in as its own write, a moment later, so it is not part of a paste",
                it.contains("delay 0.30") && it.contains("write text (character id 13) newline no")
                    && it.range(of: "[201~")!.lowerBound < it.range(of: "delay 0.30")!.lowerBound
                    && it.range(of: "delay 0.30")!.lowerBound < it.range(of: "character id 13")!.lowerBound)
        t.check("iTerm2: the session is found by its uuid", it.contains(#"contains "ABCD-1234""#))
        t.check("iTerm2: a long text waits longer before its Return",
                TerminalTarget.iTermTypeScript(uuid: "A", text: String(repeating: "x", count: 10_000)).contains("delay 0.80"))

        // What the board types: one line, nothing a terminal would act on.
        t.check("typeable: lines are joined with spaces", BoardSend.typeable("a\nb\r\nc") == "a b  c")
        t.check("typeable: ESC, ^C, ^D, NUL, BEL and DEL are removed",
                BoardSend.typeable("a\u{1B}[201~b\u{03}\u{04}\u{00}\u{07}c\u{7F}d") == "a[201~bcd")
        t.check("typeable: a tab is kept", BoardSend.typeable("a\tb") == "a\tb")
        // What Windows types inside its bracketed paste: the lines kept, as CR.
        t.check("pasteable: lines kept as CR, CRLF is one break",
                BoardSend.pasteable("[HQ board] Answers:\n- a\r\n- b") == "[HQ board] Answers:\r- a\r- b")
        t.check("pasteable: runs of blank lines are one; blank ends and trailing spaces go",
                BoardSend.pasteable("\n\na  \n\n\n\nAlso:\nb\n\n") == "a\r\rAlso:\rb")
        t.check("pasteable: ESC and ^C removed, a tab made a space",
                BoardSend.pasteable("x\u{1B}[201~\u{03}\ty") == "x[201~ y")
        // What launch and Resume type into a tab: no key a terminal or the shell's editor acts on.
        let shellTyped = BoardSend.shellLine(dir: "/tmp/a b", command: ["/bin/claude", "--name", "T-1 x\u{15}rm -rf ~\u{03}",
                                                                  "fix it\nnow\tplease\u{1B}[201~\u{7F}'q'"])
        t.check("shellLine: no control character is left in any word",
                !shellTyped.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7F })
        t.check("shellLine: control characters become spaces, quotes stay quoted",
                shellTyped == #"cd '/tmp/a b' && '/bin/claude' '--name' 'T-1 x rm -rf ~ ' 'fix it now please [201~ '\''q'\'''; exit 0"#)
        t.check("shellLine: a prompt file is read by the shell as the last word",
                BoardSend.shellLine(dir: "/d", command: ["c"], promptFile: "/p/it's.txt") == "cd '/d' && 'c' \"$(cat '/p/it'\\''s.txt')\"; exit 0")
        t.check("shellLine: HQ_ROOT is passed on, cleaned the same way",
                BoardSend.shellLine(dir: "/d", command: ["c"], hqRoot: "/r\u{15}") == "cd '/d' && HQ_ROOT='/r ' 'c'; exit 0")
        t.check("a typing script says it types just before it does",
                typed.range(of: BoardSend.scriptTypes)!.lowerBound < typed.range(of: "do script")!.lowerBound
                    && it.range(of: BoardSend.scriptTypes)!.lowerBound < it.range(of: "write text")!.lowerBound)
        t.check("a typing script that failed before typing, found no tab or never compiled: not in",
                !BoardSend.scriptMayHaveTyped(out: "notfound\n", err: "")
                    && !BoardSend.scriptMayHaveTyped(out: "failed (-1743) Not authorized to send Apple events to Terminal.\n", err: "")
                    && !BoardSend.scriptMayHaveTyped(out: "", err: "12:13: syntax error: Expected end of line (-2741)"))
        t.check("a typing script that failed after it began to type, or was cut off: maybe in",
                BoardSend.scriptMayHaveTyped(out: "maybe (-1712) Terminal got an error: AppleEvent timed out.\n", err: "")
                    && BoardSend.scriptMayHaveTyped(out: "", err: ""))
        t.check("a typing script's error that has an ok in it is no ok",
                BoardSend.scriptTyped(status: 0, out: "ok\n") && !BoardSend.scriptTyped(status: 0, out: "failed (-1728) looking for window 1"))
        // As Orca 1.4 words them: a refusal offers a --retry-request too.
        let retry = "Terminal prompt request ID: r1. Re-issue the exact command with --retry-request r1 --wait-submit <seconds>; do not retry it without that ID."
        t.check("orca send that failed: not in when Orca refused it",
                ["agent_prompt_blocked", "terminal_handle_stale", "terminal_not_writable"].allSatisfy {
                    !BoardSend.orcaMayHaveTyped(out: "{\"ok\":false,\"error\":{\"code\":\"\($0)\",\"message\":\"\($0) \(retry)\"}}") }
                    && !BoardSend.orcaMayHaveTyped(out: #"{"ok":true,"result":{"send":{"accepted":false}}}"#)
                    && !BoardSend.orcaMayHaveTyped(out: "", err: #"{"ok":false,"error":{"code":"runtime_unavailable","message":"Orca could not verify prompt-delivery support, so no input was sent."}}"#))
        t.check("orca send that failed: maybe in when Orca can't say",
                BoardSend.orcaMayHaveTyped(out: "{\"ok\":false,\"error\":{\"code\":\"runtime_unavailable\",\"message\":\"\(retry)\"}}")
                    && BoardSend.orcaMayHaveTyped(out: #"{"ok":false,"error":{"code":"terminal_handle_stale","data":{"deliveryOutcome":"unknown"}}}"#)
                    && BoardSend.orcaMayHaveTyped(out: "") && BoardSend.orcaMayHaveTyped(out: "killed"))
        t.check("orca receipt: input accepted only is unproven",
                BoardSend.orcaTurnUnproven(#"{"ok":true,"result":{"send":{"prompt":{"requestId":"r1","stages":["input_accepted"],"provider":"claude"}}}}"#))
        t.check("orca receipt: a started turn is proven",
                !BoardSend.orcaTurnUnproven(#"{"result":{"send":{"prompt":{"stages":["input_accepted","turn_started"]}}}}"#))
        t.check("orca receipt: an old host has nothing to go on",
                !BoardSend.orcaTurnUnproven(#"{"result":{"send":{"prompt":{"stages":["input_accepted"],"provider":"old-host"}}}}"#))
        t.check("orca receipt: no receipt or no JSON is not unproven",
                !BoardSend.orcaTurnUnproven(#"{"ok":true}"#) && !BoardSend.orcaTurnUnproven("sent"))
        t.check("typeable: ordinary and non-ASCII text is untouched",
                BoardSend.typeable("Fix it — 改一下 \"now\" 🙂") == "Fix it — 改一下 \"now\" 🙂")
        t.check("typeable: a message of nothing but control characters is empty",
                BoardSend.typeable("\u{1B}\u{03}").isEmpty)
        t.check("an injected end marker cannot close the paste early",
                !TerminalTarget.iTermTypeScript(uuid: "A", text: BoardSend.typeable("x\u{1B}[201~\ry")).contains("\u{1B}"))
        t.check("a prompt starts a turn the board can watch for", BoardSend.startsTurn("fix the tests"))
        t.check("a slash command or a ! line does not",
                !BoardSend.startsTurn("/compact") && !BoardSend.startsTurn("!git status"))
        t.check("the Return delay is 0.3 s for a short message", BoardSend.returnDelay(characters: 40) < 0.31)
        t.check("the Return delay grows about 1 s per 20k characters",
                abs(BoardSend.returnDelay(characters: 20_000) - 1.3) < 0.001)
        t.check("the Return delay stops at 1.5 s", BoardSend.returnDelay(characters: 1_000_000) == 1.5)
        t.check("the Return delay is an AppleScript number", BoardSend.returnDelayLiteral(characters: 5_000) == "0.55")
        t.check("a session waiting on a prompt is not typed into",
                BoardSend.refuses(state: .waiting) && !BoardSend.refuses(state: .busy)
                    && !BoardSend.refuses(state: .idle) && !BoardSend.refuses(state: nil))
        t.check("a message that waits: not into a prompt, nor while the user types; one in no terminal, between turns",
                !BoardSend.takesText(state: .waiting, typable: true, typing: false)
                    && !BoardSend.takesText(state: .waiting, typable: false, typing: false)
                    && !BoardSend.takesText(state: .idle, typable: true, typing: true)
                    && BoardSend.takesText(state: .busy, typable: true, typing: false)
                    && !BoardSend.takesText(state: .busy, typable: false, typing: false)
                    && BoardSend.takesText(state: .idle, typable: false, typing: true))
        t.check("Esc goes only to a session mid-turn",
                BoardSend.mayInterrupt(state: .busy) && !BoardSend.mayInterrupt(state: .waiting)
                    && !BoardSend.mayInterrupt(state: .idle) && !BoardSend.mayInterrupt(state: nil)
                    && !BoardSend.mayInterrupt(state: .busy, quiet: true))
        t.check("…and not once Claude Code itself says the turn is over (a second Esc would open its rewind menu)",
                !BoardSend.mayInterrupt(state: .busy, claudeStatus: "idle")
                    && BoardSend.mayInterrupt(state: .busy, claudeStatus: "busy"))
        let escScript = TerminalTarget.iTermKeyScript(uuid: "ABCD-1234", key: .escape)
        t.check("iTerm2's Esc is one ESC byte with no newline, to the session named",
                escScript.contains("write text (character id 27) newline no") && escScript.contains("\"ABCD-1234\"")
                    && !escScript.contains("character id 13"))
        t.check("…and its Enter one CR byte",
                TerminalTarget.iTermKeyScript(uuid: "A", key: .enter).contains("write text (character id 13) newline no"))
        t.check("the keys are the ESC and CR bytes",
                BoardPrompt.Key.escape.text.unicodeScalars.map(\.value) == [27]
                    && BoardPrompt.Key.enter.text.unicodeScalars.map(\.value) == [13])
        t.check("a plan's feedback tells Claude to keep planning, with the user's words",
                BoardPrompt.planFeedback("  use sqlite \n").hasSuffix("Their feedback:\n\nuse sqlite")
                    && BoardPrompt.planFeedback("x").contains("call ExitPlanMode again"))
        let dotQ: [String: Any] = ["promptAsk": "a1", "askKind": "question"]
        t.check("an answer goes only to the prompt the dots still show, of the same kind",
                BoardPrompt.matches(dot: dotQ, ask: "a1", kind: "question")
                    && !BoardPrompt.matches(dot: dotQ, ask: "a2", kind: "question")
                    && !BoardPrompt.matches(dot: dotQ, ask: "a1", kind: "plan")
                    && !BoardPrompt.matches(dot: nil, ask: "a1", kind: "question")
                    && !BoardPrompt.matches(dot: ["askKind": "question"], ask: "", kind: "question"))
        func held(_ kind: String) -> SessionState? {
            SessionState.decode(from: Data("""
                {"sessionId":"s1","project":"x","tool":"","detail":"","state":"waiting","cwd":"/x","askId":"k1","askKind":"\(kind)",
                 "waitingOn":"Bash: ls","since":"2026-11-24T00:00:00Z","updatedAt":"2026-11-24T00:00:00Z"}
                """.utf8))
        }
        let permFields = held("").map(BoardPrompt.dotFields(of:)) ?? [:]
        let planFields = held("plan").map(BoardPrompt.dotFields(of:)) ?? [:]
        t.check("a held permission reaches the board as askId, for Allow / Deny",
                permFields["askId"] as? String == "k1" && permFields["approveText"] as? String == "Bash: ls"
                    && permFields["promptAsk"] == nil)
        t.check("a held plan or question never carries askId — Allow on a plan does nothing",
                planFields["askId"] == nil && planFields["approveText"] == nil
                    && planFields["promptAsk"] as? String == "k1" && planFields["askKind"] as? String == "plan"
                    && held("question").map(BoardPrompt.dotFields(of:))?["askId"] == nil)
        t.check("/model alone opens a menu; with a name it doesn't",
                BoardSend.opensMenu("/model") && BoardSend.opensMenu(" /Model ")
                    && !BoardSend.opensMenu("/model opus") && !BoardSend.opensMenu("/compact"))
        let run = IdleTab.terminalRunScript(tty: "/dev/ttys002", line: "cd '/x' && claude", focus: false)
        t.check("running a line without focus does not activate Terminal",
                run.contains("do script") && !run.contains("activate"))
        t.check("running a line with focus brings the tab forward",
                IdleTab.terminalRunScript(tty: "/dev/ttys002", line: "ls", focus: true).contains("set selected of t to true"))
    }
}
