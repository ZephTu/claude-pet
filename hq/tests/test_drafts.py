"""What became of the messages a session drafted (hqlib/drafttold.py): the card's log and what the session is
told, with Zulip and Jira faked. Run by test_hq.sh, which gives it an HQ of its own ($HQ_ROOT, $HOME):
test_drafts.py <the folder with hqlib>."""
import contextlib
import io
import json
import os
import shutil
import sys
import time

sys.path.insert(0, sys.argv[1])
from hqlib import continuation, core, drafttold, hooks, messages, protocol  # noqa: E402
from hqlib.cards import parse_card  # noqa: E402
from hqlib.feeds import FeedError  # noqa: E402
from hqlib.sessions import load_state  # noqa: E402
from hqlib.together import all_cards  # noqa: E402

ROOT = os.environ["HQ_ROOT"]
CONF = {"site": "https://chat.example.com", "email": "me@example.com"}
ME, ANN = 1, 7
SAID, CASES = [], []           # what is on Zulip: (id, from, text), all in the conversation with Ann
os.environ.pop("CLAUDECODE", None), os.environ.pop("CLAUDE_CODE_SESSION_ID", None)


def case(name):
    return lambda f: CASES.append((name, f)) or f


def read(conf, me, after, *_, **__):
    new = [m for m in SAID if m["id"] > (after or 0)]
    return new, max([m["id"] for m in SAID] + [after or 0])


messages.zulip_conf = lambda: CONF
messages.zulip_get = lambda conf, path, **q: {"user_id": ME}
messages.zulip_read = read
messages.zulip_conversations = lambda conf, msgs, me: [{"key": "dm:7", "msgs": msgs, "url": "u"}] if msgs else []
messages.msg_who = lambda c, me: ("Ann Lee", "dm", {"type": "dm", "ids": [ANN]})
messages.msg_reread = messages.msg_pictures = lambda conf: None
messages.zulip_people = lambda conf, me: {ANN: "Ann Lee"}


def says(who, text, at=None):
    SAID.append({"id": 100 + len(SAID), "sender_id": who, "sender_full_name": "x", "content": text, "timestamp": int(at or time.time())})
    messages._msg_fetch()
    return SAID[-1]["id"]


def fresh(sid="s-1"):
    for d in ("tasks", "secretary"):
        shutil.rmtree(os.path.join(ROOT, d), ignore_errors=True)
    os.makedirs(os.path.join(ROOT, "tasks", "T-1-x"))
    with open(os.path.join(ROOT, "tasks", "T-1-x", "TASK.md"), "w", encoding="utf-8") as f:
        f.write("---\nid: T-1\ntitle: Alpha\nstatus: active\nupdated: 2026-01-01\nnext: go on\n---\n## Todo\n\n## Log\n")
    SAID.clear()
    os.makedirs(os.path.dirname(core.STATE), exist_ok=True)
    with open(core.STATE, "w", encoding="utf-8") as f:
        json.dump({sid: {"task": "T-1", "announced": True}}, f)
    with messages.msg_edit() as st:
        st["on"] = True
    says(ANN, "hello")          # Ann has a conversation, read and answered long ago
    prompt()


def hook(event, sid="s-1", **more):
    old, out = sys.stdin, io.StringIO()
    sys.stdin = io.StringIO(json.dumps(dict({"session_id": sid, "hook_event_name": event}, **more)))
    try:
        with contextlib.redirect_stdout(out):
            hooks._hook_main()
    finally:
        sys.stdin = old
    got = out.getvalue().strip()
    if not got.startswith("{"):
        return got
    got = json.loads(got)
    return got["hookSpecificOutput"]["additionalContext"] if "hookSpecificOutput" in got else got.get("systemMessage", "")


def prompt(sid="s-1"):
    return hook("UserPromptSubmit", sid, prompt="go on")


def draft(text, to="Ann Lee", via="Zulip"):
    messages.take_drafts(f"```draft\nto: {to}\nvia: {via}\n\n{text}\n```", "T-1", "s-1")
    return messages.msg_state()["drafts"][-1]["id"]


def send(did, text=None):
    messages.msg_queue(did, text)
    with messages.msg_edit() as st:
        messages.msg_draft(st, did)["send_at"] = time.time() - 1
    return messages.msg_send(did)


def state(did):
    return messages.msg_draft(messages.msg_state(), did)


def log():
    with open(all_cards()["T-1"]["path"], encoding="utf-8") as f:
        return f.read().split("## Log\n")[1]


