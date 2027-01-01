"""Autoclose: ticking todos whose PR merged, Jira issue is done or Jenkins build passed."""
import datetime as dt
from .compat import fcntl
import functools
import json
import os
import re
import shlex
import subprocess
import sys
import time

from .core import (
    atomic_write, card_lock, clip, die, hq_root, load_json, local_dt, LOCK_DIR, OPEN_STATUSES, read_text, SITE_SERVICES,
)
from .cards import _mark_todo, append_log, card_paths, card_todos, parse_card, todo_owner
from .refs import canonical_url, JENKINS_BUILD_RE, JIRA_BROWSE_RE, REF_URL_RE, URL_SPLIT_RE
from .history import history_path, read_history
from .asks import settle_status
from .update import _ascii_word, AUTOCLOSE_HASH_RE, AUTOCLOSE_KEY_RE, AUTOCLOSE_VERBS
from .feeds import feed_open, FeedError, jira_conf, jira_get, site_setting


def pr_states(urls, timeout=20, extra=""):
    """GitHub PRs' state through `gh` ({url: {...}}), looked up in parallel; {} without gh. A PR
    gh can't read is left out: the report says what it knows."""
    import shutil
    import subprocess
    from concurrent.futures import ThreadPoolExecutor
    gh = shutil.which("gh")
    if not gh or not urls:
        return {}

    def one(url):
        try:
            r = subprocess.run([gh, "pr", "view", url, "--json", "number,title,state,mergedAt,closedAt,isDraft" + extra],
                               capture_output=True, text=True, timeout=timeout)
            return url, json.loads(r.stdout) if r.returncode == 0 else None
        except (OSError, ValueError, subprocess.SubprocessError):
            return url, None
    with ThreadPoolExecutor(max_workers=8) as ex:
        return {u: d for u, d in ex.map(one, urls) if isinstance(d, dict)}


# ---------------------------------------------------------------- autoclose: todos settled outside
# An open todo on an open card that names a GitHub PR, a Jira issue or a Jenkins build is closed
# once what it names is finished: done when the PR merged, the issue reached a Done status, the
# build passed; dropped when the PR was closed unmerged. A todo naming several waits for all of
# them. A failed or aborted build leaves the todo alone: what to do about it is the user's call.
# Every close is a log line on the card saying why and how to reopen it; a todo the user reopened
# after a close is never closed again.
#
# A link counts only when the todo is about what finishing it means — merging or reviewing the PR,
# closing or fixing the issue, waiting for the build (AUTOCLOSE_VERBS) — and the todo has no step
# after it ("merge #101, then reinstall", "#101 合并后：重装"; AUTOCLOSE_AFTER): "comment the result on PR #9" or
# "delete the cluster of #9's runs" are not done because #9 merged.
#
# What a todo names: a GitHub PR link, or `#123`, each read on its own (read_hash): "release_test
# #32405 跑完后，合并 PR 3387" has a merge verb, and no PR 32405. It is a PR right next to "PR" or a
# merge verb ("PR #7", "#7 合并后"), or after the repository's name; else a Jenkins build of that
# number among the card's links (refs and HISTORY.md, where build links go), when the todo waits for
# builds and says nothing of merging or no PR among its refs has the number; else that PR of its
# refs; else a PR of the one repository its refs' PRs (or, with none, its workdirs' GitHub remotes)
# are in, unless it reads as a build's (build_like). A linked job's name right before it makes it a
# build whatever follows. Not every number in a todo can be read, so one is never ticked that has a
# number that is none of these or that it has no verb for, a PR without its # or a link ("PR 3387"), or a
# build's #n next to a merge verb: it may have work left that the links say nothing of.
# a Jira key (ABC-123) or browse link, on the Jira site; a build link on the Jenkins site.
# Sites: `hq site`. Credentials stay in the keychain: "hq-jira" (account: the Jira email),
# "hq-jenkins" (account: the Jenkins user name); PRs go through `gh`.
# The patterns for what a todo names (AUTOCLOSE_HASH_RE, AUTOCLOSE_KEY_RE) and AUTOCLOSE_VERBS are
# in update.py: catching a repeated @me todo reads todos the same way.
AUTOCLOSE_GH_PR_RE = re.compile(r"^https://github\.com/([^/]+/[^/]+)/pull/([0-9]+)$", re.I)
AUTOCLOSE_REMOTE_RE = re.compile(r"github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?/?$", re.I)
_pr_word = _ascii_word("PRs?|pull requests?|merg(?:e[sd]?|ing)|review|approve|land") + "|合并|合入|审阅|审核|审查|评审"
_hash_sep = r"(?:[,，、/&+和与]|and|or)"
AUTOCLOSE_PR_BEFORE = re.compile(rf"(?:{_pr_word})\s*[:：]?\s*((?:#[0-9]+\s*(?:{_hash_sep}\s*)?)*)$", re.I)
AUTOCLOSE_PR_AFTER = re.compile(rf"^\s*((?:{_hash_sep}\s*#[0-9]+\s*)*)(?:(?:is|are|was|gets?|to|be|been|can|has|都|已经?|被|可以|能|待|需要?)\s*)*(?:{_pr_word})", re.I)
AUTOCLOSE_PR_BARE = re.compile(rf"(?<![A-Za-z])PRs?\s*[:：]?\s*([0-9]+(?:\s*{_hash_sep}\s*[0-9]+)*)", re.I)
# The word right before "#n": a build's when it is a job a card links to a build of ("release_test
# (#5"), or says so itself ("Jenkins #5", "nightly-build #5", "构建号：#5").
AUTOCLOSE_JOB_BEFORE = re.compile(r"(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)\s*[:：(（]?\s*$")
AUTOCLOSE_BUILD_BEFORE = re.compile(r"(?:(?<![A-Za-z])(?:jenkins|builds?|jobs?)|构建号?)\s*[:：]?\s*$", re.I)
AUTOCLOSE_KEEP_DAYS = 90        # how long a close is remembered once its todo is gone or closed
AUTOCLOSE_CLOSED_GRACE = 3600   # seconds a PR must have been closed unmerged before its todo is dropped
                                # (closing and reopening a PR to rerun CI is common)
