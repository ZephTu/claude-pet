"""Messages: Zulip conversations waiting for the user, and what they send from the board: replies, and
comments on Jira issues and Confluence pages."""
import collections
import contextlib
import datetime as dt
import difflib
from .compat import fcntl
import hashlib
import json
import os
import re
import shutil
import time

from .core import (
    atomic_write, clip, die, hq_blocks, hq_root, load_json, LOCK_DIR, now_iso, OPEN_STATUSES, ts_seconds,
)
from .cards import card_paths, find_card, parse_card, secretary_task_id, set_fields
from .protocol import msg_on
from .msgtask import match, named, NEEDS_URL, plain, PR_RE as MSG_PR_RE, quoted, start_text, task_rows, tell_text, URL_CHAR
from .comments import (
    atlassian_conf, COMMENT_MAX_CHARS, COMMENT_NAMES, comment_look_up, comment_people, comment_post, Unsure,
)
from .ghreview import review_drafted, review_ended, REVIEW_MAX_CHARS, review_post, review_target, reviews_here, SHA_RE, verdict_of
from .memory import draft_done
from .drafttold import draft_logged, draft_unlogged
from .feeds import (
    feed_configured, feed_open, feed_since, FeedError, site_setting, zulip_conf, zulip_conversations, zulip_get, zulip_read,
)


# ---------------------------------------------------------------- messages
# The board's Messages page. `hq messages fetch` reads what came in on Zulip (no model is run) and
# keeps each conversation, with the task it is about (msgtask.py). `hand` gives it to that task: it
# returns what to tell the session, which the board or the pet delivers, and the conversation remembers
# whom it went to (`hands`), so that the session's reply finds its way back. What is to be sent is a
# draft: written by the user, or by a session (a ```draft block with `via: Zulip` in its reply, taken by
# the Stop hook).
# A session's draft may also be a comment (`via: Jira`, `via: Confluence`): its "ch" says so, and it goes
# out once its issue or page has been looked up, so that the card shows the title (comments.py). Or an
# email (`via: Email`), which nothing here sends: the board opens it in Gmail, filled in, and the user
# says when it has gone out. Or a review of a pull request (`via: GitHub`, ghreview.py): how it goes out, a
# request for changes or a comment, is the button the user clicks. Those are taken with the page off too.
# Any other `via:` ("Slack") is a draft HQ can't send ("ch": "other"): the user copies it, and says when it
# has gone out, as they may of any but a review (`mailed`; "hand" on the draft).
#
# Sending is the user's alone. `queue` starts a countdown and `send` posts, only once it has run out;
# both refuse inside a Claude Code session. That keeps a session from sending by mistake. It is no
# wall: a program run as the user can read the same zuliprc.
#
# <root>/secretary/messages/ (files only the user can read):
#   state.json  {on, me, site, last_id, last_scan, error, users, last, auto: {task: since}, convs: {key: …}, drafts: […]}
#   view.json   what the board shows, written with every change, so that reading it runs nothing
#   img/        pictures from the messages, a folder a conversation
MSG_FIRST_HOURS = 72           # how far back the first fetch looks
MSG_KEEP_DAYS = 30             # a conversation quiet this long is forgotten
MSG_KEEP_SENT_DAYS = 7         # and a draft that was sent or dropped
MSG_KEEP_MSGS = 60             # messages kept of a conversation
MSG_SHOW_MSGS = 20             # …and shown on the board
MSG_SHOW_CHARS = 4000          # of one message
MSG_SHOW_HANDLED = 20
MSG_REREAD = 200               # messages a fetch looks at again, for edits
MSG_MAX_CHARS = 10000          # Zulip cuts a longer message short without saying so
MSG_DELAY = 8                  # seconds between the click and the message going out
MSG_LATE = 15                  # a countdown nobody finished in this time (the pet quit, the Mac slept): not sent
MSG_STUCK = 180                # still "sending" after this long: whoever was sending is gone
MSG_DROP_SENT = 3600           # the words of a draft dropped up to this long before are taken for it having been sent
MSG_IMG_SECONDS = 60           # one fetch spends on pictures; the rest are left to the next
MSG_IMG_TRIES = 3
MSG_IMG_MAX = 10 * 1024 * 1024
MSG_IMG_TYPES = ((b"\x89PNG\r\n\x1a\n", ".png"), (b"\xff\xd8\xff", ".jpg"), (b"GIF87a", ".gif"), (b"GIF89a", ".gif"))
MSG_UPLOAD_RE = re.compile(r"\[([^\]\n]*)\]\((?:https?://[^/\s)]+)?/?(user_uploads/[^\s)]+)\)")
MSG_DRAFT_KEYS = {"to": "to", "收件人": "to", "发给": "to", "via": "via", "channel": "via", "渠道": "via",
                  "subject": "subject", "主题": "subject", "标题": "subject", "cc": "cc", "抄送": "cc", "bcc": "bcc", "密送": "bcc",
                  "verdict": "verdict", "结论": "verdict", "commit": "commit"}   # board.js, DRAFT_KEYS
MSG_VIA = {"zulip": None, "email": "email", "e-mail": "email", "mail": "email", "gmail": "email", "邮件": "email",
           "github": "github", **{ch: ch for ch in COMMENT_NAMES}}      # a draft's "ch"
MSG_NAMES = {**COMMENT_NAMES, "email": "email", "github": "GitHub"}
MSG_AGAIN = 0.8               # how alike a version is to the one that went out while the session was writing
MSG_AGAIN_WORDS = 8           # …and how many words it adds at most
MSG_SAME_BREATH = 5 * 60      # s before a request: said together with it
MSG_ASK_MSGS = 20
MSG_REVIEW_EXTRA = {
    "zh": """

这个 PR 是同事在 Zulip 上找我看的。{talk}

审完后，在回复里写一条发给对方的消息草稿，用对方的语言，简短说清结论和要改的地方，提到的 PR、构建、Jira 单都写成 Markdown 链接（如 [PR 3345](https://…)，网址不要猜），格式如下（正文里有代码块时，外层用四个反引号）。HQ 会把它放进看板上这个任务的任务卡，我改完自己发，你不要发：
```draft
to: {to}
via: Zulip

<消息正文>
```""",
    "en": """

A colleague asked for this review on Zulip. {talk}

When the review is done, put a draft of the message to them in your reply: in their language, short, with the outcome and what to change, every PR, build and issue it names a Markdown link ([PR 3345](https://…), never a guessed URL), in the form below (four backticks around it when the text has a code block). HQ puts it on this task's card on the board, where I edit and send it myself. Don't send it:
```draft
to: {to}
via: Zulip

<the message>
```""",
}


def msg_dir():
    return os.path.join(hq_root(), "secretary", "messages")


def msg_state():
    d = load_json(os.path.join(msg_dir(), "state.json"), {})
    d = d if isinstance(d, dict) else {}
    for k, t in (("convs", dict), ("drafts", list), ("users", dict), ("auto", dict)):
        if not isinstance(d.get(k), t):
            d[k] = t()
    return d


