"""What tasks wait for from other people (hqlib/waits.py), with GitHub, Jenkins and the clock faked.
Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME): test_waits.py <the folder with hqlib>."""
import json
import os
import re
import sys
import time
import types

sys.path.insert(0, sys.argv[1])
from hqlib import autoclose, cards, finish, house, lookups, messages, waits, watch  # noqa: E402
from hqlib.together import all_cards  # noqa: E402

ROOT = os.environ["HQ_ROOT"]
T0 = 1_800_000_000
MIN, HOUR, DAY = 60, 3600, 86400
ME, ANN, BOB = "me-dev", "ann-dev", "bob-dev"
PRS, JOBS, ASKED = {}, {}, []
NOW = [T0]


def oid(c):
    return (c * 40)[:40]


def iso(t):
    return waits._iso(t)


def commit(c, at, merge=False):
    return {"commit": {"oid": oid(c), "committedDate": iso(at), "parents": {"totalCount": 2 if merge else 1}}}


def said(who, at, url="", kind="User", **more):
    return dict({"author": {"login": who, "__typename": kind}, "url": url or f"https://github.com/o/r/pull/1#c{int(at)}"}, **more)


def pr(n, author=ANN, verdict="CHANGES_REQUESTED", reviewed="a", at=T0 - DAY, commits=None, **more):
    """A PR of `author`'s, reviewed by the user at `at` on commit `reviewed`."""
    p = {"state": "OPEN", "isDraft": False, "headRefName": f"fix-{n}", "closedAt": None, "mergedBy": None, "author": {"login": author},
         "commits": {"nodes": commits or [commit("a", T0 - 2 * DAY)]}, "comments": {"nodes": []}, "reviews": {"nodes": []},
         "reviewThreads": {"nodes": []}, "timelineItems": {"nodes": []}, "viewerLatestReview": None, "latestOpinionatedReviews": {"nodes": []}}
    if verdict:
        r = said(ME, at, state=verdict, submittedAt=iso(at), commit={"oid": oid(reviewed)}, body="x")
        p.update(viewerLatestReview=r, latestOpinionatedReviews={"nodes": [r]}, reviews={"nodes": [r]})
    p.update(more)
    p["headRefOid"] = p["commits"]["nodes"][-1]["commit"]["oid"]
    PRS[n] = p
    return p


def push(n, c, at, **more):
    PRS[n]["commits"]["nodes"].append(commit(c, at, **more))
    PRS[n]["headRefOid"] = oid(c)


def gh(cmd, input=None, **_):
    q = json.loads(input)["query"]
    ASKED.append(q)
    data, bad = {"viewer": {"login": ME}}, False
    for a, n in re.findall(r"(p\d+):repository\(.*?\)\{pullRequest\(number:(\d+)\)", q):
        data[a] = {"pullRequest": PRS[int(n)]} if int(n) in PRS else None
        bad |= int(n) not in PRS
    return types.SimpleNamespace(returncode=int(bad), stderr="", stdout=json.dumps({"data": data}))


def build(job, n, c, at, result="SUCCESS", took=600, by="ci-user", repo="o/r", branch="fix-1"):
    JOBS.setdefault(job, []).append({
        "number": n, "url": f"https://ci.example.com/job/{job}/{n}/", "result": result, "building": result is None, "timestamp": at * 1000, "duration": took * 1000,
        "actions": [{"causes": [{"userId": by}]}, {"parameters": [{"name": "TEST_BRANCH", "value": branch}]},
                    {"lastBuiltRevision": {"SHA1": oid(c), "branch": [{"name": f"refs/remotes/origin/{branch}"}]}, "remoteUrls": [f"git@github.com:{repo}.git"]}]})


def jenkins(conf, url):
    ASKED.append(url)
    m = re.search(r"/job/([^/]+)/api/json\?tree=.*\{0,(\d+)\}$", url)
    if m:
        return {"builds": sorted(JOBS[m.group(1)], key=lambda b: -b["number"])[:int(m.group(2))]}
    return {"jobs": [{"name": k, "url": f"https://ci.example.com/job/{k}/", "lastBuild": {x: max(v, key=lambda b: b["number"])[x] for x in ("number", "timestamp")}}
                     for k, v in JOBS.items()]}


waits.time = types.SimpleNamespace(time=lambda: NOW[0], monotonic=time.monotonic)
waits.now_iso = lambda: waits._iso(NOW[0])
waits.subprocess = types.SimpleNamespace(run=gh, SubprocessError=OSError)
waits.jenkins_get = jenkins
waits.jenkins_conf = lambda: {"site": "https://ci.example.com", "user": "me-ci", "token": "t"}


# ---- a Jira and a Confluence (one site), and the PRs GitHub's search finds
SITE = "https://o.atlassian.net"
ISSUES, PAGES, FOUND = {}, {}, []
WHO = {ME: {"accountId": "me-1", "displayName": "Me"}, ANN: {"accountId": "a-1", "displayName": "Ann"}, "bot": {"accountId": "b-1", "displayName": "Bot", "accountType": "app"}}


def jt(t):
    return waits._iso(t)[:19] + ".000" + waits._iso(t)[19:].replace(":", "")


def issue(key, status="Open", done=False):
    ISSUES[key] = {"fields": {"status": {"name": status, "statusCategory": {"key": "done" if done else "new"}}, "comment": {"comments": []}},
                   # (some changes name nobody)
                   "changelog": {"histories": [{"created": jt(T0 - 9 * DAY), "items": [{"field": "status", "fromString": "New", "toString": status}]}]}}


def move(key, to, at, who=ANN, done=False):
    st = ISSUES[key]["fields"]["status"]
    ISSUES[key]["changelog"]["histories"].insert(0, {"created": jt(at), "author": WHO[who], "items": [{"field": "status", "fromString": st["name"], "toString": to}]})
    ISSUES[key]["fields"]["status"] = {"name": to, "statusCategory": {"key": "done" if done else "indeterminate"}}


def jira(conf, path, **_):
    ASKED.append(path)
    if path == "myself":
        return WHO[ME]
    key = path.split("/")[1]
    if key not in ISSUES:
        raise lookups.FeedError("HTTP 404", 404)
    return ISSUES[key]


def confluence(conf, path, **_):
    ASKED.append(path)
    n = re.search(r"/pages/(\d+)|container%3D(\d+)", path)
    p = PAGES[n.group(1) or n.group(2)]
    if "/versions" in path:
        return {"results": [{"number": i + 1, "createdAt": iso(at), "authorId": WHO[w]["accountId"], "minorEdit": minor} for i, (w, at, minor) in enumerate(p["edits"])][::-1]}
    if "/search" in path:
        return {"results": [{"content": {"history": {"createdBy": WHO[w], "createdDate": iso(at)}, "_links": {"webui": f"/spaces/S/pages/1/T?focusedCommentId={int(at)}"}}} for w, at in p["said"]]}
    return {"title": "The  plan"}


def search(cmd, input=None, **_):
    ASKED.append(json.loads(input)["query"])
    return types.SimpleNamespace(returncode=0, stderr="", stdout=json.dumps({"data": {"viewer": {"login": ME}, "s0": {"nodes": FOUND}}}))


def found(n, title, author=ANN, state="OPEN", merged=None):
    FOUND.append({"number": n, "url": f"https://github.com/o/r/pull/{n}", "title": title, "state": state, "mergedAt": merged, "baseRefName": "main",
                  "author": {"login": author}, "repository": {"nameWithOwner": "o/r"}})


CONF = {"site": SITE, "email": "me@example.com", "token": "t"}
lookups.jira_conf = lambda: CONF
lookups.jira_get = jira
lookups.atlassian = confluence
lookups.subprocess = types.SimpleNamespace(run=search, SubprocessError=OSError)


def card(tid, refs=(), status="active", title="x", text="", **more):
    d = os.path.join(ROOT, "tasks", f"{tid}-x")
    os.makedirs(d, exist_ok=True)
    head = "".join(f"{k}: {json.dumps(v)}\n" for k, v in more.items())
    with open(os.path.join(d, "TASK.md"), "w", encoding="utf-8") as f:
        f.write(f"---\nid: {tid}\ntitle: {json.dumps(title)}\nstatus: {status}\nupdated: 2026-01-01\nnext: \"go\"\nrefs: {json.dumps(list(refs))}\nsessions: []\n{head}---\n## Todo\n{text}\n")
    return os.path.join(d, "TASK.md")


def url(n):
    return f"https://github.com/o/r/pull/{n}"


def fresh():
    import shutil
    shutil.rmtree(os.path.join(ROOT, "tasks"), ignore_errors=True)
    os.makedirs(os.path.join(ROOT, "tasks"))
    if os.path.exists(waits.waits_path()):
        os.remove(waits.waits_path())
    for x in (PRS, JOBS, ASKED, ISSUES, PAGES, FOUND):
        x.clear()
    NOW[0] = T0


def look(at):
    NOW[0] = at
    errors, _ = waits.waits_run(at)
    assert not errors, errors
    return {it["task"]: it for it in waits.waits_events(all_cards())}


def tell(new, tid):
    assert waits.waits_told([new[tid]["event"]["id"]], "s") == 1


CASES = []


def case(name):
    return lambda f: CASES.append((name, f)) or f


