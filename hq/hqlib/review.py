"""The duty officer's review queue: every open PR a duty looks after that asks for the user's review or
has had it, by whose move it is. The scan (`hq intake`) reads GitHub and keeps what it said here; the
rest is worked out from that and the cards, by rule."""
import datetime as dt
import json
import os
import re
import time

from .core import OPEN_STATUSES, atomic_write, card_lock, die, load_json, local_dt, now_iso
from .refs import REF_URL_RE, canonical_url

# secretary/intake/queue.json: {"at", "me", "prs": {"owner/repo#n": {what review_facts() returns}}}, as the last
# scan that got through left it. In intake's state.json, beside its `items`: "held": {key: why its first look
# did not start by itself}, "left": {key: {at, head}}, PRs the user wants no more said of until they move.
REVIEW_SOURCE = "github-review"
REVIEW_AT_ONCE = 2          # first looks at a time: each is a session with subagents of its own
REVIEW_WEEK_PCT = 90        # of the week's quota used, no first look starts by itself (the job guards' default)
REVIEW_STARTING = 600       # a session this new may not be seen running yet
REVIEW_FRESH = 7200         # a queue older than this is not counted on the board's tab
REVIEW_ASK_AFTER = 3 * 86400        # an author quiet for this long may be asked
REVIEW_KEY_RE = re.compile(r"^[\w.-]+/[\w.-]+#\d+$")

AGAIN = {
    "zh": "\n\n这是复查：我以前看过这个 PR（{when}，commit {head}）{card}。先逐条核对我上次提的意见改好没有，再看这之后的新改动，"
          "不用从头再审一遍。",
    "en": "\n\nThis is a second look: I reviewed this PR before ({when}, commit {head}){card}. Check each of my earlier "
          "comments first, then what changed since; no need to review it all over.",
}
AGAIN_CARD = {"zh": "，上次的卡是 {id}：{path}", "en": "; the card of that review is {id}: {path}"}
# To an author who has gone quiet. Colleagues read English here, whatever language the duty is in.
NUDGE = "Hi {name}, my review comments on {link} ({title}) from {day} are still open. Do you plan to pick it up? If anything in them is unclear, ask me."


def queue_path():
    from .intake import intake_dir
    return os.path.join(intake_dir(), "queue.json")


def load_queue():
    d = load_json(queue_path(), {})
    return d if isinstance(d, dict) and isinstance(d.get("prs"), dict) else {"at": None, "me": "", "prs": {}}


def _secs(iso):
    t = local_dt(iso)
    return t.timestamp() if t else 0


def iso_of(t):
    return dt.datetime.fromtimestamp(t).astimezone().isoformat(timespec="seconds") if t else None


def review_facts(p, d, requested):
    """What the queue keeps of a PR: `p` as GitHub gives it, `d` its digest (waits.digest_pr)."""
    # Asked through a team of theirs, the user isn't named.
    team = [local_dt(x.get("createdAt")) for x in (p.get("timelineItems") or {}).get("nodes") or [] if requested and x and not (x.get("requestedReviewer") or {}).get("login")]
    asked = max([d["asked"]] + [t.timestamp() for t in team if t])
    return {"title": p.get("title") or "", "url": p.get("url") or "", "author": d["author"], "name": (p.get("author") or {}).get("name") or "",
            "lines": (p.get("additions") or 0) + (p.get("deletions") or 0), "added": p.get("additions") or 0, "deleted": p.get("deletions") or 0,
            "head": d["head"], "requested": requested, "asked": iso_of(asked), "verdict": d["verdict"],
            "reviewed": d["reviewed"], "reviewed_at": iso_of(d["reviewed_at"]), "mine_at": iso_of(d["mine_at"]),
            "commits": [[c["oid"], iso_of(c["at"])] for c in d["commits"] if not c["merge"]][-30:],
            "replies": [iso_of(a["at"]) for a in d["acts"] if a["by"] == d["author"]][-10:]}


def looked_before(f):
    """Whether the user has reviewed this PR on GitHub."""
    return bool(f.get("reviewed_at"))


