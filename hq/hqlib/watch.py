"""`hq watch`: builds, PRs, issues and other tasks a task waits on, and telling its session once one has a result."""
import datetime as dt
from .compat import fcntl
import json
import os
import re
import time

from .core import HQ_BIN, atomic_write, card_lock, die, hq_root, load_json, local_dt, LOCK_DIR, now_iso, OPEN_STATUSES, SITE_SERVICES
from .cards import _set_fields, append_log, card_paths, card_todos, date_todo, find_card, parse_card, todo_fields, waits_for
from .refs import canonical_url, JENKINS_BUILD_RE, JIRA_BROWSE_RE, REF_URL_RE, URL_SPLIT_RE
from .sessions import load_state, session_alive, PET_SESSIONS
from .feeds import site_setting
from .protocol import todo_key
from .house import carry_house, house_events, house_log, house_run, house_text, house_told
from .waits import LOOK_SECONDS, add_wait, carry_waits, drop_wait, reads_as_wait, said_now, waits_run, waits_say, waits_told, waits_unsaid, waits_view
from .together import all_cards, goes_on_as, hand_text, task_result, TASK_ID_RE, todo_waits_on, wait_problem
from .autoclose import (
    AUTOCLOSE_GH_PR_RE, autoclose_apply, autoclose_has_after, autoclose_links, autoclose_lookup, autoclose_closed,
    autoclose_verdict, jenkins_name, on_site, save_autoclose,
)

# What a task watches: the links written on its card (frontmatter `watch`, one "URL ~12h => what to
# do then" each: a session's `watch:` line in its hq-update, or added on the board), and the PRs and
# builds its open todos wait for ("合并 PR #88 后安装"), read as autoclose reads them. Jira issues
# only when written: most todos name one without waiting for it.
#
# secretary/watch.json keeps what is known of each: {"since", "at", "errors", "items": {"T-1 <key>":
# {task, key, kind, url, name, then, explicit, todos, state, why, …, "event"}}}. `todos`: the card's
# open todos that wait for it, {text, owner, created} each. An item's event is what its session is to
# be told: {"state", "why", "at", "todos" ({text, owner, ticked}), "status": new | sent | quiet,
# "session"}.
# `hq watch run` asks GitHub, Jenkins and Jira, and prints whom to tell what; the pet sends it and
# calls `hq watch sent`. Nothing is sent to a session that has ended: the board shows a button.
WATCH_KEEP_DAYS = 3         # how long the board shows a result that was told
WATCH_LATE = 1.5            # × the time the watch gave ("~12h")
WATCH_LATE_EST = 2          # × Jenkins' own estimate, when it gave none
WATCH_LATE_MIN = 1800       # an estimate of a minute says nothing at two
EXPECT_RE = re.compile(r"(?:^|\s)[~～]\s*(\d+(?:\.\d+)?)\s*(?:(m|mins?|minutes?|分钟)|(h|hrs?|hours?|小时)|(d|days?|天))(?=\s|$)", re.I)
CLAIM_SECONDS = 150        # how long one program has to tell what it was given, before another may
FINAL = ("done", "failed", "drop", "none")     # none: the link leads nowhere (404)
# A 404 is believed only when it stays: a build just queued, a server restarting or a login that
# lapsed says it too.
WATCH_GONE_SECONDS = 1800
WATCH_GONE_LOOKS = 3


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
    task = None if urls else TASK_ID_RE.match(head)
    if len(urls) != 1 and not task:
        return "name one link (a GitHub PR, a Jenkins build or a Jira issue) or a task (T-034)"
    if task:
        urls = [task.group(1)]
    c = task.group(1).upper() if task else canonical_url(urls[0])
    parts = URL_SPLIT_RE.match(c)
    rest = parts.group(3) if parts else ""
    m = AUTOCLOSE_GH_PR_RE.match(c)
    beside = head.replace(urls[0], " ")
    e = EXPECT_RE.search(beside)
    if not e and re.search(r"[~～]", beside):
        return "write how long it should take as ~30m, ~12h or ~2d"
    expect = float(e.group(1)) * (60 if e.group(2) else 3600 if e.group(3) else 86400) if e else None
    out = {"url": c, "then": then.strip(), "expect": expect}
    if task:
        return dict(out, kind="task", key=c, name=c)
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
        # The check and the write under watch.json's lock too: two tasks taking on a wait for each
        # other at once would both pass otherwise. (Always a card's lock first, then this one.)
        with watch_state() as st:
            tid = parse_card(card)["id"]
            problem = wait_problem(tid, w["key"]) if w["kind"] == "task" else None
            if problem:
                return problem, False
            # Watched again after its result was told (or it was dropped): from the start.
            st["items"].pop(f"{tid} {w['key']}", None)
            same = lambda x: (lambda p: isinstance(p, dict) and p["key"] == w["key"])(parse_watch(x, sites))
            _set_fields(card, {"watch": [x for x in have if not same(x)] + [line]})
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


