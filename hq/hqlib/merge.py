"""The PRs a todo asks the user to merge, whether each can go in now, and merging one: `hq merge`.

Merging is the user's: the board asks for two clicks, and a session is refused. GitHub decides last: the merge names
the commit the user was shown, so one pushed to in between is not merged."""
import json
import os
import re

from .autoclose import AUTOCLOSE_GH_PR_RE, autoclose_links, AUTOCLOSE_PR_BARE
from .cards import append_log, card_paths, parse_card, put_off, waits_for
from .core import die, OPEN_STATUSES
from .feeds import FeedError, site_setting
from .comments import Unsure
from .ghreview import _gh

# A todo asks the user to merge a PR when that PR is what a merge verb of theirs is about: "merge #7", "review 并合并 PR #7、#8",
# "PR #7 的 CI 通过后合并", "review PR #7, then merge it". Nothing else gets a button, and neither does what can't be told: not "don't merge #7",
# "ask Ann to merge #7", "#7 合并后…", "resolve #7's merge conflict", "decide whether to merge #7".
_VERB = re.compile(r"(?<![A-Za-z])(?:merge|land)(?![A-Za-z])|(?<!已)(?<!已经)(?:合并|合入)(?!\s*(?:后|之后|以后|完|冲突))", re.I)
_NOT = re.compile(r"(?:不|别|未|没有?|勿|无需|禁止|暂缓|停止)(?:要|用|必|能|可|应|该|急着|着急|再|先|去|马上|直接|想)*\s*(?:合并|合入|(?:merge|land)(?![A-Za-z]))"
                  r"|(?<![A-Za-z])(?:not|don['’]?t|never|without|no|hold off|avoid|stop)\s+(?:[a-z]+\s+)?(?:merg(?:e|ing)|land(?:ing)?)(?![A-Za-z])"
                  r"|是否|要不要|该不该|能不能|可不可以|(?<![A-Za-z])whether(?![A-Za-z])|(?:[?？]|[吗呢])\s*$", re.I)
_CLAUSE = re.compile(r"[。；;！!？?\n，,:：()（）]")
# What may stand right before the verb in its clause: nothing, or words that leave it the user's to do.
_LEAD = re.compile(r"(?:^|(?<![A-Za-z])(?:and|then|please|now|just|finally|first|review|approve)|[&/+、\-]|并且?|后|再|就|然后|和|及|直接|手动|尽快|今天|今晚|明天|前|可以|审|审查|审阅|审核|[先请去来你我])\s*$", re.I)
# Somebody else is to, or it is only waited for.
_OTHERS = re.compile(r"(?:让|叫|找|催|提醒|通知|麻烦|由|请)\s*(?!review|approve|merge|land|看|审|确认|检查|先|你|把|尽快|合并|合入|直接|手动|$)\S|^\s*等(?!.*(?:后|再|就))"
                     r"|(?<![A-Za-z])(?:ask|tell|remind|wait|waiting|until|will|so|whether|if|decide|who|(?:have|get|let)\s+(?!an?\b|it\b|the\b))(?![A-Za-z])", re.I)
_URL = r"https?://github\.com/[\w.-]+/[\w.-]+/pull/[0-9]+[\w./#?=&%-]*"
_BARE = rf"(?:{_URL}|(?:[A-Za-z0-9_.-]+/)?[A-Za-z0-9_.-]*#[0-9]+)"
_PR = r"(?:(?:PRs?|pull requests?)\s*[:：]?\s*)?"
_ONE = rf"(?:\[[^\]\n]*\]\({_URL}\)|{_PR}(?:[（(]{_BARE}[）)]|{_BARE}))"
_NAMED = re.compile(_ONE, re.I)
# What the verb is about: the PRs right after it, a few words of theirs between ("merge the hub PR #7"). Not "PR #7 的冲突".
_OBJECT = re.compile(r"\s*(?:(?!(?:conflicts?|in|of|for|into|from|with|to|on|after|and|when|before|until|main|master)(?![A-Za-z]))[A-Za-z][A-Za-z0-9_./-]*\s+|的|这个|那个|这?两个|一下|[:：]|\s)*?"
                     rf"({_ONE}(?:(?:(?:\s*[（(][^（）()\n]{{0,80}}[）)])?\s*(?:[,，、/&+和与]|(?:and|or)(?![A-Za-z]))+\s*|\s+){_PR}{_BARE})*)(?!\s*(?:的|['’]s))", re.I)
_NO_OBJECT = re.compile(r"\s*(?:(?:it|them|both)(?![A-Za-z])|它们?|掉|了|\s)*(?:$|[。；;！!\n，,.)）])", re.I)
_OTHER_END = re.compile(r"关掉|关闭|回滚|撤掉|(?<![A-Za-z])(?:close|revert)(?![A-Za-z])", re.I)
_AFTER_WAIT = re.compile(r"(?:以后|之后|后|时|再|就)[，,]?|[，,]")
MERGE_MAX = 20
MERGE_FIELDS = """title state isDraft headRefOid baseRefName mergeable mergeStateStatus reviewDecision changedFiles additions deletions
 commits(last:1){nodes{commit{statusCheckRollup{state}}}}"""
