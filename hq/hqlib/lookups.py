"""What Jira, Confluence and a search for pull requests say of the things tasks wait for (waits.py). Reads only."""
import json
import re
import subprocess
import time
import urllib.parse

from .comments import atlassian, comment_target
from .feeds import FeedError, jira_conf, jira_get, jira_ts

LOOKUPS_AT_ONCE = 6
SEARCH_OWNERS = 8           # GitHub accounts searched for PRs that name an issue: those whose PRs cards link


def page_link(url):
    """The Confluence page a link is of, as (key, site), or None. A page's links differ, its number doesn't."""
    try:
        p = urllib.parse.urlsplit(url)
    except ValueError:          # (brackets in the host)
        return None
    if not re.search(r"\.atlassian\.net$", p.netloc, re.I) or not p.path.startswith("/wiki/"):
        return None
    site = f"{p.scheme}://{p.netloc}".lower()
    n = comment_target("confluence", url, site)
    return (f"{site}/wiki/pages/{n}", site) if n else None


def _in_time(until):
    if until is not None and time.monotonic() > until:
        raise FeedError("no time left, the next look goes on")


def _by(who, me):
    who = who if isinstance(who, dict) else {}      # (some of Jira's changes name nobody)
    return {"by": " ".join(str(who.get("displayName") or "").split()) or "?", "mine": bool(me) and who.get("accountId") == me,
            "bot": who.get("accountType") == "app"}


def issue_facts(conf, key, me):
    d = jira_get(conf, f"issue/{key}", fields="status,comment", expand="changelog")
    f, moves, touched = d.get("fields") or {}, [], []
    for h in (d.get("changelog") or {}).get("histories") or []:
        at, by = jira_ts(h.get("created")), _by(h.get("author"), me)
        if by["mine"]:
            touched.append(at)
        moves += [dict(by, at=at, frm=str(i.get("fromString") or ""), to=str(i.get("toString") or ""))
                  for i in h.get("items") or [] if i.get("field") == "status"]
    acts = [dict(_by(c.get("author"), me), at=jira_ts(c.get("created")), url=f"{conf['site']}/browse/{key}?focusedCommentId={c.get('id')}")
            for c in (f.get("comment") or {}).get("comments") or []]
    st = f.get("status") or {}
    return {"status": str(st.get("name") or "?"), "done": (st.get("statusCategory") or {}).get("key") == "done",
            "moves": sorted(moves, key=lambda m: m["at"]), "edits": [], "acts": acts, "mine_at": max(touched + [a["at"] for a in acts if a["mine"]], default=0)}


def page_facts(conf, n, me, until=None):
    from .waits import _at
    d = atlassian(conf, f"/wiki/api/v2/pages/{n}")
    _in_time(until)
    vs = atlassian(conf, f"/wiki/api/v2/pages/{n}/versions?limit=50&sort=-modified-date").get("results") or []
    # (By search: a page's own lists of comments leave out the replies.)
    q = urllib.parse.urlencode({"cql": f"type=comment and container={n} order by created desc", "limit": 50, "expand": "content.history"})
    acts = []
    _in_time(until)
    for r in atlassian(conf, f"/wiki/rest/api/search?{q}").get("results") or []:
        c = r.get("content") or {}
        h, link = c.get("history") or {}, str((c.get("_links") or {}).get("webui") or "")
        acts.append(dict(_by(h.get("createdBy"), me), at=_at(h.get("createdDate")), url=f"{conf['site']}/wiki{link}" if link.startswith("/") else ""))
    edits = [{"at": _at(v.get("createdAt")), "n": v.get("number") or 0, "mine": bool(me) and v.get("authorId") == me} for v in vs if not v.get("minorEdit")]
    return {"title": " ".join(str(d.get("title") or "").split()), "moves": [], "edits": sorted(edits, key=lambda v: v["at"]), "acts": acts,
            "mine_at": max([x["at"] for x in acts + edits if x["mine"]], default=0)}


