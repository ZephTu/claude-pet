"""What became of the messages a task's sessions drafted: a line in the card's log when one goes out, and
the session is told at its next prompt, and when it starts or was compacted. A session's memory of a draft
is that it waits for the user; it asked them to send ones that had gone out the day before."""
import datetime as dt
import os
import sys

from .core import clip, hq_root, load_json

DRAFTS_TOLD_MAX = 8            # the newest are told, and characters of a text the user had changed
DRAFTS_TOLD_CHARS = 600
DRAFTS_START_CHARS = 160       # at a session's start, which has little room
_VIA = {"jira": "Jira comment", "confluence": "Confluence comment", "email": "email", "github": "GitHub review"}


def _task_drafts(tid):
    """The drafts of a task: without loading messages.py, which a prompt's hook has no use for."""
    d = load_json(os.path.join(hq_root(), "secretary", "messages", "state.json"), {})
    ds = d.get("drafts") if isinstance(d, dict) else None
    if not isinstance(ds, list):
        return []
    now = {x.get("id"): x.get("state") for x in ds if isinstance(x, dict)}
    return [dict(x, again_is=now.get(x.get("again"))) for x in ds if isinstance(x, dict) and x.get("task") == tid and x.get("id")]


def _fate(d):
    """What there is to tell of a draft, as one word a session's entry keeps; None while it just waits."""
    if d.get("state") in ("sent", "dropped"):
        return f"{d['id']}:{d['state']}"
    if d.get("state") == "draft" and d.get("wrote"):
        return f"{d['id']}:wrote:{d['wrote'][0]}"
    if d.get("state") == "draft" and d.get("back"):
        return f"{d['id']}:back:{d['back']}"
    return None


def _when(iso):
    return str(iso or "")[:16].replace("T", " ")


def _line(d, chars, link=True):
    what = f"{str(d.get('via')) + ' message' if d.get('ch') == 'other' else _VIA.get(d.get('ch'), 'Zulip message')} {'on' if d.get('ch') and d['ch'] not in ('email', 'other') else 'to'} {d.get('name') or d.get('asked') or '?'}"
    head = f"- {d['id']}, {what}: "
    if d["state"] == "dropped" and d.get("again"):
        return head + (f"not sent, and not waiting: when you wrote it the user {'was just sending' if d.get('again_is') in ('queued', 'sending') else 'had already sent'} {d['again']}, the version before it. "
                       "If it says something new that matters, draft only that, as a short message to follow")
    if d["state"] == "dropped":
        return head + f"the user dropped it {_when(d.get('ended'))}, it was not sent"
    if d["state"] != "sent":
        if d.get("wrote"):
            at = dt.datetime.fromtimestamp(d["wrote"][1]).strftime("%Y-%m-%d %H:%M")
            return head + (f"not sent from the board, but the user wrote to them on Zulip themselves at {at}, after you drafted it. "
                           "Read that before you ask for this one to be sent")
        if d["state"] in ("queued", "sending"):
            return head + "is going out right now"
        if (d.get("err") or {}).get("kind") == "unsure":
            return head + "MAY have gone out (the answer was lost): look there first, before you ask for it to be sent"
        return head + "still waits for the user to send it"
    changed = d.get("first") is not None and " ".join(str(d["first"]).split()) != " ".join(str(d.get("body") or "").split())
    return (head + ("the user says they sent it themselves, not from the board, " if d.get("hand") else "sent ") + _when(d.get("ended")) + (f" {d['link']}" if link and d.get("link") else "")
            + (". The user had changed your text (`hq messages list`)" if changed and not chars else f". The user had changed your text; it went out as: \"{clip(' '.join(str(d.get('body') or '').split()), chars)}\"" if changed else ""))


def drafts_news(tid, seen=None):
    """(text, seen): what became of the task's drafts that the session wasn't told (`seen`: what it was),
    or ""."""
    ds = _task_drafts(tid)
    return _told(tid, [d for d in ds if _fate(d) and _fate(d) not in (seen or ())], DRAFTS_TOLD_CHARS), [f for f in map(_fate, ds) if f]