messages.zulip_post = lambda conf, to, body: 900


@case("sent from the board: the card's log says so, and the session is told once")
def _():
    fresh()
    d = draft("Is PR 5 ready?")
    assert "Messages drafted" not in prompt(), "one that waits is no news"
    assert send(d)["state"] == "sent" and f"Zulip message sent to Ann Lee [{d}]" in log(), log()
    got = prompt()
    assert f"- {d}, Zulip message to Ann Lee: sent 20" in got and "never ask the user to send one that went out" in got and "had changed" not in got, got
    assert "Messages drafted" not in prompt()


@case("the text the user had changed is told as it went out; a dropped one is told, and is no line in the log")
def _():
    fresh()
    d, e = draft("Is PR 5 ready?"), draft("The restore run needs your sign-off by Friday")
    send(d, "Is PR 5 ready for the freeze?")
    messages.msg_end(e, True)
    got = prompt()
    assert 'went out as: "Is PR 5 ready for the freeze?"' in got and f"- {e}, Zulip message to Ann Lee: the user dropped it" in got and "not sent" in got, got
    assert e not in log()


@case("a session that starts or was compacted is told again, with what still waits")
def _():
    fresh()
    d = draft("Is PR 5 ready?")
    send(d)
    prompt()
    e = draft("The restore run needs your sign-off by Friday")
    for source in ("compact", "resume", "startup"):
        got = hook("SessionStart", source=source)
        assert f"- {d}, Zulip message to Ann Lee: sent 20" in got and f"- {e}, Zulip message to Ann Lee: still waits for the user to send it" in got, got
    assert "Messages drafted" not in prompt()
    # A session bound from the board starts with its next prompt.
    with open(core.STATE, encoding="utf-8") as f:
        st = json.load(f)
    st["s-2"] = {"task": "T-1", "announced": False}
    with open(core.STATE, "w", encoding="utf-8") as f:
        json.dump(st, f)
    got = prompt("s-2")
    assert "still waits" in got and "sent 20" in got and got.count("Messages drafted on T-1") == 1, got
    assert "Messages drafted" not in prompt("s-2")


@case("typed in Zulip itself, word for word: it was sent, and the conversation is answered")
def _():
    for drop in (False, True):
        fresh()
        d = draft("Is PR 5 ready?")
        if drop:
            messages.msg_end(d, True)
        mid = says(ME, "Is PR 5 ready?\n")
        got = state(d)
        assert got["state"] == "sent" and got["mid"] == mid and d in log(), got
        c = messages.msg_state()["convs"]["dm:7"]
        assert messages.msg_handled(c), c
        assert "sent 20" in prompt()
        says(ME, "Is PR 5 ready?")
        assert log().count(d) == 1, "said twice, logged once"


@case("typed in Zulip in other words: the draft stays, and the session is told to look")
def _():
    fresh()
    says(ME, "Before the draft")
    time.sleep(1.1)
    d = draft("Is PR 5 ready?")
    messages._msg_fetch()
    assert "wrote" not in state(d) and "Messages drafted" not in prompt()
    says(ME, "ping, how is 5 doing?")
    assert state(d)["state"] == "draft" and d not in log()
    got = prompt()
    assert "the user wrote to them on Zulip themselves" in got and "Read that before" in got, got
    assert "Messages drafted" not in prompt()
    says(ANN, "fine"), says(ME, "and the restore?")
    assert "themselves" in prompt(), "another one is news again"
    time.sleep(1.1)
    draft("Is PR 5 ready to merge now?")
    assert "wrote" not in messages.msg_state()["drafts"][-1], "a new version was written knowing of it"


@case("typed before HQ knew whom the draft was for (a first name, someone new): it counts all the same")
def _():
    for to in ("Ann", "Ann Lee"):
        fresh()
        with messages.msg_edit() as st:
            st["convs"].clear()
        d = draft("Is PR 5 ready?", to)
        e = draft("The restore run needs your sign-off by Friday", to)
        assert not state(d).get("key")
        SAID.append({"id": 150, "sender_id": ME, "sender_full_name": "x", "content": "ping about the restore", "timestamp": int(time.time())})
        SAID.append({"id": 151, "sender_id": ME, "sender_full_name": "x", "content": "Is PR 5 ready?", "timestamp": int(time.time())})
        messages._msg_fetch()       # both typed before the first fetch that looks the name up
        assert state(d)["state"] == "sent" and log().count(d) == 1 and state(e)["state"] == "draft" and state(e)["wrote"][0] == 150, state(e)


