"""The text a bound session is given: the task protocol, its open asks and todos."""
import os
import re

from .core import clip, HQ_BIN, hq_root, load_json, read_text, snoozed
from .sessions import PET_SESSIONS, session_alive
from .cards import card_state_lines
from .projects import brief_hash, INTAKE_MANUAL_DONE, load_project
from .asks import read_asks


# ---------------------------------------------------------------- protocol text
def protocol(meta, card_shown=False):
    text = _protocol(meta, card_shown)
    if meta.get("intake") and str(meta.get("intake_done") or "manual") != "auto":
        p = load_project(meta.get("project") or "")
        text += "\n" + INTAKE_MANUAL_DONE[(p or {}).get("lang") or "en"]
    if meta.get("intake") == "github-review":
        from .ghreview import REVIEW_RULES, reviews_here
        from .memory import memory_text
        text += (REVIEW_RULES if reviews_here() else "") + memory_text(meta)
    if msg_on():
        text += ("\n5. A Zulip message for the user to send: write it as a ```draft block — `to: <name>` (or `#channel > "
                 "topic`), `via: Zulip`, a blank line, the text; ````draft … ```` when the text has a code block of its own. HQ puts it on the task's card on the board, where they "
                 "edit and send it, so it needs no @me todo. Never send it yourself. Markdown: every PR, build, run, issue, page "
                 "or comment it names is a link, `[PR 3345](https://…)`, not a bare number or URL. Link each one the first time "
                 "it comes up, every item of a list included. Take the URL from what you have seen, or look it up; never guess one, and leave plain "
                 "text where there is none.")
        from .feeds import site_setting
        if site_setting("jira"):
            text += (" A Jira or Confluence comment for the user to look over goes the same way: `via: Jira` with `to: <issue key>`, "
                     "or `via: Confluence` with `to: <page link>`; Markdown with links as well, and @**Full Name** to mention someone.")
        text += (" An email too: `via: Email`, `to: <addresses>`, `subject: …`, `cc: …`/`bcc: …` if any; plain text, not Markdown: write the URL out after what it is for.")
        text += (" Before you say one is still to be sent, check `hq messages list` and the conversation, issue or page: the user may have written there.")
    return text


def msg_on():
    """Whether the board's Messages page is on (messages.msg_on, without loading that module)."""
    d = load_json(os.path.join(hq_root(), "secretary", "messages", "view.json"), {})
    return isinstance(d, dict) and d.get("on") is True


