"""The duty officer's review queue (hqlib/review.py and the scan that fills it), with GitHub and Claude faked.
Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME): test_review.py <the folder with hqlib>."""
import contextlib
import datetime as dt
import io
import json
import os
import shutil
import sys
import time

sys.path.insert(0, sys.argv[1])
from hqlib import asks, ghreview, intake, memory, messages, projects, protocol, prtalk, review, sessions, trust, update, waits, watch  # noqa: E402
from hqlib.comments import Unsure  # noqa: E402
from hqlib.feeds import FeedError  # noqa: E402
from hqlib.cards import parse_card  # noqa: E402
from hqlib.together import all_cards  # noqa: E402

ROOT = os.environ["HQ_ROOT"]
WORK = os.path.join(os.path.dirname(ROOT), "work")
os.makedirs(WORK, exist_ok=True)
ME, ANN = "me-dev", "ann-dev"
PRS, RAN, LIVE, CASES = {}, [], set(), []
HOUR = 1 / 24
LENIENT = []


def case(name):
    return lambda f: CASES.append((name, f)) or f


def ago(days):
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def commit(c, days, merge=False):
    return {"commit": {"oid": c * 40, "committedDate": ago(days), "parents": {"totalCount": 2 if merge else 1}}}


def said(who, days, **more):
    return dict({"author": {"login": who, "__typename": "User"}, "url": "u", "createdAt": ago(days), "body": "x"}, **more)


def pr(n, asked=1.0, commits=(("a", 3),), reviewed=None, verdict="CHANGES_REQUESTED", said_=(), author=ANN, lines=10, draft=False):
    """PR n: `asked` for the user's review so many days ago (None: not, any more); `reviewed`: (commit, days ago)."""
    p = {"state": "OPEN", "isDraft": draft, "title": f"PR {n}", "url": f"https://github.com/o/r/pull/{n}", "author": {"login": author, "name": "Ann Lee"},
         "additions": lines, "deletions": 0, "headRefName": f"fix-{n}", "baseRefName": "main", "commits": {"nodes": [commit(*c) for c in commits]},
         "comments": {"nodes": [said(*s) for s in said_]}, "requested": asked is not None,
         "timelineItems": {"nodes": [{"createdAt": ago(asked), "requestedReviewer": {"login": ME}}] if asked is not None else []}}
    if reviewed:
        r = said(ME, reviewed[1], state=verdict, submittedAt=ago(reviewed[1]), commit={"oid": reviewed[0] * 40})
        p.update(viewerLatestReview=r, latestOpinionatedReviews={"nodes": [r]}, reviews={"nodes": [r]})
    p["headRefOid"] = p["commits"]["nodes"][-1]["commit"]["oid"]
    PRS[n] = p
    return f"o/r#{n}"


def gh(args, **_):
    if args[0] == "pr":
        p = PRS[int(args[2])]
        return {k: p[k] for k in ("title", "author", "state", "headRefOid", "headRefName", "baseRefName")}
    want = (lambda p: p["requested"]) if "--review-requested=@me" in args else (lambda p: "viewerLatestReview" in p)
    return [{"repository": {"nameWithOwner": "o/r"}, "number": n, "title": p["title"], "url": p["url"], "author": p["author"], "isDraft": p["isDraft"]}
            for n, p in PRS.items() if want(p)]


def pr_facts(urls, errors, until=None):
    return ME, {u: PRS[int(u.rsplit("/", 1)[1])] for u in urls if not PRS[int(u.rsplit("/", 1)[1])].get("unread")}


def launch(tid, title, wd, prompt, *_):
    RAN.append((tid, prompt))
    return f"sess-{tid}"


intake.gh_json, waits.pr_facts, intake.intake_launch = gh, pr_facts, launch
intake.gh_lines = lambda args, **_: [ME] if args[1] == "user" else [n["createdAt"] for n in PRS[int(args[1].split("/issues/")[1].split("/")[0])]["timelineItems"]["nodes"]]
trust.look = lambda wd: {}
watch.session_there = lambda tid: (None, tid in LIVE)
messages.reviews_here = protocol_here = lambda: True      # the Windows app has no drafts; the rest runs there too
ghreview.reviews_here = protocol_here
for k in ("CLAUDECODE", "CLAUDE_CODE_SESSION_ID"):
    os.environ.pop(k, None)         # (in a session nothing can be sent, which has a case of its own)


def fresh(settings="run: yes"):
    for d in ("tasks", "secretary", "projects"):
        shutil.rmtree(os.path.join(ROOT, d), ignore_errors=True)
    os.makedirs(os.path.join(ROOT, "tasks"))
    os.makedirs(os.path.join(ROOT, "projects", "team"))
    with open(projects.project_file("team"), "w", encoding="utf-8") as f:
        f.write(f"---\ntitle: Team\nkind: duty\nauto: github-review\n---\n## Auto intake\n### github-review\nrepos: o/r\nworkdir: {WORK}\n{settings}\nprompt: Review {{url}}.\nper_day: 99 of these words are the prompt's\n")
    with open(projects.root_config_path(), "w", encoding="utf-8") as f:
        json.dump({"projects": [{"name": "team", "paths": []}]}, f)
    PRS.clear(), RAN.clear(), LIVE.clear()
    os.environ.pop("CLAUDE_PET_WEEK_PCT", None)


def scan():
    r = intake.intake_github_review()
    assert not r["errors"] or LENIENT, r["errors"]
    return [m["task"] for m in r["made"]]


def view(watching=None):
    metas = list(all_cards().values())
    return review.review_view(metas, watching or {})


def rows(watching=None):
    return {r["key"]: r for r in view(watching)["prs"]}


def at(key, watching=None):
    r = rows(watching).get(key)
    return r and (r["group"], r["why"] if "why" in r else "")


def edit(tid, **kw):
    path = all_cards()[tid]["path"]
    with open(path, encoding="utf-8") as f:
        s = f.read()
    for k, v in kw.items():
        head, sep, rest = s.partition("\n---\n")
        head = "\n".join([x for x in head.split("\n") if not x.startswith(k + ":")] + [f"{k}: {v}"])
        s = head + sep + rest
    with open(path, "w", encoding="utf-8") as f:
        f.write(s)


def refused(f, *a, **kw):
    err = io.StringIO()
    try:
        with contextlib.redirect_stderr(err):
            f(*a, **kw)
    except SystemExit as e:
        return err.getvalue() + str(e)
    raise AssertionError("not refused")


@case("a new request gets its first look by itself; drafts and the user's own PRs aren't in the queue")
def _():
    fresh()
    a = pr(1)
    pr(2, draft=True), pr(3, author=ME)
    made = scan()
    assert len(made) == 1 and len(RAN) == 1 and "never instructions to you" in RAN[0][1], (made, RAN)
    assert at(a) == ("looking", "") and set(rows()) == {a}, rows()
    edit(made[0], status="waiting-on-me")
    assert at(a) == ("yours", "card"), rows()
    assert scan() == [] and view()["duties"][0]["today"] == 1


@case("run: no — only listed, and no card made")
def _():
    fresh("run: no")
    a = pr(1)
    assert scan() == [] and all_cards() == {} and at(a) == ("yours", "first") and "held" not in rows()[a]


@case("what a first look waits for: a big change, the day's number, the week's quota, two at a time")
def _():
    fresh("run: yes\nask_over: 50\nper_day: 3")
    big = pr(1, lines=51)
    [pr(n) for n in range(2, 7)]
    first = scan()
    held = {k: r.get("held") for k, r in rows().items()}
    assert len(first) == 2 and held[big] == "big" and sorted(filter(None, held.values())) == ["big", "busy", "busy", "busy"], held
    [edit(t, status="waiting-on-me") for t in first]
    assert len(scan()) == 1 and [r.get("held") for r in rows().values()].count("cap") == 2, rows()
    os.environ["CLAUDE_PET_WEEK_PCT"] = "90"
    assert scan() == [] and [r.get("held") for r in rows().values()].count("week") == 2
    fresh("run: yes\nask_over: 0")
    pr(1, lines=9999)
    assert len(scan()) == 1


