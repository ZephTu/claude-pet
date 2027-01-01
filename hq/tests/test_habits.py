"""Merging from the board (merge.py), what the user wants from now on (wishes.py), links in an email draft
(draftlinks.py) and whose move a card's next step is (house.py), with GitHub faked. Run by test_hq.sh, which gives it an
HQ of its own ($HQ_ROOT, $HOME): test_habits.py <the folder with hqlib>."""
import contextlib
import datetime as dt
import io
import json
import os
import shutil
import sys

sys.path.insert(0, sys.argv[1])
from hqlib import core, draftlinks, hooks, house, merge, wishes  # noqa: E402
from hqlib.cards import parse_card  # noqa: E402
from hqlib.comments import Unsure  # noqa: E402
from hqlib.feeds import FeedError  # noqa: E402
from hqlib.projects import load_project, prefs_text  # noqa: E402
from hqlib.sessions import load_state  # noqa: E402
from hqlib.together import all_cards  # noqa: E402

ROOT = os.environ["HQ_ROOT"]
CASES, PRS, CALLS = [], {}, []
URL = "https://github.com/o/r/pull/"
os.environ.pop("CLAUDECODE", None), os.environ.pop("CLAUDE_CODE_SESSION_ID", None)


def case(name):
    return lambda f: CASES.append((name, f)) or f


def card(n=1, todos=(), head="", status="active", log=""):
    d = os.path.join(ROOT, "tasks", f"T-{n}-x")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "TASK.md"), "w", encoding="utf-8") as f:
        f.write(f"---\nid: T-{n}\ntitle: Alpha {n}\nstatus: {status}\nupdated: 2026-01-01\n{head}---\n## Todo\n"
                + "".join(f"- [ ] {t}\n" for t in todos) + f"\n## Log\n{log}")
    return os.path.join(d, "TASK.md")


def refs(*ns):
    return "refs: " + json.dumps([URL + str(n) for n in ns]) + "\n"


def pr(n, checks="SUCCESS", **more):
    PRS[n] = dict({"title": f"PR {n}", "state": "OPEN", "isDraft": False, "headRefOid": f"sha{n}", "baseRefName": "main", "mergeable": "MERGEABLE",
                   "mergeStateStatus": "CLEAN", "reviewDecision": None, "changedFiles": 2, "additions": 5, "deletions": 1,
                   "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": checks} if checks else None}}]}}, **more)
    return PRS[n]


REPO = {"viewerPermission": "ADMIN", "viewerDefaultMergeMethod": "SQUASH", "defaultBranchRef": {"name": "main"}}


def gh(args, data=None, partial=False):
    import re
    CALLS.append((args, data))
    if "graphql" in args:
        return {"data": {a: dict(REPO, pullRequest=PRS.get(int(n))) for a, n in re.findall(r"(p\d+):repository.*?pullRequest\(number:(\d+)\)", args[-1])}}
    n = int(re.search(r"pulls/(\d+)/merge", " ".join(args))[1])
    if isinstance(PRS[n].get("fails"), Exception):
        raise PRS[n]["fails"]
    PRS[n]["state"] = "MERGED"
    return {"merged": True, "sha": "abc"}


merge._gh = gh


def fresh():
    for d in ("tasks", "secretary", "projects"):
        shutil.rmtree(os.path.join(ROOT, d), ignore_errors=True)
    os.makedirs(os.path.join(ROOT, "secretary"))
    os.makedirs(os.path.dirname(core.STATE), exist_ok=True)
    with open(core.STATE, "w", encoding="utf-8") as f:
        json.dump({"s-1": {"task": "T-1", "announced": True}}, f)
    PRS.clear(), CALLS.clear()


def dies(f, *a):
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        try:
            f(*a)
        except SystemExit as e:
            return str(e.code) + err.getvalue()
    raise AssertionError("it went through")


def hook(event, sid="s-1", **more):
    old, out = sys.stdin, io.StringIO()
    sys.stdin = io.StringIO(json.dumps(dict({"session_id": sid, "hook_event_name": event}, **more)))
    try:
        with contextlib.redirect_stdout(out):
            hooks.hook_main()
    finally:
        sys.stdin = old
    return json.loads(out.getvalue() or "{}").get("hookSpecificOutput") or {}


