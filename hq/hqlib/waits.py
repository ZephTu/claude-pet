"""What a task waits for from somebody else — a PR's author to change it, answer or run its tests — and
saying so once there is something to look at. (`watch.py` is for what has an end: a merge, a build.)"""
import contextlib
import datetime as dt
from .compat import fcntl
import hashlib
import json
import os
import re
import subprocess
import time

from .core import HQ_BIN, LOCK_DIR, OPEN_STATUSES, atomic_write, card_lock, hq_root, load_json, local_dt, now_iso
from .cards import _set_fields, append_log, find_card, parse_card
from .refs import JIRA_BROWSE_RE, REF_URL_RE, URL_SPLIT_RE, canonical_url
from .history import history_path
from .feeds import FeedError
from .autoclose import AUTOCLOSE_GH_PR_RE, AUTOCLOSE_REMOTE_RE, jenkins_conf, jenkins_get
from .lookups import look_at_sites, page_link, prs_naming

# A card's `waits`: "@Name what they are to do <link> ~2026-01-05 => what to do then", one each, written by a
# session's `wait:` line or added on the board. The link: a PR, a Jira issue or a Confluence page; without
# one HQ can't look. The day: when to ask them again; what HQ can't look up has one anyway (ASK_DAYS). An open card whose links hold somebody's PR that the
# user reviewed and has not approved waits for its author without a line ("auto"); a PR on several
# cards is waited for on one.
#
# secretary/waits.json: {"at", "errors", "me", "past": {url: merged | closed | own}, "jobs": {job: …},
# "items": {"T-1 <key>": {task, key, url, auto, added, heads: [[commit, first seen]], seen, said, pr: {…},
# run, "event", "was", "muted", "gone", "off"}}}. What counts as new is measured from the later of what the
# session was last told, the user's own last review or comment, and the commits and builds the card names (a
# session that looked at a commit writes it there). `seen` keeps the first of these for each kind of news by
# itself — {head, commits, replies, asked, moved, edits: times, builds, prs: [url], due: day} — as some is held back while other is told.
# `was`: events replaced before they were told, for a message with one of them that is still on its way.
WAIT_QUIET = 1800           # after the last push before its commits are told: more often follow
WAIT_IDLE = 86400           # new commits or failed builds, and nothing more for this long: worth a look
WAIT_REPLY_QUIET = 600      # the same for replies, written one after another
ASK_DAYS = 3                # after which the user is reminded to ask, and again after each reminder
ASK_HOUR = 9
MISSING_LOOKS, MISSING_SECONDS = 3, 1800        # a 404 is believed after so many, over so long
UNREAD_LOOKS, UNREAD_SECONDS = 12, 86400        # and what can't be read for so long is as good as not looked up
RUN_SECONDS = 86400         # a build said to be running for longer isn't waited for: Jenkins may not answer any more
WAIT_CLOSED_GRACE = 3600    # closing and reopening a PR to rerun CI is common
JOB_DAYS = 14               # a Jenkins job with no build for this long isn't looked into
JOB_BUILDS = 20             # of a job seen for the first time
JOB_LOOKS_AGAIN = 86400     # a job whose builds check out nothing from GitHub is looked at again after
JOB_OTHERS_AGAIN = 900      # and one that so far only built other repositories, when it has a new build
JOB_MORE = 3                # builds asked for beyond those listed: more may start in between
JOB_KEEP = 40
JOBS_SECONDS = 60           # for the jobs of one look; what is left waits for the next (the pet gives hq two minutes)
LOOK_SECONDS = 80           # nothing is asked for later than this into `hq watch run`; a request takes up to 30 s
GONE_KEEP = 14 * 86400      # what is known of a wait that no open card has: it may come back, or go on on another
PR_BATCH = 20
JENKINS_TREE = ("builds[number,url,result,building,timestamp,duration,actions[parameters[name,value],"
                "lastBuiltRevision[SHA1,branch[name]],remoteUrls,causes[userId]]]")
PR_FIELDS = """state isDraft headRefName headRefOid baseRefName title url additions deletions closedAt mergedBy{login} author{login ... on User{name}}
viewerLatestReview{state submittedAt commit{oid}}
latestOpinionatedReviews(first:50){nodes{author{login} state submittedAt commit{oid}}}
commits(last:50){nodes{commit{oid committedDate parents{totalCount}}}}
comments(last:30){nodes{author{login __typename} createdAt publishedAt url}}
reviews(last:30){nodes{author{login __typename} state submittedAt url body}}
reviewThreads(last:50){nodes{comments(last:5){nodes{author{login __typename} createdAt publishedAt url}}}}
timelineItems(last:10,itemTypes:[REVIEW_REQUESTED_EVENT]){nodes{... on ReviewRequestedEvent{createdAt requestedReviewer{__typename ... on User{login}}}}}"""


# ---------------------------------------------------------------- the lines on a card
def _squeeze(text):
    return re.sub(r"\s*⇒\s*", " => ", " ".join(str(text).split()))


DUE_RE = re.compile(r"(?:^|(?<=[\s）)]))[~～]\s?(?:(?:(20\d\d)[-/.])?(\d{1,2})[-/.](\d{1,2})|(\d{1,2})\s?(?:(d|days?|天)|(?:w|weeks?|周)))(?![\w-])", re.I)


def _today():
    return dt.date.fromtimestamp(time.time())


def due_day(m, today):
    """The day a DUE_RE match names, or None. Without a year: the first from a month ago on."""
    if m.group(4):
        return today + dt.timedelta(days=int(m.group(4)) * (1 if m.group(5) else 7))
    for y in [int(m.group(1))] if m.group(1) else [today.year - 1, today.year, today.year + 1]:
        with contextlib.suppress(ValueError):
            d = dt.date(y, int(m.group(2)), int(m.group(3)))
            if m.group(1) or d >= today - dt.timedelta(days=30):
                return d
    return None


def _link_kind(c):
    """(kind, key, name) of a link HQ can look at, or None."""
    m = AUTOCLOSE_GH_PR_RE.match(c)
    if m:
        return "pr", c.lower(), f"PR {m.group(1)}#{m.group(2)}"
    parts = URL_SPLIT_RE.match(c)
    if parts and JIRA_BROWSE_RE.match(parts.group(3)):
        c = c.split("?")[0]
        return "jira", c.lower(), c.rsplit("/", 1)[1]
    page = page_link(c)
    return ("page", page[0], "Confluence") if page else None


def parse_wait(text, strict=True):
    """"@Name what [link] [~day] [=> what to do then]" as {"who", "what", "url", "kind", "name", "key", "due",
    "then"}, or a string saying what is wrong with it. `url`: something HQ can look at (`kind`: pr, jira, page).
    `strict`: off for a line a card has, where a "~20" that is no day is part of the words."""
    line = _squeeze(text)
    head, _, then = line.partition("=>")
    urls = REF_URL_RE.findall(head)
    if len(urls) > 1:
        return "one link each: write a line for every thing you wait for"
    c = canonical_url(urls[0]) if urls else ""
    kind, key, name = _link_kind(c) or ("", "", "")
    bare = head.replace(urls[0], " ") if urls else head
    day = DUE_RE.search(bare)
    due = due_day(day, _today()) if day else None
    if strict and (day and not due or re.search(r"(?:^|\s)[~～]\s?\d", DUE_RE.sub(" ", bare))):
        return "write the day to ask them again as ~12-28 or ~3d"
    bare = " ".join((DUE_RE.sub(" ", bare) if due else bare).split())
    w = re.match(r"@([^\s:：,，]+)[:：,，]?\s*(.*)$", bare)
    who, what = (w.group(1), w.group(2)) if w else ("", bare)
    what = what.strip(" :：,，")
    if not what and not (c and (who or due or kind == "page")):
        return "say who you wait for and what they are to do: `@Name rerun the tests <PR link>`"
    key = key or "text:" + hashlib.sha1((who + "|" + what + "|" + c).encode()).hexdigest()[:10]
    return {"who": who, "what": what, "url": c if kind else "", "link": c, "kind": kind, "key": key, "then": then.strip(),
            "name": name, "due": due.isoformat() if due else ""}


