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
from .refs import REF_URL_RE, canonical_url
from .history import history_path
from .feeds import FeedError
from .autoclose import AUTOCLOSE_GH_PR_RE, AUTOCLOSE_REMOTE_RE, jenkins_conf, jenkins_get

# A card's `waits`: "@Name what they are to do <PR link> => what to do then", one each, written by a
# session's `wait:` line or added on the board. An open card whose links hold somebody's PR that the
# user reviewed and has not approved waits for its author without a line ("auto"); a PR on several
# cards is waited for on one.
#
# secretary/waits.json: {"at", "errors", "me", "past": {url: merged | closed | own}, "jobs": {job: …},
# "items": {"T-1 <key>": {task, key, url, auto, added, heads: [[commit, first seen]], seen, said, pr: {…},
# run, "event", "was", "muted", "gone", "off"}}}. What counts as new is measured from the later of what the
# session was last told, the user's own last review or comment, and the commits and builds the card names (a
# session that looked at a commit writes it there). `seen` keeps the first of these for each kind of news by
# itself — {head, commits, replies, asked: times, builds: [url]} — as some is held back while other is told.
# `was`: events replaced before they were told, for a message with one of them that is still on its way.
WAIT_QUIET = 1800           # after the last push before its commits are told: more often follow
WAIT_REPLY_QUIET = 600      # the same for replies, written one after another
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
SAY_LATE = 12 * 3600        # news a session was told while the pet could not speak is still said within
PR_BATCH = 20
JENKINS_TREE = ("builds[number,url,result,building,timestamp,duration,actions[parameters[name,value],"
                "lastBuiltRevision[SHA1,branch[name]],remoteUrls,causes[userId]]]")
PR_FIELDS = """state isDraft headRefName headRefOid closedAt mergedBy{login} author{login}
viewerLatestReview{state submittedAt commit{oid}}
latestOpinionatedReviews(first:50){nodes{author{login} state submittedAt commit{oid}}}
commits(last:50){nodes{commit{oid committedDate parents{totalCount}}}}
comments(last:30){nodes{author{login __typename} createdAt publishedAt url}}
reviews(last:30){nodes{author{login __typename} state submittedAt url body}}
reviewThreads(last:50){nodes{comments(last:5){nodes{author{login __typename} createdAt publishedAt url}}}}
timelineItems(last:10,itemTypes:[REVIEW_REQUESTED_EVENT]){nodes{... on ReviewRequestedEvent{createdAt requestedReviewer{... on User{login}}}}}"""


# ---------------------------------------------------------------- the lines on a card
def _squeeze(text):
    return re.sub(r"\s*⇒\s*", " => ", " ".join(str(text).split()))


def parse_wait(text):
    """"@Name what [link] [=> what to do then]" as {"who", "what", "url", "name", "key", "then"}, or a
    string saying what is wrong with it. `url`: a GitHub PR, the only thing HQ can look at."""
    line = _squeeze(text)
    head, _, then = line.partition("=>")
    urls = REF_URL_RE.findall(head)
    if len(urls) > 1:
        return "one link each: write a line for every thing you wait for"
    c = canonical_url(urls[0]) if urls else ""
    m = AUTOCLOSE_GH_PR_RE.match(c)
    bare = " ".join((head.replace(urls[0], " ") if urls else head).split())
    w = re.match(r"@([^\s:：,，]+)[:：,，]?\s*(.*)$", bare)
    who, what = (w.group(1), w.group(2)) if w else ("", bare)
    what = what.strip(" :：,，")
    if not what and not (who and c):
        return "say who you wait for and what they are to do: `@Name rerun the tests <PR link>`"
    key = c.lower() if m else "text:" + hashlib.sha1((who + "|" + what + "|" + c).encode()).hexdigest()[:10]
    return {"who": who, "what": what, "url": c if m else "", "link": c, "key": key, "then": then.strip(),
            "name": f"PR {m.group(1)}#{m.group(2)}" if m else ""}


