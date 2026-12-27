import Foundation

/// The steps of a long shell command to read first when it asks for permission: the `rm -rf` at the
/// end of six harmless ones. A reader's aid, never the whole story: it goes by how the command is
/// written and can miss a step, so the command itself is always shown with it.
public struct CommandLead: Equatable {
    /// Up to three steps, in the order they run; the ones hardest to take back when there are more.
    public let parts: [String]
    /// How many more of the kind there are.
    public let more: Int
    /// The one of them hardest to take back; nil when they are only what a rule is offered for.
    public let worst: String?

    static let maxParts = 3
    static let maxLength = 200
    /// A command longer than this is read up to here.
    static let maxRead = 300_000

    /// - Parameter suggested: the rules Claude Code offers to add for this prompt
    ///   (`permission_suggestions`), as written: "git push:*". They say which step it stopped at, when
    ///   nothing in the command is of the kind that is hard to take back.
    /// - Returns: nothing for a command of one step, which says it all itself.
    public static func of(_ command: String, suggested: [String] = []) -> CommandLead {
        let steps = ShellReader(String(command.prefix(maxRead)).replacingOccurrences(of: "\r\n", with: "\n")).steps()
        var found: [(text: String, weight: Int)] = [], at: [String: Int] = [:]
        for step in steps {
            for f in Heavy.parts(step) {
                let text = clip(f.text)
                if let i = at[text] { found[i].weight = max(found[i].weight, f.weight) } else { at[text] = found.count; found.append((text, f.weight)) }
            }
        }
        if found.isEmpty {
            let named = steps.filter { step in suggested.contains { matches(step.shown, rule: $0) } }
            // All of them named says nothing.
            guard named.count < steps.count else { return CommandLead(parts: [], more: 0, worst: nil) }
            return CommandLead(parts: Array(named.map { clip($0.shown) }.prefix(maxParts)), more: max(0, named.count - maxParts), worst: nil)
        }
        if steps.count == 1, found.count == 1, found[0].text == clip(command) { return CommandLead(parts: [], more: 0, worst: nil) }
        let ranked = found.indices.sorted { (-found[$0].weight, $0) < (-found[$1].weight, $1) }
        let kept = ranked.prefix(maxParts).sorted()
        return CommandLead(parts: kept.map { found[$0].text }, more: found.count - kept.count, worst: found[ranked[0]].text)
    }

    /// The command in a bubble's few words: all of it when it fits, else the step to look at, marked as
    /// taken out of the middle. Nil when there is none: then its start will do.
    public func phrase(of command: String, limit: Int = PermissionSummary.maxLength) -> String? {
        guard let worst, command.prefix(limit * 4).split(whereSeparator: \.isWhitespace).joined(separator: " ").count > limit || command.count > limit * 4 else { return nil }
        let room = limit - 4
        return "… " + (worst.count > room ? String(worst.prefix(room)) : worst) + " …"
    }

    private static func clip(_ s: String) -> String {
        let flat = s.prefix(maxLength * 4).replacingOccurrences(of: "\\\n", with: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return flat.count > maxLength ? String(flat.prefix(maxLength - 1)) + "…" : flat
    }

    private static func matches(_ step: String, rule: String) -> Bool {
        var r = rule
        for end in [":*", " *", "*"] where r.hasSuffix(end) { r = String(r.dropLast(end.count)); break }
        r = r.trimmingCharacters(in: .whitespaces)
        return !r.isEmpty && (step == r || step.hasPrefix(r + " "))
    }
}

// MARK: - Reading a command

/// One step of a command: what stands between `&&`, `||`, `;`, `|`, `&` and line ends.
final class ShellStep {
    var text = ""
    /// Its words, quotes taken off.
    var words: [String] = []
    /// The steps inside it: `( … )`, `$( … )`, `<( … )`, backticks.
    var inner: [ShellStep] = []
    /// The text of its here-documents.
    var body = ""
    /// The step whose output it reads.
    var source: ShellStep?

    static let keywords: Set<String> = ["do", "then", "else", "elif", "if", "while", "until", "!", "{", "time"]