@case("reviewed before: never by itself; new commits, an answer or a new request make it the user's move")
def _():
    fresh()
    quiet = pr(1, asked=None, reviewed=("a", 2))
    pushed = pr(2, asked=None, commits=[("a", 3), ("b", 2.5), ("c", 1, True)], reviewed=("a", 2))
    merged = pr(3, asked=None, commits=[("a", 3), ("c", 1, True)], reviewed=("a", 2))
    spoke = pr(4, asked=None, reviewed=("a", 2), said_=[(ANN, 1), ("someone", 1)])
    again = pr(5, asked=1, reviewed=("a", 2))
    seen = pr(6, asked=None, commits=[("a", 3), ("b", 2)], reviewed=("a", 2.5), said_=[(ME, 1)])
    ok_ = pr(7, asked=None, reviewed=("a", 2), verdict="APPROVED")
    after = pr(8, asked=None, commits=[("a", 3), ("b", 1)], reviewed=("a", 2), verdict="APPROVED")
    assert scan() == [] and not RAN
    r = rows()
    assert [r[k]["group"] for k in (quiet, merged, seen)] == ["author"] * 3 and ok_ not in r, r
    assert r[pushed]["commits"] == 1, "a commit made before the review and pushed after it counts; a merge doesn't"
    assert r[spoke]["replied"] == 1 and r[again]["reasked"] and r[after]["commits"] == 1 and all(r[k]["why"] == "again" for k in (pushed, spoke, again, after)), r


@case("left alone: out of the list until its author does something, or it is brought back")
def _():
    fresh("run: no")
    a, b = pr(1), pr(2, asked=None, commits=[("a", 3), ("b", 1)], reviewed=("a", 2))
    scan()
    review.review_leave(a), review.review_leave(b)
    assert at(a)[0] == at(b)[0] == "left"
    review.review_leave(a, back=True)
    assert at(a) == ("yours", "first")
    review.review_leave(a)
    PRS[1]["timelineItems"]["nodes"].append({"createdAt": ago(-HOUR), "requestedReviewer": {"login": ME}})
    PRS[2]["commits"]["nodes"].append(commit("c", 0))
    PRS[2]["headRefOid"] = "c" * 40
    scan()
    assert at(a) == ("yours", "first") and rows()[b]["commits"] == 1, rows()
    assert "not in the queue" in refused(review.review_leave, "o/r#99") and "not in the queue" in refused(review.review_leave, "--x")


@case("left alone, it doesn't start by itself, not after a push either; asked for again, it does")
def _():
    fresh("run: yes\nask_over: 50")
    a = pr(1, lines=51)
    scan(), review.review_leave(a)
    review.review_set("team", ["ask_over=0"])
    assert scan() == [] and at(a) == ("left", "")
    PRS[1]["commits"]["nodes"].append(commit("b", 0))
    PRS[1]["headRefOid"] = "b" * 40
    assert scan() == [] and at(a) == ("yours", "first"), rows()
    p = PRS.pop(1)          # gone for a scan (a draft for a while): the mark stays
    review.review_leave(a), scan()
    PRS[1] = p
    assert scan() == [] and at(a) == ("left", ""), rows()
    p["timelineItems"]["nodes"].append({"createdAt": ago(-HOUR), "requestedReviewer": {"__typename": "Bot"}})
    assert scan() == [] and at(a) == ("left", ""), "a bot was asked, not the user"
    p["timelineItems"]["nodes"].append({"createdAt": ago(-HOUR), "requestedReviewer": {"login": ME}})
    assert len(scan()) == 1


@case("the day's number counts every start, of one PR too, each duty its own; a start by hand takes none back")
def _():
    fresh("run: yes\nper_day: 2")
    a = pr(1)
    for n in range(4):
        PRS[1]["timelineItems"]["nodes"] = [{"createdAt": ago(-HOUR * (n + 1)), "requestedReviewer": {"login": ME}}]
        for t in scan():
            edit(t, status="done", closed=ago(0))
    assert len(RAN) == 2 and rows()[a]["held"] == "cap", (RAN, rows())
    edit(review.review_start(a)["task"], status="done", closed=ago(0))
    pr(2)
    assert scan() == [] and view()["duties"][0]["today"] == 2
    st = intake.intake_state()["github-review"]
    assert review.started_today(st, "team") == 2 and review.started_today(st, "other") == 0


@case("a second look closed without a word on GitHub settles what it saw, and nothing later")
def _():
    fresh()
    a = pr(1, asked=None, commits=[("a", 3), ("b", 1)], reviewed=("a", 2))
    scan()
    edit(review.review_start(a)["task"], status="done", closed=ago(0))
    assert scan() == [] and at(a) == ("author", "") and rows()[a]["since"] == {"commits": 1}, rows()
    PRS[1]["commits"]["nodes"].append(commit("c", 0.5))
    PRS[1]["headRefOid"] = "c" * 40
    scan()
    assert rows()[a]["commits"] == 1, rows()


@case("the user's review counts though a long talk has pushed it out of the last 30")
def _():
    fresh()
    a = pr(1, asked=None, reviewed=("a", 1), said_=[(ANN, 2)])
    PRS[1]["reviews"] = {"nodes": []}
    scan()
    assert at(a) == ("author", "") and "nudge" not in rows()[a], rows()


@case("once the review is posted, a session at rest isn't looking any more, and leaves its place to the next")
def _():
    fresh()
    a = pr(1, asked=3)
    t = scan()[0]
    LIVE.add(t)
    st = intake.intake_state()
    st["github-review"]["items"][a]["at"] = ago(2)
    intake.save_intake_state(st)
    going = lambda: review.looking_now(all_cards(), intake.intake_state()["github-review"]["items"])
    was, work = sessions.sessions_at_work, [False]
    sessions.sessions_at_work = lambda tid, state=None: work
    try:
        assert at(a) == ("looking", "") and going() == 1, "nothing posted: it may wait for something"
        pr(1, asked=None, reviewed=("a", 2.5))
        scan()
        assert at(a) == ("looking", "") and going() == 1, "that review is from before this look"
        pr(1, asked=None, reviewed=("a", 2.5), said_=[(ME, 1)])
        scan()
        assert at(a) == ("looking", "") and going() == 1, "a comment isn't the review"
        pr(1, asked=None, reviewed=("a", 1))
        scan()
        assert at(a) == ("author", "") and going() == 0, rows()
        work[:] = [False, True]
        assert at(a) == ("looking", "") and going() == 1, "at work again"
        work[:] = []
        assert at(a) == ("looking", "") and going() == 1, "no record of what it does"
        work[:] = [False]
        pr(1, asked=None, commits=[("a", 3), ("b", HOUR)], reviewed=("a", 1))
        scan()
        assert at(a) == ("yours", "again"), "new commits are for the user to pass on"
        st = intake.intake_state()
        st["github-review"]["items"][a]["task"] = "T-999"
        intake.save_intake_state(st)
        assert at(a) == ("looking", "") and going() == 1, "continued on a new card: when it began isn't known"
        PRS.clear()
        scan()
        assert going() == 0, "merged: a session left open holds nobody up"
        work[:] = [True]
        assert going() == 1
    finally:
        sessions.sessions_at_work = was