@case("a PR you asked changes on is waited for without a line; an approved, unreviewed or own one is not")
def _():
    card("T-1", [url(1)]), card("T-2", [url(2)]), card("T-3", [url(3)]), card("T-4", [url(4)]), card("T-5", [url(5)], status="done")
    pr(1), pr(2, verdict="APPROVED"), pr(3, verdict=None), pr(4, author=ME, verdict=None), pr(5)
    assert look(T0) == {}
    v = waits.waits_view(list(all_cards().values()))
    assert set(v) == {"T-1"} and v["T-1"][0]["who"] == ANN and v["T-1"][0]["auto"] and v["T-1"][0]["looked"], v
    ASKED.clear()
    look(T0 + 300)
    assert "number:4)" not in ASKED[0] and "number:1)" in ASKED[0], "one's own PR is not asked for again"
    # A comment after the review ("COMMENTED") leaves the verdict standing.
    PRS[1]["viewerLatestReview"] = said(ME, T0, state="COMMENTED", submittedAt=iso(T0), commit={"oid": oid("a")})
    look(T0 + 600)
    assert "T-1" in waits.waits_view(list(all_cards().values()))


@case("new commits are told once, after half an hour without another, merges of the base left out")
def _():
    card("T-1", [url(1)]), pr(1)
    look(T0)
    push(1, "b", T0 + MIN), push(1, "c", T0 + 2 * MIN, merge=True)
    assert look(T0 + 5 * MIN) == {}
    push(1, "d", T0 + 20 * MIN)
    assert look(T0 + 21 * MIN) == {} and look(T0 + 40 * MIN) == {}
    new = look(T0 + 55 * MIN)
    assert new["T-1"]["event"]["commits"] == 2 and new["T-1"]["event"]["base"] == oid("a"), new
    text = waits.waits_text(new["T-1"], "en")
    assert "2 new commits" in text and f"https://github.com/o/r/compare/{oid('a')[:12]}...{oid('d')[:12]}" in text and "Ask the user before posting" in text, text
    assert "unwait" not in text and "2 个新 commit" in waits.waits_text(new["T-1"], "zh")
    tell(new, "T-1")
    assert look(T0 + 60 * MIN) == {}
    push(1, "e", T0 + 2 * HOUR)
    look(T0 + 2 * HOUR)
    assert look(T0 + 3 * HOUR)["T-1"]["event"]["commits"] == 1


@case("only a merge of the base, or a draft's commits, are no news; your own last comment counts as having seen what was there")
def _():
    card("T-1", [url(1)]), card("T-2", [url(2)]), card("T-3", [url(3)])
    pr(1), pr(2, isDraft=True), pr(3)
    push(1, "b", T0 - HOUR, merge=True), push(2, "b", T0 - HOUR), push(3, "b", T0 - 2 * HOUR)
    PRS[3]["comments"]["nodes"].append(said(ME, T0 - HOUR, createdAt=iso(T0 - HOUR)))
    assert look(T0) == {}


@case("a commit made before your review and pushed after it is news")
def _():
    card("T-1", [url(1)]), pr(1, at=T0 + HOUR)
    look(T0 + 2 * HOUR)
    push(1, "b", T0)                    # (written before the review)
    look(T0 + 3 * HOUR)
    assert look(T0 + 4 * HOUR)["T-1"]["event"]["commits"] == 1
    # The same after a comment of yours, which names no commit.
    fresh(), card("T-1", [url(1)]), pr(1)
    PRS[1]["comments"]["nodes"].append(said(ME, T0 + HOUR, createdAt=iso(T0 + HOUR)))
    look(T0 + 2 * HOUR)
    push(1, "b", T0)
    look(T0 + 3 * HOUR)
    assert look(T0 + 4 * HOUR)["T-1"]["event"]["commits"] == 1


@case("a commit or build the card names has been seen")
def _():
    card("T-1", [url(1)], text=f"Looked at {oid('b')[:9]}, and at run #7"), pr(1)
    push(1, "b", T0 - HOUR), build("cloud", 7, "b", T0 - HOUR)
    assert look(T0) == {}


@case("a rewritten branch is said to be so")
def _():
    card("T-1", [url(1)]), pr(1)
    look(T0)
    PRS[1]["commits"]["nodes"] = [commit("f", T0 + MIN)]
    PRS[1]["headRefOid"] = oid("f")
    look(T0 + 5 * MIN)
    e = look(T0 + HOUR)["T-1"]["event"]
    assert e["commits"] == 1 and e["rewritten"] and not e.get("base"), e


@case("the author's replies are news, nobody else's and no bot's; being asked again is told at once")
def _():
    card("T-1", [url(1)]), pr(1)
    PRS[1]["comments"]["nodes"] += [said(BOB, T0, createdAt=iso(T0)), said("a-bot", T0, kind="Bot", createdAt=iso(T0))]
    assert look(T0 + HOUR) == {}
    PRS[1]["reviewThreads"]["nodes"].append({"comments": {"nodes": [said(ANN, T0 + HOUR, createdAt=iso(T0 + HOUR), url="https://github.com/o/r/pull/1#r9")]}})
    PRS[1]["reviews"]["nodes"].append(said(ANN, T0 + HOUR, state="COMMENTED", submittedAt=iso(T0 + HOUR), body=""))
    assert look(T0 + HOUR + MIN) == {}
    e = look(T0 + HOUR + 15 * MIN)["T-1"]["event"]
    assert e["replies"] == 1 and e["by"] == [ANN] and e["reply"].endswith("#r9"), e
    tell({"T-1": {"event": e}}, "T-1")
    push(1, "b", T0 + 3 * HOUR)
    PRS[1]["timelineItems"]["nodes"].append({"createdAt": iso(T0 + 3 * HOUR), "requestedReviewer": {"login": ME}})
    e = look(T0 + 3 * HOUR + MIN)["T-1"]["event"]
    assert e["asked"] and e["commits"] == 1, e


@case("a batch of builds of the newest commit is one piece of news, once the last has finished")
def _():
    card("T-1", [url(1)]), pr(1)
    look(T0)
    build("cloud", 1, "a", T0 + HOUR, "FAILURE"), build("cloud", 2, "a", T0 + HOUR, None)
    build("cloud", 3, "a", T0 + HOUR, "SUCCESS", by="me-ci")           # the user's own
    build("cloud", 4, "9", T0 + HOUR, "FAILURE", repo="o/other")
    assert look(T0 + 2 * HOUR) == {}
    JOBS["cloud"][1].update(result="SUCCESS", building=False)
    new = look(T0 + 3 * HOUR)
    assert [b["name"] for b in new["T-1"]["event"]["builds"]] == ["cloud #1", "cloud #2"], new
    assert "2 builds of the newest commit finished, 1 passed" in waits.waits_text(new["T-1"]) and "1 个通过" in waits.waits_say(new["T-1"], "zh")
    tell(new, "T-1")
    ASKED.clear()
    assert look(T0 + 4 * HOUR) == {} and not [u for u in ASKED if "/job/cloud/" in u], "a job with no new build is not asked"
    build("cloud", 5, "a", T0 + 5 * HOUR, "ABORTED")
    assert [b["name"] for b in look(T0 + 6 * HOUR)["T-1"]["event"]["builds"]] == ["cloud #5"]


@case("a build of an older commit is only shown as such")
def _():
    card("T-1", [url(1)]), pr(1, reviewed="b", commits=[commit("a", T0 - 3 * DAY), commit("b", T0 - 2 * DAY)])
    build("cloud", 1, "a", T0 - HOUR, "FAILURE")
    assert look(T0) == {}
    w = waits.waits_view(list(all_cards().values()))["T-1"][0]
    assert w["run"]["name"] == "cloud #1" and not w["run"]["head"], w


@case("a PR on several cards is waited for on one: the card that says so, the one made for it, else the newest")
def _():
    card("T-1", [url(1)]), card("T-2", [url(1)], title="Review PR #1"), card("T-3", [url(1)]), pr(1)
    look(T0)
    where = lambda: set(waits.waits_view(list(all_cards().values())))
    assert where() == {"T-2"}, where()
    p, added = waits.add_wait(cards.find_card("T-1"), f"@Ann rerun the tests {url(1)} => check it")
    assert (p, added) == (None, True)
    look(T0 + 300)
    assert where() == {"T-1"}, where()


@case("a written wait: whoever answers is news, it is told to end it, and ends with your approval")
def _():
    p = card("T-1"), pr(1, verdict=None)
    waits.add_wait(p[0], f"@Bob: look at the failing case {url(1)} => take it from there")
    added = waits._at(waits.now_iso())
    look(added + MIN)
    PRS[1]["comments"]["nodes"].append(said(BOB, added + HOUR, createdAt=iso(added + HOUR)))
    new = look(added + 2 * HOUR)
    text = waits.waits_text(new["T-1"], "en")
    assert "waits for Bob: look at the failing case." in text and f"unwait: {url(1)}" in text and "What you were to do: take it from there" in text, text
    tell(new, "T-1")
    assert "waits:" in open(p[0]).read()
    r = said(ME, added + 3 * HOUR, state="APPROVED", submittedAt=iso(added + 3 * HOUR), commit={"oid": oid("a")})
    PRS[1].update(viewerLatestReview=r, latestOpinionatedReviews={"nodes": [r]})
    assert look(added + 4 * HOUR) == {}
    body = open(p[0]).read()
    assert "waits:" not in body and "no longer waits for PR o/r#1: you approved it" in body, body