@case("of two drafts with the same words the open one was sent; one dropped long ago is left as it is")
def _():
    fresh()
    d = draft("Thanks!")
    messages.msg_end(d, True)
    messages.take_drafts("```draft\nto: Ann Lee\nvia: Zulip\n\nThanks!\n```", "T-2", "s-9")
    e = messages.msg_state()["drafts"][-1]["id"]
    assert e != d
    says(ME, "Thanks!")
    assert (state(d)["state"], state(e)["state"]) == ("dropped", "sent")
    fresh()
    d = draft("Thanks!")
    messages.msg_end(d, True)
    says(ME, "Thanks!", time.time() + 2 * messages.MSG_DROP_SENT)
    assert state(d)["state"] == "dropped"


@case("a message whose answer from Zulip was lost: logged when a fetch finds it")
def _():
    fresh()
    d = draft("Is PR 5 ready?")
    real = messages.zulip_post

    def lost(*_):
        raise messages.Unsure("cut off")
    messages.zulip_post = lost
    try:
        assert send(d)["err"]["kind"] == "unsure" and d not in log()
    finally:
        messages.zulip_post = real
    says(ME, "Is PR 5 ready?")
    assert state(d)["state"] == "sent" and log().count(d) == 1

    def refused(*_):
        raise FeedError("no", 400)
    messages.zulip_post = refused
    try:
        e = draft("The restore run needs your sign-off by Friday")
        assert send(e)["state"] == "draft" and e not in log()
    finally:
        messages.zulip_post = real


@case("one that may have gone out, or is going out, is not said to wait")
def _():
    fresh()
    d = draft("Is PR 5 ready?")
    for more, want in (({"err": {"kind": "unsure"}}, "MAY have gone out"), ({"state": "sending", "sending": messages.now_iso()}, "is going out right now")):
        with messages.msg_edit() as st:
            messages.msg_draft(st, d).update(more)
        got = hook("SessionStart", source="compact")
        assert want in got and "still waits for the user to send" not in got, got


@case("a send that took so long that a fetch found it first is logged once, and stays sent when its answer was lost")
def _():
    real = messages.zulip_post
    for lost in (False, True):
        fresh()
        d = draft("Is PR 5 ready?")

        def slow(*_):
            with messages.msg_edit() as st:
                messages.msg_draft(st, d)["sending"] = "2026-01-01T00:00:00+00:00"
            mid = says(ME, "Is PR 5 ready?")
            if lost:
                raise messages.Unsure("cut off")
            return mid
        messages.zulip_post = slow
        try:
            assert send(d)["state"] == "sent" and state(d)["state"] == "sent" and log().count(d) == 1, (state(d), log())
        finally:
            messages.zulip_post = real


@case("the log line leaves the card's time alone, and a log that can't be written is no failed send")
def _():
    fresh()
    d, e = draft("Is PR 5 ready?"), draft("The restore run needs your sign-off by Friday")
    p = all_cards()["T-1"]["path"]
    os.utime(p, (1000, 1000))
    send(d)
    assert d in log() and os.path.getmtime(p) == 1000
    real, drafttold._log_sent = drafttold._log_sent, lambda d: 1 / 0
    try:
        with contextlib.redirect_stderr(io.StringIO()) as err:
            assert send(e)["state"] == "sent"
        assert "couldn't say so" in err.getvalue()
    finally:
        drafttold._log_sent = real


@case("a start with little room says it in fewer words, or leaves it to the next prompt")
def _():
    fresh()
    now = messages.now_iso()
    with messages.msg_edit() as st:
        st["drafts"] = [{"id": f"D-{n}", "n": n, "task": "T-1", "state": "sent", "at": now, "ended": now, "name": "Ann Lee", "body": "y" * 3000, "first": "x", "link": "https://j/" + "z" * 80}
                        for n in range(1, 9)]
    meta = parse_card(all_cards()["T-1"]["path"])
    texts = drafttold.drafts_start("T-1")[0]
    assert len(texts) == 3 and [len(t) for t in texts] == sorted((len(t) for t in texts), reverse=True), texts
    bare, real = len(protocol.start_context(meta, "", [], [])), protocol.START_CONTEXT_CHARS
    try:
        for i, t in enumerate(texts):
            protocol.START_CONTEXT_CHARS = bare + 2 + len(t)
            text = protocol.start_context(meta, "", [], [], drafts=texts)
            assert t in text and len(text) == protocol.START_CONTEXT_CHARS, (i, len(text))
            got = hook("SessionStart", source="compact")
            assert t in got and ("D-8," in prompt()) is (i == 2), i
    finally:
        protocol.START_CONTEXT_CHARS = real
    protocol.START_CONTEXT_CHARS = 100
    try:
        assert "8 sent" in hook("SessionStart", source="compact")
    finally:
        protocol.START_CONTEXT_CHARS = real
    assert "D-8," in prompt() and "Messages drafted" not in prompt()