def drafts_start(tid):
    """(texts, seen) for a session that starts: all of the task's drafts, those still to be sent as well. The
    same in fewer and fewer words, for start_context to take the longest that fits; [] when there are none."""
    ds = _task_drafts(tid)
    if not ds:
        return [], []
    n = {k: sum(d.get("state") == k for d in ds) for k in ("sent", "dropped")}
    return ([_told(tid, ds, DRAFTS_START_CHARS), _told(tid, ds, 0, link=False),
             f"Messages drafted on {tid}: {n['sent']} sent, {n['dropped']} dropped by the user, {len(ds) - n['sent'] - n['dropped']} not sent. "
             "Before you ask for one to be sent: `hq messages list`."], [f for f in map(_fate, ds) if f])


def _told(tid, tell, chars, link=True):
    if not tell:
        return ""
    more = len(tell) - DRAFTS_TOLD_MAX
    lines = [_line(d, chars, link) for d in tell[-DRAFTS_TOLD_MAX:]]
    if more > 0:
        lines.insert(0, f"- … {more} older: `hq messages list`")
    return (f"Messages drafted on {tid}, as HQ knows it. Go by this, not your memory: never ask the user to send one that went out, "
            "and tick or reword the todos it settles:\n" + "\n".join(lines))


def told_whole(texts, text):
    """Whether a start's `text` has a line for each draft: with no room for them, the next prompt tells them."""
    return any(t in text for t in texts[:-1])


def draft_logged(d):
    """A draft went out: its card's log says so (a review's own line has its verdict: ghreview.py). It has
    gone out whatever happens here, so nothing that goes wrong is an error of the sending."""
    if d.get("state") != "sent" or not d.get("task") or d.get("ch") == "github":
        return
    try:
        _log_sent(d)
    except (Exception, SystemExit) as e:  # noqa: BLE001
        print(f"hq: {d['id']} was sent, but its card's log couldn't say so: {type(e).__name__}: {e}", file=sys.stderr)


def _sent_text(d, lang):
    who, via = d.get("name") or d.get("asked") or "?", d.get("via")
    if lang == "zh":
        text = {"jira": f"已评论到 Jira（{who}）", "confluence": f"已评论到 Confluence（{who}）", "email": f"邮件已发给 {who}", "other": f"{via} 消息已发给 {who}"}.get(d.get("ch"), f"Zulip 消息已发给 {who}")
        return text + ("（你自己发的）" if d.get("hand") else "")
    text = {"jira": f"commented on Jira ({who})", "confluence": f"commented on Confluence ({who})", "email": f"email sent to {who}", "other": f"{via} message sent to {who}"}.get(d.get("ch"), f"Zulip message sent to {who}")
    return text + (" (by you, not from the board)" if d.get("hand") else "")


def _log_sent(d):
    from .cards import append_log
    from .core import card_lock
    from .intake import card_by_id
    from .projects import intake_lang
    card = card_by_id(d["task"])
    if not card:
        return
    with card_lock(card):
        # The file keeps its time: the hooks take a newer one for the session having kept its card up.
        was = os.stat(card)
        append_log(card, f"{_sent_text(d, intake_lang(card))} [{d['id']}]" + (f" {d['link']}" if d.get("link") else ""), touch=False)
        os.utime(card, ns=(was.st_atime_ns, was.st_mtime_ns))


def draft_unlogged(d):
    """The user hadn't sent it after all (messages.py, msg_end): the line that says so leaves the log."""
    from .core import atomic_write, card_lock
    from .intake import card_by_id
    card = card_by_id(d["task"]) if d.get("task") else None
    if not card:
        return
    ends = tuple(f"{_sent_text(d, lang)} [{d['id']}]" for lang in ("zh", "en"))
    with card_lock(card):
        was, text = os.stat(card), open(card, encoding="utf-8").read()
        left = "\n".join(l for l in text.split("\n") if not (l.startswith("- ") and l.endswith(ends)))
        if left != text:
            atomic_write(card, left)
            os.utime(card, ns=(was.st_atime_ns, was.st_mtime_ns))