def since_then(f, left=None):
    """What the author did since the user last did anything about the PR: {commits, replied, reasked, at}."""
    mine, seen = _secs(f.get("mine_at")), f.get("reviewed")
    if mine > _secs(f.get("reviewed_at")) + 60:
        seen = None                     # a comment after that review: it had seen what was there by then
    if left and _secs(left.get("at")) > mine:
        mine, seen = _secs(left["at"]), left.get("head")
    oids = [c[0] for c in f.get("commits") or []]
    # By place where the commit is still there: one made before the review may be pushed after it.
    new = f["commits"][oids.index(seen) + 1:] if seen in oids else [] if seen and seen == f.get("head") else \
        [c for c in f.get("commits") or [] if _secs(c[1]) > mine]
    replies = [r for r in f.get("replies") or [] if _secs(r) > mine]
    asked = [f["asked"]] if f.get("requested") and _secs(f.get("asked")) > mine else []
    return {"commits": len(new), "at": max([c[1] for c in new] + replies + asked, key=_secs, default=None), "replied": len(replies), "reasked": bool(asked)}


def hold_reason(f, cfg, going, today, week):
    """Why the first look at a PR doesn't start by itself now, or "" when it may."""
    if not f:
        return "unread"
    if cfg["ask_over"] and f["lines"] > cfg["ask_over"]:
        return "big"
    if week is not None and week >= REVIEW_WEEK_PCT:
        return "week"
    if today >= cfg["per_day"]:
        return "cap"
    return "busy" if going >= REVIEW_AT_ONCE else ""


def week_used():
    """Percent of the week's quota used, from the pet's job runner; None when nobody says."""
    v = os.environ.get("CLAUDE_PET_WEEK_PCT") or ""
    return int(v) if v.isdigit() else None


def started_today(items):
    day = dt.date.today()
    return sum(1 for x in items.values() if x.get("auto") and local_dt(x.get("at")) and local_dt(x["at"]).astimezone().date() == day)


def being_looked_at(m, item):
    """Whether a session is at the review this card was made for."""
    from .watch import session_there
    if not m or m.get("status") != "active" or not m.get("intake_key"):
        return False
    if item and item.get("task") == m["id"] and item.get("session") and time.time() - _secs(item.get("at")) < REVIEW_STARTING:
        return True
    return bool(session_there(m["id"])[1])


def looking_now(cards, items):
    return sum(1 for m in cards.values() if m.get("intake") == REVIEW_SOURCE and being_looked_at(m, items.get(str(m.get("intake_key")))))


def _by_url(cards, key_of):
    """{PR url: [its cards]}, by the links of each card and what it was made for."""
    out = {}
    for m in cards.values():
        urls = {canonical_url(u).lower() for r in (m.get("refs") if isinstance(m.get("refs"), list) else []) for u in REF_URL_RE.findall(str(r))}
        if m.get("intake_key"):
            urls.add(key_of(str(m["intake_key"])))
        for u in urls:
            out.setdefault(u, []).append(m)
    return out


def key_url(key):
    repo, n = key.rsplit("#", 1) if "#" in key else (key, "")
    return f"https://github.com/{repo}/pull/{n}".lower()


def _asks_about(m, key):
    """Whether an open question on the card is about this PR: any, on the card made for it."""
    from .asks import read_asks
    asks = [a for a in (m["asks"] if "asks" in m else read_asks(m["dir"])) if a.get("state") == "open"]
    if str(m.get("intake_key") or "").lower() == key.lower():
        return bool(asks)
    return any(re.search(rf"(?:#|pull/|\bPR ){key.rsplit('#', 1)[1]}(?!\d)", str(a.get("text") or ""), re.I) for a in asks)