METHODS = {"MERGE": "merge", "SQUASH": "squash", "REBASE": "rebase"}


def merge_links(text, meta, sites, remotes):
    """The PRs a todo asks the user to merge: [{kind, key, url, name}]."""
    text = AUTOCLOSE_PR_BARE.sub(lambda m: re.sub(r"(?<!#)\b([0-9]+)", r"#\1", m.group()), text)      # "PR 7、8": a person clicks, so read it
    if _NOT.search(re.sub(_URL, "", text)):
        return []
    first = waits_for({"text": text})
    if first and re.search(r"(?:合并|合入|merges?|merged|lands?|landed)$", first, re.I):
        text = (_AFTER_WAIT.split(text, maxsplit=1) + [""])[1]     # "once #7 merges, merge #8": #7 is not the user's
    out = []
    masked = _NAMED.sub(lambda m: "#" * len(m.group()), text)     # (a PR's link or a repository's name has no verbs)
    for v in _VERB.finditer(masked):
        lead = masked[max([m.end() for m in _CLAUSE.finditer(masked, 0, v.start())], default=0):v.start()]
        if _OTHERS.search(lead) or not (_LEAD.search(lead) or re.match(r"\s*把\s*[（(]?#", lead)):
            continue
        said = _OBJECT.match(text, v.end())
        if said:
            about = [text[v.start():said.end()]]
        elif _NO_OBJECT.match(text, v.end()) and not _OTHERS.search(text[:v.start()]) and not _OTHER_END.search(text[:v.start()]):
            about = ["合并 " + m.group() for m in _NAMED.finditer(text, 0, v.start())]
        else:
            continue
        # ("hub#7" is read as "hub PR #7", as the other todos are)
        about = [re.sub(r"(?<![\w./-])([A-Za-z0-9_.-]+)#([0-9]+)", r"\1 PR #\2", re.sub(r"(?<![\w./-])([\w.-]+/[\w.-]+)#([0-9]+)", r"https://github.com/\1/pull/\2", s)) for s in about]
        for x in (x for s in about for x in autoclose_links(s, meta, sites, remotes, after=True)):
            if x["kind"] == "pr" and x["key"] not in [y["key"] for y in out]:
                out.append(x)
    return out


def wanted():
    """{url: {"url", "name", "tasks": [[T-n, title, the todo]]}}: what open `@me` todos on open cards ask to merge."""
    sites, remotes, out = {k: site_setting(k) or "" for k in ("jira", "jenkins")}, {}, {}
    for p in card_paths():
        meta = parse_card(p)
        if meta.get("status") not in OPEN_STATUSES:
            continue
        for t in meta["todos"]:
            if t["state"] == "open" and t["owner"] == "me" and not put_off(t):
                for x in merge_links(t["text"], meta, sites, remotes):
                    row = out.setdefault(x["key"], {"url": x["url"], "name": x["name"], "tasks": []})
                    if meta["id"] not in [x[0] for x in row["tasks"]]:
                        row["tasks"].append([meta["id"], meta.get("title") or "", t["text"]])
    return dict(list(out.items())[:MERGE_MAX])


def _ask(urls):
    """{url: what GitHub says of the PR, with its repository's under "repo"}."""
    at = [(u, AUTOCLOSE_GH_PR_RE.match(u)) for u in urls]
    q = " ".join(f'p{i}:repository(owner:{json.dumps(m[1].split("/")[0])},name:{json.dumps(m[1].split("/")[1])})'
                 f'{{viewerPermission viewerDefaultMergeMethod defaultBranchRef{{name}} pullRequest(number:{m[2]}){{{MERGE_FIELDS}}}}}'
                 for i, (_, m) in enumerate(at) if m)
    if not q:
        return {}
    try:
        d = _gh(["api", "graphql", "-f", "query={" + q + "}"], partial=True)
    except Unsure as e:                 # a read: nothing was done
        raise FeedError(str(e))
    d = d.get("data") or {}
    return {u: dict(d[f"p{i}"]["pullRequest"], repo=d[f"p{i}"]) for i, (u, _) in enumerate(at) if (d.get(f"p{i}") or {}).get("pullRequest")}


def verdict(p):
    """Why a PR can't be merged now, or "" when it can: draft | conflict | failed | running | changes | review |
    behind | blocked | rights | checking."""
    nodes = ((p.get("commits") or {}).get("nodes") or [{}])
    checks = (((nodes[0] or {}).get("commit") or {}).get("statusCheckRollup") or {}).get("state")
    state = p.get("mergeStateStatus")
    if p.get("isDraft"):
        return "draft"
    if p.get("mergeable") == "CONFLICTING" or state == "DIRTY":
        return "conflict"
    if checks in ("FAILURE", "ERROR"):
        return "failed"
    if checks in ("PENDING", "EXPECTED"):
        return "running"
    if p.get("reviewDecision") == "CHANGES_REQUESTED":
        return "changes"
    if p.get("reviewDecision") == "REVIEW_REQUIRED":
        return "review"
    if (p.get("repo") or {}).get("viewerPermission") not in ("WRITE", "MAINTAIN", "ADMIN"):
        return "rights"
    if state == "BEHIND":
        return "behind"
    if state == "BLOCKED":
        return "blocked"
    if p.get("mergeable") != "MERGEABLE" or state == "UNKNOWN":
        return "checking"               # GitHub works it out when first asked: the next look knows
    return ""