def reads_as_wait(text):
    """Whether what was typed on the board is a wait: words around a link HQ can look at, words and no link,
    or a page. Any other bare link, and one with its `~12h`, is something to watch."""
    head = _squeeze(text).partition("=>")[0]
    urls = REF_URL_RE.findall(head)
    beside = head.replace(urls[0], " ") if urls else head
    day, words = DUE_RE.search(beside), " ".join(DUE_RE.sub(" ", beside).split())
    kind = (_link_kind(canonical_url(urls[0])) or ("",))[0] if urls else ""
    if re.search(r"[~～]", words) or re.match(r"T-\d+\b", words, re.I) or len(urls) > 1 or urls and not kind:
        return False
    return bool(words) or kind == "page" or bool(day and day.group(2) and kind)


def card_waits(meta):
    w = meta.get("waits")
    return [str(x) for x in w] if isinstance(w, list) else []


def _wait_key(line):
    w = parse_wait(line, strict=False)
    return w["key"] if isinstance(w, dict) else None


def add_wait(card, text):
    """Puts a wait on the card, over one for the same PR. Returns (problem, added)."""
    w = parse_wait(text)
    if isinstance(w, str):
        return w, False
    # The day in full: "~3d" and "~12-28" would come to mean another one.
    head, arrow, then = _squeeze(text).partition("=>")
    line = " ".join((DUE_RE.sub(" ~" + w["due"], head) if w["due"] else head).split()) + (f" => {then.strip()}" if arrow else "")
    with card_lock(card):
        meta = parse_card(card)
        have = card_waits(meta)
        if line in have:
            return None, False
        with waits_state() as st:
            # Waited for from now on, not from the next look. Of a PR that was waited for already, what was
            # told and what is still to be told stay as they are.
            k, now = f"{meta['id']} {w['key']}", now_iso()
            it = st["items"].get(k) or {}
            if not it or it.get("muted") or it.get("gone"):
                # (Without `heads`: nobody looked in between, so a commit's own date has to do.)
                it = {x: it[x] for x in ("seen", "said") if x in it} | {"added": now}
            st["items"][k] = dict(it, written=now, task=meta["id"], key=w["key"], url=w["url"], kind=w["kind"], name=w["name"], what=w["what"], auto=False)
        _set_fields(card, {"waits": [x for x in have if _wait_key(x) != w["key"]] + [line]})
    return None, True


def _drop_wait_line(card, key, log=None):
    with card_lock(card):
        have = card_waits(parse_card(card))
        keep = [x for x in have if _wait_key(x) != key]
        if len(keep) == len(have):
            return False
        _set_fields(card, {"waits": keep or None})
        if log:
            append_log(card, log, touch=False)
    return True


def drop_wait(card, text, came=False):
    """Stops waiting: by the link, the wait's key, or its words. A PR stays off, also as one HQ would add by
    itself, until the user reviews it again. `came` (a session's `unwait:`): only the written line is done
    with. The PR's author is still waited for if the user has not approved it, and what was not told yet
    still is."""
    meta, text = parse_card(card), _squeeze(text)
    urls = REF_URL_RE.findall(text)
    key = canonical_url(urls[0]).lower() if urls else text
    key = (_link_kind(canonical_url(urls[0])) or ("", key))[1] if urls else key
    if not urls and not text.startswith("text:"):
        said = " ".join(DUE_RE.sub(" ", text.partition("=>")[0]).split()).lstrip("@").lower()
        words = lambda w: f"{w['who']} {w['what']}".lower() if isinstance(w, dict) else ""     # (without the day and the link)
        near = [x for x in card_waits(meta) if said and (said in _squeeze(x).lower() or said in words(parse_wait(x, strict=False)))]
        key = _wait_key(near[0]) if len(near) == 1 else _wait_key(text)
    elif urls:
        # (A line's link may be no PR: its key is made of its words.)
        key = next((_wait_key(x) for x in card_waits(meta) if canonical_url(urls[0]).lower() in [canonical_url(u).lower() for u in REF_URL_RE.findall(x)]), key)
    gone = _drop_wait_line(card, key)
    with waits_state() as st:
        it = st["items"].get(f"{meta['id']} {key}")
        if it and not came:
            it["muted"] = now_iso()
            it.pop("event", None)
            gone = True
    return gone


# ---------------------------------------------------------------- the state
def waits_path():
    return os.path.join(hq_root(), "secretary", "waits.json")


def load_waits():
    st = load_json(waits_path(), {})
    st = st if isinstance(st, dict) else {}
    for k in ("items", "jobs", "past"):
        if not isinstance(st.get(k), dict):
            st[k] = {}
    st["items"] = {k: v for k, v in st["items"].items() if isinstance(v, dict) and v.get("task") and v.get("key")}
    st["jobs"] = {k: v for k, v in st["jobs"].items() if isinstance(v, dict) and isinstance(v.get("last"), int) and isinstance(v.get("builds"), list)}
    return st


@contextlib.contextmanager
def waits_state():
    """The state for one read-change-write, under its lock (taken after a card's, never before)."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "waits-state.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            st = load_waits()
            was = json.dumps(st, ensure_ascii=False, indent=1)
            yield st
            text = json.dumps(st, ensure_ascii=False, indent=1)
            if text != was:
                os.makedirs(os.path.dirname(waits_path()), exist_ok=True)
                atomic_write(waits_path(), text + "\n")
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def _at(iso):
    """Seconds since 1970 of a time, GitHub's or ours; 0 without one."""
    try:
        d = local_dt(iso) if iso else None
        return d.timestamp() if d else 0
    except (TypeError, ValueError):
        return 0


def _iso(t):
    return dt.datetime.fromtimestamp(t).astimezone().isoformat(timespec="seconds")


def _pr_holder(url, tids, cards):
    """Of several open cards with this PR, the one it is waited for on: made for it, titled after it, else
    the newest."""
    m = AUTOCLOSE_GH_PR_RE.match(url)
    key, num = f"{m.group(1)}#{m.group(2)}".lower(), m.group(2)
    num_of = lambda t: int((re.search(r"\d+", t) or [0])[0])
    rank = lambda t: (str(cards[t].get("intake_key") or "").lower() == key,
                      bool(re.search(rf"#{num}(?!\d)", str(cards[t].get("title") or ""))), num_of(t), t)
    return max(tids, key=rank)


def pr_holder(url, cards):
    """The open card a PR is followed on, or None."""
    has = lambda m: any(canonical_url(u).lower() == url.lower() for r in (m.get("refs") if isinstance(m.get("refs"), list) else []) for u in REF_URL_RE.findall(str(r)))
    tids = [t for t, m in cards.items() if m.get("status") in OPEN_STATUSES and has(m)]
    return _pr_holder(url, tids, cards) if tids else None


def waits_wanted(cards, past=()):
    """What open tasks wait for: {"T-1 <key>": {task, key, url, who, what, then, name, auto}}. Those with
    `auto` still depend on what GitHub says of the PR."""
    out, said, linked = {}, set(), {}
    for tid, m in cards.items():
        if m.get("status") not in OPEN_STATUSES:
            continue
        for line in card_waits(m):
            w = parse_wait(line, strict=False)
            if isinstance(w, dict):
                out[f"{tid} {w['key']}"] = dict(w, task=tid, auto=False)
                said.add(w["key"])
        for r in m.get("refs") if isinstance(m.get("refs"), list) else []:
            for u in REF_URL_RE.findall(str(r)):
                c = canonical_url(u)
                if AUTOCLOSE_GH_PR_RE.match(c):
                    linked.setdefault(c.lower(), (c, set()))[1].add(tid)
    for key, (url, tids) in linked.items():
        if key in said or key in past:
            continue
        g = AUTOCLOSE_GH_PR_RE.match(url)
        tid = _pr_holder(url, tids, cards)
        out[f"{tid} {key}"] = {"task": tid, "key": key, "url": url, "link": url, "who": "", "what": "", "then": "", "kind": "pr", "due": "",
                               "name": f"PR {g.group(1)}#{g.group(2)}", "auto": True}
    return out


