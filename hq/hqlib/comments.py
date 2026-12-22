"""Comments on Jira issues and Confluence pages, posted as the user from the board's Messages page."""
import base64
import json
import re
import urllib.parse

from .feeds import feed_open, FeedError, jira_conf

# A draft's text is Markdown, and so is what the board shows. Both services take Atlassian's document
# format (ADF), a tree: unlike Jira's wiki markup, no character of the text can turn into formatting.
COMMENT_NAMES = {"jira": "Jira", "confluence": "Confluence"}
COMMENT_MAX_CHARS = 30000      # Jira refuses more than 32767
ISSUE_RE = re.compile(r"[A-Z][A-Z0-9_]+-\d+")
PEOPLE_RE = re.compile(r"@\*\*([^*\n]+)\*\*")


class Unsure(Exception):
    """The connection broke after the message went out: it may have arrived."""


# ---- the service
def atlassian_conf():
    conf = jira_conf()
    if not conf:
        raise FeedError("no Jira site: hq site jira https://<you>.atlassian.net")
    return conf


def atlassian(conf, path, data=None):
    """GET, or POST of `data`, answered in JSON. Raises FeedError, or Unsure when a POST may have worked."""
    import http.client
    import socket
    import urllib.error
    head = {"Accept": "application/json"}
    if data is not None:
        data, head["Content-Type"] = json.dumps(data).encode(), "application/json"
    try:
        with feed_open(conf["site"] + path, conf["email"], conf["token"], data=data, **head) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            d = json.load(e)
            errs = d.get("errors")
            said = list(d.get("errorMessages") or [])
            said += [f"{k}: {v}" for k, v in errs.items()] if isinstance(errs, dict) else [x.get("title") or "" for x in errs or []]
            msg = "; ".join(x for x in said if x) or d.get("message") or e.reason
        except (ValueError, AttributeError, OSError, http.client.HTTPException):
            msg = e.reason
        if data is not None and e.code >= 500:
            raise Unsure(f"HTTP {e.code} {msg}")
        raise FeedError(f"HTTP {e.code} {msg}" + (" (check the API token)" if e.code == 401 else ""), code=e.code)
    except (OSError, ValueError, http.client.HTTPException) as e:
        why = getattr(e, "reason", None) or e
        if data is None or isinstance(why, (ConnectionRefusedError, socket.gaierror)):
            raise FeedError(str(why))
        raise Unsure(str(why))


# ---- what is commented on
def comment_target(ch, text, site):
    """The issue key or page id that `to:` names, by itself or in a link to it on `site`; else None."""
    text = str(text or "").strip().strip("<>")
    if re.match(r"https?://", text):
        u = urllib.parse.urlsplit(text)
        if u.netloc.lower() != urllib.parse.urlsplit(site).netloc.lower():
            return None
        q = urllib.parse.parse_qs(u.query)
        if ch == "jira":
            m = re.search(r"/(?:browse|issues)/([^/]+)", u.path)
            text = (q.get("selectedIssue") or [m.group(1) if m else ""])[0]
        else:
            m = re.search(r"/pages/(?:[a-z][a-z0-9-]*/)?(\d+)", u.path)
            tiny = re.search(r"/x/([\w-]+)/?$", u.path)
            text = m.group(1) if m else (q.get("pageId") or [tiny_page(tiny.group(1)) if tiny else ""])[0]
    if ch == "jira":
        return text.upper() if ISSUE_RE.fullmatch(text.upper()) else None
    return text if re.fullmatch(r"\d+", text) else None


def tiny_page(code):
    """The page id in a short link (/wiki/x/CODE): its bytes, lowest first, in base64 without the end."""
    try:
        return str(int.from_bytes(base64.b64decode(code.replace("-", "/").replace("_", "+").ljust(11, "A") + "="), "little"))
    except ValueError:
        return ""


def comment_look_up(conf, ch, text):
    """(to, name) of what `to:` names. Raises FeedError; its code is 404 when there is no such thing."""
    key = comment_target(ch, text, conf["site"])
    if not key:
        raise FeedError(f"not {'an issue key' if ch == 'jira' else 'a page link'} on {conf['site']}: {text}", code=404)
    try:
        if ch == "jira":
            d = atlassian(conf, f"/rest/api/3/issue/{key}?fields=summary,project")
        else:
            d = atlassian(conf, f"/wiki/api/v2/pages/{key}")
    except FeedError as e:
        if e.code == 404:
            raise FeedError(f"{key} isn't there, or you can't see it", code=404)
        raise
    to = {"type": ch, "site": conf["site"], "email": conf["email"]}
    if ch == "jira":
        f = d.get("fields") or {}
        if (f.get("project") or {}).get("projectTypeKey") == "service_desk":
            # A plain comment there is mailed to the customer.
            raise FeedError(f"{key} is in a service desk project, where customers see comments: write it in Jira", code=404)
        key = d.get("key") or key           # an issue that was moved has a new one
        return dict(to, key=key, title=f.get("summary") or "", url=f"{conf['site']}/browse/{key}"), key
    links = d.get("_links") or {}
    title = d.get("title") or key
    return dict(to, id=key, title=title, url=(links.get("base") or f"{conf['site']}/wiki") + (links.get("webui") or f"/pages/viewpage.action?pageId={key}")), title