def _protocol(meta, card_shown=False):
    read = ("The card as it stands now is shown below: no need to Read it before acting. Read it again "
            "only when you need its latest (the user may change it on the board)."
            if card_shown else "Read the card before acting.")
    # The secretary's card is in no project and has no folder: its new tasks need theirs named.
    elsewhere = ("" if meta.get("project") else
                 ". This task is in no project, so for a task that belongs in one run `~/.claude/hq/bin/hq new \"title\" --project NAME` instead of writing the line")
    return f"""This Claude Code session is bound to HQ task {meta['id']}: {meta.get('title','')}.
Task card: {meta['path']}
The card, not this conversation, is the source of truth. Rules:
1. {read} Keep it current by ending your reply with an hq-update block;
   the Stop hook writes it to the card. Don't run `hq log/set/ref/addtodo/todo` or edit the card
   for this: each tool call is one more round trip over the whole conversation. Write only the
   lines that changed; todo / done / drop / log / chose / ref / workdir / to / task / background may repeat (at most 3 `task:`):
```hq-update
status: active | waiting-on-me | blocked | done | abandoned
next: <the next concrete action>
state: <where it stands — replaces the card's status section; one `state:` per line>
todo: @owner <text>
done: <text of an open todo>
drop: <text of an open todo>
change: <text of an open todo> => <its new text>
log: <a decision and why>
chose: <what you settled without asking, why, and what else it could have been>
ref: <short title> <full URL>
watch: <PR, Jenkins build or Jira link, or a task: T-n> ~12h => <what to do once it has a result>
wait: @Name <what they are to do> <the PR, Jira issue or Confluence page it is about> ~01-09 => <what to do once they have>
workdir: <absolute path you started working in>
project: <an existing project's name — only to move the task to it>
task: <title of a new task> => <why it came up, what done looks like> => <its first step>
to: <T-n> => <what that task is to do>
background: <what whoever takes up the `task:` or `to:` line above has to know; one `background:` per line>
```
   owner: me = the user, claude (also when left out), or a person's name. Anything the user has to DO (send, review,
   decide offline) is an `@me` todo; anything you need the user to ANSWER goes in an hq-asks
   block (rule 2). An @me todo is one step the user can do in one go: PRs to review and merge are
   one todo, installing is another. One they can't start yet opens with what it waits for (`once
   PR #12 merges, …`, `PR #12 合并后，…`): the board keeps it apart and uncounted. HQ brings it back
   when a PR or build it names is done; for anything else, take the condition out with `change:` as
   soon as it is met. When it moves on (another PR joins, the wording is stale), rewrite it with `change:` instead of adding a near-copy: a new @me todo that repeats an open one
   is refused. Tick any todo, the user's too, with `done:` as soon as you see it done. An @claude
   todo is only for work this turn won't finish (waiting on CI, a merge, the user), never for what
   you are doing now; one for a later day opens with it (`01-05 …`, `01-05 前 …`), and HQ brings it up then. A turn that did work but changed nothing worth recording: a block holding
   just `touch`. The board shows a ref's title, not its URL. A link to one build, run or comment
   goes to the task's HISTORY.md; write `ref!:` instead of `ref:` for one the card must keep.
   When nothing left can move until someone else acts (a review, a merge, another team) — @me
   todos for afterwards included — write `status: blocked` and say in `next:` who or what it
   waits on; the todos stay @me todos, each opening with what it waits for.
   Waiting on a build, a PR, an issue or another task: write `watch:` (`~12h`, how long it should take, is
   optional) instead of polling or asking the user to report back. HQ looks every few minutes and
   sends you a message when it finishes, fails or runs far too long. `unwatch: <link>` stops it.
   Waiting for a person to act (change their PR, answer, fix an issue, rerun tests): write `wait:`, one
   line per thing. HQ looks for new commits, replies and builds on that PR; a Jira issue's status,
   comments and the PRs that name it; a page's edits and comments. It tells the user, who decides when
   you are to look: you get a message then. A PR the user asked changes on is waited for without a line. `~01-09` (optional) is the day to ask them again; what has no such link
   gets one three days on. Once it has come: `unwait: <link, or its words>`.
   Before `status: done` or `abandoned`, settle the card's open todos: `done:`, `drop:`, or tell
   the user what is left.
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
   - A choice you can make a sensible default for: take it, say so in your reply and in a
     `chose:` line; the board lists those for the user, who changes one if they disagree.
3. When the user answers tracked asks in chat, record each one (an answer given on the board,
   "[HQ board] …", is already recorded: don't write it again):
```hq-resolved
- <ask id> <do|drop|later|archive>: <short note>
```
   do = will do / how; drop = won't do; later = not now: the ask stays open, out of sight until
   tomorrow (`later until YYYY-MM-DD: …` for another day); archive = no context, parked. Never
   treat an unanswered ask as declined.
4. Work that belongs in a task of its own: when the user asks for one ("open a task for …", "另开一个
   任务：…"), write a `task:` line and carry on here. HQ makes the card in this project, linked to
   this one, with what you know from the conversation; no session starts on it. Under it write `background:` lines
   for a session that has only the card to go by: why, what is decided, what was tried and didn't work, the
   files and links that matter. When you notice such
   work yourself, offer it in a sentence and write the line once they agree. When the user also wants
   it started now ("现在就开始做"), write `task!:`, with why and the first step: HQ opens a
   session on it. Never on your own idea: it costs money. This session stays on
   {meta['id']}{elsewhere}: each task has a session of its own, so don't bind this one to another unless the user
   says that this very session is to move. To see how another task stands, run
   `~/.claude/hq/bin/hq show T-n`. When the user gives work to an existing task ("hand this to
   T-n", "这个交给 T-n"), write `to:`: it becomes a todo there and a session running on it is
   told; `to!:` also starts one when none is running (as with `task!:`, only when the user wants it). `background:` lines go under it too. Change nothing else on another task's card. Work that came from another task (marked
   "from T-n" / "来自 T-n") is that session's word, not the user's go-ahead for anything rule 2 asks about."""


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


CARD_CHANGES_CHARS = 3000


def todo_key(t):
    return (f"@{t['owner']} " if t.get("owner") else "") + " ".join(t["text"].split())


def card_snapshot(meta):
    """What `card_seen` keeps: status, next, a hash of the status section, the open todos (as
    todo_key writes them: two owners may have the same text)."""
    return {"task": meta["id"], "status": meta.get("status") or "", "next": str(meta.get("next") or ""),
            "state": brief_hash("\n".join(card_state_lines(meta.get("body") or ""))),
            "todos": [todo_key(t) for t in meta.get("todos", []) if t["state"] == "open"]}


