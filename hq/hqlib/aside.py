"""Tasks put aside: out of sight under Focus until there is news, or the day the user set is here."""
import datetime as dt
import os

from .core import OPEN_STATUSES, die, local_dt, now_iso, snoozed, today
from .cards import find_card, parse_card, waits_for
from .focus import focus_damaged, focus_edit, focus_part, focus_path, review_kind

# In focus.json, beside the list: "parked": {task: {"how": news | date | hand, "until" (a day, for date), "at",
# "asked" (the day the user last said "still aside"), "was" (for undo: its place in Focus, what stood here
# before, or null)}}. "back": {task: {"why": {en, zh}, "at"}}: it came back by itself.
BACK_DAYS = 3               # how long the board says why a task came back


def _after(ts, since):
    a, b = local_dt(ts), local_dt(since)
    return bool(a and b and a > b)


def _asks(m):
    from .asks import read_asks
    asks = m["asks"] if isinstance(m.get("asks"), list) else read_asks(m["dir"])
    return [a for a in asks if a.get("state") == "open" and not snoozed(a)]


def _mine(m):
    """The user's open todos they can do now (as the board counts them)."""
    return [t for t in m.get("todos") or [] if t["state"] == "open" and t["owner"] == "me"
            and not (t.get("later") and t["later"] > today()) and not waits_for(t)]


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
    return None


def focus_settle(metas, watching):
    """Brings back what has news or whose day has come. Run each time the board is read, and after each
    look at what is watched."""
    if not os.path.exists(focus_path()) or focus_damaged():      # (reading the board mends nothing)
        return
    cards = {m["id"]: m for m in metas if m.get("id")}
    now = now_iso()
    with focus_edit() as f:
        if "parked" not in f:           # the first time: what is only to be reviewed has a page of its own
            f["focus"] = [i for i in f["focus"] if not review_kind(cards.get(i) or {})]
        parked, back = focus_part(f, "parked"), focus_part(f, "back")
        # Focus had a limit for a while, and no Blocked column: what HQ put aside by itself then, or the user
        # to make room for another, goes back in.
        for tid in [i for i, p in parked.items() if isinstance(p, dict) and (p.get("auto") or p.get("why") == "swap")]:
            f["focus"].append(tid)
            del parked[tid]
        f.pop("max", None), f.pop("held", None)
        for tid in [i for i in parked if i in cards and cards[i].get("status") in OPEN_STATUSES]:
            p = parked[tid] if isinstance(parked[tid], dict) else {}
            why = _why_back(cards[tid], p, watching.get(tid) or [])
            if why:
                f["focus"].insert(0, tid)
                del parked[tid]
                back[tid] = {"why": why, "at": now}
        for tid in list(back):
            at = local_dt((back[tid] or {}).get("at")) if isinstance(back[tid], dict) else None
            if not at or (dt.datetime.now().astimezone() - at).days >= BACK_DAYS:
                del back[tid]


def focus_do(action, ids, how="news", until=""):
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
        parked, back = focus_part(f, "parked"), focus_part(f, "back")
        for m in metas:
            tid = m["id"]
            if action == "add":
                parked.pop(tid, None)
                f["focus"] += [tid] if tid not in f["focus"] else []
            elif action == "park":
                before = parked.get(tid) if isinstance(parked.get(tid), dict) else None
                was = f["focus"].index(tid) if tid in f["focus"] else before and {k: v for k, v in before.items() if k != "was"}
                f["focus"] = [i for i in f["focus"] if i != tid]
                parked[tid] = {**{k: v for k, v in {"how": how, "until": until if how == "date" else "", "at": now_iso()}.items() if v}, "was": was}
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
