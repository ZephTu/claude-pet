"""Whether Claude Code trusts a folder yet, and recording that the user does (`hq trust`).

In a folder it doesn't trust, Claude Code asks "Trust this folder?" before anything else, with No
selected; `claude --bg` can't ask and just fails. The board checks here before it starts a session
and asks itself. Trust lives in Claude Code's own ~/.claude.json, as
projects[<folder>].hasTrustDialogAccepted. What its own Yes does (2.1.356), and so does this:
  - in a git repository it records the main checkout's top folder, from a subfolder or a worktree;
  - trust covers every folder below, and a repository's worktrees wherever they are;
  - the home folder's trust is never kept: it asks there every time.
"""
import contextlib
import json
import os
import re
import stat
import tempfile
import time
import unicodedata

from .core import die

LOCK_STALE = 15     # seconds: Claude Code holds the lock for moments, and calls ten seconds stale
LOCK_WAIT = 5


def config_path():
    return os.path.join(os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~"), ".claude.json")


def _key(path):
    """A folder as Claude Code writes it in its config."""
    path = unicodedata.normalize("NFC", path)
    return path.replace("\\", "/") if os.name == "nt" else path


def _read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read().strip()
    except (OSError, UnicodeDecodeError):
        return ""


def _parents(d):
    while True:
        yield d
        up = os.path.dirname(d)
        if up == d:
            return
        d = up


def repo_root(d):
    """The main checkout's top folder of the git repository `d` is in, or None. Read from the files
    rather than asked of git. A `.git` file is only believed when the repository it names lists this
    worktree back: any folder can hold a file that points at someone else's repository."""
    for top in _parents(d):
        dot = os.path.join(top, ".git")
        if os.path.isdir(dot):
            return top
        if not os.path.isfile(dot):
            continue
        m = re.match(r"gitdir: *(.+)", _read(dot))
        if not m:
            return top
        own = os.path.realpath(os.path.join(top, m.group(1).strip()))
        common = os.path.realpath(os.path.join(own, _read(os.path.join(own, "commondir")) or "."))
        back = _read(os.path.join(own, "gitdir"))
        if (os.path.dirname(own) == os.path.join(common, "worktrees") and os.path.basename(common) == ".git" and back
                and os.path.realpath(os.path.join(own, back)) == os.path.realpath(dot)):
            return os.path.dirname(common)
        return top      # a submodule, or a worktree of a bare repository
    return None


def look(path, config=None):
    """{folder, repo, home, trusted}: `folder` is what a Yes would record. `trusted` is None when
    Claude Code's config can't be read — the caller then starts the session as if it were."""
    d = os.path.realpath(os.path.expanduser(path))
    home = os.path.realpath(os.path.expanduser("~"))
    root = repo_root(d)
    if root == home:
        root = None     # dotfiles kept in git: not everything under home
    out = {"folder": root or d, "repo": root is not None, "home": d == home, "trusted": None}
    if config is None:
        try:
            with open(config_path(), encoding="utf-8") as f:
                config = json.load(f)
        except (OSError, ValueError):
            return out
    projects = config.get("projects", {}) if isinstance(config, dict) else None
    if not isinstance(projects, dict):
        return out
    ok = {k for k, v in projects.items() if isinstance(v, dict) and v.get("hasTrustDialogAccepted") is True}
    ok.discard(_key(home))
    out["trusted"] = any(_key(p) in ok for p in list(_parents(d)) + ([root] if root else []))
    return out


@contextlib.contextmanager
def _config_lock(path):
    """Claude Code's own lock on its config: the folder `.claude.json.lock` (proper-lockfile)."""
    lock = path + ".lock"
    until = time.time() + LOCK_WAIT
    while True:
        try:
            os.mkdir(lock)
            break
        except FileExistsError:
            with contextlib.suppress(OSError):
                if time.time() - os.stat(lock).st_mtime > LOCK_STALE:
                    os.rmdir(lock)      # left by a process that died
                    continue
            if time.time() > until:
                die("Claude Code's config is busy (~/.claude.json.lock) — try again")
            time.sleep(0.05)
    try:
        yield
    finally:
        with contextlib.suppress(OSError):
            os.rmdir(lock)


def accept(path):
    """Records the user's trust in `path`, everything else in the config kept as it is."""
    d = os.path.realpath(os.path.expanduser(path))
    if d == os.path.realpath(os.path.expanduser("~")):
        die("Claude Code never keeps trust in the home folder — answer it in the terminal, or use another folder")
    name = config_path()
    if not os.path.isfile(name):
        die("Claude Code has no config here yet — run claude once in a terminal")
    with _config_lock(name):
        target = os.path.realpath(name)     # a config kept elsewhere through a link stays a link
        try:
            with open(target, encoding="utf-8") as f:
                config = json.load(f)
        except (OSError, ValueError) as e:
            die(f"can't read Claude Code's config: {e}")
        now = look(path, config)
        if now["trusted"]:
            return now
        projects = config.setdefault("projects", {}) if isinstance(config, dict) else None
        entry = projects.setdefault(_key(now["folder"]), {}) if isinstance(projects, dict) else None
        if not isinstance(entry, dict):
            die("Claude Code's config is not in a form hq knows — answer it in the terminal")
        entry["hasTrustDialogAccepted"] = True
        try:
            text = json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8")
        except UnicodeEncodeError:      # half an emoji, cut by something: only as \\ud83d
            text = json.dumps(config, indent=2).encode("utf-8")
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(target), prefix=".claude.json.hq-")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(text)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp, stat.S_IMODE(os.stat(target).st_mode))
            os.replace(tmp, target)
        except OSError as e:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            die(f"can't write Claude Code's config: {e}")
    return look(path)


def cmd_trust(args):
    """hq trust PATH [--accept]: prints {folder, repo, home, trusted} as JSON."""
    if not os.path.isdir(os.path.expanduser(args.path)):
        die(f"{args.path}: no such folder")
    print(json.dumps(accept(args.path) if args.accept else look(args.path), ensure_ascii=False))