@case("a merged PR ends a written wait with a last word, one HQ added in silence")
def _():
    p = card("T-1"), card("T-2", [url(2)]), pr(1, verdict=None), pr(2)
    waits.add_wait(p[0], f"@Ann finish it {url(1)}")
    now = waits._at(waits.now_iso())
    look(now)
    for n in (1, 2):
        PRS[n].update(state="MERGED", closedAt=iso(now), mergedBy={"login": ANN})
    new = look(now + HOUR)
    assert set(new) == {"T-1"} and "was merged" in waits.waits_text(new["T-1"]), new
    tell(new, "T-1")
    assert "waits:" not in open(p[0]).read() and waits.waits_view(list(all_cards().values())) == {}
    # Merged by the user: nothing to tell them.
    waits.add_wait(p[0], f"@Ann finish it {url(3)}")
    pr(3, verdict=None, state="MERGED", closedAt=iso(now), mergedBy={"login": ME})
    assert look(now + 2 * HOUR) == {} and "you merged it" in open(p[0]).read()


@case("closed for a moment to rerun the tests is not closed")
def _():
    p = card("T-1"), pr(1, verdict=None)
    waits.add_wait(p[0], f"@Ann finish it {url(1)}")
    now = waits._at(waits.now_iso())
    look(now)
    PRS[1].update(state="CLOSED", closedAt=iso(now))
    assert look(now + 5 * MIN) == {}
    assert look(now + 2 * HOUR)["T-1"]["event"]["over"] == "closed"


@case("what you have seen is not told; what comes after is")
def _():
    card("T-1", [url(1)]), pr(1)
    look(T0)
    push(1, "b", T0 + MIN)
    look(T0 + 2 * MIN)
    new = look(T0 + HOUR)
    assert waits.waits_told([new["T-1"]["event"]["id"]], status="dismissed") == 1 and look(T0 + 2 * HOUR) == {}
    push(1, "c", T0 + 3 * HOUR)
    look(T0 + 3 * HOUR)
    assert look(T0 + 4 * HOUR)["T-1"]["event"]["commits"] == 1


@case("stopped waiting stays so, also for one HQ added, until it is waited for again")
def _():
    p = card("T-1", [url(1)]), pr(1)
    look(T0)
    assert waits.drop_wait(p[0], url(1))
    push(1, "b", T0 + MIN)
    look(T0 + 5 * MIN)
    assert look(T0 + 2 * HOUR) == {} and waits.waits_view(list(all_cards().values())) == {}
    waits.add_wait(p[0], f"@Ann go on {url(1)}")
    assert "T-1" in waits.waits_view(list(all_cards().values()))
    assert waits.drop_wait(p[0], "go on") and "waits:" not in open(p[0]).read()


@case("a PR that can't be read keeps the others, and GitHub out of reach is an error that changes nothing")
def _():
    card("T-1", [url(1)]), card("T-2", [url(77)]), pr(1)
    assert look(T0) == {} and set(waits.waits_view(list(all_cards().values()))) == {"T-1"}
    was = waits.subprocess.run
    waits.subprocess.run = lambda *a, **k: types.SimpleNamespace(returncode=1, stdout="", stderr="no")
    try:
        errors, _n = waits.waits_run(T0 + 300)
    finally:
        waits.subprocess.run = was
    assert errors and set(waits.waits_view(list(all_cards().values()))) == {"T-1"}, errors


@case("the lines of a wait, and what typed words are taken for")
def _():
    w = waits.parse_wait(f"@Ann： 重跑测试 {url(1)}/files ⇒ 看结果")
    assert (w["who"], w["what"], w["url"], w["then"], w["name"]) == ("Ann", "重跑测试", url(1), "看结果", "PR o/r#1"), w
    assert isinstance(waits.parse_wait("=> x"), str) and isinstance(waits.parse_wait(f"@A x {url(1)} {url(2)}"), str) and isinstance(waits.parse_wait(url(1)), str)
    assert waits.parse_wait("@Bob the numbers")["url"] == ""
    yes, no = [f"@Ann rerun {url(1)}", "Bob sends the numbers"], [url(1), f"{url(1)} ~12h => install", f"{url(1)} => install", "T-12", "https://ci.example.com/job/a/1 => x"]
    assert all(map(waits.reads_as_wait, yes)) and not any(map(waits.reads_as_wait, no))


@case("a wait without a PR is listed, never looked up or told")
def _():
    p = card("T-1")
    waits.add_wait(p, "@Bob confirms the numbers => write the report")
    assert look(T0) == {} and ASKED == []
    w = waits.waits_view(list(all_cards().values()))["T-1"][0]
    assert w["who"] == "Bob" and not w["looks"] and w["then"] == "write the report", w
    assert waits.drop_wait(p, w["key"]) and not waits.card_waits(cards.parse_card(p))


@case("the pet says each piece of news once, and only when it can")
def _():
    for i in range(1, 6):
        card(f"T-{i}", [url(i)]), pr(i)
    look(T0)
    for i in range(1, 6):
        reply(i, ANN, T0 + MIN)
    look(T0 + HOUR)
    os.environ["HQ_WATCH_SAY"] = "0"
    assert watch.to_say("en") == []
    os.environ["HQ_WATCH_SAY"] = "1"
    said_ = watch.to_say("en")
    assert said_ == [{"task": "", "text": "5 things you wait for have moved: see the board"}], said_
    with waits.waits_state() as st:
        for it in st["items"].values():
            it.pop("said")
    os.environ["HQ_WATCH_SAY"] = "3"
    said_ = watch.to_say("en")
    assert len(said_) == 3 and said_[0]["text"] == "T-1: PR r#1: 1 reply from ann-dev" and said_[2] == {"task": "", "text": "3 more things you wait for have moved: see the board"}, said_
    assert watch.to_say("en") == [] and watch.to_tell("en") == []        # (no session is told by itself)


@case("what is waited for goes along to a follow-up card, told news with it")
def _():
    p = card("T-1", text="- [ ] @claude go on"), pr(1, verdict=None)
    waits.add_wait(p[0], f"@Ann finish it {url(1)}")
    now = waits._at(waits.now_iso())
    look(now)
    push(1, "b", now + MIN)
    look(now + 2 * MIN)
    tell(look(now + HOUR), "T-1")
    to = finish.finish_task(cards.find_card("T-1"), status="done", move=["go on"])["to"]
    assert f"@Ann finish it {url(1)}" in waits.card_waits(cards.parse_card(cards.find_card(to))) and not waits.card_waits(cards.parse_card(p[0]))
    assert look(now + 2 * HOUR) == {} and set(waits.waits_view(list(all_cards().values()))) == {to}


@case("a damaged state file breaks nothing")
def _():
    card("T-1", [url(1)]), pr(1)
    os.makedirs(os.path.dirname(waits.waits_path()), exist_ok=True)
    for bad in ('{"items": {"a": 3, "b": {}}, "jobs": {"x": 1, "y": {"last": "1"}}, "past": []}', "[1]", "{"):
        with open(waits.waits_path(), "w") as f:
            f.write(bad)
        assert look(T0) == {} and "T-1" in waits.waits_view(list(all_cards().values()))


def reply(n, who, at):
    PRS[n]["comments"]["nodes"].append(said(who, at, createdAt=iso(at)))


def view():
    return waits.waits_view(list(all_cards().values()))


@case("telling one thing leaves what is still held back to be told")
def _():
    card("T-1", [url(1)]), pr(1), look(T0)
    push(1, "b", T0 + HOUR), reply(1, ANN, T0 + HOUR + MIN)
    look(T0 + HOUR + 2 * MIN)
    new = look(T0 + HOUR + 15 * MIN)
    assert new["T-1"]["event"]["replies"] == 1 and "commits" not in new["T-1"]["event"], new
    tell(new, "T-1")
    e = look(T0 + 2 * HOUR)["T-1"]["event"]
    assert e["commits"] == 1 and "replies" not in e, e
    # A build told while a reply is held; and a draft's commits, once it is none any more.
    fresh(), card("T-1", [url(1)]), pr(1, isDraft=True), look(T0)
    push(1, "b", T0 + HOUR), build("cloud", 1, "b", T0 + HOUR), look(T0 + HOUR + 15 * MIN)
    reply(1, ANN, T0 + 2 * HOUR)
    new = look(T0 + 2 * HOUR + MIN)
    assert set(new["T-1"]["event"]) & {"commits", "replies", "builds"} == {"builds"}, new
    tell(new, "T-1")
    assert look(T0 + 3 * HOUR)["T-1"]["event"]["replies"] == 1
    PRS[1]["isDraft"] = False
    assert look(T0 + 4 * HOUR)["T-1"]["event"]["commits"] == 1


