"""`hq watch`: builds, PRs and issues a task waits on, and telling its session once one has a result."""
import datetime as dt
from .compat import fcntl
import json
import os
import re
import time

from .core import atomic_write, card_lock, die, hq_root, load_json, local_dt, LOCK_DIR, now_iso, OPEN_STATUSES, SITE_SERVICES
from .cards import _set_fields, append_log, card_paths, find_card, parse_card
from .refs import canonical_url, JENKINS_BUILD_RE, JIRA_BROWSE_RE, REF_URL_RE, URL_SPLIT_RE
from .sessions import load_state, session_alive, PET_SESSIONS
from .feeds import site_setting
from .autoclose import (
    AUTOCLOSE_GH_PR_RE, autoclose_apply, autoclose_has_after, autoclose_links, autoclose_lookup, autoclose_path,
    autoclose_verdict, jenkins_name, on_site,
)

# What a task watches: the links written on its card (frontmatter `watch`, one "URL ~12h => what to
# do then" each: a session's `watch:` line in its hq-update, or added on the board), and the PRs and
# builds its open todos wait for ("合并 PR #88 后安装"), read as autoclose reads them. Jira issues
# only when written: most todos name one without waiting for it.
#
# secretary/watch.json keeps what is known of each: {"since", "at", "errors", "items": {"T-1 <key>":
# {task, key, kind, url, name, then, explicit, state, why, …, "event"}}}. An item's event is what its
# session is to be told: {"state", "why", "at", "status": new | sent | quiet | dismissed, "session"}.
# `hq watch run` asks GitHub, Jenkins and Jira, and prints whom to tell what; the pet sends it and
# calls `hq watch sent`. Nothing is sent to a session that has ended: the board shows a button.
WATCH_KEEP_DAYS = 3         # how long the board shows a result that was told
WATCH_LATE = 1.5            # × the time the watch gave ("~12h")
WATCH_LATE_EST = 2          # × Jenkins' own estimate, when it gave none
WATCH_LATE_MIN = 1800       # an estimate of a minute says nothing at two
EXPECT_RE = re.compile(r"(?:^|\s)[~～]\s*(\d+(?:\.\d+)?)\s*(m|min|h|d|分钟|小时|天)(?=\s|$)", re.I)
EXPECT_UNIT = {"m": 60, "min": 60, "分钟": 60, "h": 3600, "小时": 3600, "d": 86400, "天": 86400}
FINAL = ("done", "failed", "drop")


def watch_path():
    return os.path.join(hq_root(), "secretary", "watch.json")


def load_watch():
    st = load_json(watch_path(), {})
    st = st if isinstance(st, dict) else {}
    items = st.get("items")
    st["items"] = {k: v for k, v in items.items() if isinstance(v, dict) and v.get("task") and v.get("key")} if isinstance(items, dict) else {}
    return st


class watch_state:
    """The state file for one read-change-write, under its lock (the pet, the board and sessions)."""
    def __enter__(self):
        os.makedirs(LOCK_DIR, exist_ok=True)
        self.f = open(os.path.join(LOCK_DIR, "watch-state.lock"), "a")
        fcntl.flock(self.f, fcntl.LOCK_EX)
        self.st = load_watch()
        return self.st

    def __exit__(self, kind, *_):
        try:
            if kind is None:
                os.makedirs(os.path.dirname(watch_path()), exist_ok=True)
                atomic_write(watch_path(), json.dumps(self.st, ensure_ascii=False, indent=1) + "\n")
        finally:
            fcntl.flock(self.f, fcntl.LOCK_UN)
            self.f.close()


def watch_sites():
    return {s: site_setting(s) for s in SITE_SERVICES}


