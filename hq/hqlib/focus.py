"""focus"""
from contextlib import contextmanager
from .compat import fcntl
import json
import os
import re
import shutil
import sys

from .core import (
    atomic_write, card_lock, HOME_DIR, hq_root, load_json, LOCK_DIR, OPEN_STATUSES, slugify, tasks_dir,
    read_text, today,
)
from .cards import append_log, card_paths, check_category, ensure_listed, parse_card, set_fields
from .projects import ensure_project, project_for_dirs


# ---------------------------------------------------------------- focus
# <root>/focus.json: {"focus": ["T-062", "T-003", ...]} — the tasks being pushed on, in order — and what
# aside.py keeps beside it: "parked" (the tasks put aside, and how each comes back), "back", "held", "max".
def focus_path():
    return os.path.join(hq_root(), "focus.json")


def load_focus():
    """The Focus list: the tasks you keep in view, in your order, until you take them off.
    focus.json used to hold one list per day ({"days": {date: [ids]}}); that reads as the most
    recent day's list, and the next save writes the new form ({"focus": [ids]})."""
    f = load_json(focus_path(), {})
    if isinstance(f, dict) and isinstance(f.get("focus"), list):
        return [str(i) for i in f["focus"]]
    days = f.get("days") if isinstance(f, dict) else None
    if not isinstance(days, dict):
        return []
    # The latest day's list, then what the day before it still had (the old board offered to
    # carry those over, so they were meant to stay). Anything not a list of ids is skipped.
    lists = [days[d] for d in sorted(days, reverse=True) if isinstance(days[d], list) and days[d]]
    out = []
    for ids in lists[:2]:
        out += [str(i) for i in ids if isinstance(i, str) and str(i) not in out]
    return out


def focus_damaged():
    """Whether focus.json is there but isn't what HQ writes (half of a merge, say): it reads as empty."""
    try:
        return not isinstance(json.loads(read_text(focus_path())), dict)
    except OSError:
        return os.path.exists(focus_path())
    except ValueError:
        return True