# ---- hq merge
@case("merge: the PRs a todo asks to merge, not those it waits for, asks others for or says are merged")
def _():
    card(1, [], refs(7, 8, 9))
    m, no = parse_card(os.path.join(ROOT, "tasks", "T-1-x", "TASK.md")), {"jira": "", "jenkins": ""}
    for text, want in (("review 并合并 PR #7", [7]), ("合并 PR 7、8（都已批准）", [7, 8]), ("Review and merge PR #7, then reinstall", [7]),
                       ("CI 通过后合并 PR #7", [7]), ("PR #7 的 CI 通过后合并", [7]), ("PR #7 合并后，把消息发给 Ann", []), ("once PR #7 merges, tell Ann", []),
                       ("once PR #7 merges, merge #8", [8]), ("确认 PR #7 已合并", []), ("合并后从 main 安装", []), ("review PR #7", []),
                       (f"看完并合并 {URL}9", [9]), ("合并 #7 后告诉 Claude 从 main 安装", [7]),
                       ("看一下 PR #7，没问题就合并", [7]), ("review PR #7, then merge it", [7]), ("把 PR #7 合并了", [7]), ("Squash and merge PR #7 and #8", [7, 8]), (f"review 并合并 [PR #7]({URL}7)（12 个文件）", [7]),
                       ("请 review 并合并 PR #7", [7]), ("合入 PR #7", [7]), ("land PR #7", [7]), ("审查合并 PR #7", [7]), ("合并 PR #7（修复，CI 已过）和 #8（等 CI）", [7, 8]), ("review + merge r#7", [7]), ("merge o/r#7", [7]), ("review 并合并 PR #7（#8 合并后由我先更新到最新的 main）", [7]), ("验收后合并 PR：#7", [7]), ("PR #7 没有冲突就合并", [7]),
                       # Not to be merged, not by you, only waited for, or about a merge: no button.
                       *((x, []) for x in ("不要合并 PR #7，等 Ann 回来", "do not merge PR #7", "Don't merge PR #7 until Ann signs off", "review PR #7，先别合并", "暂不合并 PR #7", "PR #7 不用合并",
                                           "Close PR #7, don't merge", "PR #7 未合并，问作者", "Ask Ann to merge PR #7", "请 Ann 合并 PR #7", "请 Ann review 并合并 PR #7", "approve PR #7 so Ann can merge it",
                                           "Review PR #7; Claude will merge it", "等 PR #7 合并", "wait for PR #7 to merge", "PR #7 merge 后安装", "PR #7 land 之后装", "Resolve the merge conflict in PR #7",
                                           "解决 PR #7 的合并冲突", "回滚 PR #7 的合并", "Revert the merge of PR #7", "决定要不要合并 PR #7", "decide whether to merge PR #7", "等 Claude 合并 PR #7", "PR #7 可以合并吗？",
                                           "merge main into PR #7", "关掉 PR #7，然后合并")),
                       ("merge PR #8 and close PR #7", [8]), ("关掉 PR #7，合并 PR #8", [8]), ("合并 PR #7 前先看 PR #8", [7])):
        got = [int(x["url"].rsplit("/", 1)[1]) for x in merge.merge_links(text, m, no, {})]
        assert got == want, (text, got)


@case("merge: why one can't go in now")
def _():
    for why, p in (("", pr(1)), ("", pr(1, checks=None)), ("draft", pr(1, isDraft=True)), ("conflict", pr(1, mergeable="CONFLICTING")), ("failed", pr(1, "FAILURE")),
                   ("running", pr(1, "PENDING")), ("changes", pr(1, reviewDecision="CHANGES_REQUESTED")), ("review", pr(1, reviewDecision="REVIEW_REQUIRED", mergeStateStatus="BLOCKED")),
                   ("behind", pr(1, mergeStateStatus="BEHIND")), ("blocked", pr(1, mergeStateStatus="BLOCKED")), ("checking", pr(1, mergeable="UNKNOWN", mergeStateStatus="UNKNOWN"))):
        assert merge.verdict(dict(p, repo=REPO)) == why, why
    assert merge.verdict(dict(pr(1), repo=dict(REPO, viewerPermission="READ"))) == "rights"


@case("merge: the board's list: open ones, ready first, once for two cards, not a closed card's or somebody else's")
def _():
    card(1, ["@me 合并 PR #7", "@me 合并 PR #8", "@Ann 合并 PR #9"], refs(7, 8, 9))
    card(2, ["@me merge PR #8"], refs(8))
    card(3, ["@me merge PR #10"], refs(10), status="done")
    card(4, ["@me 合并 PR #11 <!--t:2026-01-01T10:00:00 later:2026-01-02-->", "@me 合并 PR #12 <!--t:2026-01-01T10:00:00 later:2999-01-02-->"], refs(11, 12))
    pr(7, "PENDING"), pr(8, baseRefName="other"), pr(9), pr(10), pr(12)
    out = merge.merge_list()
    assert "PR o/r#11" in out["error"] and "#12" not in out["error"], "put off to a day that has come; one GitHub doesn't show leaves the others"
    assert [(r["url"][-1], r["why"], [x[0] for x in r["tasks"]], r["aside"]) for r in out["prs"]] == [("8", "", ["T-1", "T-2"], True), ("7", "running", ["T-1"], False)], out
    PRS[8]["state"] = "MERGED"
    assert [r["url"][-1] for r in merge.merge_list()["prs"]] == ["7"]


