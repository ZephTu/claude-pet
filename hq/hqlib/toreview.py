"""What the user is asked to look at that the review queue doesn't find: a document, a PR elsewhere, anything."""
import re
from urllib.parse import unquote, urlsplit

from .core import OPEN_STATUSES, die
from .cards import find_card, parse_card, set_fields
from .refs import REF_URL_RE, canonical_url
from .autoclose import AUTOCLOSE_GH_PR_RE

TITLE_MOST = 80


def _kind_of(url):
    return "pr" if AUTOCLOSE_GH_PR_RE.match(url) else "doc" if url else "other"


def _name_of(url, lang):
    """A title from the link alone: nothing is fetched from a site HQ has no login for."""
    m = AUTOCLOSE_GH_PR_RE.match(url)
    if m:
        from .intake import IntakeError, gh_json
        try:
            title = " ".join(str((gh_json(["pr", "view", m.group(2), "-R", m.group(1), "--json", "title"], timeout=15) or {}).get("title") or "").split())
        except IntakeError:
            title = ""
        return f"PR {m.group(1).split('/')[-1]}#{m.group(2)}" + (f": {title}" if title else "")
    u = urlsplit(url)
    last = next((x for x in reversed(unquote(u.path).replace("+", " ").split("/")) if re.search(r"[^\W\d_]{3}", x) and x not in ("edit", "view", "viewpage.action")), "")
    return last if last and not re.fullmatch(r"[\w-]{25,}", last) else ("文档 " if lang == "zh" else "Document on ") + u.netloc


def _open_with(url):
    from .intake import linked_urls
    from .together import all_cards
    return next((m for m in all_cards().values() if m.get("status") in OPEN_STATUSES and url.lower() in linked_urls(m)), None)


def _mark(m, kind):
    """Its card belongs to the To review page: out of Focus, and not put aside."""
    from .focus import focus_edit, focus_part
    set_fields(m["path"], {"review": kind})
    with focus_edit() as f:
        f["focus"] = [i for i in f["focus"] if i != m["id"]]
        focus_part(f, "parked").pop(m["id"], None)
    return {"task": m["id"], "existing": True, "kind": kind}


def _make(title, kind, url, lang, project=None):
    from .focus import new_card, set_card_goal
    from .inbox import _add_refs
    tid, card = new_card(title[:TITLE_MOST], project=project, focus=False)
    zh = lang == "zh"
    set_fields(card, {"review": kind, "next": ("看完，给出意见" if zh else "Read it and say what you think")})
    set_card_goal(card, (f"看一遍：{url or title}" if zh else f"Review it: {url or title}"))
    if url:
        _add_refs(card, [f"{title[:TITLE_MOST]} {url}"])
    return {"task": tid, "kind": kind}


def review_add(text, lang="en"):
    """`hq intake add`: a link, a sentence or a task's id, onto the To review page. Returns {task, kind,
    existing?}; {listed: key} for a PR the queue shows already."""
    text = " ".join(text.split())
    if not text:
        die("what is there to review? (a link, a few words or a task's id)")
    if re.fullmatch(r"T-\d+", text, re.I):
        m = parse_card(find_card(text.upper()))
        if m.get("status") not in OPEN_STATUSES:
            die(f"{m['id']} is closed")
        from .intake import linked_urls
        kinds = [_kind_of(u) for u in linked_urls(m)]
        return _mark(m, "pr" if "pr" in kinds else "doc" if kinds else "other")
    found = REF_URL_RE.search(text)
    url = canonical_url(found.group(0)) if found else ""
    kind = _kind_of(url)
    if url:
        m = _open_with(url)
        if m:
            return _mark(m, kind)
        if kind == "pr":
            from .review import load_queue
            key = next((k for k, f in load_queue()["prs"].items() if str(f.get("url")).lower() == url.lower()), None)
            if key:
                return {"listed": key}
    words = " ".join((text[:found.start()] + " " + text[found.end():]).split()).strip(" :：,，-") if found else text
    return _make(words or _name_of(url, lang), kind, url, lang)


def review_card(key, lang="en"):
    """`hq intake card`: a card, with no session, for a PR in the queue that has none."""
    from .review import load_queue
    f = load_queue()["prs"].get(key) or die(f"{key}: not in the queue as last read from GitHub")
    m = _open_with(canonical_url(f["url"]))
    if m:
        return {"task": m["id"], "existing": True, "kind": "pr"}
    from .intake import intake_duties, repo_matches
    duty = next((d["name"] for d, c in intake_duties("github-review") if repo_matches(key.rsplit("#", 1)[0], c["repos"])), None)
    return _make(f"PR #{key.rsplit('#', 1)[1]}: {f['title']}", "pr", f["url"], lang, project=duty)
