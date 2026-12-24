"""`hq worktrees`: git worktrees left behind by finished work, and removing them when the user says so."""
import datetime as dt
from .compat import fcntl
import hashlib
import json
import os
import re
import subprocess
import time

from .core import atomic_write, die, HOME_DIR, hq_root, load_json, local_dt, LOCK_DIR, now_iso, OPEN_STATUSES
from .cards import card_paths, parse_card, secretary_task_id
from .projects import load_projects
from .trust import _real, repo_root
from .autoclose import AUTOCLOSE_REMOTE_RE

# Work done in a worktree per task leaves a folder behind each time, mostly build output. `scan` looks
# at every linked worktree of the repositories that cards and projects name, and sorts it:
#   ok    can go: its commits are merged, nothing uncommitted, its tasks are closed (or its branch's
#         PR merged), nothing runs in it, and what git ignores in it can be made again
#   look  the user should look first: a file found nowhere else, commits not merged (their branch
#         stays), or nothing that says what it was for
#   use   not to be removed: uncommitted changes, a rebase or bisect half done, an open PR or task, a
#         program running in it, commits on no branch
#   keep  locked (`git worktree lock`): the user said to keep it, or another program did
# Nothing is removed by itself. `remove` checks each folder again and never forces git; the branch
# stays, so `restore` can bring the folder back (without what git ignored in it).
#
# state/worktrees.json (this machine's, like the folders): {"root", "at", "repos", "items", "errors",
# "fine": {repository: [ignored paths that may go]}, "fined": {worktree: [those it was asked about for]},
# "removed": [{path, main, branch, head, at, kb}], "restored": [paths brought back]}.
# An item's "why" is what it was sorted by, as {"k": …} each: the board words them in its language.
WT_STATE = os.path.join(HOME_DIR, "state", "worktrees.json")
WT_REMOVED_DAYS = 30
WT_KEEP_REASON = "kept on the HQ board"
# What a build, a package manager or a tool writes and writes again. The last part of an ignored path as
# git names it (a folder ignored whole is one entry): in a tracked build/, an ignored .env is not one.
WT_REGEN_RE = re.compile(r"^(?:\.build|build|dist|target|DerivedData|node_modules|\.?venv|__pycache__|\.next|\.turbo|"
                         r"\.gradle|\.tox|\.cache|\.(?:ruff|pytest|mypy)_cache|coverage|htmlcov|\.coverage|\.DS_Store|"
                         r".+\.(?:pyc|pyo|o|class|app|egg-info))$")
