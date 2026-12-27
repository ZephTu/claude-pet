"""Sessions asked for from a session (`task!: …`, `to!: …`) or by a timetable (`hq new --start`): hq writes the request down, the pet — which knows
where the user's sessions open — takes it and starts one (StartsController.swift, windows/board.js)."""
from .compat import fcntl
import json
import os
import time

from .core import atomic_write, card_lock, die, hq_root, load_json, LOCK_DIR, now_iso, OPEN_STATUSES, ts_seconds
from .cards import append_log, find_card, parse_card, set_fields
from .focus import focus_add, review_kind
from .projects import load_projects

START_WITHIN = 30 * 60      # seconds: older than this, nobody is waiting for it any more
TIMETABLE_WITHIN = 12 * 3600        # one made on a timetable: still wanted later that day
REFUSED = {"closed": "the task is closed", "has-one": "it has got one since it was asked for",
           "old": "the pet wasn't running when it was asked for", "no-folder": "the task has no folder to start in, or it is gone"}
OPENING = 10 * 60           # seconds a request handed to the pet counts as a session still opening


def _change(fn):
    """Runs fn(requests, taken) under their lock and writes what it leaves. `starts.json`: the requests
    (no file for none: the pet looks only when there is one). `starts-taken.json`: {task: when} for
    those the pet has, until their session is on the card or OPENING is over."""
    folder = os.path.join(hq_root(), "secretary")
    ask_file, taken_file = os.path.join(folder, "starts.json"), os.path.join(folder, "starts-taken.json")
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "starts.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            asks, taken = load_json(ask_file, []), load_json(taken_file, {})
            asks = [a for a in asks if isinstance(a, dict) and a.get("task")] if isinstance(asks, list) else []
            taken = {k: v for k, v in taken.items() if time.time() - (ts_seconds(v) or 0) < OPENING} if isinstance(taken, dict) else {}
            out = fn(asks, taken)
            os.makedirs(folder, exist_ok=True)
            for path, what in ((taken_file, taken), (ask_file, asks)):
                if what:
                    atomic_write(path, json.dumps(what, ensure_ascii=False, indent=1))
                elif os.path.exists(path):
                    os.remove(path)
            return out
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def ask_start(path, src, next_="", what="", timetable=False, focus=True):
    """Asks the pet for a session on the card at `path`. Returns why not, or "" — also when one is on
    its way: a line that comes twice (a reply sent back and written again) must not start a second.
    `what`: the todo handed to a task that is there already, which may have had sessions before.
    `timetable`: the card was made from a template at its time, not from a session."""
    with card_lock(path):
        meta = parse_card(path)
        tid = meta["id"]
        if (what or timetable) and not _folder(meta):
            return REFUSED["no-folder"]
        if meta.get("sessions") and not what:
            return f"{tid} has had a session already: the user can go on in it, or press Start on the board"

        def add(asks, taken):
            mine = next((a for a in asks if a["task"] == tid), None)
            if mine or (tid in taken and not (what and _came(tid, taken[tid]))):
                if mine and bool(what) != bool(mine.get("what")):
                    mine["next"] = True         # one `task!:` asked for and one `to!:`: its next step, then the todos
                if mine and what and what not in (mine.get("what") or []):
                    mine["what"] = (mine.get("what") or []) + [what]        # one session does both
                return False
            asks.append({"task": tid, "from": src, "at": now_iso(), **({"what": [what]} if what else {}),
                         **({"timetable": True} if timetable else {})})
            return True
        if next_ and not meta.get("next"):
            set_fields(path, {"next": next_})       # an older card with a title only
        if not _change(add):
            return ""
        append_log(path, f"a session was asked for by {src}", touch=False)
    if focus and not review_kind(meta):
        focus_add([tid])            # to be worked on now: where its session shows
    return ""


def _came(tid, at):
    """Whether the session the pet took a request for at `at` has come: bound since, two minutes ago
    or more (one just bound is still starting up, and not seen running yet)."""
    from .sessions import load_state
    return any(isinstance(d, dict) and d.get("task") == tid and (ts_seconds(at) or 0) <= (ts_seconds(d.get("bound_at")) or 0) < time.time() - 120
               for d in load_state().values())