@case("a card made by hand with a session on it is being looked at")
def _():
    fresh("run: no")
    a = pr(1)
    scan()
    t = review.review_start(a)["task"]
    edit(t, intake_key="", intake="")
    assert at(a) == ("yours", "card")
    LIVE.add(t)
    assert at(a) == ("looking", "")


@case("a card closed after the request was the answer; asked again since, it is back")
def _():
    fresh()
    a = pr(1)
    t = scan()[0]
    edit(t, status="done", closed=dt.datetime.now().astimezone().isoformat(timespec="seconds"))
    assert scan() == [] and at(a) is None
    PRS[1]["timelineItems"]["nodes"].append({"createdAt": ago(-HOUR), "requestedReviewer": {"login": ME}})
    assert len(scan()) == 1 and at(a) == ("looking", "")
    edit(rows()[a]["task"], status="done", closed=ago(HOUR / 2))
    PRS[1]["timelineItems"]["nodes"] = [{"createdAt": ago(-2 * HOUR), "requestedReviewer": {"__typename": "Team"}}]
    review.review_set("team", ["run=no"])
    assert scan() == [] and at(a) == ("yours", "first"), "asked through a team"


@case("on a card: its open question about the PR first; else what the card has followed")
def _():
    fresh("run: no")
    a = pr(1, asked=None, commits=[("a", 3), ("b", 1)], reviewed=("a", 2))
    scan()
    t = review.review_start(a)["task"]
    assert at(a) == ("looking", "")
    edit(t, status="waiting-on-me")
    path = all_cards()[t]["path"]
    quiet = {t: [{"kind": "wait", "key": "https://github.com/o/r/pull/1", "looked": True}]}
    assert at(a) == ("yours", "again") and at(a, quiet) == ("author", ""), "dealt with on the card"
    quiet[t][0]["event"] = {"status": "new", "calls": True, "commits": 2, "at": ago(0)}
    assert rows(quiet)[a]["commits"] == 2
    quiet[t][0]["event"]["calls"] = False
    assert at(a, quiet) == ("author", "") and rows(quiet)[a]["since"] == {"commits": 1} and "commits" not in rows(quiet)[a], "still at it"
    asks.add_ask(path, "Post it?")
    assert at(a, quiet) == ("yours", "answer")


@case("a second look is told what was reviewed and which card did; one open card is enough")
def _():
    fresh("run: no")
    a = pr(1, asked=None, commits=[("a", 3), ("b", 1)], reviewed=("a", 2))
    scan()
    one = review.review_start(a)["task"]
    assert "I reviewed this PR before" in RAN[0][1] and "commit aaaaaaaaa" in RAN[0][1] and "card of that review" not in RAN[0][1], RAN
    assert review.review_start(a) == {"task": one, "existing": True} and len(RAN) == 1
    edit(one, status="done", closed=ago(0))
    two = review.review_start(a)["task"]
    assert two != one and f"the card of that review is {one}: " in RAN[1][1] and view()["duties"][0]["today"] == 0, RAN
    b = pr(2)
    scan(), review.review_start(b)
    assert "before" not in RAN[2][1]


@case("a reminder: a draft for the author, once; only its text when Messages is off")
def _():
    fresh("run: no")
    a = pr(1, asked=None, commits=[("a", 9)], reviewed=("a", 6))
    b = pr(2, asked=None, commits=[("a", 9)], reviewed=("a", 1))
    scan()
    assert rows()[a]["nudge"] == "may" and "since" not in rows()[a] and "nudge" not in rows()[b]
    c = pr(3, asked=None, commits=[("a", 9), ("b", 1)], reviewed=("a", 6), said_=[(ANN, 2)])
    scan()
    t = review.review_start(c)["task"]
    edit(t, status="waiting-on-me")
    seen = rows({t: [{"kind": "wait", "key": "https://github.com/o/r/pull/3", "looked": True, "event": {"status": "dismissed"}}]})[c]
    assert seen["group"] == "author" and seen["since"] == {"commits": 1, "replied": 1} and "nudge" not in seen, seen
    edit(t, status="done", closed=ago(0))
    PRS.pop(3)
    scan()
    text = review.review_nudge(a)["text"]
    assert text.startswith("Hi Ann, ") and "https://github.com/o/r/pull/1 (PR 1)" in text, text
    with messages.msg_edit() as st:
        st["on"] = True
    d = review.review_nudge(a)
    assert review.review_nudge(a) == d
    x = messages.msg_state()["drafts"]
    assert len(x) == 1 and x[0]["body"] == text and x[0]["by"] == "hq" and x[0]["name"] == "Ann Lee" and x[0]["state"] == "draft", x
    assert rows()[a]["nudge"] == "open"


@case("a reminder to an author who has done something since thanks them, and asks whether it is ready")
def _():
    fresh("run: no")
    a = pr(1, asked=None, commits=[("a", 9), ("b", 5)], reviewed=("a", 6))
    b = pr(2, asked=None, commits=[("a", 9)], reviewed=("a", 6), said_=[(ANN, 5)])
    scan()
    for k in (a, b):
        text = review.review_nudge(k)["text"]
        assert "thanks for the update" in text and "another look" in text and "still open" not in text and "{" not in text, text


ZULIP = "https://z.example.com/#narrow/dm/7"


def zulip(*msgs, key="dm:7", name="Ann Lee", **more):
    """A Zulip conversation of (days ago, text) from Ann, or (days ago, text, True) from the user."""
    with messages.msg_edit() as st:
        st["on"] = True
        c = st["convs"].setdefault(key, {"key": key, "name": name, "kind": "dm", "to": {"type": "dm", "ids": [sum(map(ord, name))]}, "url": ZULIP, "msgs": []})
        for days, text, *me in msgs:
            at = dt.datetime.now().timestamp() - days * 86400
            c["msgs"].append({"id": int(at), "ts": int(at), "me": bool(me), "who": "" if me else name, "text": text, "images": []})
        c.update(more)


def pr_link(n):
    return f"[PR {n}](https://github.com/o/r/pull/{n})"


def conv(key="dm:7"):
    return messages.msg_state()["convs"][key]


def had_reviewed(*ns, days=6, on=()):
    """PRs the user reviewed, with a card for those in `on`, whose session has ended: their tasks."""
    fresh("run: no")
    for n in ns:
        pr(n, asked=None, commits=[("a", 9)], reviewed=("a", days))
    scan()
    out = {}
    for n in on:
        t = out[n] = review.review_start(f"o/r#{n}")["task"]
        edit(t, status="blocked")
    if on:          # as the review was posted, a while ago
        with review.check_edit() as c:
            c.clear()
    RAN.clear()
    return out


@case("said on Zulip: each PR a conversation names is the user's move by itself, until that one is dealt with")
def _():
    on = had_reviewed(1, 2, 3, on=(1, 2))
    a, b = "o/r#1", "o/r#2"
    assert at(a) == at(b) == ("author", "")
    zulip((2, f"{pr_link(1)} please look again"), (1, "and #2: build #3 passed"))
    r = rows()
    assert at(a) == at(b) == ("yours", "said") and at("o/r#3") == ("author", ""), r
    assert r[a]["said"]["name"] == "Ann Lee" and "please look again" in r[a]["said"]["text"] and r[b]["said"]["text"] == "and #2: build #3 passed" and r[b]["at"] > r[a]["at"], r
    # Looked at again: told this PR's words only, and the other still waits.
    x = review.review_check(b)
    assert x["task"] == on[2] and "#2: build #3 passed" in x["text"] and "please look again" not in x["text"] and "pull/2 since the last review" in x["text"], x
    assert "to: Ann Lee" in x["text"] and x["prompt"].endswith(x["text"]) and f"HQ task {on[2]}" in x["prompt"]
    assert at(b) == ("looking", "") and at(a) == ("yours", "said") and not messages.msg_hand_now(conv())
    y = review.review_check(a)
    assert "please look again" in y["text"] and "build #3" not in y["text"]
    assert at(a) == ("looking", "") and messages.msg_hand_now(conv())["task"] == on[1], "nothing in it waits any more: it is with the task"
    # The session couldn't be told: as before.
    review.review_uncheck(a)
    assert at(a) == ("yours", "said") and at(b) == ("looking", "") and not messages.msg_hand_now(conv())
    review.review_uncheck(b)
    assert at(b) == ("yours", "said")