@contextlib.contextmanager
def msg_edit():
    """The state, to change: read, changed and written under one lock. Never held over the network
    or a model."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "messages.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            st = msg_state()
            msg_settle(st)
            yield st
            msg_prune(st)
            os.makedirs(msg_dir(), mode=0o700, exist_ok=True)      # other people's words: for the user only
            atomic_write(os.path.join(msg_dir(), "state.json"), json.dumps(st, ensure_ascii=False, indent=1) + "\n")
            atomic_write(os.path.join(msg_dir(), "view.json"), json.dumps(msg_view(st), ensure_ascii=False) + "\n")
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def msg_over(c):
    """Up to which message the user wants no more of any of it: "nothing to do" was clicked (prtalk.py). Not kept
    before that module was there: then what was dealt with last, when that click did it."""
    if "over" in c or "was" not in c:
        return c.get("over") or 0
    return (c.get("done") or 0) if c.get("done") == c.get("read") else c["was"] or 0


def msg_settle(st):
    """Sends that will never finish (the pet quit during the countdown, or while posting) are drafts again."""
    now = time.time()
    for c in st["convs"].values():
        if "was" in c:
            c["over"] = msg_over(c)
    msg_unwait(st)
    for d in st["drafts"]:
        if d["state"] == "queued" and d["send_at"] < now - MSG_LATE:
            msg_unsent(st, d, err={"kind": "stopped"})
        elif d["state"] == "sending" and (ts_seconds(d.get("sending")) or 0) < now - MSG_STUCK:
            msg_unsent(st, d, err={"kind": "unsure", "text": "stopped while sending"})


def msg_unsent(st, d, **more):
    """A send that didn't come about: it is a draft again, and so is the version of it that was put aside for it
    (take_drafts), until that one is sent after all (msg_sending)."""
    d.update(state="draft", send_at=None, **more)
    for x in st["drafts"]:
        if x.get("again") == d["id"] and x["state"] == "dropped":
            x.update(state="draft", ended=None, again=None, held=d["id"], back=now_iso())


def msg_sending(st, d):
    """It goes out, or did: the version put aside for it before, and not touched since, is again."""
    for x in st["drafts"]:
        if x.get("held") == d["id"] and x["state"] == "draft" and not x.get("edited"):
            x.update(state="dropped", ended=now_iso(), again=d["id"], held=None)


def msg_unwait(st):
    """A wait for messages dealt with since is over for good: putting the conversation back, or another
    message, must not bring it back. Nor must an edit taken back: they look at it first."""
    for c in st["convs"].values():
        w = msg_wait(c)
        if c.get("wait") and not w:
            del c["wait"]
        elif w and w.get("off") and not c["wait"].get("off"):
            c.update(wait=w, held=last_in(c))


def msg_prune(st):
    msg_unwait(st)
    old = time.time() - MSG_KEEP_DAYS * 86400
    for key, c in list(st["convs"].items()):
        if c["msgs"] and c["msgs"][-1]["ts"] >= old:
            continue
        del st["convs"][key]
        shutil.rmtree(msg_img_dir(key), ignore_errors=True)
    cut = time.time() - MSG_KEEP_SENT_DAYS * 86400
    st["drafts"] = [d for d in st["drafts"] if d["state"] not in ("sent", "dropped")
                    or (ts_seconds(d.get("ended") or d["at"]) or 0) >= cut]


# ---- conversations
def last_in(c):
    """The id of the newest message from someone else."""
    return max((m["id"] for m in c["msgs"] if not m.get("me")), default=0)


def msg_cut(c):
    """What the user has dealt with: messages up to this id are shown folded."""
    top = last_in(c)
    return max([c.get("done") or 0] + [m["id"] for m in c["msgs"] if m.get("me") and m["id"] < top])


def msg_answers(c, d, mid):
    """Whether a draft in this conversation answers that message: one the user had not dealt with, and seen."""
    return (d["cut"] if "cut" in d else msg_cut(c)) < mid <= (d.get("seen") or 0)


def msg_handled(c):
    return last_in(c) <= (c.get("done") or 0)


def msg_conv(st, key):
    c = st["convs"].get(key)
    if not c:
        die(f"no conversation {key}")
    return c


def msg_prs(c):
    """The PRs linked in the messages not dealt with yet, newest first, with the task reviewing each."""
    out = {}
    cut = msg_cut(c)
    for m in reversed(c["msgs"]):
        if m["id"] <= cut or m.get("me"):
            continue
        for repo, n in MSG_PR_RE.findall(m["text"]):
            key = f"{repo}#{n}"
            out.setdefault(key.lower(), {"key": key, "n": int(n), "url": f"https://github.com/{repo}/pull/{n}",
                                         "task": ((c.get("reviews") or {}).get(key.lower()) or {}).get("task")})
    return list(out.values())[:3]


def msg_new(c, upto=None):
    """The messages from others not dealt with yet (up to one of them)."""
    cut = msg_cut(c)
    return [m for m in c["msgs"] if not m.get("me") and m["id"] > cut and (upto is None or m["id"] <= upto)]


def msg_hand_now(c):
    """The task the conversation is with now, as {task, seen, cut, at}: none once something new came in."""
    top = last_in(c)
    now = [dict(h, task=t) for t, h in (c.get("hands") or {}).items() if h["seen"] >= top]
    return max(now, key=lambda h: ts_seconds(h["at"]) or 0, default=None)


def msg_words(c, upto):
    """Stands for what the new messages up to that one say: another once one is edited or deleted."""
    return hashlib.sha256(json.dumps([[m["id"], m["text"]] for m in msg_new(c, upto)]).encode()).hexdigest()[:16]


def msg_wait(c):
    """What the user handed over while the task's session was stopped on a prompt in its terminal, still to
    be told: {id, task, session, seen, words, do, note, url, lang, at, closed?}. `off`: why it is the user's again
    (WAIT_OFF). None when they have dealt with those messages since."""
    w = c.get("wait")
    if not w or not msg_new(c, w["seen"]) or any(h["seen"] >= w["seen"] for h in (c.get("hands") or {}).values()):
        return None
    # What they said yes to is what they read.
    return w if w.get("off") or w.get("words") == msg_words(c, w["seen"]) else dict(w, off="changed")


def msg_waits(c):
    w = msg_wait(c)
    return w if w and not w.get("off") else None


def msg_last_task(st, c):
    """The task the user last dealt with this conversation from: a message sent, or one handed over."""
    was = [(ts_seconds(h["at"]) or 0, t) for t, h in (c.get("hands") or {}).items()]
    was += [(ts_seconds(d.get("ended")) or 0, d["task"]) for d in st["drafts"]
            if d.get("key") == c["key"] and d["state"] == "sent" and d.get("task")]
    return max(was, default=(0, None))[1]


def msg_about(st, c, rows, upto=None):
    return match(msg_new(c, upto), msg_last_task(st, c), rows)


def msg_shown(m):
    out = {k: m[k] for k in ("id", "ts", "who", "text", "images", "me", "edited") if m.get(k)}
    if len(m["text"]) > MSG_SHOW_CHARS:
        out["text"] = m["text"][:MSG_SHOW_CHARS] + "…"
    return out


def draft_open(d):
    return d["state"] not in ("sent", "dropped")


def text_hash(s):
    """board.js's hashText of a text, runs of white space in it taken as one space (messages.js, mxFlat)."""
    b = re.sub(r"[ \t\n\r\f\v\u00a0\u3000]+", " ", s).strip(" ").encode("utf-16-le", "surrogatepass")
    h, out = 0, ""
    for i in range(0, len(b), 2):
        h = (h * 31 + b[i] + (b[i + 1] << 8)) & 0xFFFFFFFF
    while h or not out:
        h, r = divmod(h, 36)
        out = "0123456789abcdefghijklmnopqrstuvwxyz"[r] + out
    return out


def msg_view(st):
    """What the board shows."""
    convs, handled, rows = [], [], None
    for c in sorted(st["convs"].values(), key=lambda c: c["msgs"][-1]["ts"], reverse=True):
        head = {"key": c["key"], "name": c["name"], "kind": c["kind"], "url": c["url"], "ts": c["msgs"][-1]["ts"]}
        if msg_handled(c):
            m = c["msgs"][-1]
            handled.append(dict(head, text=clip(m["text"], 120), me=bool(m.get("me"))))
            continue
        cut = msg_cut(c)
        seen = max(c.get("read") or 0, cut)
        hand = msg_hand_now(c)
        if hand:
            head["hand"] = {k: hand[k] for k in ("task", "at", "auto", "left") if hand.get(k)}
        else:
            rows = task_rows() if rows is None else rows
            head.update(msg_about(st, c, rows))
            wait = msg_wait(c)
            if wait:
                head["wait"] = {k: wait[k] for k in ("id", "task", "session", "seen", "do", "note", "url", "at", "off") if wait.get(k)}
        convs.append(dict(head, cut=cut, new=sum(1 for m in c["msgs"] if not m.get("me") and m["id"] > seen),
                          msgs=[msg_shown(m) for i, m in enumerate(c["msgs"], MSG_SHOW_MSGS - len(c["msgs"])) if i >= 0 or m["id"] > cut], prs=msg_prs(c)))
    drafts, sent, dropped = [], [], []
    for d in sorted(st["drafts"], key=lambda d: d["n"], reverse=True):
        row = {k: d.get(k) for k in ("id", "name", "to", "key", "body", "by", "task", "state", "send_at", "err", "at", "ended", "ch", "link",
                                   "subject", "cc", "bcc", "opened", "via", "hand", "again", "gone", "suggested", "verdict", "commit", "session")
               if d.get(k) is not None}
        # What the session wrote, for its block in the conversation to show what became of it (messages.js,
        # mxBlockDraft): the text as a hash, and where it asked for it to go when that reads otherwise now.
        if d.get("by") == "session":
            first = d.get("first") or d["body"]
            now = {"asked": d.get("name"), **({"first_subject": d.get("subject")} if d.get("ch") == "email" else {})}
            row.update({k: d[k] for k in now if d.get(k) and d[k] != now[k]}, was=text_hash(first))
            if first != d["body"] or (d.get("ch") == "email" and any(k in row for k in now)):
                row["changed"] = True
        if d["state"] in ("sent", "dropped"):
            row["body"] = clip(d["body"], 200)
        if d["state"] == "sent":
            sent.append(row)
        elif d["state"] == "dropped" and "was" in row:
            dropped.append(row)
        elif draft_open(d):
            c = st["convs"].get(d.get("key") or "")
            late = [m for m in c["msgs"] if not m.get("me") and m["id"] > (d.get("seen") or 0)] if c else []
            if late:
                row["late"] = {"n": len(late), "text": clip(late[-1]["text"], 200)}
            since = ts_seconds(d.get("from") or d["at"]) or 0
            fixed = [m for m in c["msgs"] if int(m.get("taken") or 0) > since and msg_answers(c, d, m["id"])] if c else []
            if fixed:
                row["fixed"] = {"n": len(fixed), "text": clip(fixed[-1]["text"], 200)}
            drafts.append(row)
    # Never turned on (a review's draft made this file): the pet says whether there is a zuliprc to do it with.
    unused = {} if st.get("on") is True or st.get("last_scan") else {"unused": True}
    return {**unused, "on": st.get("on") is True, "site": st.get("site"), "email": st.get("email"), "last_scan": st.get("last_scan"), "error": st.get("error"),
            "auto": sorted(st["auto"]), "convs": convs, "handled": handled[:MSG_SHOW_HANDLED], "drafts": drafts, "sent": sent, "dropped": dropped}


# ---- fetching
def msg_img_dir(key):
    return os.path.join(msg_dir(), "img", hashlib.sha256(key.encode()).hexdigest()[:16])


def zulip_picture(conf, path, dest):
    """Saves an uploaded picture as dest + its extension, and returns that path; None when it isn't a
    picture (the message still shows, with its link). Raises FeedError or OSError when it can't be read."""
    import http.client
    import urllib.parse
    if not re.search(r"\.(png|jpe?g|gif|webp)$", path, re.I):
        return None
    try:
        # A link that works without the key, for a minute: /user_uploads itself takes only a browser's login.
        url = zulip_get(conf, urllib.parse.quote(urllib.parse.unquote(path))).get("url") or ""
        if not url.startswith("/"):
            return None
        with feed_open(conf["site"] + url, conf["email"], conf["key"]) as r:
            data = r.read(MSG_IMG_MAX + 1)
    except (ValueError, http.client.HTTPException) as e:
        raise FeedError(str(e))
    ext = next((e for sig, e in MSG_IMG_TYPES if data.startswith(sig)), None)
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        ext = ".webp"
    if not ext or len(data) > MSG_IMG_MAX:
        return None
    os.makedirs(os.path.dirname(dest), mode=0o700, exist_ok=True)
    atomic_write(dest + ext, data)
    return dest + ext


def msg_who(c, me):
    """A conversation's name, kind and where a reply to it goes."""
    m = c["msgs"][0]
    if m.get("type") == "stream":
        name, topic = m.get("display_recipient") or "", m.get("subject") or ""
        return f"#{name} > {topic}", "channel", {"type": "channel", "id": m.get("stream_id"), "name": name, "topic": topic}
    people = [r for r in m.get("display_recipient") or [] if isinstance(r, dict)]
    others = sorted((r for r in people if r.get("id") != me), key=lambda r: r.get("id", 0))
    return (", ".join(r.get("full_name") or r.get("email") or "?" for r in others), "group" if len(others) > 1 else "dm",
            {"type": "dm", "ids": [r.get("id") for r in others]})