def _task_item(tid, cards):
    title, r = (cards.get(tid) or {}).get("title"), task_result(tid, cards)
    return {"kind": "task", "key": tid, "name": tid + (f' "{title}"' if title else ""), "found": r, "on": r.get("on")}


def wanted_items():
    """What every open task watches now: {"T-1 <key>": item}. A link both written and named by todos,
    or by several todos, is one item with all of them in `todos`."""
    sites, remotes, out, cards = watch_sites(), {}, {}, all_cards()
    for tid, meta in cards.items():
        if meta.get("status") not in OPEN_STATUSES:
            continue
        for line in card_watches(meta):
            w = parse_watch(line, sites)
            if isinstance(w, dict):
                if w["kind"] == "task":
                    w.update(_task_item(w["key"], cards))
                out[f"{tid} {w['key']}"] = dict(w, task=tid, explicit=True, todos=[])
        for t in meta["todos"]:
            if t["state"] != "open":
                continue
            text, waits = " ".join(t["text"].split()), todo_waits_on(t)
            # A PR named by one that waits for a task is part of the work after it: watched once that is done.
            for x in [] if any(task_result(on, cards)["outcome"] == "open" for on in waits) else autoclose_links(t["text"], meta, sites, remotes, after=True):
                if x["kind"] == "jira":
                    continue
                w = out.setdefault(f"{tid} {x['key']}", dict(x, task=tid, explicit=False, then=text, todos=[], expect=None))
                if not any(y["text"] == text and y["owner"] == t["owner"] for y in w["todos"]):
                    w["todos"].append({"text": text, "owner": t["owner"], "created": t.get("created")})
            for on in waits:
                if on != tid:
                    w = out.setdefault(f"{tid} {on}", dict(_task_item(on, cards), url=on, then=text, expect=None,
                                                           task=tid, explicit=False, todos=[]))
                    w["todos"].append({"text": text, "owner": t["owner"], "created": t.get("created")})
    return out


def _late(item, now):
    start = _epoch(item.get("started")) or _epoch(item.get("added"))
    if not start or item["state"] in FINAL:
        return False
    ran = now - start
    if item.get("expect"):
        return ran > WATCH_LATE * item["expect"]
    return bool(item.get("est")) and ran > max(WATCH_LATE_EST * item["est"], WATCH_LATE_MIN)


def _gone(old, r, now):
    """A 404 so far: {"since", "n"} while it isn't to be believed yet, else None."""
    if r["outcome"] != "none" or old.get("state") == "none":
        return None
    g = old.get("gone") if isinstance(old.get("gone"), dict) else {}
    g = {"since": g.get("since") or dt.datetime.fromtimestamp(now).astimezone().isoformat(timespec="seconds"), "n": (g.get("n") or 0) + 1}
    return None if g["n"] >= WATCH_GONE_LOOKS and now - _epoch(g["since"]) >= WATCH_GONE_SECONDS else g


def _close_todos(items, results, closed):
    """Ticks the todos that only waited for what just finished, as autoclose does (which the user may
    have off). `closed`: autoclose's record; a todo reopened after a close is left alone."""
    sites, remotes = watch_sites(), {}
    done = {}
    for it in items:
        for t in it["event"]["todos"] if it["state"] in ("done", "drop") else []:
            done.setdefault((it["task"], t["text"]), []).append(t)
    for (tid, text), ts in done.items():
        if f"{tid} {text}" in closed or autoclose_has_after(text):
            continue
        meta = parse_card(find_card(tid))
        state, why = autoclose_verdict(autoclose_links(text, meta, sites, remotes), results)
        if state and autoclose_apply(meta, text, state, why) is not None:
            closed[f"{tid} {text}"] = {"at": dt.datetime.now().isoformat(timespec="seconds"), "state": state, "why": why}
            house_log("tick", task=tid, text=text, owner=ts[0]["owner"], state=state, why=why)
            for t in ts:
                t["ticked"] = True