@case("hq continue: the drafts go along with the session")
def _():
    fresh()
    d, e = draft("Is PR 5 ready?"), draft("The restore run needs your sign-off by Friday")
    send(d)
    with contextlib.redirect_stdout(io.StringIO()):
        new = continuation.continue_task(all_cards()["T-1"]["path"])["to"]
    assert {x["task"] for x in messages.msg_state()["drafts"]} == {new}
    got = prompt()
    assert f"Messages drafted on {new}" in got and f"- {e}, Zulip message to Ann Lee: still waits" in got, got
    send(e)
    assert f"- {e}, Zulip message to Ann Lee: sent" in prompt()
    with open(all_cards()[new]["path"], encoding="utf-8") as f:
        assert e in f.read()


@case("Jira comments, pages, emails and reviews: each by its name, with its link; the project's language in the log")
def _():
    fresh()
    base = {"task": "T-1", "state": "sent", "ended": "2026-01-02T03:04:05+08:00", "body": "x", "first": "x", "by": "session"}
    ds = [dict(base, id="D-1", ch="jira", name="AB-1", link="https://j/1"), dict(base, id="D-2", ch="confluence", name="Plan"),
          dict(base, id="D-3", ch="email", name="ann@example.com"), dict(base, id="D-4", ch="github", name="o/r#1", link="https://g/1"),
          dict(base, id="D-5", task="T-2", name="Bob"), dict(base, id="D-6", state="sending", name="Bob")]
    with messages.msg_edit() as st:
        real_ended = messages.now_iso()
        st["drafts"] = [dict(d, n=i, at=real_ended, ended=real_ended) for i, d in enumerate(ds)]
    for d in ds:
        drafttold.draft_logged(d)
    assert "commented on Jira (AB-1) [D-1] https://j/1" in log() and "commented on Confluence (Plan)" in log() and "email sent to ann@example.com" in log()
    assert "D-4" not in log() and "D-6" not in log()
    got = prompt()
    for want in ("Jira comment on AB-1: sent", "https://j/1", "Confluence comment on Plan", "email to ann@example.com", "GitHub review on o/r#1"):
        assert want in got, (want, got)
    assert "D-5" not in got and "D-6" not in got
    drafttold.draft_logged(dict(ds[0], task="T-99"))     # a card that is gone


@case("many are cut to the newest, and a broken state file costs the prompt nothing")
def _():
    fresh()
    now = messages.now_iso()
    with messages.msg_edit() as st:
        st["drafts"] = [{"id": f"D-{n}", "n": n, "task": "T-1", "state": "sent", "at": now, "ended": now, "name": "Ann Lee", "body": "y" * 3000, "first": "x"} for n in range(1, 21)]
    got = drafttold.drafts_start("T-1")[0][0]
    assert "- … 12 older" in got and "D-20," in got and "D-12," not in got and len(got) < 3500, len(got)
    p = os.path.join(messages.msg_dir(), "state.json")
    for bad in ("", "[]", '{"drafts": 3}', '{"drafts": [1, {"task": "T-1"}]}'):
        with open(p, "w", encoding="utf-8") as f:
            f.write(bad)
        assert "Messages drafted" not in prompt()


FIRST = "Hi Ann, I looked at the new head of PR 12. Both points from my last review are fixed and the run looks good. One thing still blocks it: a partial load has to count as a failure. Thanks!"
NEXT = FIRST.replace("Thanks!", "Details are in my review. Thanks!")


