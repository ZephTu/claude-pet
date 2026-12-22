"""The text a bound session is given: the task protocol, its open asks and todos."""
import os

from .core import clip, HQ_BIN, read_text, snoozed
from .sessions import PET_SESSIONS, session_alive
from .cards import card_state_lines, todo_plain
from .projects import brief_hash, INTAKE_MANUAL_DONE, load_project
from .asks import read_asks


# ---------------------------------------------------------------- protocol text
def protocol(meta, card_shown=False):
    text = _protocol(meta, card_shown)
    if meta.get("intake") and str(meta.get("intake_done") or "manual") != "auto":
        p = load_project(meta.get("project") or "")
        text += "\n" + INTAKE_MANUAL_DONE[(p or {}).get("lang") or "en"]
    return text


def _protocol(meta, card_shown=False):
    read = ("The card as it stands now is shown below: no need to Read it before acting. Read it again "
            "only when you need its latest (the user may change it on the board)."
            if card_shown else "Read the card before acting.")
    return f"""This Claude Code session is bound to HQ task {meta['id']}: {meta.get('title','')}.
Task card: {meta['path']}
The card, not this conversation, is the source of truth. Rules:
1. {read} Keep it current by ending your reply with an hq-update block;
   the Stop hook writes it to the card. Don't run `hq log/set/ref/addtodo/todo` or edit the card
   for this: each tool call is one more round trip over the whole conversation. Write only the
   lines that changed; todo / done / drop / log / ref / workdir may repeat:
```hq-update
status: active | waiting-on-me | blocked | done | abandoned
next: <the next concrete action>
state: <where it stands — replaces the card's status section; one `state:` per line>
todo: @owner <text>
done: <text of an open todo>
drop: <text of an open todo>
change: <text of an open todo> => <its new text>
log: <a decision and why>
ref: <short title> <full URL>
workdir: <absolute path you started working in>
project: <an existing project's name — only to move the task to it>
```
   owner: me = the user, claude (also when left out), or a person's name. Anything the user has to DO (send, review,
   decide offline) is an `@me` todo; anything you need the user to ANSWER goes in an hq-asks
   block (rule 2). An @me todo is one step the user can do in one go: PRs to review and merge are
   one todo, installing is another. When it moves on (another PR joins, the wording is stale),
   rewrite it with `change:` instead of adding a near-copy: a new @me todo that repeats an open one
   is refused. Tick any todo, the user's too, with `done:` as soon as you see it done. An @claude
   todo is only for work this turn won't finish (waiting on CI, a merge, the user), never for what
   you are doing now. A turn that did work but changed nothing worth recording: a block holding
   just `touch`. The board shows a ref's title, not its URL. A link to one build, run or comment
   goes to the task's HISTORY.md; write `ref!:` instead of `ref:` for one the card must keep.
   When nothing left can move until someone else acts (a review, a merge, another team) — @me
   todos for afterwards included — write `status: blocked` and say in `next:` who or what it
   waits on; the todos stay @me todos.
2. An ask is only for an answer you are blocked on and only the user can give: a choice that is
   the user's to make, a requirement you don't have, or a go-ahead for something outward-facing or
   hard to undo (merge, push, publish, an install that restarts what the user is using, money).
   End your reply with one self-contained question per item in this block (tracked until
   answered; the task then shows as waiting on the user, and the user has to answer each one).
   A choice lists 2–4 options under its question, the one you recommend first, marked
   (recommended), and the board shows them as buttons; end a question that takes several picks
   with (pick any). A yes/no question needs no options:
```hq-asks
- <question>
  a) <option>: <what it means> (recommended)
  b) <option>
```
   Not asks — the user would only have to click them away:
   - Something for the user to DO or try, now or after something else: play-test, try out, look
     over, verify, review, install, send ("once the PRs merge, send the draft to Ping"). Make it
     an `@me` todo saying what to look at, and don't wait on it: if something is off, the user
     tells you in chat.
   - "Does it feel right? Any feedback?" once something is built: the same — an `@me` todo.
   - A go-ahead for the next step of work the user already asked for, when it is local and easy
     to undo (a build, a test or simulation run, the next part of the agreed plan): do it.
   - A choice you can make a sensible default for: take it, say so in your reply and a `log:`
     line; the user changes it if they disagree.
3. When the user answers tracked asks in chat, record each one (an answer given on the board,
   "[HQ board] …", is already recorded: don't write it again):
```hq-resolved
- <ask id> <do|drop|later|archive>: <short note>
```
   do = will do / how; drop = won't do; later = not now: the ask stays open, out of sight until
   tomorrow (`later until YYYY-MM-DD: …` for another day); archive = no context, parked. Never
   treat an unanswered ask as declined.
4. If the work drifts into a different task, say so and suggest `/task` for a new card."""