def comment_people(conf, text):
    """{name: account id} of the people the text mentions as @**Full Name**. Raises FeedError."""
    out = {}
    for name in dict.fromkeys(PEOPLE_RE.findall(text)):
        want = " ".join(name.split()).casefold()
        found = atlassian(conf, "/rest/api/3/user/search?" + urllib.parse.urlencode({"query": name, "maxResults": 50}))
        ids = {u.get("accountId") for u in found if u.get("active", True) and u.get("accountType", "atlassian") == "atlassian"
               and " ".join(str(u.get("displayName") or "").split()).casefold() == want}
        if len(ids) != 1:
            raise FeedError(f"@{name}: {'several people are' if ids else 'nobody in Jira is'} called that", code=404)
        out[name] = ids.pop()
    return out


def comment_post(conf, to, body, people=None):
    """Posts the comment. Returns a link to it. Raises FeedError, or Unsure."""
    doc = adf(body, people)
    if to["type"] == "jira":
        d = atlassian(conf, f"/rest/api/3/issue/{to['key']}/comment", {"body": doc})
        return f"{to['url']}?focusedCommentId={d['id']}" if d.get("id") else to["url"]
    d = atlassian(conf, "/wiki/api/v2/footer-comments",
                  {"pageId": to["id"], "body": {"representation": "atlas_doc_format", "value": json.dumps(doc)}})
    links = d.get("_links") or {}
    return links["base"] + links["webui"] if links.get("base") and links.get("webui") else to["url"]


# ---- Markdown to ADF
INLINE_RE = re.compile(
    r"(?P<code>(?P<tick>`+)(?P<codetext>.+?)(?<!`)(?P=tick)(?!`))"
    r"|(?P<who>@\*\*(?P<name>[^*\n]+)\*\*)"
    r"|(?P<link>\[(?P<label>[^\]\n]+)\]\((?P<href>https?://(?:[^()\s]|\([^()\s]*\))+)\))"
    r"|(?P<url>https?://[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x7e]+)"
    r"|(?P<strong>\*\*(?=\S)(?P<strongtext>.+?)(?<=\S)\*\*)"
    r"|(?P<strike>~~(?=\S)(?P<striketext>.+?)(?<=\S)~~)"
    r"|(?P<em>(?<![\w*])\*(?=[^\s*])(?P<emtext>[^*\n]+?)(?<=[^\s*])\*(?![\w*]))"
    r"|(?P<em2>(?<!\w)_(?=[^\s_])(?P<em2text>[^\n]+?)(?<=[^\s_])_(?!\w))")
FENCE_RE = re.compile(r"^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)\s*$")
ITEM_RE = re.compile(r"^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$")
RULE_RE = re.compile(r"^\s*(-{3,}|\*{3,}|_{3,})\s*$")
HEAD_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*$")
TABLE_RE = re.compile(r"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$")


def adf(text, people=None):
    return {"type": "doc", "version": 1, "content": adf_blocks(text.replace("\r\n", "\n").expandtabs(4).split("\n"), people or {})}


def adf_text(text, marks):
    return [dict({"type": "text", "text": text}, **({"marks": marks} if marks else {}))] if text else []


def adf_inline(text, people, marks=()):
    marks, out, at = list(marks), [], 0
    linked = any(m["type"] == "link" for m in marks)
    for m in INLINE_RE.finditer(text):
        if linked and m["code"] is None:        # a link's label holds no link or mention of its own
            continue
        out += adf_text(text[at:m.start()], marks)
        at = m.end()
        if m["code"]:
            # "code" goes with no other mark but a link.
            out += adf_text(m["codetext"].strip() or m["codetext"], [x for x in marks if x["type"] == "link"] + [{"type": "code"}])
        elif m["who"]:
            if people.get(m["name"]):
                out.append({"type": "mention", "attrs": {"id": people[m["name"]], "text": "@" + m["name"]}})
            else:
                out += adf_text("@" + m["name"], marks)
        elif m["link"]:
            out += adf_inline(m["label"], people, marks + [{"type": "link", "attrs": {"href": m["href"]}}])
        elif m["url"]:
            url = re.sub(r"[.,;:!?)\]*_~]+$", "", m["url"])
            at = m.start() + len(url)
            out += adf_text(url, marks + [{"type": "link", "attrs": {"href": url}}]) + adf_text(m["url"][len(url):], marks)
            at = m.end()
        else:
            kind = next(k for k in ("strong", "strike", "em", "em2") if m[k])
            mark = {"type": "em" if kind == "em2" else kind}
            out += adf_inline(m[kind + "text"], people, marks + ([] if mark in marks else [mark]))
    return out + adf_text(text[at:], marks)