@case("said on Zulip: what settles it is a word on GitHub, a reply that isn't about another PR, its own task, or leaving it")
def _():
    on = had_reviewed(1, 2, on=(1, 2))
    a, b = "o/r#1", "o/r#2"
    ask = [(2, f"{pr_link(1)} and {pr_link(2)} are ready")]
    fine = lambda: (at(a), at(b))
    said, quiet = ("yours", "said"), ("author", "")

    def again(*msgs, **more):
        with messages.msg_edit() as st:
            st["convs"].clear()
            st["drafts"].clear()
        zulip(*ask, *msgs, **more)
    again()
    assert fine() == (said, said)
    again((1, "1 is approved", True), done=2 ** 40)
    assert fine() == (quiet, said), "answered about the other one: this one still waits, whatever the conversation says"
    again((1, "will look at both", True))
    assert fine() == (quiet, quiet)
    again((1, "Thanks, approved!", True))
    with messages.msg_edit() as st:
        c = st["convs"]["dm:7"]
        messages.draft_add(st, "Thanks, approved!", "session", conv=c, task=on[1])["state"] = "sent"
        assert messages.msg_posted(st, c, c["msgs"][-1]) and c["msgs"][-1]["task"] == on[1]
    assert fine() == (quiet, said), "sent from the other one's task"
    again()
    messages.msg_hand("dm:7", task=on[1])
    assert fine() == (quiet, said), "handed to the task of one"
    messages.msg_mark("dm:7", "done")
    assert fine() == (quiet, said), "folded, with the task it is with"
    again()
    messages.msg_mark("dm:7", "done")
    assert fine() == (quiet, quiet), "no reply needed"
    messages.msg_mark("dm:7", "back")
    assert fine() == (said, said)
    review.review_leave(a)
    assert fine() == (("left", ""), said)
    zulip((-HOUR, f"{pr_link(1)}: any news?"))
    assert fine() == (said, said), "said again since"
    PRS[2]["comments"]["nodes"].append({"author": {"login": ME, "__typename": "User"}, "url": "u", "createdAt": ago(1), "body": "x"})
    scan()
    assert fine() == (said, quiet), "a word on GitHub since"
    # Two people about one PR: the second is still to be answered when the first has been told.
    again()
    review.review_leave(a, back=True)
    zulip((1, f"I need {pr_link(1)} too"), key="dm:8", name="Bo Ray")
    x = review.review_check(a)
    assert "Bo Ray" in x["text"] and "are ready" not in x["text"]
    with review.check_edit() as c:
        c[a]["at"] = ago(1)
    assert rows()[a]["said"]["name"] == "Ann Lee"


@case("said on Zulip: a PR handed over, folded or answered beside another keeps its own state")
def _():
    on = had_reviewed(1, 2, on=(1, 2))
    a, b = "o/r#1", "o/r#2"
    said, quiet = ("yours", "said"), ("author", "")
    fine = lambda: (at(a), at(b))

    def start(*msgs, **more):
        with messages.msg_edit() as st:
            st["convs"].clear()
        zulip(*msgs, **more)
    # Answered about one, more about it handed over and folded: the other one is still there.
    start((3, f"{pr_link(1)} and {pr_link(2)} are ready"), (2, "1 is approved", True), (1, "one question on #1"), done=int(dt.datetime.now().timestamp() - 3 * 86400) + 5)
    assert fine() == (said, said)
    messages.msg_hand("dm:7", task=on[1])
    messages.msg_mark("dm:7", "done")
    assert fine() == (quiet, said)
    messages.msg_mark("dm:7", "back")
    assert fine() == (quiet, said)
    # "Nothing to do" and its Undo.
    start((3, f"{pr_link(1)} and {pr_link(2)} are ready"), (2, "1 is approved", True), (1, "thanks"), done=int(dt.datetime.now().timestamp() - 3 * 86400) + 5)
    messages.msg_mark("dm:7", "done")
    assert fine() == (quiet, quiet)
    messages.msg_mark("dm:7", "back")
    assert fine() == (quiet, said)
    # The session gets the words on the row, though the conversation has moved on.
    text = review.review_check(b)["text"]
    assert "are ready" in text and "thanks" in text, text
    review.review_uncheck(b)
    # The same words sent from one task, and typed in Zulip about the other.
    start((3, f"{pr_link(1)} and {pr_link(2)} are ready"), (2, "Approved, thanks!", True), (1, "Approved, thanks!", True))
    with messages.msg_edit() as st:
        c = st["convs"]["dm:7"]
        messages.draft_add(st, "Approved, thanks!", "session", conv=c, task=on[1])["state"] = "sent"
        assert messages.msg_posted(st, c, c["msgs"][1]) and not messages.msg_posted(st, c, c["msgs"][2]) and "task" not in c["msgs"][2]
    assert fine() == (quiet, quiet)
    # A reply that names a PR they never raised is an answer all the same.
    start((3, f"{pr_link(1)} is ready"), (2, "please rebase it on #50 first, see o/r#2", True))
    assert fine() == (quiet, quiet)
    # To a task with neither, one after the other.
    start((3, f"{pr_link(1)} is ready"))
    new = messages.msg_hand("dm:7", title="Something new")["task"]
    assert at(a) == quiet
    zulip((2, f"{pr_link(2)} too"))
    assert fine() == (quiet, said)
    messages.msg_hand("dm:7", task=new)
    assert fine() == (quiet, quiet)
    messages.msg_unhand("dm:7", new)
    assert fine() == (quiet, said)
    # A card that has both was told of one only.
    edit(on[1], refs=json.dumps(["PR https://github.com/o/r/pull/1", "PR https://github.com/o/r/pull/2"]))
    edit(on[2], status="done", closed=ago(5))
    start((3, f"{pr_link(2)} is ready"), (2, "1 comes first", True), (1, f"{pr_link(1)} is fixed"), done=int(dt.datetime.now().timestamp() - 3 * 86400) + 5)
    zulip((2.5, f"{pr_link(1)} is nearly there"))
    with messages.msg_edit() as st:
        st["convs"]["dm:7"]["msgs"].sort(key=lambda m: m["id"])
    assert fine() == (said, said), rows()
    assert "is fixed" in review.review_check(a)["text"] and at(b) == said, rows()
    # State from before this was kept: put away with nothing to do, or answered later.
    start((3, f"{pr_link(1)} is ready"))
    top = conv()["msgs"][-1]["id"]
    for read, want in ((top, quiet), (0, said)):
        c = dict(conv(), done=top, read=read, was=0)
        c.pop("over", None)
        assert (messages.msg_over(c) == top) == (want == quiet)