def reads_as_wait(text):
    """Whether what was typed on the board is a wait: words around a PR link, or words and no link.
    A bare link, and one with its `~12h`, is something to watch."""
    head = _squeeze(text).partition("=>")[0]
    urls = REF_URL_RE.findall(head)
    words = " ".join((head.replace(urls[0], " ") if urls else head).split())
    if not words or re.search(r"[~～]", words) or re.match(r"T-\d+\b", words, re.I):
        return False
    return not urls or len(urls) == 1 and bool(AUTOCLOSE_GH_PR_RE.match(canonical_url(urls[0])))


def card_waits(meta):
    w = meta.get("waits")
    return [str(x) for x in w] if isinstance(w, list) else []


def _wait_key(line):
    w = parse_wait(line)
    return w["key"] if isinstance(w, dict) else None


def add_wait(card, text):
    """Puts a wait on the card, over one for the same PR. Returns (problem, added)."""
    w = parse_wait(text)
    if isinstance(w, str):
        return w, False
    line = _squeeze(text)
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
            st["items"][k] = dict(it, written=now, task=meta["id"], key=w["key"], url=w["url"], name=w["name"], auto=False)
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
    if not urls and not text.startswith("text:"):
        said = text.partition("=>")[0].strip().lstrip("@").lower()
        near = [x for x in card_waits(meta) if said and said in _squeeze(x).lower()]
        key = _wait_key(near[0]) if len(near) == 1 else _wait_key(text)
    elif urls:
        # (A line's link may be no PR: its key is made of its words.)
        key = next((_wait_key(x) for x in card_waits(meta) if key in [canonical_url(u).lower() for u in REF_URL_RE.findall(x)]), key)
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


