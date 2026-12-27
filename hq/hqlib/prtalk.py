"""What people say on Zulip about the PRs the user reviews (review.py), each PR by itself: one conversation
may name several, and dealing with one of them says nothing of the others. messages.py keeps the conversations."""
import re

from .core import clip, local_dt
from .messages import hand_lock, last_in, msg_asking, msg_cut, msg_edit, msg_give, msg_hand_now, msg_new, msg_norm, msg_over, msg_spans, msg_wait, msg_waits
from .msgtask import LINK_RE, PR_RE, named

SAID_CHARS = 400        # of a message, for the board
SAID_GOES_ON = 3 * 86400        # after longer than this, a message that names no PR is about something else


def prs_in(text, by_n):
    """The PRs a text names, as lower-case keys: links, and "#12" where `by_n` ({number: [keys]}) has one such PR."""
    out = {f"{repo}#{n}".lower() for repo, n in PR_RE.findall(text)}
    for it in named(LINK_RE.sub(" ", text)):         # (a link's own words are not a PR of ours)
        if it["kind"] == "pr" and not it.get("key") and len(by_n.get(it["n"], [])) == 1:
            out.add(by_n[it["n"]][0])
    return out


def _numbers(keys):
    out = {}
    for k in {k.lower() for k in keys}:
        out.setdefault(int(k.rsplit("#", 1)[1]), []).append(k)
    return out


def _numbered(text, raised):
    """Those of these PRs a text names by number alone: "12 is approved" will do."""
    return {ks[0] for x, ks in _numbers(raised).items() if len(ks) == 1 and re.search(rf"(?<!\d){x}(?!\d)", text)}


def _meant(m, n, raised, keys, holders):
    """Which of the PRs they had raised a reply of the user's is about: those it names (`n`: all it names), else those
    of the task it was sent from, else all of them."""
    return n & raised | _numbered(m["text"], raised) or {x for x in raised & keys.keys() if m.get("task") in holders.get(keys[x], ())} or raised


def said_on(st, prs, holders, checks):
    """{key: {conv, id, ts, name, text, url}}: the newest message about each of these PRs ({key: the queue's facts})
    that nobody has dealt with. `holders`: {key: the tasks that have the PR}; `checks`: review.py's, {key: {told}}.
    One is dealt with by the user's word on GitHub after it, a reply (unless it is only about another PR they had
    raised, or came from that one's task), handing it to a task that has the PR, looking at the PR again with it, or
    "nothing to do"."""
    by_n, keys, out = _numbers(prs), {k.lower(): k for k in prs}, {}
    since = {k: _ts(f.get("mine_at")) for k, f in prs.items()}
    for c in st["convs"].values():
        names = [prs_in(m["text"], by_n) for m in c["msgs"]]
        if not any(n & keys.keys() for n in names):
            continue
        wait, over = msg_waits(c), msg_over(c)
        spans = [(t, *s) for t, h in (c.get("hands") or {}).items() for s in msg_spans(h)] + ([(wait["task"], msg_cut(c), wait["seen"])] if wait else [])

        def answered(i, k):
            raised = set()      # by them, up to that reply: another PR it names is only part of the answer
            for m, n in zip(c["msgs"][:i], names):
                raised |= set() if m.get("me") else n
            for m, n in zip(c["msgs"][i:], names[i:]):
                if not m.get("me"):
                    raised |= n
                    continue
                if k in _meant(m, n, raised, keys, holders):
                    return True
            return False

        def handed(m, k, has):
            for task, cut, seen in spans:
                if cut < m["id"] <= seen:
                    given = [n for x, n in zip(c["msgs"], names) if not x.get("me") and cut < x["id"] <= seen]
                    if task in has or set().union(*given) == {k}:
                        return True
            return False
        for i, m in enumerate(c["msgs"]):
            if m.get("me") or m["id"] <= over:
                continue
            for k in names[i] & keys.keys():
                key = keys[k]
                has = holders.get(key) or ()
                if m["id"] <= ((checks.get(key) or {}).get("told") or {}).get(c["key"], 0):
                    continue
                if m["ts"] > max(since[key], out.get(key, {}).get("ts", 0)) and not answered(i, k) and not handed(m, k, has):
                    out[key] = {"conv": c["key"], "id": m["id"], "ts": m["ts"], "name": m["who"], "text": clip(m["text"], SAID_CHARS), "url": c["url"]}
    return out