def look_at_sites(want, errors, until=None):
    """{key: facts} of the Jira issues and Confluence pages among `want`. One that isn't there, or is on no
    site HQ has a sign-in for, is {"blind": why}; one that could not be read this time is left out."""
    want = {w["key"]: w for w in want if w.get("kind") in ("jira", "page")}
    if not want:
        return {}
    try:
        conf = jira_conf()
        _in_time(until)
        me = jira_get(conf, "myself").get("accountId") if conf else ""
    except FeedError as e:
        errors.append(f"jira: {e}")
        return {}
    from concurrent.futures import ThreadPoolExecutor
    site = conf["site"].lower() if conf else ""

    def one(w):
        if not site or not w["url"].lower().startswith(site + "/"):
            return w["key"], {"blind": "site"}, None
        try:
            _in_time(until)
            n = w["key"].rsplit("/", 1)[1]
            return w["key"], (issue_facts(conf, n.upper(), me) if w["kind"] == "jira" else page_facts(conf, n, me, until)), None
        except FeedError as e:
            return (w["key"], {"blind": "missing"}, None) if e.code == 404 else (w["key"], None, str(e))
        except Exception as e:      # an answer cut short, or of a shape not known: the others are read all the same
            return w["key"], None, type(e).__name__
    out = {}
    with ThreadPoolExecutor(max_workers=LOOKUPS_AT_ONCE) as ex:
        for key, f, bad in ex.map(one, want.values()):
            if f:
                out[key] = f
            else:
                errors.append(f"{want[key]['kind']}: {bad}")
    return out


def prs_naming(keys, owners, errors, until=None):
    """{issue key: [PRs whose title names it]}, not the user's own, in the GitHub accounts `owners`. A key that
    was not answered is left out."""
    owners = [o for o in owners if re.fullmatch(r"[\w.-]+", o)][:SEARCH_OWNERS]
    keys = [k for k in keys if re.fullmatch(r"[A-Z][A-Z0-9_]+-\d+", k)]
    if not keys or not owners:
        return {}
    left = 60 if until is None else until - time.monotonic()
    if left <= 0:
        errors.append("pr search: no time left, the next look goes on")
        return {}
    where = " ".join(f"user:{o}" for o in owners)
    q = ["viewer{login}"] + [f"s{n}:search(query:{json.dumps(f'{k} in:title is:pr sort:created-desc {where}')},type:ISSUE,first:20){{nodes{{... on PullRequest"
                             "{number url title state mergedAt baseRefName author{login} repository{nameWithOwner}}}}" for n, k in enumerate(keys)]
    try:
        r = subprocess.run(["gh", "api", "graphql", "--input", "-"], input=json.dumps({"query": "{" + " ".join(q) + "}"}),
                           capture_output=True, text=True, encoding="utf-8", timeout=min(60, left + 30))
        d = (json.loads(r.stdout or "null") or {}).get("data")
    except (OSError, ValueError, AttributeError, subprocess.SubprocessError) as e:
        errors.append(f"pr search: {type(e).__name__}")
        return {}
    if not isinstance(d, dict):
        errors.append("pr search: gh can't reach GitHub (see gh auth status)")
        return {}
    me, out = (d.get("viewer") or {}).get("login"), {}
    for n, k in enumerate(keys):
        if not isinstance(d.get(f"s{n}"), dict):
            errors.append("pr search: not answered")
            continue
        named = re.compile(rf"(?<![A-Za-z0-9]){re.escape(k)}(?!\d)", re.I)
        out[k] = [{"name": f"{p['repository']['nameWithOwner']}#{p['number']}", "url": p["url"], "base": p.get("baseRefName") or "",
                   "state": p.get("state"), "merged": p.get("mergedAt")}
                  for p in d[f"s{n}"].get("nodes") or [] if p and named.search(p.get("title") or "") and (p.get("author") or {}).get("login") != me]
    return out