@case("merge: one click through: the commit shown, the repository's way, a line on the card")
def _():
    p = card(1, ["@me 合并 PR #7"], refs(7))
    pr(7)
    out = merge.merge_do(URL + "7", "sha7", "main")
    assert (out["base"], out["how"], CALLS[-1][1]) == ("main", "squash", {"sha": "sha7", "merge_method": "squash"}), (out, CALLS[-1])
    assert "merged into main by the user on the board" in open(p, encoding="utf-8").read()
    assert "already" in dies(merge.merge_do, URL + "7", "sha7", "main")


@case("merge: refused for a session, a PR no todo asks for, a new commit, and what GitHub won't take")
def _():
    card(1, ["@me 合并 PR #7"], refs(7, 8))
    pr(7), pr(8)
    puts = lambda: [c for c in CALLS if "PUT" in c[0]]
    os.environ["CLAUDECODE"] = "1"
    try:
        assert "session" in dies(merge.merge_do, URL + "7", "sha7", "main")
    finally:
        del os.environ["CLAUDECODE"]
    assert "no open @me todo" in dies(merge.merge_do, URL + "8", "sha8", "main")
    assert "new commits" in dies(merge.merge_do, URL + "7", "sha6", "main") and "new commits" in dies(merge.merge_do, URL + "7", "", "main")
    assert "goes into main now, not 4.2" in dies(merge.merge_do, URL + "7", "sha7", "4.2") and "another look" in dies(merge.merge_do, URL + "7", "sha7", "")
    pr(7, "FAILURE")
    assert "CI failed" in dies(merge.merge_do, URL + "7", "sha7", "main") and not puts()
    pr(7, fails=FeedError("Head branch was modified", code=409))
    assert "Head branch was modified" in dies(merge.merge_do, URL + "7", "sha7", "main")


@case("gh: a GraphQL answer with only some of what was asked for counts where that will do")
def _():
    from hqlib import ghreview
    run, which = ghreview.subprocess.run, ghreview.shutil.which
    ghreview.shutil.which = lambda _: "gh"
    try:
        for out, ok in (('{"data": {"p0": {"a": 1}, "p1": null}, "errors": [{"message": "no p1"}]}', True), ('{"data": {"p0": null}, "errors": [{"message": "no p0"}]}', False)):
            ghreview.subprocess.run = lambda *a, **k: ghreview.subprocess.CompletedProcess(a, 1, out, "gh: no p")
            for partial in (True, False):
                try:
                    got = bool(ghreview._gh(["api"], partial=partial))
                except FeedError:
                    got = False
                assert got == (ok and partial), (out, partial)
    finally:
        ghreview.subprocess.run, ghreview.shutil.which = run, which


@case("merge: no answer from GitHub: it is asked whether the PR went in")
def _():
    card(1, ["@me 合并 PR #7"], refs(7))
    pr(7, fails=Unsure("no answer"))
    assert "didn't say whether" in dies(merge.merge_do, URL + "7", "sha7", "main")
    ask = merge._ask
    merge._ask = lambda urls: (lambda d: (PRS[7].update(state="MERGED"), d)[1])(ask(urls))
    try:
        assert merge.merge_do(URL + "7", "sha7", "main")["base"] == "main"
    finally:
        merge._ask = ask


# ---- hq prefs
def profile(body="- short answers\n", head="Preferences"):
    with open(wishes.profile_path(), "w", encoding="utf-8") as f:
        f.write(f"## Role\nQA\n\n## {head}\n<!-- what the\nsecretary learned -->\n{body}\n## Routine\n- mornings\n")