def _bring_back(tid, text):
    """What an @me todo waited for is done: dated today, it is one to do now on the board."""
    card = find_card(tid)
    with card_lock(card):
        lines = open(card, encoding="utf-8").read().split("\n")
        for pick in card_todos(lines):
            t = todo_fields(pick[2])
            if t["state"] == "open" and t["owner"] == "me" and " ".join(t["text"].split()) == text and waits_for(t):
                date_todo(card, lines, pick, "later", dt.date.today().isoformat())
                break
        else:
            return
    house_log("back", task=tid, text=text)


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
    tasks = {k: w.pop("found") for k, w in want.items() if w["kind"] == "task"}      # read off the cards: nothing to look up
    # A result that can't change isn't asked again.
    known = {k: it["result"] for k, it in before.items() if k in want and isinstance(it.get("result"), dict)}
    ask = {w["key"]: w for k, w in want.items() if k not in known and k not in tasks and not (before.get(k) or {}).get("muted")}
    errors = []
    found = autoclose_lookup(list(ask.values()), errors, checks=True) if ask else {}
    stamp = dt.datetime.fromtimestamp(now).astimezone().isoformat(timespec="seconds")
    fresh, back = [], []
    # What each says now: one not found for the first times is still waited for.
    says = {k: tasks.get(k) or known.get(k) or found.get(w["key"]) for k, w in want.items()}
    gone = {k: _gone(before.get(k) or {}, r, now) for k, r in says.items() if r}
    says.update({k: {"outcome": "open", "why": says[k]["why"]} for k, g in gone.items() if g})
    answer = lambda w: says.get(f"{w['task']} {w['key']}") or {"outcome": "open"}
    links = {}                  # (task, todo): the links it waits for
    for w in want.values():
        for t in w["todos"]:
            links.setdefault((w["task"], t["text"]), []).append(w)
    closed = autoclose_closed()
    with watch_state() as st:
        since = st.setdefault("since", stamp)
        items, looked = st["items"], _epoch(st.get("at"))
        for k, w in want.items():
            old = items.get(k) or {}
            r = says[k]
            it = dict(old, **w)
            it.setdefault("added", stamp)
            if gone.get(k):
                it["gone"] = gone[k]
            elif r:
                it.pop("gone", None)
                it.update(state="running" if r["outcome"] == "open" else r["outcome"], why=r["why"],
                          **{x: r.get(x) for x in ("started", "finished", "est", "checks", "result_name")})
                if r.get("final"):
                    it["result"] = r
            it.setdefault("state", "new")
            items[k] = it
            if it.get("muted"):
                continue
            # A todo naming several waits for all of them, unless one went wrong. (First its tasks, then its PRs.)
            ready = [t for t in w["todos"] if it["state"] != "done" or
                     all(answer(o)["outcome"] != "open" for o in links[(w["task"], t["text"])] if (o["kind"] == "task") == (w["kind"] == "task"))]
            ready = [{"text": t["text"], "owner": t["owner"]} for t in ready]
            if it["state"] == "done":
                back += [(w["task"], t["text"]) for t in ready if t["owner"] == "me" and waits_for(t)]
            e = it.get("event") or {}
            if k in tasks and e.get("state") in FINAL and e["state"] != it["state"] and e.get("status") == "new":
                e = {}                              # reopened, or settled otherwise, before it was told
                it.pop("event")
            if e.get("state") in FINAL and e["state"] == it["state"]:
                if e.get("status") == "new":        # still to be told: with the todos as they are now
                    ticked = [t for t in list(e.get("todos") or []) if t.get("ticked")]
                    e["todos"] = ticked + [t for t in ready if t["text"] not in [x["text"] for x in ticked]]
                continue
            if it["state"] in FINAL:
                if not ready and not w["explicit"]:
                    continue
                # Finished before its todos were written, or before HQ watched anything: no news.
                # (A task may have been closed just before a session, not knowing, wrote that it waits for it.)
                slack = 3600 if w["kind"] == "task" else 0
                stale = (not w["explicit"] and old.get("state") != "running" and
                         _epoch(it.get("finished")) <= max(min(_epoch(t.get("created")) for t in w["todos"]) - slack, _epoch(since)))
                it["event"] = {"state": it["state"], "why": it["why"], "at": stamp, "todos": ready,
                               "status": "quiet" if stale else "new"}
                if not stale:
                    fresh.append(it)
            elif _late(it, now) and not it.get("late") and not gone.get(k):
                it["late"] = True
                it["event"] = {"state": "late", "why": it.get("why") or "", "at": stamp, "status": "new", "todos": ready}
        old_day = now - WATCH_KEEP_DAYS * 86400
        for k in [k for k in items if k not in want]:
            it, e = items[k], items[k].get("event") or {}
            if not e or e.get("state") == "late":
                # `hq autoclose` saw the result first and ticked the todo: news to the session all the same.
                got = [(t, closed.get(f"{it['task']} {t['text']}") or {}) for t in it.get("todos") or []]
                got = [(t, c) for t, c in got if _epoch(c.get("at")) >= looked - 1 and c.get("state") in ("done", "drop")]
                if got and looked and not it.get("muted") and it.get("state") == "running" and _open_task(it["task"]):
                    it.update(state=got[0][1]["state"], why=got[0][1].get("why") or "")
                    e = it["event"] = {"state": it["state"], "why": it["why"], "at": stamp, "status": "new",
                                       "todos": [{"text": t["text"], "owner": t.get("owner"), "ticked": True} for t, _ in got]}
            # Its todo or its line went: whoever took it away knows. A result told stays a while; one
            # whose todo HQ ticked itself is still to be told, while the task is open.
            if not (e.get("status") == "sent" and _epoch(e.get("sent")) > old_day
                    or e.get("status") == "new" and any(t.get("ticked") for t in e.get("todos") or []) and _open_task(it["task"])):
                del items[k]
        # A todo handed over is told to the session that was running then, within the day.
        st["handed"] = [h for h in st.get("handed") or [] if not h.get("sent") and _epoch(h.get("at")) > now - 86400]
        st["at"], st["errors"] = stamp, errors
    ticks = [it for it in fresh if it["event"]["todos"]]
    if ticks:
        had = set(closed)
        results = {want[k]["key"]: r for k, r in says.items() if r}
        _close_todos(ticks, results, closed)
        if set(closed) - had:
            save_autoclose(closed={k: closed[k] for k in set(closed) - had})
            with watch_state() as st:
                for it in ticks:
                    e = (st["items"].get(f"{it['task']} {it['key']}") or {}).get("event") or {}
                    if e.get("at") == it["event"]["at"]:
                        e["todos"] = it["event"]["todos"]
    for tid, text in back:
        _bring_back(tid, text)
    return errors, len(ask)