def parse_watch(text, sites=None):
    """A written watch, "URL [~12h] [=> what to do then]", as {"kind", "key", "url", "name", "then",
    "expect" (seconds or None)}; or a string saying what is wrong with it."""
    sites = sites or watch_sites()
    head, _, then = re.sub(r"\s*⇒\s*", " => ", " ".join(str(text).split())).partition("=>")
    urls = REF_URL_RE.findall(head)
    if len(urls) != 1:
        return "name one link: a GitHub PR, a Jenkins build or a Jira issue"
    c = canonical_url(urls[0])
    parts = URL_SPLIT_RE.match(c)
    rest = parts.group(3) if parts else ""
    m = AUTOCLOSE_GH_PR_RE.match(c)
    e = EXPECT_RE.search(head.replace(urls[0], " "))
    out = {"url": c, "then": then.strip(), "expect": float(e.group(1)) * EXPECT_UNIT[e.group(2).lower()] if e else None}
    if m:
        return dict(out, kind="pr", key=c.lower(), name=f"PR {m.group(1)}#{m.group(2)}")
    if JENKINS_BUILD_RE.match(rest) and on_site(c, sites["jenkins"]):
        return dict(out, kind="jenkins", key=c, name=jenkins_name(rest))
    if JIRA_BROWSE_RE.match(rest) and "?" not in c and on_site(c, sites["jira"]):
        key = c.rsplit("/", 1)[1]
        return dict(out, kind="jira", key=key, name=key)
    if "/job/" in rest:
        return ("a Jenkins job, not a build: give the link with the build's number" if on_site(c, sites["jenkins"]) else
                f"not on the Jenkins site HQ knows ({sites['jenkins'] or 'none: set it with hq site jenkins URL'})")
    return "not a GitHub PR, a Jenkins build or a Jira issue"


def card_watches(meta):
    w = meta.get("watch")
    return [str(x) for x in w] if isinstance(w, list) else []


def add_watch(card, text):
    """Puts a watch on the card, over one of the same link. Returns (problem, added)."""
    sites = watch_sites()
    w = parse_watch(text, sites)
    if isinstance(w, str):
        return w, False
    line = " ".join(str(text).split())
    with card_lock(card):
        have = card_watches(parse_card(card))
        if line in have:
            return None, False
        same = lambda x: (lambda p: isinstance(p, dict) and p["key"] == w["key"])(parse_watch(x, sites))
        _set_fields(card, {"watch": [x for x in have if not same(x)] + [line]})
    tid = parse_card(card)["id"]
    with watch_state() as st:
        # Watched again after its result was told (or it was dropped): from the start.
        st["items"].pop(f"{tid} {w['key']}", None)
    return None, True


def _drop_line(card, key, log=None):
    sites = watch_sites()
    with card_lock(card):
        have = card_watches(parse_card(card))
        keep = [x for x in have if (lambda p: not isinstance(p, dict) or p["key"] != key)(parse_watch(x, sites))]
        if len(keep) == len(have):
            return False
        _set_fields(card, {"watch": keep or None})
        if log:
            append_log(card, log, touch=False)
    return True


def drop_watch(card, url):
    """Stops watching a link: off the card, and a todo's own link muted while the todo is open."""
    tid = parse_card(card)["id"]
    w = parse_watch(url)
    key = w["key"] if isinstance(w, dict) else canonical_url(url)
    gone = _drop_line(card, key)
    with watch_state() as st:
        it = st["items"].get(f"{tid} {key}")
        if it:
            it["muted"] = True
            gone = True
    return gone


# ---------------------------------------------------------------- looking
def _epoch(iso):
    try:
        d = local_dt(iso) if iso else None
        return d.timestamp() if d else 0
    except (TypeError, ValueError):
        return 0


def wanted_items():
    """What every open task watches now: {"T-1 <key>": item}, `todo` for one read from a todo."""
    sites, remotes, out = watch_sites(), {}, {}
    for p in card_paths():
        meta = parse_card(p)
        if meta.get("status") not in OPEN_STATUSES:
            continue
        tid = meta["id"]
        for line in card_watches(meta):
            w = parse_watch(line, sites)
            if isinstance(w, dict):
                out[f"{tid} {w['key']}"] = dict(w, task=tid, explicit=True)
        for t in meta["todos"]:
            if t["state"] != "open":
                continue
            text = " ".join(t["text"].split())
            for x in autoclose_links(t["text"], meta, sites, remotes, after=True):
                if x["kind"] == "jira":
                    continue
                k = f"{tid} {x['key']}"
                if k not in out:
                    out[k] = dict(x, task=tid, explicit=False, then=text, todo=text, created=t.get("created"), expect=None)
    return out