@case("a version of what the user sent while the session was writing isn't put before them; told of it, one is")
def _():
    def state(did):
        return next(d for d in messages.msg_state()["drafts"] if d["id"] == did)
    fresh()
    a = draft(FIRST)
    messages.msg_queue(a, None)                                 # counting down when the turn ends
    b = draft(NEXT)
    assert b != a and state(b)["state"] == "dropped" and state(b)["again"] == a, state(b)
    view = messages.msg_view(messages.msg_state())
    assert [d["id"] for d in view["drafts"]] == [a] and [d["again"] for d in view["dropped"]] == [a]
    messages.msg_unqueue(a)                                     # taken back: both are there again
    assert state(b)["state"] == "draft" and not state(b)["again"]
    # Sent, then written again before the session's next prompt; the user can still have it.
    fresh()
    a = draft(FIRST)
    send(a, FIRST + " Bye")
    b = draft(NEXT)
    assert state(b)["again"] == a
    said = prompt()
    assert f"{b}, Zulip message to Ann Lee: not sent, and not waiting" in said and f"already sent {a}" in said, said
    messages.msg_end(b, False)
    assert state(b)["state"] == "draft" and "still waits" not in prompt()
    # Told that it went out, a session that writes one more means it; so does one that says something else.
    fresh()
    send(draft(FIRST))
    prompt()
    assert state(draft(NEXT))["state"] == "draft"
    fresh()
    send(draft(FIRST))
    assert state(draft("Hi Ann, could you also look at the nightly job? It is red since Monday."))["state"] == "draft"
    # A send that failed: the newer one waits too.
    fresh()
    a = draft(FIRST)
    messages.msg_queue(a, None)
    b = draft(NEXT)
    with messages.msg_edit() as st:
        messages.msg_draft(st, a)["send_at"] = time.time() - 60
    with messages.msg_edit():
        pass
    assert [state(x)["state"] for x in (a, b)] == ["draft", "draft"]
    # …until the first goes out after all; one the user has changed since stays.
    send(a)
    assert (state(b)["state"], state(b)["again"]) == ("dropped", a)
    # Sent before this turn began: the session means it, told of the sending or not.
    fresh()
    a = draft(FIRST)
    send(a)
    with messages.msg_edit() as st:
        messages.msg_draft(st, a)["ended"] = "2026-01-02T03:04:05+08:00"
    assert state(draft(NEXT))["state"] == "draft"
    # The line after the turn doesn't count it among those to send.
    fresh()
    a = draft(FIRST)
    messages.msg_queue(a, None)
    said = hook("Stop", last_assistant_message=f"Done.\n\n```draft\nto: Ann Lee\nvia: Zulip\n\n{NEXT}\n```")
    assert "1 draft put aside" in said and "draft to send" not in said, said


@case("a version that says something new waits, however like the one that went out it is")
def _():
    same, new = [], []
    for old, now, put in (
            (FIRST, NEXT, same), (FIRST, FIRST + " Bye", same), (NEXT, FIRST, same),
            ("You may merge the release branch now, Ann, all the checks are green.", "You may not merge the release branch now, Ann, all the checks are green.", new),
            ("The build passed and it is safe to merge today, all checks are green.", "The build failed and it is safe to merge today, all checks are green.", new),
            ("Hi Ann, could you review PR 12?", "Hi Ann, could you review PR 12 and PR 13?", new),
            ("Hi Ann, please run it on 3 machines tonight and tell me.", "Hi Ann, please run it on 5 machines tonight and tell me.", new),
            ("Ann，发布分支今天可以合并，检查都过了。", "Ann，发布分支今天不可以合并，检查都过了。", new),
            ("Ann，发布分支今天可以合并，检查都过了，麻烦你看一下。", "Ann，发布分支今天可以合并，检查都过了，麻烦你看一下，谢谢。", same),
            (FIRST, FIRST + " One more thing came up today: the nightly job is red again since Monday morning, please look.", new)):
        fresh()
        a = draft(old)
        messages.msg_queue(a, None)
        b = draft(now)
        put.append((now, state(b)["state"]))
    assert {s for _, s in same} == {"dropped"} and {s for _, s in new} == {"draft"}, (same, new)
    # An email to one more person is another email.
    fresh()
    mail = lambda more="": messages.take_drafts(f"```draft\nto: ann@example.com\nvia: Email\nsubject: Load\n{more}\n{FIRST}\n```", "T-1", "s-1")
    mail()
    a = messages.msg_state()["drafts"][-1]["id"]
    messages.msg_mail(a, "opened")
    messages.msg_mail(a, "mailed")
    mail("cc: dana@example.com\n")
    assert messages.msg_state()["drafts"][-1]["state"] == "draft"
    # One opened in Gmail from here can be taken back as well.
    messages.msg_end(a, False)
    assert state(a)["state"] == "draft" and f"[{a}]" not in open(os.path.join(ROOT, "tasks", "T-1-x", "TASK.md"), encoding="utf-8").read()