    /// As written, without a leading `do`, `then`, `!`.
    var shown: String {
        var s = Substring(text)
        for _ in 0..<10 {
            let word = s.prefix { !$0.isWhitespace }
            guard word.count < s.count, Self.keywords.contains(String(word)) else { break }
            s = s.dropFirst(word.count).drop { $0.isWhitespace }
        }
        return String(s)
    }
}

/// Reads a command once, front to back. Not a shell: enough of the grammar to tell a step from words in
/// quotes, comments and here-documents. What it can't make sense of it takes as plain words.
struct ShellReader {
    private let c: [Character]
    private var i = 0
    private static let maxDepth = 40
    /// How many readers this one is inside of: the text of backticks and here-documents is read again.
    private let level: Int
    private static let maxLevel = 3

    init(_ text: String, level: Int = 0) {
        c = Array(text)
        self.level = level
    }

    func steps() -> [ShellStep] {
        var r = self
        return r.region(closing: nil, depth: 0)
    }

    /// The steps in the `$( … )` and backticks of a text that is otherwise plain, a here-document's.
    func substitutions() -> [ShellStep] {
        var r = self, out: [ShellStep] = []
        while r.i < r.c.count {
            if r.c[r.i] == "\\" { r.i += 2; continue }
            if r.opens(at: r.i) { out += r.nested(depth: 0) } else { r.i += 1 }
        }
        return out
    }

    /// Whether a `$(` or a backtick starts here.
    private func opens(at k: Int) -> Bool { c[k] == "`" || (c[k] == "$" && k + 1 < c.count && c[k + 1] == "(") }

    /// Reads a `$( … )`, `( … )`, `<( … )` or backticks from its first character to past its last.
    private mutating func nested(depth: Int) -> [ShellStep] {
        if c[i] == "`" {
            var inside = ""
            i += 1
            while i < c.count, c[i] != "`" {
                if c[i] == "\\", i + 1 < c.count { i += 1 }
                inside.append(c[i])
                i += 1
            }
            i += 1
            return level < Self.maxLevel ? ShellReader(inside, level: level + 1).steps() : []
        }
        i += c[i] == "(" ? 1 : 2
        return region(closing: ")", depth: depth + 1)
    }

    private struct Doc { let word: String, tabs: Bool, quoted: Bool, step: ShellStep }