@case("news not told yet stays while more is held back, and merging the base in doesn't make it new")
def _():
    card("T-1", [url(1)]), pr(1), look(T0)
    push(1, "b", T0 + MIN), look(T0 + 2 * MIN)
    was = look(T0 + HOUR)["T-1"]["event"]
    push(1, "c", T0 + 2 * HOUR)
    assert look(T0 + 2 * HOUR + MIN)["T-1"]["event"]["id"] == was["id"]
    PRS[1]["commits"]["nodes"].pop()
    push(1, "d", T0 + 2 * HOUR, merge=True)
    look(T0 + 2 * HOUR + 5 * MIN)
    assert look(T0 + 4 * HOUR)["T-1"]["event"]["id"] == was["id"]
    # Told under the id it had before it grew: that part is told, the rest is not.
    push(1, "e", T0 + 5 * HOUR), look(T0 + 5 * HOUR)
    assert look(T0 + 6 * HOUR)["T-1"]["event"]["commits"] == 2
    reply(1, ANN, T0 + 6 * HOUR), look(T0 + 7 * HOUR)
    now = look(T0 + 7 * HOUR)["T-1"]["event"]
    assert now["commits"] == 2 and now["replies"] == 1
    assert waits.waits_told([was["id"]], "s") == 1
    e = look(T0 + 7 * HOUR + MIN)["T-1"]["event"]
    assert e["commits"] == 1 and e["replies"] == 1, e


@case("pushes and failed builds are somebody still trying: only listed, until a build passes or a day goes by")
def _():
    os.environ["HQ_WATCH_SAY"] = "3"
    say = lambda: [x["text"] for x in watch.to_say("en")]
    card("T-1", [url(1)]), pr(1), look(T0)
    for i, c in enumerate("bcd", 1):
        push(1, c, T0 + i * HOUR), look(T0 + i * HOUR)
        build("cloud", i, c, T0 + i * HOUR + MIN, "FAILURE"), look(T0 + i * HOUR + 40 * MIN)
        e, = (w["event"] for w in view()["T-1"])
        assert e["commits"] == i and not e["calls"] and say() == [] and watch.to_tell("en") == [], e
    # Run again on the same commit, it passes.
    build("cloud", 4, "d", T0 + 4 * HOUR), look(T0 + 5 * HOUR)
    e, = (w["event"] for w in view()["T-1"])
    assert e["calls"] and e["passed"] and "idle" not in e, e
    assert say() == ["T-1: PR r#1: 3 new commits, 2 builds of the newest commit finished, 1 passed, the last one did"] and say() == []
    tell(look(T0 + 5 * HOUR + MIN), "T-1")
    # Nothing passes, and they stop: told once, a day after the last of it.
    push(1, "e", T0 + 6 * HOUR), look(T0 + 6 * HOUR), build("cloud", 5, "e", T0 + 7 * HOUR, "FAILURE")
    look(T0 + 8 * HOUR), look(T0 + DAY + 7 * HOUR)
    assert say() == [] and not view()["T-1"][0]["event"]["calls"]
    look(T0 + DAY + 8 * HOUR)
    assert view()["T-1"][0]["event"]["calls"] and say() == ["T-1: PR r#1: 1 new commit, 1 build of the newest commit finished, not passed, nothing more for a day"]
    look(T0 + 3 * DAY)
    assert say() == []
    # Going on again takes "nothing more" back.
    push(1, "f", T0 + 3 * DAY + HOUR), look(T0 + 3 * DAY + HOUR), look(T0 + 3 * DAY + 2 * HOUR)
    assert not view()["T-1"][0]["event"]["calls"] and say() == []


@case("a build of the user's own PR that did not pass is theirs to know at once")
def _():
    os.environ["HQ_WATCH_SAY"] = "3"
    p = card("T-1"), pr(1, author=ME, verdict=None)
    waits.add_wait(p[0], f"@Ann rerun the tests {url(1)}"), look(T0 + MIN)
    build("cloud", 1, "a", T0 + HOUR, "FAILURE"), look(T0 + 2 * HOUR)
    assert view()["T-1"][0]["event"]["calls"] and len(watch.to_say("en")) == 1


@case("the pet says only what is new of news that grew, and nothing the user passed on")
def _():
    os.environ["HQ_WATCH_SAY"] = "3"
    card("T-1", [url(1)]), pr(1), look(T0)
    push(1, "b", T0 + MIN), look(T0 + 2 * MIN), look(T0 + HOUR)
    say = lambda: [x["text"] for x in watch.to_say("en")]
    assert say() == []
    reply(1, ANN, T0 + 2 * HOUR)
    look(T0 + 2 * HOUR + MIN)
    assert say() == []
    look(T0 + 3 * HOUR)
    assert say() == ["T-1: PR r#1: 1 new commit, 1 reply from ann-dev"] and say() == []
    reply(1, ANN, T0 + 4 * HOUR)
    new = look(T0 + 5 * HOUR)
    os.environ["HQ_WATCH_SAY"] = "0"
    assert say() == []
    tell(new, "T-1"), look(T0 + 5 * HOUR + 5 * MIN)
    os.environ["HQ_WATCH_SAY"] = "3"
    assert say() == []


@case("unwait: ends the written line only: the PR you asked changes on is still waited for, from here on")
def _():
    p = card("T-1", [url(1)]), pr(1), look(T0)
    waits.add_wait(p[0], f"@Ann rerun the tests {url(1)}")
    push(1, "b", T0 + MIN), look(T0 + 2 * MIN)
    tell(look(T0 + HOUR), "T-1")
    assert waits.drop_wait(p[0], url(1), came=True) and look(T0 + 2 * HOUR) == {}
    w, = view()["T-1"]
    assert w["auto"], w
    push(1, "c", T0 + 3 * HOUR), look(T0 + 3 * HOUR)
    assert look(T0 + 4 * HOUR)["T-1"]["event"]["commits"] == 1
    # Stopped by the user: until they review it again.
    waits.drop_wait(p[0], url(1))
    assert look(T0 + 5 * HOUR) == {} and view() == {}
    r = said(ME, T0 + 6 * HOUR, state="CHANGES_REQUESTED", submittedAt=iso(T0 + 6 * HOUR), commit={"oid": oid("c")}, body="x")
    PRS[1].update(viewerLatestReview=r, latestOpinionatedReviews={"nodes": [r]}, reviews={"nodes": [r]})
    assert look(T0 + 7 * HOUR) == {} and "T-1" in view()


@case("unwait: hides nothing: not a PR HQ waits for by itself, not what is still held back")
def _():
    p = card("T-1", [url(1)]), pr(1), look(T0)
    assert not waits.drop_wait(p[0], url(1), came=True) and look(T0 + MIN) == {} and "T-1" in view()
    waits.add_wait(p[0], f"@Ann rerun the tests {url(1)}")
    push(1, "b", T0 + HOUR), reply(1, ANN, T0 + HOUR), look(T0 + HOUR + MIN)
    tell(look(T0 + HOUR + 12 * MIN), "T-1")
    waits.drop_wait(p[0], url(1), came=True)
    assert look(T0 + 2 * HOUR)["T-1"]["event"]["commits"] == 1


@case("waited for again: from then on, whatever came or was approved in between")
def _():
    p = card("T-1", [url(1)]), pr(1), look(T0)
    waits.drop_wait(p[0], url(1))
    push(1, "b", T0 + HOUR), look(T0 + 2 * HOUR)
    NOW[0] = T0 + DAY
    waits.add_wait(p[0], f"@Ann go on {url(1)}")
    assert look(T0 + DAY + MIN) == {} and look(T0 + DAY + 2 * HOUR) == {}
    push(1, "c", T0 + DAY + 3 * HOUR), look(T0 + DAY + 3 * HOUR)
    assert look(T0 + DAY + 4 * HOUR)["T-1"]["event"]["commits"] == 1
    # The same after `unwait:`, on a card without the link; approved in between, and still to be merged.
    fresh()
    p = card("T-1"), pr(1, verdict=None)
    waits.add_wait(p[0], f"@Ann fix it {url(1)}"), look(T0)
    waits.drop_wait(p[0], url(1), came=True), look(T0 + MIN)
    reply(1, ANN, T0 + HOUR)
    r = said(ME, T0 + 2 * HOUR, state="APPROVED", submittedAt=iso(T0 + 2 * HOUR), commit={"oid": oid("a")})
    PRS[1].update(viewerLatestReview=r, latestOpinionatedReviews={"nodes": [r]})
    NOW[0] = T0 + 3 * HOUR
    waits.add_wait(p[0], f"@Ann merge it {url(1)}")
    assert look(T0 + 4 * HOUR) == {} and "waits:" in open(p[0]).read()


@case("a PR closed a second time is told again")
def _():
    p = card("T-1"), pr(1, verdict=None)
    for at in (T0, T0 + DAY):
        NOW[0] = at
        PRS[1].update(state="OPEN", closedAt=None)
        waits.add_wait(p[0], f"@Ann finish it {url(1)}"), look(at + MIN)
        PRS[1].update(state="CLOSED", closedAt=iso(at + HOUR))
        new = look(at + 3 * HOUR)
        os.environ["HQ_WATCH_SAY"] = "3"
        assert new["T-1"]["event"]["over"] == "closed" and len(watch.to_say("en")) == 1, new
        tell(new, "T-1"), look(at + 4 * HOUR)
        assert "waits:" not in open(p[0]).read()