JENKINS_FAILED = ("FAILURE", "ABORTED", "UNSTABLE", "NOT_BUILT")
# A step after the one that finishes: "then", "after …", "and <something else>", 然后 / 之后 / 再 /
# 并<something else> / "…后：" / "…后安装" (not 后续, 后端, 最后), a ";". (A comma followed by words without a link counts too: see
# autoclose_has_after.) Missing one closes a todo with work left, so this errs towards leaving it.
_same_step = "merge|review|approve|land|close|resolve|fix|verify"
AUTOCLOSE_AFTER = re.compile(
    _ascii_word(rf"then|after(?:wards)?|and(?!\s+(?:{_same_step}))") +
    r"|然后|之后|以后|随后|再|后[：:，,]|(?<![今最前背稍售])后\s*(?![续端台面果天来])[^\s。.…]|(?<!合)并(?!合并|合入|关闭|关掉|解决|修复|验证|跟进)|[;；]", re.I)
AUTOCLOSE_LINK_MARK = " \x00link\x00 "


def autoclose_path():
    return os.path.join(hq_root(), "secretary", "autoclose.json")


def autoclose_closed():
    """The todos HQ has ticked: {"T-1 <todo text>": {"at", "state", "why"}}."""
    st = load_json(autoclose_path(), {})
    c = st.get("closed") if isinstance(st, dict) else None
    return {k: v for k, v in c.items() if isinstance(v, dict)} if isinstance(c, dict) else {}


def save_autoclose(closed, **rest):
    """Writes autoclose.json: `closed` over what it holds by now, since `hq watch` ticks todos while
    a run of `hq autoclose` is looking things up, and the other way round."""
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "autoclose-state.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            st = load_json(autoclose_path(), {})
            st = st if isinstance(st, dict) else {}
            keep = (dt.datetime.now() - dt.timedelta(days=AUTOCLOSE_KEEP_DAYS)).isoformat(timespec="seconds")
            both = {k: v for k, v in dict(autoclose_closed(), **closed).items() if str(v.get("at", "")) >= keep}
            atomic_write(autoclose_path(), json.dumps(dict(st, **rest, closed=both), ensure_ascii=False, indent=1) + "\n")
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def waits_for_open_task(text):
    """Whether the todo waits for a task still open, or is one `hq split` left to check its result."""
    from .together import all_cards, task_result, todo_waits_on
    waits = todo_waits_on({"text": text})
    if not waits:
        return False
    cards = all_cards()
    return ", check: " in text or any(task_result(on, cards)["outcome"] == "open" for on in waits)


