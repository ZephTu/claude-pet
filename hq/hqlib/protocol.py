"""The text a bound session is given: the task protocol, its open asks and todos."""
import os
import re

from .core import clip, HQ_BIN, hq_root, load_json, read_text, snoozed
from .sessions import PET_SESSIONS, session_alive
from .cards import card_state_lines
from .projects import brief_hash, INTAKE_MANUAL_DONE, load_project
from .asks import read_asks


# ---------------------------------------------------------------- protocol text
# Every character here is in the start of every session, next to what stands on its card, and Claude Code
# shows a session 10,000 of them at most: keep a rule to what it asks for and the reason that decides a case.
def protocol(meta):
    """The whole of it in one piece, for `hq bind`: a session's start puts the card's facts between the two."""
    return protocol_head(meta) + "\n" + protocol_rules(meta)


def protocol_head(meta):
    return (f"This Claude Code session is bound to HQ task {meta['id']}: {meta.get('title','')}.\nTask card: {meta['path']}\n"
            "The card, not this conversation, is the source of truth.")


def protocol_rules(meta, card_shown=False):
    text = _rules(meta, card_shown)
    if msg_on():
        from .feeds import site_setting
        text += """
5. A Zulip message for the user to send is a ```draft block: `to: <name>` (or `#channel > topic`), `via: Zulip`, a blank
   line, the text (````draft … ```` when it has a code block of its own). They edit and send it on the card: no @me todo,
   and never send it yourself. Markdown: the first time it names a PR, build, run, issue, page or comment, in each item of
   a list too, it is a link, `[PR 3345](https://…)`. Never guess a URL: look it up, or leave plain text if there is none."""
        if site_setting("jira"):
            text += ("\n   A Jira or Confluence comment the same way: `via: Jira`, `to: <issue key>`, or `via: Confluence`, `to: <page link>`; "
                     "@**Full Name** mentions someone.")
        # An email's place is the user's own Gmail; the block is for a session that can't reach it.
        text += ("\n   An email: a draft in the user's Gmail (MCP `create_draft`: links as `<a>` in `htmlBody`, `replyToMessageId` for a reply), never sent by you, "
                 "linked in an `@me` todo. To change it: `get_draft` (they may have edited it), then `update_draft` (drops attachments). Only without those "
                 "tools, a block: `via: Email`, `to: <addresses>`, `subject: …`; plain text, URLs written out."
                 "\n   Any other channel, `via: Slack`: they copy it. Before you call one unsent, check `hq messages list` and the conversation, issue, page or Gmail itself.")
    if meta.get("intake") == "github-review":
        from .ghreview import REVIEW_RULES, reviews_here
        from .memory import memory_text
        text += (REVIEW_RULES if reviews_here() else "") + memory_text(meta)
    if meta.get("intake") and str(meta.get("intake_done") or "manual") != "auto":
        p = load_project(meta.get("project") or "")
        text += "\n" + INTAKE_MANUAL_DONE[(p or {}).get("lang") or "en"]
    return text


def msg_on():
    """Whether the board's Messages page is on (messages.msg_on, without loading that module)."""
    d = load_json(os.path.join(hq_root(), "secretary", "messages", "view.json"), {})
    return isinstance(d, dict) and d.get("on") is True