def waits_wanted(cards, past=()):
    """What open tasks wait for: {"T-1 <key>": {task, key, url, who, what, then, name, auto}}. Those with
    `auto` still depend on what GitHub says of the PR."""
    out, said, linked = {}, set(), {}
    for tid, m in cards.items():
        if m.get("status") not in OPEN_STATUSES:
            continue
        for line in card_waits(m):
            w = parse_wait(line)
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
        out[f"{tid} {key}"] = {"task": tid, "key": key, "url": url, "link": url, "who": "", "what": "", "then": "",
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
def _card_names(meta):
    """The commits and builds the card and its history name: whoever wrote them has seen them."""
    text = ""
    for p in (meta.get("path"), history_path(meta["path"]) if meta.get("path") else None):
        try:
            text += open(p, encoding="utf-8").read() + "\n" if p else ""
        except OSError:
            pass
    text = re.sub(r"(?m)^waits: .*$", "", text)
    return {x.lower() for x in re.findall(r"(?<![0-9a-zA-Z])[0-9a-f]{7,40}(?![0-9a-zA-Z])", text)}, set(re.findall(r"(?:(?<![\w/])#|/job/[^/\s]+/)(\d+)(?!\d)", text))


def _num(d, k):
    v = d.get(k)
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else 0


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
    since = max(base, _num(seen, "replies"))
    said = [a for a in f["acts"] if a["at"] > since and (f["own"] or not it["auto"] or a["by"] == f["author"])]
    if said and (now - said[-1]["at"] >= WAIT_REPLY_QUIET or asked):
        e.update(replies=len(said), by=sorted({a["by"] for a in said}), reply=said[-1]["url"], reply_at=said[-1]["at"])
    elif said and _num(old, "reply_at") > since:
        e.update({k: old[k] for k in ("replies", "by", "reply", "reply_at") if k in old})
    if asked:
        e["asked"] = f["asked"]
    # Builds of the newest commit, once none of them runs any more. They count from the user's own last
    # word on, not from when the wait was written: its writer may not have known of them.
    told = seen.get("builds") or []
    mine = [b for b in builds if b["head"] and not b["mine"]]
    fresh = [b for b in mine if not b["running"] and b["url"] not in told and str(b["n"]) not in numbers and b["end"] > (f["mine_at"] or added)]
    if any(b["running"] for b in mine) or held and not fresh:
        fresh = [b for b in old.get("builds") or [] if b["url"] not in told and b["url"].rsplit("/", 1)[-1] not in numbers and f["mine_at"] <= _at(old.get("at"))]
    if fresh:
        e["builds"] = [{k: b[k] for k in ("name", "url", "result")} for b in fresh]
    return e or None


def _event_id(it, e):
    what = json.dumps([e.get(k) for k in ("over", "over_at", "commits", "head", "replies", "reply_at", "asked", "builds")], sort_keys=True)
    return "wait:%s:%s:%s" % (it["task"], hashlib.sha1(it["key"].encode()).hexdigest()[:8], hashlib.sha1(what.encode()).hexdigest()[:8])


def _with(seen, e):
    """`seen` (or `said`) with an event's news in it: each kind only as far as the event went."""
    out = dict(seen or {})
    if e.get("over"):
        out["over"] = _num(e, "over_at")
    if e.get("commits"):
        out.update(head=e.get("head"), commits=max(_num(out, "commits"), _num(e, "commits_at")))
    for k, of in (("replies", "reply_at"), ("asked", "asked")):
        if e.get(k):
            out[k] = max(_num(out, k), _num(e, of))
    if e.get("builds"):
        out["builds"] = ((out.get("builds") or []) + [b["url"] for b in e["builds"]])[-60:]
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
    if e.get("builds"):
        e["builds"] = [b for b in e["builds"] if b["url"] not in (seen.get("builds") or [])]
    return e if any(e.get(k) for k in ("over", "commits", "replies", "asked", "builds")) else None


def _told_at(it):
    return max(_num(it.get("seen") or {}, k) for k in ("commits", "replies", "asked"))


def _all_seen(its):
    """What was told of one PR on any of several cards."""
    out = {}
    for x in (it.get("seen") or {} for it in its):
        a, b = sorted((out, x), key=lambda d: _num(d, "commits"))      # (`head` goes with the later)
        out = {**a, **b}
        out.update({k: max(_num(a, k), _num(b, k)) for k in ("replies", "asked") if k in out})
        if a.get("builds") or b.get("builds"):
            out["builds"] = list(dict.fromkeys((a.get("builds") or []) + (b.get("builds") or [])))[-60:]
    return out


def _put_event(it, new, at):
    """`new` in place of the item's event; one not told yet is remembered."""
    old = it.get("event") or {}
    if old.get("status") == "new":
        it["was"] = ((it.get("was") or []) + [old])[-5:]
    it["event"] = dict(new, id=_event_id(it, new), at=at, status="new")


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
    urls = sorted({w["url"] for w in want.values() if w["url"]})
    me, raw = pr_facts(urls, errors, until) if urls else ("", {})
    facts = {u.lower(): digest_pr(p, me) for u, p in raw.items()}
    on = lambda w, f: not w["auto"] or not f["own"] and f["verdict"] not in ("", "APPROVED")
    muted = lambda it, f: it.get("muted") and not (f and f["verdict_at"] > _at(it["muted"]))     # (reviewed again: waited for again)
    repo_of = lambda url: AUTOCLOSE_GH_PR_RE.match(url).group(1).lower()
    repos = {repo_of(w["url"]) for k, w in want.items() if w["key"] in facts and facts[w["key"]]["state"] == "OPEN" and on(w, facts[w["key"]])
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
            if k not in asked and w["key"] not in facts:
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
            it = dict(old, **{x: w[x] for x in ("task", "key", "url", "name", "auto")})
            it.setdefault("added", stamp)
            it.setdefault("heads", [])
            items[k] = it
            if not f:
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
            e = it.get("event") or {}
            if not new:
                if e.get("status") == "new":
                    it.pop("event")         # looked at in the meantime, or no longer so
            elif e.get("id") != _event_id(it, new):
                _put_event(it, new, stamp)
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
    return [dict(it, **{x: want[k][x] for x in ("who", "what", "then")}) for k, it in some.items() if k in want]


def waits_events(cards):
    """What is still to be told: [the item, with who and what off its card]."""
    return _waits_with(cards, lambda it: (it.get("event") or {}).get("status") == "new")


def waits_unsaid(cards, now=None):
    """What the pet has not said yet: the items, each `event` with only that. Also what a session was told
    while the pet could not speak, if the user has not been at the PR since."""
    now = now or time.time()

    def pick(it):
        e = it.get("event") or {}
        late = e.get("status") == "sent" and now - _at(e.get("sent")) < SAY_LATE and _at((it.get("pr") or {}).get("since")) <= _at(e.get("at"))
        return (e.get("status") == "new" or late) and _without(e, it.get("said"))
    return [dict(it, event=_without(it["event"], it.get("said"))) for it in _waits_with(cards, pick)]


def _wait_who(it):
    return it.get("who") or (it.get("pr") or {}).get("author") or ""


def _wait_facts(it, zh):
    """What happened, a short phrase each."""
    e, out = it["event"], []
    if e.get("over"):
        return [("已合并" if zh else "was merged") if e["over"] == "merged" else ("没有合并就关闭了" if zh else "was closed unmerged")]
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
    return out


def waits_say(it, lang="en"):
    """One line for the pet: which task, what moved."""
    zh = lang == "zh"
    name = "PR " + it["name"].split("/")[-1]
    return f"{it['task']}：{name} " + "，".join(_wait_facts(it, zh)) if zh else f"{it['task']}: {name}: " + ", ".join(_wait_facts(it, zh))


def waits_text(it, lang="en"):
    """The message to the session: counts and links only, none of what others wrote there."""
    zh, e = lang == "zh", it["event"]
    who, what = _wait_who(it), it.get("what") or ("更新这个 PR" if zh else "to update this PR")
    lines = [(f"[HQ 等的事有进展] {it['task']} 在等 {who}：{what}。" if zh else f"[HQ news on what you wait for] {it['task']} waits for {who}: {what}."),
             f"{it['name']} {it['url']}"]
    lines += ["- " + x for x in _wait_facts(it, zh)]
    if e.get("commits") and e.get("base"):
        lines.append(("- 改动：" if zh else "- Changes: ") + it["url"].rsplit("/pull/", 1)[0] + f"/compare/{e['base'][:12]}...{e['head'][:12]}")
    if e.get("reply"):
        lines.append(("- 最近一条回复：" if zh else "- Latest reply: ") + e["reply"])
    lines += [f"- {b['name']} {b['result']} {b['url']}" for b in (e.get("builds") or [])[:8]]
    if it.get("then"):
        lines.append(("你要做的：" if zh else "What you were to do: ") + it["then"])
    elif not e.get("over"):
        lines.append("看看等的事是不是到了：复查新改动有没有解决上次的意见，构建没通过就查原因。" if zh else
                     "See whether this is what was waited for: whether the changes settle the last review's points, and why a build did not pass.")
    lines.append("结论写到卡上。要在 GitHub 上发内容、批准或合并，先问用户。" if zh else
                 "Write what you find on the card. Ask the user before posting, approving or merging anything on GitHub.")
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
                it["seen"] = _with(it.get("seen"), x)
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
            house_log("told", task=it["task"], text=it["name"], state="news", what="wait")
        if it["event"].get("over"):
            with contextlib.suppress(SystemExit):       # (its card may be gone)
                _drop_wait_line(find_card(it["task"]), it["key"], f"no longer waits for {it['name']}: {it['event']['over']}")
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
        x = {"key": w["key"], "kind": "wait", "url": w["link"], "name": w["name"], "who": _wait_who(dict(it, who=w["who"])), "what": w["what"], "then": w["then"],
             "auto": w["auto"], "looks": bool(w["url"]), "looked": "pr" in it, "state": "open", "explicit": not w["auto"],
             "added": (it.get("pr") or {}).get("since") or it.get("added")}
        x.update({n: it[n] for n in ("run", "pr") if it.get(n)})
        e = it.get("event") or {}
        if e.get("status") == "new":
            full = dict(it, **{n: w[n] for n in ("who", "what", "then")})
            x["event"] = {n: e[n] for n in ("id", "at", "status", "over", "commits", "rewritten", "replies", "by", "reply", "asked", "builds") if e.get(n)}
            x["msg"] = {l: waits_text(full, l) for l in ("zh", "en")}
        elif e and not e.get("over"):
            x["event"] = {n: e[n] for n in ("at", "status", "sent", "session") if e.get(n)}
        out.setdefault(w["task"], []).append({n: v for n, v in x.items() if v not in (None, "")})
    return out