def _late(item, now):
    start = _epoch(item.get("started")) or _epoch(item.get("added"))
    if not start or item["state"] in FINAL:
        return False
    ran = now - start
    if item.get("expect"):
        return ran > WATCH_LATE * item["expect"]
    return bool(item.get("est")) and ran > max(WATCH_LATE_EST * item["est"], WATCH_LATE_MIN)


def _close_todos(items, results, closed):
    """Ticks the todos that only waited for what just finished, as autoclose does (which the user may
    have off). `closed`: autoclose's record; a todo reopened after a close is left alone."""
    sites, remotes = watch_sites(), {}
    done = {}
    for it in items:
        if it.get("todo") and it["state"] in ("done", "drop"):
            done.setdefault((it["task"], it["todo"]), []).append(it)
    for (tid, text), its in done.items():
        if f"{tid} {text}" in closed or autoclose_has_after(text):
            continue
        meta = parse_card(find_card(tid))
        state, why = autoclose_verdict(autoclose_links(text, meta, sites, remotes), results)
        if state and autoclose_apply(meta, text, state, why) is not None:
            closed[f"{tid} {text}"] = {"at": dt.datetime.now().isoformat(timespec="seconds"), "state": state, "why": why}
            for it in its:
                it["ticked"] = True


def watch_run(now=None):
    """One look at everything watched. Returns (errors, number looked up), or None when another run
    is at it."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "watch.lock"), "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return None
        try:
            return _watch_run(now or time.time())
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def _watch_run(now):
    want, before = wanted_items(), load_watch()["items"]
    # A result that can't change isn't asked again.
    known = {k: it["result"] for k, it in before.items() if k in want and isinstance(it.get("result"), dict)}
    ask = {w["key"]: w for k, w in want.items() if k not in known and not (before.get(k) or {}).get("muted")}
    errors = []
    found = autoclose_lookup(list(ask.values()), errors, checks=True) if ask else {}
    stamp = dt.datetime.fromtimestamp(now).astimezone().isoformat(timespec="seconds")
    fresh = []
    with watch_state() as st:
        since = st.setdefault("since", stamp)
        items = st["items"]
        for k, w in want.items():
            old = items.get(k) or {}
            r = known.get(k) or found.get(w["key"])
            it = {x: v for x, v in old.items() if x not in ("todo", "created", "ticked")} if w["explicit"] else dict(old)
            it.update(w)
            it.setdefault("added", stamp)
            if r:
                it.update(state="running" if r["outcome"] == "open" else r["outcome"], why=r["why"],
                          **{x: r.get(x) for x in ("started", "finished", "est", "checks", "result_name")})
                if r.get("final"):
                    it["result"] = r
            it.setdefault("state", "new")
            items[k] = it
            if it.get("muted") or (it.get("event") or {}).get("state") in FINAL and it["event"]["state"] == it["state"]:
                continue
            if it["state"] in FINAL:
                # A todo naming several waits for all of them, unless one went wrong.
                if it["state"] == "done" and it.get("todo") and any(
                        o.get("todo") == it["todo"] and o["task"] == it["task"]
                        and ((known.get(j) or found.get(o["key"]) or {"outcome": "open"})["outcome"] == "open")
                        for j, o in want.items() if j != k):
                    continue
                # Finished before its todo was written, or before HQ watched anything: no news.
                stale = (not w["explicit"] and old.get("state") != "running" and
                         _epoch(it.get("finished")) <= max(_epoch(w.get("created")), _epoch(since)))
                it["event"] = {"state": it["state"], "why": it["why"], "at": stamp, "status": "quiet" if stale else "new"}
                if not stale:
                    fresh.append(it)
            elif _late(it, now) and not it.get("late"):
                it["late"] = True
                it["event"] = {"state": "late", "why": it.get("why") or "", "at": stamp, "status": "new"}
        old_day = now - WATCH_KEEP_DAYS * 86400
        for k in [k for k in items if k not in want]:
            it, e = items[k], items[k].get("event") or {}
            # Its todo or its line went: whoever took it away knows. A result told stays a while; one
            # whose todo HQ ticked itself is still to be told, while the task is open.
            if not (e.get("status") == "sent" and _epoch(e.get("sent")) > old_day
                    or e.get("status") == "new" and it.get("ticked") and _open_task(it["task"])):
                del items[k]
        st["at"], st["errors"] = stamp, errors
    ticks = [it for it in fresh if it.get("todo")]
    if ticks:
        ac = load_json(autoclose_path(), {})
        ac = ac if isinstance(ac, dict) else {}
        closed = ac.get("closed") if isinstance(ac.get("closed"), dict) else {}
        n = len(closed)
        results = dict(found, **{want[k]["key"]: r for k, r in known.items()})
        _close_todos(ticks, results, closed)
        if len(closed) != n:
            atomic_write(autoclose_path(), json.dumps(dict(ac, closed=closed), ensure_ascii=False, indent=1) + "\n")
            with watch_state() as st:
                for it in ticks:
                    if it.get("ticked") and f"{it['task']} {it['key']}" in st["items"]:
                        st["items"][f"{it['task']} {it['key']}"]["ticked"] = True
    return errors, len(ask)


def _open_task(tid):
    try:
        return parse_card(find_card(tid)).get("status") in OPEN_STATUSES
    except SystemExit:
        return False


# ---------------------------------------------------------------- telling
def watch_text(events, lang="en"):
    """The message to a session: what finished, and what it was to do then."""
    zh = lang == "zh"
    lines = []
    for it in events:
        e, name = it["event"], it["name"]
        what = {"done": {"pr": ("已合并", "merged"), "jenkins": ("跑完了，通过", "passed"), "jira": ("已完成", "is done")}[it["kind"]],
                "failed": ("失败了", "failed"), "drop": ("没有合并就关闭了", "was closed unmerged"),
                "late": ("还没跑完，已超过预计时间，看看是不是卡住了", "is still going, past the time expected: check whether it is stuck")}[e["state"]]
        if e["state"] == "failed" and it.get("result_name") not in (None, "FAILURE"):
            what = (f"没有通过（{it['result_name']}）", f"did not pass ({it['result_name']})")
        s = f"{name} {what[0] if zh else what[1]}{'。' if zh else '.'} {it['url']}"
        if it.get("then"):
            s += (f"\n你要做的：{it['then']}" if zh else f"\nWhat you were to do: {it['then']}")
        if it.get("ticked"):
            s += "\n（这条待办 HQ 已经勾掉）" if zh else "\n(HQ ticked that todo.)"
        lines.append(s)
    tail = ("如果你已经知道并处理过，简单说一句就行。" if zh else "If you already knew and dealt with it, just say so briefly.")
    return f"[HQ {'盯着的有结果了' if zh else 'watch'}] " + "\n\n".join(lines) + "\n\n" + tail


def task_session(tid, state=None):
    """(session, live): the task's live session last prompted, else the one last on it, else (None,
    False)."""
    state = load_state() if state is None else state
    mine = [(s, d) for s, d in state.items() if isinstance(d, dict) and d.get("task") == tid]
    def at(x):
        p = load_json(os.path.join(PET_SESSIONS, f"{x[0]}.json"), {})
        prompt = _epoch(p.get("lastPromptAt")) if isinstance(p, dict) else 0
        return max(prompt, x[1].get("turn_start") or 0, _epoch(x[1].get("bound_at")))
    mine.sort(key=at, reverse=True)
    live = next((s for s, _ in mine if session_alive(s)), None)
    return (live, True) if live else (mine[0][0] if mine else None, False)


def to_tell(lang="en"):
    """The results not told yet, one entry a task: {task, session, live, keys, text}."""
    by, state = {}, load_state()
    for k, it in load_watch()["items"].items():
        if (it.get("event") or {}).get("status") == "new" and not it.get("muted"):
            by.setdefault(it["task"], []).append((k, it))
    out = []
    for tid, xs in by.items():
        sid, live = task_session(tid, state)
        # `ids`: with the event's own time, so telling one result can't mark a later one told.
        out.append({"task": tid, "session": sid, "live": live, "ids": [f"{k} {it['event']['at']}" for k, it in xs],
                    "text": watch_text([it for _, it in xs], lang)})
    return out


def mark_told(ids, session=None):
    """The session was told these: a written watch with a final result leaves the card, logged."""
    told = []
    with watch_state() as st:
        for i in ids:
            k, _, at = i.rpartition(" ")
            it = st["items"].get(k)
            e = (it or {}).get("event") or {}
            if e.get("at") == at and e.get("status") == "new":
                e.update(status="sent", sent=now_iso(), session=session)
                told.append(it)
    for it in told:
        if it.get("explicit") and it["event"]["state"] in FINAL:
            try:
                _drop_line(find_card(it["task"]), it["key"], f"watched {it['name']}: {it['event']['why']} — session told")
            except SystemExit:
                pass            # the card is gone
    return len(told)


WATCH_SHOW = ("key", "kind", "url", "name", "then", "explicit", "state", "why", "started", "finished", "added",
              "est", "expect", "checks", "late")


def watch_view(metas):
    """{task: [items]} for the board: what each watches, and results told in the last days. Nothing is
    looked up here."""
    st = load_watch()
    out, sites = {}, None
    for it in st["items"].values():
        e = it.get("event") or {}
        if it.get("muted") or e.get("status") == "quiet":
            continue
        x = {k: it[k] for k in WATCH_SHOW if it.get(k) is not None}
        if e:
            x["event"] = {k: e[k] for k in ("state", "at", "status", "sent", "session") if e.get(k)}
        if e.get("status") == "new":
            x["event"]["id"] = f"{it['task']} {it['key']} {e['at']}"
            x["msg"] = {l: watch_text([it], l) for l in ("zh", "en")}
        out.setdefault(it["task"], []).append(x)
    for m in metas:
        lines = card_watches(m)
        if not lines or m.get("status") not in OPEN_STATUSES:
            continue
        sites = sites or watch_sites()
        have = {x["key"] for x in out.get(m["id"], [])}
        for line in lines:          # just added: not looked at yet
            w = parse_watch(line, sites)
            if isinstance(w, dict) and w["key"] not in have:
                out.setdefault(m["id"], []).append({k: v for k, v in dict(w, explicit=True, state="new").items() if v is not None})
    return out


def cmd_watch(args):
    a, rest = args.action, args.rest
    if a in ("add", "drop"):
        if len(rest) < 2:
            die(f"hq watch {a} TASK URL" + (" [~12h] [=> what to do then]" if a == "add" else ""))
        card = find_card(rest[0])
        if a == "add":
            problem, added = add_watch(card, " ".join(rest[1:]))
            if problem:
                die(problem)
            print("watching" if added else "already watched")
        else:
            print("not watched any more" if drop_watch(card, rest[1]) else "was not watched")
        return
    if a in ("sent", "dismiss"):
        if a == "sent":
            print(f"{mark_told(rest, args.session)} marked as told")
            return
        n = 0
        for i in rest:
            k = i.rpartition(" ")[0]
            tid, _, key = k.partition(" ")
            n += bool(key) and drop_watch(find_card(tid), (load_watch()["items"].get(k) or {}).get("url") or key)
        print(f"{n} dismissed")
        return
    if a == "run":
        r = watch_run()
        out = {"busy": r is None, "errors": r[0] if r else [], "asked": r[1] if r else 0, "tell": to_tell(args.lang)}
        if args.json:
            print(json.dumps(out, ensure_ascii=False))
            return
        for t in out["tell"]:
            print(f"{t['task']} → {t['session'] or 'no session'}{'' if t['live'] else ' (ended)'}: {t['text']}")
        for e in out["errors"]:
            print(f"! {e}")
        print(f"{out['asked']} looked up, {len(out['tell'])} to tell")
        return
    st = load_watch()
    if args.json:
        print(json.dumps(st, ensure_ascii=False))
        return
    for it in st["items"].values():
        if not it.get("muted"):
            print(f"{it['task']:<6} {it['state']:<8} {it['name']}" + (f" => {it['then']}" if it.get("then") else ""))
    for e in st.get("errors") or []:
        print(f"! {e}")