@case("already sent, and more: a newer answer stays open, the version put aside comes back, the same words later are others")
def _():
    fresh()
    says(ANN, "any news?")
    a = draft("Done, it is merged.")
    late = says(ANN, "wait, please revert!")
    messages.msg_mail(a, "mailed")
    assert (messages.msg_state()["convs"]["dm:7"].get("done") or 0) < late
    fresh()
    a = draft(FIRST)
    messages.msg_mail(a, "mailed")
    b = draft(NEXT)
    assert state(b)["again"] == a
    messages.msg_end(a, False)
    assert [state(x)["state"] for x in (a, b)] == ["draft", "draft"]
    # Typed on Zulip around then: that is the one. The same words two hours on are not.
    for ago, mine in ((0, True), (-7200, False)):
        fresh()
        says(ANN, "any news?")
        a = draft("Thanks!")
        messages.msg_mail(a, "mailed")
        got = says(ME, "Thanks!", time.time() - ago)
        assert (state(a).get("mid") == got) is mine
        assert messages.msg_view(messages.msg_state())["convs"] == []


@case("already sent: said by the user, logged as theirs, told, and taken back")
def _():
    log = lambda: open(os.path.join(ROOT, "tasks", "T-1-x", "TASK.md"), encoding="utf-8").read()
    fresh()
    says(ANN, "any news?")
    for via, to, word in (("Zulip", "Ann Lee", "Zulip message sent to Ann Lee"), ("Slack", "Ann Lee", "Slack message sent to Ann Lee"), ("Jira", "AB-7", "commented on Jira (AB-7)")):
        with messages.msg_edit() as st:
            if via == "Jira":
                messages.draft_add(st, "Done.", "session", name=to, asked=to, first="Done.", task="T-1", session="s-1", ch="jira")
            did = st["drafts"][-1]["id"] if via == "Jira" else None
        did = did or draft("Done.", to, via)
        before, answered = log(), messages.msg_state()["convs"]["dm:7"].get("done") or 0
        got = messages.msg_mail(did, "mailed")
        assert got["state"] == "sent" and got["hand"] and f"{word} (by you, not from the board) [{did}]" in log(), log()
        if via == "Zulip":
            assert messages.msg_view(messages.msg_state())["convs"] == []       # answered
        assert "the user says they sent it themselves" in prompt()
        messages.msg_end(did, False)
        assert log() == before and messages.msg_draft(messages.msg_state(), did)["state"] == "draft"
        assert (messages.msg_state()["convs"]["dm:7"].get("done") or 0) == answered
        assert f"{did}, " in (said := prompt()) and "still waits for the user" in said, said
        messages.msg_mail(did, "mailed")
    # One sent from the board can't be taken back, and HQ sends nothing to a channel it doesn't know.
    did = draft("One more thing.", "Ann Lee")
    send(did)
    other = draft("Hello there.", "#general", "Slack")
    for f in (lambda: messages.msg_end(did, False), lambda: messages.msg_queue(other)):
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                f()
        except SystemExit:
            continue
        raise AssertionError("not refused")
    row = next(d for d in messages.msg_view(messages.msg_state())["drafts"] if d["id"] == other)
    assert (row["ch"], row["via"], row["name"]) == ("other", "Slack", "#general")
    messages.take_drafts("```draft\nto: https://github.com/o/r/issues/3\nvia: GitHub\n\nSame here.\n```", "T-1", "s-1")
    assert (messages.msg_state()["drafts"][-1]["ch"], messages.msg_state()["drafts"][-1]["via"]) == ("other", "GitHub")


@case("the rules name the check, and hq messages lists what was sent")
def _():
    fresh()
    d = draft("Is PR 5 ready?")
    send(d)
    assert "`hq messages list`" in protocol.protocol(parse_card(all_cards()["T-1"]["path"]))
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        messages.msg_print(messages.msg_view(messages.msg_state()))
    assert f"{d}  → Ann Lee [sent 20" in out.getvalue() and "T-1]" in out.getvalue(), out.getvalue()
    assert load_state()["s-1"]["task"] == "T-1"


for name, f in CASES:
    try:
        f()
    except BaseException:
        print(f"  FAIL - drafts: {name}", flush=True)
        raise
    print(f"  ok - drafts: {name}", flush=True)