def _open_task(tid):
    try:
        return parse_card(find_card(tid)).get("status") in OPEN_STATUSES
    except SystemExit:
        return False


# ---------------------------------------------------------------- telling
def watch_text(events, lang="en"):
    """The message to a session: what finished, and what waited for it — whose each todo is said, so
    the user's own isn't taken for the session's to do."""
    zh = lang == "zh"
    lines, said = [], set()
    for it in events:
        e, name = it["event"], it["name"]
        what = {"done": {"pr": ("已合并", "merged"), "jenkins": ("跑完了，通过", "passed"), "jira": ("已完成", "is done"),
                         "task": ("已完成", "is done")}[it["kind"]],
                "failed": ("失败了", "failed"), "drop": ("放弃了，不做了", "was abandoned") if it["kind"] == "task" else ("没有合并就关闭了", "was closed unmerged"),
                "none": ("查不到了：链接不对，或已经被清理", "can't be found: a wrong link, or it was cleaned up"),
                "late": ("还没跑完，已超过预计时间，看看是不是卡住了", "is still going, past the time expected: check whether it is stuck")}[e["state"]]
        if e["state"] == "failed" and it.get("result_name") not in (None, "FAILURE"):
            what = (f"没有通过（{it['result_name']}）", f"did not pass ({it['result_name']})")
        on = it.get("on") or it["key"]
        if it["kind"] == "task":
            if e["state"] == "late":
                what = ("还没完成，已超过预计时间", "isn't done yet, past the time expected")
            elif e["state"] == "none":
                what = ("找不到了：任务卡已经不在", "can't be found: its card is gone")
            if on != it["key"]:
                name += f"（现在是 {on}）" if zh else f" (now {on})"
        s = f"{name} {what[0] if zh else what[1]}{'。' if zh else '.'}"
        if it["kind"] != "task":
            s += f" {it['url']}"
        elif e["state"] != "none":
            s += f"看它的卡：`{HQ_BIN} show {on}`" if zh else f" See its card: `{HQ_BIN} show {on}`"
        if it.get("explicit") and it.get("then"):
            s += (f"\n你要做的：{it['then']}" if zh else f"\nWhat you were to do: {it['then']}")
        for t in e.get("todos") or []:
            if t["text"] in said:
                continue
            said.add(t["text"])
            o = t.get("owner")
            who = (("你的待办", "Your todo") if o == "claude" else
                   ("用户自己的待办，不用你做", "The user's own todo, not yours to do") if o == "me" else
                   (f"{o} 的待办，不用你做", f"{o}'s todo, not yours to do") if o else ("卡上的待办", "A todo on the card"))
            tick = ("（HQ 已经勾掉）" if zh else " (HQ ticked it)") if t.get("ticked") else ""
            s += f"\n{who[0]}：{t['text']}{tick}" if zh else f"\n{who[1]}: {t['text']}{tick}"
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


