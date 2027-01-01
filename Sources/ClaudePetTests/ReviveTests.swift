import ClaudePetCore
import Foundation

/// Sessions a network failure stopped: telling one from its transcript, and which to start again when.
enum ReviveTests {
    static func run(_ t: Harness) {
        print("\n-- revive (sessions the network cut off)")

        func error(_ text: String) -> String {
            #"{"type":"assistant","isApiErrorMessage":true,"message":{"content":[{"type":"text","text":"\#(text)"}]}}"#
        }
        func stop(_ lines: String...) -> Revive.Stop? { Revive.stop(transcriptTail: Data(lines.joined(separator: "\n").utf8)) }
        let blocked = "API Error: Request blocked before it reached Anthropic's API (HTTP 403)"
        t.check("a blocked request is the network's, and says so",
                stop(error(blocked))?.network == true && stop(error(blocked))?.refused == true)
        t.check("no DNS, a lost connection and a reply that broke off are the network's",
                ["API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
                 "API Error: Connection lost mid-response. The response above may be incomplete.",
                 "API Error: The response stopped arriving. The response above may be incomplete."].allSatisfy {
                    stop(error($0))?.network == true && stop(error($0))?.refused == false })
        t.check("an expired login, a usage limit and a bad request are the user's",
                ["Login expired · Please run /login", "You've hit your limit · resets 3pm",
                 "API Error: 400 messages: text content blocks must be non-empty"].allSatisfy { stop(error($0))?.network == false })
        t.check("what is written after the error and is no message doesn't count",
                stop(error(blocked), #"{"type":"system","subtype":"away_summary"}"#, #"{"type":"last-prompt"}"#, "")?.network == true)
        t.check("a prompt or a reply after the error: it went on",
                stop(error(blocked), #"{"type":"user","message":{"content":"go on"}}"#) == nil
                && stop(error(blocked), #"{"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}"#) == nil)
        t.check("a subagent's error is not the session's",
                stop(#"{"type":"assistant","message":{"content":"ok"}}"#,
                     #"{"type":"assistant","isSidechain":true,"isApiErrorMessage":true,"message":{"content":"ENOTFOUND"}}"#) == nil)
        t.check("a first line cut short, and an empty file", stop(#"ge":{"content":"x"}}"#, error(blocked))?.network == true && stop("") == nil)

        let ours = Data(#"{"type":"error","error":{"type":"authentication_error","message":"x-api-key header is required"}}"#.utf8)
        t.check("the API asking for a login: it can be reached", Revive.reached(status: 401, body: ours))
        t.check("a 403, a portal's page and another's 401 are not it",
                !Revive.reached(status: 403, body: ours) && !Revive.reached(status: 200, body: Data("<html>".utf8))
                && !Revive.reached(status: 401, body: Data("<html>".utf8)))

        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func ago(_ s: TimeInterval) -> Date { now.addingTimeInterval(-s) }
        let a = Revive.Row(id: "a", stoppedAt: ago(600)), b = Revive.Row(id: "b", stoppedAt: ago(300))
        func step(_ rows: [Revive.Row], worked: Date? = nil, trial: Date? = nil) -> Revive.Step {
            Revive.step(rows: rows, worked: worked, trial: trial, now: now)
        }
        t.check("nothing stopped: nothing to do", step([]) == .wait)
        t.check("ask first, and the latest one goes first", step([a, b]) == .probe(["b", "a"]))
        t.check("one is out trying: wait for it", step([a], trial: ago(60)) == .wait)
        t.check("it never answered: ask again", step([a], trial: ago(700)) == .probe(["a"]))
        t.check("one got through since they stopped: the rest go", step([a, b], worked: ago(10)) == .send(["b", "a"]))
        t.check("only those stopped before it got through", step([a, b], worked: ago(400)) == .send(["a"]))
        t.check("just tried: not again yet",
                step([Revive.Row(id: "a", stoppedAt: ago(20), tries: 1, lastTry: ago(60))]) == .wait)
        t.check("tried once, a while ago: once more",
                step([Revive.Row(id: "a", stoppedAt: ago(350), tries: 1, lastTry: ago(360))]) == .probe(["a"]))
        t.check("twice without an answer: left to the user",
                step([Revive.Row(id: "a", stoppedAt: ago(900), tries: 2, lastTry: ago(1000))]) == .wait)
        t.check("more than a day ago: left alone", step([Revive.Row(id: "a", stoppedAt: ago(90_000))]) == .wait)
        t.check("looks often at first, then less", Revive.pause(since: ago(60), now: now) == 60 && Revive.pause(since: ago(7200), now: now) == 300)
    }
}