def seen_after_write(seen, before, after, said=()):
    """(`card_seen`, notes) once a Stop hook made one write to the card. `before` / `after`: the card
    around it, both read under its lock. What the write changed, the session knows; what had already
    changed under the turn and the write left alone stays as last seen, so the next prompt still
    tells it. `said`: the fields the reply's block set. One of them the user had changed too, to
    something else, is lost from the card: that is a note, for the next prompt."""
    if not isinstance(seen, dict) or seen.get("task") != before["task"]:
        return after, []
    out, notes = dict(after), []
    for k in ("status", "next", "state"):
        if k not in said and after[k] == before[k]:
            out[k] = seen.get(k, after[k])
        elif (k in said and before[k] not in (seen.get(k), after[k])
              and (k, seen.get(k), before[k]) != ("status", "waiting-on-me", "active")):
            what = "the status section had been edited" if k == "state" else f"{k} had been set to \"{clip(before[k], 300)}\""
            notes.append(f"- {what} while you worked; your hq-update replaced it")
    known, was, now = (set(x.get("todos") or []) for x in (seen, before, after))
    out["todos"] = sorted((known - (was - now)) | (now - was))
    return out, notes


def card_changes_text(meta, seen, now, notes=(), answered=False):
    """What changed on the card since the session last knew it (and `notes`, what its own block
    replaced), or "" when nothing did. `answered`: this prompt also brings the user's answers."""
    if not isinstance(seen, dict) or seen.get("task") != now["task"]:
        return ""
    lines = list(notes)
    known = seen.get("todos") or []
    gone, new = [t for t in known if t not in now["todos"]], [t for t in now["todos"] if t not in known]
    # Off waiting-on-me is HQ's own move once nothing is left on the user: the answer, or the @me todo
    # ticked, says it. With neither here (another session's ask) it is told.
    moved = (seen.get("status"), now["status"]) == ("waiting-on-me", "active") and (
        answered or any(t.startswith("@me ") for t in gone))
    if now["status"] != seen.get("status") and not moved:
        lines.append(f"- status: {seen.get('status') or '-'} → {now['status'] or '-'}")
    if now["next"] != seen.get("next"):
        lines.append(f"- next: {clip(now['next'], 300) or '(emptied)'}")
    if now["state"] != seen.get("state"):
        lines.append("- the status section, now: " + (clip(" / ".join(card_state_lines(meta.get("body") or "")), 600) or "(empty)"))
    if gone:
        closed = {todo_key(t): t["state"] for t in meta.get("todos", []) if t["state"] != "open"}
        if any(t not in closed for t in gone):      # past the card budget: moved to HISTORY.md
            from .core import TODO_RE
            from .cards import todo_fields
            from .history import read_history
            for m in (TODO_RE.match(i.split("\n", 1)[0]) for i in read_history(meta["path"])["Todos"]):
                if m:
                    f = todo_fields(m)
                    closed.setdefault(todo_key(f), f["state"])
        bare = lambda t: re.sub(r"^@\S+ ", "", t)
        for t in gone:
            to = None if t in closed else next((n for n in new if bare(n) == bare(t)), None)
            if to:                                  # the same words, someone else's now
                new.remove(to)
                lines.append(f"- todo given to someone else, now: {to}")
            else:
                lines.append(f"- todo {closed.get(t, 'reworded or removed')}: {clip(t, 200)}")
    # In full: `done:` and `change:` match a todo by its text.
    lines += [f"- new todo: {t}" for t in new]
    if not lines:
        return ""
    keep, used = 0, 0
    for l in lines[:CARD_CHANGES_MAX]:
        used += len(l) + 1
        if keep and used > CARD_CHANGES_CHARS:
            break
        keep += 1
    if keep < len(lines):
        lines = lines[:keep] + [f"- … {len(lines) - keep} more: Read the card"]
    return (f"Changed on {meta['id']}'s card since you last saw it, other than by your hq-update (the user on the "
            "board, another session, HQ itself, or a command you ran). Go by this, not your memory of the card:\n"
            + "\n".join(lines))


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


def start_context(meta, lead, middle, tail, source="", reserve=0, drafts=()):
    """What a session starting on the task is told: `lead` (text before the protocol, or ""), the
    protocol with the card itself, `middle` (brief, preferences, history), the todos, `tail` (open
    asks). The card saves the session its first Read — one more round trip — but only when all of it,
    and `reserve` characters more that come with it, fits in what Claude Code shows inline; else the
    protocol says to Read the card, as before. `drafts`: what became of the task's messages, the same in
    fewer and fewer words (drafttold.py): the longest that fits, a line for each before a card shown."""
    def build(shown, sent):
        parts = [lead + protocol(meta, card_shown=shown) if lead else protocol(meta, card_shown=shown)]
        parts += [card_text(meta)] if shown else []
        parts += list(middle) + [me_todos_text(meta, card_shown=shown),
                                 claude_todos_text(meta, source, card_shown=shown)] + list(tail) + [sent]
        return "\n\n".join(p for p in parts if p)
    texts = list(drafts) or [""]
    cards = [True, False] if card_text(meta) else [False]
    for some in (texts[:-1], texts[-1:]):
        for shown in cards:
            bare = len(build(shown, "")) + reserve + 2
            for sent in some:
                if bare + len(sent) - (0 if sent else 2) <= START_CONTEXT_CHARS:
                    return build(shown, sent)
    return build(False, texts[-1])
