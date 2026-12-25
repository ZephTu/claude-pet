"""The housekeeper: what HQ does by rule, with no model — dated todos brought up on their day, a next
step that waits on you when nothing on the card does, tidying — and one record of all of it."""
import contextlib
import datetime as dt
from .compat import fcntl
import getpass
import hashlib
import json
import os
import re

from .core import HOME_DIR, LOCK_DIR, OPEN_STATUSES, atomic_write, card_lock, clip, die, hq_root, load_json, local_dt, now_iso
from .cards import _mark_todo, add_todo, card_todos, find_card, parse_card

# secretary/house.json: {"wakes": {id: told}, "next": {T-n: told}, "tidied": day, "kept": [sessions whose
# unbinding was undone], "n", "log": [newest last]}.
# `hq watch run` calls house_run and passes what is to be told on to sessions with its own results;
# `hq watch sent` comes back here (house_told). Each part can be left out: `--skip waits,wake,stale,tidy`.
HOUSE_PARTS = ("watch", "waits", "wake", "stale", "tidy")
WAKE_HOUR = 8               # not before this on the day itself
WAKE_DAYS = 7               # a day longer past than this isn't brought up any more, only listed
WAKE_KEEP_DAYS = 60         # how long what was told is remembered once its todo is gone
NEXT_SECONDS = 86400        # how long a next step may wait on the user with nothing open on them
TIDY_QUIET_DAYS = 7         # a finished task's session is unbound once it has been quiet this long
HOUSE_LOG = 100