def msg_uploads(text):
    """The pictures a message names, still to be read: msg_pictures."""
    paths = [path for _, path in MSG_UPLOAD_RE.findall(text)[:6] if re.search(r"\.(png|jpe?g|gif|webp)$", path, re.I)]
    return [[i, path, 0] for i, path in enumerate(paths)]


def msg_fetch():
    """Reads what came in since the last fetch. A conversation the user answered in Zulip itself is
    dealt with. Returns {"new": conversations with something new}."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "messages-fetch.lock"), "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return {"new": 0, "busy": True}
        try:
            try:
                return _msg_fetch()
            finally:
                msg_look_up()       # after Zulip: a Jira that doesn't answer holds nothing up
        except FeedError as e:
            err = str(e)
            with msg_edit() as st:
                st["error"] = err
            raise
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def _msg_fetch():
    conf = zulip_conf()
    st = msg_state()
    me = zulip_get(conf, "users/me").get("user_id")
    same = st.get("me") == me and st.get("site") == conf["site"]
    known = dict(st["users"]) if same else {}
    after = st.get("last_id") if same and isinstance(st.get("last_id"), int) else None
    msgs, last = zulip_read(conf, me, after, feed_since(MSG_FIRST_HOURS), known, only=["dm"])
    got = []
    for c in zulip_conversations(conf, msgs, me):
        name, kind, to = msg_who(c, me)
        if kind != "channel" and not to["ids"]:
            continue                    # a note to self
        rows = []
        for m in c["msgs"]:
            text = str(m.get("content") or "")
            row = {"id": m["id"], "ts": m.get("timestamp", 0), "me": m.get("sender_id") == me,
                   "who": m.get("sender_full_name") or m.get("sender_email") or "?", "text": text, "images": []}
            if m.get("last_edit_timestamp"):
                row["edited"] = m["last_edit_timestamp"]
            if msg_uploads(text) and not row["me"]:
                row["pics"] = msg_uploads(text)
            rows.append(row)
        got.append({"key": c["key"], "name": name, "kind": kind, "to": to, "url": c["url"], "msgs": rows})
    new, went, typed = 0, [], {}
    with msg_edit() as st:
        out = {d["id"] for d in st["drafts"] if d["state"] == "sent"}
        if not same:
            # Another account or server: its people and messages are others'. Drafts stay, their text is the
            # user's; whom they were for is looked up again.
            st["convs"] = {}
            for d in st["drafts"]:
                if d["state"] in ("draft", "queued") and not d.get("ch"):
                    if d["state"] == "queued":
                        msg_unsent(st, d)
                    d.update(to=None, key=None, err=None)
        for g in got:
            c = st["convs"].get(g["key"])
            if not c:
                if all(m["me"] for m in g["msgs"]):
                    typed[g["key"]] = [m for m in g["msgs"] if not msg_posted(st, g, m)]
                    continue
                c = st["convs"][g["key"]] = {"key": g["key"], "msgs": []}
            c.update({k: g[k] for k in ("name", "kind", "to", "url")})
            have = {m["id"] for m in c["msgs"]}
            add = [m for m in g["msgs"] if m["id"] not in have]
            c["msgs"] = sorted(c["msgs"] + add, key=lambda m: m["id"])[-MSG_KEEP_MSGS:]
            new += any(not m["me"] for m in add)
            # Answered in Zulip itself: what came before the answer was read there. A message this page sent
            # says nothing of the kind: something may have come in just before it, not seen by the user yet.
            typed[c["key"]] = [m for m in add if m["me"] and not msg_posted(st, c, m)]
            own = [m["id"] for m in typed[c["key"]]]
            if own:
                c["done"] = max([c.get("done") or 0] + [m["id"] for m in c["msgs"] if not m["me"] and m["id"] < max(own)])
        st.update(me=me, site=conf["site"], email=conf["email"], last_id=last, users=known, last_scan=now_iso(), error=None)
        went = [dict(d) for d in st["drafts"] if d["state"] == "sent" and d["id"] not in out]
    msg_reread(conf)
    msg_resolve_open(conf)
    if any(typed.values()):         # once it is known whom each draft is for
        with msg_edit() as st:
            went += msg_wrote(st, typed)
    for d in went:
        draft_logged(d)
    msg_pictures(conf)
    return {"new": new}


def msg_reread(conf):
    """Takes in what was edited or deleted on Zulip since it was read: the fetch itself only reads what
    is newer. One request for the messages on hand, those still to be dealt with first. An edit brings
    back nothing that was dealt with, as in Zulip."""
    rows = [(not msg_handled(c), m["id"]) for c in msg_state()["convs"].values() for m in c["msgs"]]
    ids = {i for _, i in sorted(rows, reverse=True)[:MSG_REREAD]}
    if not ids:
        return
    try:
        got = zulip_get(conf, "messages", message_ids=json.dumps(sorted(ids)), apply_markdown="false").get("messages")
    except FeedError:
        return          # the next fetch tries again; a Zulip before 10.0 can't be asked for messages by id
    if not isinstance(got, list) or not got or any(
            not isinstance(m, dict) or m.get("id") not in ids or not isinstance(m.get("content"), str) for m in got):
        return
    got = {m["id"]: m for m in got}
    # What didn't come back was deleted. But a plan that hides old messages leaves those out too, always the
    # oldest: so only what is newer than one that did come back.
    gone, old_pics = {i for i in ids if i not in got and i > min(got)}, []
    with msg_edit() as st:
        for c in st["convs"].values():
            lost = [m for m in c["msgs"] if m["id"] in gone]
            for d in st["drafts"]:
                n = sum(1 for m in lost if not m.get("me") and msg_answers(c, d, m["id"])) if d.get("key") == c["key"] else 0
                if n and d["state"] == "draft":
                    d["gone"] = (d.get("gone") or 0) + n
            c["msgs"] = [m for m in c["msgs"] if m["id"] not in gone]
            old_pics += [p for m in lost for p in m.get("images") or []]
            for m in c["msgs"]:
                now = got.get(m["id"])
                text = now["content"] if now else m["text"]
                if text == m["text"]:
                    continue
                pics = [] if m.get("me") else msg_uploads(text)
                if [p[1] for p in pics] != [p[1] for p in msg_uploads(m["text"])]:
                    old_pics += m.get("images") or []
                    m["images"] = []
                    m.pop("pics", None)
                    if pics:
                        m["pics"] = pics
                m["text"] = text
                if now.get("last_edit_timestamp"):
                    m["edited"] = now["last_edit_timestamp"]
                if not m.get("me"):
                    m["taken"] = time.time()        # a draft from before this answers the old text
    for p in old_pics:
        with contextlib.suppress(OSError):
            os.unlink(p)


def msg_posted(st, c, m):
    """Whether a message of the user's is one this page sent (or may have sent: then it did)."""
    for d in st["drafts"]:
        # By its id where that is known: the same words may be typed in Zulip too.
        if d.get("key") != c["key"] or (d["mid"] != m["id"] if d.get("mid") else d["body"].strip() != m["text"].strip()):
            continue
        if d.get("hand") and not d.get("mid"):
            # Sent by the user themselves around then: this is it, and typed by them all the same.
            if abs(m["ts"] - (ts_seconds(d.get("ended")) or 0)) <= MSG_DROP_SENT:
                d["mid"] = m["id"]
                m.update({"task": d["task"]} if d.get("task") else {})
                return False
            continue
        if d.get("hand"):
            return False
        if d["state"] in ("sending", "sent"):
            d["mid"] = m["id"]
            m.update({"task": d["task"]} if d.get("task") else {})
            return True
        if d["state"] == "draft" and (d.get("err") or {}).get("kind") == "unsure" and m["ts"] >= (ts_seconds(d.get("sending")) or 0) - 60:
            d.update(state="sent", ended=now_iso(), err=None, mid=m["id"])
            msg_sending(st, d)
            c["done"] = max(c.get("done") or 0, d.get("shown") or 0)
            m.update({"task": d["task"]} if d.get("task") else {})
            return True
    return False


def msg_wrote(st, typed):
    """What the user typed in Zulip itself (`typed`: by conversation) to someone a draft is for. The draft's own words: it
    went out. Others: the draft says so (`wrote`), for the session that wrote it to look."""
    went = []
    for key, m in ((k, m) for k, ms in typed.items() for m in ms):
        ds = [d for d in reversed(st["drafts"]) if d.get("key") == key and m["ts"] >= int(ts_seconds(d["at"]) or 0) and (
            d["state"] == "draft" or d["state"] == "dropped" and m["ts"] <= (ts_seconds(d.get("ended")) or 0) + MSG_DROP_SENT)]
        # One still open first, the newest of them; one dropped only when it was put away around then.
        d = next((d for s in ("draft", "dropped") for d in ds if d["state"] == s and d["body"].strip() == m["text"].strip()), None)
        if d:
            d.update(state="sent", ended=dt.datetime.fromtimestamp(m["ts"]).astimezone().isoformat(timespec="seconds"), err=None, mid=m["id"], again=None, held=None)
            for kept in (st["convs"].get(key) or {"msgs": []})["msgs"] if d.get("task") else []:
                if kept["id"] == m["id"]:
                    kept["task"] = d["task"]
            went.append(dict(d))
            continue
        for d in ds:
            if d["state"] == "draft" and d.get("task") and m["id"] > (d.get("wrote") or [0])[0]:
                d["wrote"] = [m["id"], m["ts"]]
    return went


def msg_moved(old, new):
    """A task was continued in another: its drafts go along, for the sessions that did (continuation.py)."""
    if any(d.get("task") == old for d in msg_state()["drafts"]):
        with msg_edit() as st:
            for d in st["drafts"]:
                if d.get("task") == old:
                    d["task"] = new