def session_there(tid):
    """(session, there): as task_session, with one bound in the last two minutes counted as there: it
    is still starting up, and isn't seen running yet."""
    state = load_state()
    sid, live = task_session(tid, state)
    new = next((s for s, d in state.items() if isinstance(d, dict) and d.get("task") == tid and _epoch(d.get("bound_at")) > time.time() - 120
                and not d.get("continued_from")), None)       # (`hq continue` moved it: it runs, or ended long ago)
    return (new, True) if new and not live else (sid, live)


def _outdated(it, cards):
    """A task's result not told yet that no longer holds: reopened since, or done where it was late.
    The next look settles it (`_watch_run`); until then it isn't news."""
    e = it.get("event") or {}
    if it.get("kind") != "task" or e.get("status") != "new":
        return False
    now = task_result(it["key"], cards)["outcome"]
    return now != ("open" if e["state"] == "late" else e["state"])


def _cards_for(st):
    """All cards, when something in watch.json is about a task; reading them for nothing else."""
    return all_cards() if st.get("handed") or any(
        it.get("kind") == "task" and (it.get("event") or {}).get("status") == "new" for it in st["items"].values()) else {}


def to_tell(lang="en", skip=()):
    """What is not told yet, one entry a task: {task, session, live, ids, text}. `skip`: house.HOUSE_PARTS."""
    by, state, st = {}, load_state(), load_watch()
    if "watch" in skip:
        st = {"items": {}}
    cards = _cards_for(st)
    for k, it in st["items"].items():
        if (it.get("event") or {}).get("status") == "new" and not it.get("muted") and not _outdated(it, cards):
            by.setdefault(it["task"], []).append((k, it))
    out = []
    for tid, xs in by.items():
        sid, live = task_session(tid, state)
        # `ids`: with the event's own time, so telling one result can't mark a later one told.
        out.append({"task": tid, "session": sid, "live": live, "ids": [f"{k} {it['event']['at']}" for k, it in xs],
                    "text": watch_text([it for _, it in xs], lang)})
    for h in st.get("handed") or []:
        # To the session that was on the task when it was handed over: a later one read it on the card.
        # A task continued since goes on there, with its session.
        card = goes_on_as(h["task"], cards)
        if h.get("sent") or not card or not any(t["state"] == "open" and t["text"] == h["text"] for t in card["todos"]):
            continue
        sid, live = task_session(card["id"], state)
        if not live or sid != h["session"]:
            continue
        # The user wrote to it in the meantime: that prompt told it of the new todo (not of its background).
        # One that was starting up read both on the card.
        if (h.get("starting") or not h.get("background")) and todo_key({"owner": "claude", "text": h["text"]}) in ((state.get(sid) or {}).get("card_seen") or {}).get("todos", []):
            continue
        t = next((t for t in out if t["session"] == sid), None)
        if not t:
            t = {"task": card["id"], "session": sid, "live": True, "ids": [], "text": ""}
            out.append(t)
        t["ids"].append(_hand_id(h))
        t["text"] += ("\n\n" if t["text"] else "") + hand_text(dict(h, task=card["id"]), lang)
    cards = cards or all_cards()
    # What is waited for from other people, and a card to close, are the user's to pass on, with a button on the
    # board: a session told of each push would review work that is still being tried out.
    for tid, i, text in [(e["task"], e["id"], house_text(e, lang)) for e in house_events(cards, skip) if e["kind"] != "wrap"]:
        sid, live = task_session(tid, state)
        t = next((t for t in out if t["task"] == tid and t["session"] == sid), None)
        if not t:
            t = {"task": tid, "session": sid, "live": live, "ids": [], "text": ""}
            out.append(t)
        t["ids"].append(i)
        t["text"] += ("\n\n" if t["text"] else "") + text
    return out