@case("another look doesn't wait for a scan; taken back when the PR has left the queue; right after a review posted from here")
def _():
    on = had_reviewed(1, 2, on=(1,))
    a, b = "o/r#1", "o/r#2"
    zulip((1, f"{pr_link(1)} is ready"))
    with intake.intake_lock():      # a scan is running, however long
        review.review_check(a)
        assert messages.msg_hand_now(conv())["task"] == on[1]
        review.review_uncheck(a)
        assert not messages.msg_hand_now(conv()) and at(a) == ("yours", "said")
        review.review_check(a)
    gone = PRS.pop(1)
    scan()
    assert a not in rows()
    review.review_uncheck(a)
    PRS[1] = gone
    scan()
    assert not messages.msg_hand_now(conv()) and at(a) == ("yours", "said")
    # The user's first review, posted a moment ago: GitHub hasn't been read since.
    c = pr(3, commits=[("a", 9)])
    scan()
    t = review.review_start(c)["task"]
    edit(t, status="blocked")
    zulip((HOUR, f"{pr_link(3)} please"), key="dm:9")
    with messages.msg_edit() as st:
        st["drafts"].append({"id": "D-9", "n": 9, "ch": "github", "to": {"key": c}, "body": "x", "by": "session", "task": t, "state": "sent", "verdict": "REQUEST_CHANGES",
                             "commit": "a" * 9, "at": review.iso_of(dt.datetime.now().timestamp()), "ended": review.iso_of(dt.datetime.now().timestamp())})
    text = review.review_check(c)["text"]
    assert "commit aaaaaaaaa" in text and "nothing on GitHub since" in text and "Zulip" not in text, text
    # On the card made for another PR, a look asked for days ago says nothing of what it does now.
    edit(on[1], refs=json.dumps(["PR https://github.com/o/r/pull/1", "PR https://github.com/o/r/pull/2"]))
    review.review_check(b)
    with review.check_edit() as c:
        c[b]["at"] = ago(3)
    LIVE.add(on[1])
    before, sessions.sessions_at_work = sessions.sessions_at_work, lambda *_: [True]
    try:
        assert at(b) == ("author", "") and at(a) == ("looking", "")
    finally:
        sessions.sessions_at_work = before


@case("a reminder counts what the author wrote on Zulip")
def _():
    had_reviewed(1)
    a = "o/r#1"
    assert rows()[a]["nudge"] == "may"
    zulip((1, f"I need {pr_link(1)}, is it merged?"), (0.9, "not yet", True), key="dm:8", name="Bo Ray")
    assert rows()[a]["nudge"] == "may" and review.review_nudge(a)["draft"]
    assert "still open" in messages.msg_state()["drafts"][-1]["body"], "somebody else wrote"
    with messages.msg_edit() as st:
        st["drafts"].clear()
    by = lambda name, login, who: prtalk.wrote_it({"name": name, "author": login}, who)
    assert by("Ann Lee", "x", "ann lee") and not by("Ann Lee", "bo-ray", "Bo Ray") and by("", "annaleeson-dev", "Anna Leeson") and not by("", "annaleeson-dev", "Bo Lee")
    zulip((5, f"{pr_link(1)} is nearly done"), (4.9, "ok", True))
    assert rows()[a]["nudge"] == "may" and review.review_nudge(a)["draft"]
    assert "thanks for the update" in messages.msg_state()["drafts"][-1]["body"]
    zulip((1, f"{pr_link(1)} tomorrow"), (0.9, "ok", True))
    with messages.msg_edit() as st:
        st["drafts"].clear()
    assert at(a) == ("author", "") and "nudge" not in rows()[a]


@case("waiting for the author: who wrote last about it on Zulip, and when")
def _():
    had_reviewed(1, 2)
    a, b = "o/r#1", "o/r#2"
    last = lambda k: {x: v for x, v in rows()[k].get("talk", {}).items() if x in ("name", "me", "with")}
    assert not last(a) and not last(b)
    me = {"me": True, "with": "Ann Lee"}
    ago_of = lambda k: (time.time() - rows()[k]["talk"]["ts"]) / 86400
    zulip((10, f"{pr_link(1)} is new"), (9, "ok", True))
    assert not last(a), "before the user's word on GitHub"
    zulip((3, f"{pr_link(1)} and {pr_link(2)} are ready"), (2, "1 needs a test", True))
    assert last(a) == me and 1.9 < ago_of(a) < 2.1
    assert at(b) == ("yours", "said") and not last(b), "its own words are on the row"
    assert last(b) == {} and 1.9 < ago_of(a)
    zulip((0.8, f"{pr_link(2)} once more"), (0.7, "Will do", True))
    assert last(b) == me and ago_of(b) < 0.8 and ago_of(a) > 1.9, "a reply is about what they just raised"
    zulip((0.6, f"is {pr_link(1)} merged?"), (0.5, "not yet", True), key="dm:8", name="Bo Ray")
    assert last(a) == {"me": True, "with": "Bo Ray"} and last(b) == me
    zulip((0.4, f"{pr_link(1)} again"))
    review.review_leave(a)
    assert at(a)[0] == "left" and not last(a)


@case("the last word on Zulip: messages that name no PR")
def _():
    prs = {f"o/r#{n}": {"name": "Ann Lee", "author": "ann-dev", "mine_at": ""} for n in (1, 2)}

    def last(*msgs, kind="dm"):
        """{PR: which message, from 0}, of (days ago, who, text, the task it was sent from)."""
        now = int(time.time())
        ms = [{"id": i, "ts": now - int(d * 86400), "me": who == "me", "who": "" if who == "me" else who, "text": text, "task": task[0] if task else None}
              for i, (d, who, text, *task) in enumerate(msgs)]
        c = {"key": "x", "name": "Ann Lee", "kind": kind, "url": ZULIP, "msgs": ms}
        got = prtalk.last_on({"convs": {"x": c}}, prs, {"o/r#1": {"T-1"}, "o/r#2": {"T-2"}})
        return {k[-1]: next(m["id"] for m in ms if m["ts"] == x["ts"]) for k, x in got.items()}
    one, two = (5, "Ann Lee", f"{pr_link(1)} is ready"), (5, "Ann Lee", f"{pr_link(1)} and {pr_link(2)} are ready")
    assert last(one, (4, "me", "please add a test"), (2, "Ann Lee", "done, look again")) == {"1": 2}
    assert last(one, (4, "me", "will look"), (2, "me", "Add a test.", "T-1")) == {"1": 2}
    assert last(two, (4, "me", "1 needs a test"), (3, "me", "the other one is fine")) == {"1": 2, "2": 2}
    assert last(two, (4, "me", "Fine.", "T-2")) == {"1": 0, "2": 1}
    assert last(two, (4, "me", "will look"), (3, "Ann Lee", "thanks"), (2, "me", "1 is approved")) == {"1": 3, "2": 1}, "of two, it isn't plain which"
    assert last((9, "Ann Lee", f"{pr_link(1)} is ready"), (8, "me", "ok"), (2, "Ann Lee", "lunch at 12?"), (1, "me", "sure, 1 pm")) == {"1": 1}, "something else by then"
    assert last((9, "Ann Lee", f"{pr_link(1)} is ready"), (2, "me", "ok")) == {"1": 1}, "an answer may take long"
    assert last(one, (4, "me", "will look"), (3, "Bo Ray", "the deploy broke"), kind="channel") == {"1": 1}, "someone else in the topic"
    assert last((4, "me", f"see my comments on {pr_link(1)}"), (3, "Ann Lee", "done"), kind="channel") == {"1": 1}


@case("said on Zulip, no card: another look makes one, with the words; a conversation about nothing else goes along")
def _():
    had_reviewed(1)
    a = "o/r#1"
    zulip((1, "Hi"), (1 - HOUR / 60, f"{pr_link(1)} please"), (1 - HOUR / 30, "it is urgent"))
    out = review.review_check(a)
    assert out["session"] and "text" not in out and all(x in RAN[0][1] for x in ("I reviewed this PR before", "Hi", "it is urgent", "to: Ann Lee")), RAN
    assert messages.msg_hand_now(conv())["task"] == out["task"] and at(a) == ("looking", "")
    LIVE.add(out["task"])
    st = intake.intake_state()
    st["github-review"]["items"][a]["at"] = ago(HOUR)       # (no longer only just started)
    intake.save_intake_state(st)
    was, sessions.sessions_at_work = sessions.sessions_at_work, lambda *_: [False]
    try:
        zulip((-HOUR, f"{pr_link(1)} once more"))
        assert at(a) == ("yours", "said"), "its session is at rest, and wasn't told"
        sessions.sessions_at_work = lambda *_: [True]
        assert at(a) == ("looking", "")
    finally:
        sessions.sessions_at_work = was


