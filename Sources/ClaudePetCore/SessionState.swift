import Foundation

/// What a single Claude Code session is doing right now.
public enum SessionActivity: String, Sendable, Decodable {
    case idle
    case busy
    case waiting
}

/// Which terminal tab a session is running in, when we could identify one.
///
/// Optional on purpose: a session started from a terminal we cannot address
/// simply has no reference, and its row in the panel is not clickable. Being a
/// plain Optional is also what lets state files written before this existed
/// still decode — a missing key decodes to nil rather than throwing.
public struct TerminalRef: Sendable, Equatable, Decodable {
    /// "orca", "iterm2" or "vscode". Free-form rather than an enum so an unknown value
    /// written by a newer pet-emit degrades to "no jump" instead of failing the
    /// whole decode and dropping the session from the panel.
    public let kind: String
    /// Whatever that terminal uses to address a tab. Orca issues its own handle;
    /// iTerm2's is the raw ITERM_SESSION_ID, parsed at jump time. An editor has
    /// none, so its handle is "<app>|<session directory>".
    public let handle: String

    public init(kind: String, handle: String) {
        self.kind = kind
        self.handle = handle
    }
}

/// One tool call that has started and not yet reported back.
///
/// Keyed by Claude Code's own `tool_use_id`, which it puts on both PreToolUse
/// and PostToolUse. Matching by tool NAME instead would collapse two parallel
/// Bash calls into one and leave a finished call showing as running.
public struct RunningTool: Sendable, Equatable, Decodable {
    public let id: String
    public let tool: String
    /// A short, deliberately incomplete description — see ActivitySummary.
    public let target: String
    public let since: Date?

    public init(id: String, tool: String, target: String, since: Date? = nil) {
        self.id = id
        self.tool = tool
        self.target = target
        self.since = since
    }

    private enum CodingKeys: String, CodingKey { case id, tool, target, since }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) as? String ?? ""
        tool = (try? c.decodeIfPresent(String.self, forKey: .tool)) as? String ?? ""
        target = (try? c.decodeIfPresent(String.self, forKey: .target)) as? String ?? ""
        since = try? c.decodeIfPresent(Date.self, forKey: .since)
    }
}

/// One session's state, mirrored from ~/.claude/pet/sessions/<sessionId>.json
/// Decodable only: nothing in the project ever encodes one. A synthesised
/// Encodable would not round-trip anyway — decode sets .iso8601 for dates and
/// an encoder would default to seconds-since-2001.
public struct SessionState: Sendable, Equatable, Decodable {
    public let sessionId: String
    public let project: String
    public let cwd: String
    public let state: SessionActivity
    public let tool: String
    public let detail: String
    public let since: Date
    public let updatedAt: Date
    public let terminal: TerminalRef?
    /// The Claude Code process this session belongs to, when pet-emit could find
    /// it. Liveness is decided from this rather than from `updatedAt`: an open
    /// but idle session writes no hooks, so its timestamp stands still while the
    /// session is very much alive. Optional so files written before this existed
    /// still decode — those fall back to the timeout.
    public let pid: Int32?
    /// When the user last typed into this session, as opposed to the session
    /// doing things on its own. Drives un-hiding: a muted session comes back
    /// only when the human speaks to it again. Nil for sessions last written
    /// before this field existed, and for ones never spoken to.
    public let lastPromptAt: Date?
    /// A short phrase naming what this session is waiting for approval on, e.g.
    /// "rm -rf build/" or "Edit AppMain.swift". Empty when it is not waiting, or
    /// when the session predates PermissionRequest support.
    public let waitingOn: String
    /// Tool calls in flight right now. Empty for state files written before this
    /// existed, which read as "nothing known to be running" rather than as an
    /// error.
    public let running: [RunningTool]
    /// Claude Code's own identifier for the current turn, when it sent one.
    public let promptId: String
    /// A multi-event phase the session is in the middle of — currently only
    /// "compacting". Empty for the ordinary case and for older state files.
    public let phase: String
    /// When a tool call last came back interrupted, if one has. Watched for
    /// changes, so it fires a warning once rather than continuously.
    public let troubleAt: Date?
    /// When an API error ended its turn, while it has done nothing since — see Revive.
    public let stopFailedAt: Date?
    /// Background agents and workflows this session is waiting on, by their
    /// structural names. Non-empty only on a turn that ended while one was still
    /// running — which is the turn the pet must NOT call finished.
    public let backgroundAgents: [String]
    /// Which permission prompt is up, minted by pet-emit per PermissionRequest.
    /// Non-empty only while one is, and only then can the pet answer it — see
    /// PermissionDecision.
    public let askId: String
    /// What the prompt would allow, in full — the whole command, the whole path or URL, a
    /// tool's arguments — for the board's Approve box. `waitingOn` is the 48-character phrase
    /// for a bubble, and approving from a phrase is approving something unread.
    public let waitingOnFull: String
    /// What kind of prompt `askId` is: "" for a permission, "question" for AskUserQuestion's
    /// menu, "plan" for ExitPlanMode's plan approval. Only a permission takes Allow / Deny;
    /// the other two are answered on the board with their own controls.
    public let askKind: String
    /// The pet-emit process holding this prompt's hook open, and until when. An askId alone
    /// does not mean anyone is listening: the hold ends after `PermissionDecision.wait`, and
    /// none starts when the pet was not running as the prompt came up — a click then writes a
    /// file nobody reads. See `askAnswerable`.
    public let askHeldBy: Int32?
    public let askHeldUntil: Date?
    /// The shell command `askId` asks to run, for a Bash prompt: approving it starts a shell
    /// running exactly this (StateAggregator.wasApproved). Cut to its start when long; "" for
    /// any other prompt.
    public let askCommand: String
    /// The parts of a long command to read first (CommandLead), and the subagent that asks (AgentName);
    /// empty for a short one, and for the main session.
    public let askLead: [String]
    public let askLeadMore: Int
    public let asker: String
    public let askerType: String
    /// Tool calls failed in a row, and the last one that did ("Bash npm test").
    /// Zero after any success — see `Struggle`.
    public let failStreak: Int
    public let failTarget: String
    /// Claude Code's transcript of this session, as the hook was told it.
    /// Empty for files written before this existed.
    public let transcript: String