@case("prefs: what says 'from now on', and what only sounds like it")
def _():
    for t in ("以后都用中文回复我", "我希望所有的 PR 和 Jira 单都是超链接。", "先修这个。从现在开始，每次都先跑测试", "From now on, link every ticket", "Please always use tabs here", "记住，PR 由我来合并", "PR 描述以后都用英文", "凡是发邮件请先给我看", "每次改完请跑一遍测试", "In the future, please link tickets", "我希望每个 PR 都带截图"):
        assert wishes.standing_wish(t), t
    for t in ("等你研究以后再统一发邮件", "每次打开都要等很久", "the test always fails on CI", "以后都这样吗？", "never mind", "[HQ board] 以后都用中文", "/task 以后都用中文",
              "<task-notification>from now on x</task-notification>", "以后跑新的性能测试要和基线比", "以后都用中文" + "。" * 1500, "", "每次请求 API 都返回 500", "凡是请求失败的都要重试", "重启以后都正常了", "升级以后所有测试都挂了", "升级以后，以后都好了", "希望所有测试通过",
              "希望所有测试都能通过", "The build passes locally but always fails on CI", "It is flaky, always fails at night", "The job starts and never finishes", "This might break in the future", "I want all tests to pass"):
        assert not wishes.standing_wish(t), t
    assert wishes.standing_wish("先修这个。以后都用中文回复。然后继续") == "以后都用中文回复。"


@case("prefs: a prompt is offered once, and kept only when the user says so; the next prompt tells the session")
def _():
    card(1, head="project: web\n")
    profile()
    hook("UserPromptSubmit", prompt="hi")
    for _ in range(2):
        hook("UserPromptSubmit", prompt="先修这个。以后都用中文回复我。")
    w, = wishes.wishes_view()
    assert (w["id"], w["text"], w["task"]) == ("P-1", "以后都用中文回复我。", "T-1") and "中文" not in prefs_text({}), w
    wishes.wish_do("keep", "P-1", "- 回复用中文 <!-- x\n")
    assert prefs_text({}).endswith("- short answers\n- 回复用中文 x") and not wishes.wishes_view(), prefs_text({})
    assert "## Routine\n- mornings" in open(wishes.profile_path(), encoding="utf-8").read()
    assert "回复用中文" in hook("UserPromptSubmit", prompt="go")["additionalContext"]
    wishes.wish_do("undo", "P-1")
    assert "中文" not in prefs_text({}) and [w["id"] for w in wishes.wishes_view()] == ["P-1"]
    wishes.wish_do("once", "P-1")
    hook("UserPromptSubmit", prompt="以后都用中文回复我")
    assert not wishes.wishes_view(), "asked and turned down"


@case("prefs: into the project's brief; a new section; a full one says so; a session can't")
def _():
    from hqlib.projects import project_file
    card(1, head="project: web\n")
    os.makedirs(os.path.join(ROOT, "projects", "web"))
    with open(os.path.join(ROOT, "projects", "web", "PROJECT.md"), "w", encoding="utf-8") as f:
        f.write("---\nname: web\n---\n## Goal\nShip\n\n## Brief\n- use make\n\n## Log\n")
    with open(wishes.profile_path(), "w", encoding="utf-8") as f:
        f.write("## 角色\nQA\n")
    for i, t in enumerate(("以后都先跑测试再提交", "from now on, link every ticket", "凡是发邮件请先给我看")):
        hook("UserPromptSubmit", prompt=t)
    wishes.wish_do("project", "P-1")
    assert load_project("web")["brief"] == "- use make\n- 以后都先跑测试再提交" and "## Log" in open(project_file("web"), encoding="utf-8").read()
    wishes.wish_do("undo", "P-1")
    assert load_project("web")["brief"] == "- use make"
    full = open(project_file("web"), encoding="utf-8").read()
    with open(project_file("web"), "w", encoding="utf-8") as f:
        f.write(full.replace("- use make", "- " + "x" * 1990))
    assert "is full" in dies(wishes.wish_do, "project", "P-1") and "P-1" in [w["id"] for w in wishes.wishes_view()], "no session would see it"
    wishes.wish_do("keep", "P-2")
    assert open(wishes.profile_path(), encoding="utf-8").read().endswith("## 偏好\n- from now on, link every ticket\n")
    profile("- " + "x" * 1490 + "\n")
    assert "are full" in dies(wishes.wish_do, "keep", "P-3") and "P-3" in [w["id"] for w in wishes.wishes_view()], "still offered"
    os.environ["CLAUDECODE"] = "1"
    try:
        assert "session can't" in dies(wishes.wish_do, "keep", "P-3")
    finally:
        del os.environ["CLAUDECODE"]


@case("prefs: with no profile to keep it in, nothing is offered")
def _():
    card(1)
    hook("UserPromptSubmit", prompt="以后都用中文回复我")
    assert not wishes.wishes_view() and not os.path.exists(wishes.wishes_path())