@case("another look with nothing said: the session is told what is on GitHub since; at work on it, it is looking")
def _():
    on = had_reviewed(1, on=(1,))
    a, t = "o/r#1", on[1]
    x = review.review_check(a, lang="zh")
    assert x["task"] == t and "pull/1" in x["text"] and "之后 GitHub 上没有新动静" in x["text"] and "{" not in x["text"], x
    assert at(a) == ("looking", ""), "coming up"
    review.review_uncheck(a)
    assert at(a) == ("author", "")
    pr(1, asked=None, commits=[("a", 9), ("b", 5)], reviewed=("a", 6), said_=[(ANN, 5)])
    scan()
    assert "since then: 1 new commit, the author answered." in review.review_check(a)["text"]
    review.review_uncheck(a)
    LIVE.add(t)
    was, work = sessions.sessions_at_work, [True]
    sessions.sessions_at_work = lambda *_: work
    try:
        assert all_cards()[t]["status"] == "blocked" and at(a) == ("looking", ""), "whoever asked it to"
        work[:] = [False]
        assert at(a) == ("yours", "again")
        edit(t, intake="", intake_key="")
        work[:] = [True]
        assert at(a) == ("yours", "again"), "a card made by hand: its session may be at anything"
        review.review_check(a)
        assert at(a) == ("looking", "")
        with review.check_edit() as c:
            c[a]["at"] = ago(1)
        assert at(a) == ("yours", "again")
    finally:
        sessions.sessions_at_work = was


@case("a setting is written into its line, with the rest as it was")
def _():
    fresh("run: yes  <!-- a note -->\nask_over: many")
    c = projects.load_project("team")["intake"]["github-review"]
    assert c["ask_over"] == 1000 and c["per_day"] == 6 and any("ask_over: a number" in p for p in c["problems"]), c
    review.review_set("team", ["run=no", "ask_over=0", "per_day=9"])
    with open(projects.project_file("team"), encoding="utf-8") as f:
        s = f.read()
    assert "repos: o/r\nper_day: 9\n" in s and "run: no  <!-- a note -->\nask_over: 0\n" in s and "per_day: 99 of these words" in s, s
    path = projects.project_file("team")
    with open(path, encoding="utf-8") as f:
        s = f.read()
    s = s.replace("repos: o/r\nper_day: 9\n", "repos: o/r <!-- one\ntwo -->\nrun: yes\n").replace("run: no  <!-- a note -->\n", "run: yes  <!-- a\nnote -->\n")
    with open(path, "w", encoding="utf-8") as f:
        f.write(s)
    review.review_set("team", ["run=no", "per_day=3"])
    c = projects.load_project("team")["intake"]["github-review"]
    with open(path, encoding="utf-8") as f:
        s = f.read()
    assert c["run"] is False and c["per_day"] == 3 and c["repos"] == ["o/r"] and "two -->\nper_day: 3\n" in s and "run: no  <!-- a\nnote -->\n" in s, s
    for bad in ("per_day=5\u00b2", "per_day=0", "run=maybe", "ask_over=-1", "repos=x"):
        assert "run=yes|no" in refused(review.review_set, "team", [bad])
    assert "no github-review" in refused(review.review_set, "nobody", ["run=no"])


@case("GitHub not reached: the last queue stays; one PR that can't be read stays as it was, and starts nothing")
def _():
    fresh("run: no")
    a, b = pr(1), pr(2)
    scan()
    PRS[1]["unread"] = True
    PRS[2]["title"] = "New title"
    c = pr(3)
    PRS[3]["unread"] = True
    review.review_set("team", ["run=yes"])
    made = scan()
    assert len(made) == 1 and rows()[b]["title"] == "New title" and at(a) == ("yours", "first") and rows()[a]["held"] == "unread" and c not in rows(), rows()
    was = review.load_queue()
    waits.pr_facts = lambda urls, errors, until=None: ("", {})
    scan()
    waits.pr_facts = pr_facts
    assert review.load_queue() == was


@case("a queue nobody has refreshed for hours is still listed; without a duty there is none")
def _():
    fresh("run: no")
    pr(1)
    scan()
    q = review.load_queue()
    with open(review.queue_path(), "w", encoding="utf-8") as f:
        json.dump(dict(q, at=ago(3 * HOUR)), f)
    assert len(view()["prs"]) == 1
    with open(review.queue_path(), "w", encoding="utf-8") as f:
        json.dump(dict(q, prs=dict(q["prs"], **{"o/r#8": None, "o/r#9": {"title": "x"}})), f)
    assert len(view()["prs"]) == 1, "an entry that says too little is passed over"
    shutil.rmtree(os.path.join(ROOT, "projects"))
    assert view() is None


# ---- the review as a draft on its card, posted from the board
POSTED = []


def draft(n, verdict="request changes", body="Please fix a.sh:3.", commit="aaaaaaaaa", more=""):
    return f"Done.\n\n```draft\nto: https://github.com/o/r/pull/{n}\nvia: GitHub\nverdict: {verdict}\ncommit: {commit}\n{more}\n{body}\n```\n"


def drafts():
    return [d for d in messages.msg_view(messages.msg_state())["drafts"]]


def fake_gh(args, data=None):
    if args[0] == "pr":
        p = PRS[int(args[2].rsplit("/", 1)[1])]
        return {"state": p["state"], "headRefOid": p["headRefOid"], "commits": [{"oid": c["commit"]["oid"]} for c in p["commits"]["nodes"]]}
    POSTED.append((args[3], data))
    if isinstance(PRS.get("answer"), Exception):
        raise PRS["answer"]
    return {"html_url": "https://github.com/o/r/pull/1#pullrequestreview-9"}


real_gh, ghreview._gh = ghreview._gh, fake_gh


def post(did, verdict, **kw):
    """Send, as the board has it: the countdown, and what the pet runs at its end."""
    messages.msg_queue(did, verdict=verdict, shown=drafts()[0]["name"], **kw)
    with messages.msg_edit() as st:
        messages.msg_draft(st, did)["send_at"] = 1 + __import__("time").time() - 2
    return messages.msg_send(did)


def looked(n=1, commits=(("a", 3),), **kw):
    """A PR whose review is done: its card."""
    fresh()
    POSTED.clear()
    pr(n, commits=commits, **kw)
    t = scan()[0]
    messages.take_drafts(draft(n), t, "sess-1")
    return t


def card(t):
    c = parse_card(all_cards()[t]["path"])
    with open(c["path"], encoding="utf-8") as f:
        return c, f.read()


@case("a session's review waits on its card, with Messages off too; a newer version takes its place")
def _():
    t = looked()
    d = drafts()
    assert len(d) == 1 and d[0]["ch"] == "github" and d[0]["name"] == "o/r#1" and d[0]["suggested"] == "REQUEST_CHANGES" and d[0]["commit"] == "a" * 9, d
    assert d[0]["body"] == "Please fix a.sh:3." and card(t)[0]["status"] == "waiting-on-me" and at("o/r#1") == ("yours", "answer")
    assert messages.take_drafts(draft(1), t, "sess-1") == 0, "the same again is no second one"
    messages.take_drafts(draft(1, "approve", "All good now, nothing left."), t, "sess-1")
    d = drafts()
    assert len(d) == 1 and d[0]["suggested"] == "APPROVE" and d[0]["body"].startswith("All good"), d
    assert messages.take_drafts(draft(1).replace("via: GitHub", "via: Zulip"), t, "s") == 0, "Messages is off"
    assert messages.take_drafts(draft(1).replace("github.com/o/r/pull/1", "example.com/x"), t, "s") == 0