def to_say(lang="en", skip=()):
    """What the pet shows the user, once each: news on what a task waits for. [{task, text}]. $HQ_WATCH_SAY is
    how many lines it has room for (0: it can't speak now); with more news than that, the last line counts
    the rest. Marked as said here: the program that asks shows it."""
    room = os.environ.get("HQ_WATCH_SAY") or "0"
    room = min(int(room), 3) if room.isdigit() else 0
    new = waits_unsaid(all_cards()) if room and "waits" not in skip else []
    if not new:
        return []
    said_now([it["event"]["id"] for it in new])
    out = [{"task": it["task"], "text": waits_say(it, lang)} for it in (new if len(new) <= room else new[:room - 1])]
    rest = len(new) - len(out)
    if rest:
        more = " more" if out else ""
        out.append({"task": "", "text": f"{'还' if out else ''}有 {rest} 件等的事有进展，在看板上" if lang == "zh" else f"{rest}{more} things you wait for have moved: see the board"})
    return out


def _hand_id(h):
    return f"hand:{h['task']}:{h['n']}:{h['at']}"


def claim(tells):
    """What this program may tell now. Two of them on one HQ (the pet and a build of it being tried)
    look at the same moments: the one that asks first tells, the other gets a turn only if it hasn't.
    The program names itself in $HQ_WATCH_HOST; without it nothing is claimed."""
    me = os.environ.get("HQ_WATCH_HOST")
    if not me or not any(t["live"] for t in tells):
        return tells
    now, out = time.time(), []
    with watch_state() as st:
        had = st.get("claims") if isinstance(st.get("claims"), dict) else {}
        had = {i: c for i, c in had.items() if isinstance(c, dict) and isinstance(c.get("until"), (int, float)) and now < c["until"] <= now + CLAIM_SECONDS}
        for t in tells:
            if t["live"]:
                if any(had[i].get("by") != me for i in t["ids"] if i in had):
                    continue
                for i in t["ids"]:
                    had.setdefault(i, {"by": me, "until": now + CLAIM_SECONDS})
            out.append(t)
        st["claims"] = had
    return out


def mark_told(ids, session=None):
    """The session was told these: a written watch with a final result leaves the card, logged."""
    told, handed = [], house_told(ids, session) + waits_told(ids, session)
    cards = _cards_for(load_watch())
    with watch_state() as st:
        for h in st.get("handed") or []:
            if _hand_id(h) in ids and not h.get("sent"):
                h["sent"] = now_iso()
                handed += 1
        for i in ids:
            k, _, at = i.rpartition(" ")
            it = st["items"].get(k)
            e = (it or {}).get("event") or {}
            if e.get("at") == at and e.get("status") == "new":
                if e["state"] in FINAL and _outdated(it, cards):
                    it.pop("event")                 # reopened as it was being told: still waited for
                    it["state"] = "running"
                    continue
                e.update(status="sent", sent=now_iso(), session=session)
                told.append(it)
    for it in told:
        house_log("told", task=it["task"], text=it["name"], state=it["event"]["state"], what=it["kind"])
        if it.get("explicit") and it["event"]["state"] in FINAL:
            try:
                _drop_line(find_card(it["task"]), it["key"], f"watched {it['name']}: {it['event']['why']} — session told")
            except SystemExit:
                pass            # the card is gone
    return len(told) + handed