# ---------------------------------------------------------------- looking: GitHub
def pr_facts(urls, errors, until=None):
    """What GitHub says of these PRs, in as few requests as it takes: (the user's login, {url: {…}}). A
    PR that can't be read is left out."""
    me, out = "", {}
    for i in range(0, len(urls), PR_BATCH):
        part, left = urls[i:i + PR_BATCH], 60 if until is None else until - time.monotonic()
        if left <= 0:
            errors.append("pr: no time left, the next look goes on")
            break
        q = ["viewer{login}"]
        for n, u in enumerate(part):
            owner, name = AUTOCLOSE_GH_PR_RE.match(u).group(1).split("/")
            q.append(f"p{n}:repository(owner:{json.dumps(owner)},name:{json.dumps(name)}){{pullRequest(number:{u.rsplit('/', 1)[1]}){{{PR_FIELDS}}}}}")
        try:
            r = subprocess.run(["gh", "api", "graphql", "--input", "-"], input=json.dumps({"query": "{" + " ".join(q) + "}"}),
                               capture_output=True, text=True, encoding="utf-8", timeout=min(60, left + 30))
            d = json.loads(r.stdout or "null")      # (one unreadable PR: exit code 1, the others are there)
        except (OSError, ValueError, subprocess.SubprocessError) as e:
            errors.append("pr: gh is not installed" if isinstance(e, FileNotFoundError) else f"pr: {type(e).__name__}")
            break
        d = d.get("data") if isinstance(d, dict) else None
        if not isinstance(d, dict) or not isinstance(d.get("viewer"), dict):
            errors.append("pr: gh can't reach GitHub (see gh auth status)")
            break
        me = d["viewer"].get("login") or me
        for n, u in enumerate(part):
            p = (d.get(f"p{n}") or {}).get("pullRequest")
            if p:
                out[u] = p
    return me, out


def _nodes(x):
    return [n for n in (x or {}).get("nodes") or [] if isinstance(n, dict)]


def digest_pr(p, me):
    """The parts of a PR that say whether something happened."""
    who = lambda x: ((x.get("author") or {}).get("login") or "")
    # (A line comment is created when it is drafted, and published with its review.)
    acts = [(x.get("publishedAt") or x.get("createdAt"), x) for x in _nodes(p.get("comments")) + [c for t in _nodes(p.get("reviewThreads")) for c in _nodes(t.get("comments"))]]
    # A review that only holds its line comments is counted by those.
    acts += [(x.get("submittedAt"), x) for x in _nodes(p.get("reviews"))]
    acts = [{"at": _at(at), "by": who(x), "bot": (x.get("author") or {}).get("__typename") == "Bot", "url": x.get("url") or "",
             "silent": "submittedAt" in x and not (x.get("body") or "").strip() and x.get("state") == "COMMENTED"} for at, x in acts if at]
    author = who(p)
    last = p.get("viewerLatestReview") or {}
    # Answering in a thread makes a review too ("COMMENTED"): what stands is the last one with a verdict.
    mine = next((x for x in _nodes(p.get("latestOpinionatedReviews")) if who(x) == me), None) or last
    asked = [_at(x.get("createdAt")) for x in _nodes(p.get("timelineItems")) if (x.get("requestedReviewer") or {}).get("login") == me]
    return {"state": p.get("state"), "draft": bool(p.get("isDraft")), "author": author, "own": bool(me) and author == me,
            "branch": p.get("headRefName") or "", "head": p.get("headRefOid") or "", "closed": _at(p.get("closedAt")),
            "merged_by_me": bool(me) and ((p.get("mergedBy") or {}).get("login") == me),
            "verdict": mine.get("state") or "", "verdict_at": _at(mine.get("submittedAt")),
            "reviewed": (last.get("commit") or {}).get("oid") or "", "reviewed_at": _at(last.get("submittedAt")),
            "mine_at": max([a["at"] for a in acts if a["by"] == me], default=0),
            "asked": max(asked, default=0), "acts": sorted((a for a in acts if a["by"] != me and not a["bot"] and not a["silent"]), key=lambda a: a["at"]),
            "commits": [{"oid": c.get("oid") or "", "at": _at(c.get("committedDate")), "merge": ((c.get("parents") or {}).get("totalCount") or 0) > 1}
                        for c in (n.get("commit") or {} for n in _nodes(p.get("commits")))]}


# ---------------------------------------------------------------- looking: Jenkins
def _read_builds(d, conf):
    """A job's builds that checked out something from GitHub, and which repositories those were."""
    out, repos = [], set()
    for b in d.get("builds") or []:
        acts = [a for a in b.get("actions") or [] if isinstance(a, dict)]
        got = []
        for a in acts:
            rev = a.get("lastBuiltRevision")
            for u in (a.get("remoteUrls") or []) if isinstance(rev, dict) else []:
                m = AUTOCLOSE_REMOTE_RE.search(str(u))
                if m:
                    got.append([m.group(1).lower(), rev.get("SHA1") or "",
                                [re.sub(r"^(?:refs/)?(?:remotes/)?origin/", "", str(x.get("name") or "")) for x in rev.get("branch") or []]])
        repos.update(g[0] for g in got)
        named = [str(p.get("value")) for a in acts for p in a.get("parameters") or [] if isinstance(p, dict) and "branch" in str(p.get("name")).lower()]
        start, took = b.get("timestamp") or 0, b.get("duration") or 0
        by = [c.get("userId") for a in acts for c in a.get("causes") or [] if isinstance(c, dict) and c.get("userId")]
        out.append({"n": b.get("number"), "url": str(b.get("url") or "").rstrip("/"), "result": b.get("result") or "",
                    "running": bool(b.get("building")) or not b.get("result"), "start": start / 1000, "end": (start + took) / 1000,
                    "from": got, "branches": sorted({x for x in named if x and len(x) < 200}),
                    "mine": bool(by) and by[0].lower() == conf["user"].lower()})
    return out, repos


def look_at_jobs(jobs, repos, errors, now, until=None):
    """Brings `jobs` up to date: the builds of `repos` in every Jenkins job that has had a new one. One
    request lists all jobs' last builds; a job with nothing new isn't asked."""
    until = min(time.monotonic() + JOBS_SECONDS, until or float("inf"))
    if time.monotonic() > until:
        return
    try:
        conf = jenkins_conf()
        if not conf:
            return
        listed = jenkins_get(conf, f"{conf['site']}/api/json?tree=jobs[name,url,lastBuild[number,timestamp]]").get("jobs") or []
    except FeedError as e:
        errors.append(f"jenkins: {e}")
        return
    from concurrent.futures import ThreadPoolExecutor
    todo = []
    for j in listed:
        last, name = j.get("lastBuild") or {}, j.get("name")
        if not name or not isinstance(last.get("number"), int) or now - (last.get("timestamp") or 0) / 1000 > JOB_DAYS * 86400:
            continue
        c = jobs.get(name)
        n, first = JOB_BUILDS, None
        if c:
            mine = set(c.get("repos") or []) & repos
            if not mine and now - c.get("at", 0) < (JOB_OTHERS_AGAIN if c.get("repos") else JOB_LOOKS_AGAIN):
                continue
            if mine <= set(c.get("for") or []):
                going = [b["n"] for b in c["builds"] if b.get("running")]
                first = min(going + [c["last"] + 1])
                if first > last["number"]:
                    continue
                n = min(JOB_KEEP, last["number"] - first + 1 + JOB_MORE)
        todo.append((name, str(j.get("url") or f"{conf['site']}/job/{name}").rstrip("/"), n, last["number"], first))

    def one(x):
        if time.monotonic() > until:
            return x, None, ""
        ask = lambda n: jenkins_get(conf, f"{x[1]}/api/json?tree={JENKINS_TREE}{{0,{n}}}")
        try:
            d = ask(x[2])
            got = [b.get("number") or 0 for b in d.get("builds") or []]
            if x[4] and x[2] <= len(got) < JOB_KEEP and min(got) > x[4]:      # many started since it was listed
                d = ask(JOB_KEEP)
            return x, d, None
        except FeedError as e:
            return x, None, str(e)
    if not todo:
        return
    with ThreadPoolExecutor(max_workers=4) as ex:
        for (name, _, _, last, _), d, bad in ex.map(one, todo):
            if d is None and not bad:
                continue
            if bad:
                errors.append(f"jenkins: {name}: {bad}")
                continue
            builds, seen = _read_builds(d, conf)
            c = jobs.setdefault(name, {"builds": []})
            known = set(c.get("repos") or []) | seen
            new = {b["n"]: b for b in c["builds"]}
            new.update({b["n"]: dict(b, **{"from": [g for g in b["from"] if g[0] in repos]}) for b in builds if any(g[0] in repos for g in b["from"])
                        or b["running"] and known & repos})       # (what it checks out shows once it has)
            for b in builds:            # one that was running, and turned out to be of something else
                if b["n"] in new and not b["running"] and not any(g[0] in repos for g in b["from"]):
                    del new[b["n"]]
            c.update(last=max([last] + [b["n"] for b in builds]), at=now, repos=sorted(known), builds=[new[n] for n in sorted(new)][-JOB_KEEP:])
            c["for"] = sorted(known & repos)
    gone = {j.get("name") for j in listed}
    for name in [n for n in jobs if n not in gone]:
        del jobs[name]


