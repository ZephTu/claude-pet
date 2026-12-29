"""Tasks put aside: Focus holds what can be pushed on now, the rest waits below it and comes back by itself."""
import datetime as dt
import hashlib
import os

from .core import OPEN_STATUSES, die, local_dt, now_iso, snoozed, today
from .cards import find_card, parse_card, secretary_task_id, waits_for
from .focus import focus_damaged, focus_edit, focus_part, focus_path, review_kind

# In focus.json, beside the list: "parked": {task: {"how": news | date | hand, "until" (a day, for date),
# "why" (swap: it made room for another), "auto" (HQ put it aside: it waits for others), "at", "asked" (the day
# the user last said "still aside"), "was" (for undo: its place in Focus, what stood here before, or null)}}. "back": {task: {"why": {en, zh}, "at"}}: it came back by itself. "held":
# {task: what its card said when the user, or some news, put it in Focus}: HQ doesn't put it aside again
# until the card says something else.
BACK_DAYS = 3               # how long the board says why a task came back


def _after(ts, since):
    a, b = local_dt(ts), local_dt(since)
    return bool(a and b and a > b)


def card_says(m):
    """A short mark of what the card says, to tell when it has moved on."""
    todos = [t["text"] for t in m.get("todos") or [] if t["state"] == "open"]
    lines = [str(m.get(k) or "") for k in ("status", "next", "watch", "waits")]
    return hashlib.sha1("\n".join(lines + todos).encode()).hexdigest()[:12]


def _asks(m):
    from .asks import read_asks
    asks = m["asks"] if isinstance(m.get("asks"), list) else read_asks(m["dir"])
    return [a for a in asks if a.get("state") == "open" and not snoozed(a)]


def _mine(m):
    """The user's open todos they can do now (as the board counts them)."""
    return [t for t in m.get("todos") or [] if t["state"] == "open" and t["owner"] == "me"
            and not (t.get("later") and t["later"] > today()) and not waits_for(t)]


def _news(w):
    """Whether a watched item (watch.watch_view) has something the user or a session has still to deal with."""
    e = w.get("event") or {}
    return e.get("status") == "new" and w.get("kind") != "next" and (w.get("kind") != "wait" or e.get("calls") is not False)


def waits_on_others(m, watches):
    """Nothing on it can be done now, by its card: the board's Blocked column (lane() in board.js)."""
    if m.get("status") not in ("blocked", "waiting-on-me") or m.get("waiting_on_me") or _asks(m) or _mine(m) or any(map(_news, watches)):
        return False
    return m["status"] == "blocked" or any(t["state"] == "open" and t["owner"] == "me" and waits_for(t) for t in m.get("todos") or [])


def _at_work(tid, state):
    """A session of its own in the middle of something, by the pet's record of it."""
    from .sessions import sessions_at_work
    return any(sessions_at_work(tid, state))


def _why_back(m, p, watches):
    """Why a task put aside is to be looked at again, {en, zh}, or None."""
    if p.get("how") == "date":
        return {"en": "the day you set is here", "zh": "到你定的日子了"} if str(p.get("until") or "9999") <= today() else None
    if p.get("how") != "news":
        return None
    since = p.get("at")
    if any(_after(a.get("ts"), since) or _after(a.get("snoozed_until"), since) for a in _asks(m)):
        return {"en": "a question for you", "zh": "有问题问你"}
    for w in watches:
        e = w.get("event") or {}
        if e.get("status") not in ("new", "sent") or w.get("kind") == "next" or w.get("kind") == "wait" and e.get("calls") is False:
            continue
        # What was new when it was put aside is still new: only what came after that counts.
        if not _after(e.get("at"), since):
            continue
        name = str(w.get("name") or w.get("key") or "")
        return ({"en": "it can probably be closed", "zh": "可以收尾了"} if w.get("kind") == "wrap" else
                {"en": "work on it is set for today", "zh": "有定在今天的事"} if w.get("kind") == "day" else
                {"en": f"{name} has news", "zh": f"{name} 有新动静"} if w.get("kind") == "wait" else
                {"en": f"{name} has a result", "zh": f"{name} 有结果了"})
    for t in _mine(m):
        day = t.get("due") or t.get("later")
        if day and str(since)[:10] < day <= today():
            return {"en": "a todo of yours is due", "zh": "你的一条待办到日子了"}
        if _after(t.get("created"), since):
            return {"en": "a new todo for you", "zh": "有新的待办要你做"}
    if p.get("auto") and not waits_on_others(m, watches):
        return {"en": "it no longer waits for others", "zh": "不用再等别人了"}
    return None


