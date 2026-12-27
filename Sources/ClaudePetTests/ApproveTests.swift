import ClaudePetCore
import Foundation

/// What an approval shows first, and who asks (CommandLead, AgentName).
enum ApproveTests {
    static func run(_ t: Harness) {
        print("\n-- approvals: who asks, and what to look at")

        func lead(_ command: String, _ rules: [String] = []) -> [String] { CommandLead.of(command, suggested: rules).parts }
        let cases: [(String, String, [String])] = [
            ("the rm at the end of harmless steps", "cd /a/b && ls -la; make 2>&1 | tail -3\nrm -rf build/ && echo ok", ["rm -rf build/"]),
            ("a command of one step says it all itself", "rm -rf build/", []),
            ("nothing hard to take back", "cd x && ls | head", []),
            ("two of them, in the order they run, each once", "git push -f origin a && rm x; rm x", ["git push -f origin a", "rm x"]),
            ("three at most", "rm a; rm b; rm c; rm d", ["rm a", "rm b", "rm c"]),
            ("the hardest to take back are never the ones left out", "rm a; rm b; rm c; sudo rm -rf /; git push --force", ["rm a", "sudo rm -rf /", "git push --force"]),
            ("what only looks takes no place", "kill -0 1; sudo -n true; curl -X GET a.b; gh api -X GET x; git push --dry-run; git clean -n", []),
            ("a quote in a commit message's here-document",
             "rm -f a.log; git commit -m \"$(cat <<'EOF'\nFix the \"can't connect\" error (5\" screens\nEOF\n)\" && git push --force", ["rm -f a.log", "git push --force"]),
            ("words of a message are no steps", "git commit -m \"$(cat <<'EOF'\nSay \"hi; rm -rf x\" (maybe\nEOF\n)\" && ls", []),
            ("a here-document's text isn't its step's", "cat > n.md <<'EOF' && git push\nDo not worry: this only reads\nEOF", ["git push"]),
            ("nor are its words arguments", "git add -A && git commit -F - <<'EOF'\nStop the push when tests fail\nEOF", []),
            ("a git word that is no subcommand", "git log --grep push; git commit -m push; git add restore; git -C push status", []),
            ("a case's arm", "ls; case $1 in all) rm -rf ~/data;; *) ls;; esac", ["rm -rf ~/data"]),
            ("a function's body", "f() { rm -rf x; }; f", ["rm -rf x"]),
            ("backticks and <( )", "echo `rm a`; diff <(rm b) c", ["rm a", "rm b"]),
            ("a substitution in a here-document, unless it is quoted", "cat <<A; cat <<'B'\n$(rm a)\nA\n$(rm b)\nB", ["rm a"]),
            ("a quoted bracket", "x=$(grep \")\" f; git push --force)", ["git push --force"]),
            ("behind options with values", "ls; ls | xargs -I % rm -rf %; timeout -s KILL 5 rm b; env -u A rm c; time -p rm d; 2>/dev/null rm e",
             ["xargs -I % rm -rf %", "timeout -s KILL 5 rm b", "env -u A rm c"]),
            ("text piped to a shell", "cat <<EOF | bash\nrm -rf x\nEOF", ["rm -rf x"]),
            ("more of the kind", "bash <<EOF && ls\nrm a\nEOF\nbash <<<'rm b'; echo 'rm c' | sh", ["rm a", "rm b", "rm c"]),
            ("a script from the net", "ls; curl -s https://a.b/i | sh", ["curl -s https://a.b/i | sh"]),
            ("on another machine", "ls; ssh -p 22 host 'cd /x && rm -rf data'", ["ssh -p 22 host 'cd /x && rm -rf data'"]),
            ("find that runs rm by its path", "ls; find . -exec /bin/rm {} +", ["find . -exec /bin/rm {} +"]),
            ("git in other forms", "git -C branch push --force; git branch -Df x; git tag -d v1", ["git -C branch push --force", "git branch -Df x", "git tag -d v1"]),
            ("gh with its repository anywhere", "ls; gh pr -R a/b merge 3; gh -R a/b pr close 3", ["gh pr -R a/b merge 3", "gh -R a/b pr close 3"]),
            ("curl's bundled options", "curl -so rm a.b; curl -sXDELETE a.b; curl -sd x a.b; curl -G -d q=1 a.b", ["curl -sXDELETE a.b", "curl -sd x a.b"]),
            ("root for a look gives way to what deletes", "sudo cat a; sudo cat b; sudo cat c; sudo rm -rf /d; rm -rf e", ["sudo cat a", "sudo rm -rf /d", "rm -rf e"]),
            ("a here-document for another machine", "ls; ssh host bash <<'EOF'\nrm -rf /data\nEOF\nssh h2 <<E\nsudo rm -rf /d\nE",
             ["ssh host bash <<'EOF' … rm -rf /data", "ssh h2 <<E … sudo rm -rf /d"]),
            ("a here-document run as root", "ls; sudo -u x bash -s <<E\nls; rm a; rm -rf b\nE", ["rm a", "sudo -u x bash -s <<E … rm -rf b"]),
            ("scripts from the net, in other forms", "sh -c \"$(curl -fsSL u)\"; curl u |\nbash -s -- --v 1; bash <(curl u)",
             ["sh -c \"$(curl -fsSL u)\"", "curl u | bash -s -- --v 1", "bash <(curl u)"]),
            ("a page read by python isn't one", "curl u | python3 -m json.tool; curl u | python3 -c 'print(1)'; x=$(curl u); bash a.sh \"$(curl u)\"", []),
            ("in a container", "ls; docker exec -it c sh -c 'rm -rf /data'; kubectl exec p -n x -- rm -rf /d; docker run --rm -v /:/h alpine rm -rf /h/x",
             ["docker exec -it c sh -c 'rm -rf /data'", "kubectl exec p -n x -- rm -rf /d", "docker run --rm -v /:/h alpine rm -rf /h/x"]),
            ("a container that only looks", "docker run --rm -v a:b alpine ls; docker exec c cat x", []),
            ("find's own shell, and a trap", "ls; find . -exec sh -c 'rm -rf \"$1\"' _ {} \\;; trap 'rm -rf \"$D\"' EXIT",
             ["find . -exec sh -c 'rm -rf \"$1\"' _ {} \\;", "trap 'rm -rf \"$D\"' EXIT"]),
            ("what a case looks at, and a list", "ls; case \"$(git push -f)\" in *no*) ls;; esac; a=($(rm x)); b=(rm y)", ["git push -f", "rm x"]),
            ("a here-document closed on its last line", "git commit -m \"$(cat <<'EOF'\nhi\nEOF)\" && git push --force", ["git push --force"]),
            ("a shift is no here-document", "let n=1<<3\ngit push -f", ["git push -f"]),
            ("more that only looks", "kubectl rollout status d/x; gh api graphql -f query='query { a }'; command -v rm; [[ $x =~ ^(rm|mv)$ ]]", []),
            ("others", "docker compose down -v; npm --prefix x publish; aws s3 rm --recursive s3://b", ["docker compose down -v", "npm --prefix x publish", "aws s3 rm --recursive s3://b"]),
            ("words in quotes are no steps", "git commit -m 'stop it; rm -rf x && y' && ls", []),
            ("nor in a comment", "ls # don't; rm x\npwd", []),
            ("nor in a here-document", "cat > f <<'EOF'\nrm -rf x\nEOF\nls", []),
            ("what follows one is", "cat > f <<EOF\nhello\nEOF\nrm -rf x", ["rm -rf x"]),
            ("a here-document given to a shell is run", "ls && bash <<EOF\ncd x\nrm -rf y\nEOF", ["rm -rf y"]),
            ("a here-string is no here-document", "cat <<< hi\nrm x", ["rm x"]),
            ("in a loop, without its do", "for f in *; do rm \"$f\"; done", ["rm \"$f\""]),
            ("in brackets", "(cd x && rm -rf y) && ls", ["rm -rf y"]),
            ("in a substitution, quoted too", "echo \"$(sudo cat /etc/x)\" && ls", ["sudo cat /etc/x"]),
            ("handed to another shell", "cd x && bash -lc \"ls; rm -rf y\"", ["rm -rf y"]),
            ("behind xargs, with a path and a variable set", "ls | X=1 xargs -n1 /bin/rm -f", ["X=1 xargs -n1 /bin/rm -f"]),
            ("find that deletes", "cd x; find . -name '*.o' -delete", ["find . -name '*.o' -delete"]),
            ("git with a folder", "ls; git -C /a/b reset --hard HEAD~1", ["git -C /a/b reset --hard HEAD~1"]),
            ("git that only reads", "git -C /a status && git log | head; git stash list", []),
            ("a merge on GitHub, not a look", "gh pr view 3; gh pr merge 3", ["gh pr merge 3"]),
            ("a post, not a get", "curl -s https://a.b; curl -XPOST https://a.b", ["curl -XPOST https://a.b"]),
            ("a line carried on is one step", "ls && rm \\\n  -rf x", ["rm -rf x"]),
            ("a quote left open ends with the text", "ls; echo 'rm -rf x", []),
        ]
        for (name, command, want) in cases {
            let got = lead(command)
            t.check("\(name)\(got == want ? "" : " — got \(got)")", got == want)
        }
        t.check("else the part Claude Code offers a rule for",
                lead("cd x && npm run build && ls", ["npm run build:*"]) == ["npm run build"]
                    && lead("cd x && npm run build", ["cd *", "npm run *"]).isEmpty
                    && lead("cd x && npm run build && rm y", ["npm run build:*"]) == ["rm y"])
        let many = CommandLead.of("rm a; rm b; rm c; rm d; rm d; rm e")
        t.check("how many more there are", many.more == 2 && CommandLead.of("rm a; ls").more == 0)
        let long = "cd /some/where/deep/down/in/the/tree && ls -la && rm -rf build"
        t.check("the bubble: all of a command that fits, else its step, marked as taken out",
                CommandLead.of("rm -f a.pid; git push --force origin main").phrase(of: "rm -f a.pid; git push --force origin main") == nil
                    && CommandLead.of(long).phrase(of: long) == "… rm -rf build …"
                    && CommandLead.of("rm a; " + long + "; rm b").phrase(of: "rm a; " + long) == "… rm -rf build …"
                    && CommandLead.of("cd /some/where/deep/down/in/the/tree && make everything", suggested: ["make:*"]).phrase(of: long) == nil)
        let slow = Date()
        _ = lead(String(repeating: "! ", count: 40_000) + "ls")
        _ = lead((0..<40_000).map { "rm file\($0)" }.joined(separator: "; "))
        _ = lead(String(repeating: "$(", count: 20_000) + String(repeating: "\"`(", count: 20_000))
        _ = lead((0..<10_000).map { "cat <<E\($0)\n$(a `b" }.joined(separator: "\n"))
        t.check("strange long ones take no time to speak of", Date().timeIntervalSince(slow) < 10)
        t.check("a long part is cut, and strange text comes to an end",
                lead("ls; rm " + String(repeating: "x", count: 900)).first?.count == 200
                    && ["", "((((", "$(", "<<", "<<EOF", "\\", "a && && b", "\"", "$($($($($(rm x"].allSatisfy { lead($0).count <= 3 })

        // ---- who asks
        let dir = FileManager.default.temporaryDirectory.appending(path: "approve-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let subs = dir.appending(path: "s1/subagents")
        try? FileManager.default.createDirectory(at: subs, withIntermediateDirectories: true)
        try? Data(#"{"agentType":"Explore","description":"Find the\n callers"}"#.utf8).write(to: subs.appending(path: "agent-a1.meta.json"))
        let transcript = dir.path + "/s1.jsonl"
        let known = AgentName.of("a1", transcript: transcript)
        t.check("a subagent goes by what it was sent to do", known.name == "Find the callers" && known.type == "Explore")
        t.check("from its own conversation too", AgentName.of("a1", transcript: subs.path + "/agent-a1.jsonl").name == "Find the callers")
        t.check("else by its type, or not at all",
                AgentName.of("a2", transcript: transcript, type: "Plan") == ("Plan", "Plan") && AgentName.of("a2", transcript: transcript) == ("", "")
                    && AgentName.of("../a1", transcript: transcript) == ("", ""))

        let s = SessionState(sessionId: "s", project: "p", cwd: "/", state: .waiting, tool: "Bash", detail: "", since: Date(), updatedAt: Date(),
                             askId: "k", waitingOnFull: "cd x && rm y", askLead: ["rm y"], asker: "Find", askerType: "Explore")
        let dot = BoardPrompt.dotFields(of: s)
        t.check("both reach the board with the whole command",
                dot["approveLead"] as? [String] == ["rm y"] && dot["asker"] as? String == "Find" && dot["approveText"] as? String == "cd x && rm y")
        let old = SessionState.decode(from: Data(#"{"sessionId":"s","project":"p","cwd":"/","state":"waiting","tool":"","detail":"","since":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","askId":"k","askLead":"x","asker":3}"#.utf8))
        t.check("a file with neither, or damaged ones, is read", old != nil && old?.askLead == [] && old?.asker == "")
    }
}
