"""Focus, what is put aside, and what is to be reviewed (hqlib/focus.py, aside.py, toreview.py).
Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME): test_focus.py <the folder with hqlib>."""
import contextlib
import datetime as dt
import io
import json
import os
import sys

sys.path.insert(0, sys.argv[1])
from hqlib import aside, continuation, focus, intake, review, toreview  # noqa: E402
from hqlib.cards import parse_card, set_fields  # noqa: E402

ROOT = os.environ["HQ_ROOT"]
CASES, N = [], [0]


def case(name):
    return lambda f: CASES.append((name, f)) or f


def day(n):
    return (dt.date.today() + dt.timedelta(days=n)).isoformat()


def stamp(minutes):
    return (dt.datetime.now().astimezone() + dt.timedelta(minutes=minutes)).isoformat(timespec="seconds")


def saved():
    return json.load(open(os.path.join(ROOT, "focus.json"), encoding="utf-8"))


def task(title=None, todo=None, **fields):
    N[0] += 1
    tid, card = focus.new_card(title or f"Work {N[0]}")
    if fields:
        set_fields(card, fields)
    if todo:
        text = open(card, encoding="utf-8").read()
        i = text.index("## Todo") + len("## Todo\n") if "## Todo\n" in text else len(text)
        open(card, "w", encoding="utf-8").write(text[:i] + "".join(f"- [ ] {t}\n" for t in todo) + text[i:])
    return tid, card


def settle(*cards, **watching):
    aside.focus_settle([parse_card(c) for c in cards], {k.replace("_", "-"): v for k, v in watching.items()})
    return focus.focus_state()


def refused(f, *a, **k):
    err = io.StringIO()
    try:
        with contextlib.redirect_stderr(err):
            f(*a, **k)
    except SystemExit:
        return err.getvalue()
    raise AssertionError("not refused")


@case("the first look takes what is only to be reviewed out of Focus, once")
def _():
    a, ca = task()
    b, cb = task(intake="github-review")
    c, cc = task(review="doc")
    s = settle(ca, cb, cc)
    assert s["ids"] == [a] and not s["parked"], s
    aside.focus_do("add", [b])
    assert settle(ca, cb, cc)["ids"] == [a, b], saved()


@case("a task that waits for others is put aside; one with something for the user to do stays")
def _():
    a, ca = task(status="blocked")
    b, cb = task(status="blocked", todo=["@me send the numbers"])
    c, cc = task(status="waiting-on-me", todo=["@me once the PR merges, announce it"])
    d, cd = task(status="active")
    s = settle(ca, cb, cc, cd)
    assert set(s["parked"]) == {a, c} and s["parked"][a]["auto"] and s["parked"][a]["how"] == "news", s
    assert b in s["ids"] and d in s["ids"]


@case("a session at work on it keeps a waiting task in Focus")
def _():
    a, ca = task(status="blocked")
    was = aside._at_work
    aside._at_work = lambda tid, state: tid == a
    try:
        assert a in settle(ca)["ids"]
    finally:
        aside._at_work = was
    assert a in settle(ca)["parked"]


@case("taken back by hand it stays, until its card says something else")
def _():
    a, ca = task(status="blocked")
    settle(ca)
    aside.focus_do("add", [a])
    assert a in settle(ca)["ids"] and a not in saved()["parked"]
    set_fields(ca, {"next": "they want until Friday"})
    assert a in settle(ca)["parked"]


@case("one put aside for a day comes back on that day, in front, with the reason")
def _():
    a, ca = task()
    aside.focus_do("park", [a], how="date", until=day(2))
    assert a in settle(ca)["parked"]
    f = saved()
    f["parked"][a]["until"] = day(0)
    json.dump(f, open(os.path.join(ROOT, "focus.json"), "w"))
    s = settle(ca)
    assert s["ids"][0] == a and a not in s["parked"] and "day" in s["back"][a]["why"]["en"], s
    aside.focus_do("seen", [a])
    assert a not in focus.focus_state()["back"]


@case("why it came back is said for three days")
def _():
    a, ca = task()
    with focus.focus_edit() as f:
        focus.focus_part(f, "back")[a] = {"why": {"en": "x", "zh": "x"}, "at": stamp(-60 * 24 * 4)}
    assert a not in settle(ca)["back"]