def answer_text(state, note):
    """How an answer reads to the session: yes / no / the user's own answer, not do / drop."""
    if state == "do" and note and note.startswith("made an @me todo"):
        return "the user made it an @me todo and will do it themselves — don't ask again" + note[len("made an @me todo"):].replace(" — the user will do it", "", 1)
    if state == "do":
        return f"answer: {note}" if note else "yes — go ahead as you suggested"
    if state == "drop":
        return "no" + (f": {note}" if note else "")
    return state + (f": {note}" if note else "")


def owned_elsewhere(a, sid, meta, state):
    """An ask raised by another session that is still on this task: its answer is that
    session's to act on. Several sessions can share a task; each must act only on its own
    answers, or two of them do the same work."""
    asker = a.get("session")
    if not asker or asker == sid:
        return False
    if (state.get(asker) or {}).get("task") != meta["id"]:
        return False          # it left the task — whoever is on it now takes the answer
    alive = session_alive(asker)
    if alive is None:
        # No record of it. With the pet installed that means it ended (the pet drops a dead
        # session's record); without the pet there is no telling, so it keeps its asks.
        return not os.path.isdir(PET_SESSIONS)
    return alive


def ask_key(a):
    """What a session has seen of an open ask: its id, and whether the user put it off. A board
    "Later" changes the key, so the session hears to carry on without it."""
    return a["id"] + ("~" if snoozed(a) else "")


def open_asks_text(meta, limit=10, sid=None, state=None, seen=None, shown=None):
    """The open asks, for the session to know what waits on the user. `seen` (keys from ask_key):
    only the ones not in it — a prompt repeats none the session already has; "" when none is new.
    `shown`, a list, gets the keys of the asks listed — only those, from this one read of the
    ledger, count as told: one asked a moment later, or past the limit, is told next time."""
    every = [a for a in read_asks(meta["dir"]) if a["state"] == "open"]
    asks = every if seen is None else [a for a in every if ask_key(a) not in set(seen)]
    if shown is not None:
        shown += [ask_key(a) for a in asks[:limit]]
    if not asks:
        return ""
    lines = ([f"Open asks on {meta['id']} still waiting for the user ({len(asks)}):"] if seen is None else
             [f"Open asks on {meta['id']} new to you or changed since your last turn ({len(asks)} of {len(every)} open):"])
    for a in asks[:limit]:
        theirs = sid is not None and owned_elsewhere(a, sid, meta, state or {})
        why = f": {a['later_note']}" if a.get("later_note") else ""
        later = f" (the user will answer this later{why} — carry on with what doesn't depend on it)" if snoozed(a) else ""
        lines.append(f"- {a['id']}{' (asked by another session on this task)' if theirs else ''}{later}: {a['text']}")
    if len(asks) > limit:
        lines.append(f"- … {len(asks) - limit} more (`{HQ_BIN} asks {meta['id']}`)")
    return "\n".join(lines)


# ---------------------------------------------------------------- what changed on the card meanwhile
# A session reads its card once. What the user then does on the board — ticks a todo, sets the status
# or the next step — reached it only as a refusal, when it tried to `change:` a todo long closed. So
# each bound session's entry keeps the card as the session knows it (`card_seen`), and its next
# prompt tells what differs, once.
CARD_CHANGES_MAX = 10


def card_snapshot(meta):
    """What `card_seen` keeps: status, next, a hash of the status section, the open todos by text."""
    return {"task": meta["id"], "status": meta.get("status") or "", "next": str(meta.get("next") or ""),
            "state": brief_hash("\n".join(card_state_lines(meta.get("body") or ""))),
            "todos": {" ".join(t["text"].split()): t.get("owner") or ""
                      for t in meta.get("todos", []) if t["state"] == "open"}}