def msg_pictures(conf):
    """Reads the pictures the messages name, after the messages are saved: slow ones hold nothing up."""
    until = time.time() + MSG_IMG_SECONDS
    # (An edited message's pictures get names of their own: the board keeps a picture by its name.)
    todo = [(c["key"], m["id"], f"-{m['edited']}" if m.get("edited") else "", p) for c in msg_state()["convs"].values() for m in c["msgs"] for p in m.get("pics") or []]
    for key, mid, ver, (i, path, tries) in sorted(todo, key=lambda x: -x[1]):
        if time.time() > until:
            return
        got, again = None, False
        try:
            got = zulip_picture(conf, path, os.path.join(msg_img_dir(key), f"{mid}-{i}{ver}"))
        except (FeedError, OSError):
            again = tries + 1 < MSG_IMG_TRIES
        with msg_edit() as st:
            m = next((m for m in (st["convs"].get(key) or {"msgs": []})["msgs"] if m["id"] == mid), None)
            if not m:
                continue
            m["pics"] = [[j, q, n + (j == i)] for j, q, n in m.get("pics") or [] if j != i or again]
            if not m["pics"]:
                del m["pics"]
            if got:
                m["images"] = sorted(set(m["images"]) | {got})


# ---- who a draft goes to
def msg_norm(s):
    return " ".join(str(s or "").replace("@**", "").replace("**", "").replace("@", "").split()).casefold()


def msg_match(name, people, part=True):
    """The id of the one person called this ({id: name}): the full name, else (`part`) a first name or
    other part only one of them has. A list when it fits several, None when nobody."""
    want = msg_norm(name)
    full = [i for i, n in people.items() if msg_norm(n) == want]
    hits = full or [i for i, n in people.items() if part and want and want in msg_norm(n).split()]
    return hits[0] if len(hits) == 1 else (hits or None)


def msg_target(st, text, people=None):
    """Where `to: <text>` goes: (to, key, name), or (None, None, why not). Without `people` (every
    member, {id: name}), only those in the conversations on hand are known — no network, for the hook —
    and only by their full name: somebody else on Zulip may share a part of it."""
    text = " ".join(str(text or "").split())
    m = re.match(r"^#\s*(.+?)\s*>\s*(.+)$", text)
    if m:
        name, topic = m.group(1).strip("*"), m.group(2).strip("*")
        c = next((c for c in st["convs"].values() if c["kind"] == "channel" and c["to"]["topic"].casefold() == topic.casefold()
                  and c["to"]["name"].casefold() == name.casefold()), None)
        return (c["to"], c["key"], c["name"]) if c else ({"type": "channel", "name": name, "topic": topic}, None, f"#{name} > {topic}")
    # A conversation's own name first: that is what a review is told to write, commas and all.
    named = [c for c in st["convs"].values() if c["kind"] != "channel" and msg_norm(c["name"]) == msg_norm(text)]
    if len(named) == 1:
        return named[0]["to"], named[0]["key"], named[0]["name"]
    known = people
    if known is None:
        known = {c["to"]["ids"][0]: c["name"] for c in st["convs"].values() if c["kind"] == "dm"}
    ids = []
    whole = msg_match(text, known, part=False)      # "Wu, Carol" may be one person
    for name in [text] if whole else [x for x in re.split(r"\s*[,，、;；]\s*", text) if x]:
        hit = msg_match(name, known, part=people is not None)
        if hit is None:
            return None, None, f"nobody called {name}"
        if isinstance(hit, list):
            return None, None, f"{name} could be " + ", ".join(known[i] for i in hit[:5])
        ids.append(hit)
    if not ids:
        return None, None, "no recipient"
    ids = sorted(set(ids))
    return {"type": "dm", "ids": ids}, "dm:" + ",".join(map(str, ids)), ", ".join(known[i] for i in ids)


def zulip_people(conf, me):
    return {u["user_id"]: u.get("full_name") or "" for u in zulip_get(conf, "users").get("members") or []
            if u.get("is_active", True) and not u.get("is_bot") and u.get("user_id") != me}


def msg_resolve_open(conf, only=None):
    """Looks up the drafts whose recipient isn't known yet among everyone on Zulip (`only`: this one,
    and a lookup that fails is an error)."""
    st = msg_state()
    if not any(d["state"] == "draft" and not d.get("ch") and not d.get("to") and d.get("name") and only in (None, d["id"]) for d in st["drafts"]):
        return
    try:
        people = zulip_people(conf, st.get("me"))
    except FeedError:
        if only:
            raise
        return      # the next fetch, or sending it, tries again
    with msg_edit() as st:
        for d in st["drafts"]:
            if d["state"] == "draft" and not d.get("ch") and not d.get("to") and d.get("name") and only in (None, d["id"]):
                msg_address(st, d, d["name"], people)


def msg_look_up(only=None):
    """Looks up the issues and pages of the comments that don't have theirs yet (`only`: this one, and a
    lookup that fails is an error)."""
    todo = [d for d in msg_state()["drafts"] if d.get("ch") in COMMENT_NAMES and d["state"] == "draft" and not d.get("to")
            and (d["id"] == only if only else not d.get("err"))]
    if not todo:
        return
    try:
        conf = atlassian_conf()
    except FeedError:
        if only:
            raise
        return      # sending it says why
    for was in todo:
        to, name, err = None, was["name"], None
        try:
            to, name = comment_look_up(conf, was["ch"], was["name"])
        except FeedError as e:
            if e.code != 404:
                if only:
                    raise
                return          # nor would the others get an answer now: the next fetch tries again
            err = {"kind": "who", "text": str(e)}
        with msg_edit() as st:
            d = msg_draft(st, was["id"])
            if d["state"] == "draft" and not d.get("to") and d["name"] == was["name"]:
                d.update(to=to, name=name, err=err)


def msg_asked(c, task):
    """How a task was last given this conversation (a review started from it, or handed over), or None."""
    was = [r for r in (c.get("reviews") or {}).values() if task and r.get("task") == task and r.get("seen")]
    was += [h for t, h in (c.get("hands") or {}).items() if t == task]
    return max(was, key=lambda r: ts_seconds(r.get("at")) or 0, default=None)


def msg_address(st, d, name, people=None):
    if d.get("ch") == "github":
        to = review_target(name)
        d.update(to=to, key=None, name=to["key"], err=None)
        return
    if d.get("ch"):         # a comment is looked up at the next fetch, or when it is sent; an email's is as written
        d.update(to=None, key=None, name=" ".join(str(name).split()), err=None)
        return
    # A review's reply goes to the conversation that asked for it, whoever else has that name.
    asked = [c for c in st["convs"].values() if msg_norm(c["name"]) == msg_norm(name)
             and msg_asked(c, d.get("task"))]
    if len(asked) == 1:
        to, key, said = asked[0]["to"], asked[0]["key"], asked[0]["name"]
    else:
        to, key, said = msg_target(st, name, people)
    d.update(to=to, key=key, name=said if to else name, err=None if to else {"kind": "who", "text": said})
    # What the user had not seen when it was written: from when the task was given the conversation.
    c = st["convs"].get(key or "")
    if c and not d.get("seen"):
        r = msg_asked(c, d.get("task")) or {}
        d["seen"] = min(last_in(c), r.get("seen") or last_in(c))
        d["cut"] = min(msg_cut(c), r.get("cut", msg_cut(c)))
        if r.get("at"):
            d["from"] = r["at"]
    if not to and people is None:
        d["err"] = None         # not looked up yet


# ---- drafts
def msg_draft(st, did):
    d = next((d for d in st["drafts"] if d["id"] == did.upper()), None)
    if not d:
        die(f"no draft {did}: a newer version may have taken its place; look at it again")
    return d


def draft_add(st, body, by, conv=None, name=None, **extra):
    n = st["last"] = (st.get("last") or 0) + 1
    d = {"id": f"D-{n}", "n": n, "state": "draft", "body": body, "by": by, "at": now_iso()}
    d.update(extra)
    if conv:
        d.update(to=conv["to"], key=conv["key"], name=conv["name"], seen=last_in(conv), cut=msg_cut(conv))
    else:
        msg_address(st, d, name)
    st["drafts"].append(d)
    return d


def mail_norm(s):
    return " ".join(str(s or "").split()).casefold()


def draft_parse(code):
    """A ```draft block: its header lines and the message (board.js, draftView)."""
    lines, meta, i = code.split("\n"), {}, 0
    while i < len(lines):
        m = re.match(r"^\s*([A-Za-z]+|[\u4e00-\u9fff]{2,3})\s*[:：]\s*(.*)$", lines[i])
        k = MSG_DRAFT_KEYS.get(m.group(1).lower()) if m else None
        if not k or k in ("verdict", "commit") and not re.search(r"^\s*(?:via|channel|渠道)\s*[:：]\s*github\s*$", code, re.I | re.M):
            break           # (those two are a review's: in a message to somebody they are its words)
        meta[k] = m.group(2).strip()
        i += 1
    return meta, "\n".join(lines[i:]).strip("\n").rstrip()


# What a draft names: a link, an issue key, PRs and issues by number ("PRs 12 and 13", o/r#12).
# (No \b: there is none between a Chinese character and a letter.)
DRAFT_URL_RE = re.compile(r"https?://[^\s)\]>\u3000-\u9fff\uff00-\uffef]+")
DRAFT_KEY_RE = re.compile(r"(?<![A-Za-z0-9])(?!(?:PR|UTF|SHA|ISO)-)[A-Z][A-Z0-9]+-\d+(?!\d)")
DRAFT_NUM_RE = re.compile(r"(?:(?<![\w./-])([A-Za-z][\w.-]*/[\w.-]+)?#|(?<![A-Za-z0-9])(?:PRs?|pull requests?|issues?)[\s#-]*)"
                          r"(\d+(?:\s*(?:,|/|&|and|or|\u548c|\u3001|\uff0c)\s*#?\d+)*)", re.I)
# The words any two messages to one person share.
DRAFT_COMMON = set("a an and are as at be by can could do for from have hello hey hi i in is it me my of on or please so "
                   "thank thanks that the this to was we will with would you your 你好 您好 谢谢 帮我 我看 看一 一下 麻烦".split())


def draft_refs(s):
    """(what it names as (repository or None, number, key or link), the text without them); "PR 12"
    and the link to it are one."""
    out = set()

    def link(m):
        u = m.group(0).rstrip(".,;:!?")
        pr = re.search(r"([^/]+/[^/]+)/(?:pull|issues)/(\d+)", u)
        key = re.search(r"/browse/([A-Z][A-Z0-9]+-\d+)", u)
        out.add((pr.group(1).casefold(), pr.group(2)) if pr else (None, key.group(1) if key else u.casefold()))
        return " "

    def numbers(m):
        out.update((m.group(1) and m.group(1).casefold(), n) for n in re.findall(r"\d+", m.group(2)))
        return " "

    def key(m):
        out.add((None, m.group(0)))
        return " "
    return out, DRAFT_NUM_RE.sub(numbers, DRAFT_KEY_RE.sub(key, DRAFT_URL_RE.sub(link, str(s))))