def pr_builds(jobs, repo, f):
    """The PR's builds, oldest first: of its head commit ("head": true), or of its branch."""
    out = []
    for name, c in jobs.items():
        for b in c["builds"]:
            got = [g for g in b.get("from") or [] if g[0] == repo]
            head = any(g[1] == f["head"] for g in got)
            if head or got and f["branch"] and (f["branch"] in b.get("branches", []) or any(f["branch"] in g[2] for g in got)):
                out.append({"name": f"{name} #{b['n']}", "url": b["url"], "n": b["n"], "head": head, "running": b["running"],
                            "result": b["result"], "end": b["end"], "start": b["start"], "mine": b.get("mine")})
    return sorted(out, key=lambda b: (b["start"], b["n"]))


# ---------------------------------------------------------------- what is new
def _card_text(meta):
    """The card and its history, but for the lines of what it waits for."""
    text = ""
    for p in (meta.get("path"), history_path(meta["path"]) if meta.get("path") else None):
        try:
            text += open(p, encoding="utf-8").read() + "\n" if p else ""
        except OSError:
            pass
    return re.sub(r"(?m)^waits: .*$", "", text)


def _card_names(meta):
    """The commits and builds the card and its history name: whoever wrote them has seen them."""
    text = _card_text(meta)
    return {x.lower() for x in re.findall(r"(?<![0-9a-zA-Z])[0-9a-f]{7,40}(?![0-9a-zA-Z])", text)}, set(re.findall(r"(?:(?<![\w/])#|/job/[^/\s]+/)(\d+)(?!\d)", text))


def _num(d, k):
    v = d.get(k)
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else 0


def _new_replies(e, acts, base, seen, old, now, at_once=False):
    """Puts new replies in the event. True when some are held back."""
    since = max(base, _num(seen, "replies"))
    said = [a for a in acts if a["at"] > since]
    if said and (now - said[-1]["at"] >= WAIT_REPLY_QUIET or at_once):
        e.update(replies=len(said), by=sorted({a["by"] for a in said}), reply=said[-1]["url"], reply_at=said[-1]["at"])
    elif said and _num(old, "reply_at") > since:
        e.update({k: old[k] for k in ("replies", "by", "reply", "reply_at") if k in old})
    return bool(said) and "replies" not in e


def site_news(it, f, prs, text, now):
    """What happened to a Jira issue or a Confluence page since the user's own last word there, as an event
    without its bookkeeping, or None. `prs`: those that name the issue (None: not known this time); one the card
    (`text`) has is known. Sets `it["held"]` when something is held back."""
    seen, old = it.get("seen") or {}, it.get("event") or {}
    old = old if old.get("status") == "new" and not old.get("over") else {}
    added = _at(it["added"])
    base, e = max(f["mine_at"], added), {}
    held = _new_replies(e, sorted((a for a in f["acts"] if not a["mine"] and not a["bot"]), key=lambda a: a["at"]), base, seen, old, now)
    moves = [m for m in f["moves"] if m["at"] > max(base, _num(seen, "moved")) and not m["mine"]]
    if moves and moves[0]["frm"] != moves[-1]["to"]:
        e.update(moved=moves[-1]["to"], moved_from=moves[0]["frm"], moved_at=moves[-1]["at"])
        if f["done"]:
            e.update(over="done", over_at=moves[-1]["at"])
    since = max(base, _num(seen, "edits"))
    edits = [v for v in f["edits"] if v["at"] > since and not v["mine"]]
    if edits and now - edits[-1]["at"] >= WAIT_QUIET:
        e.update(edits=len(edits), edit_at=edits[-1]["at"])
    elif edits:
        held = True
        if _num(old, "edit_at") > since:
            e.update({k: old[k] for k in ("edits", "edit_at")})
    # Counted from no time: whoever wrote the wait may not have known of one opened before.
    known = lambda p: p["url"] in (seen.get("prs") or []) or _names_pr(text, p["name"])
    new = [p for p in prs or [] if (p["state"] == "OPEN" or _at(p["merged"]) > added) and not known(p)]
    if new:
        e["prs"] = [{k: p[k] for k in ("name", "url", "base")} for p in new]
    elif prs is None and old.get("prs"):
        e["prs"] = [p for p in old["prs"] if not known(p)]
    it["held"] = held
    return e if any(e.values()) else None


def _names_pr(text, name):
    """Whether a card's words name the PR "o/r#34": in full, or by its number when no other repository's PR has it."""
    repo, n = name.rsplit("#", 1)
    if re.search(rf"(?<![\w.-]){re.escape(repo)}(?:#|/pull/){n}(?!\d)", text, re.I):
        return True
    # ("smoke #33, #34" are builds)
    lists = re.findall(r"(?:^[\s*-]*(?=#)|\bPRs?\s*(?=#?\d))(#?\d+(?:\s*(?:[、,，;；/&和]|and)\s*#\d+)*)", text, re.I | re.M)
    return any(n in re.findall(r"\d+", x) for x in lists) and not re.search(rf"/pull/{n}(?!\d)|[\w.-]#{n}(?!\d)", text)


def _again(was, now):
    """One more look that went wrong: {"n", "since", "at"}."""
    return {"n": (was or {}).get("n", 0) + 1, "since": (was or {}).get("since") or _iso(now), "at": _iso(now)}


def _believed(x, looks, seconds):
    return bool(x) and x["n"] >= looks and _at(x["at"]) - _at(x["since"]) >= seconds


def ask_day(it, w):
    """The day the user is to be reminded to ask, or None: the one written; one HQ can't look up, or that
    was asked about, some days after it was last heard of."""
    last = it.get("seen", {}).get("last")
    last = dt.date.fromtimestamp(last) if _num({"x": last}, "x") else None
    if w["due"] and (not last or last.isoformat() < w["due"]):
        return dt.date.fromisoformat(w["due"])
    unread = it["unread"]["since"] if _believed(it.get("unread"), UNREAD_LOOKS, UNREAD_SECONDS) else None
    if not w["due"] and (w["auto"] or w["url"] and not (it.get("blind") or it.get("done") or unread)):
        return None         # (one HQ added by itself: nobody wrote it down to be asked about)
    d = max([last or dt.date.fromtimestamp(_at(it["added"]))] + [dt.date.fromtimestamp(_at(x)) for x in (it.get("done"), unread) if x]) + dt.timedelta(days=ASK_DAYS)
    return d + dt.timedelta(days=max(0, 7 - d.weekday()) if d.weekday() > 4 else 0)       # (not on a weekend)