    public init(
        sessionId: String,
        project: String,
        cwd: String,
        state: SessionActivity,
        tool: String,
        detail: String,
        since: Date,
        updatedAt: Date,
        terminal: TerminalRef? = nil,
        pid: Int32? = nil,
        lastPromptAt: Date? = nil,
        waitingOn: String = "",
        running: [RunningTool] = [],
        promptId: String = "",
        phase: String = "",
        troubleAt: Date? = nil,
        stopFailedAt: Date? = nil,
        backgroundAgents: [String] = [],
        askId: String = "",
        waitingOnFull: String = "",
        askKind: String = "",
        askHeldBy: Int32? = nil,
        askHeldUntil: Date? = nil,
        askCommand: String = "",
        askLead: [String] = [],
        askLeadMore: Int = 0,
        asker: String = "",
        askerType: String = "",
        failStreak: Int = 0,
        failTarget: String = "",
        transcript: String = ""
    ) {
        self.sessionId = sessionId
        self.project = project
        self.cwd = cwd
        self.state = state
        self.tool = tool
        self.detail = detail
        self.since = since
        self.updatedAt = updatedAt
        self.terminal = terminal
        self.pid = pid
        self.lastPromptAt = lastPromptAt
        self.waitingOn = waitingOn
        self.running = running
        self.promptId = promptId
        self.phase = phase
        self.troubleAt = troubleAt
        self.stopFailedAt = stopFailedAt
        self.backgroundAgents = backgroundAgents
        self.askId = askId
        self.waitingOnFull = waitingOnFull
        self.askKind = askKind
        self.askHeldBy = askHeldBy
        self.askHeldUntil = askHeldUntil
        self.askCommand = askCommand
        self.askLead = askLead
        self.askLeadMore = askLeadMore
        self.asker = asker
        self.askerType = askerType
        self.failStreak = failStreak
        self.failTarget = failTarget
        self.transcript = transcript
    }

    private enum CodingKeys: String, CodingKey {
        case sessionId, project, cwd, state, tool, detail, since, updatedAt
        case terminal, pid, lastPromptAt, waitingOn, running, promptId, phase, troubleAt, stopFailedAt
        case backgroundAgents, askId, failStreak, failTarget, transcript
        case waitingOnFull, askKind, askHeldBy, askHeldUntil, askCommand, askLead, askLeadMore, asker, askerType
    }