def place(f, key, card, wait, item, closed, held, left):
    """(group, why, more) of one PR: whose move it is. Group None: nobody's that the user need know of."""
    if card and _asks_about(card, key):
        return "yours", "answer", {}
    if being_looked_at(card, item):
        return "looking", "", {}
    if looked_before(f):
        news = since_then(f, left)
        if card and wait and wait.get("looked") and not news["reasked"]:
            # Followed on its card, which may have dealt with commits GitHub has no word of the user's on.
            e = wait.get("event") or {}
            news = {"commits": e.get("commits") or 0, "at": e.get("at"), "replied": e.get("replies") or 0,
                    "builds": len(e.get("builds") or [])} if e.get("status") == "new" and e.get("calls") else {}
        if any(news.get(k) for k in ("commits", "replied", "reasked", "builds")):
            return "yours", "again", news
        return ("left", "", {}) if left and _secs(left.get("at")) > _secs(f.get("mine_at")) else (None, "", {}) if f.get("verdict") == "APPROVED" else ("author", "", {})
    if not f.get("requested"):
        return None, "", {}
    if card:
        return "yours", "card", {}
    since = max(_secs((left or {}).get("at")), closed)
    if since and _secs(f.get("asked")) <= since:
        return ("left", "", {}) if left else (None, "", {})     # its card was closed: that was the answer
    return "yours", "first", {"held": held} if held else {}


def review_view(metas, watching):
    """For the board: {at, count, prs: [rows], duties: [{name, settings}], today}. None without a duty for it."""
    from .intake import card_closed_at, intake_duties, intake_state, repo_matches
    from .messages import draft_open, msg_state
    from .waits import pr_holder
    duties = intake_duties(REVIEW_SOURCE)
    if not duties:
        return None
    q, st = load_queue(), intake_state().get(REVIEW_SOURCE) or {}
    items, held, left = st.get("items") or {}, st.get("held") or {}, st.get("left") or {}
    cards = {m["id"]: m for m in metas if m.get("id")}
    by_url, drafts = _by_url(cards, key_url), {}
    for d in msg_state()["drafts"] if q["prs"] else []:
        if d.get("pr"):
            drafts[d["pr"]] = "open" if draft_open(d) else d["state"]
    rows = []
    for key, f in q["prs"].items():
        if not any(repo_matches(key.rsplit("#", 1)[0], c["repos"]) for _, c in duties):
            continue
        url = f["url"].lower()
        mine = by_url.get(url, [])
        opened = {m["id"]: m for m in mine if m.get("status") in OPEN_STATUSES}
        card = opened.get(pr_holder(f["url"], opened)) or next(iter(opened.values()), None)
        closed = max((card_closed_at(m).timestamp() for m in mine if m["id"] not in opened and card_closed_at(m)), default=0)
        wait = next((w for w in watching.get(card["id"], []) if w.get("kind") == "wait" and w.get("key") == url), None) if card else None
        run = next(c["run"] for _, c in duties if repo_matches(key.rsplit("#", 1)[0], c["repos"]))
        group, why, more = place(f, key, card, wait, items.get(key), closed, run and held.get(key), left.get(key))
        if not group:
            continue
        row = {"key": key, "url": f["url"], "title": f["title"], "author": f["name"] or f["author"], "added": f["added"], "deleted": f["deleted"],
               "group": group, "why": why, "task": card and card["id"], "asked": f.get("asked"), "mine": f.get("mine_at"), "verdict": f.get("verdict"),
               "nudge": drafts.get(key) or (group == "author" and time.time() - _secs(f.get("mine_at")) > REVIEW_ASK_AFTER and "may")}
        rows.append({k: v for k, v in dict(row, **more).items() if v})
    order = {"yours": 0, "looking": 1, "author": 2, "left": 3}
    rows.sort(key=lambda r: (order[r["group"]], ["answer", "card", "again", "first", ""].index(r.get("why", "")), -_secs(r.get("at") or r.get("mine") or r.get("asked"))))
    fresh = q["at"] and time.time() - _secs(q["at"]) < REVIEW_FRESH
    return {"at": q["at"], "prs": rows, "today": started_today(items),
            # Those with a card show on it already; one that starts by itself needs nobody.
            "count": sum(1 for r in rows if r["group"] == "yours" and not r.get("task") and r.get("held") != "busy") if fresh else 0,
            "duties": [{"name": d["name"], "repos": c["repos"], **{k: c[k] for k in ("run", "ask_over", "per_day")}} for d, c in duties]}