def what_is_new(it, f, builds, names, now):
    """What happened since it was last looked at, as an event without its bookkeeping, or None. What is held
    back for a while (more may follow) doesn't take away what was found before and not told yet."""
    commits, numbers = names
    seen, old = it.get("seen") or {}, it.get("event") or {}
    old = old if old.get("status") == "new" and not old.get("over") else {}
    added = 0 if it["auto"] and f["mine_at"] else _at(it["added"])
    base = max(f["mine_at"], added)
    e, held = {}, False
    asked = f["asked"] > max(base, _num(seen, "asked"))
    # Commits: past the last one known to be seen. When a commit was pushed isn't said, and its own date
    # may be long before. `heads` has when HQ first saw each: what came on top of the first of them came
    # later than that. Of those before it, a commit's own date must do, unless the review names its commit.
    if not f["own"]:
        since = max(base, _num(seen, "commits"))
        oids = [c["oid"] for c in f["commits"]]
        then = [h for h, at in it["heads"] if _at(at) <= since]
        known = {seen.get("head"), f["reviewed"], then[-1] if then else None} - {None, ""}
        at = max([i for i, o in enumerate(oids) if o in known or any(o.startswith(x) for x in commits)], default=-1)
        rest = f["commits"][at + 1:]
        if at < 0 or not then and f["reviewed_at"] < since:
            first = next((i for i, o in enumerate(oids) if it["heads"] and o == it["heads"][0][0]), None)
            on_top = {o for i, o in enumerate(oids) if first is not None and i > first and _at(it["heads"][0][1]) > since}
            rest = [c for c in rest if c["at"] > since or c["oid"] in on_top]
        rest = [c for c in rest if not c["merge"]]
        pushed = _at(it["heads"][-1][1]) if len(it["heads"]) > 1 else max((c["at"] for c in rest), default=0)
        if rest and not f["draft"] and (now - pushed >= WAIT_QUIET or asked):
            # (`head` is the last that is no merge: merging the base in doesn't make the same news new.)
            e.update(commits=len(rest), base=oids[at] if at >= 0 else "", head=rest[-1]["oid"], rewritten=at < 0 and bool(known), commits_at=now)
        elif rest:
            held = True
            if old.get("commits") and (old.get("head") in [c["oid"] for c in rest] or old.get("head") not in oids and _num(old, "commits_at") > since):
                e.update({k: old[k] for k in ("commits", "base", "head", "rewritten", "commits_at") if k in old})
    late = _new_replies(e, [a for a in f["acts"] if f["own"] or not it["auto"] or a["by"] == f["author"]], base, seen, old, now, asked)
    if asked:
        e["asked"] = f["asked"]
    # Builds of the newest commit, once none of them runs any more. They count from the user's own last
    # word on, not from when the wait was written: its writer may not have known of them.
    told = seen.get("builds") or []
    mine = [b for b in builds if b["head"] and not b["mine"]]
    fresh = [b for b in mine if not b["running"] and b["url"] not in told and str(b["n"]) not in numbers and b["end"] > (f["mine_at"] or added)]
    going = any(b["running"] and now - b["start"] < RUN_SECONDS for b in mine)
    if going or held and not fresh:
        held, newest = True, {b["url"] for b in mine}
        fresh = [b for b in old.get("builds") or [] if b["url"] in newest and b["url"] not in told and b["url"].rsplit("/", 1)[-1] not in numbers and f["mine_at"] <= _at(old.get("at"))]
    if fresh:
        e["builds"] = [{k: b[k] for k in ("name", "url", "result")} for b in fresh]
    if not held and (e.get("commits") or fresh) and now - max(([pushed] if e.get("commits") else []) + [b["end"] for b in fresh]) >= WAIT_IDLE:
        e["idle"] = True
    it["held"] = late or held and not f["draft"]
    it["passed"] = not going and _passed(b for b in builds if b["head"] and not b["running"])
    return e or None


def _passed(builds):
    """Whether the last build of each job passed: the ones before it were tries."""
    last = {}
    for b in builds or []:
        job, _, n = b["url"].rstrip("/").rpartition("/")
        n = int(n) if n.isdigit() else 0
        if n >= last.get(job, (0, ""))[0]:
            last[job] = (n, b["result"])
    return bool(last) and all(r == "SUCCESS" for _, r in last.values())


def calls_you(e, it):
    """Whether an event is worth calling the user for. Commits and builds that did not pass are somebody still
    trying: only listed, until the last build of each job on the newest commit passed, they ask or answer, or a
    day goes by without another. On the user's own PR every finished build is."""
    return any(e.get(k) for k in ("over", "asked", "replies", "moved", "edits", "prs", "due", "idle")) or \
        bool(e.get("builds") and (it.get("passed") or (it.get("pr") or {}).get("own")))


def _event_id(it, e):
    what = json.dumps([e.get(k) for k in ("over", "over_at", "commits", "head", "replies", "reply_at", "asked", "builds")], sort_keys=True)
    more = [e[k] for k in ("moved_at", "edit_at", "prs", "due", "idle") if e.get(k)]       # (left out: older events keep their ids)
    what += json.dumps(more, sort_keys=True) if more else ""
    return "wait:%s:%s:%s" % (it["task"], hashlib.sha1(it["key"].encode()).hexdigest()[:8], hashlib.sha1(what.encode()).hexdigest()[:8])


def _with(seen, e):
    """`seen` (or `said`) with an event's news in it: each kind only as far as the event went."""
    out = dict(seen or {})
    if e.get("over"):
        out["over"] = _num(e, "over_at")
    if e.get("commits"):
        out.update(head=e.get("head"), commits=max(_num(out, "commits"), _num(e, "commits_at")))
    for k, of in (("replies", "reply_at"), ("asked", "asked"), ("moved", "moved_at"), ("edits", "edit_at")):
        if e.get(k):
            out[k] = max(_num(out, k), _num(e, of))
    for k in ("builds", "prs"):
        if e.get(k):
            out[k] = ((out.get(k) or []) + [b["url"] for b in e[k]])[-60:]
    if e.get("due"):
        out["due"] = max(str(out.get("due") or ""), e["due"])
    return out


def _without(e, seen):
    """What of an event is not in `seen` (or `said`) yet, or None."""
    e, seen = dict(e), seen or {}
    if e.get("over") and "over" in seen and _num(e, "over_at") <= _num(seen, "over"):
        e.pop("over")
    if e.get("commits") and e.get("head") == seen.get("head"):
        for k in ("commits", "base", "head", "rewritten", "commits_at"):
            e.pop(k, None)
    if e.get("replies") and _num(e, "reply_at") <= _num(seen, "replies"):
        for k in ("replies", "by", "reply", "reply_at"):
            e.pop(k, None)
    if e.get("asked") and _num(e, "asked") <= _num(seen, "asked"):
        e.pop("asked")
    for k, of in (("moved", ("moved_from", "moved_at")), ("edits", ("edit_at",))):
        if e.get(k) and _num(e, of[-1]) <= _num(seen, k):
            for x in (k, *of):
                e.pop(x, None)
    for k in ("builds", "prs"):
        if e.get(k):
            e[k] = [b for b in e[k] if b["url"] not in (seen.get(k) or [])]
    if e.get("due") and e["due"] <= str(seen.get("due") or ""):
        e.pop("due")
    if not e.get("commits") and not e.get("builds"):
        e.pop("idle", None)
    return e if any(e.get(k) for k in ("over", "commits", "replies", "asked", "builds", "moved", "edits", "prs", "due")) else None


def _told_at(it):
    return max(_num(it.get("seen") or {}, k) for k in ("commits", "replies", "asked", "last"))