@case("a third card with a PR knows what either of the first two was told")
def _():
    a, b = card("T-1"), card("T-2")
    pr(1, verdict=None)
    waits.add_wait(a, f"@Ann fix it {url(1)}"), look(T0), waits.drop_wait(a, url(1), came=True)
    waits.add_wait(b, f"@Ann fix it {url(1)}"), look(T0 + MIN)
    push(1, "b", T0 + HOUR), look(T0 + HOUR), tell(look(T0 + 2 * HOUR), "T-2")
    waits.drop_wait(b, url(1), came=True), look(T0 + 3 * HOUR)
    c = card("T-3", [url(1)])
    PRS[1].update(pr(9, at=T0 - DAY, commits=PRS[1]["commits"]["nodes"]))
    assert look(T0 + 4 * HOUR) == {} and "T-3" in view()


@case("a line comment counts from when its review was sent, not from when it was drafted")
def _():
    card("T-1", [url(1)]), pr(1), look(T0)
    reply(1, ANN, T0 + 2 * HOUR)
    tell(look(T0 + 3 * HOUR), "T-1")
    PRS[1]["reviewThreads"]["nodes"].append({"comments": {"nodes": [said(ANN, T0 + HOUR, createdAt=iso(T0 + HOUR), publishedAt=iso(T0 + 4 * HOUR))]}})
    assert look(T0 + 5 * HOUR)["T-1"]["event"]["replies"] == 1


@case("the board's two buttons each end their own: `wait:` and `watch:`")
def _():
    p = card("T-1", [url(1)]), pr(1), look(T0)
    args = lambda *rest: types.SimpleNamespace(action=rest[0], rest=list(rest[1:]))
    watch.cmd_watch(args("add", "T-1", url(1)))
    watch.cmd_watch(args("drop", "T-1", f"watch:{url(1)}"))
    assert not watch.card_watches(cards.parse_card(p[0])) and "T-1" in view()
    watch.cmd_watch(args("add", "T-1", url(1)))
    watch.cmd_watch(args("drop", "T-1", f"wait:{url(1)}"))
    assert watch.card_watches(cards.parse_card(p[0])) and not [w for w in view().get("T-1", [])]


@case("a wait counts from when it was written, and writing one keeps what was told before")
def _():
    p = card("T-1"), pr(1, verdict=None)
    waits.add_wait(p[0], f"@Ann answer {url(1)}")
    reply(1, ANN, T0 + HOUR)
    assert look(T0 + 10 * HOUR)["T-1"]["event"]["replies"] == 1
    fresh(), pr(1), look(T0)
    p = card("T-1", [url(1)])
    build("cloud", 1, "a", T0 + HOUR, "FAILURE"), tell(look(T0 + 2 * HOUR), "T-1")
    waits.add_wait(p, f"@Ann fix it {url(1)}")
    assert look(T0 + 3 * HOUR) == {}


@case("builds are found in a job that built only other repositories before, and when more start during the look")
def _():
    card("T-1", [url(1)]), pr(1)
    build("any", 1, "9", T0 - HOUR, repo="o/other"), look(T0)
    build("any", 2, "a", T0 + HOUR)
    assert look(T0 + 2 * HOUR)["T-1"]["event"]["builds"][0]["name"] == "any #2"
    fresh(), card("T-1", [url(1)]), pr(1)
    build("cloud", 5, "9", T0 - HOUR, branch="x"), look(T0)
    build("cloud", 6, "a", T0 + HOUR)
    was = waits.jenkins_get

    def busy(conf, u):
        r = was(conf, u)
        if "jobs[" in u:
            for n in range(7, 17):
                build("cloud", n, "9", T0 + HOUR, branch="x")
        return r
    waits.jenkins_get = busy
    try:
        new = look(T0 + 2 * HOUR)
    finally:
        waits.jenkins_get = was
    assert [b["name"] for b in new["T-1"]["event"]["builds"]] == ["cloud #6"], new


@case("a PR closed and opened again does not make old commits news")
def _():
    card("T-1", [url(1)]), pr(1), look(T0)
    push(1, "b", T0 + MIN), look(T0 + 2 * MIN), tell(look(T0 + HOUR), "T-1")
    PRS[1].update(state="CLOSED", closedAt=iso(T0 + 2 * HOUR))
    assert look(T0 + 2 * HOUR + MIN) == {} and look(T0 + 5 * HOUR) == {} and view() == {}
    PRS[1].update(state="OPEN", closedAt=None)
    assert look(T0 + 6 * HOUR) == {} and "T-1" in view()


@case("what was told follows the PR to a newer card, and a card continued during a look")
def _():
    card("T-1", [url(1)]), pr(1), look(T0)
    push(1, "b", T0 + MIN), look(T0 + 2 * MIN), tell(look(T0 + HOUR), "T-1")
    card("T-2", [url(1)])
    assert look(T0 + 2 * HOUR) == {} and set(view()) == {"T-2"}
    was = waits.subprocess.run

    def slow(*a, **k):
        card("T-2", [url(1)], status="done"), card("T-3", [url(1)])
        waits.carry_waits("T-2", "T-3")
        return was(*a, **k)
    waits.subprocess.run = slow
    try:
        assert look(T0 + 3 * HOUR) == {}
    finally:
        waits.subprocess.run = was
    assert look(T0 + 4 * HOUR) == {} and set(view()) == {"T-3"}


@case("a card without a number, and one that vanishes during the look, break nothing")
def _():
    card("odd", [url(1)]), card("T-2", [url(1)]), pr(1)
    assert look(T0) == {} and set(view()) == {"T-2"}
    p = card("T-3"), pr(2, verdict=None)
    waits.add_wait(p[0], f"@Ann finish it {url(2)}")
    PRS[2].update(state="MERGED", closedAt=iso(T0), mergedBy={"login": ME})
    was = waits.find_card
    waits.find_card = lambda t: sys.exit("no such card")
    try:
        look(T0 + HOUR)
    finally:
        waits.find_card = was


@case("a look that is out of time asks nothing more, says so and keeps what it knows")
def _():
    card("T-1", [url(1)]), pr(1), look(T0)
    ASKED.clear()
    errors, _n = waits.waits_run(T0 + HOUR, until=time.monotonic() - 1)
    assert not ASKED and errors and "T-1" in view(), errors


@case("the name ends at a colon or comma, with or without a space after")
def _():
    for line in ("@张三：重跑测试", "@张三, 重跑测试", "@张三 重跑测试"):
        w = waits.parse_wait(line)
        assert (w["who"], w["what"]) == ("张三", "重跑测试"), (line, w)


def at_hour(day, h):
    """A time on the `day`th day after T0's, at h o'clock here."""
    import datetime as dt
    d = dt.datetime.fromtimestamp(T0).replace(hour=0, minute=0, second=0) + dt.timedelta(days=day)
    return int(d.timestamp()) + h * HOUR


def day_of(t):
    return waits._iso(t)[:10]


@case("a wait may name a Jira issue, a Confluence page or a day; ~12h is still a watch")
def _():
    j, p = f"{SITE}/browse/AB-12", f"{SITE}/wiki/spaces/S/pages/123/The+plan"
    w = waits.parse_wait(f"@Ann open the PRs {j}?focusedCommentId=9 ~2027-02-03 => review them")
    assert (w["kind"], w["name"], w["due"], w["what"], w["then"]) == ("jira", "AB-12", "2027-02-03", "open the PRs", "review them") and w["key"] == j.lower(), w
    assert waits.parse_wait(p)["key"] == waits.parse_wait(f"@Ann edit {SITE}/wiki/pages/viewpage.action?pageId=123")["key"]
    assert waits.parse_wait("@Ann call back")["key"] == waits.parse_wait("@Ann call back ~3d")["key"]
    for bad in ("@Ann x ~13-45", "@Ann x ~12h", f"{j}"):
        assert isinstance(waits.parse_wait(bad), str), bad
    yes = (p, f"@Ann fix it {j}", f"{j} ~12-28", "@Ann call back ~3d", f"@Ann rerun {url(1)}")
    no = (j, f"{j} ~12h", f"{j} ~2d", f"{url(1)} ~3h", url(1), "T-12 ~2d", "https://example.com/x look")
    assert [waits.reads_as_wait(x) for x in yes + no] == [True] * len(yes) + [False] * len(no), [waits.reads_as_wait(x) for x in yes + no]
    c = card("T-1")
    waits.add_wait(c, "@Ann call back ~3d => go on")
    assert waits.card_waits(cards.parse_card(c)) == [f"@Ann call back ~{day_of(T0 + 3 * DAY)} => go on"]
    waits.add_wait(c, "@Ann call back ~5d")
    assert waits.card_waits(cards.parse_card(c)) == [f"@Ann call back ~{day_of(T0 + 5 * DAY)}"]
    assert waits.drop_wait(c, "Ann call back", came=True) and not waits.card_waits(cards.parse_card(c))