def autoclose_has_after(text):
    """Whether the todo has a step after the one a link finishes (see AUTOCLOSE_AFTER). A part
    after a comma that names nothing is one ("合并 #7，重装"); one that names something is a list
    ("watch #12, #13")."""
    t = REF_URL_RE.sub(AUTOCLOSE_LINK_MARK, text)
    if AUTOCLOSE_AFTER.search(t) or waits_for_open_task(text):
        return True
    named = lambda part: "\x00link\x00" in part or AUTOCLOSE_HASH_RE.search(part) or AUTOCLOSE_KEY_RE.search(part)
    return any(p.strip(" .。…)）") and not named(p) for p in re.split(r"[，,]", t)[1:])


def on_site(url, site):
    """Whether a canonical URL is on this site — scheme too: credentials never go over http when the
    site is https."""
    return bool(site) and url.lower().startswith(site.lower() + "/")


def autoclose_repos(meta, remotes, jenkins_site):
    """The card's PRs and Jenkins builds ({number: [urls]}), and its repositories (refs' first, else
    workdirs')."""
    prs, builds, repos = {}, {}, []
    refs = meta.get("refs") if isinstance(meta.get("refs"), list) else []
    history = read_history(meta["path"])["Links"] if jenkins_site and os.path.isfile(history_path(meta["path"])) else []
    for r in refs + [x[2:] for x in history]:
        for u in REF_URL_RE.findall(str(r)):
            c = canonical_url(u)
            m = AUTOCLOSE_GH_PR_RE.match(c)
            if m and r in refs:
                prs.setdefault(int(m.group(2)), []).append(c)
                repos.append(m.group(1).lower())
            parts = URL_SPLIT_RE.match(c)
            if on_site(c, jenkins_site) and parts and JENKINS_BUILD_RE.match(parts.group(3)):
                builds.setdefault(int(c.rsplit("/", 1)[1]), []).append(c)
    if not repos:
        for w in (meta.get("workdirs") if isinstance(meta.get("workdirs"), list) else []):
            if w not in remotes:
                try:
                    r = subprocess.run(["git", "-C", os.path.expanduser(w), "remote", "get-url", "origin"],
                                       capture_output=True, text=True, timeout=10)
                    m = AUTOCLOSE_REMOTE_RE.search(r.stdout.strip()) if r.returncode == 0 else None
                    remotes[w] = m.group(1).lower() if m else None
                except (OSError, subprocess.SubprocessError):
                    remotes[w] = None
            if remotes[w]:
                repos.append(remotes[w])
    return ({n: sorted(set(u)) for n, u in prs.items()}, {n: sorted(set(u)) for n, u in builds.items()},
            sorted(set(repos)))