def _all_seen(its):
    """What was told of one PR on any of several cards."""
    out = {}
    for x in (it.get("seen") or {} for it in its):
        a, b = sorted((out, x), key=lambda d: _num(d, "commits"))      # (`head` goes with the later)
        out = {**a, **b}
        out.update({k: max(_num(a, k), _num(b, k)) for k in ("replies", "asked", "moved", "edits", "last") if k in out})
        for k in ("builds", "prs"):
            if a.get(k) or b.get(k):
                out[k] = list(dict.fromkeys((a.get(k) or []) + (b.get(k) or [])))[-60:]
    return out


def _put_event(it, new, at):
    """`new` in place of the item's event; one not told yet is remembered."""
    old = it.get("event") or {}
    if old.get("status") == "new":
        it["was"] = ((it.get("was") or []) + [old])[-5:]
    it["event"] = dict(new, id=_event_id(it, new), at=at, status="new")


def _settle_event(it, w, new, looked, now, at):
    """Makes `new` the item's event; with no news, a reminder to ask once its day is here. `looked`: whether
    this look could see it, so that what it doesn't find any more is taken back. One that could not be read, or
    whose news is held back for a moment, is not said to be silent; a reminder already up stays all the same. News
    that is only listed, or that nothing more came, doesn't put the day off."""
    held = it.pop("held", False)
    if looked:
        it.pop("unread", None)
    else:
        it["unread"] = _again(it.get("unread"), now)
    e = it.get("event") or {}
    waiting = e.get("status") == "new"
    if not looked and waiting and not new:
        new = {k: v for k, v in e.items() if k not in ("id", "at", "status")}       # (what was found before stands)
    if not (new and calls_you({k: v for k, v in new.items() if k not in ("idle", "due")}, it)):
        day, t = ask_day(it, w), dt.datetime.fromtimestamp(now)
        up = waiting and day and e.get("due") == day.isoformat()       # (overnight too)
        silent = (new or not held) if looked else _believed(it["unread"], UNREAD_LOOKS, UNREAD_SECONDS)
        if day and t.date() >= day and (up or silent and t.hour >= ASK_HOUR and (t.weekday() < 5 or w["due"] and t.date() == day)):
            new = dict(new or {}, due=day.isoformat())
    if new:
        if e.get("id") != _event_id(it, new):
            _put_event(it, new, at)
    elif waiting and looked:
        it.pop("event")                 # looked at in the meantime, or no longer so


def _owners(cards):
    """The GitHub accounts whose PRs the cards link, the most linked first."""
    n = {}
    for m in cards.values():
        for r in m.get("refs") if isinstance(m.get("refs"), list) else []:
            for u in REF_URL_RE.findall(str(r)):
                g = AUTOCLOSE_GH_PR_RE.match(canonical_url(u))
                if g:
                    o = g.group(1).split("/")[0].lower()
                    n[o] = n.get(o, 0) + 1
    return sorted(n, key=lambda o: (-n[o], o))