def draft_words(s):
    """Its words, in order; Chinese by pairs of characters, as it has no spaces. A lone capital is a
    name ("cluster A")."""
    out = []
    for w in re.findall(r"[\u3400-\u9fff]+|[^\W\u3400-\u9fff]+", s):
        if "\u3400" <= w[0] <= "\u9fff":
            out += [w[i:i + 2] for i in range(max(1, len(w) - 1))]
        else:
            out.append(w if re.fullmatch("[A-HJ-Z]", w) else w.casefold())
    return [w for w in out if w not in DRAFT_COMMON]


def draft_named(old, new):
    """Whether the two name the same thing, None when one of them names nothing."""
    was, now = draft_refs(old)[0], draft_refs(new)[0]
    return any(n == m and (r == q or not r or not q) for r, n in was for q, m in now) if was and now else None


def draft_alike(old, new):
    """How far `new` reads as `old` rewritten, 0 to 1; 0 when it reads as another message to the same
    person. In doubt it is another: two drafts are seen and one dropped, a lost one is not missed."""
    named = draft_named(old, new)
    if named is False:
        return 0
    a, b = draft_words(draft_refs(old)[1]), draft_words(draft_refs(new)[1])
    if not a or not b:
        return 1 if named and a == b else 0
    ops = difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
    swaps = [(a[i:j], b[k:m]) for op, i, j, k, m in ops if op != "equal"]
    # The same sentence about another thing ("the backup doc", "the restore doc"): words swapped one
    # for one, and no more.
    if swaps and all(len(x) == len(y) for x, y in swaps) and not all(re.fullmatch(r"v\d+", w) for x, y in swaps for w in x + y):
        return 0
    alike = sum(j - i for op, i, j, _, _ in ops if op == "equal") / (len(a) * len(b)) ** 0.5
    return alike if alike >= 0.45 else 0


def draft_pairs(old, fresh, alike):
    """{index in fresh: the old draft it is a version of}: the one it is clearly most like, of which it
    is the only version. The others can't be told, and stay."""
    out, claimed = {}, []
    for i, f in enumerate(fresh):
        best = sorted(((alike(d, f), n) for n, d in enumerate(old)), reverse=True)
        if best and best[0][0] and (len(best) == 1 or best[0][0] - best[1][0] >= 0.1):
            out[i] = best[0][1]
            claimed.append(best[0][1])
    return {i: old[n] for i, n in out.items() if claimed.count(n) == 1}


# A word that turns a message round, or a number: with one more or one less it says another thing. In Chinese
# a character of a pair (draft_words).
DRAFT_TURNS = re.compile(r"\d.*|no|not|t|cannot|never|none|nothing|without|except|unless|only|but|instead|wait|stop|hold|revert|undo|cancel|sorry|wrong"
                         r"|actually|correction|ignore|before|until|also|and|.*[\u4e0d\u6ca1\u522b\u52ff\u672a\u975e\u65e0\u9519\u6539\u4f46\u505c\u7b49\u5148\u53ea\u8fd8\u64a4\u53d6].*")


def draft_repeats(old, new):
    """Whether who got `old` learns hardly anything from `new`. Stricter than draft_alike, and in doubt no: such a
    version isn't put before the user. A few words more or less, none in the place of others."""
    (was, a), (now, b) = draft_refs(old), draft_refs(new)
    if not all(any(n == m and (r == q or not r or not q) for r, n in was) for q, m in now) or draft_alike(old, new) < MSG_AGAIN:
        return False
    # (All words here: draft_words leaves out "can", "will" and the like.)
    a, b = ([w for part in re.split(r"\s+", t) for w in re.findall(r"[^\W\u3400-\u9fff]+|[\u3400-\u9fff]", part.casefold())] for t in (a, b))
    turns = lambda ws: collections.Counter(w for w in ws if DRAFT_TURNS.fullmatch(w))
    if turns(a) != turns(b):
        return False
    a, b = draft_words(" ".join(a)), draft_words(" ".join(b))
    ops = [o for o in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes() if o[0] != "equal"]
    added = sum(m - k for _, _, _, k, m in ops)
    return all(op != "replace" for op, *_ in ops) and added <= MSG_AGAIN_WORDS and added * 5 <= len(b)


def draft_again(f, was, since, known):
    """The message `f` is a version of, that the user sent while the session was still writing (its turn began at
    `since`; `known` is what it was told of its drafts)."""
    def went(d):
        return f"{d['id']}:sent" not in known and (d["state"] in ("queued", "sending") or d["state"] == "sent" and since and (ts_seconds(d.get("ended")) or 0) >= int(since))
    sent = [d for d in was if went(d) and all(mail_norm(f[3].get(k)) == mail_norm(d.get(k)) for k in ("cc", "bcc") if k in f[3])
            and any(draft_repeats(t, f[2]) for t in {d["body"], d.get("first") or d["body"]})]
    return sent[-1]["id"] if sent else None


def take_drafts(text, task, sid, aside=None):
    """The drafts in a session's reply (Zulip, Jira, Confluence, email) go under its task, to be sent from there. The same text again is not a
    second draft; a new version takes the place of the one before, unless the user changed, sent or
    dropped that, it reads as another message, or it isn't clear which one it is a version of. One of a
    message that went out meanwhile is kept, but put aside (`again`): draft_again.
    Returns how many went in to be sent; `aside` gets the ids of the others."""
    from .sessions import load_state
    found, on = [], msg_on()
    s = load_state().get(sid) or {}
    since = min([x for x in (s.get("turn_start"), s.get("work_start")) if x], default=0)
    for b in hq_blocks(text, ("draft",)):
        meta, body = draft_parse(b["body"])
        via = meta.get("via", "").casefold()
        ch = MSG_VIA.get(via)
        if ch == "github" and review_target(meta.get("to")):
            if body and reviews_here() and task != secretary_task_id():     # (its window shows none)
                sha = SHA_RE.search(meta.get("commit", "").lower())
                found.append((ch, meta["to"], body, {"suggested": verdict_of(meta.get("verdict")) or "COMMENT", "commit": sha and sha.group(0)}))
        elif body and meta.get("to") and via and on and (via not in MSG_VIA or ch == "github"):
            found.append(("other", meta["to"], body, {"via": clip(meta["via"], 30)}))
        elif body and meta.get("to") and via in MSG_VIA and on and (ch not in COMMENT_NAMES or site_setting("jira")):
            mail = {k: meta.get(k) for k in ("subject", "cc", "bcc")} if ch == "email" else {}
            found.append((ch, meta["to"], body, mail))
    if not found:
        return 0
    def asked(ch, to, mail):    # a short link to a page means another one in other letters; an email is one by its subject too
        return review_target(to)["key"].lower() if ch == "github" else to if ch == "confluence" else (mail_norm(to), mail_norm(mail.get("subject"))) if ch == "email" \
            else (mail_norm(mail.get("via")), msg_norm(to)) if ch == "other" else msg_norm(to)
    def same(f, d):             # the text of an email already there, but to other people, is a new version
        return f[2] in (d["body"], d.get("first")) and all(mail_norm(f[3].get(k)) == mail_norm(d.get(k)) for k in ("cc", "bcc", "suggested") if k in f[3]) \
            and (not f[3].get("commit") or not d.get("commit") or f[3]["commit"].startswith(d["commit"]) or d["commit"].startswith(f[3]["commit"]))
    n = 0
    with msg_edit() as st:
        for ch, who in dict.fromkeys((ch, asked(ch, to, mail)) for ch, to, _, mail in found):
            said = []
            for f in found:
                if (f[0], asked(f[0], f[1], f[3])) == (ch, who) and f not in said:
                    said.append(f)
            mine = [d for d in st["drafts"] if d.get("task") == task and d.get("ch") == ch and asked(ch, d.get("asked"), {"subject": d.get("first_subject"), "via": d.get("via")}) == who]
            fresh = [f for f in said if not any(same(f, d) for d in mine)]
            old = [d for d in mine if d["state"] == "draft" and not d.get("edited") and (d.get("err") or {}).get("kind") != "unsure"
                   and not any(same(f, d) for f in said)]
            def alike(d, f):
                # One email on a subject is the same email whatever its words; and one message written
                # after the session was told of more answers that and what the old one did.
                if len(old) == len(fresh) == 1 and (ch in ("email", "github") or told(d) and draft_named(d["body"], f[2]) is not False):
                    return 1
                return draft_alike(d["body"], f[2])

            def told(d):
                r = msg_asked(st["convs"].get(d.get("key") or "") or {}, task)
                return r if r and r["seen"] > (d.get("seen") or 0) else None
            pairs = draft_pairs(old, fresh, alike)
            for i, (_, to, body, mail) in enumerate(fresh):
                d = pairs.get(i)
                if d and ch == "github":
                    # Under a number of its own: a click on the version still on the screen must not post this one.
                    st["drafts"].remove(d)
                    d = None
                if d:
                    d.update(body=body, first=body, at=now_iso(), **mail)
                    d.pop("wrote", None)
                    d.pop("held", None)
                    if (d.get("err") or {}).get("kind") != "who":
                        d["err"] = None
                    r = told(d)
                    if r:
                        d.update(seen=r["seen"], **{"from": r["at"]})
                        d.pop("gone", None)
                else:
                    went = None if ch == "github" else draft_again(fresh[i], mine, since, s.get("drafts_seen") or ())
                    d = draft_add(st, body, "session", name=to, asked=to, first=body, task=task, session=sid, **({"ch": ch} if ch else {}),
                              **mail, **({"first_subject": mail["subject"]} if ch == "email" else {}))
                    if went:
                        d.update(state="dropped", ended=now_iso(), again=went)
                        if aside is not None:
                            aside.append(d["id"])
                        continue
                n += 1
    if any(f[0] == "github" for f in found) and any(d.get("ch") == "github" and d.get("task") == task and d["state"] == "draft" for d in msg_state()["drafts"]):
        review_drafted(find_card(task))
    return n