def carry_watch(old_id, new_id):
    """A task that goes on in another card: what is known of its links goes along, so a result told
    there isn't told again here, and one still to tell is."""
    with watch_state() as st:
        for k, it in list(st["items"].items()):
            if it["task"] == old_id:
                st["items"].setdefault(f"{new_id} {it['key']}", dict(it, task=new_id))
                del st["items"][k]
    carry_waits(old_id, new_id)
    carry_house(old_id, new_id)


WATCH_SHOW = ("key", "kind", "url", "name", "then", "explicit", "state", "why", "started", "finished", "added",
              "est", "expect", "checks", "late")


def watch_view(metas):
    """{task: [items]} for the board: what each watches, and results told in the last days. Nothing is
    looked up here."""
    st = load_watch()
    out, sites, cards = {}, None, _cards_for(st)
    for it in st["items"].values():
        e = it.get("event") or {}
        if _outdated(it, cards):
            it, e = dict(it, state="running" if e["state"] != "late" else it["state"]), {}
        if it.get("muted") or e.get("status") == "quiet":
            continue
        x = {k: it[k] for k in WATCH_SHOW if it.get(k) is not None}
        if e:
            x["event"] = {k: e[k] for k in ("state", "at", "status", "sent", "session") if e.get(k)}
        if e.get("status") == "new":
            x["event"]["id"] = f"{it['task']} {it['key']} {e['at']}"
            x["msg"] = {l: watch_text([it], l) for l in ("zh", "en")}
        out.setdefault(it["task"], []).append(x)
    for e in house_events({m["id"]: m for m in metas if m.get("id")}):
        out.setdefault(e["task"], []).append({
            "key": e["id"], "kind": e["kind"], "name": e["text"], "day": e.get("day"), "prs": len(e.get("prs") or []), "state": "done",
            "event": {"state": "done", "at": e["at"], "status": "new", "id": e["id"]}, "msg": {l: house_text(e, l) for l in ("zh", "en")}})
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
    for tid, xs in waits_view(metas).items():
        out[tid] = xs + out.get(tid, [])
    return out


def cmd_watch(args):
    a, rest = args.action, args.rest
    if a in ("add", "drop"):
        if len(rest) < 2:
            die(f"hq watch {a} TASK URL" + (" [~12h] [=> what to do then]" if a == "add" else ""))
        card = find_card(rest[0])
        if a == "add":
            text = " ".join(rest[1:])
            problem, added = (add_wait if reads_as_wait(text) else add_watch)(card, text)
            if problem:
                die(problem)
            print("watching" if added else "already watched")
        else:
            # Both: a PR can be waited for until it is merged, and for its author's next step. The board has a
            # button for each: `wait:<key>`, `watch:<link>`.
            text = " ".join(rest[1:])
            only, _, x = text.partition(":")
            text = x if only in ("wait", "watch") else text
            print("not watched any more" if any([only != "wait" and drop_watch(card, text), only != "watch" and drop_wait(card, text)]) else "was not watched")
        return
    if a == "seen":
        print(f"{waits_told(rest, status='dismissed')} seen")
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
    if a in ("run", "pending"):         # pending: what is still to tell, asking nobody
        until = time.monotonic() + LOOK_SECONDS     # (the pet gives this two minutes)
        skip = set((args.skip or "").split(","))
        r = watch_run() if a == "run" and "watch" not in skip else ([], 0)
        if a == "run":
            try:
                house_run(skip)
            except Exception as e:      # a card or state file it can't read: results are told all the same
                (r or ([], 0))[0].append(f"housekeeper: {type(e).__name__}: {e}")
            if "waits" not in skip:
                try:
                    w = waits_run(until=until)
                    r = r and w and (r[0] + w[0], r[1] + w[1]) or r
                except Exception as e:
                    (r or ([], 0))[0].append(f"waits: {type(e).__name__}: {e}")
            if r is not None:       # what it found brings tasks put aside back into Focus
                from .aside import focus_settle
                try:
                    metas = [parse_card(p) for p in card_paths()]
                    focus_settle(metas, watch_view(metas))
                except Exception as e:
                    r[0].append(f"focus: {type(e).__name__}: {e}")
        out = {"busy": r is None, "errors": r[0] if r else [], "asked": r[1] if r else 0, "tell": claim(to_tell(args.lang, skip)),
               "say": [] if r is None else to_say(args.lang, skip)}      # (busy: the program ignores the rest)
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