@case("a Jira issue: its status, comments and PRs that name it; not the user's own doing, nor a bot's")
def _():
    j = f"{SITE}/browse/AB-12"
    c = card("T-1", [url(7)], text="PR 31 is known"), pr(7, author=ME, verdict=None), issue("AB-12")
    waits.add_wait(c[0], f"@Ann open two PRs {j} => review them")
    found(31, "AB-12 one"), found(32, "AB-123 another issue"), found(33, "AB-12 mine", author=ME)
    assert look(T0) == {} and view()["T-1"][0]["info"] == {"status": "Open"}
    assert any("AB-12 in:title is:pr" in q and "user:o" in q for q in ASKED)
    move("AB-12", "In Progress", T0 + MIN, who=ME)
    ISSUES["AB-12"]["fields"]["comment"]["comments"] = [{"id": "1", "author": WHO["bot"], "created": jt(T0 + 2 * MIN)}]
    assert look(T0 + HOUR) == {}
    found(34, "ab-12: two")
    move("AB-12", "In Review", T0 + HOUR)
    ISSUES["AB-12"]["fields"]["comment"]["comments"].append({"id": "2", "author": WHO[ANN], "created": jt(T0 + HOUR)})
    new = look(T0 + 2 * HOUR)
    e = new["T-1"]["event"]
    assert (e["moved_from"], e["moved"], e["replies"], [p["name"] for p in e["prs"]]) == ("In Progress", "In Review", 1, ["o/r#34"]), e
    text = waits.waits_text(new["T-1"], "en")
    assert "moved from In Progress to In Review" in text and "o/r#34 → main https://github.com/o/r/pull/34" in text and "review them" in text and "two" in text.split("\n")[0], text
    tell(new, "T-1")
    assert look(T0 + 3 * HOUR) == {}
    move("AB-12", "Done", T0 + 4 * HOUR, done=True)
    new = look(T0 + 5 * HOUR)
    assert new["T-1"]["event"]["over"] == "done"
    tell(new, "T-1")
    assert not waits.card_waits(cards.parse_card(c[0]))


@case("an issue moved and moved back is no news; one the user closed is not waited for any more")
def _():
    c = card("T-1"), issue("AB-1")
    waits.add_wait(c[0], f"@Ann fix it {SITE}/browse/AB-1")
    move("AB-1", "In Progress", T0 + MIN), move("AB-1", "Open", T0 + 2 * MIN)
    assert look(T0 + HOUR) == {}
    move("AB-1", "Done", T0 + 2 * HOUR, who=ME, done=True)
    assert look(T0 + 3 * HOUR) == {} and not waits.card_waits(cards.parse_card(c[0]))


@case("a Confluence page: edits once they are over, and comments, since the user was last there")
def _():
    PAGES["123"] = {"edits": [(ANN, T0 - DAY, False), (ME, T0 - HOUR, False)], "said": []}
    c = card("T-1")
    waits.add_wait(c, f"@Ann answer {SITE}/wiki/spaces/S/pages/123/The+plan")
    assert look(T0) == {} and view()["T-1"][0]["name"] == "The plan"
    PAGES["123"]["edits"] += [(ANN, T0 + HOUR, False), (ANN, T0 + HOUR + MIN, True)]
    PAGES["123"]["said"] = [(ANN, T0 + HOUR)]
    e = look(T0 + HOUR + 15 * MIN)["T-1"]["event"]
    assert e["replies"] == 1 and "edits" not in e and "focusedCommentId" in e["reply"], e
    new = look(T0 + 2 * HOUR)
    assert new["T-1"]["event"]["edits"] == 1 and waits.waits_say(new["T-1"], "en") == "T-1: The plan: the page was edited 1 time, 1 reply from Ann", waits.waits_say(new["T-1"], "en")
    tell(new, "T-1")
    assert look(T0 + 3 * HOUR) == {}
    PAGES["123"]["edits"].append((ANN, T0 + 4 * HOUR, False))
    assert look(T0 + 5 * HOUR)["T-1"]["event"]["edits"] == 1
    PAGES["123"]["said"].insert(0, (ME, T0 + 5 * HOUR))        # answered: seen
    assert look(T0 + 6 * HOUR) == {}


@case("the day to ask: the one written, three days for what HQ can't look up, and three more after each time")
def _():
    a, b = card("T-1"), card("T-2")
    waits.add_wait(a, f"@Ann confirm it {url(1)} ~{day_of(at_hour(2, 12))}"), pr(1, verdict=None)
    waits.add_wait(b, "@Bob sends the numbers")
    assert look(at_hour(0, 12)) == {} and look(at_hour(2, 7)) == {}
    new = look(at_hour(2, 10))
    assert set(new) == {"T-1"} and new["T-1"]["event"]["due"] == day_of(at_hour(2, 10)), new
    text = waits.waits_text(new["T-1"], "en")
    assert "time to ask" in text and "the user sends it" in text and f"unwait: {url(1)}" in text, text
    tell(new, "T-1")
    assert "T-1" not in look(at_hour(4, 12))
    new = look(at_hour(7, 12))
    assert set(new) == {"T-1", "T-2"} and waits.waits_say(new["T-2"], "zh") == "T-2：该问一次了：Bob sends the numbers", new
    # What is only listed goes along with it; with news to tell, it is not the time to ask any more.
    push(1, "b", at_hour(7, 13)), look(at_hour(7, 13))
    it = look(at_hour(7, 15))["T-1"]
    assert it["event"]["commits"] == 1 and it["event"]["due"], it
    text = waits.waits_text(it, "en")
    assert "1 new commit" in text and "It is the day to ask as well" in text, text
    reply(1, ANN, at_hour(7, 16))
    e = look(at_hour(7, 17))["T-1"]["event"]
    assert e["replies"] == 1 and "due" not in e, e
    assert waits.waits_told([new["T-2"]["event"]["id"]], status="dismissed") == 1 and "T-2" not in look(at_hour(8, 12))
    import datetime as dt
    for x in view()["T-1"] + view()["T-2"]:
        assert dt.date.fromisoformat(x["due"]).weekday() < 5, x


@case("what can't be read this time keeps its news; what is not there, or on another site, is asked about by date")
def _():
    a, b, c = card("T-1"), card("T-2"), card("T-3")
    issue("AB-1")
    waits.add_wait(a, f"@Ann fix it {SITE}/browse/AB-1"), waits.add_wait(b, f"@Ann fix it {SITE}/browse/AB-404"), waits.add_wait(c, "@Ann fix it https://p.atlassian.net/browse/AB-1")
    move("AB-1", "In Review", T0 + MIN)
    assert set(look(T0 + HOUR)) == {"T-1"} and view()["T-2"][0]["looks"]     # (one 404 may be a server restarting)
    look(T0 + HOUR + 20 * MIN), look(T0 + HOUR + 40 * MIN)
    assert [view()[t][0]["looks"] for t in ("T-1", "T-2", "T-3")] == [True, False, False] and not any("AB-1" in q and "p.atl" in q for q in ASKED)
    was = lookups.jira_get

    def down(conf, path, **_):
        if path == "myself":
            return WHO[ME]
        raise lookups.FeedError("HTTP 500", 500)
    lookups.jira_get = down
    try:
        NOW[0] = T0 + 2 * HOUR
        errors, _n = waits.waits_run(NOW[0])
        assert errors and [it["task"] for it in waits.waits_events(all_cards())] == ["T-1"], errors
    finally:
        lookups.jira_get = was
    assert set(look(at_hour(7, 12))) == {"T-1", "T-2", "T-3"}


@case("a look that failed, or news held back for a moment, is not silence: no reminder to ask")
def _():
    due = day_of(at_hour(2, 12))
    issue("AB-1"), pr(1, verdict=None), pr(2, verdict=None)
    for t, link in (("T-1", f"{SITE}/browse/AB-1"), ("T-2", url(1)), ("T-3", url(2))):
        waits.add_wait(card(t), f"@Ann fix it {link} ~{due}")
    look(at_hour(0, 12))
    move("AB-1", "In Review", at_hour(2, 5)), push(1, "b", at_hour(2, 9) - 5 * MIN)
    was = lookups.jira_get, waits.subprocess
    lookups.jira_get = lambda *a, **k: (_ for _ in ()).throw(lookups.FeedError("offline"))
    waits.subprocess = types.SimpleNamespace(run=lambda *a, **k: (_ for _ in ()).throw(OSError("offline")), SubprocessError=OSError)
    try:
        NOW[0] = at_hour(2, 9) + MIN
        waits.waits_run(NOW[0])
        assert waits.waits_events(all_cards()) == []
    finally:
        lookups.jira_get, waits.subprocess = was
    new = look(at_hour(2, 9) + 6 * MIN)
    assert set(new) == {"T-1", "T-3"} and new["T-1"]["event"]["moved"] == "In Review" and new["T-3"]["event"]["due"] == due, new
    assert look(at_hour(2, 10))["T-2"]["event"]["commits"] == 1
    # A 404 now and then doesn't take news away either.
    gone = ISSUES.pop("AB-1")
    assert look(at_hour(2, 11))["T-1"]["event"]["moved"] == "In Review"
    ISSUES["AB-1"] = gone
    assert look(at_hour(2, 12))["T-1"]["event"]["moved"] == "In Review" and view()["T-1"][0]["looks"]


@case("what can't be read for hours on end is asked about by date, like what HQ can't look up")
def _():
    issue("AB-1"), waits.add_wait(card("T-1"), f"@Ann fix it {SITE}/browse/AB-1")
    was, lookups.jira_get = lookups.jira_get, lambda *a, **k: (_ for _ in ()).throw(lookups.FeedError("no token"))
    try:
        for i in range(5 * 24):
            NOW[0] = at_hour(1, 1) + i * HOUR
            waits.waits_run(NOW[0])
            if i == 48:         # a day or two of it is an outage
                assert waits.waits_events(all_cards()) == []
        it, = waits.waits_events(all_cards())
        text = waits.waits_text(it, "en")
        assert it["event"].get("due") and "could not read it since" in text and "seen nothing" not in text, text
    finally:
        lookups.jira_get = was
    assert look(NOW[0] + HOUR) == {}