    private mutating func region(closing: Character?, depth: Int) -> [ShellStep] {
        var out: [ShellStep] = [], step = ShellStep(), start = i
        var word = "", inWord = false, docs: [Doc] = [], cases = 0
        var piped = false       // the operator before this step is a |
        var leading = true      // only keywords so far in this step

        func open() { inWord = true }
        func endWord() {
            guard inWord else { return }
            if leading, word == "case" { cases += 1 } else if leading, word == "esac" { cases = max(0, cases - 1) }
            leading = leading && ShellStep.keywords.contains(word)
            step.words.append(word)
            word = ""
            inWord = false
        }
        func endStep(at end: Int, keep: Bool = true) {
            endWord()
            if step.words.isEmpty, step.inner.isEmpty {     // a | at the end of a line goes on in the next
                step = ShellStep()
                return
            }
            step.text += String(c[min(start, end)..<end])
            step.text = step.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if keep || !step.inner.isEmpty {
                if piped { step.source = out.last }
                out.append(step)
            }
            step = ShellStep()
            piped = false
            leading = true
        }

        while i < c.count {
            let ch = c[i], next: Character = i + 1 < c.count ? c[i + 1] : " ", last: Character = i > start ? c[i - 1] : " "
            if ch == closing, cases == 0 {
                endStep(at: i)
                i += 1
                return out
            }
            switch ch {
            case "\\":
                if next == "\n" {       // one step on two lines
                    endWord()
                } else {
                    open()
                    word.append(next)
                }
                i = min(i + 2, c.count)
            case "'":
                open()
                let escapes = last == "$"
                i += 1
                while i < c.count, c[i] != "'" {
                    if escapes, c[i] == "\\", i + 1 < c.count { i += 1 }
                    word.append(c[i])
                    i += 1
                }
                i = min(i + 1, c.count)
            case "\"":
                open()
                i += 1
                while i < c.count, c[i] != "\"" {
                    if c[i] == "\\", i + 1 < c.count {
                        word.append(c[i + 1])
                        i += 2
                    } else if depth < Self.maxDepth, opens(at: i) {
                        let from = i
                        step.inner += nested(depth: depth)
                        i = min(i, c.count)
                        word += String(c[from..<i])
                    } else {
                        word.append(c[i])
                        i += 1
                    }
                }
                i = min(i + 1, c.count)
            case "#" where !inWord:
                let from = i
                while i < c.count, c[i] != "\n" { i += 1 }
                step.text += String(c[start..<from])
                start = i
            case _ where depth < Self.maxDepth && (opens(at: i) || ((ch == "<" || ch == ">") && next == "(")):
                open()
                let from = i
                step.inner += nested(depth: depth)
                i = min(i, c.count)
                word += String(c[from..<i])
            case "(" where next == ")":     // f() { …
                endStep(at: i, keep: false)
                i += 2
                start = i
            case "(" where depth < Self.maxDepth:
                let list = inWord           // a=(rm x), *(rm|mv): no steps, but for a $( ) in them
                let from = i
                let steps = nested(depth: depth)
                i = min(i, c.count)
                step.inner += list ? steps.flatMap(\.inner) : steps
                if list { word += String(c[from..<i]) }
            case ")":                       // the end of a case's pattern
                endStep(at: i, keep: false)
                i += 1
                start = i
            case "<" where next == "<" && i + 2 < c.count && c[i + 2] == "<":
                endWord()
                step.words.append("<<<")
                i += 3
            case "<" where next == "<":
                endWord()
                var j = i + 2, name = "", quoted = false
                let tabs = j < c.count && c[j] == "-"
                if tabs { j += 1 }
                while j < c.count, c[j] == " " { j += 1 }
                while j < c.count, c[j].isLetter || c[j].isNumber || "_'\"\\-.".contains(c[j]) {
                    if "'\"\\".contains(c[j]) { quoted = true } else { name.append(c[j]) }
                    j += 1
                }
                if let first = name.first, !first.isNumber { docs.append(Doc(word: name, tabs: tabs, quoted: quoted, step: step)) }
                i = j
            case "\n":
                endStep(at: i)
                i += 1
                for doc in docs { read(doc, nested: closing != nil) }
                docs = []
                start = i
            case ";":
                endStep(at: i)
                i += 1
                start = i
            // Not 2>&1, &>file or >|file.
            case "&" where last != ">" && last != "<" && next != ">", "|" where last != ">":
                endStep(at: i)
                piped = ch == "|" && next != "|"
                i += next == ch || (ch == "|" && next == "&") ? 2 : 1
                start = i
            case _ where ch.isWhitespace:
                endWord()
                i += 1
            default:
                open()
                word.append(ch)
                i += 1
            }
        }
        i = min(i, c.count)
        endStep(at: i)
        return out
    }

    /// The lines of a here-document, up to its end.
    private mutating func read(_ doc: Doc, nested: Bool) {
        var body = ""
        while i < c.count {
            let from = i
            while i < c.count, c[i] != "\n" { i += 1 }
            let line = String(c[from..<i])
            i = min(i + 1, c.count)
            let bare = doc.tabs ? String(line.drop { $0 == "\t" }) : line
            if bare == doc.word { break }
            if nested, bare.hasPrefix(doc.word + ")") {     // $(cat <<EOF … EOF)
                i = from + line.count - bare.count + doc.word.count
                break
            }
            body += line + "\n"
        }
        doc.step.body += body
        if !doc.quoted, level < Self.maxLevel, body.contains("$(") || body.contains("`") { doc.step.inner += ShellReader(body, level: level + 1).substitutions() }
    }
}

// MARK: - What is hard to take back

private enum Heavy {
    typealias Part = (text: String, weight: Int)
    private static let shells: Set<String> = ["bash", "sh", "zsh", "dash", "ksh"]
    /// What runs the command after it, and which of its one-letter options take a value.
    private static let wrappers: [String: String] = ["env": "uCS", "nohup": "", "command": "", "exec": "a", "caffeinate": "tw", "nice": "n",
                                                     "timeout": "sk", "gtimeout": "sk", "xargs": "InPLsdEaJR", "builtin": "", "stdbuf": "ioe", "arch": ""]