def waits_run(now=None, until=None):
    """One look at everything waited for: (errors, number looked at), or None when another run is at it. `until`
    (time.monotonic): nothing is asked for after it."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "waits.lock"), "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return None
        try:
            return _waits_run(now or time.time(), until)
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def _waits_run(now, until=None):
    from .together import all_cards
    cards, st = all_cards(), load_waits()
    want = waits_wanted(cards, st["past"])
    errors, jobs = [], st["jobs"]
    urls = sorted({w["url"] for w in want.values() if w["kind"] == "pr"})
    me, raw = pr_facts(urls, errors, until) if urls else ("", {})
    facts = {u.lower(): digest_pr(p, me) for u, p in raw.items()}
    sites = look_at_sites(want.values(), errors, until)
    issues = sorted({k.rsplit("/", 1)[1].upper() for k, f in sites.items() if "moves" in f and "status" in f})
    owners = _owners(cards)
    prs = prs_naming(issues, owners, errors, until) if issues else {}
    on = lambda w, f: not w["auto"] or not f["own"] and f["verdict"] not in ("", "APPROVED")
    muted = lambda it, f: it.get("muted") and not (f and f["verdict_at"] > _at(it["muted"]))     # (reviewed again: waited for again)
    repo_of = lambda url: AUTOCLOSE_GH_PR_RE.match(url).group(1).lower()
    repos = {repo_of(w["url"]) for k, w in want.items() if w["kind"] == "pr" and w["key"] in facts and facts[w["key"]]["state"] == "OPEN" and on(w, facts[w["key"]])
             and not muted(st["items"].get(k) or {}, facts[w["key"]])}
    if repos:
        look_at_jobs(jobs, repos, errors, now, until)
    stamp, over = _iso(now), []
    with waits_state() as st:
        # The look took a while: what cards say now is what counts.
        cards = all_cards()
        asked, want = want, waits_wanted(cards, st["past"])
        st["jobs"] = jobs if repos else st["jobs"]
        items = st["items"]
        for k, w in want.items():
            if k in items:
                continue
            # Waited for on another card until now (a newer one has the PR too): what is known goes along.
            was = [x for x, it in items.items() if it["key"] == w["key"] and w["url"] and x not in want]
            if was:
                last = max(was, key=lambda x: (_at(items[x].get("gone")) or now, _told_at(items[x])))
                seen = _all_seen([items[x] for x in was])
                items[k] = dict(_moved(items.pop(last), w["task"]), **({"seen": seen} if seen else {}))
        for k, w in want.items():
            f, old = facts.get(w["key"]), items.get(k) or {}
            old.pop("gone", None)
            if k not in asked and w["key"] not in facts and w["url"]:
                continue                # came up in the meantime: the next look has it
            if muted(old, f):
                continue
            old.pop("muted", None)
            if w["auto"] and f:
                if f["own"] or f["state"] == "MERGED":
                    st["past"][w["key"]] = "own" if f["own"] else "merged"      # never asked for again
                if f["own"] or f["state"] == "MERGED" or not on(w, f):
                    items.pop(k, None)
                    continue
            if w["auto"] and not f and not old:
                continue                # not known to be waited for
            it = dict(old, **{x: w[x] for x in ("task", "key", "url", "kind", "name", "what", "auto")})
            it.setdefault("added", stamp)
            it.setdefault("heads", [])
            items[k] = it
            if w["kind"] != "pr":
                s, new = sites.get(w["key"]), None
                if s and s.get("blind") == "missing" and it.get("blind") != "missing":
                    it["missing"] = _again(it.get("missing"), now)      # (a server restarting says so too)
                    s = s if _believed(it["missing"], MISSING_LOOKS, MISSING_SECONDS) else None
                elif s:
                    it.pop("missing", None)
                if s:
                    it["blind"] = s.get("blind") or ""
                if s and not s.get("blind"):
                    if s.get("done") and s["moves"] and s["moves"][-1]["mine"] and s["moves"][-1]["at"] > _at(it["added"]):
                        over.append((w, "you closed it"))
                        continue
                    new = site_news(it, s, prs.get(w["name"].upper(), None if owners else []), _card_text(cards[w["task"]]), now)
                    # Done, and that is no news: before the wait was written, or the user has been there since.
                    it["done"] = _iso(max([s["mine_at"]] + [m["at"] for m in s["moves"]])) if s.get("done") and not (new or {}).get("over") else None
                    it["info"] = {x: s[x] for x in ("status", "title") if s.get(x)}
                _settle_event(it, w, new, bool(s) or not w["url"], now, stamp)
                continue
            if not f:
                _settle_event(it, w, None, False, now, stamp)
                continue
            it.pop("off", None)
            if f["state"] == "OPEN" and not w["auto"] and f["verdict"] == "APPROVED" and f["verdict_at"] > _at(it.get("written") or it["added"]):
                over.append((w, "you approved it"))
                continue
            if f["state"] != "OPEN":
                if f["merged_by_me"]:
                    over.append((w, "you merged it"))
                    continue
                if f["state"] == "CLOSED" and now - f["closed"] < WAIT_CLOSED_GRACE:
                    continue
                if w["auto"]:           # nothing to wait for, unless it is reopened
                    it["off"] = "closed"
                    it.pop("event", None)
                    continue
                new, builds = {"over": "merged" if f["state"] == "MERGED" else "closed", "over_at": f["closed"]}, []
            else:
                if not it["heads"] or it["heads"][-1][0] != f["head"]:
                    it["heads"] = (it["heads"] + [[f["head"], stamp]])[-10:]
                builds = pr_builds(st["jobs"], repo_of(w["url"]), f)
                new = what_is_new(it, f, builds, _card_names(cards[w["task"]]), now)
            it["pr"] = {"author": f["author"], "own": f["own"], "draft": f["draft"], "verdict": f["verdict"],
                        "since": _iso(f["mine_at"]) if f["mine_at"] else None}
            it["run"] = next(({x: b[x] for x in ("name", "url", "result", "running", "head")} | {"at": _iso(b["start"] if b["running"] else b["end"])}
                              for b in reversed(builds)), None)
            _settle_event(it, w, new, True, now, stamp)
        for k in [k for k in items if k not in want]:
            # Not dropped at once: a card being continued is closed a moment before this goes along with it.
            if now - _at(items[k].setdefault("gone", stamp)) > GONE_KEEP:
                del items[k]
        st["at"], st["errors"], st["me"] = stamp, errors, me or st.get("me")
    for w, why in over:
        with contextlib.suppress(SystemExit):       # (the card may be gone)
            _drop_wait_line(find_card(w["task"]), w["key"], f"no longer waits for {w['name']}: {why}")
        with waits_state() as st:
            st["items"].pop(f"{w['task']} {w['key']}", None)
    return errors, len(urls)


# ---------------------------------------------------------------- telling
def _waits_with(cards, pick):
    """The items `pick` takes, that open cards still wait for, with who and what off the card."""
    st, out = load_waits(), []
    some = {k: it for k, it in st["items"].items() if not it.get("muted") and not it.get("off") and pick(it)}
    want = waits_wanted(cards, st["past"]) if some else {}
    return [dict(it, **{x: want[k][x] for x in ("who", "what", "then", "link")}) for k, it in some.items() if k in want]


def waits_events(cards):
    """The news nobody has taken up yet: [the item, with who and what off its card]."""
    return _waits_with(cards, lambda it: (it.get("event") or {}).get("status") == "new")


def waits_unsaid(cards):
    """What the pet has not said yet and is worth saying: the items, each `event` with only that."""
    xs = [dict(it, event=_without(it["event"], it.get("said"))) for it in waits_events(cards)]
    return [it for it in xs if it["event"] and calls_you(it["event"], it)]


def _wait_who(it):
    return it.get("who") or (it.get("pr") or {}).get("author") or ""


def _wait_name(it):
    """What to call it: a page by its title."""
    return (it.get("info") or {}).get("title") or it.get("name") or it.get("what") or ""


def _just_due(e):
    return bool(e.get("due")) and not (e.get("commits") or e.get("builds"))


def _wait_silence(it, zh):
    """Why there is nothing to tell of it but that its day is here."""
    if it.get("blind") or not it.get("url"):
        return "HQ 查不到它的进展" if zh else "HQ can't look it up"
    if _believed(it.get("unread"), UNREAD_LOOKS, UNREAD_SECONDS):
        day = it["unread"]["since"][:10]
        return f"从 {day} 起 HQ 一直没能查到它" if zh else f"HQ could not read it since {day}"
    if it.get("done"):
        return "单子已经是完成状态" if zh else "the issue is Done already"
    if (it.get("pr") or {}).get("draft"):
        return "PR 现在是草稿" if zh else "the PR is a draft now"
    last = _num(it.get("seen") or {}, "last")
    if last:
        day = _iso(last)[:10]
        return f"{day} 之后 HQ 没有看到新的进展" if zh else f"HQ has seen nothing new of it after {day}"
    return "HQ 没有看到进展" if zh else "HQ has seen nothing of it"


def _wait_facts(it, zh):
    """What happened, a short phrase each."""
    e, out = it["event"], []
    if _just_due(e):
        return ["该问一次了" if zh else "time to ask"]
    if e.get("over") and e["over"] != "done":
        return [("已合并" if zh else "was merged") if e["over"] == "merged" else ("没有合并就关闭了" if zh else "was closed unmerged")]
    if e.get("moved"):
        out.append(f"状态从 {e['moved_from']} 变成 {e['moved']}" if zh else f"moved from {e['moved_from']} to {e['moved']}")
    if e.get("prs"):
        n = len(e["prs"])
        out.append(f"{n} 个 PR 的标题里有它" if zh else f"{n} PR{'s name' if n > 1 else ' names'} it")
    if e.get("edits"):
        n = e["edits"]
        out.append(f"页面又改了 {n} 次" if zh else f"the page was edited {n} time{'s' if n > 1 else ''}")
    if e.get("asked"):
        out.append("又请用户 review" if zh else "the user's review was asked for again")
    if e.get("commits"):
        n = e["commits"]
        out.append((f"{n} 个新 commit" + ("（分支改写过）" if e.get("rewritten") else "")) if zh else
                   f"{n} new commit{'s' if n > 1 else ''}" + (" (the branch was rewritten)" if e.get("rewritten") else ""))
    if e.get("replies"):
        n, by = e["replies"], (("、" if zh else ", ").join(e.get("by") or []))
        out.append(f"{by} 回复了 {n} 条" if zh else f"{n} repl{'ies' if n > 1 else 'y'} from {by}")
    if e.get("builds"):
        n, ok = len(e["builds"]), sum(b["result"] == "SUCCESS" for b in e["builds"])
        out.append((f"最新 commit 上跑完 {n} 个构建，" + ("全部通过" if ok == n and n > 1 else "通过" if ok == n else "全部没通过" if not ok and n > 1 else "没通过" if not ok else f"{ok} 个通过")) if zh else
                   f"{n} build{'s' if n > 1 else ''} of the newest commit finished, " + ("all passed" if ok == n and n > 1 else "passed" if ok == n else "none passed" if not ok and n > 1 else "not passed" if not ok else f"{ok} passed"))
        if 0 < ok < n and it.get("passed"):
            out[-1] += "，最后一次通过了" if zh else ", the last one did"
    if e.get("idle"):
        out.append("一天没有再动了" if zh else "nothing more for a day")
    if e.get("due"):
        out.append("到了该问的日子" if zh else "the day to ask is here")
    return out


def waits_say(it, lang="en"):
    """One line for the pet: which task, what moved."""
    zh = lang == "zh"
    if it["event"].get("due"):
        about = " ".join(x for x in (_wait_who(it), it.get("what") or _wait_name(it)) if x)
        return f"{it['task']}：该问一次了：{about}" if zh else f"{it['task']}: time to ask: {about}"
    name = _wait_name(it)
    name = "PR " + name.split("/")[-1] if name.startswith("PR ") else name
    return f"{it['task']}：{name} " + "，".join(_wait_facts(it, zh)) if zh else f"{it['task']}: {name}: " + ", ".join(_wait_facts(it, zh))


def waits_text(it, lang="en"):
    """The message to the session: counts and links only, none of what others wrote there."""
    zh, e = lang == "zh", it["event"]
    who, what, name = _wait_who(it), it.get("what") or ("有更新" if zh else "to bring it up to date"), _wait_name(it)
    waited = (f"{it['task']} 在等" + (f" {who}：{what}" if who else f"：{what}") if zh else f"{it['task']} waits for " + (f"{who}: {what}" if who else what)).rstrip("。.")
    name = "Confluence" if it.get("kind") == "page" else name       # (its title is somebody else's words)
    link = [f"{name} {it['url']}"] if it.get("url") else [it["link"]] if it.get("link") else []
    end = it.get("url") or it["key"]
    if _just_due(e):
        since, why = str(it.get("added") or "")[:10], _wait_silence(it, zh)
        return "\n".join([(f"[HQ 该问一次了] {waited}。从 {since} 起在等，{why}。" if zh else f"[HQ time to ask] {waited}. Since {since}, and {why}.")] + link + [
            "先查一下是不是已经有了结果。还没有，就按 HQ 的草稿格式起草一条简短的消息问对方，由用户来发，不要自己发。" if zh else
            "Look first whether it has come after all. If not, draft a short message asking them, the way HQ's drafts are written: the user sends it, not you.",
            (f"已经等到了就写 `unwait: {end}`；想换个日子再问，就重写那条 `wait:`，日期写成 `~01-09`。不写的话，HQ 过 {ASK_DAYS} 天再提醒。" if zh else
             f"Once it has come, write `unwait: {end}`; to be reminded on another day, write the `wait:` line again with `~01-09`. Otherwise HQ reminds you in {ASK_DAYS} days.")])
    lines = [f"[HQ 等的事有进展] {waited}。" if zh else f"[HQ news on what you wait for] {waited}."] + link
    lines += ["- " + x for x in _wait_facts(it, zh)]
    lines += [f"- PR {p['name']} → {p['base']} {p['url']}" for p in (e.get("prs") or [])[:8]]
    if e.get("commits") and e.get("base"):
        lines.append(("- 改动：" if zh else "- Changes: ") + it["url"].rsplit("/pull/", 1)[0] + f"/compare/{e['base'][:12]}...{e['head'][:12]}")
    if e.get("reply"):
        lines.append(("- 最近一条回复：" if zh else "- Latest reply: ") + e["reply"])
    lines += [f"- {b['name']} {b['result']} {b['url']}" for b in (e.get("builds") or [])[:8]]
    if it.get("then"):
        lines.append(("你要做的：" if zh else "What you were to do: ") + it["then"])
    elif it.get("kind") in ("jira", "page"):
        lines.append("看看等的事是不是到了，卡上哪些事可以接着做；要 review 的新 PR，用 `ref:` 记到卡上。" if zh else
                     "See whether this is what was waited for, and what on the card can go on now; put a new PR to review on the card with `ref:`.")
    elif not e.get("over"):
        lines.append("看看等的事是不是到了：复查新改动有没有解决上次的意见，构建没通过就查原因。" if zh else
                     "See whether this is what was waited for: whether the changes settle the last review's points, and why a build did not pass.")
    if e.get("due"):
        lines.append("今天也是该问的日子：看完还没等到，就按 HQ 的草稿格式起草一条简短的消息问对方，由用户来发，不要自己发。" if zh else
                     "It is the day to ask as well: if it has not come, draft a short message asking them, the way HQ's drafts are written: the user sends it, not you.")
    lines.append("结论写到卡上。要在外面发内容（GitHub、Jira、Confluence）、批准或合并，先问用户。" if zh else
                 "Write what you find on the card. Ask the user before posting (on GitHub, Jira or Confluence), approving or merging anything.")
    if not it["auto"] and not e.get("over"):
        lines.append(f"等到了就写 `unwait: {it['url']}`；还没等到就不用写，HQ 接着看。" if zh else
                     f"Once it is what you waited for, write `unwait: {it['url']}`; if not, write nothing: HQ keeps looking.")
    return "\n".join(lines)


def waits_told(ids, session=None, status="sent"):
    """These were told to a session, or (`dismissed`) the user has seen them: news counts from here. An id
    of news that has grown since counts for what it was then; the rest is still to be told."""
    from .house import house_log
    if not any(i.startswith("wait:") for i in ids):
        return 0
    told = []
    with waits_state() as st:
        for it in st["items"].values():
            e, sent = it.get("event") or {}, dict(status=status, sent=now_iso(), **({"session": session} if session else {}))
            now_ = e.get("id") in ids and e.get("status") == "new"
            for x in ([e] if now_ else []) + [x for x in it.get("was") or [] if x.get("id") in ids]:
                it["seen"] = dict(_with(it.get("seen"), x), last=time.time())
                it["was"] = [y for y in it.get("was") or [] if y is not x]
                if not told or told[-1]["key"] != it["key"] or told[-1]["task"] != it["task"]:
                    told.append(dict(it, event=x))
            if now_:
                e.update(sent)
            elif e.get("status") == "new" and told and told[-1]["key"] == it["key"] and told[-1]["task"] == it["task"]:
                left = _without(e, it["seen"])
                it["event"] = dict(left, id=_event_id(it, left)) if left else dict(e, **sent)
    for it in told:
        if status == "sent":
            house_log("told", task=it["task"], text=_wait_name(it), state="due" if it["event"].get("due") else "news", what="wait")
        if it["event"].get("over"):
            with contextlib.suppress(SystemExit):       # (its card may be gone)
                _drop_wait_line(find_card(it["task"]), it["key"], f"no longer waits for {_wait_name(it)}: {it['event']['over']}")
    return len(told)


def said_now(ids):
    """The pet has shown these to the user: each piece of news once."""
    with waits_state() as st:
        for it in st["items"].values():
            if (it.get("event") or {}).get("id") in ids:
                it["said"] = _with(it.get("said"), it["event"])


def _moved(it, tid):
    """The item as another card's."""
    it = dict(it, task=tid)
    for e in [it["event"]] if it.get("event") else []:
        it["event"] = dict(e, id=_event_id(it, e))
    if it.get("was"):
        it["was"] = [dict(e, id=_event_id(it, e)) for e in it["was"]]
    return it