@contextmanager
def focus_edit():
    """focus.json for one read-change-write, under its lock; written only when something changed.
    A task is in Focus or put aside, never both: Focus wins. A damaged file is kept beside the new one."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "focus.lock"), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            was = load_json(focus_path(), {})
            f = load_json(focus_path(), {})     # (a copy of its own: what is inside changes in place)
            f = {k: v for k, v in f.items() if k != "days"} if isinstance(f, dict) else {}
            f["focus"] = load_focus()
            yield f
            f["focus"] = list(dict.fromkeys(f["focus"]))
            for part in ("parked", "back", "held"):
                if isinstance(f.get(part), dict):
                    f[part] = {k: v for k, v in f[part].items() if (k in f["focus"]) != (part == "parked")}
            if f != was:
                if focus_damaged():
                    shutil.copyfile(focus_path(), focus_path() + ".damaged")
                    print(f"focus.json couldn't be read: what was in it is in {focus_path()}.damaged", file=sys.stderr)
                atomic_write(focus_path(), json.dumps(f, ensure_ascii=False, indent=1) + "\n")
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def focus_part(f, name):
    """`parked`, `back` or `held` of focus.json: {task: …}."""
    if not isinstance(f.get(name), dict):
        f[name] = {}
    return f[name]


def focus_state():
    """For the board: the open tasks in Focus, those put aside, those that came back by themselves, and
    how many Focus is meant to hold."""
    f, ids = load_json(focus_path(), {}), load_focus()
    f = f if isinstance(f, dict) else {}
    status = {}
    for p in card_paths():
        m = parse_card(p)
        status[m.get("id")] = m.get("status")
    # Only open tasks show: one marked done drops out (and comes back if it's reopened); a task
    # that no longer exists is dropped.
    ids = [i for i in ids if status.get(i) in OPEN_STATUSES]
    # "today" / "last_day" / "carry" are kept for older readers; there is no daily list any more.
    parked = {i: p for i, p in focus_part(f, "parked").items() if status.get(i) in OPEN_STATUSES and i not in ids and isinstance(p, dict)}
    return {"ids": ids, "today": today(), "last_day": None, "carry": [], "max": focus_max(f), "parked": parked,
            "back": {i: b for i, b in focus_part(f, "back").items() if i in ids}}


FOCUS_MAX = 5


def focus_max(f):
    n = f.get("max")
    return n if isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 20 else FOCUS_MAX


def focus_add(ids):
    with focus_edit() as f:
        f["focus"] += [i for i in ids if i not in f["focus"]]


def focus_swap(old, new):
    """`new` takes the place of `old`: in Focus, or put aside as it was. False when it was in neither."""
    with focus_edit() as f:
        parked = focus_part(f, "parked")
        if old in f["focus"]:
            f["focus"] = [new if i == old else i for i in f["focus"]]
        elif old in parked:
            parked[new] = parked.pop(old)
        else:
            return False
    return True


def review_kind(m):
    """What a card asks the user to look at for somebody else: "pr", "doc" or "other"; "" for work of
    their own. Its `review:` line says, else a card the review queue made is one."""
    v = str(m.get("review") or "").strip().lower()
    if v in REVIEW_KINDS:
        return v
    return "pr" if not v and m.get("intake") == "github-review" else ""


REVIEW_KINDS = ("pr", "doc", "other")


def set_card_goal(card, text):
    """Replace what the Goal section of a card says (the template's placeholder, on a new card)."""
    with card_lock(card):
        lines = open(card, encoding="utf-8").read().split("\n")
        head = next((i for i, l in enumerate(lines) if re.match(r"^##\s+(Goal|目标)\b", l, re.I)), None)
        body = text.strip().split("\n")
        if head is None:
            m = next((i for i, l in enumerate(lines) if l.startswith("## ")), len(lines))
            lines[m:m] = ["## Goal"] + body + [""]
        else:
            end = next((i for i in range(head + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
            lines[head + 1:end] = body + [""]
        atomic_write(card, "\n".join(lines))


def task_template():
    tpl = os.path.join(hq_root(), "templates", "TASK.md")
    if not os.path.exists(tpl):
        tpl = os.path.join(HOME_DIR, "template", "TASK.md")
    return open(tpl, encoding="utf-8").read()


def new_card(title, slug=None, category=None, project=None, lead=None, workdirs=None, focus=True):
    # The board, feeds and `hq intake` make cards unattended: one at a time picks the next id.
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "new-card.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            return _new_card(title, slug, category, project, lead, workdirs, focus)
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def _new_card(title, slug=None, category=None, project=None, lead=None, workdirs=None, focus=True):
    td = tasks_dir()
    nums = [int(m.group(1)) for d in os.listdir(td) for m in [re.match(r"T-(\d+)", d)] if m]
    tid = f"T-{(max(nums) + 1 if nums else 1):03d}"
    d = os.path.join(td, f"{tid}-{slugify(slug or title)}")
    text = task_template()
    # Categories are retired: projects and duties group tasks now. A card gets one only when asked
    # (`--category`, or carried over by `hq continue`); otherwise its template's line is dropped.
    fields = {"id": tid, "title": title}
    if category:
        fields["category"] = check_category(category)
        ensure_listed(fields["category"])
    else:
        m = re.match(r"^---\n(.*?)\n---\n?", text, re.S)
        if m:
            fm = re.sub(r"^category:[^\n]*\n?", "", m.group(1) + "\n", flags=re.M).rstrip("\n")
            text = "---\n" + fm + "\n---\n" + text[m.end():]
    workdirs = [os.path.abspath(os.path.expanduser(w)) for w in (workdirs or [])]
    project = check_category(project) if project else project_for_dirs(workdirs)
    ensure_project(project)
    os.makedirs(d)
    p = os.path.join(d, "TASK.md")
    atomic_write(p, text)
    set_fields(p, dict(fields, project=project, status="active", lead=lead or "-", updated=today(), workdirs=workdirs))
    if focus:
        focus_add([tid])            # a new task joins Focus
    return tid, p


def _title_key(s):
    # (A card keeps a title's " as '.)
    return " ".join(str(s).replace('"', "'").split()).rstrip("。.!！").casefold()


def spun_from(old):
    """The open tasks that came out of the task `old` (parsed), by title key: (id, path). A task
    continued on a new card is still that task: what came out of its earlier cards counts."""
    metas = [parse_card(p) for p in card_paths()]
    byid, line, m = {x.get("id"): x for x in metas}, [old["id"]], old
    while m and m.get("from") in byid and m["from"] not in line and str(byid[m["from"]].get("next") or "") == f"continued in {m['id']}":
        m = byid[m["from"]]
        line.append(m["id"])
    return {_title_key(x.get("title") or ""): (x["id"], x["path"]) for x in metas
            if x.get("from") in line and x.get("id") not in line and x.get("status") in OPEN_STATUSES}


def main_checkout(d):
    """The repo's main folder for one of its git worktrees: a new task starts there, not on the
    branch of the task it came from. Any other folder as it is."""
    try:
        m = re.match(r"gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+\s*$", open(os.path.join(d, ".git"), encoding="utf-8").read())
    except (OSError, UnicodeDecodeError):    # (a folder: no worktree)
        return d
    return os.path.normpath(m.group(1)) if m and os.path.isdir(m.group(1)) else d


def spin_off(card, title, goal="", next_="", focus=False, project=None, workdirs=None, background=(), **new):
    """A new task that came out of the one on `card`: its project and first folder unless others are
    given (`new`: new_card's other options), `background` in a section of its own, and `from: T-…` in its frontmatter, the only record of
    the two belonging together (the board looks the other way up from it). Returns (id, path, made):
    an open one from the same task with the same title is that one again, so a block that arrives
    twice makes one card."""
    from .continuation import add_background
    title = " ".join(title.split())
    with card_lock(card):
        old = parse_card(card)
        was = spun_from(old).get(_title_key(title))
        if was:
            if add_background(was[1], background) and "came out of " not in open(was[1], encoding="utf-8").read():
                append_log(was[1], f"came out of {old['id']} ({old.get('title') or ''})")
            return was[0], was[1], False
        dirs = workdirs or [main_checkout(d) for d in (old.get("workdirs") if isinstance(old.get("workdirs"), list) else [])[:1]]
        tid, path = new_card(title, project=project or old.get("project") or None, workdirs=dirs, focus=focus, **new)
        set_fields(path, dict({"from": old["id"]}, **({"next": next_} if next_ else {})))
        if goal.strip():
            set_card_goal(path, goal)
        add_background(path, background)
        if goal.strip() or next_ or background:     # a card with a title only stays empty: its first session asks what to do
            append_log(path, f"came out of {old['id']} ({old.get('title') or ''})")
        append_log(card, f"new task from this one: {tid} ({title})", touch=False)
    return tid, path, True
