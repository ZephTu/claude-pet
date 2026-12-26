"""The duty officer's review queue (hqlib/review.py and the scan that fills it), with GitHub and Claude faked.
Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME): test_review.py <the folder with hqlib>."""
import contextlib
import datetime as dt
import io
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, sys.argv[1])
from hqlib import intake, messages, projects, review, trust, waits, watch  # noqa: E402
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
    assert at(a) == ("yours", "card") and view()["count"] == 0, rows()
    assert scan() == [] and view()["duties"][0]["today"] == 1


@case("run: no — only listed, and no card made")
def _():
    fresh("run: no")
    a = pr(1)
    assert scan() == [] and all_cards() == {} and at(a) == ("yours", "first") and "held" not in rows()[a] and view()["count"] == 1


@case("what a first look waits for: a big change, the day's number, the week's quota, two at a time")
def _():
    fresh("run: yes\nask_over: 50\nper_day: 3")
    big = pr(1, lines=51)
    [pr(n) for n in range(2, 7)]
    first = scan()
    held = {k: r.get("held") for k, r in rows().items()}
    assert len(first) == 2 and held[big] == "big" and sorted(filter(None, held.values())) == ["big", "busy", "busy", "busy"], held
    assert view()["count"] == 1, "one whose turn comes by itself doesn't call"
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
    assert at(a)[0] == at(b)[0] == "left" and view()["count"] == 0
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
    assert scan() == [] and at(a) == ("author", ""), rows()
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
    with open(path, encoding="utf-8") as f:
        s = f.read()
    from hqlib.asks import read_asks
    subprocess.run([sys.executable, os.path.join(sys.argv[1], "bin", "hq"), "ask", "add", t, "Post it?"], check=True, stdout=subprocess.DEVNULL)
    assert read_asks(os.path.dirname(path)) and at(a, quiet) == ("yours", "answer"), s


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
    assert rows()[a]["nudge"] == "may" and "nudge" not in rows()[b]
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


@case("a queue nobody has refreshed for hours isn't counted; without a duty there is none")
def _():
    fresh("run: no")
    pr(1)
    scan()
    q = review.load_queue()
    with open(review.queue_path(), "w", encoding="utf-8") as f:
        json.dump(dict(q, at=ago(3 * HOUR)), f)
    assert view()["count"] == 0 and len(view()["prs"]) == 1
    with open(review.queue_path(), "w", encoding="utf-8") as f:
        json.dump(dict(q, prs=dict(q["prs"], **{"o/r#8": None, "o/r#9": {"title": "x"}})), f)
    assert len(view()["prs"]) == 1, "an entry that says too little is passed over"
    shutil.rmtree(os.path.join(ROOT, "projects"))
    assert view() is None


for name, f in CASES:
    try:
        f()
    except Exception:
        print(f"  FAILED: {name}")
        raise
    print(f"  ok - {name}")