# ---- links in an email draft
@case("email drafts: names without a link, by kind; not one linked elsewhere in it, nor a standard")
def _():
    for body, html, want in (
            ("<p>See QA-123 and PR 456, build 789; <a href='https://x/browse/QA-9'>QA-9</a>, QA-9 again, SHA-256, 4.2.8, UTF-8, T-12</p>", True, ["QA-123", "PR 456", "build 789"]),
            ("See QA-1234 https://x/browse/QA-1234 and #3344", False, ["#3344"]),
            ("<p>PRs #12, #13 and 14; Jenkins #32405; https://g.com/o/r/pull/13 &#8217; #1</p>", True, ["PR 12", "PR 14", "build 32405"]),
            ("<style>a{color:#123456}</style><p style='color:#1234'>Hi</p>", True, []), ("构建 #1024 跑完了，QA-77 已关", False, ["build 1024", "QA-77"])):
        assert draftlinks.bare_names(body, html) == want, (body, draftlinks.bare_names(body, html))


@case("email drafts: held back once for each name, then let through; other tools and unbound sessions never")
def _():
    card(1)
    tool = "mcp__claude_ai_Gmail__create_draft"
    ask = lambda body, name=tool, **k: hook("PreToolUse", tool_name=name, tool_input={"htmlBody": body}, **k)
    out = ask("<p>QA-123</p>")
    assert out["permissionDecision"] == "deny" and "QA-123" in out["permissionDecisionReason"], out
    assert not ask("<p>QA-123</p>") and ask("<p>QA-123, QA-124</p>")["permissionDecisionReason"].count("QA-12") == 2, "QA-124 is new (and the example names one)"
    assert not ask("<p>QA-500</p>", name="Bash") and not ask("<p>QA-500</p>", sid="nobody")
    assert not ask("<p><a href='https://x/browse/QA-500'>QA-500</a></p>") and load_state()["s-1"]["bare_told"] == ["QA-123", "QA-124"]
    long = " ".join(f"QA-{n}" for n in range(1000, 1250))
    assert ask(long) and not ask(long) and ask(long + " QA-77") and not ask(long + " QA-77"), "more names than are kept: still once"


# ---- a card's next step, and one with nothing left
@case("next: whose move it is")
def _():
    for text, status, want in (("等你审阅报告", "waiting-on-me", "me"), ("the user picks one", "active", "me"), ("等作者处理意见", "blocked", "wait"), ("Waiting for CI", "active", "wait"),
                               ("PR #7 合并后，从 main 安装", "active", "wait"), ("写测试", "active", "claude"), ("写测试", "blocked", "wait"), ("等级页面改样式", "active", "claude"), ("", "active", ""), ("无", "active", "")):
        assert house.next_owner({"next": text, "status": status}) == want, (text, house.next_owner({"next": text, "status": status}))


@case("ready to close: without a PR too, once it is quiet for a day, was worked on, and says no next step")
def _():
    now = dt.datetime.now().astimezone()
    def events(age, **k):
        fresh()
        p = card(1, **k)
        at = (now - dt.timedelta(hours=age)).timestamp()
        os.utime(p, (at, at))
        house.house_run(now=now)
        return [e for e in house.house_events(all_cards()) if e["kind"] == "wrap"]
    worked = 'sessions: ["abc"]\n'
    e, = events(30, head=worked)
    assert e["prs"] == [] and "quiet for a day" in house.house_text(e) and "一天没有动静，卡上没有待办" in house.house_text(e, "zh"), house.house_text(e)
    assert not events(5, head=worked), "written today"
    assert not events(30), "nobody worked on it"
    assert not events(30, head=worked + "next: write the docs\n") and not events(30, head=worked, todos=["@claude x"]) and not events(30, head=worked, status="done")


@case("whose move: a card's next step is the user's, something's or Claude's")
def _():
    on = lambda nxt, status="active": house.next_owner({"next": nxt, "status": status})
    assert on("等用户合并 PR #7") == "me" and on("wait for infra's token") == "wait" and on("等 PR #7 合并") == "wait" and on("等级表重算") == "claude", "words"
    assert on("rerun the tests") == "claude" and on("rerun the tests", "blocked") == "wait" and on("") == on("无") == on("none") == "", "status, nothing"


bad = 0
for name, f in CASES:
    fresh()
    try:
        f()
        print(f"  ok - {name}")
    except Exception as e:  # noqa: BLE001
        import traceback
        bad += 1
        traceback.print_exc()
        print(f"  FAIL - {name}: {e}")
sys.exit(1 if bad else 0)