    /// What reads a program from its input.
    private static let interpreters: Set<String> = ["python", "python3", "node", "perl", "ruby"]

    /// The parts of a step that delete, overwrite by force, push, publish or run as root: the step itself,
    /// or those inside its brackets, or in what it hands to another shell, user, machine or container.
    static func parts(_ step: ShellStep, depth: Int = 0) -> [Part] {
        guard depth < 6 else { return [] }
        func inside(_ text: String) -> [Part] { ShellReader(text).steps().flatMap { parts($0, depth: depth + 1) } }
        /// The same step without what stands before `words`: sudo, or `docker exec name`.
        func run(_ words: [String]) -> [Part] {
            let s = ShellStep()
            (s.text, s.words, s.inner, s.body, s.source) = (step.text, words, step.inner, step.body, step.source)
            if !words.contains("<<<"), let k = step.words.firstIndex(of: "<<<"), k + 1 < step.words.count { s.words += step.words[k...(k + 1)] }
            return parts(s, depth: depth + 1)
        }
        /// As written, with the machine or user it is for; and what doesn't show in that.
        func carried(_ found: [Part]) -> [Part] {
            let shown = step.shown
            if shown.count > CommandLead.maxLength { return found }
            var hidden = found.filter { !shown.contains($0.text) }
            if let most = found.filter({ shown.contains($0.text) }).map(\.weight).max() { return [(shown, most)] + hidden }
            // ssh host bash <<EOF … rm -rf /data
            guard shown.count <= 40, let first = hidden.indices.max(by: { (hidden[$0].weight, -$0) < (hidden[$1].weight, -$1) }) else { return hidden }
            hidden[first].text = shown + " … " + hidden[first].text
            return hidden
        }
        let within = step.inner.flatMap { parts($0, depth: depth + 1) }
        let w = command(step.words)
        guard let head = w.first.map({ ($0 as NSString).lastPathComponent }) else { return within }
        let args = Array(w.dropFirst())
        /// What a shell started here reads: a here-document, a here-string, or what is piped to it.
        func input() -> [Part] {
            if let k = step.words.firstIndex(of: "<<<"), k + 1 < step.words.count { return inside(step.words[k + 1]) }
            if !step.body.isEmpty { return inside(step.body) }
            guard let source = step.source else { return [] }
            if !source.body.isEmpty { return inside(source.body) }
            let from = command(source.words)
            if from.first == "echo" || from.first == "printf" { return inside(from.dropFirst().joined(separator: " ")) }
            return fetches(source) ? [(source.shown + " | " + step.shown, 2)] : []
        }
        /// `$(curl …)` or `<(curl …)` as the program to run.
        func fetched(_ program: String?) -> [Part] {
            guard let program, ["$(", "<(", "`"].contains(where: program.hasPrefix), step.inner.contains(where: fetches) else { return [] }
            return [(step.shown, 2)]
        }

        switch head {
        case "sudo", "doas":
            let rest = options(args, valued: "ugpCDhrtTUR")
            if rest == ["true"] || (rest.isEmpty && letters("vlkKV", in: args)) { return within }
            // Root for a look weighs less than any rm; root for an rm -rf more than that.
            let found = rest.isEmpty ? input() : run(rest)
            return within + (found.isEmpty ? [(step.shown, 1)] : carried(found).map { ($0.text, $0.weight + 1) })
        case "su":
            let k = args.firstIndex { $0 == "-c" || $0 == "--command" }
            return within + (k.map { $0 + 1 < args.count ? carried(inside(args[$0 + 1])) : [] } ?? input())
        case "eval": return within + fetched(args.first) + inside(args.joined(separator: " "))
        case "source", ".": return within + fetched(args.first)
        case "trap": return within + carried(inside(options(args, valued: "").first ?? ""))
        case "ssh":
            let far = Array(options(args, valued: "BbcDEeFIiJLlmOopQRSWw").dropFirst())
            let reads = far.isEmpty || shells.contains(command(ShellReader(far.joined(separator: " ")).steps().first?.words ?? []).first ?? "")
            return within + carried(inside(far.joined(separator: " ")) + (reads ? input() : []))
        case "docker", "podman", "docker-compose", "kubectl", "oc":
            // The options before the name take values of all kinds: the command is where one is known.
            guard let k = args.prefix(6).firstIndex(where: { $0 == "exec" || $0 == "run" }) else { break }
            let rest = args.dropFirst(k + 1)
            for at in rest.indices.prefix(40) where !rest[at].hasPrefix("-") {
                let found = run(Array(rest[at...])).filter { f in !within.contains { $0.text == f.text } }
                if !found.isEmpty { return within + carried(found) }
            }
            return within
        case "find":
            guard weight(head, args) == 0, let k = args.firstIndex(where: { ["-exec", "-execdir", "-ok", "-okdir"].contains($0) }) else { break }
            return within + carried(run(Array(args[(k + 1)...])))
        case _ where shells.contains(head):
            if let k = args.firstIndex(where: { $0.hasPrefix("-") && !$0.hasPrefix("--") && $0.contains("c") }), k + 1 < args.count {
                return within + fetched(args[k + 1]) + inside(args[k + 1])
            }
            let file = args.first { !$0.hasPrefix("-") }
            return within + (file == nil || letters("s", in: args) ? input() : fetched(file))
        case _ where interpreters.contains(head):
            if let source = step.source, args.isEmpty || args.first == "-", fetches(source) { return within + input() }
        default: break
        }
        let own = weight(head, args)
        return own > 0 ? within + [(step.shown, own)] : within
    }

