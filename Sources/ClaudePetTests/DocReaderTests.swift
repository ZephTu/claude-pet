import ClaudePetCore
import Foundation

/// The board's reading area: which paths it reads, and how it reads them.
enum DocReaderTests {
    static func run(_ t: Harness) {
        print("\n-- doc reader (Markdown and text files shown on the board)")

        let home = "/Users/me"
        t.check("a ~ path is under home", DocReader.resolve("~/notes/a.md", cwd: "", home: home) == "/Users/me/notes/a.md")
        t.check("a relative path is under cwd", DocReader.resolve("docs/a.md", cwd: "/repo", home: home) == "/repo/docs/a.md")
        t.check("a cwd written with ~ is expanded", DocReader.resolve("a.md", cwd: "~/repo", home: home) == "/Users/me/repo/a.md")
        t.check("../ is folded", DocReader.resolve("../b/a.md", cwd: "/repo/x", home: home) == "/repo/b/a.md")
        t.check(":line[:col] is dropped", DocReader.resolve("/r/a.md:12:3", cwd: "", home: home) == "/r/a.md")
        t.check("relative with no cwd is nil", DocReader.resolve("a.md", cwd: "", home: home) == nil)
        t.check("md, markdown and txt are documents",
                DocReader.isDocument("/a/B.MD") && DocReader.isDocument("x.markdown") && DocReader.isDocument("n.txt:4"))
        t.check("code and images are not", !DocReader.isDocument("a.swift") && !DocReader.isDocument("a.png") && !DocReader.isDocument("README"))

        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("docreader-\(getpid())")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let md = dir.appendingPathComponent("a.md")
        try? Data("# Hi\n中文\n".utf8).write(to: md)
        let sh = dir.appendingPathComponent("run.sh")
        try? Data("echo".utf8).write(to: sh)

        var mtime = 0.0
        if case .success(.text(let p, let text, let m, let size)) = DocReader.read("a.md", cwd: dir.path) {
            mtime = m
            t.check("reads the text", text == "# Hi\n中文\n" && size == text.utf8.count && p.hasSuffix("/a.md"))
        } else {
            t.check("reads the text", false)
        }
        if case .success(.unchanged) = DocReader.read(md.path, cwd: "", since: mtime) {
            t.check("an unchanged file says so", true)
        } else {
            t.check("an unchanged file says so", false)
        }
        if case .success(.text) = DocReader.read(md.path, cwd: "", since: mtime - 10) {
            t.check("a changed mtime reads it again", true)
        } else {
            t.check("a changed mtime reads it again", false)
        }
        if case .failure(.notDocument) = DocReader.read(sh.path, cwd: "") { t.check("a script is not read", true) } else { t.check("a script is not read", false) }
        if case .failure(.notDocument) = DocReader.read(dir.path, cwd: "") { t.check("a folder is not read", true) } else { t.check("a folder is not read", false) }
        t.check("an HTML page is a document", DocReader.isDocument("/a/report.HTML"))
        let png = dir.appendingPathComponent("p.png"), key = dir.appendingPathComponent("id_rsa"), fake = dir.appendingPathComponent("fake.png")
        try? Data([1, 2, 3]).write(to: png); try? Data([4]).write(to: key)
        try? FileManager.default.createSymbolicLink(at: fake, withDestinationURL: key)
        if case .success(.data(_, "image/png", "AQID", let m, 3)) = DocReader.asset(png.path) {
            t.check("a picture is read", true)
            t.check("and not again while it is the same", { if case .success(.unchanged) = DocReader.asset(png.path, since: m) { return true }; return false }())
        } else { t.check("a picture is read", false) }
        // What a page may load: its folder's files and its repository's, nothing else.
        let site = dir.appendingPathComponent("site/pages"), repo = dir.appendingPathComponent("repo/docs")
        for d in [site, repo, dir.appendingPathComponent("repo/.git"), dir.appendingPathComponent("repo/img")] {
            try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        }
        try? Data([1]).write(to: site.appendingPathComponent("a.png")); try? Data([1]).write(to: dir.appendingPathComponent("repo/img/b.png"))
        try? FileManager.default.createSymbolicLink(at: site.appendingPathComponent("out.png"), withDestinationURL: png)
        func loads(_ file: String, _ page: URL, home: String = "/nobody") -> Bool {
            if case .success = DocReader.asset(file, cwd: page.path, page: page.appendingPathComponent("x.html").path, home: home) { return true }; return false }
        t.check("a page loads files of its folder", loads("a.png", site))
        t.check("not from above it, by .., a full path or a link", !loads("../../p.png", site) && !loads(png.path, site) && !loads("out.png", site))
        t.check("a page in a repository loads the repository's", loads("../img/b.png", repo) && !loads("../../p.png", repo))
        t.check("a page in the home folder loads only what is next to it", loads("p.png", dir, home: dir.path) && !loads("site/pages/a.png", dir, home: dir.path))
        t.check("no other file is handed over as one", [key.path, fake.path, dir.path].allSatisfy {
            if case .failure(.notDocument) = DocReader.asset($0) { return true }; return false })
        if case .failure(.notFound) = DocReader.read("nope.md", cwd: dir.path) { t.check("a missing file is not found", true) } else { t.check("a missing file is not found", false) }

        // A link: read through to its target, which sets the mtime and the size limit.
        let link = dir.appendingPathComponent("CLAUDE.md")
        try? FileManager.default.createSymbolicLink(at: link, withDestinationURL: md)
        if case .success(.text(let p, let text, let m, _)) = DocReader.read(link.path, cwd: "") {
            t.check("a symlink reads its target, keeps its own path", text == "# Hi\n中文\n" && p.hasSuffix("/CLAUDE.md") && m == mtime)
        } else {
            t.check("a symlink reads its target, keeps its own path", false)
        }
        let fifo = dir.appendingPathComponent("pipe.md")
        mkfifo(fifo.path, 0o600)
        if case .failure(.notDocument) = DocReader.read(fifo.path, cwd: "") { t.check("a pipe is not read", true) } else { t.check("a pipe is not read", false) }

        let big = dir.appendingPathComponent("big.txt")
        try? Data(count: DocReader.maxBytes + 1).write(to: big)
        if case .failure(.tooBig) = DocReader.read(big.path, cwd: "") { t.check("a huge file is refused", true) } else { t.check("a huge file is refused", false) }
        let bigLink = dir.appendingPathComponent("big.md")
        try? FileManager.default.createSymbolicLink(at: bigLink, withDestinationURL: big)
        if case .failure(.tooBig) = DocReader.read(bigLink.path, cwd: "") { t.check("a link to a huge file is refused", true) } else { t.check("a link to a huge file is refused", false) }
    }
}