def wrote_it(f, who):
    """Whether this person on Zulip is the PR's author. Many give GitHub no name: then a part of it is in their login."""
    if f.get("name"):
        return msg_norm(who) == msg_norm(f["name"])
    return any(len(x) > 3 and x in f["author"].lower() for x in re.findall(r"[^\W\d_]+", msg_norm(who)))


def wrote_on(st, prs):
    """{key: when its author last wrote about this PR on Zulip}, dealt with or not."""
    by_n, keys, out = _numbers(prs), {k.lower(): k for k in prs}, {}
    for c in st["convs"].values():
        for m in c["msgs"]:
            for k in prs_in(m["text"], by_n) & keys.keys() if not m.get("me") else ():
                if wrote_it(prs[keys[k]], m["who"]):
                    out[keys[k]] = max(out.get(keys[k], 0), m["ts"])
    return out


def last_on(st, prs, holders):
    """{key: {ts, url, name | me, with}}: the newest message about each of these PRs since the user's last word on GitHub,
    whoever wrote it, dealt with or not. One of the user's own: `with`, whom or where they wrote. For the board to show:
    one that names no PR is taken to go on about what came before it, where that is plain."""
    by_n, keys, out = _numbers(prs), {k.lower(): k for k in prs}, {}
    since = {k: _ts(f.get("mine_at")) for k, f in prs.items()}

    def goes_on(m, c, about, before, by):
        if len(about) != 1 or m["ts"] - before["ts"] > SAID_GOES_ON:
            return False
        k = next(iter(about))
        return c["kind"] == "dm" or m["who"] in by.get(k, ()) or k in keys and wrote_it(prs[keys[k]], m["who"])
    for c in st["convs"].values():
        raised, asked, last, before, by = set(), set(), set(), None, {}     # by them: ever, and what a reply would be about; the last message's
        for m in c["msgs"]:
            n = prs_in(m["text"], by_n)
            if m.get("me"):
                sent = {x for x in raised & keys.keys() if m.get("task") in holders.get(keys[x], ())}
                about = n | (_numbered(m["text"], raised) if asked else set()) or sent or asked
            else:
                about = n or (last if before and goes_on(m, c, last, before, by) else set())
                if about:
                    asked = about if not before or before.get("me") else asked | about
                elif before and m["ts"] - before["ts"] > SAID_GOES_ON:      # something new
                    asked, last = set(), set()
                raised |= n
                for k in n:
                    by.setdefault(k, set()).add(m["who"])
            last, before = about or last, m
            for key in (keys[k] for k in about & keys.keys()):
                if m["ts"] > max(since[key], out.get(key, {}).get("ts", 0)):
                    out[key] = {"ts": m["ts"], "url": c["url"], **({"me": True, "with": c["name"]} if m.get("me") else {"name": m["who"]})}
    return out


def _ts(iso):
    t = local_dt(iso)
    return t.timestamp() if t else 0


def talk_of(c, key, said, prs):
    """(the messages of this conversation to tell a session that looks at this PR; the last message it then has
    dealt with, for talk_give: 0 when something else in it still waits for the user). `said`: said_on's."""
    k, by_n = key.lower(), _numbers(prs)
    new = msg_new(c)
    names = [prs_in(m["text"], by_n) for m in new]
    seen = new[-1]["id"] if new and not msg_hand_now(c) and not msg_wait(c) else 0
    shown = next(m for m in c["msgs"] if m["id"] == said[key]["id"])
    if shown in new and set().union(*names) <= {k}:
        return new, seen
    mine = [m for m in msg_asking(c, key, last_in(c)) if not prs_in(m["text"], by_n) - {k} or k in prs_in(m["text"], by_n)]
    if shown not in mine:           # (dealt with, as the conversation has it: what the user clicked on all the same)
        mine = sorted([shown, *mine], key=lambda m: m["id"])
    waiting = {x.lower() for x in said} | (set().union(*names) - {x.lower() for x in prs})
    return mine, 0 if (set().union(*names) - {k}) & waiting else seen


def talk_give(conv, task, seen, at):
    """The conversation is with this task now: not when something came in or it went elsewhere meanwhile. Whether it is."""
    with hand_lock(), msg_edit() as st:
        c = st["convs"].get(conv)
        if not c or not msg_new(c) or last_in(c) > seen or msg_hand_now(c) or msg_wait(c):
            return False
        c["read"] = max(c.get("read") or 0, seen)
        msg_give(c, task, seen, msg_cut(c), at)
        return True
