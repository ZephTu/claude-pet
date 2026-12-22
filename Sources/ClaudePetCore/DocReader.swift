import Foundation

/// The board's reading area: a Markdown, HTML or plain-text file named in a conversation, on a card or in
/// another document, read so the board can show it itself instead of handing it to another app.
/// Only text documents, and only so much of one: anything else still opens with its own app.
public enum DocReader {
    public static let extensions: Set<String> = ["md", "markdown", "mdown", "mkd", "txt", "text", "html", "htm"]
    public static let maxBytes = 4 << 20

    public enum Failure: Error, Equatable {
        case relativeWithoutDir      // a relative path and no folder to read it from
        case notFound(String)
        case notDocument(String)     // a folder, or not one of `extensions`
        case tooBig(String)
        case unreadable(String)
    }

    public enum Outcome: Equatable {
        case text(path: String, text: String, mtime: Double, size: Int)
        /// The file is as it was when last read (`since`): the board keeps what it shows.
        case unchanged(path: String, mtime: Double)
    }

    /// A path as written — `~/x.md`, `notes.md:12`, or relative to `cwd` — made absolute and
    /// standardized. Nil for a relative path with no folder to resolve it in.
    public static func resolve(_ raw: String, cwd: String, home: String = NSHomeDirectory()) -> String? {
        func expand(_ p: String) -> String { p == "~" || p.hasPrefix("~/") ? home + p.dropFirst() : p }
        var path = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = path.range(of: #":\d+(:\d+)?$"#, options: .regularExpression) { path.removeSubrange(r) }
        path = expand(path)
        guard !path.isEmpty else { return nil }
        if !isAbsolute(path) {
            let dir = expand(cwd.trimmingCharacters(in: .whitespacesAndNewlines))
            guard isAbsolute(dir) else { return nil }
            path = (dir as NSString).appendingPathComponent(path)
        }
        return URL(fileURLWithPath: path).standardizedFileURL.path
    }

    /// `/…`, and on Windows `C:\…` or `C:/…` too (not a share: `\\server\…` would reach that host).
    private static func isAbsolute(_ p: String) -> Bool {
        #if os(Windows)
        if p.dropFirst().hasPrefix(":\\") || p.dropFirst().hasPrefix(":/") { return true }
        #endif
        return p.hasPrefix("/")
    }

    /// Whether the reading area shows this path (by its name alone; `read` checks the file).
    public static func isDocument(_ path: String) -> Bool {
        var p = path
        if let r = p.range(of: #":\d+(:\d+)?$"#, options: .regularExpression) { p.removeSubrange(r) }
        return extensions.contains(URL(fileURLWithPath: p).pathExtension.lowercased())
    }

    /// Reads the document; `since` is the mtime the board already shows, if any.
    public static func read(_ raw: String, cwd: String, since: Double? = nil,
                            home: String = NSHomeDirectory()) -> Result<Outcome, Failure> {
        guard let path = resolve(raw, cwd: cwd, home: home) else { return .failure(.relativeWithoutDir) }
        let fm = FileManager.default
        guard fm.fileExists(atPath: path) else { return .failure(.notFound(path)) }
        guard isDocument(path) else { return .failure(.notDocument(path)) }
        // The file a link points to (CLAUDE.md → AGENTS.md): its size, its mtime, its bytes. The
        // tab keeps the path as written, so links in it resolve from where it was opened.
        let target = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let attrs = (try? fm.attributesOfItem(atPath: target)) ?? [:]
        // A regular file only: not a folder, and not a pipe or device that would block the read.
        guard attrs[.type] as? FileAttributeType == .typeRegular else { return .failure(.notDocument(path)) }
        let size = (attrs[.size] as? NSNumber)?.intValue ?? 0
        let mtime = (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        guard size <= maxBytes else { return .failure(.tooBig(path)) }
        if let since, since == mtime { return .success(.unchanged(path: path, mtime: mtime)) }
        guard let data = fm.contents(atPath: target), data.count <= maxBytes else { return .failure(.unreadable(path)) }
        // Not UTF-8 throughout (a stray Latin-1 byte): shown with replacement marks, not refused.
        return .success(.text(path: path, text: String(decoding: data, as: UTF8.self), mtime: mtime, size: data.count))
    }

    // MARK: - Pictures, and what an HTML page loads from beside it

    /// By extension, as the browser needs them named. Nothing else is handed over.
    static let assetTypes: [String: String] = [
        "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
        "svg": "image/svg+xml", "bmp": "image/bmp", "ico": "image/x-icon",
        "html": "text/html", "htm": "text/html",   // (one that isn't UTF-8, for the board to decode)
        "css": "text/css", "js": "text/javascript", "mjs": "text/javascript",
        "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf",
    ]
    public static let maxAssetBytes = 12 << 20

    public enum Asset: Equatable {
        case data(path: String, type: String, base64: String, mtime: Double, size: Int)
        case unchanged(path: String, mtime: Double)
    }

    /// Whether a page may load `target`: the page's scripts can read what it loads and can reach the
    /// web, so only files of its own folder or repository. A page kept in the home folder itself
    /// (or above it) gets the files next to it, not everything below.
    static func belongs(_ target: String, toPage page: String, home: String = NSHomeDirectory()) -> Bool {
        func real(_ p: String) -> String { URL(fileURLWithPath: p).resolvingSymlinksInPath().standardizedFileURL.path }
        func under(_ p: String, _ dir: String) -> Bool { p == dir || p.hasPrefix(dir.hasSuffix("/") ? dir : dir + "/") }
        let file = real(target), home = real(home)
        let dir = real(URL(fileURLWithPath: page).deletingLastPathComponent().path)
        if under(home, dir) { return real(URL(fileURLWithPath: file).deletingLastPathComponent().path) == dir }
        if under(file, dir) { return true }
        var up = URL(fileURLWithPath: dir)
        while up.pathComponents.count > 1, !under(home, up.path) {
            if FileManager.default.fileExists(atPath: up.appendingPathComponent(".git").path) { return under(file, up.path) }
            up.deleteLastPathComponent()
        }
        return false
    }

    /// `page`: the HTML file that loads it, when one does.
    public static func asset(_ raw: String, cwd: String = "", page: String = "", since: Double? = nil,
                             home: String = NSHomeDirectory()) -> Result<Asset, Failure> {
        guard let path = resolve(raw, cwd: cwd, home: home) else { return .failure(.relativeWithoutDir) }
        guard let type = assetTypes[URL(fileURLWithPath: path).pathExtension.lowercased()] else { return .failure(.notDocument(path)) }
        let fm = FileManager.default
        guard fm.fileExists(atPath: path) else { return .failure(.notFound(path)) }
        // The file a link points to must be one of these too: x.png → id_rsa is not a picture.
        let target = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        guard assetTypes[target.pathExtension.lowercased()] != nil else { return .failure(.notDocument(path)) }
        guard page.isEmpty || belongs(target.path, toPage: page, home: home) else { return .failure(.notDocument(path)) }
        let attrs = (try? fm.attributesOfItem(atPath: target.path)) ?? [:]
        guard attrs[.type] as? FileAttributeType == .typeRegular else { return .failure(.notDocument(path)) }
        let size = (attrs[.size] as? NSNumber)?.intValue ?? 0
        let mtime = (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        guard size <= maxAssetBytes else { return .failure(.tooBig(path)) }
        if let since, since == mtime { return .success(.unchanged(path: path, mtime: mtime)) }
        guard let data = fm.contents(atPath: target.path), data.count <= maxAssetBytes else { return .failure(.unreadable(path)) }
        return .success(.data(path: path, type: type, base64: data.base64EncodedString(), mtime: mtime, size: data.count))
    }

    /// The board's "read-asset" answer, the same on the Mac and on Windows.
    public static func assetReply(_ raw: String, cwd: String, page: String, since: Double?) -> (Any?, String?) {
        switch asset(raw, cwd: cwd, page: page, since: since) {
        case .success(.data(let path, let type, let base64, let mtime, let size)):
            return (["path": path, "url": "data:\(type);base64,\(base64)", "mtime": mtime, "size": size], nil)
        case .success(.unchanged(let path, let mtime)):
            return (["path": path, "mtime": mtime, "unchanged": true], nil)
        case .failure(.notFound(let p)): return (nil, L("not found: \(p)", "找不到：\(p)"))
        case .failure(.tooBig(let p)): return (["path": p, "tooBig": true], nil)   // (the board opens it with its own app)
        case .failure(.unreadable(let p)): return (nil, L("can't read \(p)", "读不了 \(p)"))
        case .failure(.notDocument(let p)): return (nil, L("not a picture: \(p)", "不是图片：\(p)"))
        case .failure(.relativeWithoutDir): return (nil, L("no full path", "不是完整路径"))
        }
    }
}
