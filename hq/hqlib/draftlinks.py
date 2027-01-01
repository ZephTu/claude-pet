"""PreToolUse, before an email draft is made or changed: the Jira issues, PRs and builds it names without a link."""
import re

DRAFT_MAX = 100_000             # characters of a draft looked through
DRAFT_TOOL_RE = re.compile(r"^mcp__.*__(?:create|update)_draft$")
# An issue's key; not a standard, a character set or a release line that looks like one.
_KEY_RE = re.compile(r"(?<![A-Za-z0-9_/.#-])([A-Z][A-Z0-9]{1,9}-[0-9]{2,6})(?![A-Za-z0-9_-]|\.[0-9])")
_NOT_KEYS = {"UTF", "SHA", "ISO", "RFC", "CVE", "CWE", "AES", "RSA", "TLS", "SSL", "HTTP", "GPT", "COVID", "ARM", "RTX", "PEP", "IEEE", "ANSI",
             "ASCII", "UTC", "GMT", "MD", "CP", "GB", "BIG", "WIN", "ROCKY", "CENTOS", "RHEL", "UBUNTU", "ES", "Q", "FY", "SF", "TPC", "LDBC"}
_PR_RE = re.compile(r"(?<![A-Za-z])(?:PRs?|pull requests?)\s*[:：]?\s*((?:#?[0-9]{1,6}(?:\s*(?:[,，、/&]|and|和)\s*)?)+)", re.I)
_BUILD_RE = re.compile(r"(?:(?<![A-Za-z])(?:builds?|jenkins)|构建)\s*[:：]?\s*#?([0-9]{2,7})(?![0-9.])", re.I)
_HASH_RE = re.compile(r"(?<![\w&/])#([0-9]{2,7})(?![0-9A-Za-z])")
_URL_RE = re.compile(r"https?://[^\s\"'<>()]+")


def bare_names(body, html):
    """What a draft names and links nowhere in it, in order: ["QA-123", "PR 456", …]."""
    body = body[:DRAFT_MAX]
    urls = [u.rstrip(".,;:，。；") for u in _URL_RE.findall(body.replace("&amp;", "&"))]
    text = body
    if html:
        text = re.sub(r"(?is)<(style|script|a)\b.*?</\1\s*>", " ", text)
        text = re.sub(r"<[^>]*>", " ", text)
        text = re.sub(r"&#?\w+;", " ", text)
    text = _URL_RE.sub(" ", text)
    linked = lambda n: any(re.search(rf"(?<![A-Za-z0-9]){re.escape(n)}(?![A-Za-z0-9])", u) for u in urls)
    out = [(m.start(), m[1], m[1]) for m in _KEY_RE.finditer(text) if m[1].split("-")[0] not in _NOT_KEYS]
    for m in _PR_RE.finditer(text):
        out += [(m.start() + d.start(), d[0], f"PR {d[0]}") for d in re.finditer(r"[0-9]+", m[1])]
    out += [(m.start(1), m[1], f"build {m[1]}") for m in _BUILD_RE.finditer(text)]
    out += [(m.start(1), m[1], f"#{m[1]}") for m in _HASH_RE.finditer(text)]
    seen, names = set(), []
    for _, n, name in sorted(out, key=lambda x: (x[0], x[2].startswith("#"))):
        if n not in seen and not linked(n):
            seen.add(n)
            names.append(name)
    return names


def check_draft(payload, told):
    """(why to hold the draft back or "", all the names in it without a link). `told`: those this session was told of: each holds
    a draft back once, so one with no page to link to still goes out."""
    if not DRAFT_TOOL_RE.match(str(payload.get("tool_name") or "")):
        return "", []
    said = payload.get("tool_input")
    said = said if isinstance(said, dict) else {}
    html = said.get("htmlBody")
    body = html or said.get("body") or ""
    bare = bare_names(body, bool(html)) if isinstance(body, str) else []
    new = [n for n in bare if n not in told]
    if not new:
        return "", []
    return (f"HQ held this email draft back: {', '.join(new[:12])}{' …' if len(new) > 12 else ''} in it without a link. The user wants every PR, Jira issue and "
            "build an email names to be a link the first time: `<a href=\"…\">QA-123</a>` in `htmlBody`. Look the URLs up, never guess one. "
            "Where there is no page to link to, call the tool again with the text as it is: it goes through."), bare