def _folder(meta):
    dirs = meta.get("workdirs") if isinstance(meta.get("workdirs"), list) else []
    pr = next((p for p in load_projects() if p["name"] == meta.get("project")), None)
    return next((d for d in dirs + ((pr or {}).get("paths") or []) if os.path.isdir(os.path.expanduser(d))), "")


def start_prompt(meta, src, what=(), next_=False):
    those = "; ".join(f"“{w}”" for w in what)
    todos = "this todo" if len(what) == 1 else "these todos"
    # The board's LAUNCH_PROMPT for a task with a next step (board.js), and who asked.
    return (f"This session works on HQ task {meta['id']}: {meta.get('title') or ''}. The user asked for it to be started while "
            f"working on {src}, whose session {f'handed it {todos}: {those}' if what else 'wrote the card'}. Read the task card, its Background section "
            f"included, say in one line what you are starting on, then do {('its next step and ' if next_ else '') + todos.replace('this', 'that').replace('these', 'those') if what else 'its next step'} without waiting for my go-ahead. If that step waits on me or on someone else, is out of date, or is "
            "outward-facing or hard to undo, don't do it: say so in three short lines — where it stands, the next step, and "
            "anything waiting on me — and wait for my instructions.")


def timetable_prompt(meta, what=()):
    those = "; ".join(f"“{w}”" for w in what)     # handed to it by another task before its session came
    return (f"This session works on HQ task {meta['id']}: {meta.get('title') or ''}. The user has this task made and started on a "
            "timetable, and may not be watching. Read the task card, say in one line what you are starting on, then do its open "
            "@claude todos from the top, one after another, without waiting for my go-ahead, ticking each one when it is done. "
            "Stop at the first open @me todo: everything below it waits for me. Leave a todo with a later day for that day. "
            "With no todos on the card, do its goal as far as you can without me. "
            + (f"Another task handed it this as well: {those}. Do that too, wherever it is on the card. " if what else "") +
            "Do something outward-facing or hard to undo only "
            "when the card asks for that very thing; otherwise leave it as a draft and say so. When you stop, set the card to "
            "waiting-on-me and say in a few lines what is ready for me, where it is, and what didn't work.")


def start_failed(tid, why):
    _change(lambda asks, taken: taken.pop(tid, None))       # it may be asked for again
    append_log(find_card(tid), f"no session started: {why}", touch=False)


def take_start(now=None):
    """The next request, handed out once: a session costs money, so one the pet fails to start is said
    on the card and not tried again. One at a time, right before it is started, so what is checked
    here still holds then. {task, title, dir, prompt, from}; {task, refused} for one not to be started
    (closed | has-one | old | no-folder), for the pet to say; None when there is none."""
    from .watch import session_there
    now = now or time.time()

    def take(asks, taken):
        if not asks:
            return None
        a = asks.pop(0)
        taken[a["task"]] = now_iso()
        return a
    while a := _change(take):
        try:
            meta = parse_card(find_card(a["task"]))
        except SystemExit:
            continue
        folder, what = _folder(meta), a.get("what") or []
        # A task handed something may have had sessions: only one that is running is in the way.
        has = session_there(meta["id"])[1] if what else meta.get("sessions")
        no = ("closed" if meta.get("status") not in OPEN_STATUSES else "has-one" if has else
              "old" if now - (ts_seconds(a.get("at")) or 0) > (TIMETABLE_WITHIN if a.get("timetable") else START_WITHIN) else "" if folder else "no-folder")
        if no:
            start_failed(meta["id"], REFUSED[no])
            return {"task": meta["id"], "refused": no}
        return {"task": meta["id"], "title": meta.get("title") or "", "dir": folder,
                "prompt": timetable_prompt(meta, what) if a.get("timetable") else start_prompt(meta, a.get("from") or "another task", what, a.get("next")), "from": a.get("from") or ""}
    return None


def cmd_starts(args):
    if args.action == "failed":
        if not args.rest:
            die("which task? hq starts failed T-1 WHY")
        start_failed(parse_card(find_card(args.rest[0]))["id"], " ".join(" ".join(args.rest[1:]).split()) or "unknown reason")
        return
    x = take_start()
    print(json.dumps([x] if x else [], ensure_ascii=False) if args.json else f"{x['task']} {x.get('dir') or 'not started: ' + REFUSED[x['refused']]}" if x else "")