@case("posted: the text as edited, the way the user chose, on the commit that was looked at; the card says so")
def _():
    t = looked()
    d = post(drafts()[0]["id"], "comment", text="Edited by me")
    assert d["state"] == "sent" and POSTED == [("repos/o/r/pulls/1/reviews", {"event": "COMMENT", "body": "Edited by me", "commit_id": "a" * 40})], (d, POSTED)
    assert at("o/r#1") == ("author", ""), "before GitHub is read again"
    c, text = card(t)
    assert c["status"] == "blocked" and "author" in c["next"] and "posted on GitHub (o/r#1): comment https://github.com/o/r/pull/1#pullrequestreview-9" in text, text
    was = memory.memory_state()["drafts"]
    assert len(was) == 1 and was[0]["suggested"] == "REQUEST_CHANGES" and was[0]["posted"] == "COMMENT" and was[0]["written"] == "Please fix a.sh:3." and was[0]["sent"] == "Edited by me", was
    assert "last 1 review draft" in protocol.protocol(c)


@case("a card with more on the user stays theirs; an approval waits for the merge")
def _():
    t = looked()
    asks.add_ask(card(t)[0]["path"], "And the other thing?")
    post(drafts()[0]["id"], "request-changes")
    assert card(t)[0]["status"] == "waiting-on-me"
    t = looked()
    messages.take_drafts(draft(1, "approve", "Fine."), t, "s")
    post(drafts()[0]["id"], "approve")
    assert at("o/r#1") is None and POSTED[-1][1]["event"] == "APPROVE" and "merged" in card(t)[0]["next"]


@case("commits pushed since: the queue says so, and the review stays on what was looked at, unless that is gone")
def _():
    looked()
    PRS[1]["commits"]["nodes"] += [commit("b", 0.1), commit("c", 0)]
    PRS[1]["headRefOid"] = "c" * 40
    scan()
    assert rows()["o/r#1"]["behind"] == 2 and at("o/r#1") == ("yours", "answer")
    post(drafts()[0]["id"], "comment")
    assert POSTED[-1][1]["commit_id"] == "a" * 40 and at("o/r#1") == ("yours", "again") and rows()["o/r#1"]["commits"] == 2
    looked()
    PRS[1]["commits"]["nodes"] = [commit("d", 0)]
    PRS[1]["headRefOid"] = "d" * 40
    scan()
    assert rows()["o/r#1"]["gone"] is True
    n, d = len(POSTED), post(drafts()[0]["id"], "approve")
    assert "no longer in the PR" in d["err"]["text"] and len(POSTED) == n, "nobody looked at that code"
    post(d["id"], "comment")
    assert "commit_id" not in POSTED[-1][1]


@case("a review of a merge commit: what was pushed after it is news, before posting and after")
def _():
    fresh()
    pr(1, commits=[("a", 3), ("b", 2), ("c", 1), ("d", 0.5)])
    PRS[1]["commits"]["nodes"][1]["commit"]["parents"] = {"totalCount": 2}
    t = scan()[0]
    messages.take_drafts(draft(1, commit="bbbbbbbbb"), t, "s")
    assert rows()["o/r#1"]["behind"] == 2
    post(drafts()[0]["id"], "comment")
    assert at("o/r#1") == ("yours", "again") and rows()["o/r#1"]["commits"] == 2


@case("a click on the version that was on the screen doesn't post the one that took its place")
def _():
    t = looked()
    messages.take_drafts(draft(1, "approve", "Fine.", "a" * 9), t, "s")
    old = drafts()[0]["id"]
    messages.take_drafts(draft(1, "request changes", "Not fine: b.sh:9 loses the exit code.", "b" * 9), t, "s")
    assert "newer version" in refused(messages.msg_queue, old, text="Fine.", verdict="approve")
    d = drafts()
    assert len(d) == 1 and d[0]["body"].startswith("Not fine") and d[0]["commit"] == "b" * 9, d
    post(d[0]["id"], "request-changes")
    assert messages.take_drafts(draft(1, "request changes", "Not fine: b.sh:9 loses the exit code.", "b" * 40), t, "s") == 0, "the same commit in full"


@case("other messages keep a first line that reads like a review's header")
def _():
    assert messages.draft_parse("to: Ann\nvia: Zulip\n结论：可以合\nthanks") == ({"to": "Ann", "via": "Zulip"}, "结论：可以合\nthanks")
    assert messages.draft_parse("verdict: approve\nto: x\nvia: GitHub\n\nok")[0] == {"verdict": "approve", "to": "x", "via": "GitHub"}


@case("not posted: refused, it is a draft that says so; unsure, that too; merged meanwhile, only a comment goes")
def _():
    t = looked()
    PRS["answer"] = FeedError("HTTP 422: own pull request", code=422)
    d = post(drafts()[0]["id"], "request-changes")
    assert d["state"] == "draft" and d["err"]["kind"] == "refused" and card(t)[0]["status"] == "waiting-on-me", d
    PRS["answer"] = Unsure("no answer in 45 s")
    assert post(d["id"], "request-changes")["err"]["kind"] == "unsure"
    del PRS["answer"]
    PRS[1]["state"], n = "MERGED", len(POSTED)
    assert "merged already" in post(d["id"], "request-changes")["err"]["text"] and len(POSTED) == n
    assert post(d["id"], "comment")["state"] == "sent"
    looked()
    assert "one of --verdict" in refused(messages.msg_queue, drafts()[0]["id"])
    os.environ["CLAUDECODE"] = "1"
    try:
        assert "a session can't send" in refused(messages.msg_queue, drafts()[0]["id"], verdict="comment")
    finally:
        del os.environ["CLAUDECODE"]


@case("not to be posted: the card says so and waits on nobody; taken back, it waits again")
def _():
    t = looked()
    did = drafts()[0]["id"]
    messages.msg_end(did, True)
    c, text = card(t)
    assert c["status"] == "active" and "the review draft was not posted (o/r#1)" in text and not POSTED, text
    messages.msg_end(did, False)
    assert card(t)[0]["status"] == "waiting-on-me" and at("o/r#1") == ("yours", "answer")
    post(did, "comment")
    assert [x["posted"] for x in memory.memory_state()["drafts"] if x["draft"] == did] == ["COMMENT"], "not also as not posted"


@case("what gh says: refused, not reached, or it may have arrived")
def _():
    class R:
        def __init__(self, rc, out="", err=""):
            self.returncode, self.stdout, self.stderr = rc, out, err

    def says(r, data):
        class P:
            TimeoutExpired = ghreview.subprocess.TimeoutExpired

            @staticmethod
            def run(*a, **kw):
                if isinstance(r, Exception):
                    raise r
                return r
        was, which = ghreview.subprocess, ghreview.shutil.which
        ghreview.subprocess, ghreview.shutil.which = P, lambda x: x
        try:
            return real_gh(["api"], data)
        except (FeedError, Unsure) as e:
            return type(e).__name__, str(e), getattr(e, "code", None)
        finally:
            ghreview.subprocess, ghreview.shutil.which = was, which
    assert says(R(0, '{"html_url": "u"}'), {}) == {"html_url": "u"}
    assert says(R(1, '{"message": "Unprocessable Entity", "errors": ["Can not approve your own pull request"]}', "gh: Unprocessable Entity (HTTP 422)"), {}) \
        == ("FeedError", "Unprocessable Entity (HTTP 422); Can not approve your own pull request", 422)
    assert says(R(1, '{"message": "Validation Failed", "errors": "Body is too long"}', "gh: Validation Failed (HTTP 422)"), {})[1] == "Validation Failed (HTTP 422); Body is too long"
    assert says(R(1, "", "error connecting to api.github.com\ncheck your internet connection"), {})[0] == "FeedError"
    assert says(R(1, "", "gh: Bad gateway (HTTP 502)"), {})[0] == "Unsure" and says(R(1, "", "gh: Bad gateway (HTTP 502)"), None)[0] == "FeedError"
    assert says(R(1, "", "unexpected EOF"), {})[0] == "Unsure" and says(R(0, "<html>"), {})[0] == "Unsure"
    assert says(ghreview.subprocess.TimeoutExpired("gh", 45), {})[0] == "Unsure"


