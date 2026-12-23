"""Whether Claude Code trusts a folder yet, and recording that the user does (`hq trust`).

In a folder it doesn't trust, Claude Code asks "Trust this folder?" before anything else, with No
selected; `claude --bg` can't ask and just fails. The board checks here before it starts a session
and asks itself. Trust lives in Claude Code's own ~/.claude.json, as
projects[<folder>].hasTrustDialogAccepted. What its own Yes does (2.1.356), and so does this:
  - in a git repository it records the main checkout's top folder, from a subfolder or a worktree
    (the repository folder itself, for a worktree of a bare one);
  - trust covers every folder below, and a repository's worktrees wherever they are;
  - a Yes in the home folder is not kept, unless home is a git repository. One that is recorded
    counts, for everything below too, but hq never records it.
"""
import contextlib
import json
import os
import re
import stat
import sys
import tempfile
import time
import unicodedata

from .core import die

LOCK_STALE = 15     # seconds: Claude Code holds the lock for moments, and calls ten seconds stale
LOCK_WAIT = 5


def config_path():
    return os.path.join(os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~"), ".claude.json")


def _real(path):
    """The folder as Claude Code's getcwd() names it: no links, and in the case it has on disk.
    macOS opens ~/code for ~/Code, and realpath there keeps what was typed."""
    d = os.path.realpath(os.path.expanduser(path))
    if sys.platform == "darwin":
        import fcntl
        with contextlib.suppress(OSError):
            fd = os.open(d, os.O_RDONLY)
            try:
                d = os.fsdecode(fcntl.fcntl(fd, 50, b"\0" * 1024).split(b"\0", 1)[0]) or d    # F_GETPATH
            finally:
                os.close(fd)
    return d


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
    """What Claude Code records for a folder in a git repository, or None outside one: the main
    checkout's top folder, or the repository's own folder where that isn't a checkout's `.git` (a
    worktree of a bare repository, or of a submodule). Read from the files rather than asked of git.
    A `.git` file is only believed when the repository it names lists this worktree back: any folder
    can hold a file that points at someone else's repository."""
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
        # The folder it lists is compared, not the file: a `.git` that is a link to another
        # worktree's would otherwise pass for it.
        listed = os.path.join(own, back)
        if (os.path.dirname(own) == os.path.join(common, "worktrees") and os.path.basename(listed) == ".git"
                and os.path.realpath(os.path.dirname(listed)) == os.path.realpath(top)):
            return _real(os.path.dirname(common) if os.path.basename(common) == ".git" else common)
        return top      # a submodule
    return None


def look(path, config=None):
    """{folder, repo, home, trusted}: `folder` is what a Yes would record. `trusted` is None when
    Claude Code's config can't be read — the caller then starts the session as if it were."""
    d, home = _real(path), _real("~")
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
        except OSError as e:
            # PermissionError: on Windows also a lock that is just being removed.
            if not isinstance(e, (FileExistsError, PermissionError)) or (os.name != "nt" and isinstance(e, PermissionError)):
                die(f"can't write next to Claude Code's config: {e}")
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


def accept(path, shown=None):
    """Records the user's trust in `path`, everything else in the config kept as it is. `shown`: the
    folder the user was asked about; refused when it would be another one by now."""
    if _real(path) == _real("~"):
        die("hq never records trust in the home folder — answer it in the terminal, or use another folder")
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
        if shown and os.path.normpath(shown) != now["folder"]:      # C:/x is C:\x
            die(f"that would trust {now['folder']} now, not {shown} — try again")
        projects = config.setdefault("projects", {}) if isinstance(config, dict) else None
        entry = projects.setdefault(_key(now["folder"]), {}) if isinstance(projects, dict) else None
        if not isinstance(entry, dict):
            die("Claude Code's config is not in a form hq knows — answer it in the terminal")
        entry["hasTrustDialogAccepted"] = True
        try:
            text = json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8")
        except UnicodeEncodeError:      # half an emoji, cut by something: only as \\ud83d
            text = json.dumps(config, indent=2).encode("utf-8")
        tmp = None
        try:
            fd, tmp = tempfile.mkstemp(dir=os.path.dirname(target), prefix=".claude.json.hq-")
            with os.fdopen(fd, "wb") as f:
                f.write(text)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp, stat.S_IMODE(os.stat(target).st_mode))
            os.replace(tmp, target)
        except OSError as e:
            with contextlib.suppress(OSError):
                if tmp:
                    os.unlink(tmp)
            die(f"can't write Claude Code's config: {e}")
    return look(path)


def cmd_trust(args):
    """hq trust PATH [--accept [--shown FOLDER]]: prints {folder, repo, home, trusted} as JSON."""
    if not os.path.isdir(os.path.expanduser(args.path)):
        die(f"{args.path}: no such folder")
    print(json.dumps(accept(args.path, args.shown) if args.accept else look(args.path), ensure_ascii=False))