    /// Whether it gets its output from the net.
    private static func fetches(_ step: ShellStep) -> Bool {
        let head = command(step.words).first
        return head == "curl" || head == "wget"
    }

    /// A one-letter option, alone or in a bundle: r in "-rf".
    private static func letters(_ letters: String, in list: [String]) -> Bool {
        list.contains { a in a.hasPrefix("-") && !a.hasPrefix("--") && a.contains { letters.contains($0) } }
    }

    /// The words from the command itself on: without `do`, redirections, X=1, and what runs it.
    private static func command(_ words: [String]) -> [String] {
        var w: [String] = [], k = 0
        while k < words.count {
            let x = words[k]
            if x == "<<<" { k += 2; continue }
            let sign = x.drop { $0.isNumber || $0 == "&" }
            if let s = sign.first, s == ">" || s == "<", !sign.hasPrefix("<("), !sign.hasPrefix(">(") {
                k += sign.allSatisfy({ "<>&|".contains($0) }) ? 2 : 1     // > file, >file
                continue
            }
            w.append(x)
            k += 1
        }
        var at = 0, wrapped = 0
        while at < w.count, wrapped < 20 {
            let x = w[at]
            if ShellStep.keywords.contains(x) {
                at += x == "time" && at + 1 < w.count && w[at + 1] == "-p" ? 2 : 1
            } else if x == "function" {
                at += 2
            } else if let eq = x.firstIndex(of: "="), eq != x.startIndex, x[..<eq].allSatisfy({ $0 == "_" || $0 == "+" || $0.isLetter || $0.isNumber }) {
                at += 1
            } else if x == "command", at + 1 < w.count, ["-v", "-V"].contains(w[at + 1]) {
                return []       // only asks where it is
            } else if x.hasPrefix("python"), at + 2 < w.count, w[at + 1] == "-m" {
                at += 2
            } else if let valued = wrappers[(x as NSString).lastPathComponent] {
                wrapped += 1
                let rest = options(Array(w[(at + 1)...]), valued: valued)
                at = w.count - rest.count + (x.hasSuffix("timeout") ? 1 : 0)
            } else {
                break
            }
        }
        return Array(w.dropFirst(at))
    }