def focus_settle(metas, watching):
    """Brings back what has news or whose day has come, and puts aside what waits for others. Run each
    time the board is read, and after each look at what is watched."""
    from .sessions import load_state
    if not os.path.exists(focus_path()) or focus_damaged():      # (reading the board mends nothing)
        return
    cards, sec, state = {m["id"]: m for m in metas if m.get("id")}, secretary_task_id(), load_state()
    now = now_iso()
    with focus_edit() as f:
        if "parked" not in f:           # the first time: what is only to be reviewed has a page of its own
            f["focus"] = [i for i in f["focus"] if not review_kind(cards.get(i) or {})]
        parked, back, held = (focus_part(f, k) for k in ("parked", "back", "held"))
        for tid in [i for i in parked if i in cards and cards[i].get("status") in OPEN_STATUSES]:
            p = parked[tid] if isinstance(parked[tid], dict) else {}
            why = _why_back(cards[tid], p, watching.get(tid) or [])
            if why:
                f["focus"].insert(0, tid)
                del parked[tid]
                back[tid], held[tid] = {"why": why, "at": now}, card_says(cards[tid])
        for tid in list(back):
            at = local_dt((back[tid] or {}).get("at")) if isinstance(back[tid], dict) else None
            if not at or (dt.datetime.now().astimezone() - at).days >= BACK_DAYS:
                del back[tid]
        for tid in list(f["focus"]):
            m = cards.get(tid)
            if not m or tid == sec or m.get("status") not in OPEN_STATUSES:
                continue
            if tid in held:
                if held[tid] == card_says(m):
                    continue
                del held[tid]
            if waits_on_others(m, watching.get(tid) or []) and not _at_work(tid, state):
                f["focus"].remove(tid)
                if not review_kind(m):      # (one to review waits on the To review page)
                    parked[tid] = {"how": "news", "auto": True, "at": now}


def focus_do(action, ids, how="news", until="", why=""):
    """hq focus park | undo | keep | seen | add: what the user decides about each."""
    metas = [parse_card(find_card(x)) for x in ids]
    if action == "park" and how == "date":
        try:
            until = dt.date.fromisoformat(until).isoformat()
        except ValueError:
            die("hq focus park --how date: until which day? (--until YYYY-MM-DD)")
        if until <= today():
            die(f"{until} is not a day to come")
    with focus_edit() as f:
        parked, back, held = (focus_part(f, k) for k in ("parked", "back", "held"))
        for m in metas:
            tid = m["id"]
            if action == "add":
                parked.pop(tid, None)
                f["focus"] += [tid] if tid not in f["focus"] else []
                held[tid] = card_says(m)
            elif action == "park":
                before = parked.get(tid) if isinstance(parked.get(tid), dict) else None
                was = f["focus"].index(tid) if tid in f["focus"] else before and {k: v for k, v in before.items() if k != "was"}
                f["focus"] = [i for i in f["focus"] if i != tid]
                parked[tid] = {**{k: v for k, v in {"how": how, "until": until if how == "date" else "", "why": why, "at": now_iso()}.items() if v}, "was": was}
            elif action == "undo" and "was" in (parked.get(tid) or {}):
                was = parked.pop(tid)["was"]
                if isinstance(was, dict):
                    parked[tid] = was
                elif was is not None and tid not in f["focus"]:
                    f["focus"].insert(was, tid)
            elif action == "keep" and tid in parked:
                parked[tid]["asked"] = today()
            elif action == "seen":
                back.pop(tid, None)


def focus_limit(text):
    if not text.isdigit() or not 1 <= int(text) <= 20:
        die("hq focus max N: how many tasks Focus is meant to hold, 1 to 20")
    with focus_edit() as f:
        f["max"] = int(text)
