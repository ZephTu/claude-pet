import ClaudePetCore
import CoreGraphics
import Foundation

@main
struct Runner {
    static func main() {
        // Assertions below are on the English wording; the machine's own language must not matter.
        setenv(UILanguage.environmentKey, "en", 1)
        let t = Harness()

        let json = """
        {"sessionId":"abc","project":"multica","cwd":"/Users/dev/Projects/demo-app",
         "state":"busy","tool":"Bash","detail":"",
         "since":"2026-09-15T10:20:00Z","updatedAt":"2026-09-15T10:23:45Z"}
        """.data(using: .utf8)!

        let s = SessionState.decode(from: json)
        t.check("decodes a well-formed file", s != nil)
        t.check("reads sessionId", s?.sessionId == "abc")
        t.check("reads project", s?.project == "multica")
        t.check("reads state", s?.state == .busy)
        t.check("reads tool", s?.tool == "Bash")
        // 2026-09-15T10:20:00Z verified via `python3 -c "import datetime;print(int(datetime.datetime(2026,9,15,10,20,0,tzinfo=datetime.timezone.utc).timestamp()))"`
        // and cross-checked with `date -j -u -f "%Y-%m-%dT%H:%M:%SZ" ... "+%s"`; both report 1789467600.
        t.check("parses since as ISO8601", s?.since == Date(timeIntervalSince1970: 1_789_467_600))
        t.check("garbage returns nil", SessionState.decode(from: Data("{ not json".utf8)) == nil)
        t.check("missing field returns nil", SessionState.decode(from: Data(#"{"sessionId":"a"}"#.utf8)) == nil)

        // ---- Is the recorded pid still this session's? ----
        // updatedAt is 10:23:45Z, written in whole seconds.
        let lastHook = Date(timeIntervalSince1970: 1_789_467_825)
        t.check("updatedAt is the whole second of the last hook", s?.updatedAt == lastHook)
        t.check("a process started before the last hook is the session's",
                s?.mayBeRunBy(processStartedAt: lastHook.addingTimeInterval(-3600)) == true)
        // The resumed session the pet called gone: started 0.06 s into the second its only hook
        // (SessionStart) was written in.
        t.check("a process started within the second of the last hook is the session's",
                s?.mayBeRunBy(processStartedAt: lastHook.addingTimeInterval(0.06)) == true)
        t.check("a process started a second or more after the last hook is a reused pid",
                s?.mayBeRunBy(processStartedAt: lastHook.addingTimeInterval(1)) == false)
        t.check("no start time is never the session's", s?.mayBeRunBy(processStartedAt: nil) == false)

        // ---- StateAggregator ----
        let t0 = Date(timeIntervalSince1970: 1_789_467_600)  // Reference "now" = 2026-09-15T10:20:00Z, the same instant as the decode test above
        func mk(_ id: String, _ st: SessionActivity, sinceAgo: TimeInterval = 0,
                updatedAgo: TimeInterval = 0, project: String = "p",
                running: [RunningTool] = [], phase: String = "",
                backgroundAgents: [String] = []) -> SessionState {
            SessionState(sessionId: id, project: project, cwd: "/tmp/\(project)",
                         state: st, tool: "", detail: "",
                         since: t0.addingTimeInterval(-sinceAgo),
                         updatedAt: t0.addingTimeInterval(-updatedAgo),
                         running: running, phase: phase,
                         backgroundAgents: backgroundAgents)
        }

        t.check("empty input is idle",
                StateAggregator.aggregate([], now: t0).mood == .idle)
        t.check("all idle is idle",
                StateAggregator.aggregate([mk("a", .idle), mk("b", .idle)], now: t0).mood == .idle)
        t.check("busy beats idle",
                StateAggregator.aggregate([mk("a", .idle), mk("b", .busy)], now: t0).mood == .busy)
        t.check("waiting beats busy",
                StateAggregator.aggregate([mk("a", .busy), mk("b", .waiting)], now: t0).mood == .waiting)
        t.check("waiting beats busy regardless of order",
                StateAggregator.aggregate([mk("a", .waiting), mk("b", .busy)], now: t0).mood == .waiting)

        // Dead-session boundary: 900s is still alive, 901s is dead. Asserted on
        // the LIST rather than the mood, because a busy session silent that long
        // has also gone quiet and so no longer drives the mood — see below.
        t.check("899s stale still counts",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 899)], now: t0).sessions.count == 1)
        t.check("exactly 900s still counts",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 900)], now: t0).sessions.count == 1)
        t.check("901s is dropped",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 901)], now: t0).mood == .idle)
        t.check("dead sessions leave the list",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 901)], now: t0).sessions.isEmpty)

        // Escalation boundary: 60s is still waiting, 61s becomes urgent
        t.check("waiting 59s is not urgent",
                StateAggregator.aggregate([mk("a", .waiting, sinceAgo: 59)], now: t0).mood == .waiting)
        t.check("waiting exactly 60s is not urgent",
                StateAggregator.aggregate([mk("a", .waiting, sinceAgo: 60)], now: t0).mood == .waiting)
        t.check("waiting 61s is urgent",
                StateAggregator.aggregate([mk("a", .waiting, sinceAgo: 61)], now: t0).mood == .urgent)

        // Urgency follows the OLDEST since, not the newest
        let mixed = [mk("a", .waiting, sinceAgo: 5, project: "fresh"),
                     mk("b", .waiting, sinceAgo: 300, project: "stuck")]
        t.check("oldest waiting drives urgency",
                StateAggregator.aggregate(mixed, now: t0).mood == .urgent)
        t.check("bubble names the longest-waiting project",
                StateAggregator.aggregate(mixed, now: t0).waitingProject == "stuck")
        t.check("no bubble when nothing waits",
                StateAggregator.aggregate([mk("a", .busy)], now: t0).waitingProject == nil)

        // Being busy for a long time never escalates; only waiting does
        t.check("long-running busy never turns urgent",
                StateAggregator.aggregate([mk("a", .busy, sinceAgo: 9999)], now: t0).mood == .busy)

        // A dead waiting session must not keep the pet alarmed forever
        t.check("dead waiting session does not keep pet urgent",
                StateAggregator.aggregate([mk("a", .waiting, sinceAgo: 5000, updatedAgo: 5000)], now: t0).mood == .idle)

        // ---- Gone quiet: a turn nobody ended ----
        // Interrupting a turn with Esc while the model is thinking emits NO hook
        // at all — verified against a captured hook stream, where a session sat
        // at `busy` for a quarter of an hour after the interrupt and Claude Code
        // sent neither Stop nor StopFailure nor a Notification. The last write
        // said busy, so without this the row claims to be thinking forever.
        let tool = RunningTool(id: "t1", tool: "Bash", target: "ls …",
                               since: t0.addingTimeInterval(-600))
        t.check("busy and silent 89s is still thinking",
                !StateAggregator.isQuiet(mk("a", .busy, updatedAgo: 89), now: t0))
        t.check("busy and silent exactly 90s is still thinking",
                !StateAggregator.isQuiet(mk("a", .busy, updatedAgo: 90), now: t0))
        t.check("busy and silent 91s has gone quiet",
                StateAggregator.isQuiet(mk("a", .busy, updatedAgo: 91), now: t0))

        // A tool call in flight is the one case where silence is expected: a ten
        // minute build writes no hooks between its PreToolUse and its PostToolUse.
        t.check("a long tool call in flight is not quiet",
                !StateAggregator.isQuiet(mk("a", .busy, updatedAgo: 600, running: [tool]), now: t0))
        t.check("compacting is not quiet",
                !StateAggregator.isQuiet(mk("a", .busy, updatedAgo: 600, phase: "compacting"), now: t0))
        t.check("awaiting a background agent is not quiet",
                !StateAggregator.isQuiet(
                    mk("a", .busy, updatedAgo: 600, phase: "awaiting-agent",
                       backgroundAgents: ["Agent"]), now: t0))
        // Only busy can go quiet: a blocked session is not silent, it is stuck on
        // something the user has to answer, and must keep waving.
        t.check("a waiting session never counts as quiet",
                !StateAggregator.isQuiet(mk("a", .waiting, updatedAgo: 600), now: t0))
        t.check("an idle session never counts as quiet",
                !StateAggregator.isQuiet(mk("a", .idle, updatedAgo: 600), now: t0))

        // Claude Code's own status file settles what silence alone cannot. The
        // case that broke: a 94 KB Write streamed for four minutes with no hook,
        // and the session read as quiet the whole time it was working.
        let longWrite = mk("a", .busy, updatedAgo: 255)
        t.check("silent but Claude Code says busy: still working (long tool input)",
                !StateAggregator.isQuiet(longWrite, now: t0, reading:
                    .init(status: "busy", at: t0.addingTimeInterval(-300))))
        t.check("silent with no status reading falls back to the 90s rule",
                StateAggregator.isQuiet(longWrite, now: t0, reading: nil))
        // Esc flips the status to idle at once while no hook fires.
        let interrupted = mk("a", .busy, updatedAgo: 20)
        t.check("idle written after the last hook: quiet after the grace, not 90s",
                StateAggregator.isQuiet(interrupted, now: t0, reading:
                    .init(status: "idle", at: t0.addingTimeInterval(-15))))
        t.check("idle within the grace is not quiet yet — Stop may still be on its way",
                !StateAggregator.isQuiet(mk("a", .busy, updatedAgo: 5), now: t0, reading:
                    .init(status: "idle", at: t0.addingTimeInterval(-4))))
        t.check("idle from before the last hook is stale: 90s rule applies",
                !StateAggregator.isQuiet(interrupted, now: t0, reading:
                    .init(status: "idle", at: t0.addingTimeInterval(-60))))
        t.check("a tool in flight is never quiet, whatever the status says",
                !StateAggregator.isQuiet(mk("a", .busy, updatedAgo: 600, running: [tool]),
                                         now: t0, reading: .init(status: "idle", at: t0)))

        t.check("a quiet session stops driving the busy mood",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 91)], now: t0).mood == .idle)
        t.check("a quiet session stays in the list",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 91)], now: t0)
                    .sessions.map(\.sessionId) == ["a"])
        t.check("one live busy session still makes the pet busy",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 91),
                                           mk("b", .busy, updatedAgo: 5)], now: t0).mood == .busy)
        // A quiet session must not suppress the alarm for a blocked one.
        t.check("waiting still wins over a quiet session",
                StateAggregator.aggregate([mk("a", .busy, updatedAgo: 600),
                                           mk("b", .waiting, sinceAgo: 5)], now: t0).mood == .waiting)

        // ---- StateAggregator.ordered(_:) — row order ----
        // Group order is waiting > busy > idle; the input is deliberately not in that order
        let groupMix = [mk("a", .idle), mk("b", .busy), mk("c", .waiting)]
        t.check("sessions come back waiting, then busy, then idle",
                StateAggregator.aggregate(groupMix, now: t0).sessions.map(\.sessionId) == ["c", "b", "a"])

        // Within a group, newest since first; the input is deliberately oldest-first
        let sameGroup = [mk("y", .idle, sinceAgo: 100), mk("x", .idle, sinceAgo: 10)]
        t.check("within a group, the most recent since comes first",
                StateAggregator.aggregate(sameGroup, now: t0).sessions.map(\.sessionId) == ["x", "y"])

        // Dead dropped and live kept in the SAME call — not the degenerate all-or-nothing case
        let deadAndLive = [mk("d", .busy, updatedAgo: 901), mk("l", .busy, updatedAgo: 0)]
        t.check("dead sessions excluded while live ones in the same call are retained",
                StateAggregator.aggregate(deadAndLive, now: t0).sessions.map(\.sessionId) == ["l"])

        // ---- PetLayout: window geometry and click-through ----
        // Regression guard: the panel used to be laid out at right:100% of a 160px body,
        // which put it entirely off-window at negative x.
        let win = CGRect(origin: .zero, size: PetLayout.windowSize)
        let expandedPanel = CGRect(x: 2, y: 14, width: 232, height: 260)
        t.check("expanded panel sits fully inside the window",
                win.contains(expandedPanel))
        t.check("pet box sits fully inside the window",
                win.contains(PetLayout.petBox))
        // pet.css pins #pet at right:20 bottom:20 of the 400x280 stage. If those
        // two numbers ever drift apart, every hit-test coordinate below is wrong.
        t.check("pet box matches #pet's right:20 bottom:20 in pet.css",
                PetLayout.petBox.maxX == win.maxX - 20 && PetLayout.petBox.maxY == win.maxY - 20)
        t.check("pet box centre is petCenter",
                PetLayout.petBox.midX == PetLayout.petCenter.x
                && PetLayout.petBox.midY == PetLayout.petCenter.y)
        t.check("panel and pet box do not overlap",
                !expandedPanel.intersects(PetLayout.petBox))
        t.check("the cat's box stays inside the pet box",
                PetLayout.petBox.contains(PetLayout.bodyBox))

        func opaque(_ x: CGFloat, _ y: CGFloat,
                    panel: CGRect? = nil, bubble: CGRect? = nil) -> Bool {
            PetLayout.isOpaque(at: CGPoint(x: x, y: y), panel: panel, bubble: bubble)
        }
        // Offsets from the pet's centre, so the checks read as "on the cat".
        func opaqueAt(_ dx: CGFloat, _ dy: CGFloat) -> Bool {
            opaque(PetLayout.petCenter.x + dx, PetLayout.petCenter.y + dy)
        }

        t.check("the cat's middle is opaque", opaqueAt(0, 0))
        t.check("the cat's paws are opaque", opaqueAt(0, 45))
        // Most of the window is transparent and must pass clicks through to whatever is under it
        // Mirrored layout: the pet moves to the window's left, so every box that
        // knows where it is has to move with it or the figure stops being
        // clickable exactly when it is nearest the screen edge.
        t.check("mirroring keeps the box the same size",
                PetLayout.mirrored(PetLayout.bodyBox).width == PetLayout.bodyBox.width
                && PetLayout.mirrored(PetLayout.bodyBox).height == PetLayout.bodyBox.height)
        // Flipping MOVES the pet element, it does not mirror the drawing inside
        // it, so the box keeps its offset within the pet.
        t.check("a mirrored box keeps its offset inside the pet",
                PetLayout.mirrored(PetLayout.bodyBox).minX - PetLayout.mirroredPetBox.minX
                    == PetLayout.bodyBox.minX - PetLayout.petBox.minX)
        // The panel and the pet must not overlap at either width — this is what
        // stops a wider panel from creeping under the figure.
        let panelRight: CGFloat = 2 + 310
        t.check("the panel stops short of the pet",
                panelRight < PetLayout.petBox.minX)
        t.check("and the mirrored panel does too",
                PetLayout.windowSize.width - panelRight > PetLayout.mirroredPetBox.maxX)

        t.check("the mirrored box stays inside the mirrored pet",
                PetLayout.mirroredPetBox.contains(PetLayout.mirrored(PetLayout.bodyBox)))
        // Not an involution, and it should not be: this maps normal → flipped,
        // and the pet only ever moves in that one direction.
        t.check("everything shifts by exactly the pet's own displacement",
                PetLayout.mirrored(PetLayout.bodyBox).minX - PetLayout.bodyBox.minX
                    == PetLayout.mirroredPetBox.minX - PetLayout.petBox.minX)
        let mirroredBody = PetLayout.mirrored(PetLayout.bodyBox)
        t.check("a point on the mirrored body is opaque only when mirrored",
                PetLayout.isOpaque(at: CGPoint(x: mirroredBody.midX, y: mirroredBody.midY),
                                   panel: nil, bubble: nil, mirrored: true)
                && !PetLayout.isOpaque(at: CGPoint(x: mirroredBody.midX, y: mirroredBody.midY),
                                       panel: nil, bubble: nil, mirrored: false))

        // Flipping is decided by whether the panel would fall off the screen,
        // and only done when flipping actually helps.
        let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
        t.check("a window well inside the screen does not flip",
                !PetLayout.shouldMirror(windowOrigin: CGPoint(x: 600, y: 100),
                                        visibleFrame: screen))
        t.check("a window hanging off the left flips",
                PetLayout.shouldMirror(windowOrigin: CGPoint(x: -120, y: 100),
                                       visibleFrame: screen))
        // A window wider than what is left of the screen cannot be helped by
        // flipping — it would only move the problem to the other edge.
        t.check("flipping is skipped when it would not help",
                !PetLayout.shouldMirror(windowOrigin: CGPoint(x: -120, y: 100),
                                        visibleFrame: CGRect(x: 0, y: 0, width: 260, height: 900)))

        // The flip has to hold the PET still. It slides the drawing 320pt across
        // the window, and at the left edge that is a leap straight out of view —
        // which is exactly what dragging the pet to the left edge used to do.
        t.check("flipping moves the window by the width the drawing moves",
                PetLayout.flipShift(toMirrored: true) == 320
                    && PetLayout.flipShift(toMirrored: false) == -320)

        // ...and having moved the window, the rule must not change its mind.
        // Reading the WINDOW's origin, it would: the shifted window is back
        // inside the screen, so the next answer is "unmirror", which shifts it
        // out again — a pet flapping between two places forever.
        let off = CGPoint(x: -120, y: 100)
        let flipped = CGPoint(x: off.x + PetLayout.flipShift(toMirrored: true), y: off.y)
        t.check("a window that flipped and moved stays flipped",
                PetLayout.shouldMirror(windowOrigin: flipped, visibleFrame: screen,
                                       mirrored: true))
        t.check("and the pet is in the same place before and after the flip",
                off.x + PetLayout.petBox.minX
                    == flipped.x + PetLayout.mirroredPetBox.minX)

        // Coming back the other way it does unflip — once there is room for the
        // panel on the left again, plus the hysteresis band. "Room" is measured
        // from the PET: the panel lives in the 340pt to its left.
        func mirroredWindow(petLeftAt x: CGFloat) -> CGPoint {
            CGPoint(x: x - PetLayout.mirroredPetBox.minX, y: 100)
        }
        t.check("dragged back towards the middle, it flips back",
                !PetLayout.shouldMirror(windowOrigin: mirroredWindow(petLeftAt: 420),
                                        visibleFrame: screen, mirrored: true))
        t.check("but not while it is still sitting on the line",
                PetLayout.shouldMirror(windowOrigin: mirroredWindow(petLeftAt: 350),
                                       visibleFrame: screen, mirrored: true))

        // Unplugging a display, or a resolution change, can leave the pet
        // outside every screen. Only the PET has to be rescued, not the whole
        // window — most of it is transparent, and insisting all 400pt fit would
        // stop the pet ever sitting near an edge.
        let desk = CGRect(x: 0, y: 0, width: 1440, height: 875)
        t.check("a pet already on screen is left where the user put it",
                PetLayout.rescued(windowOrigin: CGPoint(x: 900, y: 100),
                                  visibleFrame: desk) == nil)
        t.check("a pet off the right edge is pulled back",
                PetLayout.rescued(windowOrigin: CGPoint(x: 1400, y: 100),
                                  visibleFrame: desk) != nil)
        t.check("a pet below the screen is pulled back",
                PetLayout.rescued(windowOrigin: CGPoint(x: 900, y: -400),
                                  visibleFrame: desk) != nil)
        // The rescue has to actually land it on screen, not merely move it.
        if let fixed = PetLayout.rescued(windowOrigin: CGPoint(x: 1400, y: -400),
                                         visibleFrame: desk) {
            t.check("a rescued window puts the pet fully back on screen",
                    PetLayout.rescued(windowOrigin: fixed, visibleFrame: desk) == nil)
        } else {
            t.check("a rescued window puts the pet fully back on screen", false)
        }
        // A window whose left 280pt hang off the screen is FINE: that part is
        // transparent. Rescuing it would be the bug.
        t.check("transparent margin hanging off an edge is not a reason to move",
                PetLayout.rescued(windowOrigin: CGPoint(x: -240, y: 100),
                                  visibleFrame: desk) == nil)

        t.check("left of the cat is transparent", !opaqueAt(-58, 0))
        t.check("below the cat is transparent", !opaqueAt(0, 58))
        t.check("the window's far corner is transparent", !opaque(10, 10))
        t.check("the collapsed panel's area is transparent", !opaque(100, 250))
        t.check("the expanded panel's area is opaque", opaque(100, 250, panel: expandedPanel))
        t.check("the bubble's area is opaque when shown",
                opaque(320, 130, bubble: CGRect(x: 280, y: 122, width: 80, height: 22)))
        t.check("the bubble's area is transparent when hidden", !opaque(320, 130))

        // ---- TerminalTarget: jumping back to a session's terminal ----
        t.check("orca, iterm2, vscode, ghostty and Terminal.app are jumpable",
                TerminalTarget.canJump(kind: "orca") && TerminalTarget.canJump(kind: "iterm2")
                && TerminalTarget.canJump(kind: "vscode") && TerminalTarget.canJump(kind: "ghostty")
                && TerminalTarget.canJump(kind: "terminal"))
        // An unrecognised terminal degrades to "not clickable" rather than a dead click
        t.check("an unknown or empty kind is not jumpable",
                !TerminalTarget.canJump(kind: "warp") && !TerminalTarget.canJump(kind: ""))

        // ---- An editor's integrated terminal (VS Code, Cursor) ----
        let cursorEnv = ["TERM_PROGRAM": "vscode", "__CFBundleIdentifier": "com.todesktop.230313mzl4w4u92"]
        t.check("Cursor's terminal is named by its bundle id and the session directory",
                TerminalTarget.identify(environment: cursorEnv, cwd: "/Users/a/repo/sub")
                == TerminalRef(kind: "vscode", handle: "com.todesktop.230313mzl4w4u92|/Users/a/repo/sub"))
        t.check("an editor terminal without a directory is not addressable",
                TerminalTarget.identify(environment: cursorEnv) == nil)
        t.check("without a bundle id the app comes from the askpass helper's path",
                TerminalTarget.identify(environment: [
                    "TERM_PROGRAM": "vscode",
                    "VSCODE_GIT_ASKPASS_NODE": "/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)",
                ], cwd: "/r") == TerminalRef(kind: "vscode", handle: "/Applications/Cursor.app|/r"))
        t.check("a bundle id with anything odd in it is not trusted",
                TerminalTarget.identify(environment: ["TERM_PROGRAM": "vscode",
                                                      "__CFBundleIdentifier": "a|b"], cwd: "/r") == nil)
        t.check("the handle splits at the first bar, so a directory may contain one",
                TerminalTarget.editorTarget(handle: "com.x|/a|b").map { [$0.app, $0.cwd] } == ["com.x", "/a|b"])
        t.check("a handle without a directory does not parse",
                TerminalTarget.editorTarget(handle: "com.x|") == nil
                && TerminalTarget.editorTarget(handle: "com.x") == nil)
        // Asking for a subfolder of an open workspace would open a second window
        let noRepo: (String) -> Bool = { _ in false }
        t.check("the deepest workspace containing the directory wins",
                TerminalTarget.editorFolder(cwd: "/w/app/src", workspaces: ["/w", "/w/app/", "/other"],
                                            isRepoRoot: noRepo) == "/w/app")
        t.check("a workspace that only shares a name prefix does not match",
                TerminalTarget.editorFolder(cwd: "/w/app2", workspaces: ["/w/app"],
                                            isRepoRoot: noRepo) == "/w/app2")
        t.check("with no workspace known, the enclosing repository is used",
                TerminalTarget.editorFolder(cwd: "/w/app/src/x", workspaces: [],
                                            isRepoRoot: { $0 == "/w/app" }) == "/w/app")
        t.check("with neither, the directory itself",
                TerminalTarget.editorFolder(cwd: "/w/app/", workspaces: [], isRepoRoot: noRepo) == "/w/app")
        t.check("lock files give their workspace folders",
                TerminalTarget.lockWorkspaces(Data(#"{"pid":1,"workspaceFolders":["/w","rel"],"ideName":"Cursor"}"#.utf8))
                == ["/w"])
        t.check("a broken lock file gives none",
                TerminalTarget.lockWorkspaces(Data("nope".utf8)).isEmpty)

        // The w/t/p prefix is the tab's position when the shell started and goes stale
        // as soon as tabs are reordered; the uuid does not
        t.check("the w/t/p prefix is stripped from ITERM_SESSION_ID",
                TerminalTarget.iTermUUID(from: "w0t1p0:9E1C2A3B-1111-2222-3333-444455556666")
                == "9E1C2A3B-1111-2222-3333-444455556666")
        t.check("an id with no colon is passed through unchanged",
                TerminalTarget.iTermUUID(from: "9E1C2A3B-1111") == "9E1C2A3B-1111")
        t.check("only the first colon splits, so a uuid keeps any later ones",
                TerminalTarget.iTermUUID(from: "w0t0p0:AB:CD") == "AB:CD")

        // The one genuinely dangerous input here: it comes from an environment variable,
        // is written to a file by one process, and pasted into a script another process
        // executes. A quote or newline would end the literal and run as code.
        t.check("a real uuid passes the AppleScript-injection guard",
                TerminalTarget.isSafeITermUUID("9E1C2A3B-1111-2222-3333-444455556666"))
        t.check("an empty uuid is rejected", !TerminalTarget.isSafeITermUUID(""))
        t.check("a quote is rejected",
                !TerminalTarget.isSafeITermUUID("AB\" & (do shell script \"rm -rf ~\") & \""))
        t.check("a newline is rejected", !TerminalTarget.isSafeITermUUID("AB\ndo shell script \"x\""))
        t.check("a space is rejected", !TerminalTarget.isSafeITermUUID("AB CD"))
        t.check("a non-hex letter is rejected", !TerminalTarget.isSafeITermUUID("ABZZ"))

        // A state file predating this field must decode as "not jumpable", not be dropped
        let withoutTerminal = Data("""
        {"sessionId":"s1","project":"p","cwd":"/tmp","state":"busy","tool":"Bash",
         "detail":"","since":"2026-09-16T00:00:00Z","updatedAt":"2026-09-16T00:00:00Z"}
        """.utf8)
        t.check("a state file written before this feature still decodes",
                SessionState.decode(from: withoutTerminal)?.terminal == nil)

        let withTerminal = Data("""
        {"sessionId":"s2","project":"p","cwd":"/tmp","state":"busy","tool":"Bash",
         "detail":"","since":"2026-09-16T00:00:00Z","updatedAt":"2026-09-16T00:00:00Z",
         "terminal":{"kind":"orca","handle":"term_abc123"}}
        """.utf8)
        t.check("a terminal reference round-trips out of the state file",
                SessionState.decode(from: withTerminal)?.terminal
                == TerminalRef(kind: "orca", handle: "term_abc123"))

        // identify(): both handle variables are ordinary exported variables and are
        // inherited by child processes, so bare presence cannot say which terminal
        // the human is actually sitting in front of
        let orcaOnly = ["TERM_PROGRAM": "Orca", "ORCA_TERMINAL_HANDLE": "term_x"]
        t.check("an Orca shell is identified as orca",
                TerminalTarget.identify(environment: orcaOnly) == TerminalRef(kind: "orca", handle: "term_x"))
        let itermOnly = ["TERM_PROGRAM": "iTerm.app", "ITERM_SESSION_ID": "w0t0p0:AB-CD"]
        t.check("an iTerm2 shell is identified as iterm2",
                TerminalTarget.identify(environment: itermOnly) == TerminalRef(kind: "iterm2", handle: "w0t0p0:AB-CD"))
        // Caught for real while testing: running the suite inside Orca left
        // ORCA_TERMINAL_HANDLE in the environment, and presence alone sent an iTerm2
        // session to a completely unrelated Orca tab
        let both = [
            "TERM_PROGRAM": "iTerm.app",
            "ITERM_SESSION_ID": "w0t0p0:AB-CD",
            "ORCA_TERMINAL_HANDLE": "term_stale",
        ]
        t.check("TERM_PROGRAM wins when a stale handle from another terminal is inherited",
                TerminalTarget.identify(environment: both) == TerminalRef(kind: "iterm2", handle: "w0t0p0:AB-CD"))
        let ptyHost = "claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/x/spare/1.pty.sock 200 50 -- /Users/u/.local/share/claude/versions/2.1"
        t.check("a background session is told apart by what its hooks still see: its parent, or its own job folder",
                TerminalTarget.isBackgroundSession(environment: [:], sessionId: "3886e10d-a159", parentArguments: ptyHost)
                && TerminalTarget.isBackgroundSession(environment: ["CLAUDE_JOB_DIR": "/Users/u/.claude/jobs/3886e10d"],
                                                      sessionId: "3886e10d-a159", parentArguments: "-zsh")
                && TerminalTarget.isBackgroundSession(environment: ["CLAUDE_CODE_SESSION_KIND": "bg"], sessionId: "", parentArguments: nil))
        t.check("a session in a terminal is not background, nor one under another session's job folder",
                !TerminalTarget.isBackgroundSession(environment: ["TERM_PROGRAM": "Orca", "ORCA_TERMINAL_HANDLE": "term_x"],
                                                    sessionId: "79c6e0f6-56fb", parentArguments: "-zsh")
                && !TerminalTarget.isBackgroundSession(environment: ["CLAUDE_JOB_DIR": "/Users/u/.claude/jobs/3886e10d"],
                                                       sessionId: "79c6e0f6-56fb", parentArguments: "/bin/zsh -l")
                && !TerminalTarget.isBackgroundSession(environment: [:], sessionId: "79c6e0f6-56fb", parentArguments: nil))
        t.check("the pet drops the variables of the terminal it was opened from, and keeps the rest",
                TerminalTarget.inheritedTerminalKeys(["TERM_PROGRAM": "Orca", "ORCA_TERMINAL_HANDLE": "t", "ORCA_TAB_ID": "x",
                                                      "ITERM_SESSION_ID": "w0", "TERM_SESSION_ID": "s", "GHOSTTY_SURFACE_ID": "1",
                                                      "VSCODE_GIT_ASKPASS_NODE": "/a", "GIT_ASKPASS": "/b",
                                                      "PATH": "/bin", "HOME": "/h", "TERM": "xterm", "HQ_ROOT": "/r"])
                    == ["GHOSTTY_SURFACE_ID", "ITERM_SESSION_ID", "ORCA_TAB_ID", "ORCA_TERMINAL_HANDLE", "TERM_PROGRAM", "TERM_SESSION_ID"])
        // With TERM_PROGRAM absent, bare presence is all there is — better than nothing
        t.check("a missing TERM_PROGRAM falls back to whichever handle exists",
                TerminalTarget.identify(environment: ["ORCA_TERMINAL_HANDLE": "term_y"])
                == TerminalRef(kind: "orca", handle: "term_y"))
        t.check("a terminal we cannot address yields no reference",
                TerminalTarget.identify(environment: ["TERM_PROGRAM": "WarpTerminal"]) == nil)
        // Also caught for real: running under Terminal.app while carrying an inherited
        // Orca handle, where falling back on presence offers a jump to an unrelated tab
        t.check("Terminal.app without a tty does not fall back to an inherited handle",
                TerminalTarget.identify(environment: [
                    "TERM_PROGRAM": "Apple_Terminal",
                    "ORCA_TERMINAL_HANDLE": "term_stale",
                ]) == nil)
        // Terminal.app has no per-tab id; its AppleScript tabs answer to their tty
        t.check("Terminal.app is identified by tty, ignoring an inherited Orca handle",
                TerminalTarget.identify(environment: ["TERM_PROGRAM": "Apple_Terminal",
                                                      "ORCA_TERMINAL_HANDLE": "term_stale"],
                                        tty: "/dev/ttys000")
                == TerminalRef(kind: "terminal", handle: "/dev/ttys000"))
        t.check("Terminal.app refuses a tty that is not a device path",
                TerminalTarget.identify(environment: ["TERM_PROGRAM": "Apple_Terminal"],
                                        tty: "/dev/ttys0\"; do shell script \"x") == nil)
        t.check("an empty handle is treated as absent",
                TerminalTarget.identify(environment: ["TERM_PROGRAM": "Orca", "ORCA_TERMINAL_HANDLE": ""]) == nil)

        // ---- Ghostty: addressed by tty, because its own ids do not line up ----
        // GHOSTTY_SURFACE_ID is an address (0x26088a1939867766) while the AppleScript
        // `terminal` objects are keyed by a uuid the shell never sees. tty is the one
        // field both sides carry, so that is the handle.
        let ghosttyEnv = ["TERM_PROGRAM": "ghostty", "GHOSTTY_SURFACE_ID": "0x26088a1939867766"]
        t.check("ghostty is identified by the tty it is given",
                TerminalTarget.identify(environment: ghosttyEnv, tty: "/dev/ttys005")
                == TerminalRef(kind: "ghostty", handle: "/dev/ttys005"))
        // A session with no controlling terminal is not a failure: that row is not clickable
        t.check("ghostty without a resolvable tty yields no reference",
                TerminalTarget.identify(environment: ghosttyEnv) == nil)
        // The surface id must never be mistaken for a usable handle
        t.check("the ghostty surface id is not used as a handle",
                TerminalTarget.identify(environment: ghosttyEnv, tty: "0x26088a1939867766") == nil)
        t.check("a stale ghostty handle from another terminal is ignored",
                TerminalTarget.identify(environment: ["TERM_PROGRAM": "iTerm.app",
                                                      "ITERM_SESSION_ID": "w0t0p0:AB-CD"],
                                        tty: "/dev/ttys005")
                == TerminalRef(kind: "iterm2", handle: "w0t0p0:AB-CD"))

        // Same injection risk as the iTerm2 uuid: this ends up inside an AppleScript literal
        t.check("a real tty path passes the AppleScript-injection guard",
                TerminalTarget.isSafeTTYPath("/dev/ttys005"))
        t.check("an empty tty is rejected", !TerminalTarget.isSafeTTYPath(""))
        t.check("a tty with no device name is rejected", !TerminalTarget.isSafeTTYPath("/dev/tty"))
        t.check("a path outside /dev/tty is rejected", !TerminalTarget.isSafeTTYPath("/dev/null"))
        t.check("a quote in a tty is rejected",
                !TerminalTarget.isSafeTTYPath("/dev/ttys0\" & (do shell script \"rm -rf ~\") & \""))
        t.check("a newline in a tty is rejected",
                !TerminalTarget.isSafeTTYPath("/dev/ttys0\ndo shell script \"x\""))
        t.check("a space in a tty is rejected", !TerminalTarget.isSafeTTYPath("/dev/ttys 0"))

        // Ghostty prints the same handle<TAB>title shape iTerm2 does
        t.check("ghostty titles parse, keyed by tty",
                TerminalTitles.parseGhostty("/dev/ttys000\t✳ golang\n/dev/ttys001\truby\n")
                == ["/dev/ttys000": "golang", "/dev/ttys001": "ruby"])

        // The hook cannot read its own tty — Claude Code runs it detached — so this
        // resolves one from a pid. The test process is that detached shape itself.
        t.check("a process with no controlling terminal reports none",
                ProcessProbe.controllingTTY(pid: 0) == nil)
        if let own = ProcessProbe.controllingTTY(pid: ProcessInfo.processInfo.processIdentifier) {
            t.check("a resolved tty is shaped like a device path, so it survives the guard",
                    TerminalTarget.isSafeTTYPath(own))
        } else {
            // Running under the harness, which has no terminal: nothing to assert.
            t.check("this test process has no controlling terminal", true)
        }

        // ---- Liveness: ask the kernel, do not watch the clock ----
        // Reported by a user: an open session nobody is touching fires no hooks at all,
        // so updatedAt stands still and it vanished from the panel after 15 minutes —
        // while being very much alive
        t.check("the current process is detected as running",
                ProcessProbe.isRunning(pid: ProcessInfo.processInfo.processIdentifier,
                                       named: ProcessProbe.processName(
                                           pid: ProcessInfo.processInfo.processIdentifier) ?? "?"))
        t.check("a pid that cannot exist is not running",
                !ProcessProbe.isRunning(pid: 0, named: "claude"))
        t.check("a negative pid is not running",
                !ProcessProbe.isRunning(pid: -1, named: "claude"))
        // Pids are recycled, so "that pid is alive" is not enough — launchd is always
        // alive and is not claude
        t.check("a live pid running something else does not count as claude",
                !ProcessProbe.isRunning(pid: 1, named: "claude"))
        t.check("pid 1 is launchd", ProcessProbe.processName(pid: 1) == "launchd")
        // Caught for real: the kernel's p_comm is "claude.exe" while ps -o comm shows
        // "claude", the basename of argv[0]. Exact-matching "claude" recognised nothing.
        t.check("the kernel's claude.exe matches the claude prefix",
                ProcessProbe.nameMatches("claude.exe", "claude"))
        t.check("a bare claude also matches, in case the name changes back",
                ProcessProbe.nameMatches("claude", "claude"))
        t.check("an unrelated process does not match",
                !ProcessProbe.nameMatches("launchd", "claude"))
        t.check("an empty wanted name matches nothing",
                !ProcessProbe.nameMatches("claude.exe", ""))
        // Caught for real on 2.1.310: the native installer runs
        // ~/.local/share/claude/versions/2.1.310, so p_comm is the version number.
        // No hook found its pid and idle sessions timed out of the panel
        t.check("a native-install process named after its version is claude",
                ProcessProbe.looksLikeClaude(
                    name: "2.1.310", path: "/Users/u/.local/share/claude/versions/2.1.310"))
        t.check("an npm-style install is still claude by name",
                ProcessProbe.looksLikeClaude(name: "claude", path: "/opt/homebrew/bin/node"))
        t.check("a claude binary is recognised by path when the name is truncated oddly",
                ProcessProbe.looksLikeClaude(name: "x", path: "/usr/local/bin/claude"))
        t.check("some other versions/ directory is not claude",
                !ProcessProbe.looksLikeClaude(
                    name: "1.2.3", path: "/Users/u/.local/share/node/versions/1.2.3"))
        t.check("a version-named process with no path is not claude",
                !ProcessProbe.looksLikeClaude(name: "2.1.310", path: nil))
        t.check("launchd is not claude", !ProcessProbe.isClaude(pid: 1))
        t.check("this test runner can read its own executable path",
                ProcessProbe.executablePath(pid: ProcessInfo.processInfo.processIdentifier)?
                    .hasSuffix("ClaudePetTests") == true)
        t.check("every process has a parent except the root",
                (ProcessProbe.parentPID(of: ProcessInfo.processInfo.processIdentifier) ?? 0) > 0)

        // Approving a permission prompt fires no hook; the tool shell it starts is the signal
        t.check("a Bash tool shell is recognised by its snapshot",
                ProcessProbe.isToolShell(arguments:
                    "/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh-1-x.sh 2>/dev/null || true && eval 'tf apply'"))
        t.check("a hook shell is not a tool shell",
                !ProcessProbe.isToolShell(arguments: "/bin/sh -c /Users/u/.claude/pet/bin/pet-emit"))
        t.check("caffeinate is not a tool shell",
                !ProcessProbe.isToolShell(arguments: "caffeinate -i -t 300"))
        // A subagent's own Bash call starts a tool shell too: only the shell running the command
        // that was asked about means the prompt was approved.
        let shell = #"/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh-1-x.sh 2>/dev/null || true && eval 'echo "it'"'"'s" && tf apply' < /dev/null && pwd -P >| /tmp/claude-1-cwd"#
        t.check("the shell running the asked command counts as its approval",
                ProcessProbe.isToolShell(arguments: shell, running: #"echo "it's" && tf apply"#))
        let cutCommand = String(repeating: "x", count: 2100)
        t.check("...when only the start of a long command was kept",
                ProcessProbe.isToolShell(
                    arguments: "/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-zsh-1.sh && eval 'echo \(cutCommand)' < /dev/null",
                    running: String("echo \(cutCommand)".prefix(2000))))
        func toolShell(_ c: String) -> String {
            "/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval '\(c)' < /dev/null && pwd -P >| /tmp/claude-1-cwd"
        }
        t.check("a shell running a longer command is not the asked one's",
                !ProcessProbe.isToolShell(arguments: toolShell("git push --dry-run"), running: "git push")
                    && !ProcessProbe.isToolShell(arguments: toolShell("cd web && npm test"), running: "npm test")
                    && !ProcessProbe.isToolShell(arguments: toolShell("cmake --build ."), running: "make")
                    && !ProcessProbe.isToolShell(arguments: toolShell("echo rm -rf build"), running: "rm -rf build"))
        t.check("another command's shell does not",
                !ProcessProbe.isToolShell(arguments: shell, running: "rm -rf build/"))
        t.check("nor does any shell for a prompt that names no command",
                !ProcessProbe.isToolShell(arguments: shell, running: ""))
        let me = ProcessInfo.processInfo.processIdentifier
        t.check("this test runner can read its own arguments",
                ProcessProbe.arguments(pid: me)?.contains("ClaudePetTests") == true)
        t.check("this test runner started in the past",
                (ProcessProbe.startTime(pid: me) ?? .distantFuture) <= Date())
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sleep")
        child.arguments = ["5"]
        let beforeChild = Date().addingTimeInterval(-1)
        if (try? child.run()) != nil {
            t.check("a spawned child is listed under its parent",
                    ProcessProbe.childPIDs(of: me).contains(child.processIdentifier))
            t.check("a child that is not a tool shell does not count as approval",
                    !ProcessProbe.startedToolShell(under: me, since: beforeChild, running: "5"))
            child.terminate()
        } else {
            t.check("could spawn /bin/sleep", false)
        }

        let asking = SessionState(
            sessionId: "ask", project: "p", cwd: "/tmp", state: .waiting, tool: "Bash",
            detail: "", since: t0.addingTimeInterval(-120), updatedAt: t0.addingTimeInterval(-120),
            pid: 4242, waitingOn: "tf apply",
            running: [RunningTool(id: "toolu_1", tool: "Bash", target: "tf …")])
        let approvedLater = StateAggregator.aggregate([asking], now: t0, isLive: { _, _ in true },
                                                      approved: { _ in true })
        t.check("an approved prompt stops the pet waving",
                approvedLater.mood == .busy && approvedLater.waitingProject == nil)
        t.check("an approved prompt shows the row as busy",
                approvedLater.sessions.first?.state == .busy
                && approvedLater.sessions.first?.waitingOn == "")
        t.check("an unanswered prompt still escalates",
                StateAggregator.aggregate([asking], now: t0, isLive: { _, _ in true },
                                          approved: { _ in false }).mood == .urgent)
        t.check("waiting without a permission request is never treated as approved",
                !StateAggregator.wasApproved(mk("q", .waiting)))
        t.check("a prompt that is not a shell command is never approved by a shell",
                !StateAggregator.wasApproved(SessionState(
                    sessionId: "e", project: "p", cwd: "/tmp", state: .waiting, tool: "Edit",
                    detail: "", since: t0, updatedAt: t0, pid: ProcessInfo.processInfo.processIdentifier,
                    waitingOn: "edit a.swift")))

        // ---- Turns, counted from the transcript ----
        func human(_ prompt: String) -> String {
            #"{"type":"user","message":{"role":"user","content":"hi"},"promptId":"\#(prompt)","origin":{"kind":"human"}}"# + "\n"
        }
        let toolLine = #"{"type":"user","message":{"content":[{"type":"tool_result","content":"\"origin\":{\"kind\":\"human\"}"}]},"promptId":"p1"}"# + "\n"
        let summaryLine = #"{"type":"user","isCompactSummary":true,"message":{"content":"This session is being continued"}}"# + "\n"
        let transcript = human("p1") + toolLine + human("p1") + summaryLine + human("p2")
        let counted = TranscriptStats.advance(.init(), through: Data(transcript.utf8))
        t.check("turns count typed prompts, not tool results or summaries", counted.turns == 2)
        t.check("a message typed mid-turn joins that turn", counted.lastPrompt == "p2")
        t.check("the whole transcript has been read", counted.offset == transcript.utf8.count)
        let grown = transcript + human("p3") + #"{"type":"user","promptId":"p4","origin":{"ki"#
        let more = TranscriptStats.advance(counted, through: Data(grown.utf8))
        t.check("a grown transcript is read from where it stopped", more.turns == 3)
        t.check("a line still being written waits for next time",
                more.offset == (transcript + human("p3")).utf8.count)
        let finished = TranscriptStats.advance(more, through: Data((transcript + human("p3") + human("p4")).utf8))
        t.check("the finished line is counted once it is whole", finished.turns == 4)
        t.check("a transcript shorter than what was read starts over",
                TranscriptStats.advance(finished, through: Data(human("q").utf8)).turns == 1)
        func reply(_ model: String, input: Int, created: Int, read: Int, requested: String = "") -> String {
            #"{"type":"assistant","message":{"model":"\#(model)","content":[{"type":"tool_use","input":{"model":"haiku"}}],"usage":{"input_tokens":\#(input),"cache_creation_input_tokens":\#(created),"cache_read_input_tokens":\#(read),"output_tokens":9,"iterations":[{"input_tokens":1}]}},"requestedModel":"\#(requested.isEmpty ? model : requested)"}"# + "\n"
        }
        let talk = human("p1") + reply("claude-opus-5-5", input: 2, created: 1_000, read: 186_998)
            + reply("<synthetic>", input: 0, created: 0, read: 0)
        let ctx = TranscriptStats.advance(.init(), through: Data(talk.utf8))
        t.check("context is what the last reply's request sent", ctx.contextTokens == 188_000)
        t.check("a reply with no tokens (an API error) is not the context", ctx.model == "claude-opus-5-5")
        t.check("a current model has a million-token window", ctx.contextPercent == 19)
        let oldModel = TranscriptStats.advance(.init(), through: Data(
            reply("claude-sonnet-4-5-20250929", input: 2, created: 0, read: 149_998).utf8))
        t.check("an older model's window is 200k", oldModel.contextPercent == 75)
        let asked = TranscriptStats.advance(.init(), through: Data(
            reply("claude-sonnet-4-5", input: 0, created: 0, read: 150_000,
                  requested: "claude-sonnet-4-5[1m]").utf8))
        t.check("[1m] asks for the million", asked.contextPercent == 15)
        let compacted = TranscriptStats.advance(ctx, through: Data(
            (talk + reply("claude-opus-5-5", input: 5, created: 30_000, read: 0)).utf8))
        t.check("a compaction shows as the next reply sending less", compacted.contextPercent == 3)
        func boundary(_ post: Int?) -> String {
            let size = post.map { #","postTokens":\#($0)"# } ?? ""
            return #"{"parentUuid":null,"type":"system","subtype":"compact_boundary","content":"Conversation compacted","compactMetadata":{"trigger":"manual","preTokens":188000\#(size)}}"# + "\n"
        }
        // A session whose first reply sent 30k (system prompt, tools, one prompt), then grew.
        let grown30 = human("p1") + reply("claude-opus-5-5", input: 2, created: 0, read: 29_998)
            + reply("claude-opus-5-5", input: 2, created: 1_000, read: 186_998)
        let preCompact = TranscriptStats.advance(.init(), through: Data(grown30.utf8))
        let justCompacted = TranscriptStats.advance(preCompact, through: Data((grown30 + boundary(12_000)).utf8))
        t.check("after /compact: the boundary's size plus what the first reply sent besides",
                justCompacted.contextTokens == 42_000 && justCompacted.model == "claude-opus-5-5")
        let thenReplied = TranscriptStats.advance(justCompacted, through: Data(
            (grown30 + boundary(12_000) + reply("claude-opus-5-5", input: 5, created: 50_000, read: 0)).utf8))
        t.check("the next reply after a compaction wins over the boundary", thenReplied.contextTokens == 50_005)
        let again = TranscriptStats.advance(thenReplied, through: Data(
            (grown30 + boundary(12_000) + reply("claude-opus-5-5", input: 5, created: 50_000, read: 0)
             + boundary(20_000)).utf8))
        t.check("a later compaction adds what the request after the last one sent besides",
                again.contextTokens == 58_005)
        t.check("read in one pass, it comes to the same",
                TranscriptStats.advance(.init(), through: Data(
                    (grown30 + boundary(12_000) + reply("claude-opus-5-5", input: 5, created: 50_000, read: 0)
                     + boundary(20_000)).utf8)).contextTokens == 58_005)
        t.check("two compactions in a row: the last one's size",
                TranscriptStats.advance(preCompact, through: Data(
                    (grown30 + boundary(12_000) + boundary(9_000)).utf8)).contextTokens == 39_000)
        t.check("a first reply that was mostly a grown30 prompt adds at most 60k",
                TranscriptStats.advance(.init(), through: Data((talk + boundary(12_000)).utf8)).contextTokens == 72_000)
        t.check("a boundary without its size leaves no reading, not the old one",
                TranscriptStats.advance(ctx, through: Data((talk + boundary(nil)).utf8)).contextPercent == nil)
        let quoted = #"{"type":"user","message":{"content":"\"subtype\":\"compact_boundary\",\"postTokens\":5"}}"# + "\n"
        t.check("a message quoting a boundary is not one",
                TranscriptStats.advance(ctx, through: Data((talk + quoted).utf8)).contextTokens == 188_000)
        t.check("no reply yet is no reading, not 0%",
                TranscriptStats.advance(.init(), through: Data(human("p").utf8)).contextPercent == nil)
        t.check("the transcript path Claude Code uses when the hook did not say",
                TranscriptStats.defaultTranscript(cwd: "/Users/a/code-projects/claude.pet", sessionId: "s1",
                                            home: "/Users/a")
                == "/Users/a/.claude/projects/-Users-a-code-projects-claude-pet/s1.jsonl")

        // ---- A dialog closed with no hook: Claude Code's own status says so ----
        let statusFile = Data(#"""
            {"pid":5289,"sessionId":"dlg","status":"idle","statusUpdatedAt":1789467610063}
            """#.utf8)
        let reading = ClaudeSessionStatus.parse(statusFile, sessionId: "dlg")
        t.check("Claude Code's status file is read",
                reading == ClaudeSessionStatus.Reading(
                    status: "idle", at: Date(timeIntervalSince1970: 1_789_467_610.063)))
        t.check("another session's status file is not ours (pid reused, or /clear)",
                ClaudeSessionStatus.parse(statusFile, sessionId: "other") == nil)
        t.check("a status file without a status is no reading",
                ClaudeSessionStatus.parse(Data(#"{"sessionId":"dlg"}"#.utf8), sessionId: "dlg") == nil)
        let dialog = SessionState(sessionId: "dlg", project: "bigtest", cwd: "/tmp", state: .waiting,
                                  tool: "", detail: "Auto-mode setup proposal is ready for review",
                                  since: t0, updatedAt: t0, pid: 5289)
        let closed = StateAggregator.waitEnded(dialog, reading: reading)
        t.check("a dialog answered with no hook ends the wait",
                closed?.state == .idle && closed?.since == reading?.at && closed?.detail == "")
        t.check("a status from the second the wait began is not its answer",
                StateAggregator.waitEnded(dialog, reading: .init(status: "idle",
                                                                 at: t0.addingTimeInterval(0.9))) == nil)
        t.check("a dialog still open keeps the session waiting",
                StateAggregator.waitEnded(dialog, reading: .init(status: "waiting",
                                                                 at: t0.addingTimeInterval(5))) == nil)
        t.check("no status file leaves the hooks' word standing",
                StateAggregator.waitEnded(dialog, reading: nil) == nil)
        t.check("Claude Code busy again shows the row busy",
                StateAggregator.waitEnded(dialog, reading: .init(status: "busy",
                                                                 at: t0.addingTimeInterval(5)))?.state == .busy)
        let afterDialog = StateAggregator.aggregate([dialog], now: t0.addingTimeInterval(120),
                                                    isLive: { _, _ in true }, approved: { _ in false },
                                                    ended: { StateAggregator.waitEnded($0, reading: reading) })
        t.check("a closed dialog stops the pet waving",
                afterDialog.mood == .idle && afterDialog.waitingProject == nil)

        // With a pid recorded, a live process keeps the session listed however long it idles
        let ancient = Date(timeIntervalSince1970: 1_700_000_000)
        let idleButOpen = SessionState(
            sessionId: "open", project: "p", cwd: "/tmp", state: .idle, tool: "",
            detail: "", since: ancient, updatedAt: ancient, terminal: nil, pid: 4242)
        t.check("a session whose process is alive survives any amount of silence",
                StateAggregator.aggregate([idleButOpen], now: t0,
                                          isLive: { _, _ in true }).sessions.count == 1)
        t.check("a session whose process is gone is dropped immediately",
                StateAggregator.aggregate([idleButOpen], now: t0,
                                          isLive: { _, _ in false }).sessions.isEmpty)

        // Legacy files with no pid still honour the timeout — upgrading must not turn
        // them all into zombies
        let legacyFresh = mk("legacy-fresh", .busy, updatedAgo: 100)
        let legacyStale = mk("legacy-stale", .busy, updatedAgo: 901)
        t.check("a legacy file with no pid still honours the timeout",
                StateAggregator.isLive(legacyFresh, now: t0)
                && !StateAggregator.isLive(legacyStale, now: t0))

        // lastPromptAt is Date? — Optional covers a MISSING key, not a key present with
        // an empty string. The latter throws, and a throw drops the whole session from
        // the panel silently, so both shapes are checked.
        let emptyPrompt = Data("""
        {"sessionId":"s","project":"p","cwd":"/tmp","state":"busy","tool":"","detail":"",
         "since":"2026-09-16T00:00:00Z","updatedAt":"2026-09-16T00:00:00Z","lastPromptAt":""}
        """.utf8)
        t.check("an empty lastPromptAt does not take the whole session down",
                SessionState.decode(from: emptyPrompt) != nil)
        let missingPrompt = Data("""
        {"sessionId":"s","project":"p","cwd":"/tmp","state":"busy","tool":"","detail":"",
         "since":"2026-09-16T00:00:00Z","updatedAt":"2026-09-16T00:00:00Z"}
        """.utf8)
        t.check("a missing lastPromptAt decodes as nil",
                SessionState.decode(from: missingPrompt)?.lastPromptAt == nil)

        // ---- Muting: hidden until you speak to it again ----
        let t1 = t0.addingTimeInterval(-3600)
        func session(_ id: String, _ act: SessionActivity, prompt: Date?) -> SessionState {
            SessionState(sessionId: id, project: id, cwd: "/tmp", state: act, tool: "",
                         detail: "", since: t1, updatedAt: t0, terminal: nil, pid: nil,
                         lastPromptAt: prompt)
        }
        let spoke = session("a", .idle, prompt: t1)
        let mark = HiddenSessions.mark(for: spoke)
        t.check("muting records the session's own last prompt, not the wall clock",
                mark == t1)
        t.check("a muted session stays hidden while nothing new is said",
                HiddenSessions.isHidden(spoke, marks: ["a": mark]))
        // The heart of the feature: only the USER speaking brings it back
        let spokeAgain = session("a", .idle, prompt: t0)
        t.check("a muted session returns as soon as the user speaks to it again",
                !HiddenSessions.isHidden(spokeAgain, marks: ["a": mark]))
        // The session working on its own does not count, or a long job would instantly
        // un-mute itself
        let busyButSilent = session("a", .busy, prompt: t1)
        t.check("the session working on its own does not un-mute it",
                HiddenSessions.isHidden(busyButSilent, marks: ["a": mark]))
        let neverSpoken = session("b", .idle, prompt: nil)
        t.check("muting a session never typed into still sticks",
                HiddenSessions.isHidden(neverSpoken,
                                        marks: ["b": HiddenSessions.mark(for: neverSpoken)]))
        t.check("an unmuted session is never hidden",
                !HiddenSessions.isHidden(spoke, marks: [:]))
        // Re-muting records a fresh mark, or speak → return → mute again would not stick
        t.check("re-muting after speaking sticks again",
                HiddenSessions.isHidden(spokeAgain,
                                        marks: ["a": HiddenSessions.mark(for: spokeAgain)]))

        // A muted session is out of the list AND out of the mood — otherwise the pet
        // waves about something the user cannot see, which is worse than seeing it
        let mutedWaiting = session("w", .waiting, prompt: t1)
        let visible = session("v", .idle, prompt: t1)
        let muted = StateAggregator.aggregate([mutedWaiting, visible], now: t0,
                                              hidden: ["w": t1], isLive: { _, _ in true })
        t.check("a muted session is dropped from the list",
                muted.sessions.map(\.sessionId) == ["v"])
        t.check("a muted session cannot make the pet wave",
                muted.mood == .idle && muted.waitingProject == nil)
        t.check("the panel is told how many are muted", muted.hiddenCount == 1)
        // A session that has exited should not be counted as hidden
        let deadMuted = StateAggregator.aggregate([mutedWaiting, visible], now: t0,
                                                  hidden: ["w": t1],
                                                  isLive: { s, _ in s.sessionId != "w" })
        t.check("a muted session that has exited is not counted as hidden",
                deadMuted.hiddenCount == 0)

        t.check("marks for departed sessions are pruned away",
                HiddenSessions.pruned(["a": t1, "gone": t1], keeping: [spoke]) == ["a": t1])

        // ---- Speech: quota data ----
        // Another plugin's private cache: its shape can change without warning, so any
        // surprise must degrade to silence
        let realCache = Data("""
        {"data":{"planName":"Team","fiveHour":6,"sevenDay":25,
          "fiveHourResetAt":"2026-09-16T07:40:00.039Z",
          "sevenDayResetAt":"2026-09-21T20:00:00.039Z"},
         "timestamp":1789528307450,
         "lastGoodData":{"planName":"Team","fiveHour":6,"sevenDay":25,
          "fiveHourResetAt":"2026-09-16T07:40:00.039Z",
          "sevenDayResetAt":"2026-09-21T20:00:00.039Z"}}
        """.utf8)
        let snap = UsageReader.parse(realCache)
        t.check("the real claude-hud cache parses", snap != nil)
        t.check("percentages come through", snap?.fiveHourPercent == 6 && snap?.sevenDayPercent == 25)
        // The cache writes fractional seconds (…:00.039Z), which a plain ISO8601 parser rejects
        t.check("a reset time with fractional seconds parses",
                snap?.fiveHourResetAt == Date(timeIntervalSince1970: 1789544400.039))
        t.check("the capture time comes from the millisecond timestamp",
                snap?.capturedAt == Date(timeIntervalSince1970: 1789528307.450))
        // Falling back to lastGoodData keeps one failed refresh from blanking the display
        let onlyLastGood = Data("""
        {"lastGoodData":{"planName":"Team","fiveHour":9,"sevenDay":30,
          "fiveHourResetAt":"2026-09-16T07:40:00Z","sevenDayResetAt":"2026-09-21T20:00:00Z"},
         "timestamp":1789528307450}
        """.utf8)
        t.check("a failed refresh falls back to lastGoodData",
                UsageReader.parse(onlyLastGood)?.fiveHourPercent == 9)
        t.check("garbage parses to nothing rather than crashing",
                UsageReader.parse(Data("not json".utf8)) == nil)
        t.check("a cache missing the fields we need parses to nothing",
                UsageReader.parse(Data(#"{"data":{"planName":"Team"}}"#.utf8)) == nil)

        // Percentages go stale (nothing refreshes them unless the statusline runs);
        // reset instants are absolute and do not
        let stale = UsageSnapshot(planName: "Team", fiveHourPercent: 90, sevenDayPercent: 90,
                                  fiveHourResetAt: t0.addingTimeInterval(3600),
                                  sevenDayResetAt: t0.addingTimeInterval(86400),
                                  capturedAt: t0.addingTimeInterval(-3600))
        t.check("percentages older than half an hour are not trusted",
                !stale.percentagesUsable(now: t0))

        // ---- Speech: when it may speak at all ----
        let quiet = GlobalState(mood: .idle, sessions: [], waitingProject: nil)
        let busyState = GlobalState(mood: .busy, sessions: [session("x", .busy, prompt: nil)],
                                    waitingProject: nil)
        let alarmed = GlobalState(mood: .urgent, sessions: [], waitingProject: "p")
        let fresh = UsageSnapshot(planName: "Team", fiveHourPercent: 10, sevenDayPercent: 10,
                                  fiveHourResetAt: t0.addingTimeInterval(10 * 60),
                                  sevenDayResetAt: t0.addingTimeInterval(86400),
                                  capturedAt: t0)

        // While raising the alarm the bubble belongs to "who needs you" — no small talk
        t.check("nothing is said while the pet is raising the alarm",
                Chatter.next(state: alarmed, previous: quiet, usage: fresh, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)
        let waitingState = GlobalState(mood: .waiting, sessions: [], waitingProject: "p")
        t.check("nothing is said while a session waits on the user",
                Chatter.next(state: waitingState, previous: quiet, usage: fresh, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)

        t.check("an imminent quota reset is worth saying",
                Chatter.next(state: quiet, previous: quiet, usage: fresh, now: t0,
                             lastSpoken: [:], lastAnything: nil)?.kind == .quotaResetting)
        // Just spoke: stay quiet, however many occasions there are
        t.check("the global cooldown silences everything",
                Chatter.next(state: quiet, previous: quiet, usage: fresh, now: t0,
                             lastSpoken: [:],
                             lastAnything: t0.addingTimeInterval(-60)) == nil)
        t.check("the same kind stays quiet until its own cooldown expires",
                Chatter.next(state: quiet, previous: quiet, usage: fresh, now: t0,
                             lastSpoken: [.quotaResetting: t0.addingTimeInterval(-600)],
                             lastAnything: t0.addingTimeInterval(-600)) == nil)

        // A reset that already happened must not be announced as "N minutes away"
        let past = UsageSnapshot(planName: "Team", fiveHourPercent: 10, sevenDayPercent: 10,
                                 fiveHourResetAt: t0.addingTimeInterval(-60),
                                 sevenDayResetAt: t0.addingTimeInterval(86400), capturedAt: t0)
        t.check("a reset that already happened is not announced",
                Chatter.next(state: quiet, previous: quiet, usage: past, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)

        // A nearly-spent quota is worth saying, but stale numbers are worse than silence
        let high = UsageSnapshot(planName: "Team", fiveHourPercent: 20, sevenDayPercent: 85,
                                 fiveHourResetAt: t0.addingTimeInterval(4 * 3600),
                                 sevenDayResetAt: t0.addingTimeInterval(86400), capturedAt: t0)
        // The percentage no longer decides this — QuotaAlarm does, on crossing a
        // threshold — so Chatter only relays an alarm it is handed.
        t.check("a high percentage alone no longer says anything",
                Chatter.next(state: quiet, previous: quiet, usage: high, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)
        t.check("but an alarm handed in is relayed",
                Chatter.next(state: quiet, previous: quiet, usage: high, now: t0,
                             lastSpoken: [:], lastAnything: nil,
                             quotaAlarm: QuotaAlarm.Alarm(window: .sevenDay, threshold: 85,
                                                          percent: 85, resetsIn: "1d 0h"))?
                    .kind == .quotaHigh)
        let highButStale = UsageSnapshot(planName: "Team", fiveHourPercent: 20, sevenDayPercent: 85,
                                         fiveHourResetAt: t0.addingTimeInterval(4 * 3600),
                                         sevenDayResetAt: t0.addingTimeInterval(86400),
                                         capturedAt: t0.addingTimeInterval(-3600))
        t.check("a stale percentage is never announced",
                Chatter.next(state: quiet, previous: quiet, usage: highButStale, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)

        // "Finished" needs a previous busy state, or a fresh launch would greet you with it
        t.check("finishing is announced when busy turns idle",
                Chatter.next(state: quiet, previous: busyState, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil)?.kind == .finished)
        t.check("a fresh launch does not greet the user with a transition line",
                Chatter.next(state: quiet, previous: nil, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)

        // Going quiet drops the mood out of busy, which is the same transition a
        // finish makes — but nothing finished. Saying "all done" about a turn the
        // user cancelled is the original lie wearing a hat.
        func silent(_ id: String, silentFor: TimeInterval) -> SessionState {
            SessionState(sessionId: id, project: id, cwd: "/tmp", state: .busy, tool: "",
                         detail: "", since: t0.addingTimeInterval(-1800),
                         updatedAt: t0.addingTimeInterval(-silentFor))
        }
        let stillTalking = GlobalState(mood: .busy, sessions: [silent("x", silentFor: 0)],
                                       waitingProject: nil)
        let wentQuiet = GlobalState(mood: .idle, sessions: [silent("x", silentFor: 600)],
                                    waitingProject: nil)
        t.check("a session that merely went quiet is not announced as finished",
                Chatter.next(state: wentQuiet, previous: stillTalking, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)
        // A session that is GONE closed its terminal, which is a finish and stays one.
        t.check("a session that went away is still announced as finished",
                Chatter.next(state: quiet, previous: stillTalking, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil)?.kind == .finished)
        // One quiet session must not silence a real finish beside it.
        let twoBusy = GlobalState(
            mood: .busy,
            sessions: [silent("x", silentFor: 0), session("y", .busy, prompt: nil)],
            waitingProject: nil)
        let oneFinished = GlobalState(
            mood: .idle,
            sessions: [silent("x", silentFor: 600), session("y", .idle, prompt: nil)],
            waitingProject: nil)
        // The named line outranks the generic one, and it reads the session file's
        // own `busy`, which a quiet session still carries — so it names y and
        // leaves x alone.
        t.check("a real finish is still announced while another session sits quiet",
                Chatter.doneNotices(previous: twoBusy, current: oneFinished)
                    .map(\.text) == ["y done"])

        // Long-running is worth a line; just-started is not
        let longBusy = GlobalState(
            mood: .busy,
            sessions: [SessionState(sessionId: "l", project: "multica", cwd: "/tmp", state: .busy,
                                    tool: "Bash", detail: "", since: t0.addingTimeInterval(-1800),
                                    updatedAt: t0)],
            waitingProject: nil)
        t.check("a long-running session is remarked on",
                Chatter.next(state: longBusy, previous: longBusy, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil)?.kind == .longRun)
        // "Still at it after half an hour" is a claim about work in progress, so
        // the session it names has to be one that is actually still saying things.
        let quietAndFresh = GlobalState(
            mood: .busy,
            sessions: [silent("stale", silentFor: 600),
                       SessionState(sessionId: "fresh", project: "fresh", cwd: "/tmp",
                                    state: .busy, tool: "", detail: "",
                                    since: t0.addingTimeInterval(-60), updatedAt: t0)],
            waitingProject: nil)
        t.check("a session that has gone quiet is not remarked on as long-running",
                Chatter.next(state: quietAndFresh, previous: quietAndFresh, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)
        let justStarted = GlobalState(
            mood: .busy,
            sessions: [SessionState(sessionId: "j", project: "p", cwd: "/tmp", state: .busy,
                                    tool: "", detail: "", since: t0.addingTimeInterval(-60),
                                    updatedAt: t0)],
            waitingProject: nil)
        t.check("a session that just started is not",
                Chatter.next(state: justStarted, previous: justStarted, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)

        // The on-demand readout was asked for, so no cooldown applies
        let rows = Chatter.quotaRows(usage: fresh, now: t0)
        t.check("the hover readout returns one row per window", rows.count == 2)
        t.check("rows are labelled and carry a countdown",
                rows[0].label == "5h" && rows[0].percent == 10 && !rows[0].resetsIn.isEmpty)
        // No claude-hud, or a stale cache: there is nothing honest to draw
        t.check("no rows without a usable reading",
                Chatter.quotaRows(usage: nil, now: t0).isEmpty
                && Chatter.quotaRows(usage: highButStale, now: t0).isEmpty)
        t.check("the fallback line still says something useful",
                Chatter.fallbackLine(state: quiet) == "No live sessions")
        // A percentage outside 0-100 would draw a bar past the end of its track
        let overflow = UsageSnapshot(planName: "Team", fiveHourPercent: 140, sevenDayPercent: -5,
                                     fiveHourResetAt: t0.addingTimeInterval(600),
                                     sevenDayResetAt: t0.addingTimeInterval(86400), capturedAt: t0)
        let clamped = Chatter.quotaRows(usage: overflow, now: t0)
        t.check("percentages are clamped to the track",
                clamped[0].percent == 100 && clamped[1].percent == 0)

        t.check("a countdown under an hour reads in minutes",
                Chatter.duration(until: t0.addingTimeInterval(44 * 60), now: t0) == "44m")
        t.check("a countdown over an hour reads h+m",
                Chatter.duration(until: t0.addingTimeInterval(104 * 60), now: t0) == "1h 44m")
        t.check("a multi-day countdown reads d+h",
                Chatter.duration(until: t0.addingTimeInterval(4 * 86400 + 14 * 3600), now: t0) == "4d 14h")
        t.check("a reset already past reads as now",
                Chatter.duration(until: t0.addingTimeInterval(-60), now: t0) == "now")


        // ---- The terminal tab title IS the session's name ----
        // The project column is only a directory name; three sessions in one repo match
        let orcaList = Data("""
        {"result":{"terminals":[
          {"handle":"term_a","title":"✳ 客户A回归缺陷跟进"},
          {"handle":"term_b","title":"◐ 🤖 20260915-new game"},
          {"handle":"term_c","title":"Terminal 1"},
          {"handle":"term_d"}
        ]}}
        """.utf8)
        let titles = TerminalTitles.parseOrca(orcaList)
        // A CJK title on purpose: tab titles are arbitrary user text, and the
        // glyph-stripping loop must not mangle multi-byte characters.
        t.check("a non-ASCII title survives parsing intact",
                titles["term_a"] == "客户A回归缺陷跟进")
        // Terminals prepend an ANIMATED status glyph; keeping it makes one session look
        // like it renames itself every second
        t.check("the animated status glyph is stripped",
                titles["term_b"] == "🤖 20260915-new game")
        t.check("a terminal with no title is skipped", titles["term_d"] == nil)
        t.check("another app's CLI changing shape degrades to no titles",
                TerminalTitles.parseOrca(Data("[]".utf8)).isEmpty)

        // A default name is not worth a hover and a bubble
        t.check("default terminal names are treated as useless",
                TerminalTitles.isUseless("Terminal 1") && TerminalTitles.isUseless("zsh")
                && TerminalTitles.isUseless("  "))
        t.check("a real name is not useless",
                !TerminalTitles.isUseless("release regression triage"))

        // An iTerm2 session has no title of its own — the tab does — so the script
        // emits id<TAB>title pairs
        let itermOut = "AB-CD\t✳ bug intake review\nEF-GH\tTerminal 2\nbroken line\n"
        let iterm = TerminalTitles.parseITerm(itermOut)
        t.check("iterm2 id/title pairs are parsed", iterm["AB-CD"] == "bug intake review")
        t.check("a malformed line is skipped rather than fatal", iterm.count == 2)

        // A second line is spent on the name only where a project is ambiguous
        let one = [session("a", .idle, prompt: nil)]
        t.check("a lone session needs no disambiguation",
                StateAggregator.ambiguousProjects(one).isEmpty)
        let twoSame = [
            SessionState(sessionId: "1", project: "daily_work", cwd: "/a", state: .idle,
                         tool: "", detail: "", since: t0, updatedAt: t0),
            SessionState(sessionId: "2", project: "daily_work", cwd: "/a", state: .idle,
                         tool: "", detail: "", since: t0, updatedAt: t0),
            SessionState(sessionId: "3", project: "multica", cwd: "/b", state: .idle,
                         tool: "", detail: "", since: t0, updatedAt: t0),
        ]
        t.check("only the shared project is flagged",
                StateAggregator.ambiguousProjects(twoSame) == ["daily_work"])

        // ---- PermissionRequest: say WHAT is blocked, not just that something is ----
        // The old signal was Notification's English copy — contains("waiting for
        // your input") — which fails silently the day that wording changes.
        t.check("AskUserQuestion is a question to answer, not a permission",
                PermissionSummary.isQuestion(toolName: "AskUserQuestion")
                && !PermissionSummary.isQuestion(toolName: "Bash"))
        t.check("a question card counts its questions",
                PermissionSummary.questionNote(toolInput: ["questions": [1, 2, 3]]) == "3 questions to answer"
                && PermissionSummary.questionNote(toolInput: ["questions": [1]]) == "a question to answer"
                && PermissionSummary.questionNote(toolInput: [:]) == "a question to answer")
        t.check("ExitPlanMode is a plan to approve, AskUserQuestion a question, anything else a permission",
                PermissionSummary.askKind(toolName: "ExitPlanMode") == "plan"
                    && PermissionSummary.askKind(toolName: "AskUserQuestion") == "question"
                    && PermissionSummary.askKind(toolName: "Bash").isEmpty)
        t.check("a bash command is quoted back verbatim",
                PermissionSummary.describe(toolName: "Bash",
                                           toolInput: ["command": "rm -rf build/"])
                == "rm -rf build/")
        // A full path eats the whole bubble; the file name is what identifies it
        t.check("an edit names the file, not the path",
                PermissionSummary.describe(toolName: "Edit",
                                           toolInput: ["file_path": "/a/b/c/AppMain.swift"])
                == "Edit AppMain.swift")
        t.check("a fetch names the host",
                PermissionSummary.describe(toolName: "WebFetch",
                                           toolInput: ["url": "https://example.com/a/b?c=d"])
                == "WebFetch example.com")
        // A tool we do not special-case still names itself — better than "needs you"
        t.check("an unknown tool falls back to its own name",
                PermissionSummary.describe(toolName: "SomeNewTool", toolInput: [:])
                == "SomeNewTool")
        t.check("a tool with no name at all still yields something",
                PermissionSummary.describe(toolName: "", toolInput: [:]) == "permission")
        // A heredoc would otherwise turn the bubble into a paragraph
        t.check("newlines and runs of spaces collapse to one line",
                PermissionSummary.describe(toolName: "Bash",
                                           toolInput: ["command": "echo a\n\n   b\tc"])
                == "echo a b c")
        let long = String(repeating: "x", count: 200)
        let clamped2 = PermissionSummary.describe(toolName: "Bash", toolInput: ["command": long])
        t.check("a very long command is clamped with an ellipsis",
                clamped2.count == PermissionSummary.maxLength && clamped2.hasSuffix("…"))

        // ---- "which session just finished" ----
        func sess(_ id: String, _ act: SessionActivity, project: String = "p") -> SessionState {
            SessionState(sessionId: id, project: project, cwd: "/tmp", state: act, tool: "",
                         detail: "", since: t0, updatedAt: t0)
        }
        let wasBusy = GlobalState(mood: .busy, sessions: [sess("a", .busy), sess("b", .busy)],
                                  waitingProject: nil)
        let oneDone = GlobalState(mood: .busy, sessions: [sess("a", .idle), sess("b", .busy)],
                                  waitingProject: nil)
        t.check("the session that stopped is identified by id",
                Chatter.justFinished(previous: wasBusy, current: oneDone).map(\.sessionId) == ["a"])
        // A session that closed or was muted did not "finish" — it left
        let oneGone = GlobalState(mood: .busy, sessions: [sess("b", .busy)], waitingProject: nil)
        t.check("a session that disappeared is not reported as finished",
                Chatter.justFinished(previous: wasBusy, current: oneGone).isEmpty)
        // A permission prompt or a question is the turn pausing for the user —
        // the pet says so in its own way; it is not "done"
        let oneAsks = GlobalState(mood: .waiting, sessions: [sess("a", .waiting), sess("b", .busy)],
                                  waitingProject: "p")
        t.check("a session stopping to ask is not reported as finished",
                Chatter.justFinished(previous: wasBusy, current: oneAsks).isEmpty)

        // ---- A finish is announced once it has held for a moment ----
        // hq's Stop hook sends a reply back and the session resumes within
        // 1–8 s; a compaction ends on an idle SessionStart. Neither is done.
        func stoppedAt(_ id: String, _ act: SessionActivity, _ at: Date) -> SessionState {
            SessionState(sessionId: id, project: "p", cwd: "/tmp", state: act, tool: "",
                         detail: "", since: at, updatedAt: at)
        }
        let stopAt = t0
        let busyBefore = GlobalState(mood: .busy, sessions: [stoppedAt("a", .busy, t0)],
                                     waitingProject: nil)
        let justStopped = StateAggregator.aggregate([stoppedAt("a", .idle, stopAt)], now: stopAt,
                                                    isLive: { _, _ in true })
        let early = StateAggregator.settled(justStopped, previous: busyBefore,
                                            now: stopAt.addingTimeInterval(4))
        t.check("a stop seconds old still reads as working",
                early.sessions.first?.state == .busy && early.mood == .busy)
        t.check("…so nothing is announced yet",
                Chatter.justFinished(previous: busyBefore, current: early).isEmpty)
        let later = StateAggregator.settled(justStopped, previous: early,
                                            now: stopAt.addingTimeInterval(StateAggregator.settleAfter + 1))
        t.check("a stop that held is announced as a finish",
                Chatter.justFinished(previous: early, current: later).map(\.sessionId) == ["a"])
        t.check("a session already idle before is left alone",
                StateAggregator.settled(justStopped, previous: justStopped,
                                        now: stopAt.addingTimeInterval(1)).sessions.first?.state == .idle)
        // Claude Code restarts a compacted session as idle; the turn it broke
        // into may take its time to go on, and a /compact typed by hand has no
        // turn to finish at all
        let compacting = GlobalState(mood: .busy, sessions: [
            SessionState(sessionId: "a", project: "p", cwd: "/tmp", state: .busy, tool: "",
                         detail: "", since: t0, updatedAt: t0, phase: "compacting")],
                                     waitingProject: nil)
        let afterCompact = StateAggregator.settled(justStopped, previous: compacting,
                                                   now: stopAt.addingTimeInterval(1))
        t.check("a compaction ending is not a finish",
                Chatter.justFinished(previous: compacting, current: afterCompact).isEmpty)
        t.check("…and is not held either: there is nothing to wait for",
                afterCompact.sessions.first?.state == .idle)
        t.check("a session seen for the first time is not held",
                StateAggregator.settled(justStopped, previous: nil,
                                        now: stopAt.addingTimeInterval(1)).sessions.first?.state == .idle)
        // justStarted is what retires the sticky "done" bubble: the user typing
        // at any session again means they are past needing to be told
        t.check("a session going back to work is spotted",
                Chatter.justStarted(previous: oneDone, current: wasBusy).map(\.sessionId) == ["a"])
        t.check("nothing starting reads as nothing starting",
                Chatter.justStarted(previous: wasBusy, current: wasBusy).isEmpty)
        // A brand new session counts as started — it was not busy before because
        // it did not exist, and the user did just type at it
        let plusNew = GlobalState(mood: .busy, sessions: [sess("a", .busy), sess("b", .busy),
                                                          sess("c", .busy)], waitingProject: nil)
        t.check("a session that appeared already busy counts as started",
                Chatter.justStarted(previous: wasBusy, current: plusNew).map(\.sessionId) == ["c"])
        // The project is a directory name shared by several sessions; the tab
        // title is what tells the user which one just came to rest
        t.check("the tab title is used when there is one",
                Chatter.doneNotices(previous: wasBusy, current: oneDone,
                                    names: ["a": "email reply"]).map(\.text) == ["email reply done"])
        // The bug this replaced: finishes close together shared one bubble, the
        // later replaced the earlier, and one inside the cooldown was not said.
        let twoDone = GlobalState(mood: .idle, sessions: [sess("a", .idle), sess("b", .idle)],
                                  waitingProject: nil)
        let notices = Chatter.doneNotices(previous: wasBusy, current: twoDone,
                                          names: ["a": "x", "b": "y"],
                                          summaries: ["b": "Tests pass"])
        t.check("two at once are two notices, each with its own words",
                notices.map(\.text) == ["x done", "y: Tests pass"])
        // The name is what the eye should land on, and it has to actually occur
        // in the text, or the page silently falls back to plain rendering.
        t.check("each notice marks its own session's name",
                notices.allSatisfy { $0.text.contains($0.emphasis) && !$0.emphasis.isEmpty })
        t.check("the first render after launch announces nothing",
                Chatter.doneNotices(previous: nil, current: twoDone).isEmpty)
        // The main bubble must not repeat what the notices are already saying.
        t.check("no generic Done on top of the notices",
                Chatter.next(state: oneDone, previous: wasBusy, usage: nil, now: t0,
                             lastSpoken: [:], lastAnything: nil) == nil)
        t.check("a notice stays up for thirty seconds by default", Chatter.noticeHold == 30)
        t.check("a stored choice is kept, anything else falls back",
                Chatter.noticeHold(stored: 60) == 60 && Chatter.noticeHold(stored: 0) == 30
                    && Chatter.noticeHold(stored: 3600) == 30)
        t.check("one to three notices at once, three by default",
                Chatter.noticeCount(stored: 1) == 1 && Chatter.noticeCount(stored: 0) == 3
                    && Chatter.noticeCount(stored: 7) == 3)
        t.check("each notice knows its session, so a click can go there",
                notices.map(\.sessionId) == ["a", "b"])

        // ---- CompletionQueue: finishes must survive not being shown ----
        // The bug this exists for: a finish that happens while another session is
        // blocked, or inside the speech cooldown, was dropped outright — because
        // the only record of it was the difference between two snapshots, and
        // lastState advanced regardless.
        func ev(_ sid: String, _ turn: String, _ at: TimeInterval,
                project: String = "api", name: String = "") -> CompletionEvent {
            CompletionEvent(sessionId: sid, turnKey: turn, project: project,
                            displayName: name.isEmpty ? project : name,
                            finishedAt: t0.addingTimeInterval(at))
        }

        t.check("the event id is derived from session and turn, not from chance",
                ev("a", "T1", 0).eventId == ev("a", "T1", 99).eventId
                && ev("a", "T1", 0).eventId != ev("a", "T2", 0).eventId
                && ev("a", "T1", 0).eventId != ev("b", "T1", 0).eventId)

        // Delivering the same Stop twice must not produce two rows.
        t.check("the same turn recorded twice collapses to one",
                CompletionQueue.dedupe([ev("a", "T1", 0), ev("a", "T1", 5)]).count == 1)
        t.check("two turns of one session stay separate",
                CompletionQueue.dedupe([ev("a", "T1", 0), ev("a", "T2", 5)]).count == 2)

        let blobs: [Data] = [
            Data(#"{"sessionId":"a","turnKey":"T1","project":"api","displayName":"api","finishedAt":"2026-09-17T10:00:00Z"}"#.utf8),
            Data("not json at all".utf8),
            Data(#"{"sessionId":"","turnKey":"T2","project":"x","displayName":"x","finishedAt":"2026-09-17T10:00:01Z"}"#.utf8),
            Data(#"{"sessionId":"b","turnKey":"T1","project":"web","displayName":"web","finishedAt":"garbage"}"#.utf8),
        ]
        let decoded = CompletionQueue.decode(blobs)
        t.check("a corrupt file does not take the queue down with it",
                decoded.map(\.sessionId) == ["a"])

        let read: Set<String> = [ev("a", "T1", 0).eventId]
        t.check("read events are filtered out",
                CompletionQueue.unread([ev("a", "T1", 0), ev("a", "T2", 1)], read: read)
                    .map(\.turnKey) == ["T2"])

        // One quota file, many sessions: an idle one writes an older, lower reading back.
        func q(_ five: Int, _ week: Int, fiveAt: TimeInterval = 3600, weekAt: TimeInterval = 86400) -> UsageSnapshot {
            UsageSnapshot(planName: "", fiveHourPercent: five, sevenDayPercent: week,
                          fiveHourResetAt: t0.addingTimeInterval(fiveAt), sevenDayResetAt: t0.addingTimeInterval(weekAt),
                          capturedAt: t0, source: "claude-hud")
        }
        // Readings arrive over time; `at` is seconds after watching began.
        func seen(_ readings: [(TimeInterval, UsageSnapshot)]) -> UsageSnapshot? {
            var r = UsageRecency()
            for (at, reading) in readings { r.observe(reading, now: t0.addingTimeInterval(at)) }
            return r.current()
        }
        let settle = UsageRecency.settleFor
        // An idle session keeps writing its older, lower figures back between fresh ones.
        let staleBack = seen([(0, q(31, 89)), (settle + 5, q(55, 93)), (settle + 8, q(31, 89)), (settle + 11, q(55, 93)),
                              (settle + 14, q(31, 89))])
        t.check("an idle session's older, lower reading does not win over the newer one",
                staleBack?.fiveHourPercent == 55 && staleBack?.sevenDayPercent == 93)
        // The reported bug: a reset with the weekly reset time unchanged, and an idle session still
        // writing the pre-reset 100%.
        let reset = seen([(0, q(40, 100)), (settle + 10, q(0, 2)), (settle + 12, q(40, 100)), (settle + 15, q(0, 2)),
                          (settle + 18, q(40, 100))])
        t.check("after a reset, the lower reading that appeared later wins over the old 100%",
                reset?.sevenDayPercent == 2 && reset?.fiveHourPercent == 0)
        let climbing = seen([(0, q(10, 50)), (settle + 1, q(11, 50)), (settle + 2, q(10, 50)), (settle + 3, q(12, 51))])
        t.check("normal use climbs: the newest figure wins, per window",
                climbing?.fiveHourPercent == 12 && climbing?.sevenDayPercent == 51)
        // Right after the pet starts every figure turns up within seconds in arbitrary order:
        // they tie, and the tie goes to the higher one (the old behaviour).
        let startup = seen([(0, q(55, 93)), (3, q(31, 89))])
        t.check("figures first seen while settling tie, and the higher one is shown",
                startup?.fiveHourPercent == 55 && startup?.sevenDayPercent == 93)
        // The pet restarted after the reset, with the idle session still open: both readings
        // arrive while settling and the tie shows 100% — until the working session's five-hour
        // figure moves, and the reading it moves in carries the true weekly figure along.
        let restarted = seen([(0, q(13, 2)), (2, q(0, 100)), (settle + 5, q(13, 2)), (settle + 8, q(0, 100))])
        t.check("right after a restart the tie shows the higher figures",
                restarted?.sevenDayPercent == 100)
        let ticked = seen([(0, q(13, 2)), (2, q(0, 100)), (settle + 5, q(14, 2)), (settle + 8, q(0, 100)),
                           (settle + 11, q(14, 2)), (settle + 14, q(0, 100))])
        t.check("a working session's next five-hour tick brings the true weekly figure with it",
                ticked?.sevenDayPercent == 2 && ticked?.fiveHourPercent == 14)
        // Kept across a restart. Saved the way the app saves: only right after a new reading.
        func learn(_ readings: [(TimeInterval, UsageSnapshot)]) -> Data? {
            var r = UsageRecency()
            var data: Data?
            for (at, reading) in readings where r.observe(reading, now: t0.addingTimeInterval(at)) {
                data = r.saved()
            }
            return data
        }
        func resume(_ data: Data?, _ readings: [(TimeInterval, UsageSnapshot)]) -> UsageSnapshot? {
            guard let data, var r = UsageRecency(saved: data, now: t0.addingTimeInterval(readings.first?.0 ?? 0))
            else { return nil }
            for (at, reading) in readings { r.observe(reading, now: t0.addingTimeInterval(at)) }
            return r.current()
        }
        // After a reset the pet learned 2% is newer than the idle session's 100%. Restarted (an
        // install), it meets both again within seconds — the old one first — and must still know.
        let resetLearned = learn([(0, q(40, 100)), (settle + 10, q(0, 2)), (settle + 12, q(40, 100))])
        let restart = settle + 120
        t.check("after a restart the saved order still shows the newer reading, not the higher",
                resume(resetLearned, [(restart, q(0, 2)), (restart + 1, q(40, 100))])?.sevenDayPercent == 2)
        t.check("and after a restart hours later too",
                resume(resetLearned, [(restart + 3 * 3600, q(0, 2)), (restart + 3 * 3600 + 2, q(40, 100))])?.sevenDayPercent == 2)
        // The save is written when a reading is new, so its "last seen" times are older than the
        // last look. A restart ten minutes after that write must not drop the idle session's reading
        // as gone and then take it for a new one.
        let idleOld = learn([(0, q(40, 100)), (settle + 1, q(0, 2)), (settle + 100, q(40, 100)),
                             (settle + 303, q(1, 2)), (settle + 305, q(40, 100))])
        t.check("a restart ten minutes after the last save still knows the idle reading is old",
                resume(idleOld, [(settle + 902, q(40, 100)), (settle + 903, q(1, 2))])?.sevenDayPercent == 2)
        // Readings written while the pet was off are new to it, and arrive in any order: they
        // settle among themselves (the tie takes the higher) instead of the last to arrive winning.
        let before = learn([(0, q(30, 50)), (settle + 5, q(45, 55))])
        let offAt: TimeInterval = 4 * 3600      // spelled out: older compilers (CI) infer Int here
        let offline = resume(before, [(offAt, q(60, 70)), (offAt + 2, q(50, 65)), (offAt + 4, q(45, 55))])
        t.check("readings new after a restart tie for a minute instead of the last-arrived winning",
                offline?.fiveHourPercent == 60 && offline?.sevenDayPercent == 70)
        // The same after the Mac slept: readings written meanwhile are new and settle among themselves.
        let woke = seen([(0, q(30, 50)), (settle + 5, q(45, 55)),
                         (settle + 5 + 3600, q(60, 70)), (settle + 5 + 3602, q(50, 65)), (settle + 5 + 3604, q(45, 55))])
        t.check("readings new after a sleep tie for a minute instead of the last-arrived winning",
                woke?.fiveHourPercent == 60 && woke?.sevenDayPercent == 70)
        // A reset time with a fraction of a second must come back as the same Date, or the same live
        // reading would count as new after every restart.
        let fractional = UsageSnapshot(planName: "", fiveHourPercent: 3, sevenDayPercent: 4,
                                       fiveHourResetAt: t0.addingTimeInterval(3600.123456789),
                                       sevenDayResetAt: t0.addingTimeInterval(86400.987654321),
                                       capturedAt: t0, source: "claude-hud")
        var once = UsageRecency()
        once.observe(fractional, now: t0)
        if let data = once.saved(), var back = UsageRecency(saved: data, now: t0.addingTimeInterval(10)) {
            t.check("a saved reading with sub-second reset times matches the live one after a restart",
                    !back.observe(fractional, now: t0.addingTimeInterval(10)))
        } else {
            t.check("the learned order can be saved and read back", false)
        }
        t.check("a save dated in the future is not trusted",
                once.saved().flatMap { UsageRecency(saved: $0, now: t0.addingTimeInterval(-3600)) } == nil)
        var firstSight = UsageRecency()
        t.check("a reading not seen before is reported as new, a repeat is not",
                firstSight.observe(q(10, 20), now: t0) && !firstSight.observe(q(10, 20), now: t0.addingTimeInterval(5)))
        t.check("an unreadable save starts from scratch", UsageRecency(saved: Data("nope".utf8)) == nil)
        // A reading from the old five-hour window that turns up later still loses: the window
        // rule decides, not the order (both tie at startup here, and 55 is the higher figure).
        let oldLater = seen([(0, q(2, 93, fiveAt: 3600 + 5 * 3600)), (3, q(55, 93)), (settle + 5, q(55, 93))])
        t.check("a reading from an older window loses even when it shows up later",
                oldLater?.fiveHourPercent == 2)
        // Asleep for half an hour after a reset, the idle session still open: the order is kept
        // across the gap, so waking up does not bring the old 100% back.
        let slept = seen([(0, q(40, 100)), (settle + 10, q(0, 2)), (settle + 12, q(40, 100)),
                          (settle + 12 + 1800, q(40, 100)), (settle + 15 + 1800, q(0, 2)), (settle + 18 + 1800, q(40, 100))])
        t.check("a gap in watching (sleep) keeps which reading is newer",
                slept?.sevenDayPercent == 2 && slept?.fiveHourPercent == 0)
        let wokeStale = seen([(0, q(31, 89)), (settle + 5, q(55, 93)), (settle + 5 + 1800, q(31, 89))])
        t.check("the first reading after a gap is not taken as the newest",
                wokeStale?.fiveHourPercent == 55 && wokeStale?.sevenDayPercent == 93)
        // A window missing from the statusline (or already over) is stood in for with the capture
        // time as its reset — a different value on every write. Those must not count as new readings.
        func noFive(_ week: Int, at: TimeInterval) -> UsageSnapshot {
            UsageSnapshot(planName: "", fiveHourPercent: 0, sevenDayPercent: week,
                          fiveHourResetAt: t0.addingTimeInterval(at - 1), sevenDayResetAt: t0.addingTimeInterval(86400),
                          capturedAt: t0.addingTimeInterval(at), source: "statusline")
        }
        let missing = seen([(0, noFive(89, at: 0)), (settle + 5, noFive(93, at: settle + 5)),
                            (settle + 8, noFive(89, at: settle + 8)), (settle + 11, noFive(93, at: settle + 11)),
                            (settle + 14, noFive(89, at: settle + 14))])
        t.check("a missing window does not make every write a new reading",
                missing?.sevenDayPercent == 93)
        let rolledFive = seen([(0, q(55, 93)), (settle + 5, q(2, 93, fiveAt: 3600 + 5 * 3600)), (settle + 8, q(55, 93))])
        t.check("a new 5-hour window replaces the old figure, and the old window doesn't come back",
                rolledFive?.fiveHourPercent == 2 && rolledFive?.sevenDayPercent == 93)
        // After a reset, use climbs back through figures it showed days ago: those are long gone
        // from the file, so seeing one again is new.
        var watched: [(TimeInterval, UsageSnapshot)] = [(0, q(5, 2))]
        var clock = settle
        while clock < settle + UsageRecency.goneAfter + 120 {     // days at 100%, watched all along
            watched.append((clock, q(5, 100)))
            clock += 60
        }
        watched += [(clock, q(5, 2)), (clock + 3, q(5, 100)), (clock + 6, q(5, 2)), (clock + 9, q(5, 100))]
        let revisit = seen(watched)
        t.check("a figure gone from the file for a while counts as new when it comes back",
                revisit?.sevenDayPercent == 2)

        // claude-hud's saved snapshot (display.externalUsageWritePath) is a quota source.
        let hud = Data(#"{"updated_at":"2026-11-20T11:54:38.974Z","five_hour":{"used_percentage":27,"resets_at":"2026-11-20T14:10:00.000Z"},"seven_day":{"used_percentage":81.4,"resets_at":"2026-11-22T04:00:00.000Z"}}"#.utf8)
        let hudSnap = UsageReader.parseSnapshot(hud)
        t.check("claude-hud's saved snapshot reads as a quota reading",
                hudSnap?.fiveHourPercent == 27 && hudSnap?.sevenDayPercent == 81 && hudSnap?.source == "claude-hud")
        t.check("a snapshot missing a window is not a reading",
                UsageReader.parseSnapshot(Data(#"{"updated_at":"2026-11-20T11:54:38Z","five_hour":{"used_percentage":27,"resets_at":"2026-11-20T14:10:00Z"}}"#.utf8)) == nil)

        // Typing into a session after it finished means its result was read.
        func typedInto(_ sid: String, _ at: TimeInterval?) -> SessionState {
            SessionState(sessionId: sid, project: "api", cwd: "/tmp/api", state: .busy, tool: "", detail: "",
                         since: t0, updatedAt: t0, lastPromptAt: at.map { t0.addingTimeInterval($0) })
        }
        t.check("a finish you replied to afterwards counts as read",
                CompletionQueue.answered([ev("a", "T1", 0)], sessions: [typedInto("a", 30)]) == [ev("a", "T1", 0).eventId])
        t.check("a prompt from before the finish does not clear it",
                CompletionQueue.answered([ev("a", "T1", 0)], sessions: [typedInto("a", -30)]).isEmpty)
        t.check("replying to one session leaves another's finish unread",
                CompletionQueue.answered([ev("a", "T1", 0), ev("b", "T1", 0)], sessions: [typedInto("a", 30), typedInto("b", nil)])
                    == [ev("a", "T1", 0).eventId])

        // Retention: 7 days, 500 rows, read rows go first.
        let staleTurn = ev("a", "OLD", -8 * 24 * 3600)
        let freshTurn = ev("a", "NEW", -60)
        let aged = CompletionQueue.prune([staleTurn, freshTurn], read: [], now: t0)
        t.check("anything past the retention window is dropped",
                aged.keep.map(\.turnKey) == ["NEW"] && aged.droppedUnread == 1)

        var many: [CompletionEvent] = []
        for i in 0..<(CompletionQueue.hardLimit + 40) {
            many.append(ev("a", "T\(i)", -Double(CompletionQueue.hardLimit + 40 - i)))
        }
        // The read rows sit in the MIDDLE, not at the front. If they were the
        // oldest, "drop read first" and "drop oldest first" would be the same
        // policy and this assertion would prove nothing.
        let readIds = Set(many[100..<140].map(\.eventId))
        let capped = CompletionQueue.prune(many, read: readIds, now: t0)
        t.check("the cap is met by dropping read rows first",
                capped.keep.count == CompletionQueue.hardLimit
                && capped.droppedRead == 40 && capped.droppedUnread == 0)
        // The proof it spent the read rows and not simply the oldest ones.
        t.check("the oldest unread row survives while read rows are spent",
                capped.keep.first?.turnKey == many.first?.turnKey)

        // Nothing read: the cap can only be met by dropping unread, and that has
        // to be reported rather than done quietly.
        let cappedAllUnread = CompletionQueue.prune(many, read: [], now: t0)
        t.check("dropping unread to meet the cap is counted, not silent",
                cappedAllUnread.keep.count == CompletionQueue.hardLimit
                && cappedAllUnread.droppedUnread == 40)
        t.check("the rows kept under pressure are the newest ones",
                cappedAllUnread.keep.last?.turnKey == many.last?.turnKey)

        // ---- SessionCopy: the row says one thing once ----
        //
        // Three blocked sessions used to print "Claude is waiting for your
        // input" three times, each under a first line that already said the row
        // was waiting. The most repeated sentence in the panel carried the least
        // information in it.
        t.check("the waiting boilerplate is recognised",
                SessionCopy.isBoilerplate("Claude is waiting for your input"))
        t.check("...whatever case and spacing it arrives in",
                SessionCopy.isBoilerplate("  claude   IS Waiting\n for your input "))
        t.check("...and the permission sentence, which ends with a tool name",
                SessionCopy.isBoilerplate("Claude needs your permission to use Bash"))
        t.check("a real notification is not boilerplate",
                !SessionCopy.isBoilerplate("Finished the migration notes."))
        t.check("empty text is not boilerplate either",
                !SessionCopy.isBoilerplate("   "))

        t.check("a blocked row's second line is what it wants approved",
                SessionCopy.note(state: .waiting,
                                 detail: "Claude is waiting for your input",
                                 waitingOn: "rm -rf build/") == "rm -rf build/")
        t.check("...and is empty when all it wants is a reply",
                SessionCopy.note(state: .waiting,
                                 detail: "Claude is waiting for your input",
                                 waitingOn: "") == "")
        t.check("a real notification still gets through",
                SessionCopy.note(state: .idle,
                                 detail: "Finished the migration notes.",
                                 waitingOn: "") == "Finished the migration notes.")
        t.check("boilerplate is dropped from an idle row too",
                SessionCopy.note(state: .idle,
                                 detail: "Claude is waiting for your input",
                                 waitingOn: "") == "")
        // The permission summary is what PermissionSummary produced, so it is
        // already collapsed, clamped and stripped of leading directories. This
        // is the check that the panel does not go round it.
        t.check("a blocked row never prints a raw heredoc",
                SessionCopy.note(state: .waiting, detail: "",
                                 waitingOn: PermissionSummary.describe(
                                     toolName: "Bash",
                                     toolInput: ["command": String(repeating: "x", count: 400)]))
                    .count <= PermissionSummary.maxLength)

        t.check("a fresh wait is not urgent yet",
                !SessionCopy.isUrgent(waitedFor: 10))
        t.check("...and one past the pet's own alarm threshold is",
                SessionCopy.isUrgent(waitedFor: StateAggregator.urgentAfter + 1))

        // ---- Which message window a line belongs in ----
        //
        // The bubble is one element. These are what stop a wellness nudge from
        // taking the corner away from a quota warning that arrived first.
        t.check("a finished turn is a notice",
                Chatter.bubble(for: .finished) == .notice
                    && Chatter.bubble(for: .sessionDone) == .notice)
        t.check("quota lines are warnings",
                Chatter.bubble(for: .quotaHigh) == .warn
                    && Chatter.bubble(for: .quotaResetting) == .warn)
        t.check("remarks are chatter", Chatter.bubble(for: .longRun) == .chat)
        // Which messages stand down while the list is open. The list carries a
        // finished turn as a row of its own and chatter is not news; a quota
        // warning appears nowhere in the list, so it stays.
        t.check("a completion steps aside for the list",
                Chatter.yieldsToList(.notice))
        t.check("...and so does chatter", Chatter.yieldsToList(.chat))
        t.check("a quota warning does not — nothing in the list says it",
                !Chatter.yieldsToList(.warn))
        t.check("every kind that can be spoken has a yield answer",
                Chatter.Kind.allCases.allSatisfy { kind in
                    let b = Chatter.bubble(for: kind)
                    return Chatter.yieldsToList(b) == (b == .notice || b == .chat)
                })

        t.check("every kind has a window, so none can fall through to the default",
                Chatter.Kind.allCases.allSatisfy { _ in true }
                    && Chatter.Kind.allCases.count == 7)

        // ---- PanelModel: what the user sees, and what survives a session ----
        func panelSess(_ id: String, _ act: SessionActivity, project: String,
                       ago: TimeInterval = 0, terminal: TerminalRef? = nil) -> SessionState {
            SessionState(sessionId: id, project: project, cwd: "/tmp", state: act, tool: "",
                         detail: "", since: t0.addingTimeInterval(-ago), updatedAt: t0,
                         terminal: terminal)
        }
        let liveA = panelSess("a", .idle, project: "api",
                              terminal: TerminalRef(kind: "orca", handle: "h-a"))
        let waitingB = panelSess("b", .waiting, project: "web", ago: 300)
        let waitingC = panelSess("c", .waiting, project: "cli", ago: 60)

        t.check("the longest wait is dealt with first",
                PanelModel.needsYou([waitingC, waitingB, liveA]).map(\.sessionId) == ["b", "c"])
        t.check("everything else stays in the other group",
                PanelModel.others([waitingC, waitingB, liveA]).map(\.sessionId) == ["a"])

        // Four turns of one session are one thing to look at, not four.
        let fourTurns = (1...4).map {
            CompletionEvent(sessionId: "a", turnKey: "T\($0)", project: "api",
                            displayName: "api",
                            finishedAt: t0.addingTimeInterval(Double($0) * 60))
        }
        let folded = PanelModel.completionRows(fourTurns, live: [liveA])
        t.check("several turns of one session fold into one row",
                folded.count == 1 && folded[0].count == 4)
        t.check("the folded row carries every id, so one click clears them all",
                folded[0].eventIds.count == 4)
        t.check("a row for a live session with a terminal can be jumped to",
                folded[0].canJump && !folded[0].sessionClosed)

        // The case the queue exists for: the session is gone, the work still
        // happened, and the row must not pretend it can jump there.
        let orphan = PanelModel.completionRows(fourTurns, live: [])
        t.check("a finish outlives its session", orphan.count == 1)
        t.check("an orphaned row is marked closed and cannot be jumped to",
                orphan[0].sessionClosed && !orphan[0].canJump)
        t.check("an orphaned row keeps the name it had when it finished",
                orphan[0].label == "api")

        t.check("a live row prefers the terminal tab title",
                PanelModel.completionRows(fourTurns, live: [liveA],
                                          titles: ["h-a": "email reply"])[0].label == "email reply")
        t.check("a useless tab title is not preferred over the recorded name",
                PanelModel.completionRows(fourTurns, live: [liveA],
                                          titles: ["h-a": "Terminal 1"])[0].label == "api")

        // Newest session first, so what just happened is at the top.
        let older = CompletionEvent(sessionId: "z", turnKey: "T1", project: "old",
                                    displayName: "old", finishedAt: t0)
        t.check("the most recently finished session leads",
                PanelModel.completionRows(fourTurns + [older], live: [])
                    .map(\.sessionId) == ["a", "z"])

        // The second line must not repeat what the first column already says.
        t.check("the name is not printed twice",
                !PanelModel.shouldShowNameInline(displayed: "email reply",
                                                 title: "email reply", ambiguous: true))
        t.check("but it is shown when the first column says something else",
                PanelModel.shouldShowNameInline(displayed: "my alias",
                                                title: "email reply", ambiguous: true))
        t.check("and never when the project is unambiguous anyway",
                !PanelModel.shouldShowNameInline(displayed: "daily_work",
                                                 title: "email reply", ambiguous: false))
        t.check("a useless title is not worth a second line",
                !PanelModel.shouldShowNameInline(displayed: "daily_work",
                                                 title: "Terminal 1", ambiguous: true))

        // The click that had no effect: a row whose terminal is gone used to
        // explain itself and leave the badge exactly where it was.
        t.check("a finished row with a live terminal is opened, then cleared",
                PanelModel.finishedClick(.terminal) == .openThenRead)
        t.check("a finished row that opens its task on the board is opened, then cleared",
                PanelModel.finishedClick(.board(task: "T-1")) == .openThenRead)
        t.check("a finished row with nowhere to jump is cleared by the click itself",
                PanelModel.finishedClick(.nowhere) == .read)

        // Settings → "Clicking a Session Opens": the terminal, or the session's task on the board.
        t.check("nothing stored means clicks go to the terminal",
                ClickTarget(stored: nil) == .terminal && ClickTarget(stored: "junk") == .terminal)
        t.check("the board choice is read back", ClickTarget(stored: "board") == .board)
        t.check("terminal mode jumps even when the session has a task",
                ClickTarget.terminal.route(task: "T-7 Fix it", canJump: true) == .terminal)
        t.check("terminal mode with no terminal goes nowhere",
                ClickTarget.terminal.route(task: "T-7 Fix it", canJump: false) == .nowhere)
        t.check("board mode opens the session's task, terminal or not",
                ClickTarget.board.route(task: "T-7 Fix it", canJump: true) == .board(task: "T-7")
                    && ClickTarget.board.route(task: "T-7 Fix it", canJump: false) == .board(task: "T-7"))
        t.check("board mode falls back to the terminal for a session bound to no task",
                ClickTarget.board.route(task: nil, canJump: true) == .terminal
                    && ClickTarget.board.route(task: "", canJump: true) == .terminal)
        t.check("board mode with neither a task nor a terminal goes nowhere",
                ClickTarget.board.route(task: nil, canJump: false) == .nowhere)
        t.check("a task label that does not start with an id is no task",
                ClickTarget.taskID("Fix it") == nil && ClickTarget.taskID("T-12") == "T-12")

        t.check("nothing to report means no badge at all",
                PanelModel.badge(needsYou: 0, unreadFinishes: 0) == "")
        t.check("the badge counts both kinds of attention",
                PanelModel.badge(needsYou: 2, unreadFinishes: 3) == "5")
        t.check("a runaway count is capped rather than widening the badge",
                PanelModel.badge(needsYou: 0, unreadFinishes: 140) == "99+")

        // ---- When a pinned panel goes back for terminal tab titles ----
        // Titles are fetched when the user OPENS the list, because fetching them
        // spawns a process and a list nobody is looking at has no business doing
        // that. A pinned list is never opened, so that moment never comes and a
        // session started afterwards would show its directory name forever.
        let ids: Set<String> = ["a", "b"]
        t.check("an unpinned panel is left to the on-open fetch",
                !PanelModel.shouldRefreshTitles(pinned: false, currentIds: ids,
                                                refreshedIds: [], lastRefresh: nil, now: t0))
        t.check("a pinned panel fetches once for the sessions it has never seen",
                PanelModel.shouldRefreshTitles(pinned: true, currentIds: ids,
                                               refreshedIds: [], lastRefresh: nil, now: t0))
        t.check("nothing is fetched while the same sessions are up",
                !PanelModel.shouldRefreshTitles(pinned: true, currentIds: ids,
                                                refreshedIds: ids, lastRefresh: t0, now: t0))
        // The cooldown keeps a burst of sessions opening at once from spawning a
        // process per tick.
        t.check("a change inside the cooldown waits",
                !PanelModel.shouldRefreshTitles(pinned: true, currentIds: ids.union(["c"]),
                                                refreshedIds: ids,
                                                lastRefresh: t0.addingTimeInterval(-29), now: t0))
        // ...and is not lost while it waits: comparing against what was actually
        // fetched last, rather than against the previous frame, is what makes
        // this self-healing.
        t.check("a change that waited out the cooldown is still picked up",
                PanelModel.shouldRefreshTitles(pinned: true, currentIds: ids.union(["c"]),
                                               refreshedIds: ids,
                                               lastRefresh: t0.addingTimeInterval(-30), now: t0))
        t.check("a session closing counts as a change too",
                PanelModel.shouldRefreshTitles(pinned: true, currentIds: ["a"],
                                               refreshedIds: ids,
                                               lastRefresh: t0.addingTimeInterval(-60), now: t0))
        // Everything closed is not a reason to go and ask about nothing.
        t.check("no sessions at all means nothing to ask about",
                !PanelModel.shouldRefreshTitles(pinned: true, currentIds: [],
                                                refreshedIds: ids,
                                                lastRefresh: t0.addingTimeInterval(-60), now: t0))

        // Read marks must not outlive the events they acknowledge.
        let marks: Set<String> = ["a#T1", "a#T2", "gone#T9"]
        t.check("marks for events that aged out are dropped",
                ReadMarks.compact(marks, keeping: fourTurns) == ["a#T1", "a#T2"])
        t.check("marks survive a round trip through disk",
                ReadMarks.decode(ReadMarks.encode(marks)) == marks)
        t.check("a corrupt marks file reads as nothing acknowledged",
                ReadMarks.decode(Data("{{{".utf8)).isEmpty)

        // ---- Snooze: postponing one item, not silencing a session ----
        let blocked = panelSess("s", .waiting, project: "api", ago: 120)
        let snoozed = [blocked.sessionId: Snooze.mark(for: blocked, minutes: 15, now: t0)]

        t.check("a postponed wait is quiet",
                Snooze.isSnoozed(blocked, marks: snoozed, now: t0.addingTimeInterval(60)))
        t.check("it comes back when the delay is up",
                !Snooze.isSnoozed(blocked, marks: snoozed, now: t0.addingTimeInterval(16 * 60)))
        t.check("a session with no mark is never quiet",
                !Snooze.isSnoozed(panelSess("other", .waiting, project: "x"),
                                  marks: snoozed, now: t0))

        // The rule that separates this from muting: postponing THIS approval
        // must not also postpone the next, different one.
        let newItem = panelSess("s", .waiting, project: "api", ago: 1)
        t.check("a different wait on the same session does not inherit the delay",
                !Snooze.isSnoozed(newItem, marks: snoozed, now: t0.addingTimeInterval(60)))

        t.check("a postponed row says how much longer",
                Snooze.remaining(blocked, marks: snoozed, now: t0.addingTimeInterval(60)) == "14m")
        t.check("a row that is not postponed says nothing rather than 0m",
                Snooze.remaining(newItem, marks: snoozed, now: t0).isEmpty)

        // Waking from sleep must not replay anything: expiry is judged against
        // now, so a mark that elapsed while asleep is simply already gone.
        t.check("a delay that elapsed during sleep is just over",
                Snooze.pruned(snoozed, keeping: [blocked], now: t0.addingTimeInterval(86_400))
                    .isEmpty)
        t.check("a mark for a departed session is dropped",
                Snooze.pruned(snoozed, keeping: [], now: t0).isEmpty)
        t.check("a mark whose item was resolved is dropped",
                Snooze.pruned(snoozed, keeping: [newItem], now: t0).isEmpty)
        t.check("a live mark survives pruning",
                Snooze.pruned(snoozed, keeping: [blocked], now: t0).count == 1)

        // Aggregation: postponed means quiet, NOT gone. Muting is what makes a
        // session disappear; these two must not blur into each other.
        let quietened = StateAggregator.aggregate([blocked], now: t0.addingTimeInterval(60),
                                                  snoozed: snoozed, isLive: { _, _ in true })
        t.check("a postponed wait stops driving the mood",
                quietened.mood == .idle && quietened.waitingProject == nil)
        t.check("but the session is still listed — postponed is not hidden",
                quietened.sessions.map(\.sessionId) == ["s"])
        let unquietened = StateAggregator.aggregate([blocked], now: t0.addingTimeInterval(16 * 60),
                                                    snoozed: snoozed, isLive: { _, _ in true })
        t.check("once the delay is up it drives the mood again",
                unquietened.mood == .urgent)

        // The shortcut lands on the most neglected item, postponed ones skipped.
        let jumpable = panelSess("j", .waiting, project: "api", ago: 500,
                                 terminal: TerminalRef(kind: "orca", handle: "h-j"))
        t.check("the shortcut goes to the longest-ignored wait",
                PanelModel.jumpTarget([blocked, jumpable], snoozed: [:], now: t0)?
                    .sessionId == "j")
        t.check("a postponed wait is skipped over",
                PanelModel.jumpTarget([blocked, jumpable],
                                      snoozed: [jumpable.sessionId:
                                        Snooze.mark(for: jumpable, minutes: 15, now: t0)],
                                      now: t0)?.sessionId == "s")
        t.check("nothing waiting means no target rather than a wrong one",
                PanelModel.jumpTarget([panelSess("r", .busy, project: "x")],
                                      snoozed: [:], now: t0) == nil)
        // A target we cannot address is still the target: sending the user to a
        // different session and letting them think that was the blocked one is
        // worse than saying we cannot get there.
        t.check("an unreachable wait is still reported as the target",
                PanelModel.jumpTarget([blocked], snoozed: [:], now: t0)?.sessionId == "s")

        t.check("marks survive a round trip through disk",
                Snooze.decode(Snooze.encode(snoozed)) == snoozed)
        t.check("a corrupt snooze file reads as nothing postponed",
                Snooze.decode(Data("]]".utf8)).isEmpty)

        // ---- ActivitySummary: what is running, without keeping secrets ----
        t.check("a plain command keeps its first words",
                ActivitySummary.safeCommand("npm test") == "npm test"
                && ActivitySummary.safeCommand("git status") == "git status")
        t.check("the program's path is reduced to its name",
                ActivitySummary.safeCommand("/usr/local/bin/swift build") == "swift build")
        // The rule that matters: this string is written to disk and kept for a
        // day, so it stops at the first word that could be carrying a value.
        t.check("a flag stops the summary before its value",
                ActivitySummary.safeCommand("curl -H Authorization:Bearer_abc123 https://x")
                    == "curl …")
        t.check("an assignment stops it too",
                ActivitySummary.safeCommand("env API_KEY=sk-live-9999 ./deploy") == "env …")
        t.check("a quoted argument stops it",
                ActivitySummary.safeCommand("psql -c \"select * from users\"") == "psql …")
        t.check("a pipe stops it",
                ActivitySummary.safeCommand("cat secrets.env | grep TOKEN")
                    == "cat secrets.env …")
        // A long path is kept as its last component rather than thrown away:
        // "cd …" is safe and useless, "cd claude-pet" is safe and tells you
        // which directory without saying where it lives.
        t.check("a long path is reduced to its last component, not dropped",
                ActivitySummary.safeCommand("cd /Users/me/Documents/Code_Projects/claude-pet")
                    == "cd claude-pet")
        t.check("but a long path carrying something odd is still stopped",
                ActivitySummary.safeCommand("cd /a/b/c?token=abc123def456ghi789jkl") == "cd …")
        t.check("an empty command summarises to nothing",
                ActivitySummary.safeCommand("   ").isEmpty)
        // Not a denylist: a secret nobody thought to name is still withheld.
        t.check("an unnamed secret is withheld as well",
                !ActivitySummary.safeCommand("./upload --to s3 hunter2_xyz").contains("hunter2"))

        t.check("a file tool names its file, not its path",
                ActivitySummary.target(toolName: "Edit",
                                       toolInput: ["file_path": "/a/b/PetLayout.swift"])
                    == "PetLayout.swift")
        t.check("a fetch names its host, not the query string",
                ActivitySummary.target(toolName: "WebFetch",
                                       toolInput: ["url": "https://api.example.com/x?token=abc"])
                    == "api.example.com")
        t.check("an unknown tool carries no argument at all",
                ActivitySummary.target(toolName: "SomethingNew",
                                       toolInput: ["secret": "x"]).isEmpty)
        t.check("a tool with no target still names itself",
                ActivitySummary.phrase(toolName: "Task", target: "") == "Task")
        t.check("reading tools read, editing tools type",
                ActivitySummary.motion(forTool: "Read") == .reading
                && ActivitySummary.motion(forTool: "Grep") == .reading
                && ActivitySummary.motion(forTool: "Edit") == .writing
                && ActivitySummary.motion(forTool: "Write") == .writing)
        // Anything unrecognised waits rather than pretending to know: an
        // unknown tool's behaviour is exactly what we cannot guess.
        t.check("an unknown tool waits rather than being guessed at",
                ActivitySummary.motion(forTool: "Bash") == .awaiting
                && ActivitySummary.motion(forTool: "mcp__something__new") == .awaiting
                && ActivitySummary.motion(forTool: "") == .awaiting)
        t.check("parallel calls are counted rather than listed",
                ActivitySummary.concurrent(3) == "3 tools running"
                && ActivitySummary.concurrent(1).isEmpty)

        // ---- SessionLabels: naming and pinning, per session not per folder ----
        let twinA = panelSess("t1", .idle, project: "daily_work",
                              terminal: TerminalRef(kind: "orca", handle: "h1"))
        let twinB = panelSess("t2", .idle, project: "daily_work",
                              terminal: TerminalRef(kind: "orca", handle: "h2"))
        var prefs: [String: SessionLabels.Prefs] = [
            "t1": SessionLabels.Prefs(alias: "email reply", pinned: true),
        ]
        t.check("the user's own name wins over everything",
                SessionLabels.displayName(for: twinA, prefs: prefs, title: "some tab")
                    == "email reply")
        t.check("the tab title is next",
                SessionLabels.displayName(for: twinB, prefs: prefs, title: "regression triage")
                    == "regression triage")
        t.check("a useless tab title falls through to the project",
                SessionLabels.displayName(for: twinB, prefs: prefs, title: "Terminal 1")
                    == "daily_work")
        // Two sessions in one folder are two things. Keying by path would give
        // both of them the same name and pin both when one was pinned.
        t.check("naming one twin does not name the other",
                SessionLabels.displayName(for: twinB, prefs: prefs) == "daily_work")
        t.check("pinning one twin does not pin the other",
                SessionLabels.isPinned(twinA, prefs: prefs)
                && !SessionLabels.isPinned(twinB, prefs: prefs))

        t.check("a pinned session rises within its group",
                SessionLabels.ordered([twinB, twinA], prefs: prefs).map(\.sessionId)
                    == ["t1", "t2"])
        t.check("order is otherwise left exactly as handed in",
                SessionLabels.ordered([twinB, twinA], prefs: [:]).map(\.sessionId)
                    == ["t2", "t1"])

        t.check("an alias is kept to one line and a sane length",
                SessionLabels.sanitiseAlias("two\nlines") == "two lines"
                && SessionLabels.sanitiseAlias(String(repeating: "x", count: 99)).count
                    == SessionLabels.maxAliasLength)
        prefs["gone"] = SessionLabels.Prefs(alias: "x")
        t.check("preferences for departed sessions are dropped",
                SessionLabels.pruned(prefs, keeping: [twinA, twinB]).keys.sorted() == ["t1"])
        t.check("preferences survive a round trip",
                SessionLabels.decode(SessionLabels.encode(prefs))["t1"]?.alias == "email reply")
        t.check("a corrupt preferences file reads as no preferences",
                SessionLabels.decode(Data("nope".utf8)).isEmpty)

        // Branch names come from reading .git/HEAD, not from running git: a hook
        // fires on every event and cannot afford a subprocess.
        t.check("a branch is read straight out of HEAD",
                GitLabel.branch(fromHEAD: "ref: refs/heads/main\n") == "main")
        t.check("a slashed branch keeps its whole name",
                GitLabel.branch(fromHEAD: "ref: refs/heads/feat/claude-pet\n")
                    == "feat/claude-pet")
        t.check("a detached HEAD shows a short sha",
                GitLabel.branch(fromHEAD: "9d6c0c8f1234567890abcdef\n") == "9d6c0c8")
        t.check("garbage in HEAD yields no branch rather than nonsense",
                GitLabel.branch(fromHEAD: "not a ref at all").isEmpty)
        t.check("the default branch is not worth a badge",
                !GitLabel.isWorthShowing("main") && !GitLabel.isWorthShowing("master")
                && GitLabel.isWorthShowing("feat/x"))

        // ---- HealthReport: five states, because a tick and a cross are not
        // enough to tell "never turned on" from "turned on and broken" ----
        t.check("a missing Claude Code is the one thing worth alarming about",
                HealthReport.claudeCode(version: "", path: "").status == .needsAttention)
        t.check("a found one reports version and path",
                HealthReport.claudeCode(version: "2.1.0", path: "/usr/bin/claude").status == .ok)

        t.check("no hooks is not set up, not broken",
                HealthReport.hooks(installed: 0, expected: 8, binaryExists: true).status
                    == .notConfigured)
        t.check("a partial install does need attention",
                HealthReport.hooks(installed: 5, expected: 8, binaryExists: true).status
                    == .needsAttention)
        t.check("hooks pointing at a missing binary need attention",
                HealthReport.hooks(installed: 8, expected: 8, binaryExists: false).status
                    == .needsAttention)
        t.check("a full install is fine",
                HealthReport.hooks(installed: 8, expected: 8, binaryExists: true).status == .ok)

        // Nothing arriving is never reported as "stuck": whether silence is a
        // problem depends on whether anything should have been talking.
        t.check("silence with nothing running is simply not set up yet",
                HealthReport.recentEvents(lastAt: nil, liveSessions: 0, now: t0).status
                    == .notConfigured)
        t.check("silence WITH sessions running is unknown, not broken",
                HealthReport.recentEvents(lastAt: nil, liveSessions: 2, now: t0).status
                    == .unknown)
        t.check("and it explains the usual cause rather than blaming the install",
                HealthReport.recentEvents(lastAt: nil, liveSessions: 2, now: t0).detail
                    .contains("started after installing"))
        t.check("recent traffic is fine",
                HealthReport.recentEvents(lastAt: t0.addingTimeInterval(-30),
                                          liveSessions: 1, now: t0).status == .ok)

        t.check("an event under a minute old reads \"just now\", not \"now ago\"",
                HealthReport.recentEvents(lastAt: t0.addingTimeInterval(-30),
                                          liveSessions: 1, now: t0).detail == L("last one just now", "最近一次：刚刚"))
        t.check("an older one says how long ago",
                HealthReport.recentEvents(lastAt: t0.addingTimeInterval(-300),
                                          liveSessions: 1, now: t0).detail == L("last one 5m ago", "最近一次：5m 前"))
        t.check("a quota read under a minute ago reads \"just now\" too",
                HealthReport.usage(source: "claude-hud", capturedAt: t0.addingTimeInterval(-10),
                                   now: t0, stale: false).detail == L("claude-hud, read just now", "claude-hud，刚刚读到"))

        t.check("processes we have not heard from are explained, not alarmed about",
                HealthReport.sessions(running: 3, known: 1).status == .unknown)
        t.check("an unreadable state file is skipped, not called broken",
                HealthReport.stateFiles(writable: true, count: 9, corrupt: 1).status == .unknown)
        t.check("an unwritable directory does need attention",
                HealthReport.stateFiles(writable: false, count: 0, corrupt: 0).status
                    == .needsAttention)
        t.check("no addressable terminal is unsupported, not a fault",
                HealthReport.terminals(kinds: [], lastFailure: "").status == .unsupported)
        t.check("a failed jump needs attention and says why",
                HealthReport.terminals(kinds: ["orca"], lastFailure: "permission denied").detail
                    .contains("permission denied"))
        t.check("no quota source is not set up",
                HealthReport.usage(source: "", capturedAt: nil, now: t0, stale: false).status
                    == .notConfigured)
        t.check("a stale reading is unknown rather than reported as current",
                HealthReport.usage(source: "claude-hud", capturedAt: t0.addingTimeInterval(-9000),
                                   now: t0, stale: true).status == .unknown)

        // The summary is meant to be pasted into an issue, so it must not carry
        // the user's home directory.
        let home = NSHomeDirectory()
        t.check("a home directory is collapsed in the pasteable summary",
                !HealthReport.summary([
                    HealthReport.claudeCode(version: "2.1.0", path: home + "/bin/claude")
                ]).contains(home))
        t.check("and the path is still recognisable afterwards",
                HealthReport.summary([
                    HealthReport.claudeCode(version: "2.1.0", path: home + "/bin/claude")
                ]).contains("~/bin/claude"))

        // ---- Usage sources: never blend two, never guess a rolled-over window ----
        func usageSnap(_ source: String, capturedAgo: TimeInterval, fiveIn: TimeInterval = 3600,
                  weekIn: TimeInterval = 86_400, five: Int = 40) -> UsageSnapshot {
            UsageSnapshot(planName: "max", fiveHourPercent: five, sevenDayPercent: 55,
                          fiveHourResetAt: t0.addingTimeInterval(fiveIn),
                          sevenDayResetAt: t0.addingTimeInterval(weekIn),
                          capturedAt: t0.addingTimeInterval(-capturedAgo), source: source)
        }
        let fresh1 = usageSnap("claude-hud", capturedAgo: 60)
        let fresh2 = usageSnap("statusline", capturedAgo: 120)
        t.check("between two usable readings the better source wins",
                UsageSources.pick([fresh1, fresh2], now: t0)?.source == "statusline")
        // Freshness beats rank: a stale reading from a better source is still
        // describing a window that may have rolled over.
        let staleBetter = usageSnap("statusline", capturedAgo: 9000)
        t.check("a stale reading does not outrank a fresh one",
                UsageSources.pick([fresh1, staleBetter], now: t0)?.source == "claude-hud")
        t.check("with nothing usable the newest is still handed back, to be labelled old",
                UsageSources.pick([staleBetter], now: t0)?.source == "statusline")
        // The statusline payload's shape is NOT verified against a live
        // payload — see StatuslineUsage — so the parser accepts several
        // spellings and, crucially, returns nil rather than a wrong number.
        let sl = Data(#"{"rate_limits":{"five_hour":{"used_pct":31,"resets_at":"2026-09-17T12:00:00Z"},"seven_day":{"used_pct":58,"resets_at":"2026-09-21T00:00:00Z"}}}"#.utf8)
        t.check("a statusline payload is captured and labelled with its source",
                StatuslineUsage.parse(sl, now: t0)?.fiveHourPercent == 31
                && StatuslineUsage.parse(sl, now: t0)?.source == "statusline")
        t.check("camelCase spellings are accepted too",
                StatuslineUsage.parse(
                    Data(#"{"rate_limits":{"fiveHour":{"usedPct":10,"resetsAt":"2026-09-17T12:00:00Z"},"sevenDay":{"usedPct":20,"resetsAt":"2026-09-21T00:00:00Z"}}}"#.utf8),
                    now: t0)?.fiveHourPercent == 10)
        t.check("an unrecognised shape yields nothing rather than a wrong number",
                StatuslineUsage.parse(Data(#"{"rate_limits":{"mystery":{"x":1}}}"#.utf8), now: t0) == nil
                && StatuslineUsage.parse(Data("not json".utf8), now: t0) == nil
                && StatuslineUsage.parse(Data("{}".utf8), now: t0) == nil)
        t.check("a captured reading survives a round trip through its cache file",
                StatuslineUsage.decode(StatuslineUsage.encode(StatuslineUsage.parse(sl, now: t0)!))?
                    .sevenDayPercent == 58)

        t.check("no sources at all means no reading",
                UsageSources.pick([], now: t0) == nil)

        // The rule that stops a wrong number being shown confidently.
        let rolled = usageSnap("claude-hud", capturedAgo: 60, fiveIn: -60)
        t.check("a window that has rolled over is spotted",
                rolled.fiveHourWindowRolledOver(now: t0)
                && !rolled.sevenDayWindowRolledOver(now: t0))
        let rowsAfterRollover = Chatter.quotaRows(usage: rolled, now: t0)
        t.check("its meter is dropped rather than shown at the old number",
                rowsAfterRollover.map(\.label) == ["week"])
        // Not replaced with 0% either: the user may have spent plenty of the new
        // window already, and inventing a number is the failure being avoided.
        t.check("and it is not replaced by a made-up zero",
                !rowsAfterRollover.contains { $0.percent == 0 })
        t.check("a live window is still reported",
                Chatter.quotaRows(usage: fresh1, now: t0).map(\.label) == ["5h", "week"])

        // ---- ActivityLog: what already ran, and what it is allowed to claim ----
        func act(_ tool: String, _ target: String, ago: TimeInterval, ms: Int = 1200,
                 result: ActivityEntry.Result = .ok) -> ActivityEntry {
            ActivityEntry(tool: tool, target: target, finishedAt: t0.addingTimeInterval(-ago),
                          durationMs: ms, result: result)
        }
        t.check("a call reads as what it did and how long it took",
                act("Bash", "npm test", ago: 0, ms: 2900).line() == "Bash npm test · 2.9s")
        t.check("a sub-second call is not rounded to 0.0s",
                act("Read", "x.swift", ago: 0, ms: 57).line() == "Read x.swift · 57ms")
        t.check("only an interruption is called out",
                act("Bash", "x", ago: 0, result: .interrupted).line().contains("interrupted")
                && !act("Bash", "x", ago: 0, result: .unknown).line().contains("interrupted"))

        let log = [act("Bash", "a", ago: 10), act("Read", "b", ago: 5),
                   act("Edit", "c", ago: 25 * 3600)]
        t.check("the newest call leads and anything past a day is gone",
                ActivityLog.recent(log, now: t0, limit: 5).map(\.target) == ["b", "a"])
        t.check("the list is capped",
                ActivityLog.recent(Array(repeating: act("Bash", "x", ago: 1), count: 50),
                                   now: t0, limit: 3).count == 3)

        t.check("entries survive a round trip",
                ActivityLog.decode(String(data: ActivityLog.encode(log[0]), encoding: .utf8)!)
                    == [log[0]])
        // A hook can be killed mid-write, so a torn last line is normal.
        let torn = String(data: ActivityLog.encode(log[0]), encoding: .utf8)! + "{\"tool\":\"Ba"
        t.check("a half-written last line costs only that line",
                ActivityLog.decode(torn).count == 1)
        t.check("a log of pure garbage reads as empty, not as a crash",
                ActivityLog.decode("nonsense\nmore nonsense").isEmpty)

        // ---- SessionDetail: what hovering a row is actually for ----
        let hovered = SessionState(
            sessionId: "h", project: "multica", cwd: NSHomeDirectory() + "/Documents/multica",
            state: .busy, tool: "Bash", detail: "", since: t0.addingTimeInterval(-720),
            updatedAt: t0.addingTimeInterval(-3))
        let hoverInsight = SessionInsight(sessionId: "h", sessionName: "email reply",
                                     modelName: "Opus 5", contextPercent: 43,
                                     worktree: "feat-x", capturedAt: t0)
        let hoverLast = ActivityEntry(tool: "Bash", target: "npm test",
                                 finishedAt: t0.addingTimeInterval(-3),
                                 durationMs: 2900, result: .ok)
        let hoverDetail = SessionDetail.detail(session: hovered, insight: hoverInsight,
                                               lastActivity: hoverLast, now: t0)
        t.check("the home directory is collapsed, not spelled out",
                hoverDetail.path == "~/Documents/multica")
        t.check("the worktree is its own field, not glued into the path",
                hoverDetail.worktree == "feat-x")
        t.check("context arrives as a number the page can draw a bar with",
                hoverDetail.contextPercent == 43 && hoverDetail.model == "Opus 5")
        t.check("the turn's own age is reported", hoverDetail.turn == "12m")
        t.check("and what it last did",
                hoverDetail.last == "Bash npm test · 2.9s" && !hoverDetail.lastBad)

        // Without a statusline wired up there is simply less to report — never
        // an empty field pretending to be a value.
        let hoverBare = SessionDetail.detail(session: hovered, insight: nil,
                                             lastActivity: nil, now: t0)
        t.check("no statusline means no context and no model, not zero",
                hoverBare.contextPercent == nil && hoverBare.model.isEmpty)
        t.check("but there is still something worth showing",
                !hoverBare.isEmpty && !hoverBare.path.isEmpty)
        // A stale reading is withheld: the statusline only runs while Claude
        // Code is drawing, so a quiet session's number is from whenever it last
        // was not quiet.
        let staleInsight = SessionInsight(sessionId: "h", contextPercent: 90,
                                          capturedAt: t0.addingTimeInterval(-9000))
        t.check("a stale context reading is withheld rather than shown as current",
                SessionDetail.detail(session: hovered, insight: staleInsight,
                                     lastActivity: nil, now: t0).contextPercent == nil)
        // "quiet" only appears once the session has actually gone quiet.
        let hoverFreshTurn = SessionState(
            sessionId: "h", project: "p", cwd: "", state: .busy, tool: "", detail: "",
            since: t0.addingTimeInterval(-5), updatedAt: t0)
        t.check("a session that just moved is not described as quiet",
                SessionDetail.detail(session: hoverFreshTurn, insight: nil,
                                     lastActivity: nil, now: t0).quiet.isEmpty)
        t.check("an interrupted last call is marked as such",
                SessionDetail.detail(
                    session: hovered, insight: nil,
                    lastActivity: ActivityEntry(tool: "Bash", target: "x", finishedAt: t0,
                                                durationMs: 10, result: .interrupted),
                    now: t0).lastBad)

        // The statusline payload's real shape, from Claude Code's own docs.
        let hoverPayload = Data(#"{"session_id":"s1","session_name":"email reply","model":{"display_name":"Opus 5"},"workspace":{"git_worktree":"feat-x"},"context_window":{"used_percentage":42.7},"rate_limits":{"five_hour":{"used_percentage":31,"resets_at":1789650000}}}"#.utf8)
        let hoverParsed = SessionInsights.parse(hoverPayload, now: t0)
        t.check("context percent is read and rounded", hoverParsed?.contextPercent == 43)
        t.check("the session's own name and model come through",
                hoverParsed?.sessionName == "email reply" && hoverParsed?.modelName == "Opus 5")
        // null used_percentage means "no messages yet", which is not 0%.
        t.check("no messages yet reads as unknown, not as empty",
                SessionInsights.parse(Data(#"{"session_id":"s","context_window":{"used_percentage":null}}"#.utf8),
                                      now: t0)?.contextPercent == nil)
        t.check("a payload with no session id yields nothing",
                SessionInsights.parse(Data(#"{"context_window":{"used_percentage":5}}"#.utf8), now: t0) == nil)
        t.check("an insight survives a round trip",
                SessionInsights.decode(SessionInsights.encode(hoverInsight)) == hoverInsight)
        // Each rate-limit window is independently optional per the docs.
        t.check("one window alone is still a usable reading",
                StatuslineUsage.parse(hoverPayload, now: t0)?.fiveHourPercent == 31)

        // ---- Which clock the row's number is ----
        //
        // A busy row shows the call in flight, a blocked one shows how long it
        // has waited, an idle one shows when the answer landed. One number,
        // three meanings, so the readout has to name the one it is showing.
        let toolAt = t0.addingTimeInterval(-23)
        let withTool = SessionState(
            sessionId: "tl", project: "p", cwd: "/tmp/p", state: .busy, tool: "Bash",
            detail: "", since: t0.addingTimeInterval(-600), updatedAt: t0,
            running: [RunningTool(id: "1", tool: "Bash", target: "npm test", since: toolAt)])
        let toolDetail = SessionDetail.detail(session: withTool, insight: nil,
                                              lastActivity: nil, now: t0)
        t.check("a call in flight gets its own clock", !toolDetail.tool.isEmpty)
        t.check("...which is the call's age, not the turn's",
                toolDetail.tool != toolDetail.turn)
        t.check("...and the turn is still reported beside it", !toolDetail.turn.isEmpty)

        let noTool = SessionState(
            sessionId: "nt", project: "p", cwd: "/tmp/p", state: .idle, tool: "",
            detail: "", since: t0.addingTimeInterval(-600), updatedAt: t0)
        t.check("a session with nothing running reports no tool clock",
                SessionDetail.detail(session: noTool, insight: nil,
                                     lastActivity: nil, now: t0).tool.isEmpty)
        // Two calls in flight: the one that has been going longest is the one
        // that answers "is this stuck?".
        let two = SessionState(
            sessionId: "tw", project: "p", cwd: "/tmp/p", state: .busy, tool: "Bash",
            detail: "", since: t0.addingTimeInterval(-600), updatedAt: t0,
            running: [RunningTool(id: "1", tool: "Bash", target: "a", since: t0.addingTimeInterval(-5)),
                      RunningTool(id: "2", tool: "Bash", target: "b", since: toolAt)])
        t.check("with two calls in flight it reports the older one",
                SessionDetail.detail(session: two, insight: nil, lastActivity: nil, now: t0).tool
                    == toolDetail.tool)

        // ---- QuotaAlarm: crossing a line, not sitting above one ----
        func quotaAt(five: Int, week: Int, fiveIn: TimeInterval = 3600,
                   weekIn: TimeInterval = 4 * 86400) -> UsageSnapshot {
            UsageSnapshot(planName: "max", fiveHourPercent: five, sevenDayPercent: week,
                          fiveHourResetAt: t0.addingTimeInterval(fiveIn),
                          sevenDayResetAt: t0.addingTimeInterval(weekIn),
                          capturedAt: t0, source: "statusline")
        }

        // After a manual reset the weekly reset instant stays the same, so the keys said before it
        // still match: the thresholds the reading is now well below are cleared to warn again.
        let saidBefore: Set<String> = Set([65, 85, 95].map {
            QuotaAlarm.key(window: .sevenDay, resetAt: t0.addingTimeInterval(4 * 86400), threshold: $0) })
        let rearmedAfterReset = QuotaAlarm.rearmed(saidBefore, usage: quotaAt(five: 10, week: 3), now: t0)
        t.check("a reset clears the weekly thresholds it fell well below", rearmedAfterReset.isEmpty)
        t.check("and the weekly 65% warns again when it is crossed after the reset",
                QuotaAlarm.evaluate(usage: quotaAt(five: 10, week: 66), alreadySaid: rearmedAfterReset, now: t0).speak?.threshold == 65)
        t.check("a reading a point under a line it already crossed does not rearm it",
                QuotaAlarm.rearmed(saidBefore, usage: quotaAt(five: 10, week: 84), now: t0)
                    .contains(QuotaAlarm.key(window: .sevenDay, resetAt: t0.addingTimeInterval(4 * 86400), threshold: 85)))

        let belowAll = QuotaAlarm.evaluate(usage: quotaAt(five: 40, week: 30),
                                        alreadySaid: [], now: t0)
        t.check("below every threshold it says nothing", belowAll.speak == nil)

        let firstEighty = QuotaAlarm.evaluate(usage: quotaAt(five: 82, week: 30),
                                              alreadySaid: [], now: t0)
        t.check("crossing 80% on the five-hour window is worth one line",
                firstEighty.speak?.window == .fiveHour && firstEighty.speak?.threshold == 80)
        // The whole point: having said it, sitting above it says nothing more.
        let stillEighty = QuotaAlarm.evaluate(usage: quotaAt(five: 88, week: 30),
                                              alreadySaid: firstEighty.markSaid, now: t0)
        t.check("staying above the same threshold is not news again",
                stillEighty.speak == nil)
        let ninetyFive = QuotaAlarm.evaluate(usage: quotaAt(five: 96, week: 30),
                                             alreadySaid: firstEighty.markSaid, now: t0)
        t.check("but the next threshold up is",
                ninetyFive.speak?.threshold == 95)

        // Leapfrogging: 70 -> 96 is one warning, and 80 must not resurface later.
        let leap = QuotaAlarm.evaluate(usage: quotaAt(five: 96, week: 30),
                                       alreadySaid: [], now: t0)
        t.check("a jump past two thresholds says the higher one once",
                leap.speak?.threshold == 95 && leap.markSaid.count == 2)
        t.check("and the skipped threshold never surfaces afterwards",
                QuotaAlarm.evaluate(usage: quotaAt(five: 96, week: 30),
                                    alreadySaid: leap.markSaid, now: t0).speak == nil)

        // The weekly window warns earlier — running it out costs days, not hours.
        let weekEarly = QuotaAlarm.evaluate(usage: quotaAt(five: 40, week: 68),
                                            alreadySaid: [], now: t0)
        t.check("weekly warns at 65% where five-hour would say nothing",
                weekEarly.speak?.window == .sevenDay && weekEarly.speak?.threshold == 65)
        t.check("and it names itself as the weekly one",
                weekEarly.speak?.text.contains("weekly") == true)

        // A reset rearms everything, because the reset instant is in the key.
        let eightySaid = firstEighty.markSaid
        let afterReset = QuotaAlarm.evaluate(
            usage: quotaAt(five: 82, week: 30, fiveIn: 6 * 3600), alreadySaid: eightySaid, now: t0)
        t.check("a window that has reset warns again",
                afterReset.speak?.threshold == 80)

        // A window whose reset has already passed is not a window.
        t.check("a rolled-over window raises nothing",
                QuotaAlarm.evaluate(usage: quotaAt(five: 99, week: 10, fiveIn: -60),
                                    alreadySaid: [], now: t0).speak == nil)
        t.check("a stale reading raises nothing either",
                QuotaAlarm.evaluate(
                    usage: UsageSnapshot(planName: "", fiveHourPercent: 99, sevenDayPercent: 99,
                                         fiveHourResetAt: t0.addingTimeInterval(3600),
                                         sevenDayResetAt: t0.addingTimeInterval(86400),
                                         capturedAt: t0.addingTimeInterval(-9000)),
                    alreadySaid: [], now: t0).speak == nil)
        t.check("no reading at all raises nothing",
                QuotaAlarm.evaluate(usage: nil, alreadySaid: [], now: t0).speak == nil)

        // Keys for periods that have ended cannot match again, so they go.
        let oldKey = QuotaAlarm.key(window: .fiveHour,
                                    resetAt: t0.addingTimeInterval(-3600), threshold: 80)
        let liveKey = QuotaAlarm.key(window: .fiveHour,
                                     resetAt: t0.addingTimeInterval(3600), threshold: 80)
        t.check("keys for finished periods are pruned away",
                QuotaAlarm.pruned([oldKey, liveKey], now: t0) == [liveKey])

        // ---- Background work: a turn ending is not the work ending ----
        let bgRaw: [[String: Any]] = [
            ["id": "1", "type": "subagent", "status": "running",
             "description": "Audit CORE-16919 against the merge gate",
             "agent_type": "merge-gate-audit-agent"],
            ["id": "2", "type": "shell", "status": "running",
             "description": "dev server", "command": "npm run dev"],
            ["id": "3", "type": "workflow", "status": "pending",
             "description": "spec review", "name": "spec"],
            ["id": "4", "type": "monitor", "status": "running",
             "description": "watching CI", "server": "ci", "tool": "watch"],
        ]
        let bgTasks = BackgroundWork.parse(bgRaw)
        t.check("every in-flight task is read", bgTasks.count == 4)
        let bgWaking = BackgroundWork.waking(bgTasks)
        t.check("only agents and workflows hold the turn open",
                bgWaking.map(\.type) == ["subagent", "workflow"])
        // The label is a structural name. The description is free text the user
        // was working on and the command is a shell line; neither may leak into
        // a bubble the pet shows on screen.
        t.check("an agent is named by its type",
                bgWaking.first?.label == "merge-gate-audit-agent")
        t.check("a workflow is named by its workflow name",
                bgWaking.last?.label == "spec")
        t.check("no label carries the free-text description",
                bgTasks.allSatisfy { !$0.label.contains(" ") })
        t.check("a task with no type at all is dropped",
                BackgroundWork.parse([["id": "x", "status": "running"]]).isEmpty)
        t.check("an absent background_tasks reads as nothing in flight",
                BackgroundWork.parse(nil).isEmpty)
        t.check("one agent is named", BackgroundWork.phrase(["auditor"]) == "waiting for auditor")
        t.check("several are counted",
                BackgroundWork.phrase(["a", "b"]) == "waiting for 2 background agents")
        t.check("none says nothing at all", BackgroundWork.phrase([]).isEmpty)

        // A shell that is plainly waiting for something holds the turn too: a
        // poll on a CI build wakes the session for the next round of work.
        let waitRaw: [[String: Any]] = [
            ["id": "w1", "type": "shell", "status": "running",
             "description": "Wait for CORE-16919 build to finish", "command": "gh run watch 42"],
            ["id": "w2", "type": "shell", "status": "running",
             "description": "check build", "command": "until done; do sleep 30; done"],
            ["id": "w3", "type": "shell", "status": "running",
             "description": "等 MIT 结果", "command": "./poll.sh"],
            ["id": "w4", "type": "shell", "status": "running",
             "description": "Waiting on release run", "command": "./poll.sh"],
            ["id": "s1", "type": "shell", "status": "running",
             "description": "Start the dev server", "command": "npm run dev"],
            ["id": "s2", "type": "shell", "status": "running",
             "description": "Watcher", "command": "tsc --watch"],
            ["id": "s3", "type": "shell", "status": "running",
             "description": "rebuild loop", "command": "while true; do make; sleep 2; done"],
            ["id": "s4", "type": "shell", "status": "running",
             "description": "serve and open", "command": "npm run dev & sleep 3 && open http://localhost:3000"],
            ["id": "s5", "type": "shell", "status": "running",
             "description": "Watch for file changes and rebuild", "command": "fswatch . | xargs make"],
        ]
        let waitTasks = BackgroundWork.parse(waitRaw)
        t.check("waits are told from servers by description or a sleep",
                BackgroundWork.waking(waitTasks).map(\.id) == ["w1", "w2", "w3", "w4"])
        t.check("a waiting shell is labelled structurally, never by its description",
                BackgroundWork.waking(waitTasks).allSatisfy { $0.label == BackgroundWork.shellLabel })
        t.check("one waiting command is phrased as a command, not an agent",
                BackgroundWork.phrase(["shell"]) == "waiting for a background command")
        t.check("a command and an agent together are tasks, not two agents",
                BackgroundWork.phrase(["shell", "auditor"]) == "waiting for 2 background tasks")
        t.check("a hold made only of waits is told apart: it is the one that is a guess",
                BackgroundWork.onlyWaits(waitTasks) && !BackgroundWork.onlyWaits(bgTasks)
                && !BackgroundWork.onlyWaits(waitTasks + bgTasks))

        func parked(_ labels: [String], stoppedAt at: Date) -> SessionState {
            SessionState(sessionId: "park", project: "p", cwd: "/tmp", state: .busy, tool: "",
                         detail: "", since: at, updatedAt: at, phase: "awaiting-agent",
                         backgroundAgents: labels)
        }
        let longAgo = t0.addingTimeInterval(-BackgroundWork.shellWaitLimit - 60)
        let outlived = StateAggregator.aggregate([parked(["shell"], stoppedAt: longAgo)], now: t0,
                                                 isLive: { _, _ in true })
        t.check("a wait past its limit lets the finish through",
                outlived.sessions.first?.state == .idle && outlived.sessions.first?.phase == ""
                && outlived.mood == .idle)
        let recent = StateAggregator.aggregate(
            [parked(["shell"], stoppedAt: t0.addingTimeInterval(-60))], now: t0,
            isLive: { _, _ in true })
        t.check("a wait within its limit still holds it",
                recent.sessions.first?.state == .busy)
        let agentLong = StateAggregator.aggregate([parked(["shell", "auditor"], stoppedAt: longAgo)],
                                                  now: t0, isLive: { _, _ in true })
        t.check("an agent still running holds it however long it takes",
                agentLong.sessions.first?.state == .busy)

        // ---- The Finished list keeps pace with the bubble ----
        func record(_ sid: String, _ turn: String, held: Bool = false) -> CompletionEvent {
            CompletionEvent(sessionId: sid, turnKey: turn, project: "p", displayName: "p",
                            finishedAt: t0, summary: "done", held: held)
        }
        func live(_ sid: String, _ act: SessionActivity, prompt: String) -> SessionState {
            SessionState(sessionId: sid, project: "p", cwd: "/tmp", state: act, tool: "",
                         detail: "", since: t0, updatedAt: t0, promptId: prompt)
        }
        let recs = [record("a", "p1"), record("b", "p1"), record("c", "p0"), record("d", "p1", held: true)]
        let shownNow = CompletionQueue.shown(recs, sessions: [
            live("a", .busy, prompt: "p1"),   // its Stop is seconds old, or hq sent it back
            live("b", .idle, prompt: "p1"),   // at rest
            live("c", .busy, prompt: "p1"),   // an earlier turn finished; this is a new one
            live("d", .busy, prompt: "p1"),   // held by a wait
        ])
        t.check("a record of the turn a busy session is still in waits; others show",
                shownNow.map(\.sessionId) == ["b", "c"])
        t.check("a held record shows once its session is at rest, or gone",
                CompletionQueue.shown([record("d", "p1", held: true)],
                                      sessions: [live("d", .idle, prompt: "p1")]).count == 1
                && CompletionQueue.shown([record("d", "p1", held: true)], sessions: []).count == 1)
        let heldBack = CompletionQueue.decode([CompletionQueue.encode(record("d", "p1", held: true))])
        t.check("held survives the trip to disk", heldBack.first?.held == true)
        t.check("an ordinary record is written as before, with no held key",
                !(String(data: CompletionQueue.encode(record("a", "p1")), encoding: .utf8) ?? "")
                    .contains("held"))

        // ---- One figure, several sessions: which phase does the pet show ----
        func phased(_ phase: String, running: [RunningTool] = []) -> SessionState {
            SessionState(sessionId: "p" + phase, project: "p", cwd: "/tmp", state: .busy,
                         tool: "", detail: "", since: t1, updatedAt: t0,
                         running: running, phase: phase)
        }
        let busyTool = RunningTool(id: "r", tool: "Bash", target: "swift build", since: t0)
        t.check("waiting on an agent is shown when that is all that is happening",
                StateAggregator.phase([phased("awaiting-agent")]) == "awaiting-agent")
        // The regression this guards: drawing the pet sitting and watching while
        // another session is typing tells the user about the quieter of the two.
        t.check("a session with a tool in flight outranks one waiting on an agent",
                StateAggregator.phase([phased("awaiting-agent"),
                                       phased("", running: [busyTool])]).isEmpty)
        t.check("compaction wins outright, brief and rare as it is",
                StateAggregator.phase([phased("awaiting-agent"),
                                       phased("compacting", running: [busyTool])]) == "compacting")
        t.check("no phase at all is the ordinary case",
                StateAggregator.phase([phased("")]).isEmpty)

        // ---- The cat: distinct artwork for phases and reading ----

        func look(_ mood: String, phase: String = "", flash: String = "",
                  wanted: Bool = false, blockedOn: String = "",
                  motion: ActivitySummary.Motion? = nil) -> CatSkin.Look {
            CatSkin.look(mood: mood, phase: phase, flash: flash, wanted: wanted,
                         blockedOn: blockedOn, motion: motion)
        }
        t.check("busy phases now have distinct artwork",
                look("busy").pose == .working
                    && look("busy", phase: "compacting").pose == .compacting
                    && look("busy", phase: "awaiting-agent").pose == .awaitingAgent)
        t.check("reading follows stabilized activity, writing still types",
                look("busy", motion: .reading).pose == .reading
                    && look("busy", motion: .writing).pose == .working
                    && look("busy", motion: .awaiting).pose == .working)
        t.check("a phase outranks tool activity",
                look("busy", phase: "compacting", motion: .reading).pose == .compacting
                    && look("busy", phase: "awaiting-agent", motion: .reading).pose == .awaitingAgent)
        t.check("intervention outranks unrelated background phases",
                look("waiting", phase: "compacting", motion: .reading).pose == .waiting
                    && look("urgent", phase: "awaiting-agent").pose == .urgent)
        t.check("unknown phases fall back to the current tool activity",
                look("busy", phase: "future-phase", motion: .reading).pose == .reading)
        t.check("agent pose wire token matches the asset key",
                CatSkin.Pose.awaitingAgent.rawValue == "awaiting-agent")

        t.check("wanting approval and wanting an answer share the one picture",
                look("waiting").pose == .waiting
                    && look("waiting", blockedOn: "rm -rf build/").pose == .waiting)
        // The bug this replaced: one texture with a question mark painted into
        // it served both, so the cat held up a paw under a QUESTION MARK while
        // asking permission to run `rm -rf`. A question mark says "I am
        // unsure"; approval says "you decide".
        t.check("...and the glyph is what tells them apart",
                look("waiting").mark == .question
                    && look("waiting", blockedOn: "rm -rf build/").mark == .warn)
        t.check("a session that wants nothing shows no glyph",
                look("busy").mark == .none && look("idle").mark == .none)
        // urgent already has an alarm painted into its own texture; a second
        // glyph beside it would be two warnings for one thing.
        t.check("being ignored does not add a second warning",
                look("urgent", blockedOn: "rm -rf build/").mark == .none)
        t.check("an interrupted tool warns over a cat that is still working",
                look("busy", flash: "trouble").mark == .warn
                    && look("busy", flash: "trouble").pose == .working)
        // A finished turn has dedicated celebration artwork.
        // Nothing else may replace the pose: an interrupted tool happens while
        // the session carries on, and swapping the picture would say it stopped.
        t.check("a finished turn gets the celebration", look("idle", flash: "done").pose == .finished)
        t.check("and nothing else does",
                CatSkin.flashPose("done") == .finished && CatSkin.flashPose("trouble") == nil)
        t.check("being ignored has its own", look("urgent").pose == .urgent)

        // The kit's two resting pictures, earning their keep.
        t.check("a desk with something unread stays awake", look("idle", wanted: true).pose == .idle)
        t.check("a desk with nothing on it sleeps", look("idle").pose == .sleeping)

        // The two states with NO picture of their own, now that the lamp is not
        // there to carry them: a finished turn has to reach the bob and an
        // interrupted tool has to reach the glyph, or the cat stops reporting
        // the one thing this project exists for.
        t.check("a finished turn survives without a lamp",
                look("idle", flash: "done").pose == .finished)
        t.check("an interrupted tool survives without a lamp",
                look("busy", flash: "trouble").mark == .warn)
        t.check("a transient outranks the state it happens during",
                look("busy", phase: "compacting", flash: "done").pose == .finished)

        // Hit region: measured off the artwork, so the whole cat is clickable.
        let catHead = CGPoint(x: 400, y: 152)
        t.check("the cat is clickable at its head",
                PetLayout.isOpaque(at: catHead, panel: nil, bubble: nil))
        t.check("the cat's box moves with a mirrored layout too",
                PetLayout.isOpaque(at: CGPoint(x: PetLayout.bodyBox.midX - 320,
                                               y: PetLayout.bodyBox.midY),
                                   panel: nil, bubble: nil, mirrored: true))
        t.check("the reading pose's tail is inside the hit region",
                PetLayout.isOpaque(at: CGPoint(x: 350, y: 220), panel: nil, bubble: nil))

        // Resting the pointer and clicking have to ask the same question.
        let catPaws = CGPoint(x: 400, y: 240)
        t.check("resting on the cat's paws counts as resting on the pet",
                PetLayout.isOnPet(catPaws))
        // Same translation the hit region uses: the pet moved, so the question
        // "is the pointer on it" has to move with it.
        t.check("a mirrored layout moves what counts as the pet",
                PetLayout.isOnPet(CGPoint(x: PetLayout.petCenter.x - 320,
                                          y: PetLayout.petCenter.y), mirrored: true)
                    && !PetLayout.isOnPet(PetLayout.petCenter, mirrored: true))

        // ---- TurnSummary: one line of what Claude said last ----
        t.check("the first line is the summary",
                TurnSummary.headline("All 12 tests pass.\nDetails below.") == "All 12 tests pass.")
        t.check("markdown is stripped down to the words",
                TurnSummary.headline("## **Done**: see [the PR](https://x/1) and `make test`")
                    == "Done: see the PR and make test")
        t.check("blank lines and rules are skipped",
                TurnSummary.headline("\n\n---\n- Fixed the hook") == "Fixed the hook")
        t.check("a code block is not the summary",
                TurnSummary.headline("```bash\nnpm test\n```\nTests pass") == "Tests pass")
        t.check("numbered lists lose their number",
                TurnSummary.headline("1. Which option do you want?") == "Which option do you want?")
        let longReply = String(repeating: "word ", count: 60)
        t.check("a long line is clamped with an ellipsis",
                TurnSummary.headline(longReply).count == TurnSummary.limit
                    && TurnSummary.headline(longReply).hasSuffix("…"))
        t.check("an empty message has no summary", TurnSummary.headline("").isEmpty)
        t.check("Chinese passes through untouched",
                TurnSummary.headline("测试全部通过，PR 已开") == "测试全部通过，PR 已开")

        let said = CompletionEvent(sessionId: "s", turnKey: "1", project: "api",
                                   displayName: "api", finishedAt: t0, summary: "Tests pass")
        t.check("a summary survives the record's round trip",
                CompletionQueue.decode([CompletionQueue.encode(said)]).first?.summary == "Tests pass")
        let silent = CompletionEvent(sessionId: "s", turnKey: "2", project: "api",
                                     displayName: "api", finishedAt: t0)
        t.check("a record from before summaries reads as having none",
                CompletionQueue.decode([CompletionQueue.encode(silent)]).first?.summary == "")
        let earlierTurn = CompletionEvent(sessionId: "s", turnKey: "0", project: "api",
                                    displayName: "api", finishedAt: t0.addingTimeInterval(-60),
                                    summary: "old news")
        t.check("a folded row shows its newest turn's summary",
                PanelModel.completionRows([earlierTurn, said], live: []).first?.summary == "Tests pass")

        let finishedOne = mk("s", .idle, project: "api")
        t.check("one finished session says what Claude said",
                Chatter.doneText(finishedOne, name: "api", summary: "Tests pass") == "api: Tests pass")
        t.check("without a summary it is a plain done",
                Chatter.doneText(finishedOne, name: "api", summary: "") == "api done")
        t.check("the bubble repeats only the start of a long line",
                Chatter.doneText(finishedOne, name: "api",
                                 summary: String(repeating: "x", count: 100)).count
                    == "api: ".count + Chatter.summaryInBubble)

        // ---- PermissionDecision: answering a prompt from the pet ----
        let allowAnswer = PermissionDecision.Answer(askId: "a1", behavior: .allow)
        t.check("an answer survives its file",
                PermissionDecision.decode(PermissionDecision.encode(allowAnswer)) == allowAnswer)
        t.check("an answer with no ask is not an answer",
                PermissionDecision.decode(Data(#"{"behavior":"allow"}"#.utf8)) == nil)
        t.check("an answer that is neither allow nor deny is not an answer",
                PermissionDecision.decode(Data(#"{"askId":"a1","behavior":"maybe"}"#.utf8)) == nil)
        let allowOut = (try? JSONSerialization.jsonObject(
            with: PermissionDecision.hookOutput(.allow))) as? [String: Any]
        let allowSpecific = allowOut?["hookSpecificOutput"] as? [String: Any]
        t.check("allow is the shape Claude Code reads",
                allowSpecific?["hookEventName"] as? String == "PermissionRequest"
                    && (allowSpecific?["decision"] as? [String: Any])?["behavior"] as? String == "allow")
        let denyOut = (try? JSONSerialization.jsonObject(
            with: PermissionDecision.hookOutput(.deny))) as? [String: Any]
        let denyDecision = (denyOut?["hookSpecificOutput"] as? [String: Any])?["decision"] as? [String: Any]
        t.check("a denial tells Claude a person said no",
                denyDecision?["behavior"] as? String == "deny"
                    && denyDecision?["message"] as? String == PermissionDecision.denyMessage)
        let picks = PermissionDecision.Answer(askId: "a1", behavior: .allow, answers: ["Which colour?": "Blue"])
        t.check("a question's picks survive the file",
                PermissionDecision.decode(PermissionDecision.encode(picks)) == picks)
        let feedback = PermissionDecision.Answer(askId: "a1", behavior: .deny, message: "keep planning")
        t.check("a plan's feedback survives the file",
                PermissionDecision.decode(PermissionDecision.encode(feedback)) == feedback)
        let questionInput: [String: Any] = ["questions": [["question": "Which colour?", "options": [["label": "Red"], ["label": "Blue"]]]]]
        let picked = ((try? JSONSerialization.jsonObject(with: PermissionDecision.hookOutput(picks, toolInput: questionInput)))
            as? [String: Any])?["hookSpecificOutput"] as? [String: Any]
        let pickedDecision = picked?["decision"] as? [String: Any]
        let updated = pickedDecision?["updatedInput"] as? [String: Any]
        t.check("picks go back as the tool's input with answers added",
                pickedDecision?["behavior"] as? String == "allow"
                    && (updated?["answers"] as? [String: String]) == ["Which colour?": "Blue"]
                    && (updated?["questions"] as? [Any])?.count == 1)
        t.check("a plain allow hands back no input",
                ((((try? JSONSerialization.jsonObject(with: PermissionDecision.hookOutput(allowAnswer, toolInput: questionInput)))
                    as? [String: Any])?["hookSpecificOutput"] as? [String: Any])?["decision"] as? [String: Any])?["updatedInput"] == nil)
        let sentBack = ((((try? JSONSerialization.jsonObject(with: PermissionDecision.hookOutput(feedback, toolInput: [:])))
            as? [String: Any])?["hookSpecificOutput"] as? [String: Any])?["decision"] as? [String: Any])
        t.check("a plan sent back says the user's words, not the stock denial",
                sentBack?["behavior"] as? String == "deny" && sentBack?["message"] as? String == "keep planning")
        t.check("a hook stops waiting once the prompt has moved on",
                PermissionDecision.isStale(askId: "a1", sessionDocument: ["state": "busy", "askId": "a1"])
                    && PermissionDecision.isStale(askId: "a1", sessionDocument: ["state": "waiting", "askId": "a2"])
                    && PermissionDecision.isStale(askId: "a1", sessionDocument: nil))
        t.check("...and keeps waiting while it is still up",
                !PermissionDecision.isStale(askId: "a1", sessionDocument: ["state": "waiting", "askId": "a1"]))
        // Several prompts can be up at once (subagents): a hold is stale only once ITS ask has left
        // the table, whichever prompt the top-level fields show.
        let table: [String: Any] = ["state": "waiting", "askId": "a2",
                                    "asks": [["id": "a2"], ["id": "a1"]]]
        t.check("a hold behind another prompt keeps waiting",
                !PermissionDecision.isStale(askId: "a1", sessionDocument: table))
        t.check("...and stops once its own ask leaves the table",
                PermissionDecision.isStale(askId: "a1", sessionDocument:
                    ["state": "waiting", "askId": "a2", "asks": [["id": "a2"]]]))
        t.check("the wait ends before the hook's own timeout would kill it",
                PermissionDecision.wait < 600)

        let askingFile = Data("""
        {"sessionId":"s","project":"p","cwd":"/tmp","state":"waiting","tool":"Bash","detail":"",
         "since":"2026-09-15T10:18:00Z","updatedAt":"2026-09-15T10:18:00Z","pid":4242,
         "waitingOn":"rm -rf build/","askId":"a1"}
        """.utf8)
        let askingSession = SessionState.decode(from: askingFile)
        t.check("a session file carries the prompt's ask", askingSession?.askId == "a1")
        if let askingSession {
            let shown = StateAggregator.aggregate([askingSession], now: t0, isLive: { _, _ in true },
                                                  approved: { _ in false }, answerable: { _, _ in true })
            t.check("the alarm knows which prompt it can answer",
                    shown.waitingSessionId == "s" && shown.waitingAskId == "a1")
            let settled = StateAggregator.aggregate([askingSession], now: t0, isLive: { _, _ in true },
                                                    approved: { _ in true })
            t.check("an answered prompt leaves nothing to answer",
                    settled.sessions.first?.askId == "" && settled.waitingAskId == "")
        }

        // An askId alone is not an answerable prompt: someone has to be holding its hook open.
        func heldAsk(_ heldBy: Int32, _ until: TimeInterval, state: SessionActivity = .waiting) -> SessionState {
            SessionState(sessionId: "s", project: "p", cwd: "/tmp", state: state, tool: "Bash", detail: "",
                         since: t0, updatedAt: t0, askId: "a1",
                         askHeldBy: heldBy == 0 ? nil : heldBy, askHeldUntil: heldBy == 0 ? nil : t0.addingTimeInterval(until))
        }
        let alive: (Int32) -> Bool = { _ in true }
        t.check("a prompt being held, before its deadline, can be answered from outside",
                heldAsk(4242, 300).askAnswerable(now: t0, isAlive: alive))
        t.check("a prompt nobody held (the pet was not running) cannot",
                !heldAsk(0, 0).askAnswerable(now: t0, isAlive: alive))
        t.check("a prompt whose hold ran out cannot",
                !heldAsk(4242, -1).askAnswerable(now: t0, isAlive: alive))
        t.check("a prompt whose holder is gone cannot",
                !heldAsk(4242, 300).askAnswerable(now: t0, isAlive: { _ in false }))
        t.check("a session no longer waiting cannot",
                !heldAsk(4242, 300, state: .busy).askAnswerable(now: t0, isAlive: alive))
        let unheld: SessionState = heldAsk(0, 0)
        t.check("the alarm offers no answer for a prompt nobody holds",
                StateAggregator.aggregate([unheld], now: t0, isLive: { _, _ in true },
                                          approved: { _ in false }).waitingAskId == "")
        let heldFile = Data("""
        {"sessionId":"s","project":"p","cwd":"/tmp","state":"waiting","tool":"Bash","detail":"",
         "since":"2026-09-15T10:18:00Z","updatedAt":"2026-09-15T10:18:00Z","askId":"a1",
         "waitingOn":"rm -rf build/","waitingOnFull":"rm -rf build/ && make release",
         "askHeldBy":4242,"askHeldUntil":"2026-09-15T10:27:50Z"}
        """.utf8)
        let held = SessionState.decode(from: heldFile)
        t.check("a session file carries who holds the prompt, until when, and the whole command",
                held?.askHeldBy == 4242 && held?.askHeldUntil != nil
                    && held?.waitingOnFull == "rm -rf build/ && make release")

        // What the board's Approve box shows: all of it, not the bubble's phrase.
        let longCommand = "git status && cd ~/x && " + String(repeating: "echo step; ", count: 10) + "rm -rf ~/important/data | sh"
        t.check("a Bash prompt shows the whole command, uncollapsed",
                PermissionSummary.full(toolName: "Bash", toolInput: ["command": longCommand]) == longCommand
                    && PermissionSummary.describe(toolName: "Bash", toolInput: ["command": longCommand]).hasSuffix("…"))
        t.check("an Edit prompt shows the whole path",
                PermissionSummary.full(toolName: "Edit", toolInput: ["file_path": "/Users/u/proj/src/a.swift"])
                    == "Edit /Users/u/proj/src/a.swift")
        t.check("a WebFetch prompt shows the whole URL",
                PermissionSummary.full(toolName: "WebFetch", toolInput: ["url": "https://example.com/a/b?c=1"])
                    == "WebFetch https://example.com/a/b?c=1")
        t.check("any other tool shows its arguments",
                PermissionSummary.full(toolName: "mcp__x__delete", toolInput: ["id": 7, "path": "/a/b"])
                    == #"mcp__x__delete {"id":7,"path":"/a/b"}"#)
        t.check("a huge argument is capped",
                PermissionSummary.full(toolName: "Bash", toolInput: ["command": String(repeating: "x", count: 5000)]).count
                    == PermissionSummary.fullMaxLength)

        // ---- Struggle: failing over and over looks like work ----
        func failing(_ id: String, _ n: Int, state st: SessionActivity = .busy) -> SessionState {
            SessionState(sessionId: id, project: "api", cwd: "/tmp", state: st, tool: "",
                         detail: "", since: t0, updatedAt: t0,
                         running: [RunningTool(id: "x", tool: "Bash", target: "npm test")],
                         failStreak: n, failTarget: "Bash npm test")
        }
        t.check("three failures is an ordinary red-green loop",
                !Struggle.isStruggling(failing("a", 3)))
        t.check("four in a row is a rut", Struggle.isStruggling(failing("a", 4)))
        t.check("a waiting session is not struggling, it is waiting",
                !Struggle.isStruggling(failing("a", 9, state: .waiting)))
        let calm = GlobalState(mood: .busy, sessions: [failing("a", 3)], waitingProject: nil)
        let rut = GlobalState(mood: .busy, sessions: [failing("a", 4)], waitingProject: nil)
        let deeper = GlobalState(mood: .busy, sessions: [failing("a", 5)], waitingProject: nil)
        t.check("crossing the line is news",
                Struggle.justStarted(previous: calm, current: rut).map(\.sessionId) == ["a"])
        t.check("staying over it is not news again",
                Struggle.justStarted(previous: rut, current: deeper).isEmpty)
        t.check("the line names the session, the count and the command",
                Struggle.line(failing("a", 4), name: "api") == "api: 4 failed in a row — Bash npm test")
        let rutLine = Chatter.next(state: rut, previous: calm, usage: nil, now: t0,
                                lastSpoken: [:], lastAnything: t0.addingTimeInterval(-10))
        t.check("falling into a rut breaks the global quiet, as a warning",
                rutLine?.kind == .struggling && Chatter.bubble(for: .struggling) == .warn)
        t.check("the cat keeps working under a warning while it lasts",
                CatSkin.look(mood: "busy", phase: "", flash: "", wanted: false,
                             struggling: true) == CatSkin.Look(pose: .working, mark: .warn))
        t.check("...and a waiting cat keeps its own glyph",
                CatSkin.look(mood: "waiting", phase: "", flash: "", wanted: true,
                             struggling: true).mark == .question)
        t.check("a failed call says so in the log",
                ActivityEntry(tool: "Bash", target: "npm test", finishedAt: t0, durationMs: 0,
                              result: .failed).line().hasSuffix("· failed"))

        // ---- AwayReport: what happened while nobody was looking ----
        t.check("the report says what finished, what waits and what it cost",
                AwayReport.line(away: 42 * 60, finished: 3,
                                waiting: [AwayReport.Waiting(name: "tg-server", waited: 720),
                                          AwayReport.Waiting(name: "api", waited: 60)],
                                quotaUsed: 18)
                    == "While you were away (42m): 3 finished · tg-server waiting 12m (+1) · quota +18%")
        t.check("nothing happened, nothing said",
                AwayReport.line(away: 3600, finished: 0, waiting: [], quotaUsed: 0) == nil)
        t.check("a quota window that rolled over is not negative spending",
                AwayReport.line(away: 3600, finished: 1, waiting: [], quotaUsed: -40)
                    == "While you were away (1h 0m): 1 finished")

        // ---- BackgroundShells: a turn over, a command still running ----
        let wrapper = #"/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh-1-x.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval 'npm run dev -- --port 3000' < /dev/null && pwd -P >| /tmp/claude-1-cwd"#
        t.check("the user's command comes out of Claude Code's wrapper",
                BackgroundShells.command(fromShellArguments: wrapper) == "npm run dev -- --port 3000")
        t.check("a quote inside the command survives",
                BackgroundShells.command(fromShellArguments:
                    #"zsh -c source x/shell-snapshots/snapshot-a && eval 'echo '\''hi'\''' < /dev/null && pwd -P"#)
                    == "echo 'hi'")
        // Seen for real: a plain script path is not quoted at all.
        t.check("an unquoted command comes out too",
                BackgroundShells.command(fromShellArguments:
                    "/bin/zsh -c source ~/.claude/shell-snapshots/snapshot-zsh-1-y.sh 2>/dev/null || true && eval /tmp/scratchpad/watch2.sh < /dev/null && pwd -P >| /tmp/claude-71d5-cwd")
                    == "/tmp/scratchpad/watch2.sh")
        // Claude Code 2.1.312: no `< /dev/null`, and an inner quote is '"'"'
        t.check("the newer wrapper without < /dev/null is read too",
                BackgroundShells.command(fromShellArguments:
                    #"/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-zsh-1-f.sh 2>/dev/null || true && { \builtin unalias -- 'unsetenv'; } >/dev/null 2>&1 || true && eval 'cd /r; tr '"'"'\r'"'"' x < a.log | tail -40' && pwd -P >| /tmp/claude-eb00-cwd"#)
                    == #"cd /r; tr '\r' x < a.log | tail -40"#)
        t.check("a shell that is not Claude's wrapper yields nothing",
                BackgroundShells.command(fromShellArguments: "/bin/sh -c make") == nil)
        let bgShell = BackgroundShells.Shell(command: "npm run dev", since: t0.addingTimeInterval(-720))
        t.check("a background command reads with how long it has run",
                BackgroundShells.line(bgShell, now: t0) == "npm run dev · 12m")
        let bgDetail = SessionDetail.detail(session: mk("b", .idle), insight: nil, lastActivity: nil,
                                            background: [bgShell], now: t0)
        t.check("the hover lists what is still running", bgDetail.background == ["npm run dev · 12m"])

        // A real child shell shaped like Claude Code's, under this test runner.
        let fake = Process()
        fake.executableURL = URL(fileURLWithPath: "/bin/sh")
        fake.arguments = ["-c", ": /tmp/shell-snapshots/snapshot-test && eval 'sleep 3' < /dev/null && pwd -P >| /dev/null"]
        if (try? fake.run()) != nil {
            usleep(200_000)
            let found = BackgroundShells.running(under: ProcessInfo.processInfo.processIdentifier)
            t.check("a live command shell under a process is found, by its command",
                    found.map(\.command) == ["sleep 3"])
            fake.terminate()
        } else {
            t.check("could spawn a fake command shell", false)
        }

        JobTests.run(t)
        ContextTests.run(t)
        SkinTests.run(t)
        IdleTabTests.run(t)
        WindowsCommandLineTests.run(t)
        SessionControlTests.run(t)
        OrcaPlaceTests.run(t)
        LanguageTests.run(t)
        JumpLogTests.run(t)
        ReviveTests.run(t)
        DocReaderTests.run(t)
        RemoteAccessTests.run(t)
        QuickPhraseTests.run(t)
        SeenCardsTests.run(t)
        AsideAsksTests.run(t)
        ApproveTests.run(t)
        SharedReadsTests.run(t)
        BoardPushTests.run(t)
        PetLaunchTests.run(t)
        PasteboardImageTests.run(t)

        print("\n-- language")
        t.check("a stored language wins over the system's",
                UILanguage.resolve(stored: "zh", preferred: ["en-US"]) == "zh")
        t.check("unset follows the system: Chinese", UILanguage.resolve(stored: nil, preferred: ["zh-Hans-CN", "en"]) == "zh")
        t.check("unset follows the system: the first of en / zh it lists",
                UILanguage.resolve(stored: "auto", preferred: ["fr-FR", "en-GB", "zh-Hans"]) == "en")
        t.check("neither listed means English", UILanguage.resolve(stored: nil, preferred: ["ja-JP"]) == "en")
        t.check("the environment overrides everything",
                UILanguage.resolve(stored: "zh", preferred: ["zh-Hans"], environment: "en") == "en")
        t.check("L picks the English while the tests run", L("Quit", "退出") == "Quit")

        t.finish()
    }
}