    /// Hand-written so that a damaged OPTIONAL field cannot take the whole
    /// session down with it.
    ///
    /// `Date?` is not lenient: Optional covers a missing key, but a key present
    /// with a value the decoder rejects — `"lastPromptAt": ""` — throws, and a
    /// throw here means the session silently vanishes from the panel. The
    /// required fields still throw on purpose: a state file with no `state` is
    /// not a session, and skipping it is correct.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        project = try c.decode(String.self, forKey: .project)
        cwd = try c.decode(String.self, forKey: .cwd)
        state = try c.decode(SessionActivity.self, forKey: .state)
        tool = try c.decode(String.self, forKey: .tool)
        detail = try c.decode(String.self, forKey: .detail)
        since = try c.decode(Date.self, forKey: .since)
        updatedAt = try c.decode(Date.self, forKey: .updatedAt)
        terminal = try? c.decodeIfPresent(TerminalRef.self, forKey: .terminal)
        pid = try? c.decodeIfPresent(Int32.self, forKey: .pid)
        lastPromptAt = try? c.decodeIfPresent(Date.self, forKey: .lastPromptAt)
        waitingOn = (try? c.decodeIfPresent(String.self, forKey: .waitingOn)) as? String ?? ""
        running = (try? c.decodeIfPresent([RunningTool].self, forKey: .running)) as? [RunningTool] ?? []
        promptId = (try? c.decodeIfPresent(String.self, forKey: .promptId)) as? String ?? ""
        phase = (try? c.decodeIfPresent(String.self, forKey: .phase)) as? String ?? ""
        troubleAt = try? c.decodeIfPresent(Date.self, forKey: .troubleAt)
        stopFailedAt = try? c.decodeIfPresent(Date.self, forKey: .stopFailedAt)
        backgroundAgents =
            (try? c.decodeIfPresent([String].self, forKey: .backgroundAgents)) as? [String] ?? []
        askId = (try? c.decodeIfPresent(String.self, forKey: .askId)) as? String ?? ""
        waitingOnFull = (try? c.decodeIfPresent(String.self, forKey: .waitingOnFull)) as? String ?? ""
        askKind = (try? c.decodeIfPresent(String.self, forKey: .askKind)) as? String ?? ""
        askHeldBy = (try? c.decodeIfPresent(Int32.self, forKey: .askHeldBy)) ?? nil
        askHeldUntil = (try? c.decodeIfPresent(Date.self, forKey: .askHeldUntil)) ?? nil
        askCommand = (try? c.decodeIfPresent(String.self, forKey: .askCommand)) as? String ?? ""
        askLead = (try? c.decodeIfPresent([String].self, forKey: .askLead)) as? [String] ?? []
        askLeadMore = (try? c.decodeIfPresent(Int.self, forKey: .askLeadMore)) as? Int ?? 0
        asker = (try? c.decodeIfPresent(String.self, forKey: .asker)) as? String ?? ""
        askerType = (try? c.decodeIfPresent(String.self, forKey: .askerType)) as? String ?? ""
        failStreak = (try? c.decodeIfPresent(Int.self, forKey: .failStreak)) as? Int ?? 0
        failTarget = (try? c.decodeIfPresent(String.self, forKey: .failTarget)) as? String ?? ""
        transcript = (try? c.decodeIfPresent(String.self, forKey: .transcript)) as? String ?? ""
    }

    /// Can a click outside the terminal answer this prompt right now? Only while a pet-emit is
    /// actually holding its hook open: alive, and before the end of its wait.
    public func askAnswerable(now: Date, isAlive: (Int32) -> Bool = Portable.processExists) -> Bool {
        guard state == .waiting, !askId.isEmpty, let until = askHeldUntil, now < until,
              let holder = askHeldBy, holder > 0
        else { return false }
        return isAlive(holder)
    }

    /// Decode one state file. Returns nil on any malformed input — a broken file
    /// must never take the pet down, it is just skipped.
    public static func decode(from data: Data) -> SessionState? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try? decoder.decode(SessionState.self, from: data)
    }

    /// Can a process that started at `start` be this session's `pid`? A pid reused since by some
    /// other process started after the session's last hook. `updatedAt` is written in whole
    /// seconds (cut, not rounded), so the process that wrote it can have started up to a second
    /// past it: a `claude --resume` left idle has written only its SessionStart hook, in the
    /// second it started. Nil (no start time to read) is never this session's.
    public func mayBeRunBy(processStartedAt start: Date?) -> Bool {
        guard let start else { return false }
        return start < updatedAt.addingTimeInterval(1)
    }
}