def msg_reply(key):
    """An empty draft to a conversation, or the one there is."""
    with msg_edit() as st:
        c = msg_conv(st, key)
        c["read"] = last_in(c)
        d = next((d for d in st["drafts"] if d.get("key") == key and draft_open(d)), None)
        return d or draft_add(st, "", "me", conv=c)


def msg_change(did, text=None, to=None, subject=None):
    with msg_edit() as st:
        d = msg_draft(st, did)
        if d["state"] != "draft":
            die(f"{d['id']} is {d['state']}: it can't be changed now")
        if text is not None and text != d["body"]:
            d.update(body=text, edited=True)
        if d.get("ch") == "email":
            new = {k: " ".join(v.split()) for k, v in (("name", to), ("subject", subject)) if v is not None}
            if any(v != (d.get(k) or "") for k, v in new.items()):
                d.update(new, edited=True)
        elif to is not None and msg_norm(to) != msg_norm(d.get("name")):
            for k in ("seen", "cut", "from", "gone", "wrote"):
                d.pop(k, None)
            msg_address(st, d, to)
        return d


def msg_not_inside():
    if os.environ.get("CLAUDECODE") or os.environ.get("CLAUDE_CODE_SESSION_ID"):
        die("a session can't send messages: put a ```draft block with `via: Zulip` in your reply, and the user sends it "
            "from the board")


def msg_account(st, conf):
    """Whether the state is of the account the zuliprc has now: ids mean other people on another server."""
    return st.get("site") == conf["site"] and st.get("email") == conf["email"]


def msg_queue(did, text=None, to=None, shown=None, verdict=None):
    """Starts the countdown to sending it, with the text and to the person the user saw (`shown`: the
    name on the button). Where the name turns out to be somebody's of another name, or a comment's issue
    or page wasn't known yet, it stays a draft that shows it: they click again."""
    msg_not_inside()
    st = msg_state()
    ch = msg_draft(st, did).get("ch")
    if ch == "email":
        die("an email isn't sent from here: the board opens it in Gmail")
    if ch == "other":
        die("HQ can't send there: copy it, and say `mailed` once you have sent it")
    if ch == "github" and not verdict_of(verdict):
        die("a review goes out as one of --verdict request-changes, comment, approve")
    try:
        conf = None if ch == "github" else atlassian_conf() if ch else zulip_conf()
    except FeedError as e:
        die(str(e))
    if not ch and not msg_account(st, conf):
        die("Zulip hasn't been fetched with this account yet: fetch first, then send")
    d = msg_change(did, text, to)
    if shown is not None and msg_norm(shown) != msg_norm(d.get("name")):
        die(f"this draft goes to {d.get('name')} now, not {shown}: look at it again before sending")
    saw = {k: d.get(k) for k in ("body", "name", "to")}
    if not d["body"].strip():
        die("the message is empty")
    most = REVIEW_MAX_CHARS if ch == "github" else COMMENT_MAX_CHARS if ch else MSG_MAX_CHARS
    if len(d["body"]) > most:
        die(f"the message has {len(d['body'])} characters; {MSG_NAMES.get(ch, 'Zulip')} takes {most}")
    people = None
    try:
        if not d.get("to"):
            msg_look_up(d["id"]) if ch else msg_resolve_open(conf, d["id"])
        if ch in COMMENT_NAMES:
            people = comment_people(conf, d["body"])
    except FeedError as e:
        die(str(e))
    with msg_edit() as st:
        d = msg_draft(st, did)
        if d["state"] != "draft":
            return d
        if d["body"] != saw["body"] or (saw["to"] and d.get("to") != saw["to"]):
            die("the draft changed meanwhile: look at it again before sending")
        if d.get("to") and msg_norm(d["name"]) == msg_norm(saw["name"]) and (not ch or saw["to"] and to is None):
            c = st["convs"].get(d.get("key") or "")
            # edited: from here on it is the user's, and no session's newer version replaces it.
            d.update(state="queued", send_at=time.time() + MSG_DELAY, err=None, edited=True, shown=last_in(c) if c else 0)
            msg_sending(st, d)
            if people:
                d["people"] = people
            if ch == "github":
                d["verdict"] = verdict_of(verdict)
        return d


def msg_unqueue(did):
    with msg_edit() as st:
        d = msg_draft(st, did)
        if d["state"] == "queued":
            msg_unsent(st, d)
        return d            # else too late: it says so itself


def msg_send(did):
    """Posts a draft whose countdown has run out. What Zulip refused stays a draft that says so; when it
    can't be known whether the message arrived, it says that, and nothing is sent again by itself."""
    msg_not_inside()
    ch = msg_draft(msg_state(), did).get("ch")
    try:
        conf, err = None if ch == "github" else atlassian_conf() if ch else zulip_conf(), None
    except FeedError as e:
        conf, err = None, {"kind": "refused", "text": str(e)}
    with msg_edit() as st:
        d = msg_draft(st, did)
        if d["state"] != "queued":
            return d                # taken back, or another one is at it
        left = d["send_at"] - time.time()
        if left > 0:
            die(f"{d['id']} goes out in {left:.0f}s")
        if not err and ch != "github" and not (msg_account(st, conf) if not ch else all(d["to"].get(k) == conf[k] for k in ("site", "email"))):
            err = {"kind": "refused", "text": f"the {COMMENT_NAMES.get(ch, 'Zulip')} account changed"}
            if ch:
                d.update(name=d["to"]["url"] if ch == "confluence" else d["name"], to=None)      # looked up again as the new one
        if err:
            msg_unsent(st, d, err=err)
            return d
        d.update(state="sending", send_at=None, sending=now_iso())
        d = dict(d)
    mid = link = None
    try:
        if ch == "github":
            link = review_post(d["to"], d["body"], d["verdict"], d.get("commit"))
        elif ch:
            link = comment_post(conf, d["to"], d["body"], d.get("people"))
        else:
            mid = zulip_post(conf, d["to"], d["body"])
    except FeedError as e:
        err = {"kind": "refused" if e.code else "network", "text": str(e)}
    except Unsure as e:
        err = {"kind": "unsure", "text": str(e)}
    with msg_edit() as st:
        d = msg_draft(st, did)
        if d["state"] == "sent":
            return d                # it took so long that a fetch found it on Zulip first, and logged it
        if err:
            msg_unsent(st, d, err=err)
            return d
        d.update(state="sent", ended=now_iso(), err=None)
        if mid:
            d["mid"] = mid
        if link:
            d["link"] = link
        c = st["convs"].get(d.get("key") or "")
        if c:
            if mid and all(m["id"] != mid for m in c["msgs"]):
                c["msgs"].append({"id": mid, "ts": int(time.time()), "me": True, "who": "", "text": d["body"], "images": []})
                c["msgs"].sort(key=lambda m: m["id"])
            if d.get("task"):
                for m in c["msgs"]:
                    if m["id"] == mid:
                        m["task"] = d["task"]
            c["done"] = max(c.get("done") or 0, d.get("shown") or 0)       # not what came in since the click
    msg_review_done(d)
    draft_logged(d)
    return d


def msg_review_done(d):
    """A review the user posted, or put away: its card and the duty's memory hear of it."""
    if d.get("ch") == "github":
        review_ended(d)
        draft_done(d)


def zulip_post(conf, to, body):
    """Sends a message as the user. Returns its id."""
    import http.client
    import socket
    import urllib.error
    import urllib.parse
    if to["type"] == "dm":
        form = {"type": "private", "to": json.dumps(to["ids"])}
    else:
        form = {"type": "stream", "to": json.dumps(to["id"]) if to.get("id") else to["name"], "topic": to["topic"]}
    data = urllib.parse.urlencode(dict(form, content=body)).encode()
    try:
        with feed_open(f"{conf['site']}/api/v1/messages", conf["email"], conf["key"], data=data) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        try:
            msg = json.load(e).get("msg") or e.reason
        except (ValueError, AttributeError, OSError, http.client.HTTPException):
            msg = e.reason
        if e.code >= 500:
            raise Unsure(f"HTTP {e.code} {msg}")
        raise FeedError(f"HTTP {e.code} {msg}", code=e.code)
    except (OSError, ValueError, http.client.HTTPException) as e:
        why = getattr(e, "reason", None) or e
        if isinstance(why, (ConnectionRefusedError, socket.gaierror)):
            raise FeedError(str(why))       # never connected
        raise Unsure(str(why))
    if d.get("result") != "success":
        raise FeedError(str(d.get("msg") or "failed"), code=400)
    return d.get("id")


# ---- on to a task: what came in is work for its session
def msg_asking(c, pr_key, seen):
    """The messages that ask for this review: of the new ones, from the first that names the PR on, and what
    was said just before it ("Hi", then the link). The rest is about something else. When no new one names
    it, from the last that did; when none ever did, all the new ones."""
    them = [m for m in c["msgs"] if not m.get("me") and m["id"] <= seen]
    first, n = len(them) - len(msg_new(c, seen)), int(pr_key.rsplit("#", 1)[1])

    def links(m):
        return any((it.get("key") or "").lower() == pr_key.lower() for it in named(m["text"]))

    def number(m):          # "#78", but not as the words of a link to something else
        return any(it["kind"] == "pr" and not it.get("key") and it["n"] == n for it in named(m["text"])) \
            and not re.search(rf"\[[^\]]*#{n}\b[^\]]*\]\(", m["text"])
    at = next((i for part in (range(first, len(them)), reversed(range(first))) for says in (links, number)
               for i in list(part) if says(them[i])), None)
    if at is None:
        return (them[first:] or them[-1:])[-MSG_ASK_MSGS:]
    start = at
    while start > (first if at >= first else 0) and at - start < 5 and them[at]["ts"] - them[start - 1]["ts"] <= MSG_SAME_BREATH:
        start -= 1
    return them[start:at + 1] + them[at + 1:][-(MSG_ASK_MSGS - (at + 1 - start)):]


def msg_talk(msgs, lang):
    """These messages, quoted, then where its pictures are (apart: a message can only claim to have one)."""
    out, pics = [], []
    for m in msgs:
        when = dt.datetime.fromtimestamp(m["ts"]).strftime("%m-%d %H:%M")
        out.append(f"[{when}] {m['who']}: {clip(m['text'], 2000)}")
        for p in m.get("images") or []:
            pics.append(p)
            out.append(f"  (picture {len(pics)})")
    return "\n".join([quoted(lang, plain("\n".join(out)))] + ([""] + [f"Picture {i}: {p}" for i, p in enumerate(pics, 1)] if pics else []))