# ---------------------------------------------------------------- the day a todo is for
_DAY = r"(?:(20\d\d)[-/.年])?(\d{1,2})([-/.月])(\d{1,2})日?(?![\d/.-]*\d)(?!\s*(?:%|个(?![人别性体])|台(?![账湾式词])|条(?![件款目例])|次(?![要日数级新])|份(?!额)|位(?![置于图])|张(?!贴)|轮(?![换询播流值岗])|天(?![猫气线数然])|小时|分钟|秒(?![杀级开])|倍(?![数率])|种(?![子类草])|页(?![面头脚签])|人(?![工员力事])|项(?!目)|行(?![动情业政程测])|x\b|(?:mins?|hours?|days?|weeks?|runs|prs|tests|nodes|cases)\b))"
_BEFORE = r"(?:之前|以前|(?<![提当目向先此从眼跟面空生])前)(?![缀端台后往面提的期任者几])(?!\s*(?:[一两二三四五六七]|\d+)\s*(?:天|日|个?星期|周)的)"
_COUNT = {"一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "a": 1, "one": 1, "two": 2, "three": 3}
OPENS_RE = re.compile(r"^(?:[（(][^）)]{1,12}[）)]\s*)?(?:(约|大约|大概|等到|到|around|about|on|from|after|by|before)\s*)?" + _DAY + r"(.*)$", re.I | re.S)
ENDS_RE = re.compile(r"(?:[（(]\s*" + _DAY + r"\s*" + _BEFORE + r"\s*[）)]|\b(?:by|before|due)\s+" + _DAY + r"\s*\)?)[。.]?\s*$", re.I)
AHEAD_RE = re.compile(r"^\s*[^\s，,。；;:：]{0,8}?\s*" + _BEFORE + r"\s*(?:([一两二三四五六七]|\d{1,2})\s*(天|日|个?星期|周))?")
AHEAD_EN_RE = re.compile(r"^(a|one|two|three|\d{1,2})\s+(day|week)s?\s+before\s+" + _DAY, re.I)


def _date(year, month, day, base):
    """The date written; one without a year is the first from a month before `base` on."""
    for y in [int(year)] if year else [base.year - 1, base.year, base.year + 1]:
        try:
            d = dt.date(y, int(month), int(day))
        except ValueError:
            continue
        if year or d >= base - dt.timedelta(days=30):
            return d
    return None


def _written(year, month, sep, day, after, base):
    """The date of a `_DAY` match, or None for a number that only looks like one ("3/5 of them")."""
    if not year:
        if sep == "." or sep == "-" and len(day) < 2:
            return None
        if sep == "/" and not (len(month) == 2 and len(day) == 2) and \
                not re.match(r"\s*(?:上午|下午|早|晚|" + _BEFORE + r"|之?后|会|周|[，,:：]|[^\s，,。；;:：]{1,8}?" + _BEFORE + ")", after):
            return None
    return _date(year, month, day, base)


def text_day(text, created=None):
    """The day a todo's own words set for it: one it opens with ("12-28 …", "01-05 前 …", "1/8 会议前一周
    …") or ends with as a limit ("… （01-05 前）"); None without one. "Before" a day is the day before
    it. A date anywhere else is only spoken of, and so is one the todo was written on or after."""
    wrote = local_dt(created) if created else None
    base = wrote.date() if wrote else dt.date.today()
    text = " ".join(str(text or "").split())
    m = AHEAD_EN_RE.match(text)
    if m:
        d, back = _written(*m.groups()[2:6], text[m.end():], base), _COUNT.get(m.group(1).lower()) or int(m.group(1))
        back *= 7 if m.group(2).lower() == "week" else 1
    else:
        m, back = OPENS_RE.match(text), 0
        d = _written(*m.groups()[1:6], base) if m else None
        if d:
            a = AHEAD_RE.match(m.group(6))
            if a:
                n = a.group(1)
                back = ((_COUNT.get(n) or int(n)) if n else 1) * (7 if a.group(2) and a.group(2)[-1] in "周期" else 1)
            elif (m.group(1) or "").lower() in ("by", "before"):
                back = 1
        else:
            m = ENDS_RE.search(text)
            if m:
                g = m.groups()
                d, back = _written(*(g[0:4] if g[1] else g[4:8]), "前", base), 1
    if not d or d <= base and wrote:
        return None
    day = d - dt.timedelta(days=back)
    return max(day, min(base + dt.timedelta(days=1), d)) if wrote else day


def real_day(text):
    try:
        return dt.date.fromisoformat(str(text or ""))
    except ValueError:          # 2026-02-30, typed by hand
        return None


def dated_todos(cards):
    """Claude's open todos with a day, on open tasks: {id: {"task", "day", "texts"}}. Those written
    together for one day are one. Named by when it was written, which rewording keeps; for one typed
    onto the card, when HQ first saw it."""
    from .board import stamp_todos
    stamp_todos(list(cards.values()))
    out = {}
    for tid, m in cards.items():
        if m.get("status") not in OPEN_STATUSES:
            continue
        for t in m["todos"]:
            if t["state"] != "open" or t["owner"] != "claude":
                continue
            day = real_day(t.get("later")) or real_day(t.get("due")) or text_day(t["text"], t.get("created"))
            if day:
                e = out.setdefault(f"day:{tid}:{day}:{t.get('created') or '-'}", {"task": tid, "day": str(day), "texts": []})
                e["texts"].append(" ".join(t["text"].split()))
    return out


# ---------------------------------------------------------------- a next step that waits on you
def _user_words():
    try:
        me = getpass.getuser()
    except Exception:           # no such user in this environment
        me = ""
    return (r"用户(?!指南|手册|界面|反馈|文档|权限|体验|管理|中心|故事|画像|旅程|行为|调研|访谈|研究|流程|场景|模块|信息|资料|注册|增长|名|数|表|端|态|量|组|群|侧|页|列表|登录)|你(?!们)"
            r"|the user\b(?!'s\b|[ -](?:guide|manual|interface|ui|stor|docs?\b|documentation|experience|flow|list|table|model|menu|settings|data|profile|page|agent|account|management|research|test))|you\b" + (rf"|{re.escape(me)}(?![a-z0-9])" if len(me) > 2 else ""))


def next_on_user(text):
    """The clause of a card's next step that waits on the user, or ""."""
    first = re.split(r"[。；;\n]", str(text or "").strip())[0].strip()
    return first if re.match(r"(?:先?等待?|待|需要|请|wait(?:ing|s)? (?:for|on)|once|after|needs?)?\s*(?:" + _user_words() + ")", first, re.I) else ""


def _next_hash(text):
    return hashlib.sha1(text.encode()).hexdigest()[:8]


def next_waits(cards):
    """{T-n: {"text", "hash"}}: open tasks whose next step waits on the user, with no ask, todo or
    watched link of theirs left to say what for."""
    from .asks import on_user
    from .waits import load_waits
    from .watch import FINAL, load_watch
    # Links that todos name are watched without being written on the card.
    waiting = {it.get("task") for it in load_watch()["items"].values() if not it.get("muted") and it.get("state") not in FINAL}
    waiting |= {it["task"] for it in load_waits()["items"].values() if not (it.get("muted") or it.get("gone") or it.get("off"))}
    out = {}
    for tid, m in cards.items():
        if m.get("status") not in OPEN_STATUSES or m.get("watch") or m.get("waits") or m.get("intake") or tid in waiting:
            continue
        text = next_on_user(m.get("next"))
        if text and not on_user(m):
            out[tid] = {"text": text, "hash": _next_hash(text)}
    return out


# ---------------------------------------------------------------- the state
def house_path():
    return os.path.join(hq_root(), "secretary", "house.json")


def load_house():
    st = load_json(house_path(), {})
    st = st if isinstance(st, dict) else {}
    for k, t in (("wakes", dict), ("next", dict), ("log", list), ("kept", list)):
        if not isinstance(st.get(k), t):
            st[k] = t()
    st["wakes"] = {i: x for i, x in st["wakes"].items() if isinstance(x, dict) and isinstance(x.get("at"), str)}
    st["next"] = {i: x for i, x in st["next"].items() if isinstance(x, dict) and isinstance(x.get("hash"), str)
                  and (not x.get("status") or isinstance(x.get("at"), str))}
    st["log"] = [x for x in st["log"] if isinstance(x, dict) and isinstance(x.get("kind"), str) and isinstance(x.get("id"), str)]
    st["kept"] = [x for x in st["kept"] if isinstance(x, str)]
    st["n"] = st["n"] if isinstance(st.get("n"), int) else len(st["log"])
    return st


@contextlib.contextmanager
def house_state():
    """The state for one read-change-write, under its lock: always the last lock taken."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "house-state.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            st = load_house()
            was = json.dumps(st, ensure_ascii=False, indent=1)
            yield st
            text = json.dumps(st, ensure_ascii=False, indent=1)
            if text != was:         # (a write makes every open board read again)
                os.makedirs(os.path.dirname(house_path()), exist_ok=True)
                atomic_write(house_path(), text + "\n")
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def house_log(kind, **data):
    """One line of the record. Kinds: tick (a todo closed), back (an @me todo that can be done now),
    told, wake, next, tidy. The board words them (helpers.js), so only what happened is kept."""
    with house_state() as st:
        _log(st, kind, data)


def _log(st, kind, data):
    st["n"] += 1
    st["log"] = (st["log"] + [dict({"id": f"h{st['n']}", "at": now_iso(), "kind": kind}, **data)])[-HOUSE_LOG:]


# ---------------------------------------------------------------- a look
def house_run(skip=(), now=None):
    """Finds what is due. Tells nobody: house_events says what is to be told."""
    from .together import all_cards
    now = (now or dt.datetime.now()).astimezone()
    today, stamp = now.date().isoformat(), now.isoformat(timespec="seconds")
    cards = all_cards()
    days = {} if "wake" in skip else dated_todos(cards)
    waits = {} if "stale" in skip else next_waits(cards)
    tidy = False
    with house_state() as st:
        if "wake" not in skip:
            # What was told or turned down is remembered while its day is near: a task closed and
            # reopened, or a todo ticked and opened again, doesn't bring it up twice.
            near = (now.date() - dt.timedelta(days=WAKE_KEEP_DAYS)).isoformat()
            st["wakes"] = {i: x for i, x in st["wakes"].items() if i in days or x.get("status") != "new" and (i.split(":") + ["", "", ""])[2] >= near}
            for i, d in days.items():
                late = (now.date() - dt.date.fromisoformat(d["day"])).days
                if i not in st["wakes"] and 0 <= late <= WAKE_DAYS and (late or now.hour >= WAKE_HOUR):
                    st["wakes"][i] = {"at": stamp, "status": "new"}
        if "stale" not in skip:
            st["next"] = {t: x for t, x in st["next"].items() if t in waits and x["hash"] == waits[t]["hash"]
                          or x.get("status") in ("sent", "dismissed") and t in cards and x["hash"] == _next_hash(next_on_user(cards[t].get("next")))}
            for t, w in waits.items():
                x = st["next"].setdefault(t, {"hash": w["hash"], "since": stamp})
                since = local_dt(x.get("since"))
                if not x.get("status") and since and (now - since).total_seconds() >= NEXT_SECONDS:
                    x.update(status="new", at=stamp)
        if "tidy" not in skip and st.get("tidied") != today and now.hour >= WAKE_HOUR:
            st["tidied"], tidy = today, True
    if tidy:
        from .doctor import doctor_fix
        gone = {}
        did = doctor_fix(TIDY_QUIET_DAYS, gone, set(load_house()["kept"]))
        if did:
            house_log("tidy", n=len(gone), did=did, sessions=gone)


def house_events(cards, skip=()):
    """What is still to be told, as the cards are now: [{"id", "kind": day | next, "task", "at", "text", …}]."""
    st, out = load_house(), []
    if "wake" not in skip and any(x.get("status") == "new" for x in st["wakes"].values()):
        days = dated_todos(cards)
        out += [dict(days[i], id=i, kind="day", at=x["at"], text="；".join(days[i]["texts"]))
                for i, x in st["wakes"].items() if x.get("status") == "new" and i in days]
    if "stale" not in skip and any(x.get("status") == "new" for x in st["next"].values()):
        waits = next_waits(cards)
        out += [{"id": f"next:{t}:{x['hash']}", "kind": "next", "task": t, "at": x["at"], "text": waits[t]["text"]}
                for t, x in st["next"].items() if x.get("status") == "new" and t in waits and waits[t]["hash"] == x["hash"]]
    return out


def house_text(e, lang="en"):
    zh = lang == "zh"
    if e["kind"] == "day":
        late = e["day"] < dt.date.today().isoformat()
        todos = "\n".join(f"- {t}" for t in e["texts"])
        return (f"[HQ 到日子了] {e['task']} 有定在 {e['day']} 的待办{'，已经过了' if late else ''}：\n{todos}\n现在去做。"
                "还不能做的，用 `change:` 改写它，让它以新的日期开头（`01-09 …`），HQ 到那天再提。" if zh else
                f"[HQ due] {e['task']} has work set for {e['day']}{', which has passed' if late else ''}:\n{todos}\nDo it now. "
                "What can't be done yet: reword it with `change:` to open with its new day (`01-09 …`); HQ brings it up again then.")
    return (f"[HQ 卡片可能过期] {e['task']} 的“下一步”写着：{e['text']}。但卡上没有等用户回答的提问，也没有用户的待办。"
            "用户已经做完了，就把 `next:` 改成现在真正的下一步；还没做，就补一条 `@me` 待办；看不出来就问用户一句。" if zh else
            f"[HQ card out of date?] {e['task']}'s next step says: {e['text']}. But no question or todo of the user's is open on the card. "
            "If they have done it, rewrite `next:` to what really comes next; if not, add it as an `@me` todo; if you can't tell, ask them.")


def house_dismiss(ids):
    """The user wants to hear no more of these, come up yet or not."""
    from .together import all_cards
    cards, n = all_cards(), 0
    days, waits = dated_todos(cards), next_waits(cards)
    with house_state() as st:
        for i in ids:
            tid = (i.split(":") + [""])[1]
            if i in days:
                x = st["wakes"].setdefault(i, {"at": now_iso()})
            elif tid in waits and i == f"next:{tid}:{waits[tid]['hash']}":
                x = st["next"].setdefault(tid, {"hash": waits[tid]["hash"], "since": now_iso()})
                x.setdefault("at", now_iso())
            else:
                continue
            x.update(status="dismissed", sent=now_iso())
            n += 1
    return n


def carry_house(old_id, new_id):
    """A task that goes on in another card: what was told of it there isn't told again here."""
    path = os.path.join(HOME_DIR, "state", "todo-seen.json")
    seen = load_json(path, {})
    if isinstance(seen, dict) and any(k.startswith(old_id + "|") for k in seen):
        for k in [k for k in seen if k.startswith(old_id + "|")]:
            seen.setdefault(new_id + k[len(old_id):], seen[k])
        atomic_write(path, json.dumps(seen, ensure_ascii=False))
    with house_state() as st:
        for i in [i for i in st["wakes"] if i.startswith(f"day:{old_id}:")]:
            st["wakes"].setdefault(f"day:{new_id}:" + i.split(":", 2)[2], st["wakes"].pop(i))
        if old_id in st["next"]:
            st["next"].setdefault(new_id, st["next"].pop(old_id))


def house_told(ids, session=None):
    """These were told to a session."""
    from .together import all_cards
    if not any(i.startswith(("day:", "next:")) for i in ids):
        return 0
    es = [e for e in house_events(all_cards()) if e["id"] in ids]
    with house_state() as st:
        for e in es:
            x = st["wakes"].get(e["id"]) if e["kind"] == "day" else st["next"].get(e["task"])
            if x and x.get("status") == "new":
                x.update(status="sent", sent=now_iso(), session=session)
                _log(st, "wake" if e["kind"] == "day" else "next", {"task": e["task"], "text": clip(e["text"], 200), **({"day": e["day"]} if e["kind"] == "day" else {})})
    return len(es)


# ---------------------------------------------------------------- taking one back
def house_undo(i):
    e = next((x for x in load_house()["log"] if x.get("id") == i), None)
    if not e or e.get("undone") or e["kind"] not in ("tick", "tidy") or e["kind"] == "tidy" and not e.get("sessions"):
        die(f"nothing to undo: {i}")
    if e["kind"] == "tick":
        from .asks import await_answer
        card = find_card(e["task"])
        try:
            old = open(os.path.join(os.path.dirname(card), "HISTORY.md"), encoding="utf-8").read().split("\n")
        except OSError:
            old = []
        if parse_card(card).get("status") not in OPEN_STATUSES:
            die(f"{e['task']} is closed: reopen it first")
        with card_lock(card):
            lines = open(card, encoding="utf-8").read().split("\n")
            same = [x for x in card_todos(lines) if x[3] == e["text"]]
            shut = [x for x in same if x[2].group(2) != " "]
            if shut:
                _mark_todo(card, lines, shut[-1], "open", "undo")
            elif same or not any(re.match(r"\s*- \[[xX-]\] ", x) and e["text"] in " ".join(x.split()) for x in old):
                die("the todo has changed since: it is open already, or was reworded")
            else:               # moved to HISTORY.md with the older closed ones
                add_todo(card, (f"@{e['owner']} " if e.get("owner") else "") + e["text"])
        if e.get("owner") == "me":
            await_answer(card, "undo")
    else:
        from .sessions import load_state, save_state, state_lock
        with state_lock():
            state = load_state()
            for sid, b in e["sessions"].items():
                state.setdefault(sid, b)
            save_state(state)
    with house_state() as st:
        if e["kind"] == "tidy":     # tomorrow's tidying leaves these alone
            st["kept"] = sorted(set(st["kept"]) | set(e["sessions"]))
        for x in st["log"]:
            if x.get("id") == i:
                x["undone"] = now_iso()


def house_view():
    """The board's Helpers page: what comes up when, next steps that look out of date, the record."""
    from .together import all_cards
    cards, st = all_cards(), load_house()
    today, title = dt.date.today(), lambda t: (cards.get(t) or {}).get("title") or ""
    soon = []
    for i, d in sorted(dated_todos(cards).items(), key=lambda x: x[1]["day"]):
        s = (st["wakes"].get(i) or {}).get("status") or ("past" if (today - dt.date.fromisoformat(d["day"])).days > WAKE_DAYS else "")
        soon.append({"id": i, "task": d["task"], "title": title(d["task"]), "day": d["day"], "texts": d["texts"], "status": s})
    waits = next_waits(cards)
    nexts = [{"id": f"next:{t}:{x['hash']}", "task": t, "title": title(t), "text": waits[t]["text"], "status": x["status"]}
             for t, x in st["next"].items() if x.get("status") in ("new", "sent") and t in waits and waits[t]["hash"] == x["hash"]]
    log = [dict({k: v for k, v in x.items() if k != "sessions"}, undo=not x.get("undone") and (x["kind"] == "tick" or bool(x.get("sessions"))))
           for x in reversed(st["log"])]
    return {"soon": soon, "next": nexts, "log": log}


def cmd_house(args):
    a, rest = args.action, args.rest
    if a == "undo":
        if len(rest) != 1:
            die("hq house undo ID")
        house_undo(rest[0])
        print("undone")
    elif a == "dismiss":
        print(f"{house_dismiss(rest)} dismissed")
    else:
        v = house_view()
        if args.json:
            print(json.dumps(v, ensure_ascii=False))
            return
        for x in v["soon"]:
            print(f"{x['day']} {x['task']:<6} {'；'.join(x['texts'])}" + (f"  [{x['status']}]" if x["status"] else "") + f"  {x['id']}")
        for x in v["next"]:
            print(f"next step out of date? {x['task']}: {x['text']}  {x['id']}")
        for x in v["log"][:20]:
            print(f"{x['id']:<5} {str(x['at'])[:16]} {x['kind']:<5} {x.get('task') or ''} {x.get('text') or '; '.join(x.get('did') or [])}"
                  + ("  (undone)" if x.get("undone") else ""))