    /// The words after the leading options, of which the one-letter ones in `valued`, and `long`, take the next word.
    private static func options(_ args: [String], valued: String, long: Set<String> = []) -> [String] {
        var k = 0
        while k < args.count, args[k].hasPrefix("-"), args[k] != "-" {
            if args[k] == "--" { return Array(args[(k + 1)...]) }
            let takes = long.contains(args[k]) || (!args[k].hasPrefix("--") && args[k].last.map(valued.contains) == true && args[k].count == 2)
            k += takes ? 2 : 1
        }
        return Array(args.dropFirst(k))
    }

    /// The words that are no options, leaving out the values of `valued` options wherever they stand.
    private static func plain(_ args: [String], valued: Set<String>) -> [String] {
        var out: [String] = [], k = 0
        while k < args.count {
            if valued.contains(args[k]) { k += 2; continue }
            if !args[k].hasPrefix("-") { out.append(args[k]) }
            k += 1
        }
        return out
    }

    /// 2: gone or public for good. 1: worth a look. 0: neither.
    private static func weight(_ head: String, _ args: [String]) -> Int {
        func has(_ options: String...) -> Bool { args.contains { a in options.contains { a == $0 || a.hasPrefix($0 + "=") } } }
        func flag(_ l: String, in list: [String]? = nil) -> Bool { letters(l, in: list ?? args) }
        switch head {
        case "rm": return flag("rR") || has("--recursive") ? 2 : 1
        case "dd", "shred", "truncate", "shutdown", "reboot", "halt": return 2
        case _ where head.hasPrefix("mkfs"): return 2
        case "diskutil": return ["list", "info", "activity"].contains(args.first ?? "") ? 0 : 2
        case "kill", "pkill", "killall": return args.first == "-0" || args.first == "-l" ? 0 : 1
        case "chmod", "chown", "chgrp": return flag("R") || has("--recursive") ? 1 : 0
        case "find": return has("-delete") || args.contains { ($0 as NSString).lastPathComponent == "rm" } ? 2 : 0
        case "rsync": return args.contains { $0.hasPrefix("--delete") || $0 == "--remove-source-files" } ? 2 : 0
        case "git": return git(options(args, valued: "Cc", long: ["--git-dir", "--work-tree", "--namespace"]), flag: flag)
        case "gh":
            let w = plain(args, valued: ["-R", "--repo", "--hostname"])
            if w.first == "api", w.dropFirst().first == "graphql" { return args.contains { $0.contains("mutation") } ? 1 : 0 }
            if w.first == "api" { return request(args, method: ["-X", "--method"], data: ["-f", "-F", "--field", "--raw-field", "--input"]) }
            let verb = w.count > 1 ? w[1] : ""
            if ["merge", "delete"].contains(verb) { return 2 }
            return ["close", "create", "comment", "review", "edit", "ready", "run", "rerun", "cancel", "set", "remove", "archive", "upload"].contains(verb) ? 1 : 0
        case "curl": return curl(args)
        case "wget": return request(args, method: ["--method"], data: ["--post-data", "--post-file", "--body-data", "--body-file"])
        case "npm", "pnpm", "yarn", "cargo", "twine", "gem", "uv", "poetry":
            let verb = plain(args, valued: ["--prefix", "-C", "--dir", "-w", "--workspace", "--cwd", "--filter"]).first ?? ""
            return ["publish", "unpublish", "upload", "push", "yank"].contains(verb) ? 2 : 0
        case "docker", "podman", "docker-compose":
            let w = plain(args, valued: ["-H", "--host", "--context", "-f", "--file", "-p", "--project-name"]).prefix(2)
            if w.contains("down") { return flag("v") || has("--volumes") ? 2 : 1 }
            return w.contains("prune") || w.contains("push") ? 2 : w.contains("rm") || w.contains("rmi") || w.contains("kill") ? 1 : 0
        case "kubectl", "oc", "helm":
            let w = plain(args, valued: ["-n", "--namespace", "--context", "--kubeconfig", "--kube-context"]), verb = w.first ?? ""
            if verb == "rollout", ["status", "history"].contains(w.dropFirst().first) { return 0 }
            if ["delete", "drain", "uninstall"].contains(verb) { return 2 }
            return ["apply", "scale", "replace", "patch", "upgrade", "install", "rollout"].contains(verb) ? 1 : 0
        case "terraform", "tofu":
            let verb = plain(args, valued: []).first ?? ""
            return ["apply", "destroy"].contains(verb) ? 2 : 0
        case "aws", "gcloud", "az", "gsutil":
            return args.contains { ["rm", "rb", "delete", "--delete"].contains($0) || $0.hasPrefix("delete-") || $0.hasPrefix("terminate-") } ? 2 : 0
        default: return 0
        }
    }

