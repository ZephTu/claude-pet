"""The duty officer's review queue (hqlib/review.py and the scan that fills it), with GitHub and Claude faked.
Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME): test_review.py <the folder with hqlib>."""
import contextlib
import datetime as dt
import io
import json
import os
import shutil
import sys

sys.path.insert(0, sys.argv[1])
from hqlib import asks, ghreview, intake, memory, messages, projects, protocol, review, sessions, trust, update, waits, watch  # noqa: E402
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
