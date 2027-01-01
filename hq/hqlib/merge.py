"""The PRs a todo asks the user to merge, whether each can go in now, and merging one: `hq merge`.

Merging is the user's: the board asks for two clicks, and a session is refused. GitHub decides last: the merge names
the commit the user was shown, so one pushed to in between is not merged."""
import json
import os
import re

from .autoclose import AUTOCLOSE_GH_PR_RE, autoclose_links, AUTOCLOSE_PR_BARE
from .cards import append_log, card_paths, parse_card, waits_for
from .core import die, OPEN_STATUSES
from .feeds import FeedError, site_setting
from .comments import Unsure
from .ghreview import _gh

# "merge #7", "合并 PR #7"; not what comes after one ("once it is merged", "#7 合并后", "确认 #7 已合并").
MERGE_RE = re.compile(r"(?<![A-Za-z])(?:merge|land)(?![A-Za-z])|(?<!已)(?<!已经)(?:合并|合入)(?!\s*(?:后|之后|以后|了|完))", re.I)
_AFTER_WAIT = re.compile(r"(?:以后|之后|后|时|再|就)[，,]?|[，,]")
MERGE_MAX = 20
MERGE_FIELDS = """title state isDraft headRefOid baseRefName mergeable mergeStateStatus reviewDecision changedFiles additions deletions
 commits(last:1){nodes{commit{statusCheckRollup{state}}}}"""
METHODS = {"MERGE": "merge", "SQUASH": "squash", "REBASE": "rebase"}


def merge_links(text, meta, sites, remotes):
    """The PRs a todo asks to merge: [{kind, key, url, name}]. Not one it only waits for ("PR #7 合并后，…")."""
    text = AUTOCLOSE_PR_BARE.sub(lambda m: re.sub(r"(?<!#)\b([0-9]+)", r"#\1", m.group()), text)      # "PR 7、8": a person clicks, so read it
    named = lambda s: [x for x in autoclose_links(s, meta, sites, remotes, after=True) if x["kind"] == "pr"] if MERGE_RE.search(s) else []
    first = waits_for({"text": text})
    if not first:
        return named(text)
    rest = (_AFTER_WAIT.split(text, maxsplit=1) + [""])[1]
    if named(rest) or re.search(r"(?:合并|合入|merges?|merged|lands?|landed)$", first, re.I):
        return named(rest)
    return named(text) if MERGE_RE.search(rest) else []     # "#7 的 CI 通过后合并": named before, merged after


def wanted():
    """{url: {"url", "name", "tasks": [[T-n, title]], "todo"}}: what open `@me` todos on open cards ask to merge."""
    sites, remotes, out = {k: site_setting(k) or "" for k in ("jira", "jenkins")}, {}, {}
    for p in card_paths():
        meta = parse_card(p)
        if meta.get("status") not in OPEN_STATUSES:
            continue
        for t in meta["todos"]:
            if t["state"] == "open" and t["owner"] == "me" and not t.get("later"):
                for x in merge_links(t["text"], meta, sites, remotes):
                    row = out.setdefault(x["key"], {"url": x["url"], "name": x["name"], "tasks": [], "todo": t["text"]})
                    if meta["id"] not in [i for i, _ in row["tasks"]]:
                        row["tasks"].append([meta["id"], meta.get("title") or ""])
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
        d = _gh(["api", "graphql", "-f", "query={" + q + "}"])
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
    """{"prs": [...], "error"}: the open ones, those that can go in first."""
    want = wanted()
    if not want:
        return {"prs": [], "error": ""}
    try:
        said = _ask([w["url"] for w in want.values()])
    except FeedError as e:
        return {"prs": [], "error": str(e)}
    rows = [merge_row(w, said[w["url"]]) for w in want.values() if (said.get(w["url"]) or {}).get("state") == "OPEN"]
    return {"prs": sorted(rows, key=lambda r: bool(r["why"])), "error": ""}


WHY = {"draft": "it is a draft", "conflict": "it has conflicts", "failed": "CI failed", "running": "CI is still running",
       "changes": "changes were requested", "review": "it needs an approving review", "rights": "your GitHub login can't merge there",
       "behind": "its branch is behind", "blocked": "the repository's rules don't allow it yet", "checking": "GitHub is still checking it: try again in a moment"}


def merge_do(url, head):
    """Merges one, as the user. `head`: the commit they were shown."""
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
        if parse_card(p_)["id"] in [i for i, _ in row["tasks"]]:
            append_log(p_, f"{row['name']} merged into {p.get('baseRefName')} by the user on the board ({how})")
    return {"url": url, "name": row["name"], "base": p.get("baseRefName"), "sha": sha, "how": how}


def cmd_merge(args):
    if args.action == "do":
        out = merge_do(args.url, args.head)
        print(json.dumps(out, ensure_ascii=False) if args.json else f"merged {out['name']} into {out['base']}")
        return
    out = merge_list()
    if args.json:
        print(json.dumps(out, ensure_ascii=False))
    elif out["error"]:
        die(out["error"])
    else:
        for r in out["prs"]:
            print(f"{r['name']}  {r['title']}  → {r['base']}  {WHY[r['why']] if r['why'] else 'can be merged'}  ({', '.join(i for i, _ in r['tasks'])})")
        if not out["prs"]:
            print("nothing waits for you to merge it")
