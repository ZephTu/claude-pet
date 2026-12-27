import ClaudePetCore
import Foundation

/// Stop and background messages only act on a process that is surely the session, and only
/// interrupt a session that is surely between turns.
enum SessionControlTests {
    static func run(_ t: Harness) {
        print("\n-- session control (Stop, messages to background sessions)")
        let a = "11111111-1111-1111-1111-111111111111", b = "22222222-2222-2222-2222-222222222222"
        let fileB = Data(#"{"pid":42,"sessionId":"\#(b)","status":"idle"}"#.utf8)

        t.check("after /clear the process is the new session",
                SessionControl.processIsSession(b, sessionsFile: fileB, arguments: "claude --resume \(a)"))
        t.check("…and no longer the old one",
                !SessionControl.processIsSession(a, sessionsFile: fileB, arguments: "claude --resume \(a)"))
        t.check("a reused pid's file names its new owner, so the old record can't stop it",
                !SessionControl.processIsSession(a, sessionsFile: fileB, arguments: "claude"))
        t.check("without the file, a command line naming another session says no",
                !SessionControl.processIsSession(a, sessionsFile: nil, arguments: "claude --session-id \(b)"))
        t.check("without the file, a command line naming this session says yes",
                SessionControl.processIsSession(a, sessionsFile: nil, arguments: "claude --resume \(a)"))
        t.check("without the file or session flags, the pet's record decides",
                SessionControl.processIsSession(a, sessionsFile: nil, arguments: "claude"))
        t.check("an unreadable file is no file",
                SessionControl.processIsSession(a, sessionsFile: Data("{".utf8), arguments: nil))

        let out = #"[{"sessionId":"\#(a)","status":"Waiting"},{"sessionId":"\#(b)","status":"idle"}]"#
        t.check("a listed session's status is read (lowercased)",
                SessionControl.listing(exitStatus: 0, output: out, session: a) == .running(status: "waiting"))
        t.check("an unlisted session is absent",
                SessionControl.listing(exitStatus: 0, output: "[]", session: a) == .absent)
        t.check("a failed claude agents is unknown, not absent",
                SessionControl.listing(exitStatus: 1, output: "", session: a) == .unknown
                && SessionControl.listing(exitStatus: 0, output: "error: oops", session: a) == .unknown)
        t.check("only idle is between turns",
                SessionControl.betweenTurns("idle") && !SessionControl.betweenTurns("waiting")
                && !SessionControl.betweenTurns("busy") && !SessionControl.betweenTurns(""))

        func status(_ row: String) -> SessionControl.Listing {
            SessionControl.listing(exitStatus: 0, output: #"[{"sessionId":"\#(a)",\#(row)}]"#, session: a)
        }
        t.check("at rest between turns, with no process: idle",
                status(#""state":"blocked""#) == .running(status: "idle") && status(#""state":"done""#) == .running(status: "idle"))
        t.check("…not one whose process still runs, nor one at work",
                status(#""state":"blocked","pid":42"#) == .running(status: "blocked") && status(#""state":"working""#) == .running(status: "working"))
        t.check("a status goes before the state", status(#""status":"waiting","state":"blocked""#) == .running(status: "waiting"))
        t.check("a listed session's process",
                SessionControl.pid(output: #"[{"sessionId":"\#(a)","pid":42},{"sessionId":"\#(b)"}]"#, session: a) == 42
                && SessionControl.pid(output: #"[{"sessionId":"\#(b)"}]"#, session: b) == nil)

        let copy = "note: session 1111aaaa is already running in the background, so this started a copy as 2222bbbb. `claude attach 1111aaaa` opens the original.\nbackgrounded · 2222bbbb\n  claude stop 2222bbbb      stop this session"
        t.check("a copy made in place of the session is told by its own id", SessionControl.copied(output: copy, from: "1111aaaa") == "2222bbbb")
        t.check("…without the note too (flags were given)", SessionControl.copied(output: "backgrounded · 2222bbbb", from: "1111aaaa") == "2222bbbb")
        t.check("the session itself woken is no copy",
                SessionControl.copied(output: "note: woke session 1111aaaa with its saved options (--name).\nbackgrounded · 1111aaaa · a name", from: "1111aaaa") == nil
                && SessionControl.copied(output: "something else", from: "1111aaaa") == nil)

        let tasks = Data(#"{"\#(a)":{"task":"T-1"},"\#(b)":{"bound_at":"x"}}"#.utf8)
        let rows = SessionControl.agentRows(SessionControl.withTasks(#"[{"sessionId":"\#(a)","id":"x"},{"sessionId":"\#(b)"}]"#, bindings: tasks))
        t.check("each listed session comes with its task",
                rows.count == 2 && rows[0]["task"] as? String == "T-1" && rows[0]["id"] as? String == "x" && rows[1]["task"] == nil)
        t.check("no bindings, or no list: passed on as it is",
                SessionControl.withTasks("[]", bindings: tasks) == "[]" && SessionControl.withTasks("oops", bindings: nil) == "oops")
    }
}