WT_TASK_RE = re.compile(r"(?:^|[-_/])t-?(\d{2,})(?=[a-z]?(?:$|[-_/]))", re.I)
# In a worktree's own git folder while one of these is half done. Its status can read clean, with the
# work only in there (a rebase's autostash).
WT_MIDWAY = ("rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "sequencer")
# A session's own scratch folder: Claude Code's, cleared by the system.
WT_SCRATCH_RE = re.compile(r"^(?:/private)?/tmp/claude-")
WT_SAME_MAX = 5 * 1024 * 1024


def wt_git(where, *args, timeout=60):
    """(exit status, stdout, last line of stderr) of git in a folder, taking no optional lock: a
    session may be using git there."""
    env = {k: v for k, v in os.environ.items() if k not in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")}
    env.update(GIT_OPTIONAL_LOCKS="0", LC_ALL="C")
    try:
        r = subprocess.run(["git", "-C", where, *args], capture_output=True, text=True, encoding="utf-8",
                           errors="surrogateescape", timeout=timeout, env=env)
    except (OSError, subprocess.SubprocessError) as e:
        return 1, "", str(e)
    err = r.stderr.strip().splitlines()
    return r.returncode, r.stdout, err[-1] if err else ""


def wt_text(s):
    """Fit to print and save: a name that isn't valid UTF-8 keeps its other letters."""
    return s.encode("utf-8", "replace").decode("utf-8")


def load_worktrees():
    st = load_json(WT_STATE, {})
    st = st if isinstance(st, dict) and st.get("root") == hq_root() else {}
    for k, empty in (("items", []), ("removed", []), ("repos", []), ("errors", []), ("fine", {}), ("fined", {}), ("restored", [])):
        if not isinstance(st.get(k), type(empty)):
            st[k] = empty
    return st


class worktree_state:
    """The state file for one read-change-write, under its lock."""
    def __enter__(self):
        os.makedirs(LOCK_DIR, exist_ok=True)
        self.f = open(os.path.join(LOCK_DIR, "worktrees.lock"), "a")
        fcntl.flock(self.f, fcntl.LOCK_EX)
        self.st = load_worktrees()
        return self.st

    def __exit__(self, kind, *_):
        try:
            if kind is None:
                self.st["root"] = hq_root()
                atomic_write(WT_STATE, wt_text(json.dumps(self.st, ensure_ascii=False, indent=1)) + "\n")
        finally:
            fcntl.flock(self.f, fcntl.LOCK_UN)
            self.f.close()


# ---------------------------------------------------------------- what there is
def wt_cards():
    """[{id, status, dirs}] of every card but the secretary's."""
    sec, out = secretary_task_id(), []
    for p in card_paths():
        m = parse_card(p)
        if m.get("id") and m["id"] != sec:
            dirs = m.get("workdirs") if isinstance(m.get("workdirs"), list) else []
            out.append({"id": m["id"], "status": m.get("status"), "dirs": [_real(str(d)) for d in dirs]})
    return out


def wt_repos(cards, known=()):
    """The main checkouts (or bare repositories) of the folders cards and projects name."""
    dirs = {d for c in cards for d in c["dirs"]} | {_real(str(p)) for pr in load_projects() for p in pr.get("paths") or []}
    out = {repo_root(d) for d in dirs if os.path.isdir(d)} | set(known)
    return sorted(r for r in out if r and os.path.isdir(r))


def wt_list(main):
    """A repository's linked worktrees: [{path, head, branch, locked (a reason, or None), gone}]."""
    code, text, _ = wt_git(main, "worktree", "list", "--porcelain")
    out = []
    for block in text.split("\n\n") if code == 0 else []:
        w = dict((l.partition(" ")[0], l.partition(" ")[2]) for l in block.splitlines() if l)
        if w.get("worktree"):
            out.append({"path": os.path.normpath(w["worktree"]), "head": w.get("HEAD", ""), "locked": w.get("locked"),
                        "branch": re.sub(r"^refs/heads/", "", w.get("branch", "")), "gone": "prunable" in w})
    return out[1:]      # the first is the main checkout


def wt_main_ref(main):
    code, text, _ = wt_git(main, "symbolic-ref", "-q", "refs/remotes/origin/HEAD")
    for ref in ([text.strip()] if code == 0 else []) + ["refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"]:
        if wt_git(main, "rev-parse", "-q", "--verify", ref + "^{commit}")[0] == 0:
            return ref
    return None


def wt_prs(main):
    """(the user's PRs in a repository on GitHub, what went wrong). [] with no error: not on GitHub."""
    m = AUTOCLOSE_REMOTE_RE.search(wt_git(main, "remote", "get-url", "origin")[1].strip())
    if not m:
        return [], None
    try:
        r = subprocess.run(["gh", "pr", "list", "-R", m.group(1), "--state", "all", "--author", "@me", "--limit", "500",
                            "--json", "number,state,headRefName,headRefOid,url"], capture_output=True, text=True, timeout=60)
        if r.returncode == 0:
            return [{"n": p["number"], "state": p["state"], "branch": p["headRefName"], "head": p["headRefOid"], "url": p["url"]}
                    for p in json.loads(r.stdout)], None
        why = (r.stderr.strip().splitlines() or ["failed"])[-1]
    except FileNotFoundError:
        why = "gh is not installed (https://cli.github.com)"
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as e:
        why = str(e)
    return [], f"{m.group(1)}: {why}"


def wt_busy():
    """Where programs are running: their folders and their own files. None when that can't be told."""
    if os.name == "nt":
        return set()        # wt_remove asks Windows itself
    if os.path.isdir("/proc/self"):
        out = set()
        for pid in filter(str.isdigit, os.listdir("/proc")):
            for what in ("cwd", "exe"):
                try:
                    out.add(os.readlink(f"/proc/{pid}/{what}"))
                except OSError:
                    pass
        return out
    try:
        r = subprocess.run(["lsof", "-w", "-a", "-d", "cwd,txt", "-Fn"], capture_output=True, text=True, errors="surrogateescape", timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None
    # (It exits 1 when any one process can't be read; this process's own folder is always there.)
    return {l[1:] for l in r.stdout.splitlines() if l.startswith("n/")} or None


def wt_kb(path):
    try:
        r = subprocess.run(["du", "-sk", path], capture_output=True, text=True, errors="surrogateescape", timeout=120)
        return int(r.stdout.split()[0])
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass
    total = 0
    for top, _, names in os.walk(path):
        for n in names:
            try:
                total += os.lstat(os.path.join(top, n)).st_size
            except OSError:
                pass
    return total // 1024


def wt_inside(path, top):
    return path == top or path.startswith(top.rstrip(os.sep) + os.sep)


def wt_tasks(main, w, cards):
    """The cards a worktree is for: one that has it (or a folder in it) as a workdir, or whose number is
    in its folder's or its branch's name ("claude-pet-t194b") and that works in this repository."""
    real = _real(w["path"])
    named = {int(n) for s in (os.path.basename(w["path"]), w["branch"]) for n in WT_TASK_RE.findall(s)}
    out = []
    for c in cards:
        n = re.fullmatch(r"T-(\d+)", c["id"])
        if any(wt_inside(d, real) for d in c["dirs"]) or (
                n and int(n.group(1)) in named and any(wt_repo_of(d) == main for d in c["dirs"])):
            out.append({"id": c["id"], "status": c["status"]})
    return out


_wt_repo_of = {}


def wt_repo_of(d):
    if d not in _wt_repo_of:
        _wt_repo_of[d] = repo_root(d) if os.path.isdir(d) else None
    return _wt_repo_of[d]


# ---------------------------------------------------------------- sorting one
def wt_status(path):
    """(uncommitted paths, ignored paths) of a worktree, or None when git can't say."""
    # (Untracked files asked for: a git config can turn them off, for git's own check as well.)
    code, text, _ = wt_git(path, "status", "--porcelain", "-z", "--ignored", "--untracked-files=normal", timeout=120)
    if code:
        return None
    dirty, ignored, parts = [], [], iter(text.split("\0"))
    for e in parts:
        if e.startswith("!! "):
            ignored.append(e[3:])
        elif e:
            dirty.append(e[3:])
            if e[0] in "RC":
                next(parts, None)       # where it was renamed or copied from
    return dirty, ignored


def wt_hidden(path):
    """Tracked files git was told not to look at (skip-worktree, assume-unchanged) that are there: an edit
    in one shows in no status. None when git can't say."""
    code, text, _ = wt_git(path, "ls-files", "-v", "-z", timeout=120)
    if code:
        return None
    return [e[2:] for e in text.split("\0") if e and (e[0].islower() or e[0] == "S") and os.path.lexists(os.path.join(path, e[2:]))]


def wt_binary(p):
    """A compiled program (Mach-O, ELF, Windows): built from something, so built again."""
    try:
        with open(p, "rb") as f:
            head = f.read(64)
            if head[:2] == b"MZ" and len(head) == 64:
                f.seek(int.from_bytes(head[60:64], "little"))
                return f.read(4) == b"PE\0\0"
    except (OSError, ValueError):
        return False
    return head[:4] in (b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe", b"\x7fELF")


def wt_print_of(path, files):
    """How much is in these files and folders and when it last changed: what is added to one the user
    was shown makes it another."""
    n = size = newest = 0
    for rel in files:
        p = os.path.join(path, rel.rstrip("/"))
        walk = os.walk(p) if os.path.isdir(p) and not os.path.islink(p) else [(os.path.dirname(p), [], [os.path.basename(p)])]
        for top, dirs, names in walk:
            for name in names + dirs:
                try:
                    st = os.lstat(os.path.join(top, name))
                except OSError:
                    continue
                n, size, newest = n + 1, size + st.st_size, max(newest, st.st_mtime_ns)
    return [n, size, newest]


def wt_only_here(path, main, ignored, fine):
    """The ignored files and folders that are lost with the worktree: nothing makes them again, they
    aren't a link, and the main checkout has no identical copy."""
    import filecmp
    out = []
    for rel in ignored:
        p = os.path.join(path, rel.rstrip("/"))
        if rel in fine or os.path.islink(p) or WT_REGEN_RE.match(rel.rstrip("/").split("/")[-1]):
            continue
        twin = os.path.join(main, rel)
        if os.path.isfile(p) and wt_binary(p):
            continue
        try:
            if os.path.isfile(p) and os.path.isfile(twin) and not os.path.islink(twin) and not os.path.samefile(p, twin) \
                    and os.path.getsize(p) <= WT_SAME_MAX and filecmp.cmp(p, twin, shallow=False):
                continue
        except OSError:
            pass
        out.append(rel)
    return out


def wt_look(main, w, ctx, size=True):
    """One worktree, sorted (see the top of this file). ctx: {cards, busy, ref, prs, fine, all}."""
    path = w["path"]
    real = _real(path)
    it = {"path": path, "name": os.path.basename(path), "main": main, "repo": re.sub(r"\.git$", "", os.path.basename(main)),
          "branch": w["branch"], "head": w["head"], "tasks": wt_tasks(main, w, ctx["cards"]), "prs": [], "why": []}
    use, look = [], []
    contains = lambda tip: wt_git(main, "merge-base", "--is-ancestor", w["head"], tip)[0] == 0
    for p in ctx["prs"]:
        if (w["branch"] and p["branch"] == w["branch"]) or p["head"] == w["head"]:
            it["prs"].append(p)
    it["date"] = wt_git(main, "log", "-1", "--format=%cs", w["head"])[1].strip()
    # Against the default branch as last fetched; a PR's own head says it too when it was squashed.
    in_main = bool(ctx["ref"]) and contains(ctx["ref"])
    by_pr = [p for p in it["prs"] if p["state"] == "MERGED" and (p["head"] == w["head"] or contains(p["head"]))]
    if not in_main and not by_pr and not w["branch"]:
        by_pr = [p for p in ctx["prs"] if p["state"] == "MERGED" and contains(p["head"])][:1]
        it["prs"] += by_pr      # kept with it: the next look may not ask GitHub
    for t in it["tasks"]:
        if t["status"] in OPEN_STATUSES:
            use.append({"k": "task", "task": t["id"]})
    for p in it["prs"]:
        if p["state"] == "OPEN":
            use.append({"k": "pr", "n": p["n"], "url": p["url"]})
    seen, hidden, held = wt_status(path), wt_hidden(path), []
    own = wt_git(path, "rev-parse", "--absolute-git-dir")[1].strip()
    if os.path.islink(path):
        use.append({"k": "link"})       # git would empty what it points at
    if own and any(os.path.lexists(os.path.join(own, x)) for x in WT_MIDWAY):
        use.append({"k": "midway"})
    if own and os.path.isdir(os.path.join(own, "modules")):
        use.append({"k": "submodule"})  # git refuses to remove it
    if seen is None or hidden is None or not own or not w["head"]:
        use.append({"k": "broken"})
    else:
        dirty, ignored = seen
        if dirty:
            use.append({"k": "dirty", "n": len(dirty), "files": dirty[:3]})
        lost = wt_only_here(path, main, ignored, set(ctx["fine"]))
        if lost:
            look.append({"k": "files", "files": lost})
        if hidden:
            look.append({"k": "hidden", "files": hidden})
        held = lost + hidden
    if ctx["busy"] is None:
        look.append({"k": "busy?"})
    elif any(wt_inside(d, real) for d in ctx["busy"]):
        use.append({"k": "busy"})
    if wt_inside(_real(__file__), real) or wt_inside(_real(os.path.join(HOME_DIR, "hqlib")), real):
        use.append({"k": "hq"})         # hq itself runs from it (install.sh --link)
    if any(o != path and wt_inside(_real(o), real) for o in ctx["all"]):
        use.append({"k": "nested"})
    if not in_main and not w["branch"] and not wt_git(main, "for-each-ref", "--contains", w["head"], "--count=1")[1].strip():
        use.append({"k": "loose"})      # its commits are on no branch: they'd go with the folder
    elif not in_main and not by_pr:
        n = wt_git(main, "rev-list", "--count", w["head"], *(["--not", ctx["ref"]] if ctx["ref"] else []))[1].strip()
        look.append({"k": "unmerged", "n": int(n) if n.isdigit() else 0})
    elif not [p for p in by_pr if p["branch"] == w["branch"]] and not it["tasks"]:
        look.append({"k": "unknown"})   # merged, or never worked in: no PR of its branch, no card
    it["why"] = use or look
    it["g"] = "keep" if w["locked"] is not None else "use" if use else "look" if look else "ok"
    if it["g"] == "keep":
        it["why"], it["ours"], it["reason"] = [], w["locked"] == WT_KEEP_REASON, w["locked"]
    # What it was sorted by: `remove` compares it with what the user was shown.
    it["sig"] = hashlib.sha256(json.dumps([w["head"], w["branch"], it["g"], it["why"], wt_print_of(path, held)], sort_keys=True).encode("utf-8", "surrogateescape")).hexdigest()[:16]
    old = os.path.join(os.path.expanduser("~/.claude/projects"), re.sub(r"[^A-Za-z0-9]", "-", path))
    it["sessions"] = sum(n.endswith(".jsonl") for n in os.listdir(old)) if os.path.isdir(old) else 0
    if size:
        it["kb"] = wt_kb(path)
        for y in it["why"]:
            if y["k"] == "files":
                y["kb"] = sum(wt_kb(os.path.join(path, f)) for f in y["files"][:50])
    return it


def wt_shown(path):
    return os.path.isdir(path) and not WT_SCRATCH_RE.match(path)


def wt_scan(task=None, only=None):
    """Looks, and keeps what it saw. `task`: only that card's worktrees; `only`: these paths, with the
    PRs known from the last look (GitHub isn't asked)."""
    from concurrent.futures import ThreadPoolExecutor
    before, cards = load_worktrees(), wt_cards()
    known = {i["path"]: i for i in before["items"]}
    if only is not None:
        repos = sorted({known[p]["main"] for p in only if p in known} | {r["main"] for r in before["removed"] if r["path"] in only})
    else:
        repos = wt_repos([c for c in cards if c["id"] == task] if task else cards, [] if task else before["repos"])
    jobs, errors, looked = [], [], []
    with ThreadPoolExecutor(max_workers=8) as ex:
        lists = dict(zip(repos, ex.map(wt_list, repos)))
        wanted = lambda main, w: not w["gone"] and wt_shown(w["path"]) and (only is None or w["path"] in only) \
            and (not task or any(t["id"] == task for t in wt_tasks(main, w, cards)))
        picked = {m: [w for w in ws if wanted(m, w)] for m, ws in lists.items()}
        ask = [m for m in repos if picked[m]]
        prs = {m: ([p for i in known.values() if i["main"] == m for p in i.get("prs") or []], None) for m in ask} if only is not None \
            else dict(zip(ask, ex.map(wt_prs, ask)))
        busy = wt_busy() if ask else set()
        for m in ask:
            if prs[m][1]:
                errors.append(prs[m][1])
            ctx = {"cards": cards, "busy": busy, "ref": wt_main_ref(m), "prs": prs[m][0], "fine": before["fine"].get(m) or [],
                   "all": [w["path"] for w in lists[m]]}
            jobs += [ex.submit(wt_look, m, w, ctx) for w in picked[m]]
        looked = [j.result() for j in jobs]
    with worktree_state() as st:
        if task or only is not None:
            st["items"] = [i for i in st["items"] if i["path"] not in {x["path"] for x in looked}] + looked
        else:
            st.update(items=looked, at=now_iso(), repos=[m for m in repos if lists[m]], errors=errors)
        st["items"] = sorted((i for i in st["items"] if os.path.isdir(i["path"])), key=lambda i: (i["repo"], i["name"]))
    return looked, errors


# ---------------------------------------------------------------- doing
def wt_find(st, path):
    p = os.path.normpath(os.path.expanduser(path))
    return next((i for i in st["items"] if i["path"] in (p, os.path.realpath(p))), None)


def wt_words(it):
    """An item's reasons, for the command line."""
    say = {"task": lambda y: f"{y['task']} is still open", "pr": lambda y: f"PR #{y['n']} is still open",
           "dirty": lambda y: f"{y['n']} uncommitted: {', '.join(y['files'])}", "broken": lambda y: "git can't read it",
           "files": lambda y: "only here: " + ", ".join(y["files"][:3]) + (f" and {len(y['files']) - 3} more" if len(y["files"]) > 3 else ""),
           "busy?": lambda y: "can't tell whether a program is using it", "busy": lambda y: "a program is running in it",
           "hq": lambda y: "hq itself runs from it", "nested": lambda y: "another worktree is inside it",
           "midway": lambda y: "a rebase, merge or bisect is half done in it", "submodule": lambda y: "it has submodules, which git won't remove",
           "link": lambda y: "its folder is a link to another place", "hidden": lambda y: f"git was told not to look at: {', '.join(y['files'][:3])}" + (f" and {len(y['files']) - 3} more" if len(y["files"]) > 3 else ""),
           "loose": lambda y: "its commits are on no branch", "unmerged": lambda y: f"{y['n']} commit{'' if y['n'] == 1 else 's'} not merged (the branch stays)",
           "unknown": lambda y: "no PR and no task says what it was for"}
    return "; ".join(say[y["k"]](y) for y in it["why"]) or (it.get("reason") or "locked" if it["g"] == "keep" else "")


def wt_stuck(path):
    """Something in it that can't be deleted, or None. git forgets a worktree first and then fails
    halfway through its files, so this is asked before."""
    if os.name == "nt":                 # a folder in use, or with a file open in it, can't be renamed
        aside = path + ".hq-removing"
        try:
            os.rename(path, aside)
            os.rename(aside, path)
        except OSError:
            if os.path.isdir(aside) and not os.path.lexists(path):
                time.sleep(1)
                os.rename(aside, path)
            return path
        return None
    if not os.access(os.path.dirname(path), os.W_OK | os.X_OK):
        return os.path.dirname(path)
    return next((top for top, _, _ in os.walk(path) if not os.access(top, os.W_OK | os.X_OK)), None)


def wt_remove(paths, sigs=None, look=False):
    """Removes worktrees, each looked at again first: [{path, ok, why}]. With `sigs`, what the user was
    shown of each: one that reads differently now is left. Without, one to look at needs `look`."""
    st, cards, busy, out = load_worktrees(), wt_cards(), wt_busy(), []
    for i, path in enumerate(paths):
        it = wt_find(st, path)
        if not it:
            out.append({"path": path, "ok": False, "why": "not a worktree hq knows: run hq worktrees scan"})
            continue
        path, main = it["path"], it["main"]
        ws = wt_list(main)
        w = next((x for x in ws if x["path"] == path), None)
        if not w or not os.path.isdir(path):
            out.append({"path": path, "ok": False, "why": "it is gone already"})
            continue
        now = wt_look(main, w, {"cards": cards, "busy": busy, "ref": wt_main_ref(main), "prs": it.get("prs") or [],
                                "fine": st["fine"].get(main) or [], "all": [x["path"] for x in ws]}, size=False)
        why, reasons = None, []       # `reasons`: for the board to word
        if now["g"] in ("use", "keep"):
            why, reasons = wt_words(now), now["why"]
        elif sigs is not None and sigs[i] != now["sig"]:
            why, reasons = "it changed since you looked: " + (wt_words(now) or "check again"), [{"k": "changed"}] + now["why"]
        elif sigs is None and now["g"] == "look" and not look:
            why = wt_words(now) + " (--look removes it anyway)"
        stuck = None if why else wt_stuck(path)
        if stuck:
            why, reasons = f"it can't be deleted (in use, or not writable): {stuck}", [{"k": "stuck", "files": [stuck]}]
        gone = False
        if not why:
            # git's own check too: with the untracked files a git config may turn off.
            code, _, err = wt_git(main, "-c", "status.showUntrackedFiles=normal", "worktree", "remove", "--", path, timeout=600)
            why = (err or "git could not remove it") if code else None
            gone = not code or all(x["path"] != path for x in wt_list(main))
            if why and gone:            # git let go of it, then could not delete it all
                why, reasons = f"only partly removed ({why}): delete what is left of the folder yourself", [{"k": "partly"}]
        if gone:
            with worktree_state() as cur:
                cur["items"] = [x for x in cur["items"] if x["path"] != path]
                cut = time.time() - WT_REMOVED_DAYS * 86400
                cur["removed"] = [x for x in cur["removed"] if x["path"] != path and (local_dt(x.get("at")) or dt.datetime.now().astimezone()).timestamp() > cut] + [
                    dict({k: now.get(k) for k in ("path", "name", "main", "repo", "branch", "head")}, kb=it.get("kb", 0), at=now_iso())]
                cur["restored"] = [x for x in cur["restored"] if x != path]
        out.append({"path": path, "ok": not why, "why": why, "reasons": reasons, "kb": it.get("kb", 0)})
    return out


def wt_restore(path):
    st = load_worktrees()
    p = os.path.normpath(os.path.expanduser(path))
    r = next((x for x in reversed(st["removed"]) if x["path"] == p), None)
    if not r:
        die(f"not removed by hq in the last {WT_REMOVED_DAYS} days: {path}")
    if os.path.lexists(p):
        die(f"there is something at {p} already")
    code, err = 1, ""
    if r["branch"]:
        code, _, err = wt_git(r["main"], "worktree", "add", "--", p, r["branch"], timeout=600)
    if code and not os.path.lexists(p):
        # Its branch was deleted since, or is checked out elsewhere: the commit it was at.
        code, _, err = wt_git(r["main"], "worktree", "add", "--detach", "--", p, r["head"], timeout=600)
    if code:
        die(f"git could not bring it back: {err}")
    with worktree_state() as cur:
        cur["removed"] = [x for x in cur["removed"] if x["path"] != p]
        cur["restored"] = [x for x in cur["restored"] if x != p and os.path.isdir(x)] + [p]
        cur["items"].append(dict(r, tasks=[], prs=[], why=[], g="use", sig="", sessions=0, date=""))    # until the look below
    wt_scan(only={p})
    return p


def wt_keep(path, on):
    it = wt_find(load_worktrees(), path)
    if not it:
        die(f"not a worktree hq knows: {path}")
    if on:
        code, _, err = wt_git(it["main"], "worktree", "lock", "--reason", WT_KEEP_REASON, "--", it["path"])
    elif not it.get("ours"):
        die(f"not kept by HQ: {it.get('reason') or 'not locked'}")
    else:
        code, _, err = wt_git(it["main"], "worktree", "unlock", "--", it["path"])
    if code:
        die(err)
    wt_scan(only={it["path"]})


def wt_fine(path, on, files=None):
    """The ignored files a worktree was held back for may go, in every worktree of its repository.
    `files`: the ones the user was shown, and only those."""
    it = wt_find(load_worktrees(), path)
    if not it:
        die(f"not a worktree hq knows: {path}")
    held = [f for y in it["why"] if y["k"] == "files" for f in y["files"] if files is None or f in files]
    with worktree_state() as st:
        have = st["fine"].get(it["main"]) or []
        if on:
            new = [f for f in held if f not in have]
            if not new:
                die("nothing in it is held back")
            st["fine"][it["main"]] = have + new
            st["fined"][it["path"]] = new
        else:
            # Said for this worktree; else those of them it has.
            back = st["fined"].pop(it["path"], None) or [f for f in have if os.path.lexists(os.path.join(it["path"], f.rstrip("/")))]
            st["fine"][it["main"]] = [f for f in have if f not in back]
        st["fined"] = {p: v for p, v in st["fined"].items() if os.path.isdir(p)}
        paths = {i["path"] for i in st["items"] if i["main"] == it["main"] and i["g"] != "keep"}
    wt_scan(only=paths)


def wt_due(st, hours):
    """Whether to look again: the last look is that old, or a task it found open has been closed since."""
    at = local_dt(st.get("at"))
    if not at or time.time() - at.timestamp() > hours * 3600:
        return True
    was = {t["id"] for i in st["items"] for t in i.get("tasks") or [] if t.get("status") in OPEN_STATUSES}
    return bool(was) and any(c["id"] in was and c["status"] not in OPEN_STATUSES for c in wt_cards())


def worktrees_view():
    """What the board's status bar says: how many can go, and their size. None before the first look."""
    st = load_worktrees()
    if not st.get("at"):
        return None
    ok = [i for i in st["items"] if i.get("g") == "ok" and os.path.isdir(i["path"])]
    return {"at": st["at"], "n": len(ok), "kb": sum(i.get("kb") or 0 for i in ok)}


def wt_size(kb):
    return f"{kb / 1048576:.1f} GB" if kb >= 1048576 else f"{kb / 1024:.0f} MB"


def cmd_worktrees(args):
    a, rest, said = args.action, args.rest, {}
    if a == "scan":
        if rest:
            die("scan takes no path (--task T-1 for one card's worktrees)")
        if args.older is None or wt_due(load_worktrees(), args.older):
            looked, errors = wt_scan(task=args.task)
            said = {"looked": [i["path"] for i in looked], "errors": errors}
    elif a != "list":
        if not rest or (a != "remove" and len(rest) > 1):
            die(f"hq worktrees {a} PATH" + (" …" if a == "remove" else ""))
        if a == "remove":
            if args.sig is not None and len(args.sig) != len(rest):
                die("one --sig for each path")
            said = {"results": wt_remove(rest, args.sig, args.look)}
        elif a == "restore":
            wt_restore(rest[0])
        elif a in ("keep", "unkeep"):
            wt_keep(rest[0], a == "keep")
        else:
            wt_fine(rest[0], a == "fine", args.file)
    st = load_worktrees()
    items = [dict(i, restored=True) if i["path"] in st["restored"] else i for i in st["items"] if os.path.isdir(i["path"])]
    if args.json:
        print(wt_text(json.dumps(dict({"at": st.get("at"), "items": items, "removed": st["removed"][::-1], "errors": st["errors"]}, **said), ensure_ascii=False)))
        return
    if a == "remove":
        for r in said["results"]:
            print(f"{'removed' if r['ok'] else 'left   '}  {r['path']}" + (f"  {wt_text(r['why'])}" if r["why"] else ""))
        raise SystemExit(0 if all(r["ok"] for r in said["results"]) else 1)
    if not st.get("at") and not items:
        print("not looked yet: hq worktrees scan")
        return
    for g, title in (("ok", "Can go"), ("look", "Look first"), ("use", "In use"), ("keep", "Kept")):
        xs = [i for i in items if i["g"] == g]
        if xs:
            print(f"\n{title} ({len(xs)}, {wt_size(sum(i.get('kb') or 0 for i in xs))})")
            for i in xs:
                print(f"  {wt_size(i.get('kb') or 0):>8}  {i['path']}" + (f"  — {wt_words(i)}" if wt_words(i) else ""))
    for e in st["errors"]:
        print(f"\n! PRs not looked up: {e}")