@functools.lru_cache(maxsize=None)
def linked_numbers(root):
    """({"owner/repo": the highest PR number any card links to}, {names of the Jenkins jobs they
    link to a build of}), lower case."""
    top, jobs = {}, set()
    for card in card_paths():
        for p in (card, history_path(card)):
            try:
                text = read_text(p, errors="replace")
            except FileNotFoundError:
                continue
            for repo, n in re.findall(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/([0-9]+)", text):
                top[repo.lower()] = max(top.get(repo.lower(), 0), int(n))
            jobs.update(j.lower() for j in re.findall(r"/job/([^/\s]+)/[0-9]+(?![\w-])", text))
    return top, jobs


def far_past(n, repo):
    """Whether #n is far past every PR of `repo` the cards link to (which may be old ones)."""
    top = linked_numbers(hq_root())[0].get(repo)
    return bool(top) and n > 3 * top + 5000


def after_job(before):
    """Whether the word right before a #n is the name of a job some card links to a build of."""
    m = AUTOCLOSE_JOB_BEFORE.search(before)
    return bool(m) and m.group(1).lower() in linked_numbers(hq_root())[1]


def read_hash(n, before, rest, prs, builds, repos, verb):
    """What #n is, between the text `before` it and the `rest`: ("pr" | "jenkins", url), or None.
    `verb`: the kinds the todo has a verb for."""
    build = ("jenkins", builds[n][0]) if len(builds.get(n, [])) == 1 else None
    repo = repos[0] if len(repos) == 1 else None
    b, a = AUTOCLOSE_PR_BEFORE.search(before), AUTOCLOSE_PR_AFTER.search(rest)
    beside = (b and not b.group(1) or a and not a.group(1) or
              repo and re.search(rf"(?<![\w.-]){re.escape(repo.split('/')[1])}\s*$", before, re.I))
    if not (b and not b.group(1)) and after_job(before) and not (repo and before.rstrip().lower().endswith(repo.split("/")[1])):
        return build
    if not beside and build:
        # In a list with a PR ("合并 #6，#32405 跑完") it is the build only if the todo waits for one.
        if verb["jenkins"] and not verb["pr"] or n not in prs and (verb["jenkins"] or not (b or a)):
            return build
    if n in prs:
        return ("pr", prs[n][0]) if len(prs[n]) == 1 else None
    if repo and (beside or not far_past(n, repo) and (b or a or not AUTOCLOSE_BUILD_BEFORE.search(before))):
        return "pr", f"https://github.com/{repo}/pull/{n}"
    return None


def autoclose_links(text, meta, sites, remotes, after=False):
    """What a todo's text names and waits on: [{"kind": pr|jira|jenkins, "key", "url", "name"}], in
    order — only the kinds the text has a verb for, and none when a step comes after (unless
    `after`: `hq watch` wants those too)."""
    out, seen = [], set()
    if not after and autoclose_has_after(text):
        return out
    bare = REF_URL_RE.sub(AUTOCLOSE_LINK_MARK, text)      # a mark: what is before a link is not beside a #n after it
    verb = {k: bool(r.search(bare)) for k, r in AUTOCLOSE_VERBS.items()}

    def add(kind, key, url, name):
        if key not in seen and verb[kind]:
            seen.add(key)
            out.append({"kind": kind, "key": key, "url": url, "name": name})
    for u in REF_URL_RE.findall(text):
        c = canonical_url(u)
        parts = URL_SPLIT_RE.match(c)
        if not parts:
            continue
        m = AUTOCLOSE_GH_PR_RE.match(c)
        j = JIRA_BROWSE_RE.match(parts.group(3))
        b = JENKINS_BUILD_RE.match(parts.group(3))
        if m:
            add("pr", c.lower(), c, f"PR {m.group(1)}#{m.group(2)}")
        elif j and on_site(c, sites["jira"]) and "?" not in c:
            key = c.rsplit("/", 1)[1]
            add("jira", key, c, key)
        elif b and on_site(c, sites["jenkins"]):
            add("jenkins", c, c, jenkins_name(parts.group(3)))
    hashes = list(AUTOCLOSE_HASH_RE.finditer(bare))
    if hashes:
        prs, builds, repos = autoclose_repos(meta, remotes, sites["jenkins"])
        for h in hashes:
            n = int(h.group(1))
            kind, url = read_hash(n, bare[:h.start()], bare[h.end():], prs, builds, repos, verb) or (None, None)
            if not after and (not kind or not verb[kind] or kind == "jenkins" and verb["pr"]):
                return []
            if kind == "jenkins":
                add(kind, url, url, jenkins_name(URL_SPLIT_RE.match(url).group(3)))
            elif kind:
                add(kind, url.lower(), url, f"PR {AUTOCLOSE_GH_PR_RE.match(url).group(1)}#{n}")
    kinds = {x["kind"] for x in out}
    read = {x["url"].rsplit("/", 1)[1] for x in out if x["kind"] == "pr"}
    if not after and any(n not in read for x in AUTOCLOSE_PR_BARE.findall(bare) for n in re.findall("[0-9]+", x)):
        return []
    if not after and verb["pr"] and "jenkins" in kinds and "pr" not in kinds:
        return []       # "merge it once <build link> finishes": the merge is work left
    if sites["jira"]:
        for key in AUTOCLOSE_KEY_RE.findall(bare):
            add("jira", key, f"{sites['jira']}/browse/{key}", key)
    return out


def jenkins_name(path):
    """"a/b #12" for /job/a/job/b/12."""
    jobs = JENKINS_BUILD_RE.match(path).group(1).split("/job/")[1:]
    last, num = jobs[-1].rsplit("/", 1)
    return f"{'/'.join(jobs[:-1] + [last])} #{num}"


def pr_checks(rollup):
    """A PR's checks in one word: failed | running | passed, None with none."""
    if not isinstance(rollup, list) or not rollup:
        return None
    said = [str(c.get("conclusion") or c.get("state") or "").upper() for c in rollup if isinstance(c, dict)]
    if any(s in ("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE") for s in said):
        return "failed"
    return "running" if any(s in ("", "PENDING", "EXPECTED") for s in said) else "passed"


def jenkins_conf():
    """site, user and API token: the site from site_setting("jenkins") (None: Jenkins isn't set
    up); the token from $HQ_JENKINS_TOKEN (with $HQ_JENKINS_USER) or the login keychain, service
    "hq-jenkins", whose account is the user name."""
    site = site_setting("jenkins")
    if not site:
        return None
    user = os.environ.get("HQ_JENKINS_USER") or ""
    token = os.environ.get("HQ_JENKINS_TOKEN") or ""
    if not token:
        args = ["security", "find-generic-password", "-s", "hq-jenkins"] + (["-a", user] if user else [])
        try:
            info = subprocess.run(args, capture_output=True, text=True, timeout=20)
            tok = subprocess.run(args + ["-w"], capture_output=True, text=True, timeout=20)
        except (OSError, subprocess.SubprocessError):
            info = tok = None
        if not tok or tok.returncode != 0 or not tok.stdout.strip():
            raise FeedError(f'no Jenkins API token in the keychain (service "hq-jenkins"): create one on your '
                            f'Jenkins user page ({site}/me/configure), copy it, then run '
                            'security add-generic-password -U -s hq-jenkins -a <your Jenkins user> -w "$(pbpaste)"')
        token = tok.stdout.strip()
        if not user:
            m = re.search(r'"acct"<blob>="([^"]*)"', info.stdout)
            user = m.group(1) if m else ""
    if not user:
        raise FeedError("no Jenkins user: put it in the keychain item's account, or set HQ_JENKINS_USER")
    return {"site": site, "user": user, "token": token}


def jenkins_get(conf, url):
    import urllib.error
    try:
        with feed_open(url, conf["user"], conf["token"], Accept="application/json") as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        hint = " (check the API token and the user)" if e.code in (401, 403) else ""
        raise FeedError(f"Jenkins: HTTP {e.code} {e.reason}{hint}", e.code)
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise FeedError(f"Jenkins: {getattr(e, 'reason', e)}")


def autoclose_lookup(links, errors, checks=False):
    """Each link's outcome: {key: {"outcome": done|drop|failed|open|none, "why", "final"}}.
    `final`: it won't change (a merged PR, a finished build), so it needn't be looked up again.
    Also "finished" and, for a build, "started" and "est" (seconds); `checks`: a PR's "checks".
    A source that can't be asked adds to `errors` and leaves its links out."""
    from concurrent.futures import ThreadPoolExecutor
    out = {}
    by = lambda k: [x for x in links if x["kind"] == k]
    prs = by("pr")
    if prs:
        import shutil
        if not shutil.which("gh"):
            errors.append("pr: gh is not installed")
        else:
            st = pr_states([x["url"] for x in prs], extra=",statusCheckRollup" if checks else "")
            if checks and len(st) < len(prs):       # a token that may not read checks fails the whole lookup
                st.update(pr_states([x["url"] for x in prs if x["url"] not in st]))
            if len(st) < len(prs):
                # One PR gh can't read is likely not a PR (#n of an issue); none read may be gh
                # itself (logged out, offline): ask it, so that shows as a failure, not as "waiting".
                try:
                    auth = subprocess.run(["gh", "auth", "status"], capture_output=True, text=True, timeout=20)
                    bad = auth.returncode != 0
                except (OSError, subprocess.SubprocessError):
                    bad = True
                if bad:
                    errors.append("pr: gh can't reach GitHub (see gh auth status)")
            for x in prs:
                s = st.get(x["url"])
                if not s:
                    continue            # gh couldn't read it: not a PR, or no access — ask again later
                state = s.get("state")
                closed_at = local_dt(s.get("closedAt")) if s.get("closedAt") else None
                closed_for = time.time() - closed_at.timestamp() if closed_at else 0
                out[x["key"]] = ({"outcome": "done", "why": f"{x['name']} merged", "final": True} if state == "MERGED" else
                                 # Not final: a closed PR may be reopened.
                                 {"outcome": "drop", "why": f"{x['name']} closed unmerged", "final": False}
                                 if state == "CLOSED" and closed_for >= AUTOCLOSE_CLOSED_GRACE else
                                 {"outcome": "open", "why": f"{x['name']} {'closed just now' if state == 'CLOSED' else 'open'}",
                                  "final": False})
                out[x["key"]].update({k: v for k, v in (("finished", s.get("mergedAt") or s.get("closedAt")),
                                                        ("checks", pr_checks(s.get("statusCheckRollup")))) if v})
    for kind, conf_fn, one in (("jira", jira_conf, autoclose_jira), ("jenkins", jenkins_conf, autoclose_jenkins)):
        xs = by(kind)
        if not xs:
            continue
        try:
            conf = conf_fn()
        except FeedError as e:
            errors.append(f"{kind}: {e}")
            continue
        if not conf:
            continue
        failed = []

        def run(x):
            try:
                return x["key"], one(conf, x)
            except FeedError as e:
                failed.append(str(e))
                return x["key"], None
        with ThreadPoolExecutor(max_workers=6) as ex:
            out.update({k: v for k, v in ex.map(run, xs) if v})
        if failed:
            errors.append(f"{kind}: {failed[0]}" + (f" (and {len(failed) - 1} more)" if len(failed) > 1 else ""))
    return out


def autoclose_jira(conf, x):
    try:
        d = jira_get(conf, f"issue/{x['key']}", fields="status")
    except FeedError as e:
        if e.code == 404:           # not an issue (UTF-8 reads like a key), or not one we may see:
            # asked again every run, since a wrong site or account says 404 too
            return {"outcome": "none", "why": f"{x['key']} not found", "final": False}
        raise
    st = (d.get("fields") or {}).get("status") or {}
    done = (st.get("statusCategory") or {}).get("key") == "done"
    return {"outcome": "done" if done else "open", "why": f"{x['key']} {st.get('name') or '?'}", "final": False}


def autoclose_jenkins(conf, x):
    try:
        d = jenkins_get(conf, x["url"] + "/api/json?tree=building,result,timestamp,duration,estimatedDuration")
    except FeedError as e:
        if e.code == 404:           # the build is gone (kept builds rotate out), or hidden from us
            return {"outcome": "none", "why": f"{x['name']} not found", "final": False}
        raise
    name = x["name"]        # "job #12": fullDisplayName can run to several lines
    iso = lambda ms: dt.datetime.fromtimestamp(ms / 1000).astimezone().isoformat(timespec="seconds")
    start, took, est = (d.get(k) if isinstance(d.get(k), (int, float)) else 0 for k in ("timestamp", "duration", "estimatedDuration"))
    more = {"started": iso(start)} if start else {}
    if est and est > 0:             # -1: no builds to go by
        more["est"] = int(est / 1000)
    if d.get("building") or not d.get("result"):
        return dict(more, outcome="open", why=f"{name} running", final=False)
    if start and took:
        more["finished"] = iso(start + took)
    if d["result"] == "SUCCESS":
        return dict(more, outcome="done", why=f"{name} passed", final=True)
    return dict(more, outcome="failed", why=f"{name} {d['result'].lower()}", final=d["result"] in JENKINS_FAILED,
                result_name=d["result"])


def autoclose_verdict(links, results):
    """A todo's fate from its links' outcomes: ("done"|"drop", why) or (None, why)."""
    rs = [results.get(x["key"]) for x in links]
    if any(r is None for r in rs):
        return None, "not looked up"        # its source failed, or gh couldn't read the PR
    known = [r for r in rs if r["outcome"] != "none"]
    if not known:
        return None, "; ".join(r["why"] for r in rs)
    why = "; ".join(r["why"] for r in known)
    if any(r["outcome"] in ("open", "failed") for r in known):
        return None, why
    return ("drop" if any(r["outcome"] == "drop" for r in known) else "done"), why


def autoclose_apply(meta, text, state, why):
    """Closes the open todo with this text; its number, or None when it is no longer open."""
    card = meta["path"]
    with card_lock(card):
        lines = open(card, encoding="utf-8").read().split("\n")
        pick = next((x for x in card_todos(lines) if x[3] == text and x[2].group(2) == " "), None)
        if not pick:
            return None
        via = "auto: " + re.sub(r"[()]", "", why)
        _mark_todo(card, lines, pick, state, via)
        # Its number now: the tick may have moved older closed todos off the card (the budget).
        mark = "x" if state == "done" else "-"
        now_lines = open(card, encoding="utf-8").read().split("\n")
        n = next((x[1] for x in card_todos(now_lines) if x[3] == text and x[2].group(2).lower() == mark), None)
        undo = (f"reopen it on the board or with hq todo {meta['id']} {n} open --text {shlex.quote(text)}" if n else
                "it went to HISTORY.md with the older closed todos; to reopen it, add it again")
        append_log(card, f"auto-{'closed' if state == 'done' else 'dropped'} todo #{n or pick[1]} ({why}): {text} — {undo}")
        n = n or pick[1]
    if todo_owner(pick[2].group(3)) == "me":
        settle_status(card, "auto")
    return n


def autoclose_run(dry=False, now=None):
    if dry:
        return _autoclose_run(True, now)
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "autoclose.lock"), "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            die("hq autoclose is already running")
        try:
            return _autoclose_run(False, now)
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def _autoclose_run(dry, now=None):
    now = now or dt.datetime.now()
    st = load_json(autoclose_path(), {})
    st = st if isinstance(st, dict) else {}
    closed = st.get("closed") if isinstance(st.get("closed"), dict) else {}
    from .house import house_log
    final = st.get("final") if isinstance(st.get("final"), dict) else {}
    sites = {s: site_setting(s) for s in SITE_SERVICES}
    remotes, todos, reopened = {}, [], []
    for p in card_paths():
        meta = parse_card(p)
        if meta.get("status") not in OPEN_STATUSES:
            continue
        for t in meta["todos"]:
            if t["state"] != "open":
                continue
            text = " ".join(t["text"].split())
            links = autoclose_links(t["text"], meta, sites, remotes)
            if not links:
                continue
            if f"{meta['id']} {text}" in closed:
                reopened.append({"task": meta["id"], "text": text})
                # Still open after the user reopened it: remembered as long as it stays so.
                closed[f"{meta['id']} {text}"]["at"] = now.isoformat(timespec="seconds")
                continue
            todos.append((meta, t, text, links))
    links = {x["key"]: x for _, _, _, ls in todos for x in ls}
    errors = []
    results = {k: final[k] for k in links if isinstance(final.get(k), dict)}
    results.update(autoclose_lookup([x for k, x in links.items() if k not in results], errors))
    out = {"todos": len(todos), "links": {k: sum(1 for x in links.values() if x["kind"] == k) for k in ("pr", "jira", "jenkins")},
           "closed": [], "waiting": [], "reopened": reopened, "errors": errors, "dry": dry}
    for meta, t, text, ls in todos:
        state, why = autoclose_verdict(ls, results)
        row = {"task": meta["id"], "todo": t["i"], "owner": t["owner"], "text": text, "why": why}
        if not state:
            out["waiting"].append(row)
            continue
        n = t["i"] if dry else autoclose_apply(meta, text, state, why)
        if n is not None:
            out["closed"].append(dict(row, todo=n, state=state))
            if not dry:
                closed[f"{meta['id']} {text}"] = {"at": now.isoformat(timespec="seconds"), "state": state, "why": why}
                house_log("tick", task=meta["id"], text=text, owner=t["owner"], state=state, why=why)
    if not dry:
        save_autoclose(closed, final={k: r for k, r in results.items() if r.get("final")},
                       last={"at": now.isoformat(timespec="seconds"), "todos": len(todos),
                             "closed": len(out["closed"]), "errors": errors})
    return out


def cmd_autoclose(args):
    r = autoclose_run(dry=args.dry_run)
    if args.json:
        print(json.dumps(r, ensure_ascii=False, indent=1))
    else:
        verb = {"done": "done", "drop": "dropped"}
        for c in r["closed"]:
            print(f"{c['task']} #{c['todo']} {'would be ' if r['dry'] else ''}{verb[c['state']]}: {clip(c['text'], 80)} ({c['why']})")
        if args.verbose or r["dry"]:
            for w in r["waiting"]:
                print(f"{w['task']} #{w['todo']} waits: {clip(w['text'], 80)} ({w['why']})")
            for x in r["reopened"]:
                print(f"{x['task']} reopened after a close, left alone: {clip(x['text'], 80)}")
        # The job shows the last line, e.g. "4 todos with links → closed 1 · jenkins: HTTP 401 …".
        drop = sum(1 for c in r["closed"] if c["state"] == "drop")
        line = f"{r['todos']} todos with links → closed {len(r['closed']) - drop}" + (f", dropped {drop}" if drop else "")
        print(" · ".join([line] + r["errors"]))
    if r["errors"]:
        sys.exit(1)