@case("news brings one back, what was known before doesn't; by hand means by hand")
def _():
    a, ca = task()
    b, cb = task()
    aside.focus_do("park", [a])
    aside.focus_do("park", [b], how="hand")
    old = {"kind": "pr", "name": "PR web#1", "event": {"status": "new", "at": stamp(-30)}}
    new = dict(old, event={"status": "new", "at": stamp(5)})
    w = lambda x: {a.replace("-", "_"): [x], b.replace("-", "_"): [x]}  # noqa: E731
    assert a in settle(ca, cb, **w(old))["parked"]
    assert a in settle(ca, cb, **w(dict(new, kind="wait", event={"status": "new", "at": stamp(5), "calls": False})))["parked"]
    s = settle(ca, cb, **w(new))
    assert a in s["ids"] and "PR web#1" in s["back"][a]["why"]["en"] and b in s["parked"], s


@case("undo: back to its place in Focus, to how it was put aside before, or to neither")
def _():
    (a, _x), (b, _y), (c, _z) = task(), task(), task()
    for x in (a, b):
        aside.focus_do("add", [x])
    ids = lambda: [i for i in saved()["focus"] if i in (a, b, c)]  # noqa: E731
    first = ids()
    aside.focus_do("park", [first[0]])
    aside.focus_do("undo", [first[0]])
    assert ids() == first and first[0] not in saved()["parked"], saved()
    with aside.focus_edit() as f:
        f["focus"] = [i for i in f["focus"] if i != c]
    aside.focus_do("park", [c], how="hand")
    aside.focus_do("undo", [c])
    assert c not in ids() and c not in saved()["parked"], saved()
    with aside.focus_edit() as f:
        f["parked"][c] = {"how": "news", "auto": True, "at": "2026-01-01T08:00:00", "asked": "2026-01-02"}
    aside.focus_do("park", [c], how="date", until=day(3))
    aside.focus_do("undo", [c])
    assert saved()["parked"][c] == {"how": "news", "auto": True, "at": "2026-01-01T08:00:00", "asked": "2026-01-02"}, saved()
    aside.focus_do("undo", [c])
    assert c in saved()["parked"], "nothing to undo: left alone"


@case("a new question for the user brings one back")
def _():
    a, ca = task()
    aside.focus_do("park", [a])
    m = dict(parse_card(ca), asks=[{"state": "open", "text": "?", "ts": stamp(5)}])
    aside.focus_settle([m], {})
    assert a in focus.focus_state()["ids"]


@case("put aside by itself, it comes back once it no longer waits, or has a todo for the user")
def _():
    a, ca = task(status="blocked")
    b, cb = task(status="blocked")
    c, cc = task(status="blocked")
    settle(ca, cb, cc)
    set_fields(ca, {"status": "active"})
    m = parse_card(cb)
    m["todos"] = [{"text": "pick the name", "state": "open", "owner": "me"}]
    aside.focus_settle([parse_card(ca), m, parse_card(cc)], {})
    s = focus.focus_state()
    assert {a, b} <= set(s["ids"]) and c in s["parked"] and "no longer waits" in s["back"][a]["why"]["en"], s


@case("put aside by the user, a todo of theirs written after that brings it back, an older one doesn't")
def _():
    a, ca = task(todo=["@me pick the name"])
    b, cb = task(todo=["@me pick the name"])
    aside.focus_do("park", [a, b])
    old, new = parse_card(ca), parse_card(cb)
    old["todos"][0]["created"], new["todos"][0]["created"] = stamp(-9), stamp(9)
    aside.focus_settle([old, new], {})
    s = focus.focus_state()
    assert a in s["parked"] and b in s["ids"], s


@case("a damaged focus.json is left as it is by a look, and kept beside the new one by a change")
def _():
    p = os.path.join(ROOT, "focus.json")
    was = open(p, encoding="utf-8").read()
    a, ca = task()
    bad = "<<<<<<< HEAD\n" + was
    open(p, "w", encoding="utf-8").write(bad)
    try:
        settle(ca)
        assert open(p, encoding="utf-8").read() == bad
        with contextlib.redirect_stderr(io.StringIO()) as err:
            aside.focus_do("add", [a])
        assert saved()["focus"] == [a] and open(p + ".damaged", encoding="utf-8").read() == bad and ".damaged" in err.getvalue()
    finally:
        open(p, "w", encoding="utf-8").write(was)


@case("parking refuses a day that isn't one to come; the most at once is 1 to 20")
def _():
    a, _c = task()
    before = saved()
    assert "not a day to come" in refused(aside.focus_do, "park", [a], how="date", until=day(0))
    assert "until which day" in refused(aside.focus_do, "park", [a], how="date", until="soon")
    refused(aside.focus_limit, "0")
    refused(aside.focus_limit, "many")
    assert saved() == before
    aside.focus_limit("4")
    assert focus.focus_state()["max"] == 4