@case("a reminder to ask stays up overnight and over the weekend, until it is acted on")
def _():
    import datetime as dt
    fri = next(d for d in range(1, 9) if dt.date.fromisoformat(day_of(at_hour(d, 12))).weekday() == 4)
    waits.add_wait(card("T-1"), f"@Ann confirm it ~{day_of(at_hour(fri, 12))}")
    e = look(at_hour(fri, 9) + MIN)["T-1"]["event"]
    for d, h in ((fri, 23), (fri + 1, 1), (fri + 1, 12), (fri + 2, 12), (fri + 3, 8), (fri + 3, 10)):
        assert look(at_hour(d, h))["T-1"]["event"]["id"] == e["id"], (d, h)
    waits.waits_told([e["id"]], status="dismissed")
    assert look(at_hour(fri + 3, 11)) == {}
    # Written with another day meanwhile: not up any more.
    waits.add_wait(cards.find_card("T-1"), f"@Ann confirm it ~{day_of(at_hour(fri + 4, 12))}")
    assert look(at_hour(fri + 4, 10)) and waits.add_wait(cards.find_card("T-1"), f"@Ann confirm it ~{day_of(at_hour(fri + 6, 12))}")
    assert look(at_hour(fri + 4, 11)) == {}


@case("a build that never ends doesn't silence the wait")
def _():
    waits.add_wait(card("T-1"), f"@Ann fix it {url(1)} ~{day_of(at_hour(5, 12))}"), pr(1)
    look(at_hour(1, 9))
    push(1, "b", at_hour(1, 10)), build("smoke", 5, "b", at_hour(1, 10), result=None)
    look(at_hour(1, 10)), look(at_hour(1, 11))
    was = waits.jenkins_get

    def down(conf, u):
        raise waits.FeedError("HTTP 503", 503)
    waits.jenkins_get = down
    try:
        NOW[0] = at_hour(2, 9)
        waits.waits_run(NOW[0])
        assert [waits.calls_you(i["event"], i) for i in waits.waits_events(all_cards())] == [False]
        NOW[0] = at_hour(2, 13)
        waits.waits_run(NOW[0])
        it, = waits.waits_events(all_cards())
        assert it["event"].get("idle") and waits.calls_you(it["event"], it), it
        waits.waits_told([it["event"]["id"]], "s")
        NOW[0] = at_hour(5, 10)
        waits.waits_run(NOW[0])
        it, = waits.waits_events(all_cards())
        assert it["event"].get("due"), it
    finally:
        waits.jenkins_get = was


@case("passed is the last build of every job on the newest commit, those told before included")
def _():
    card("T-1", [url(1)]), pr(1)
    look(T0)
    push(1, "b", T0 + HOUR), build("mit", 3, "b", T0 + HOUR, result="FAILURE"), reply(1, ANN, T0 + HOUR)
    new = look(T0 + 3 * HOUR)
    os.environ["HQ_WATCH_SAY"] = "3"
    try:
        assert len(waits.waits_unsaid(all_cards())) == 1
        waits.waits_told([new["T-1"]["event"]["id"]], status="dismissed")
        build("lint", 9, "b", T0 + 4 * HOUR)
        it = look(T0 + 5 * HOUR)["T-1"]
        assert len(it["event"]["builds"]) == 1 and not waits.calls_you(it["event"], it) and waits.waits_unsaid(all_cards()) == [], it
        build("mit", 4, "b", T0 + 6 * HOUR)
        it = look(T0 + 8 * HOUR)["T-1"]
        assert waits.calls_you(it["event"], it) and view()["T-1"][0]["event"]["passed"], it
    finally:
        del os.environ["HQ_WATCH_SAY"]


@case("passed waits for the builds still running, and an older commit's builds are not the newest one's")
def _():
    card("T-1", [url(1)]), pr(1)
    look(T0)
    push(1, "b", T0 + HOUR), build("mit", 3, "b", T0 + HOUR, result="FAILURE")
    assert look(T0 + 2 * HOUR)["T-1"]["event"]["builds"]
    push(1, "c", T0 + 3 * HOUR), look(T0 + 3 * HOUR + MIN)
    build("lint", 9, "c", T0 + 3 * HOUR + 2 * MIN, took=60), build("mit", 4, "c", T0 + 3 * HOUR + 2 * MIN, result=None)
    it = look(T0 + 3 * HOUR + 10 * MIN).get("T-1")
    assert not it or not it["event"].get("builds") and not waits.calls_you(it["event"], it), it
    JOBS["mit"][-1].update(result="SUCCESS", building=False)
    it = look(T0 + 5 * HOUR)["T-1"]
    assert len(it["event"]["builds"]) == 2 and waits.calls_you(it["event"], it), it


@case("a reminder that is up stays when something is held back, and nothing more coming goes along with it")
def _():
    import datetime as dt
    fri = next(d for d in range(1, 9) if dt.date.fromisoformat(day_of(at_hour(d, 12))).weekday() == 4)
    for tid, n in (("T-1", 1), ("T-2", 2)):
        waits.add_wait(card(tid), f"@Ann fix it {url(n)} ~{day_of(at_hour(fri, 12))}"), pr(n)
    look(at_hour(1, 9))
    first = look(at_hour(fri, 9) + MIN)
    push(1, "b", at_hour(fri, 23) + 40 * MIN), push(2, "b", at_hour(fri, 23) + 40 * MIN)
    new = look(at_hour(fri, 23) + 45 * MIN)
    assert new["T-1"]["event"]["id"] == first["T-1"]["event"]["id"], new
    new = look(at_hour(fri + 1, 1))
    assert new["T-1"]["event"]["due"] and new["T-1"]["event"]["commits"] and waits.calls_you(new["T-1"]["event"], new["T-1"]), new
    tell(first, "T-1")          # (the button of a board drawn before the push)
    it = look(at_hour(fri + 1, 2))["T-1"]
    assert "due" not in it["event"] and not waits.calls_you(it["event"], it), it
    e = look(at_hour(fri + 2, 1))["T-2"]["event"]
    assert e["due"] and e["idle"], e


@case("news that was only listed doesn't silence the reminder when nothing can be read any more")
def _():
    waits.add_wait(card("T-1"), f"@Ann fix it {url(1)} ~{day_of(at_hour(3, 12))}"), pr(1), card("T-2", [url(2)]), pr(2)
    look(at_hour(1, 9))
    push(1, "b", at_hour(2, 9)), look(at_hour(2, 9)), look(at_hour(2, 11))
    was = waits.pr_facts
    waits.pr_facts = lambda *a, **k: ("", {})
    try:
        for i in range(6 * 24):
            NOW[0] = at_hour(2, 12) + i * HOUR
            waits.waits_run(NOW[0])
        # (PR 2, which HQ added by itself, is nothing to ask about.)
        it, = waits.waits_events(all_cards())
        assert it["task"] == "T-1" and it["event"]["due"] and it["event"]["commits"] == 1, it
    finally:
        waits.pr_facts = was


@case("why there is nothing to tell is said as it is")
def _():
    waits.add_wait(card("T-1"), f"@Ann fix it {url(1)} ~{day_of(at_hour(1, 12))}"), pr(1)
    waits.add_wait(card("T-2"), f"@Ann fix it {url(2)} ~{day_of(at_hour(1, 12))}"), pr(2, isDraft=True)
    new = look(at_hour(1, 10))
    assert "HQ has seen nothing of it." in waits.waits_text(new["T-1"], "en") and "is a draft now" in waits.waits_text(new["T-2"], "en"), new
    tell(new, "T-1")
    it = next(look(at_hour(d, 10)).get("T-1") for d in range(4, 9) if look(at_hour(d, 10)).get("T-1"))
    assert f"nothing new of it after {day_of(at_hour(1, 12))}" in waits.waits_text(it, "en"), it


@case("a push that settles nothing doesn't put off the day to ask")
def _():
    waits.add_wait(card("T-1"), f"@Ann fix it {url(1)} ~{day_of(at_hour(3, 12))}"), pr(1)
    look(at_hour(1, 9))
    push(1, "b", at_hour(2, 20)), look(at_hour(2, 20)), build("smoke", 5, "b", at_hour(2, 21), result="FAILURE")
    assert not waits.calls_you(look(at_hour(2, 23))["T-1"]["event"], {})
    it = look(at_hour(3, 9) + MIN)["T-1"]
    assert it["event"]["due"] and it["event"]["builds"] and waits.calls_you(it["event"], it), it
    tell({"T-1": it}, "T-1")
    assert look(at_hour(3, 12)) == {}