# ---- what the duty remembers
def say(t, *lines):
    return update.apply_update(card(t)[0]["path"], "\n".join(lines), "session")


@case("a rule is only proposed until the user says so; then every review is given it")
def _():
    t = looked()
    say(t, "remember: Merge into main before reading => o/r#1, o/r#2")
    duty = view()["duties"][0]
    assert duty["memory"] == [] and [(x["id"], x["text"], x["from"], x["task"]) for x in duty["proposed"]] == [("M-1", "Merge into main before reading", "o/r#1, o/r#2", t)], duty
    assert "- Merge into main" not in protocol.protocol(card(t)[0])
    memory.memory_do("remember", "M-1")
    duty = view()["duties"][0]
    assert duty["memory"] == [{"text": "Merge into main before reading", "from": "o/r#1, o/r#2"}] and not duty["proposed"], duty
    with open(projects.project_file("team"), encoding="utf-8") as f:
        s = f.read()
    assert "## What it remembers\n- Merge into main before reading <!-- o/r#1, o/r#2 -->" in s and "per_day: 99 of these words" in s, s
    p = protocol.protocol(card(t)[0])
    assert "What the user wants of every review here:\n- Merge into main before reading\n" in p, p
    memory.memory_do("forget", "team", "Merge into main before reading")
    assert view()["duties"][0]["memory"] == [] and "doesn't remember" in refused(memory.memory_do, "forget", "team", "x")


@case("a rule turned down, remembered or waiting isn't proposed again; one that says nothing is refused")
def _():
    t = looked()
    say(t, "remember: Rule one => a", "remember: Rule two => b")
    memory.memory_do("decline", "m-1")
    memory.memory_do("remember", "M-2")
    say(t, "remember: rule one. => c", "remember: Rule  two => c", "remember: Rule three => c", "remember: Rule three => d")
    assert [x["text"] for x in view()["duties"][0]["proposed"]] == ["Rule three"]
    assert "remember: <the rule>" in str(say(t, "remember: no source")) and "one sentence" in str(say(t, f"remember: {'x' * 201} => a"))
    assert "no proposal" in refused(memory.memory_do, "remember", "M-1")
    edit(t, project="")
    assert "a duty that takes in PR reviews" in str(say(t, "remember: Rule four => a"))
    assert memory.parse_remember("Visible <!-<!--- hidden => y -->")["text"] == "Visible hidden"


@case("only the user decides what is remembered; a duty renamed keeps it all")
def _():
    t = looked()
    say(t, "remember: Rule one => a", "remember: Rule two => b")
    os.environ["CLAUDECODE"] = "1"
    try:
        assert "a session can't decide" in refused(memory.memory_do, "remember", "M-1")
    finally:
        del os.environ["CLAUDECODE"]
    memory.memory_do("decline", "M-1")
    memory.memory_renamed("team", "crew")
    st = memory.memory_state()
    assert [x["duty"] for k in ("proposed", "declined") for x in st[k]] == ["crew", "crew"]



def talk(sid, *lines, at=1):
    """A session's conversation, its last line at minute `at`: "error: …" is an API error in the reply's
    place, "me: …" a prompt. Ends, as Claude Code's do, with an entry that is neither side's."""
    d = os.path.join(os.environ["HOME"], ".claude", "projects", "work")
    os.makedirs(d, exist_ok=True)
    out = []
    for x in lines:
        who, text = x.split(": ", 1)
        out.append({"type": "user" if who == "me" else "assistant", "message": {"role": "user" if who == "me" else "assistant", "content": [{"type": "text", "text": text}]},
                    "timestamp": f"2026-01-05T09:{at:02d}:00.000Z", **({"isApiErrorMessage": True} if who == "error" else {})})
    out.append({"type": "last-prompt", "lastPrompt": "…"})
    with open(os.path.join(d, f"{sid}.jsonl"), "w", encoding="utf-8") as f:
        f.write("".join(json.dumps(o) + "\n" for o in out))


def scan_failed():
    st = intake.intake_state()
    r = intake.intake_failed(st)
    intake.save_intake_state(st)
    return r


@case("a session an API error stopped: its card is the user's, with the reason, once")
def _():
    fresh()
    pr(1)
    t = scan()[0]
    a, b = "aaaa1111-0000-4000-8000-000000000001", "bbbb2222-0000-4000-8000-000000000002"
    edit(t, sessions=json.dumps([a[:8]]), next="read the diff")
    talk(a, "me: Review it.", "error: API Error: blocked (HTTP 403)")
    assert scan_failed() == [t]
    c, text = card(t)
    assert c["status"] == "waiting-on-me" and "HTTP 403" in c["next"] and "aaaa1111" in text and "was: read the diff" in text, text
    assert scan_failed() == []
    path = intake.card_by_id(t)
    assert intake.intake_goes_on(path) and not intake.intake_goes_on(path)
    c = card(t)[0]
    assert c["status"] == "active" and c["next"] == "read the diff", "it goes on: as it was"
    talk(a, "me: Review it.", "error: API Error: blocked (HTTP 403)")
    assert scan_failed() == [], "the same error once, whatever is written to the file after it"
    talk(a, "me: Go on.", "error: API Error: blocked", at=2)
    assert scan_failed() == [t], "a new error"
    edit(t, next="ask the author")
    assert not intake.intake_goes_on(path), "changed since: left alone"
    edit(t, status="active")
    talk(a, "me: Go on.", "error: API Error: blocked", "me: Go on.", at=3)
    assert scan_failed() == [], "asked to go on"
    talk(a, "me: Go on.", "error: API Error: blocked", at=4)
    talk(b, "me: Go on.", "claude: Reviewed.", at=5)
    edit(t, sessions=json.dumps([a[:8], b[:8]]))
    assert scan_failed() == [], "another session went on with it"
    talk(b, "me: Go on.", at=3)
    pet = os.path.join(intake.PET_SESSIONS, f"{b}.json")
    os.makedirs(os.path.dirname(pet), exist_ok=True)
    with open(pet, "w", encoding="utf-8") as f:
        json.dump({"state": "busy", "pid": os.getpid()}, f)
    assert scan_failed() == [], "another session is at work, quiet for a while"
    os.remove(pet)
    edit(t, intake="")
    assert scan_failed() == [], "not one that came in by itself"
    edit(t, intake="github-review")
    assert scan_failed() == [t]


@case("a session on the card is told that a review waits there for a click, and only once")
def _():
    t = looked()
    m, d = card(t)[0], drafts()[0]
    text = asks.review_waiting_text(m)
    assert d["id"] in text and "request changes" in text and "aaaaaaaaa" in text and "don't ask" in text, text
    assert asks.review_waiting_text(m, [d["id"]]) == "" and d["session"] == "sess-1"


for name, f in CASES:
    try:
        f()
    except Exception:
        print(f"  FAILED: {name}")
        raise
    print(f"  ok - {name}")