@case("still aside: the day it was asked is kept; a follow-up card takes the old one's place")
def _():
    a, _c = task()
    b, _d = task()
    aside.focus_do("park", [a], how="hand", why="swap")
    aside.focus_do("keep", [a])
    p = saved()["parked"][a]
    assert p["asked"] == day(0) and p["why"] == "swap", p
    with focus.focus_edit() as f:
        f["focus"].remove(b)
    assert focus.focus_swap(a, b) and saved()["parked"][b] == p and a not in saved()["parked"]
    assert not focus.focus_swap(a, b)


@case("a task is in Focus or aside, never both, and nothing is written when nothing changed")
def _():
    a, ca = task()
    with focus.focus_edit() as f:
        focus.focus_part(f, "parked")[a] = {"how": "news"}
    assert a not in saved()["parked"] and a in saved()["focus"]
    settle(ca)
    p = os.path.join(ROOT, "focus.json")
    os.utime(p, (1, 1))
    settle(ca)
    assert os.stat(p).st_mtime == 1


@case("something to review: a link, words or a task's id")
def _():
    r = toreview.review_add("https://docs.example.com/pages/7/Test+Plan+v2", "en")
    m = parse_card(aside.find_card(r["task"]))
    assert m["title"] == "Test Plan v2" and m["review"] == "doc" and "docs.example.com" in str(m["refs"]), m
    assert r["task"] not in focus.load_focus()
    again = toreview.review_add("see https://docs.example.com/pages/7/Test+Plan+v2", "en")
    assert again["task"] == r["task"] and again["existing"], again
    w = toreview.review_add("Read the new starters' handbook", "zh")
    assert parse_card(aside.find_card(w["task"]))["review"] == "other"
    a, ca = task()
    aside.focus_do("park", [a])
    assert toreview.review_add(a.lower())["existing"] and focus.review_kind(parse_card(ca)) == "other"
    assert a not in focus.load_focus() and a not in saved()["parked"]
    set_fields(ca, {"status": "done"})
    assert "is closed" in refused(toreview.review_add, a)
    refused(toreview.review_add, "  ")


@case("a PR the queue lists already isn't added twice; one without a card gets one with no session")
def _():
    url = "https://github.com/o/r/pull/5"
    was = review.load_queue, intake.gh_json
    review.load_queue = lambda: {"prs": {"o/r#5": {"url": url, "title": "Faster start"}}}
    intake.gh_json = lambda *a, **k: {"title": "Elsewhere"}
    try:
        assert toreview.review_add(url) == {"listed": "o/r#5"}
        r = toreview.review_card("o/r#5")
        m = parse_card(aside.find_card(r["task"]))
        assert "Faster start" in m["title"] and m["review"] == "pr" and not m.get("sessions"), m
        assert toreview.review_card("o/r#5") == {"task": r["task"], "existing": True, "kind": "pr"}
        refused(toreview.review_card, "o/r#6")
        o = toreview.review_add("https://github.com/o/other/pull/9")
        assert parse_card(aside.find_card(o["task"]))["title"] == "PR other#9: Elsewhere"
    finally:
        review.load_queue, intake.gh_json = was


@case("what a card is to be reviewed for: its own line first, `no` says it is the user's work")
def _():
    k = focus.review_kind
    assert [k({}), k({"review": "Doc"}), k({"intake": "github-review"}), k({"intake": "github-review", "review": "no"})] == ["", "doc", "pr", ""]


@case("a card to review is one on the card that continues it, and stays out of Focus")
def _():
    a, card = task(review="doc", title="Read the plan")
    with focus.focus_edit() as f:
        f["focus"].remove(a)
    with contextlib.redirect_stdout(io.StringIO()):
        new = continuation.continue_task(card)
    m = parse_card(aside.find_card(new["to"]))
    assert m["review"] == "doc" and m["id"] not in focus.load_focus(), m


@case("a question on a card there only to review a PR is about that PR, unless it names another")
def _():
    about = lambda text, **m: review._asks_about(dict({"asks": [{"state": "open", "text": text}]}, **m), "o/r#5")  # noqa: E731
    assert about("Approve it with this comment?", review="pr") and about("Merge #5?", review="pr")
    assert not about("Merge #6?", review="pr") and not about("Approve it with this comment?") and about("Merge #5?")


bad = 0
for name, f in CASES:
    try:
        f()
        print(f"  ok - {name}")
    except Exception as e:      # noqa: BLE001
        import traceback
        traceback.print_exc()
        print(f"  FAIL - {name}: {e}")
        bad += 1
sys.exit(1 if bad else 0)