def seen_after_turn(seen, before, after):
    """`card_seen` once a Stop hook wrote a reply's blocks. `before` / `after`: the card around that
    write. What the reply itself changed, the session knows; what had already changed under the turn
    and the reply left alone stays as last seen, so the next prompt still tells it."""
    if not isinstance(seen, dict) or seen.get("task") != before["task"]:
        return after
    out = dict(after)
    for k in ("status", "next", "state"):
        if after[k] == before[k]:
            out[k] = seen.get(k, after[k])
    todos, known = dict(after["todos"]), seen.get("todos") or {}
    for t in set(known) | set(before["todos"]) | set(after["todos"]):
        if after["todos"].get(t) == before["todos"].get(t):
            todos.pop(t, None)
            if t in known:
                todos[t] = known[t]
    out["todos"] = todos
    return out


def card_changes_text(meta, seen, now):
    """What changed on the card since the session last knew it, or "" when nothing did."""
    if not isinstance(seen, dict) or seen.get("task") != now["task"]:
        return ""
    lines = []
    # Off waiting-on-me is HQ's own move once the user answered: the answer says it.
    if now["status"] != seen.get("status") and (seen.get("status"), now["status"]) != ("waiting-on-me", "active"):
        lines.append(f"- status: {seen.get('status') or '-'} → {now['status'] or '-'}")
    if now["next"] != seen.get("next"):
        lines.append(f"- next: {clip(now['next'], 300) or '(emptied)'}")
    if now["state"] != seen.get("state"):
        lines.append("- the status section, now: " + (clip(" / ".join(card_state_lines(meta.get("body") or "")), 600) or "(empty)"))
    known = seen.get("todos") or {}
    gone = [t for t in known if t not in now["todos"]]
    if gone:
        closed = {" ".join(t["text"].split()): t["state"] for t in meta.get("todos", []) if t["state"] != "open"}
        if any(t not in closed for t in gone):      # past the card budget: moved to HISTORY.md
            from .core import TODO_RE
            from .history import read_history
            for m in (TODO_RE.match(i.split("\n", 1)[0]) for i in read_history(meta["path"])["Todos"]):
                if m:
                    closed.setdefault(todo_plain(m.group(3)), "dropped" if m.group(2) == "-" else "done")
        lines += [f"- todo {closed.get(t, 'reworded or removed')}: {clip(t, 200)}" for t in gone]
    for t, owner in now["todos"].items():
        who = f"@{owner} " if owner else ""
        if t not in known:
            lines.append(f"- new todo: {who}{clip(t, 200)}")
        elif known[t] != owner:
            lines.append(f"- todo now {who.strip() or 'without an owner'}: {clip(t, 200)}")
    if not lines:
        return ""
    more = len(lines) - CARD_CHANGES_MAX
    if more > 0:
        lines = lines[:CARD_CHANGES_MAX] + [f"- … {more} more: Read the card"]
    return (f"Changed on {meta['id']}'s card since you last saw it, not by your hq-update (the user on the board, "
            "another session, or HQ itself). Go by this, not your memory of the card:\n" + "\n".join(lines))


CLAUDE_TODOS_MAX = 20          # items, and characters of todo text, a SessionStart list shows
CLAUDE_TODOS_CHARS = 2000