def adf_lines(lines, people):
    """A paragraph: a line break in the text is one in the comment."""
    out = []
    for i, line in enumerate(lines):
        out += ([{"type": "hardBreak"}] if i else []) + adf_inline(line.strip(), people)
    return {"type": "paragraph", "content": out}


def adf_cells(line):
    return [c.strip().replace("\\|", "|") for c in re.split(r"(?<!\\)\|", re.sub(r"^\s*\||(?<!\\)\|\s*$", "", line))]


def adf_blocks(lines, people, nested=False):
    out, para, i = [], [], 0

    def flush():
        if para:
            out.append(adf_lines(para, people))
            para.clear()
    while i < len(lines):
        line = lines[i]
        fence, item, head = FENCE_RE.match(line), ITEM_RE.match(line), HEAD_RE.match(line)
        if not line.strip():
            flush()
            i += 1
        elif fence:
            flush()
            pad, mark, lang, code = len(fence[1]), fence[2], fence[3], []
            i += 1
            while i < len(lines) and not re.match(rf"^\s*{mark[0]}{{{len(mark)},}}\s*$", lines[i]):
                code.append(lines[i][min(pad, len(lines[i]) - len(lines[i].lstrip())):])
                i += 1
            i += 1
            out.append(dict({"type": "codeBlock", "content": adf_text("\n".join(code), [])}, **({"attrs": {"language": lang}} if lang else {})))
        elif RULE_RE.match(line) and not nested:
            flush()
            out.append({"type": "rule"})
            i += 1
        elif head:
            flush()
            # A list item or a quote takes no heading.
            out.append({"type": "paragraph", "content": adf_inline(head[2], people, [{"type": "strong"}])} if nested else
                       {"type": "heading", "attrs": {"level": len(head[1])}, "content": adf_inline(head[2], people)})
            i += 1
        elif item:
            flush()
            i = adf_list(lines, i, people, out)
        elif line.lstrip().startswith(">") and not nested:
            flush()
            quote = []
            while i < len(lines) and lines[i].lstrip().startswith(">"):
                quote.append(re.sub(r"^\s*> ?", "", lines[i]))
                i += 1
            out.append({"type": "blockquote", "content": adf_blocks(quote, people, nested=True) or [{"type": "paragraph", "content": []}]})
        elif "|" in line and not nested and i + 1 < len(lines) and "|" in lines[i + 1] and TABLE_RE.match(lines[i + 1]):
            flush()
            n = len(adf_cells(line))
            rows = [("tableHeader", adf_cells(line))]
            i += 2
            while i < len(lines) and "|" in lines[i] and lines[i].strip():
                rows.append(("tableCell", (adf_cells(lines[i]) + [""] * n)[:n]))
                i += 1
            out.append({"type": "table", "content": [{"type": "tableRow", "content": [
                {"type": kind, "content": [{"type": "paragraph", "content": adf_inline(c, people)}]} for c in cells]} for kind, cells in rows]})
        else:
            para.append(line)
            i += 1
    flush()
    return out


def adf_list(lines, i, people, out):
    """The list that starts at line i; its items' further lines are the ones indented past its bullets."""
    first = ITEM_RE.match(lines[i])
    pad, ordered = len(first[1]), first[2][0].isdigit()
    items = []
    while i < len(lines):
        m = ITEM_RE.match(lines[i])
        if not m or len(m[1]) > pad + 1 or len(m[1]) < pad or m[2][0].isdigit() != ordered:
            break
        body, deep = [m[3]], len(m[1]) + len(m[2]) + 1
        i += 1
        while i < len(lines):
            indent = len(lines[i]) - len(lines[i].lstrip())
            if not lines[i].strip():
                rest = next((x for x in lines[i:] if x.strip()), "")
                if len(rest) - len(rest.lstrip()) <= pad:
                    break
            elif indent <= pad:
                break
            body.append(lines[i][min(indent, deep):])
            i += 1
        content = adf_blocks(body, people, nested=True)
        if not content or content[0]["type"] not in ("paragraph", "codeBlock"):
            content.insert(0, {"type": "paragraph", "content": []})
        items.append({"type": "listItem", "content": content})
        # A blank line between two items of one list.
        k = next((k for k in range(i, len(lines)) if lines[k].strip()), i)
        n = ITEM_RE.match(lines[k]) if k < len(lines) else None
        if k > i and n and pad <= len(n[1]) <= pad + 1 and n[2][0].isdigit() == ordered:
            i = k
    out.append(dict({"type": "orderedList" if ordered else "bulletList", "content": items},
                    **({"attrs": {"order": int(first[2][:-1])}} if ordered else {})))
    return i