def merge_row(w, p):
    nodes = ((p.get("commits") or {}).get("nodes") or [{}])
    repo = p.get("repo") or {}
    main = (repo.get("defaultBranchRef") or {}).get("name")
    return dict(w, title=p.get("title") or "", head=p.get("headRefOid") or "", base=p.get("baseRefName") or "", why=verdict(p),
                ci=bool((((nodes[0] or {}).get("commit") or {}).get("statusCheckRollup") or {}).get("state")),
                approved=p.get("reviewDecision") == "APPROVED", aside=bool(main and main != p.get("baseRefName")),
                files=p.get("changedFiles"), plus=p.get("additions"), minus=p.get("deletions"))


def merge_list():
    """{"prs": [...], "error"}: the open ones, those that can go in first. `error`: why GitHub couldn't be asked, or which it doesn't show."""
    want = wanted()
    if not want:
        return {"prs": [], "error": ""}
    try:
        said = _ask([w["url"] for w in want.values()])
    except FeedError as e:
        return {"prs": [], "error": str(e)}
    rows = [merge_row(w, said[w["url"]]) for w in want.values() if (said.get(w["url"]) or {}).get("state") == "OPEN"]
    gone = [w["name"] for w in want.values() if w["url"] not in said]
    return {"prs": sorted(rows, key=lambda r: bool(r["why"])), "error": f"no access to {', '.join(gone)}, or no such PR" if gone else ""}


WHY = {"draft": "it is a draft", "conflict": "it has conflicts", "failed": "CI failed", "running": "CI is still running",
       "changes": "changes were requested", "review": "it needs an approving review", "rights": "your GitHub login can't merge there",
       "behind": "its branch is behind", "blocked": "the repository's rules don't allow it yet", "checking": "GitHub is still checking it: try again in a moment"}


def merge_do(url, head, base):
    """Merges one, as the user. `head`, `base`: the commit they were shown, and the branch it goes into."""
    if os.environ.get("CLAUDECODE") or os.environ.get("CLAUDE_CODE_SESSION_ID"):
        die("a session doesn't merge: merging is the user's, on the board")
    m = AUTOCLOSE_GH_PR_RE.match(url or "") or die(f"not a pull request on github.com: {url}")
    row = next((w for w in wanted().values() if w["url"].lower() == url.lower()), None) or die(f"no open @me todo asks to merge {url}")
    try:
        p = _ask([url]).get(url) or die(f"GitHub doesn't show {url}")
    except FeedError as e:
        die(f"couldn't ask GitHub: {e}")
    if p.get("state") != "OPEN":
        die(f"{row['name']} is {str(p.get('state')).lower()} already")
    if not head or p.get("headRefOid") != head:
        die(f"{row['name']} has new commits since you looked: have another look")
    if not base or p.get("baseRefName") != base:
        die(f"{row['name']} goes into {p.get('baseRefName')} now, not {base or 'the branch you were shown'}: have another look")
    why = verdict(p)
    if why:
        die(f"{row['name']} can't be merged: {WHY[why]}")
    how = METHODS.get((p.get("repo") or {}).get("viewerDefaultMergeMethod"), "merge")
    try:
        d = _gh(["api", "-X", "PUT", f"repos/{m[1]}/pulls/{m[2]}/merge", "--input", "-"], {"sha": head, "merge_method": how})
        sha = d.get("sha") or ""
    except Unsure as e:
        sha = ""
        try:
            over = (_ask([url]).get(url) or {}).get("state") == "MERGED"
        except FeedError:
            over = False
        if not over:
            die(f"GitHub didn't say whether {row['name']} was merged ({e}): look at it there before trying again")
    except FeedError as e:
        die(f"GitHub didn't merge {row['name']}: {e}")
    for p_ in card_paths():
        if parse_card(p_)["id"] in [x[0] for x in row["tasks"]]:
            append_log(p_, f"{row['name']} merged into {p.get('baseRefName')} by the user on the board ({how})")
    return {"url": url, "name": row["name"], "base": p.get("baseRefName"), "sha": sha, "how": how}


def cmd_merge(args):
    if args.action == "do":
        out = merge_do(args.url, args.head, args.base)
        print(json.dumps(out, ensure_ascii=False) if args.json else f"merged {out['name']} into {out['base']}")
        return
    out = merge_list()
    if args.json:
        print(json.dumps(out, ensure_ascii=False))
    elif out["error"] and not out["prs"]:
        die(out["error"])
    else:
        for r in out["prs"]:
            print(f"{r['name']}  {r['title']}  → {r['base']}  {WHY[r['why']] if r['why'] else 'can be merged'}  ({', '.join(x[0] for x in r['tasks'])})")
        if not out["prs"]:
            print("nothing waits for you to merge it")
        if out["error"]:
            print(out["error"])