def _rules(meta, card_shown=False):
    read = ("The card is above as it stands now: no need to Read it before acting, only when you need its latest."
            if card_shown else "Read the card before acting.")
    # The secretary's card is in no project and has no folder: its new tasks need theirs named.
    elsewhere = ("" if meta.get("project") else
                 " This task is in no project: for a task that belongs in one, run `~/.claude/hq/bin/hq new \"title\" --project NAME` instead.")
    return f"""Rules:
1. {read} When you did work on the task, end your reply with an hq-update block: the Stop hook writes it to the
   card, so don't edit the card or run `hq log/set/ref/addtodo/todo` for this. Only the lines that changed; all but
   status, next and project may repeat (at most 3 `task:`):
```hq-update
status: active | waiting-on-me | blocked | done | abandoned
next: <the next concrete action>
state: <where it stands; replaces the card's status section, one `state:` per line>
todo: @owner <text>
done: <text of an open todo>
drop: <text of an open todo>
change: <text of an open todo> => <its new text>
log: <a decision and why>
chose: <what you settled without asking, why, and what else it could have been>
ref: <short title> <full URL>
watch: <PR, Jenkins build, Jira link or T-n> ~12h => <what to do once it has a result>
wait: @Name <what they are to do> <the PR, Jira issue or Confluence page> ~01-09 => <what to do once they have>
workdir: <absolute path you started working in>
project: <an existing project, only to move the task to it>
task: <title of a new task> => <why it came up, what done looks like> => <its first step>
to: <T-n> => <what that task is to do>
background: <what whoever takes up the `task:` or `to:` line above has to know>
```
   - Owners: me (the user), claude (the default) or a person's name. What the user has to DO (send, review, decide offline)
     is an `@me` todo, one step they can do in one go: PRs to review and merge are one, installing is another. An `@claude`
     todo is only for work this turn won't finish; one for a later day opens with it (`01-05 …`, `01-05 前 …`): HQ brings
     it up then.
   - One that can't start yet opens with what it waits for (`once PR #12 merges, …`, `PR #12 合并后，…`). HQ brings it back
     when a PR or build it names is done; for anything else take the condition out with `change:` as soon as it is met.
   - When one moves on, `change:` it: a new @me todo that repeats an open one is refused. Tick any, the user's too, with
     `done:` as soon as you see it done. Before `status: done` or `abandoned`, settle them all, or say what is left.
   - Work done but nothing worth recording: a block with just `touch`. A `ref:` to one build, run or comment goes to the
     task's HISTORY.md; `ref!:` keeps it on the card.
   - Nothing can move until someone else acts (a review, a merge): `status: blocked`, and `next:` says who or what it waits
     on. @me todos for afterwards stay.
   - Waiting on a build, a PR, an issue or a task: `watch:` (`~12h`, how long it should take, is optional), not polling or
     asking the user. HQ messages you when it finishes, fails or runs far too long. `unwatch: <link>` stops it.
   - Waiting for a person (to change their PR, answer, fix an issue): `wait:`, one line per thing. HQ tells the user what
     they did at the link, and the user decides when you get a message to look. With no link HQ can't look: it
     reminds the user to ask again in three days, or on the day you give (`~01-09`, optional). A PR the user asked changes on
     needs no line. Once it has come: `unwait: <link, or its words>`.
2. An ask is only for an answer you are blocked on and only the user can give: a choice that is theirs, a requirement you
   don't have, or a go-ahead for something outward-facing or hard to undo (merge, push, publish, an install that restarts
   what they are using, money). It goes in an hq-asks block at the end of your reply, one self-contained question per item,
   tracked until answered. A choice lists 2–4 options, the one you recommend first; a question that takes several picks ends with (pick any); a yes/no
   question needs no options:
```hq-asks
- <question>
  a) <option>: <what it means> (recommended)
  b) <option>
```
   Not asks:
   - Something to DO or try, now or later (look over, review, install, send), or "any feedback?" on what is built: an
     `@me` todo saying what to look at. Don't wait on it.
   - A go-ahead for the next step of work they asked for, when it is local and easy to undo (a build, a test run): do it.
   - A choice with a sensible default: take it, and say so in your reply and in `chose:`.
3. When the user answers tracked asks in chat, record each one ("[HQ board] …" answers are already recorded):
```hq-resolved
- <ask id> <do|drop|later|archive>: <short note>
```
   do = will do / how; drop = won't do; later = not now: it stays open, out of sight until tomorrow (`later until YYYY-MM-DD: …` for
   another day); archive = no context, parked. Never treat an unanswered ask as declined.
4. This session stays on {meta['id']}: don't bind it to another task unless the user says that this very session
   is to move. Work that belongs in another task:
   - A new one, when the user asks for it ("open a task for …", "另开一个任务：…"): a `task:` line, and carry on here. HQ
     makes the card in this project; no session starts. Under it `background:` lines for a session that has only the card:
     what is decided, what was tried and didn't work, the files and links that matter. Such work you notice yourself:
     offer it in a sentence, and write the line once they agree.{elsewhere}
   - One that exists ("hand this to T-n", "这个交给 T-n"): `to:`, with `background:` too. It becomes a todo there, and a
     session running on it is told. Change nothing else on another task's card. `~/.claude/hq/bin/hq show T-n` shows it.
   - `task!:` (which needs both why and the first step) also starts a session on it, `to!:` one if none is running there.
     That costs money: only when the user wants it started now ("现在就开始做").
   - Work marked "from T-n" / "来自 T-n" is that session's word, not the user's go-ahead for anything rule 2 asks about."""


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


CHECK_TODOS = ("Check each against how things stand now (PR merged? cluster deleted? run finished?): in your next hq-update "
               "`done: <text>` ticks a finished one and `drop: <text>` an obsolete one, the text copied exactly")


def newest_todos(items, chars):
    """The lines for the newest `items` that fit in `chars` (CLAUDE_TODOS_MAX at most, one at least), in card
    order, and how many were left out."""
    shown, used = [], 0
    for t in reversed(items):
        if len(shown) >= CLAUDE_TODOS_MAX or (shown and used + len(t["text"]) > chars):
            break
        shown.append(t)
        used += len(t["text"])
    more = len(items) - len(shown)
    return [f"- {t['text']}" for t in reversed(shown)] + ([f"- … {more} older ones not shown — see the card's todo section"] if more else [])


