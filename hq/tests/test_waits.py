"""What tasks wait for from other people (hqlib/waits.py), with GitHub, Jenkins and the clock faked.
Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME): test_waits.py <the folder with hqlib>."""
import json
import os
import re
import sys
import time
import types

sys.path.insert(0, sys.argv[1])
from hqlib import cards, finish, waits, watch  # noqa: E402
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
    PRS.clear(), JOBS.clear(), ASKED.clear()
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
        push(i, "b", T0 + MIN)
    look(T0 + 2 * MIN), look(T0 + HOUR)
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
    assert len(said_) == 3 and said_[0]["text"] == "T-1: PR r#1: 1 new commit" and said_[2] == {"task": "", "text": "3 more things you wait for have moved: see the board"}, said_
    assert watch.to_say("en") == [] and len([t for t in watch.to_tell("en") if t["ids"][0].startswith("wait:")]) == 5 and watch.to_tell("en", {"waits", "wake", "stale"}) == []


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


@case("the pet says only what is new of news that grew, also what a session was told while it could not speak")
def _():
    os.environ["HQ_WATCH_SAY"] = "3"
    card("T-1", [url(1)]), pr(1), look(T0)
    push(1, "b", T0 + MIN), look(T0 + 2 * MIN), look(T0 + HOUR)
    say = lambda: [x["text"] for x in watch.to_say("en")]
    assert say() == ["T-1: PR r#1: 1 new commit"]
    reply(1, ANN, T0 + 2 * HOUR)
    look(T0 + 2 * HOUR + MIN)
    assert say() == []
    new = look(T0 + 3 * HOUR)
    os.environ["HQ_WATCH_SAY"] = "0"
    assert say() == []
    tell(new, "T-1"), look(T0 + 3 * HOUR + 5 * MIN)
    os.environ["HQ_WATCH_SAY"] = "3"
    assert say() == ["T-1: PR r#1: 1 reply from ann-dev"] and say() == []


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


for name, f in CASES:
    fresh()
    try:
        f()
    except BaseException:
        print(f"  FAIL - waits: {name}", flush=True)
        raise
    print(f"  ok - waits: {name}", flush=True)