def msg_repo_dir(repo):
    """A folder of this repository to work in, from the projects' folders and the open tasks'."""
    from .core import ok_workdir
    from .projects import load_projects
    want = repo.split("/")[-1].lower()
    dirs = [p for pr in load_projects() for p in pr.get("paths") or []]
    for p in card_paths():
        dirs += [w for w in parse_card(p).get("workdirs") or [] if isinstance(w, str)]
    for d in dirs:
        d = os.path.normpath(os.path.expanduser(d))
        if os.path.basename(d).lower() == want and os.path.isdir(d) and ok_workdir(d):
            return d
    return None


def msg_review(key, url, claude=None, lang="en", note="", trust=""):
    """Makes a task for a PR linked in a conversation and starts a session reviewing it, told what was
    said and to draft the reply. The duty that watches this repository says how (PROJECT.md, Auto
    intake). An open task that has the PR is only named, for the board to hand the conversation to: {task,
    existing}. In a folder Claude Code doesn't trust yet nothing is made: {untrusted, folder, repo, home}, for
    the board to ask and come back with `trust`, that folder. Otherwise returns {task, error?, left?: new
    messages the session was not given}."""
    from .intake import intake_start
    m = MSG_PR_RE.match(url or "")
    if not m:
        die("not a GitHub PR link")
    repo, n = m.group(1), int(m.group(2))
    pr_key, url = f"{repo}#{n}", f"https://github.com/{repo}/pull/{n}"
    c = msg_conv(msg_state(), key)
    seen, cut, began = last_in(c), msg_cut(c), now_iso()
    msg_free(c, seen)
    ask = msg_asking(c, pr_key, seen)
    left = len({m["id"] for m in msg_new(c, seen)} - {m["id"] for m in ask})        # the user is told

    def link(tid):
        with msg_edit() as st:
            x = st["convs"].get(key)
            if x:
                x["read"] = max(x.get("read") or 0, seen)
                x.setdefault("reviews", {})[pr_key.lower()] = {"task": tid, "seen": seen, "cut": cut, "at": began}
                msg_give(x, tid, seen, cut, began, left=left)

    def check():
        with hand_lock():
            msg_free(msg_conv(msg_state(), key), seen)      # handed over while GitHub was asked

    def extra(duty):
        zh = duty.get("lang") == "zh"
        text = (MSG_REVIEW_EXTRA.get(duty.get("lang")) or MSG_REVIEW_EXTRA["en"]).replace("{to}", c["name"]).replace("{talk}", msg_talk(ask, duty.get("lang")))
        return text + (("\n\n我补充：" if zh else "\n\nI would add: ") + note.strip() if (note or "").strip() else "")
    made = intake_start(repo, n, extra, claude=claude, lang=lang, trust=trust, before=check, made=link)
    return dict(made, left=left) if left and not made.get("existing") and not made.get("untrusted") else made


def msg_spans(h):
    """What a hand-over stands for, with those to the same task before it: [(after this message, up to this one)]."""
    if h.get("spans"):
        return h["spans"]
    was = h.get("was") or {}
    return ([[was.get("cut") or 0, was["seen"]]] if was.get("seen") else []) + [[max(h.get("cut") or 0, was.get("seen") or 0), h["seen"]]]


def msg_give(c, tid, seen, cut, at, auto=False, left=0, waited=None):
    c.pop("wait", None)
    was = c.setdefault("hands", {}).pop(tid, None)
    h = c["hands"][tid] = {"seen": seen, "cut": cut, "at": at, "spans": [*(msg_spans(was)[-20:] if was else []), [max(cut, was["seen"] if was else 0), seen]]}
    if auto:
        h["auto"] = True
    if left:
        h["left"] = left
    if waited:
        h["wait"] = waited      # to go back to, when the session can't be told after all
    if was:
        h["was"] = {k: was[k] for k in ("seen", "cut", "at", "spans") if k in was}       # msg_unhand


def msg_tell(st, c, tid, seen, lang, do="", note="", url=""):
    """(what to tell the task's live session, what a new one starts with): the first leaves out what that
    task was told before."""
    new = msg_new(c, seen)
    before = ((c.get("hands") or {}).get(tid) or {}).get("seen") or 0
    say = lambda msgs: tell_text(lang, c["name"], tid, msgs, do, note, url)
    return say([m for m in new if m["id"] > before] or new), start_text(lang, tid) + say(new)


def hand_lock():
    """One hand-over at a time: a second click, or the pet's own, sees that the first has it."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    f = open(os.path.join(LOCK_DIR, "messages-hand.lock"), "w")
    fcntl.flock(f, fcntl.LOCK_EX)
    return f            # let go when closed


def msg_free(c, seen):
    has = next((t for t, h in (c.get("hands") or {}).items() if h["seen"] >= seen), None)
    if has:
        die(f"{has} has this already (unhand takes it back)")


def msg_hand(*args, **kw):
    with hand_lock():
        return _msg_hand(*args, **kw)


NO_WAIT = "nothing waits for a session here"
WAIT_OFF = ("ended", "failed", "closed", "changed")      # its session ended, couldn't be told; the task was closed; the messages were edited


def msg_hand_waited(key, of=""):
    """Hands over what waited for the session, as the user clicked it then."""
    with hand_lock():
        w = msg_waits(msg_conv(msg_state(), key))
        if not w or (of and w.get("id") != of):
            die(NO_WAIT)
        if not w.get("closed") and parse_card(find_card(w["task"])).get("status") not in OPEN_STATUSES:
            die(f"{w['task']} is closed")       # closed since the click: not opened again behind the user's back
        return _msg_hand(key, w["task"], None, w["do"], w["note"], w["url"], w["seen"], w["lang"], waited=w)


def _msg_hand(key, task=None, title=None, do="", note="", url="", seen=None, lang="en", auto=False, wait=False, session=None, waited=None):
    """Gives a conversation to a task, or to a new one made for it, and returns {task, title, text, prompt,
    reopened?, made?}: the board (or the pet) delivers it, `text` to a session that has been on it (live, or resumed), `prompt` to a new
    one. `seen`: the last message the user saw; what came in after it is left for them."""
    from .focus import new_card, set_card_goal
    from .core import ok_workdir
    from .inbox import _add_refs
    zh = lang == "zh"
    st = msg_state()
    c = msg_conv(st, key)
    seen = min(seen or last_in(c), last_in(c))
    new = msg_new(c, seen)
    if not new:
        die("nothing new in this conversation")
    msg_free(c, seen)
    # The link goes into what the user is said to want: nothing but a link.
    if do in NEEDS_URL and not re.fullmatch(rf"https://{URL_CHAR}+", url or ""):
        die(f"--do {do}: which one? (--url)")
    if do in ("check", "merge", "review") and not MSG_PR_RE.fullmatch(url):
        die(f"--do {do}: --url is a GitHub PR's link")
    if auto and task not in st["auto"]:
        die(f"hand --auto: not on for {task}")
    if auto and msg_waits(c):
        die("hand --auto: the user has handed it over, it waits for the session")
    if wait:
        if not task:
            die("hand --wait: for which task? (--task)")
        meta = parse_card(find_card(task))
        w = {"id": os.urandom(4).hex(), "task": meta["id"], "session": session or None, "seen": seen, "words": msg_words(c, seen),
             "do": do or "", "note": note or "", "url": url or "", "lang": lang, "at": now_iso()}
        if meta.get("status") not in OPEN_STATUSES:
            w["closed"] = True          # the user saw that it is, and that this opens it again
        with msg_edit() as st:
            x = msg_conv(st, key)
            x.update(wait=w, read=max(x.get("read") or 0, seen))
        return {"key": key, "task": w["task"], "wait": True}
    out = {}
    if task:
        card = find_card(task)
        meta = parse_card(card)
        task = meta["id"]
        if meta.get("status") not in OPEN_STATUSES:
            set_fields(card, dict({"status": "active", "closing": None}, **({"intake_closed_by": None} if meta.get("intake") else {})))
            out["reopened"] = True
    elif (title or "").strip():
        about = msg_about(st, c, task_rows(), seen)
        # Where the last one with this person was at work, when there is one.
        like = (about.get("match") or {}).get("task") or msg_last_task(st, c)
        like = parse_card(find_card(like)) if like and any(r["id"] == like for r in task_rows()) else {}
        dirs = [d for d in like.get("workdirs") or [] if isinstance(d, str) and ok_workdir(os.path.expanduser(d))]
        task, card = new_card(" ".join(plain(title).split()), project=like.get("project") or None, workdirs=dirs[:1])
        said = plain(clip(new[-1]["text"], 300)).translate(str.maketrans("「」“”", "''\"\""))       # stays inside its quotes
        set_card_goal(card, f"处理 {c['name']} 在 Zulip 上发来的消息。原话：「{said}」" if zh else f"Deal with what {c['name']} wrote on Zulip: “{said}”")
        doc = about.get("doc")
        if doc:
            _add_refs(card, [f"{doc['title'] or ('文档' if zh else 'Document')} {doc['url']}"])
        out["made"] = True
    else:
        die("hand: to which task? (--task, or --title for a new one)")
    text, prompt = msg_tell(st, c, task, seen, lang, do or "", note or "", url or "")
    with msg_edit() as st:
        x = msg_conv(st, key)
        if waited and msg_waits(x) != waited:
            die(NO_WAIT)        # taken back this moment
        if auto and msg_waits(x):
            die("hand --auto: the user has handed it over this moment")
        if not auto:            # by itself: the user has not seen it
            x["read"] = max(x.get("read") or 0, seen)
        msg_give(x, task, seen, msg_cut(c), now_iso(), auto, waited=waited)
    return dict(out, key=key, task=task, title=str(parse_card(card).get("title") or ""), text=text, prompt=prompt)


def msg_unhand(key, task, auto=False, off="", of=""):
    """It didn't get there, or the user wants to hand it over again: back to as it was before. `of`: only
    that wait (its id). While it waits it is taken back; handed over by now, it is `late` and stays, and
    one that is neither is `gone`. The pet, when it couldn't tell the session: `auto`, it may try again;
    `off`, it won't, and why."""
    if off and not of:
        die("unhand --off: which wait? (--of)")
    with msg_edit() as st:
        c = msg_conv(st, key)
        hands, now, w = c.get("hands") or {}, msg_hand_now(c), msg_wait(c)
        h, w = hands.get(task), w if w and w["task"] == task else None
        if of and w and w.get("id") == of:
            h = None                    # what was handed over before it stays
        elif of:
            if not h or (h.get("wait") or {}).get("id") != of:
                return {"key": key, "task": task, "gone": True}
            if not (auto or off):
                h["stop"] = True        # should it not get there after all, it doesn't wait again
                return {"key": key, "task": task, "late": True}
            w, off = h["wait"], off or ("failed" if h.get("stop") else "")
        elif auto:
            if not (h and h.get("auto")):
                return {"key": key, "task": task}       # the user's own by now
            w = None
        elif now and now["task"] == task:
            w = None
        elif w:
            h = None
        if h:
            del hands[task]
        if w and not (h and msg_waits(c)):              # one noted meanwhile takes these messages too
            c.pop("wait", None)
            if auto or off:
                c["wait"] = dict(w, off=w.get("off") or off) if off else w
        if off or not auto:
            c["held"] = last_in(c)          # not by itself again: msg_pending
        if h and h.get("was") and h["was"]["seen"] < last_in(c):
            hands[task] = h["was"]
        return {"key": key, "task": task}