# ---------------------------------------------------------------- what the user does from it
def _known(key):
    f = load_queue()["prs"].get(key) if REVIEW_KEY_RE.match(key or "") else None
    return f or die(f"{key}: not in the queue as last read from GitHub")


def review_start(key, claude=None, lang="en", trust=""):
    """Looks at a PR now, on a card of its own: a second look when the user reviewed it before."""
    from .intake import intake_start
    from .together import all_cards
    f = _known(key)
    repo, n = key.rsplit("#", 1)

    def extra(duty):
        if not looked_before(f):
            return ""
        lang = "zh" if duty.get("lang") == "zh" else "en"
        old = [m for m in _by_url(all_cards(), key_url).get(f["url"].lower(), []) if m.get("status") not in OPEN_STATUSES]
        last = max(old, key=lambda m: int(re.sub(r"\D", "", m["id"]) or 0), default=None)
        return (AGAIN[lang].replace("{when}", f["reviewed_at"][:10]).replace("{head}", (f.get("reviewed") or "?")[:9])
                .replace("{card}", AGAIN_CARD[lang].replace("{id}", last["id"]).replace("{path}", last["path"]) if last else ""))
    return intake_start(repo, int(n), extra, claude=claude, lang=lang, trust=trust)


def review_leave(key, back=False):
    """Says no more of a PR until its author does something (or `back`: does again)."""
    from .intake import intake_lock, intake_state, save_intake_state
    f = _known(key)
    with intake_lock(wait=True):
        st = intake_state()
        left = st.setdefault(REVIEW_SOURCE, {}).setdefault("left", {})
        if back:
            left.pop(key, None)
        else:
            left[key] = {"at": now_iso(), "head": f["head"]}
        save_intake_state(st)
    return {"key": key, "left": not back}


def review_nudge(key):
    """A message asking the author how it is going, as a draft on the Messages page: {draft}; with Messages
    off, only its {text}. Nothing is sent."""
    from .messages import draft_add, draft_open, msg_edit, msg_state
    f = _known(key)
    link, name = f["url"], f["name"] or f["author"]
    at = local_dt(f.get("mine_at"))
    text = (NUDGE.replace("{name}", name.split()[0] if name else "").replace("{link}", link).replace("{day}", f"{at:%b} {at.day}" if at else "earlier")
            .replace("{title}", f["title"]))
    if msg_state().get("on") is not True:
        return {"text": text}
    with msg_edit() as st:
        d = next((d for d in st["drafts"] if d.get("pr") == key and draft_open(d)), None) or draft_add(st, text, "hq", name=name, pr=key)
        return {"draft": d["id"]}


def review_set(duty, pairs):
    """Changes the queue's settings in the duty's Auto intake section: run, ask_over, per_day."""
    from .projects import load_project, project_file, set_intake_line, write_project_section
    p = load_project(duty)
    if not p or not p.get("intake", {}).get(REVIEW_SOURCE):
        die(f"{duty}: no {REVIEW_SOURCE} in its Auto intake section")
    new = {}
    for x in pairs:
        k, _, v = x.partition("=")
        if not (k == "run" and v in ("yes", "no") or k == "ask_over" and v.isdigit() or k == "per_day" and v.isdigit() and int(v) > 0):
            die(f"{x}: run=yes|no, ask_over=<lines, 0 for never>, per_day=<1 or more>")
        new[k] = v
    if not new:
        die("nothing to set: run=yes|no, ask_over=N, per_day=N")
    path = project_file(duty)
    with card_lock(path):
        text = load_project(duty)["raw"]["intake"]
        for k, v in new.items():
            text = set_intake_line(text, REVIEW_SOURCE, k, v)
        write_project_section(path, "intake", text, p["kind"])
    return {"duty": duty, **new}


def save_queue(me, prs):
    atomic_write(queue_path(), json.dumps({"at": now_iso(), "me": me, "prs": prs}, ensure_ascii=False, indent=1) + "\n")