def carry_waits(old_id, new_id):
    """A task that goes on in another card: what is known of its waits goes along."""
    with waits_state() as st:
        for k, it in list(st["items"].items()):
            if it["task"] == old_id:
                to = f"{new_id} {it['key']}"
                there = st["items"].get(to) or {}
                if not (there.get("seen") or there.get("muted")):       # (a look in between knows less)
                    st["items"][to] = _moved(it, new_id)
                    st["items"][to].pop("gone", None)
                del st["items"][k]


def waits_view(metas):
    """{task: [items]} for the board: what each task waits for from others. Nothing is looked up here."""
    st, out = load_waits(), {}
    for k, w in waits_wanted({m["id"]: m for m in metas if m.get("id")}, st["past"]).items():
        it = st["items"].get(k)
        if (it or {}).get("muted") or (it or {}).get("off") or w["auto"] and not it:
            continue
        it = it or {}
        day = ask_day(dict(it, added=it.get("added") or now_iso()), w)
        x = {"key": w["key"], "kind": "wait", "url": w["link"], "name": (it.get("info") or {}).get("title") or w["name"], "who": _wait_who(dict(it, who=w["who"])), "what": w["what"], "then": w["then"],
             "of": w["kind"], "due": day.isoformat() if day else "",
             "auto": w["auto"], "looks": bool(w["url"]) and not it.get("blind"), "looked": "pr" in it or "info" in it, "state": "open", "explicit": not w["auto"],
             "added": (it.get("pr") or {}).get("since") or it.get("added")}
        x.update({n: it[n] for n in ("run", "pr", "info") if it.get(n)})
        e = it.get("event") or {}
        if e.get("status") == "new":
            full = dict(it, **{n: w[n] for n in ("who", "what", "then", "link")})
            x["event"] = {n: e[n] for n in ("id", "at", "status", "over", "commits", "rewritten", "replies", "by", "reply", "asked", "builds", "moved", "moved_from", "edits", "prs", "due", "idle") if e.get(n)}
            x["event"].update(calls=calls_you(e, it), passed=bool(it.get("passed")))
            if _just_due(e):
                x["event"]["why"] = {l: _wait_silence(full, l == "zh") for l in ("zh", "en")}
            x["msg"] = {l: waits_text(full, l) for l in ("zh", "en")}
        elif e and not e.get("over"):
            x["event"] = {n: e[n] for n in ("at", "status", "sent", "session") if e.get(n)}
        out.setdefault(w["task"], []).append({n: v for n, v in x.items() if v not in (None, "")})
    return out
