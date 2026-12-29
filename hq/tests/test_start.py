"""What a session is told when it starts on a task (hqlib/protocol.py): in which order, and in how many
characters. Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME):
test_start.py <the folder with hqlib>."""
import json
import os
import shutil
import sys

sys.path.insert(0, sys.argv[1])
from hqlib import asks, feeds, ghreview, memory, protocol  # noqa: E402
from hqlib.cards import parse_card  # noqa: E402
from hqlib.together import all_cards  # noqa: E402

ROOT = os.environ["HQ_ROOT"]
SHOWN_INLINE, HEAD = 10000, 2000        # characters of a hook's context Claude Code shows; of a longer one
CASES = []
os.environ.pop("CLAUDECODE", None), os.environ.pop("CLAUDE_CODE_SESSION_ID", None)
ghreview.reviews_here = lambda: True    # the Windows app has no drafts; the rest runs there too


def case(name):
    return lambda f: CASES.append((name, f)) or f


def card(todos=(), pad=0, extra=""):
    shutil.rmtree(os.path.join(ROOT, "tasks"), ignore_errors=True)
    os.makedirs(os.path.join(ROOT, "tasks", "T-1-x"))
    with open(os.path.join(ROOT, "tasks", "T-1-x", "TASK.md"), "w", encoding="utf-8") as f:
        f.write(f"---\nid: T-1\ntitle: Alpha\nstatus: active\nupdated: 2026-01-01\nnext: go on\n{extra}---\n## Todo\n"
                + "".join(f"- [ ] {t}\n" for t in todos) + "\n## Log\n" + ("p" * 80 + "\n") * (pad // 81))
    return parse_card(all_cards()["T-1"]["path"])


def messages_page(on):
    d = os.path.join(ROOT, "secretary", "messages")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "view.json"), "w", encoding="utf-8") as f:
        json.dump({"on": on}, f)


def start(meta, rest=(), **kw):
    return protocol.start_context(meta, "", [protocol.open_asks_text(meta)], list(rest), **kw)


@case("the asks and the todos come before the rules, the card before its todos' instructions")
def _():
    m = card(["@me look it over", "@claude rerun it"], pad=6000)
    asks.add_ask(m["path"], "Which colour?")
    t = start(m, ["BRIEF"])
    at = [t.index(x) for x in ("bound to HQ task T-1", "Which colour?", "- look it over", "- rerun it", "BRIEF", "\nRules:\n1. Read the card before acting.")]
    assert at == sorted(at), at
    t = start(card(["@me look it over"]), ["BRIEF"])
    at = [t.index(x) for x in ("bound to HQ task T-1", "</task-card>", "The card above has 1 open @me", "BRIEF", "1. The card is above")]
    assert at == sorted(at) and len(t) <= protocol.START_CONTEXT_CHARS, at


@case("the rules leave room for the card: with every one of them on")
def _():
    messages_page(True)
    real = feeds.site_setting, memory.memory_duty
    feeds.site_setting = lambda k: True
    try:
        plain = len(protocol.protocol(card(extra="project: p\n")))
        duty = {"name": "reviews", "memory": []}
        memory.memory_duty = lambda meta: duty
        most = len(protocol.protocol(card(extra="intake: github-review\n")))
    finally:
        feeds.site_setting, memory.memory_duty = real
        messages_page(False)
    # Past these, tasks with a few todos and a project brief go over what a session is shown: shorten a
    # rule for the one you add. (The paths in the text vary: 200 characters of leeway.)
    assert plain <= 7150 and most <= 8600, (plain, most)


@case("with little room the todo lists get shorter, the newest kept and the rest counted")
def _():
    m = card([f"@claude item {i:02d} " + "w" * 150 for i in range(12)] + [f"@me mine {i:02d} " + "w" * 150 for i in range(12)], pad=6000)
    real, protocol.START_CONTEXT_CHARS = protocol.START_CONTEXT_CHARS, 50000
    try:
        full = start(m)
        assert "item 00" in full and "mine 00" in full
        for room, kept in ((len(full), 12), (len(full) - 1, 6), (len(full) - 2500, 2), (100, 2)):
            protocol.START_CONTEXT_CHARS = room
            t = start(m)
            assert t.count("- item ") == kept and t.count("- mine ") == kept, (room, t.count("- item "), t.count("- mine "))
            assert "- item 11" in t and "- mine 11" in t and (kept == 12 or f"- … {12 - kept} older ones not shown" in t), t[:3000]
            assert t.endswith(protocol.protocol_rules(m)), "the rules are never cut"
    finally:
        protocol.START_CONTEXT_CHARS = real


@case("too long all the same: what a session still sees is the asks and the todos")
def _():
    m = card(["@me look it over", "@claude rerun it"], pad=6000)
    asks.add_ask(m["path"], "Which colour?")
    t = start(m, ["b" * 4000])
    assert len(t) > SHOWN_INLINE
    for x in ("bound to HQ task T-1", "Which colour?", "- look it over", "- rerun it", "read the whole file", "hq-update"):
        assert x in t[:HEAD], x
    assert "read the whole file" not in start(m, ["b" * 100])
    assert "read the whole file" in start(m, ["b" * 100], reserve=9000)


@case("no rule lost its point: what a session gets wrong without")
def _():
    messages_page(False)
    r = " ".join(protocol.protocol(card(extra="intake: github-review\n")).split())
    for x in ("When you did work on the task, end your reply", "It goes in an hq-asks block at the end of your reply", "With no link HQ can't look",
              "it stays open, out of sight", "`to!:` one if none is running there", "when the review is done", "````draft … ````"):
        assert x in r, x


for name, f in CASES:
    try:
        f()
    except BaseException:
        print(f"  FAIL - start: {name}")
        raise
    print(f"  ok - start: {name}")