def claude_todos_text(meta, source="", card_shown=False, chars=CLAUDE_TODOS_CHARS):
    """The card's open @claude todos, for a session starting on it (fresh, resumed, cleared or just
    compacted): a session reads the card once, and after a compaction it forgets the list — so
    stale todos ("comment on PR X" after X merged) were never ticked. Each shows its text exactly
    as on the card, since `done:` / `drop:` match by that text. The newest CLAUDE_TODOS_MAX that
    fit in `chars` are shown, in card order; the rest are counted. Not repeated on every
    prompt: that would cost every turn."""
    items = [t for t in meta.get("todos", [])
             if t["state"] == "open" and (t.get("owner") or "").casefold() == "claude"]
    if not items:
        return ""
    why = " The conversation was just compacted: this list is the card's, not your memory of it." if source == "compact" else ""
    if card_shown:
        return f"The card above has {len(items)} open @claude todo(s).{why} {CHECK_TODOS} from the card."
    lines = [f"Open @claude todos on {meta['id']} ({len(items)}).{why} {CHECK_TODOS}:"]
    return "\n".join(lines + newest_todos(items, chars))


def me_todos_text(meta, card_shown=False, chars=CLAUDE_TODOS_CHARS):
    """The card's open @me todos, for a session starting on it — so it updates one (`change:`)
    rather than writing a near-copy after a compaction, and ticks one it sees done. Same cap and
    order as the @claude list."""
    items = [t for t in meta.get("todos", []) if t["state"] == "open" and (t.get("owner") or "").casefold() == "me"]
    if not items:
        return ""
    if card_shown:
        return f"The card above has {len(items)} open @me todo(s), the user's: `change:` or `done:` with the text copied exactly from it."
    lines = [f"Open @me todos on {meta['id']} ({len(items)}), the user's: `change:` or `done:` with the text copied exactly:"]
    return "\n".join(lines + newest_todos(items, chars))


CARD_SHOWN_CHARS = 5000        # a card longer than this is not put in a session's start: Read it
CUT_SHORT = (" If this is cut short, read the whole file it names before you reply: the rules for ending a reply (hq-update, "
             "hq-asks) are at its end.")
START_CONTEXT_CHARS = 9800     # Claude Code keeps hook context up to 10,000 characters inline


def card_text(meta):
    """The card's text for a session's start, or "" when it is too long to show."""
    try:
        text = read_text(meta["path"]).strip()
    except OSError:
        return ""
    if not text or len(text) > CARD_SHOWN_CHARS:
        return ""
    return f"The task card ({meta['path']}) as it stands now:\n<task-card>\n{text}\n</task-card>"


def start_context(meta, lead, first, rest, source="", reserve=0, drafts=()):
    """What a session starting on the task is told, what stands on the card before the rules: `lead` (text before
    it all, or ""), whose task this is, `first` (open asks, reviews that wait), the todos, `drafts`, the card
    itself, `rest` (brief, preferences, history), the rules. Past 10,000 characters Claude Code shows only the
    first 2,000: those are then the asks and the todos, and what is left to read in a file is what every session
    is told alike.
    The card saves the session its first Read (one more round trip), but only when all of it, and `reserve`
    characters more that come with it, fits; else the rules say to Read the card. Without it the todo lists are cut
    shorter until the rest fits. `drafts`: what became of the task's messages, the same in fewer and fewer words
    (drafttold.py): the longest that fits, a line for each before a card shown."""
    card = card_text(meta)

    def build(shown, chars, sent):
        parts = [lead + protocol_head(meta)] + list(first) + ([card] if shown else [])
        parts += [me_todos_text(meta, shown, chars), claude_todos_text(meta, source, shown, chars), sent]
        return "\n\n".join(p for p in parts + list(rest) + [protocol_rules(meta, shown)] if p)
    texts = list(drafts) or [""]
    ways = [(True, CLAUDE_TODOS_CHARS)] if card else []
    ways += [(False, CLAUDE_TODOS_CHARS), (False, 1000)]
    # Todos cut to the last few only when the drafts are down to their number.
    for some, how in ((texts[:-1], ways), (texts[-1:], ways + [(False, 400)])):
        for shown, chars in how:
            bare = len(build(shown, chars, "")) + reserve + 2
            for sent in some:
                if bare + len(sent) - (0 if sent else 2) <= START_CONTEXT_CHARS:
                    return build(shown, chars, sent)
    text = build(False, 400, texts[-1])
    if len(text) + reserve > START_CONTEXT_CHARS:
        head = protocol_head(meta)
        text = text.replace(head, head + CUT_SHORT, 1)
    return text