    private static func git(_ args: [String], flag: (String, [String]?) -> Bool) -> Int {
        guard let verb = args.first else { return 0 }
        let rest = Array(args.dropFirst())
        switch verb {
        case "push":
            if rest.contains("--dry-run") || rest.contains("-n") { return 0 }
            return flag("fd", rest) || rest.contains { $0.hasPrefix("--force") || $0.hasPrefix("+") || $0.hasPrefix(":") || ["--delete", "--mirror", "--prune"].contains($0) } ? 2 : 1
        case "clean": return flag("n", rest) || rest.contains("--dry-run") ? 0 : 2
        case "reset": return rest.contains("--hard") ? 2 : 0
        case "filter-branch", "filter-repo": return 2
        case "restore": return rest.contains("--staged") && !rest.contains("--worktree") ? 0 : 1
        case "rm": return rest.contains("--cached") ? 0 : 1
        case "branch": return flag("Dd", rest) || rest.contains("--delete") ? 1 : 0
        case "tag", "update-ref": return flag("d", rest) || rest.contains("--delete") ? 1 : 0
        case "stash": return rest.first == "drop" || rest.first == "clear" ? 2 : 0
        case "checkout", "switch": return flag("f", rest) || rest.contains { ["--", ".", "--force", "--discard-changes"].contains($0) } ? 1 : 0
        case "worktree": return rest.first == "remove" ? 1 : 0
        case "reflog": return rest.first == "expire" || rest.first == "delete" ? 2 : 0
        default: return 0
        }
    }

    /// Whether a request changes something: by its method, else by whether it sends anything.
    private static func request(_ args: [String], method: Set<String>, data: Set<String>) -> Int {
        var sends = false
        for (k, a) in args.enumerated() {
            let name = String(a.prefix { $0 != "=" })
            if method.contains(name) { return weight(method: a.contains("=") ? String(a.drop { $0 != "=" }.dropFirst()) : k + 1 < args.count ? args[k + 1] : "") }
            if a.hasPrefix("-X"), method.contains("-X") { return weight(method: String(a.dropFirst(2))) }
            if data.contains(name) { sends = true }
        }
        return sends ? 1 : 0
    }

    private static func weight(method: String) -> Int {
        switch method.uppercased() {
        case "GET", "HEAD", "OPTIONS": return 0
        case "DELETE": return 2
        default: return 1
        }
    }

    private static func curl(_ args: [String]) -> Int {
        var sends = false, method: String?, get = false, k = 0
        while k < args.count {
            let a = args[k], next = k + 1 < args.count ? args[k + 1] : ""
            if a.hasPrefix("--") {
                let name = a.dropFirst(2)
                if name == "request" { method = next; k += 1 }
                else if name.hasPrefix("request=") { method = String(name.dropFirst(8)) }
                else if name == "get" { get = true }
                else if name.hasPrefix("data") || name.hasPrefix("form") || name.hasPrefix("json") || name.hasPrefix("upload-file") { sends = true }
            } else if a.hasPrefix("-") {
                var rest = a.dropFirst()        // -sXPOST, -sd x
                while let ch = rest.popFirst() {
                    if ch == "G" { get = true }
                    guard "XdFToHuAebcmwxKCErtyYzQPUD".contains(ch) else { continue }
                    if ch == "X" { method = rest.isEmpty ? next : String(rest) }
                    if "dFT".contains(ch) { sends = true }
                    if rest.isEmpty { k += 1 }
                    break
                }
            }
            k += 1
        }
        if let method { return weight(method: method) }
        return sends && !get ? 1 : 0
    }
}