@case("an issue that is Done, and that is no news, is asked about after three days")
def _():
    issue("AB-1", "Done", done=True), issue("AB-2")
    waits.add_wait(card("T-1"), f"@Ann check it on the server {SITE}/browse/AB-1"), waits.add_wait(card("T-2"), f"@Ann fix it {SITE}/browse/AB-2")
    look(T0)
    move("AB-2", "Done", T0 + HOUR, done=True)
    ISSUES["AB-2"]["fields"]["comment"]["comments"] = [{"id": "1", "author": WHO[ME], "created": jt(T0 + 2 * HOUR)}]
    assert look(T0 + 3 * HOUR) == {}
    new = look(at_hour(7, 12))
    assert {t: bool(x["event"].get("due")) for t, x in new.items()} == {"T-1": True, "T-2": True}, new
    assert "the issue is Done already" in waits.waits_text(new["T-1"], "en") and view()["T-1"][0]["event"]["why"]["en"] == "the issue is Done already"


@case("a search for PRs that fails keeps those it found; a number counts as known only for its own repository")
def _():
    issue("AB-1"), pr(7, author=ME, verdict=None)
    c = card("T-1", [url(7), "other https://github.com/o/other/pull/34"]), pr(34, author=ME, verdict=None)
    waits.add_wait(c[0], f"@Ann open a PR {SITE}/browse/AB-1"), found(34, "AB-1 fix")
    assert look(T0)["T-1"]["event"]["prs"][0]["name"] == "o/r#34"
    was = lookups.subprocess
    for d in ({"viewer": {"login": ME}, "s0": None}, None):
        lookups.subprocess = types.SimpleNamespace(run=lambda *a, **k: types.SimpleNamespace(returncode=1, stderr="", stdout=json.dumps({"data": d})), SubprocessError=OSError)
        try:
            NOW[0] += HOUR
            errors, _n = waits.waits_run(NOW[0])
            it, = waits.waits_events(all_cards())
            assert errors and it["event"]["prs"][0]["name"] == "o/r#34", (errors, it)
        finally:
            lookups.subprocess = was
    known = waits._names_pr
    assert known("see o/r#34", "o/r#34") and known("PR 34 is in", "o/r#34") and known(url(34), "o/r#34")
    assert not known("o/other#34", "o/r#34") and not known("PR 345", "o/r#34") and not known("#34 https://github.com/o/other/pull/34", "o/r#34")
    assert known("PR 31、#34", "o/r#34") and not known("smoke #34 failed on the lab host", "o/r#34")
    assert known("- #34 is Ann's", "o/r#34") and known("PRs #33, #34", "o/r#33") and not known("builds smoke #33, #34 failed", "o/r#34")


@case("odd links and older lines break nothing; what the reminder says to write ends the wait")
def _():
    for bad in ("@Ann fill in [https://grafana.example.com]", "@Ann fill in https://[your-site].atlassian.net/wiki/x"):
        waits.parse_wait(bad)
    c = card("T-1", waits=[f"@Ann run ~20 more cases {url(1)}"]), pr(1, verdict=None)
    assert view()["T-1"][0]["what"] == "run ~20 more cases" and isinstance(waits.parse_wait("@Ann run ~20 more"), str)
    assert waits.drop_wait(c[0], url(1), came=True)
    lines = ("@Ann https://docs.example.com/d/1 ~3d", "@Ann confirm ~3d that it works", "@Ann rerun https://docs.example.com/d/2 twice", "@Ann rerun it", "@Bob rerun it")
    for x in lines:
        assert waits.add_wait(c[0], x) == (None, True), x
    look(T0), look(at_hour(7, 12))
    its = waits.waits_events(all_cards())
    assert len(its) == 5, its
    for it in its:
        text = waits.waits_text(it, "en")
        assert waits.drop_wait(c[0], re.search(r"`unwait: (.+?)`", text).group(1), came=True), text
    assert "https://docs.example.com/d/1" in waits.waits_text(next(i for i in its if i["link"].endswith("/1")), "zh")
    assert not waits.card_waits(cards.parse_card(c[0]))
    waits.add_wait(c[0], "@Ann confirm ~3d that it works")
    assert waits.drop_wait(c[0], "confirm that it works", came=True)


@case("an answer cut short costs only itself")
def _():
    issue("AB-1"), issue("AB-2"), pr(1), card("T-3", [url(1)])
    for i in (1, 2):
        waits.add_wait(card(f"T-{i}"), f"@Ann fix it {SITE}/browse/AB-{i}"), move(f"AB-{i}", "In Review", T0 + MIN)
    was, lookups.jira_get = lookups.jira_get, lambda c, p, **k: {"fields": {"comment": []}} if p.endswith("AB-1") else jira(c, p)
    try:
        NOW[0] = T0 + HOUR
        errors, _n = waits.waits_run(NOW[0])
        assert errors and set(view()) == {"T-1", "T-2", "T-3"} and [it["task"] for it in waits.waits_events(all_cards())] == ["T-2"], errors
    finally:
        lookups.jira_get = was


@case("a card whose PRs are all over and that has nothing left can be closed; not with a todo or a wait")
def _():
    import datetime as dt
    ends, asked, real = {1: "MERGED", 2: "OPEN"}, [], time.time()        # (house.py asks the real clock)

    def states(urls, **_):
        asked.append(urls)
        return {u: {"state": ends[int(u.rsplit("/", 1)[1])], "mergedAt": iso(real - DAY) if ends[int(u.rsplit("/", 1)[1])] == "MERGED" else None, "closedAt": iso(real + 23 * HOUR)} for u in urls}
    was, autoclose.pr_states = autoclose.pr_states, states
    try:
        for t, refs, text in (("T-1", [url(1)], ""), ("T-2", [url(1), url(2)], ""), ("T-3", [url(1)], "- [ ] @me send it"), ("T-4", [], "")):
            os.utime(card(t, refs, text=text), (real - DAY, real - DAY))
        run = lambda t: (house.house_run({"wake", "stale", "tidy"}, dt.datetime.fromtimestamp(t)), house.house_events(all_cards(), {"wake", "stale"}))[1]
        es = run(real)
        assert [(e["kind"], e["task"], e["text"]) for e in es] == [("wrap", "T-1", "go")], es
        assert "can be closed" in house.house_text(es[0], "en") and "T-1" in house.house_text(es[0], "zh")
        run(real + 60)
        assert len(asked) == 1, asked           # an open one again in an hour, a merged one never
        ends[2] = "MERGED"
        assert {e["task"] for e in run(real + 2 * HOUR)} == {"T-1", "T-2"} and asked[-1] == [url(2)]
        assert house.house_dismiss([es[0]["id"]]) == 1 and [e["task"] for e in run(real + 3 * HOUR)] == ["T-2"]
        # One still open that a newer card is on doesn't keep this one; its own does.
        ends[3] = "OPEN"
        os.utime(card("T-5", [url(1), url(3)], intake="github-review"), (real - DAY, real - DAY))
        assert "T-5" not in {e["task"] for e in run(real + 3 * HOUR)}
        card("T-6", [url(3)], text="- [ ] @claude review it")
        e = next(e for e in run(real + 4 * HOUR) if e["task"] == "T-5")
        assert e["left"] == {url(3): "T-6"} and "T-6 is on PR 3" in house.house_text(e, "en"), e
        cards.set_fields(cards.find_card("T-5"), {"status": "done"})
        waits.add_wait(cards.find_card("T-2"), "@Ann call back")
        assert run(real + 9 * HOUR) == []
        # "Not done yet" holds when the PR another card is on ends as well.
        ends.update({4: "MERGED", 5: "OPEN"})
        old = lambda p: os.utime(p, (real - DAY, real - DAY))
        old(card("T-7", [url(4), url(5)])), card("T-8", [url(5)], text="- [ ] @claude review it")
        e, = run(real + 10 * HOUR)
        assert e["task"] == "T-7" and house.house_dismiss([e["id"]]) == 1
        ends[5] = "MERGED"
        assert run(real + 12 * HOUR) == []
        # Told, though the card was written to in between: once.
        old(card("T-9", [url(4)]))
        e, = run(real + 13 * HOUR)
        os.utime(cards.find_card("T-9"))
        house.house_told([e["id"]], "s")
        old(cards.find_card("T-9"))
        assert run(real + 14 * HOUR) == [] and run(real + 20 * HOUR) == []
        # Something left: a watched link, a draft not sent, a result its session has not been told.
        old(card("T-10", [url(4)], watch=["https://ci.example.com/job/x/3/ => install it"]))
        old(card("T-11", [url(4)]))
        os.makedirs(messages.msg_dir(), exist_ok=True)
        drafts = os.path.join(messages.msg_dir(), "state.json")
        with open(drafts, "w") as f:
            json.dump({"drafts": [{"id": "d1", "task": "T-11", "state": "draft"}]}, f)
        assert run(real + 21 * HOUR) == []
        os.remove(drafts)
        assert [e["task"] for e in run(real + 22 * HOUR)] == ["T-11"]
        # Closed, then opened again.
        ends[6] = "CLOSED"
        old(card("T-12", [url(6)])), run(real + 23 * HOUR)
        ends[6] = "OPEN"
        assert "T-12" not in {e["task"] for e in run(real + 25 * HOUR)}
    finally:
        autoclose.pr_states = was
        if os.path.exists(house.house_path()):
            os.remove(house.house_path())


for name, f in CASES:
    fresh()
    try:
        f()
    except BaseException:
        print(f"  FAIL - waits: {name}", flush=True)
        raise
    print(f"  ok - waits: {name}", flush=True)