def msg_auto(task, on):
    """Whether what comes in about a task goes to its session by itself."""
    tid = parse_card(find_card(task))["id"]
    with msg_edit() as st:
        st["auto"].pop(tid, None)
        if on:
            st["auto"][tid] = time.time()       # what was waiting before is still the user's to hand over
        return {"task": tid, "auto": on}


def msg_pending(lang="en"):
    """What is to go to sessions by itself: {"tell": [{key, task, session, seen, text}]}. Only to a live
    session of an open task the user turned this on for. The pet records each with `hand --auto` before it
    tells the session, so that a click meanwhile can't hand it over twice. And {"waits": [{id, key, task,
    session, off?}]}: what the user handed over while the session was stopped (`hand --wait`), and who can
    take it: its session, else another live one of the task, else none. `off`: nobody will, and why."""
    from .sessions import session_alive
    from .watch import task_session
    st, out, rows = msg_state(), [], task_rows()
    on = {r["id"] for r in rows if r["open"]} & set(st["auto"])
    for c in st["convs"].values() if st.get("on") and on else []:
        if msg_handled(c) or msg_hand_now(c) or msg_waits(c) or any(d.get("key") == c["key"] and d.get("by") == "me" and draft_open(d) for d in st["drafts"]):
            continue            # being answered by the user themselves
        tid = (msg_about(st, c, rows).get("match") or {}).get("task")
        if tid not in on or msg_new(c)[-1]["ts"] < st["auto"][tid] or (c.get("held") or 0) >= last_in(c):
            continue
        sid, live = task_session(tid)
        if live:
            seen = last_in(c)
            out.append({"key": c["key"], "task": tid, "session": sid, "seen": seen, "text": msg_tell(st, c, tid, seen, lang)[0]})
    waits = []
    for c in st["convs"].values() if st.get("on") else []:
        w = msg_waits(c)
        if w and not w.get("closed") and not any(r["id"] == w["task"] and r["open"] for r in rows):
            waits.append({"id": w.get("id"), "key": c["key"], "task": w["task"], "session": None, "off": "closed"})
        elif w:
            sid, live = (w["session"], True) if session_alive(w["session"]) else task_session(w["task"])
            waits.append({"id": w.get("id"), "key": c["key"], "task": w["task"], "session": sid if live else None, **({} if live else {"off": "ended"})})
    return {"tell": out, "waits": waits}


# ---- hq messages
def msg_set(on):
    if on and not feed_configured("zulip"):
        die("no zuliprc: in Zulip, Settings → Account & privacy → API key → download it as ~/.zuliprc")
    with msg_edit() as st:
        st["on"] = on


def msg_mark(key, action):
    with msg_edit() as st:
        c = msg_conv(st, key)
        top = last_in(c)
        if action == "done":
            # With a task: only what that one has is folded, not another PR in it (msg_over).
            c["was_over"] = msg_over(c)
            c.update(was=c.get("done") or 0, done=top, read=top, over=c["was_over"] if msg_hand_now(c) else top)
            c.pop("wait", None)
        elif action == "back":
            was = c.get("was") or 0
            c["done"] = was if was < top else 0
            if msg_over(c) >= top:
                c["over"] = c.get("was_over") or 0
        return {"key": key}


def msg_end(did, drop):
    with msg_edit() as st:
        d = msg_draft(st, did)
        if drop and d["state"] == "draft":
            d.update(state="dropped", ended=now_iso())
        elif not drop and d["state"] == "dropped":
            d.update(state="draft", ended=None, again=None, held=None)
        elif not drop and d["state"] == "sent" and d.get("said") and not d.get("mid"):
            # They hadn't sent it after all.
            c, (was, done) = st["convs"].get(d.get("key") or ""), d.pop("answered", None) or (0, None)
            if c and c.get("done") == done:
                c["done"] = was
            draft_unlogged(d)
            msg_unsent(st, d, ended=None, hand=None, said=None, back=now_iso())
        else:
            die(f"{d['id']} is {d['state']}")
    if drop:
        msg_review_done(d)
    elif d.get("ch") == "github":
        from .intake import card_by_id
        if card := card_by_id(d["task"]):
            review_drafted(card)
    return d


def msg_mail(did, what, text=None, to=None, subject=None):
    """An email the board `opened` in Gmail, as it was then; or a draft the user says they sent themselves
    (`mailed`): an email there, a message copied to where it goes."""
    if what == "opened" and msg_draft(msg_state(), did).get("ch") == "email":
        msg_change(did, text, to, subject)
    with msg_edit() as st:
        d = msg_draft(st, did)
        if d.get("ch") != "email" and what == "opened":
            die(f"{d['id']} is no email")
        if d.get("ch") == "github":
            die(f"{d['id']} is a review: HQ sees it on GitHub once it is posted there")
        if d["state"] != "draft":
            die(f"{d['id']} is {d['state']}")
        if what == "opened":
            d.update(opened=now_iso(), edited=True)     # the user's from here on, as in msg_queue
        else:
            d.update(state="sent", ended=now_iso(), err=None, said=True, hand=not d.get("opened"))
            msg_sending(st, d)
            c = st["convs"].get(d.get("key") or "")
            if c:           # answered, but not what came in after it was written
                was = c.get("done") or 0
                c["done"] = max(was, d.get("seen") or 0)
                d["answered"] = [was, c["done"]]
        d = dict(d)
    draft_logged(d)
    return d


def cmd_messages(args):
    a, what = args.action, args.id
    if a in ("done", "back", "reply", "hand", "unhand", "auto", "manual", "review", "edit", "drop", "restore", "queue", "unqueue", "send", "opened", "mailed") and not what:
        die(f"hq messages {a}: which one?")
    if a in ("on", "off"):
        msg_set(a == "on")
        out = {"on": a == "on"}
    elif a == "settle":
        with msg_edit():        # what msg_settle does
            out = {}
    elif a == "lookup":
        if msg_on():
            msg_look_up()
        out = {}
    elif a == "fetch":
        if not msg_on():
            die("Messages is off (hq messages on)")
        try:
            out = msg_fetch()
        except FeedError as e:
            die(str(e))
    elif a in ("done", "back"):
        out = msg_mark(what, a)
    elif a == "reply":
        out = msg_reply(what)
    elif a == "hand":
        out = msg_hand_waited(what, args.of) if args.waited else msg_hand(
            what, args.task, args.title, args.do, args.note, args.url, args.seen, args.lang, args.auto, args.wait, args.session)
    elif a == "unhand":
        out = msg_unhand(what, args.task, args.auto, args.off, args.of)
    elif a in ("auto", "manual"):
        out = msg_auto(what, a == "auto")
    elif a == "pending":
        out = msg_pending(args.lang)
    elif a == "review":
        out = msg_review(what, args.url, args.claude, args.lang, args.note, args.trust)
    elif a == "edit":
        out = msg_change(what, args.text, args.to, args.subject)
    elif a in ("opened", "mailed"):
        out = msg_mail(what, a, args.text, args.to, args.subject)
    elif a in ("drop", "restore"):
        out = msg_end(what, a == "drop")
    elif a == "queue":
        out = msg_queue(what, args.text, args.to, args.shown, args.verdict)
    elif a == "unqueue":
        out = msg_unqueue(what)
    elif a == "send":
        out = msg_send(what)
    else:
        out = msg_view(msg_state())
        if not args.json:
            return msg_print(out)
    print(json.dumps(out, ensure_ascii=False) if args.json else
          "\n".join(f"{k}: {v}" for k, v in out.items() if k in ("id", "state", "name", "new", "on", "key", "task", "error") and v is not None))


def msg_where(c):
    if c.get("hand"):
        return f"  [with {c['hand']['task']}]"
    if c.get("wait") and not c["wait"].get("off"):
        return f"  [for {c['wait']['task']}, once its session goes on]"
    return f"  [{c['match']['task']}?]" if c.get("match") else ""


def msg_print(v):
    if not v["on"]:
        print("Messages is off — hq messages on")
        return
    print(f"last fetched {v['last_scan'] or 'never'}" + (f" — {v['error']}" if v["error"] else ""))
    for c in v["convs"]:
        print(f"  {c['key']}  {c['name']}" + (f"  ({c['new']} new)" if c["new"] else "") + msg_where(c) + f": {clip(c['msgs'][-1].get('text') or '', 80)}")
    for d in v["drafts"]:
        print(f"  {d['id']}  → {(d.get('via') or MSG_NAMES[d['ch']]) + ' ' if d.get('ch') else ''}{d['name']} [{d['state']}]: {clip(d['body'], 80)}")
    for d in v["sent"]:
        print(f"  {d['id']}  → {(d.get('via') or MSG_NAMES[d['ch']]) + ' ' if d.get('ch') else ''}{d['name']} [sent {(d.get('ended') or '')[:16].replace('T', ' ')}{', ' + d['task'] if d.get('task') else ''}]: {clip(d['body'], 80)}")