def claude_todos_text(meta, source="", card_shown=False):
    """The card's open @claude todos, for a session starting on it (fresh, resumed, cleared or just
    compacted): a session reads the card once, and after a compaction it forgets the list — so
    stale todos ("comment on PR X" after X merged) were never ticked. Each shows its text exactly
    as on the card, since `done:` / `drop:` match by that text. The newest CLAUDE_TODOS_MAX that
    fit in CLAUDE_TODOS_CHARS are shown, in card order; the rest are counted. Not repeated on every
    prompt: that would cost every turn."""
    items = [t for t in meta.get("todos", [])
             if t["state"] == "open" and (t.get("owner") or "").casefold() == "claude"]
    if not items:
        return ""
    shown, used = [], 0
    for t in reversed(items):
        if len(shown) >= CLAUDE_TODOS_MAX or (shown and used + len(t["text"]) > CLAUDE_TODOS_CHARS):
            break
        shown.append(t)
        used += len(t["text"])
    shown.reverse()
    why = " The conversation was just compacted: this list is the card's, not your memory of it." if source == "compact" else ""
    if card_shown:
        return (f"The card above has {len(items)} open @claude todo(s).{why} Check each against how things stand now "
                "(PR merged? cluster deleted? run finished?). In your next hq-update, tick finished ones with "
                "`done: <text>` and drop obsolete ones with `drop: <text>`, the text copied exactly from the card.")
    lines = [f"Open @claude todos on {meta['id']} ({len(items)}).{why} Check each against how things stand now "
             "(PR merged? cluster deleted? run finished?). In your next hq-update, tick finished ones with "
             "`done: <text>` and drop obsolete ones with `drop: <text>`, the text copied exactly as below:"]
    lines += [f"- {t['text']}" for t in shown]
    if len(shown) < len(items):
        lines.append(f"- … {len(items) - len(shown)} older ones not shown — see the card's todo section")
    return "\n".join(lines)


def me_todos_text(meta, card_shown=False):
    """The card's open @me todos, for a session starting on it — so it updates one (`change:`)
    rather than writing a near-copy after a compaction, and ticks one it sees done. Same cap and
    order as the @claude list."""
    items = [t for t in meta.get("todos", []) if t["state"] == "open" and (t.get("owner") or "").casefold() == "me"]
    if not items:
        return ""
    if card_shown:
        return (f"The card above has {len(items)} open @me todo(s) — the user's. When one moves on, rewrite it with "
                "`change: <text> => <new text>` instead of adding another; tick one you see done with `done: <text>`, "
                "the text copied exactly from the card.")
    shown, used = [], 0
    for t in reversed(items):
        if len(shown) >= CLAUDE_TODOS_MAX or (shown and used + len(t["text"]) > CLAUDE_TODOS_CHARS):
            break
        shown.append(t)
        used += len(t["text"])
    shown.reverse()
    lines = [f"Open @me todos on {meta['id']} ({len(items)}) — the user's. When one moves on, rewrite it with "
             "`change: <text> => <new text>` instead of adding another; tick one you see done with `done: <text>`, "
             "the text copied exactly as below:"]
    lines += [f"- {t['text']}" for t in shown]
    if len(shown) < len(items):
        lines.append(f"- … {len(items) - len(shown)} older ones not shown — see the card's todo section")
    return "\n".join(lines)


CARD_SHOWN_CHARS = 5000        # a card longer than this is not put in a session's start: Read it
START_CONTEXT_CHARS = 9500     # Claude Code keeps hook context up to 10,000 characters inline


def card_text(meta):
    """The card's text for a session's start, or "" when it is too long to show."""
    try:
        text = read_text(meta["path"]).strip()
    except OSError:
        return ""
    if not text or len(text) > CARD_SHOWN_CHARS:
        return ""
    return f"The task card ({meta['path']}) as it stands now:\n<task-card>\n{text}\n</task-card>"


def start_context(meta, lead, middle, tail, source="", reserve=0):
    """What a session starting on the task is told: `lead` (text before the protocol, or ""), the
    protocol with the card itself, `middle` (brief, preferences, history), the todos, `tail` (open
    asks). The card saves the session its first Read — one more round trip — but only when all of it,
    and `reserve` characters more that come with it, fits in what Claude Code shows inline; else the
    protocol says to Read the card, as before."""
    def build(shown):
        parts = [lead + protocol(meta, card_shown=shown) if lead else protocol(meta, card_shown=shown)]
        parts += [card_text(meta)] if shown else []
        parts += list(middle) + [me_todos_text(meta, card_shown=shown),
                                 claude_todos_text(meta, source, card_shown=shown)] + list(tail)
        return "\n\n".join(p for p in parts if p)
    if card_text(meta):
        text = build(True)
        if len(text) + reserve <= START_CONTEXT_CHARS:
            return text
    return build(False)
