"""`hq finish`: closing a task with its open todos settled — moved to a follow-up card, dropped or done."""
import json
import os
import re

from .core import atomic_write, card_lock, die, STATUS_ALIASES, STATUSES, TODO_RE, TODO_TIME_RE
from .cards import _set_fields, append_log, card_todos, find_card, parse_card, set_fields, todo_owner
from .asks import CLOSED_STATUSES, settle_status
from .continuation import section_span
from .focus import focus_add, load_focus, new_card, save_focus, set_card_goal
from .history import enforce_budget, log_tick
from .projects import INTAKE_MANUAL_DONE, intake_lang, intake_manual
from .watch import carry_watch

CJK = re.compile(r"[　-鿿＀-￯]")
FOLLOW_UP = re.compile(r"\s*(?:（后续）|\(follow-up\))\s*$")


def follow_up_title(title):
    base = FOLLOW_UP.sub("", title)
    return f"{base}（后续）" if CJK.search(base) else f"{base} (follow-up)"


def _open(lines):
    return [x for x in card_todos(lines) if x[2].group(2) == " " and x[2].group(3).strip() not in ("...", "…", "")]


def _pick(lines, wanted, tid):
    """{line index: (pick, action)} for each (action, text) wanted; dies when one is not an open todo
    any more. The text may start with its "@owner", for two that differ only in that; the same text
    twice names two todos."""
    todos, out = _open(lines), {}
    for action, text in wanted:
        want = " ".join(text.split())
        left = [x for x in todos if x[0] not in out]
        whole = lambda x: " ".join(TODO_TIME_RE.sub("", x[2].group(3)).split())
        p = next((x for x in left if whole(x) == want), None) or next((x for x in left if x[3] == want), None)
        if not p:
            die(f"{tid} no longer has the open todo {text!r} — refresh and try again")
        out[p[0]] = (p, action)
    return out


def finish_task(card, status=None, move=(), drop=(), done=(), title=None, via="cli"):
    """Settles the todos named (by their text) and sets the status, if one is given. The moved ones
    go to a new card with the task's project, folders and links, as written (owner, time, date).
    Works on a card closed already, too: the todos it was closed with."""
    with card_lock(card):
        old = parse_card(card)
        tid = old["id"]
        if status in CLOSED_STATUSES and old.get("intake") and os.environ.get("CLAUDE_CODE_SESSION_ID") and intake_manual(card):
            die(f"{tid}: {INTAKE_MANUAL_DONE[intake_lang(card)]}")
        wanted = [("move", t) for t in move] + [("drop", t) for t in drop] + [("done", t) for t in done]
        lines = open(card, encoding="utf-8").read().split("\n")
        picks = _pick(lines, wanted, tid)
        out = {"task": tid, "to": None, "path": None, "title": None, "moved": len(move), "dropped": len(drop),
               "done": len(done), "status": status or old.get("status")}
        watch = {k: old[k] for k in ("watch", "waits") if isinstance(old.get(k), list) and old[k]}
        new, fields = None, {}
        if move:
            # The new card first, with its todos: stopped halfway, they are on both rather than on neither.
            title = (title or "").strip() or follow_up_title(old.get("title") or tid)
            dirs = old.get("workdirs") if isinstance(old.get("workdirs"), list) else []
            new_id, new = new_card(title, project=old.get("project") or None, workdirs=dirs, focus=False,
                                   lead=old.get("lead") if old.get("lead") not in (None, "", "-") else None)
            out.update(to=new_id, path=new, title=title)
            _fill(new, old, [f"- [ ] {t.group(3)}" for (_, _, t, _), action in picks.values() if action == "move"], watch)
            carry_watch(tid, new_id)
        for i, ((_, _, t, _), action) in picks.items():
            lines[i] = f"{t.group(1)}- [{'x' if action == 'done' else '-'}] {t.group(3)}"
        if picks:
            atomic_write(card, "\n".join(lines))
        for (_, num, t, text), action in picks.values():
            if action != "move":
                log_tick(card, f"todo #{num} → {action} ({via}): {text}")
        if new:
            append_log(card, f"{len(move)} open todo(s) moved to {out['to']} ({title})", touch=False)
            if watch:
                fields.update({k: None for k in watch})
        if status:
            fields.update(status=status, closing=None)
            if old.get("intake"):
                fields["intake_closed_by"] = None      # closed by the user
        _set_fields(card, fields)
        if any(todo_owner(p[2].group(3)) == "me" for p, _ in picks.values()) and not status:
            settle_status(card, via)
        enforce_budget(card)
    if new:
        # In Focus, the follow-up comes where the task was.
        f = load_focus()
        if tid in f and status in ("done", "abandoned"):
            save_focus([out["to"] if i == tid else i for i in f])
        else:
            focus_add([out["to"]])
    return out


def _fill(path, old, todos, watch):
    zh = bool(CJK.search(old.get("title") or ""))
    set_card_goal(path, f"做完 {old['id']}（{old.get('title') or ''}）关掉时留下的待办" if zh else
                  f"Finish what was left open on {old['id']} ({old.get('title') or ''})")
    with card_lock(path):
        lines = open(path, encoding="utf-8").read().split("\n")
        span = section_span(lines, "todo")
        if span:
            # The template's placeholder todo goes: the real ones take its place.
            body = [l for l in lines[span[0] + 1:span[1]]
                    if not (TODO_RE.match(l) and TODO_RE.match(l).group(3).strip() in ("...", "…", ""))]
            j = 0
            while j < len(body) and body[j].strip().startswith("<!--"):
                j += 1
            lines[span[0] + 1:span[1]] = body[:j] + todos + body[j:]
        else:
            lines += ["", "## 待办" if zh else "## Todo"] + todos
        atomic_write(path, "\n".join(lines))
        fields = {"from": old["id"]}
        if isinstance(old.get("refs"), list) and old["refs"]:
            fields["refs"] = list(old["refs"])
        if watch:
            fields.update({k: list(v) for k, v in watch.items()})
        set_fields(path, fields)
    append_log(path, f"follow-up of {old['id']} ({old.get('title') or ''})")


def cmd_finish(args):
    status = None
    if args.status:
        status = STATUS_ALIASES.get(args.status.lower(), args.status.lower())
        if status not in STATUSES:
            die(f"status must be one of {', '.join(STATUSES)}")
    r = finish_task(find_card(args.task), status, args.move or [], args.drop or [], args.done or [], args.title, args.via)
    if args.json:
        print(json.dumps(r, ensure_ascii=False))
        return
    print(f"{r['task']} is {r['status']}: {r['done']} todo(s) done, {r['dropped']} dropped, {r['moved']} moved"
          + (f" to {r['to']} ({r['title']})" if r["to"] else ""))
    if r["path"]:
        print(r["path"])
