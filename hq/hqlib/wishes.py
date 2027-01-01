"""What the user says they want from now on, in a prompt ("以后都…", "from now on …"): offered on the board, and kept in
their Preferences (or a project's brief) only once they click. `hq prefs`."""
import contextlib
import json
import os
import re
import time

from .compat import fcntl
from .core import atomic_write, clip, die, hq_root, load_json, LOCK_DIR, now_iso, read_text

# secretary/wishes.json: {"last": n, "asked": [{id, text, task, project, session, at}], "settled": [the same with
# "how": kept|project|once, "wrote": the line written]}
WISH_MAX_PROMPT = 1500          # a longer prompt is pasted material, not a remark
WISH_MAX = 300                  # characters of one preference
WISH_ASKED = 5                  # offered at a time
WISH_DAYS = 14                  # an offer nobody took
WISH_SETTLED = 100
WISH_ALIKE = 0.8
_CLAUSE = r"(?:^|[，,：:、\s])"
# Words that say "every time from here on". Not 以后 or 每次 alone: most of those tell of a plan or a bug.
WISH_RE = re.compile("|".join((
    r"(?:^|[，,：:、]|希望|麻烦|请|但是?|所以)\s*以后(?:请|你|我们|我)?(?:都|每次|每个|所有|凡是|一律|统一|不要|别|不用|务必|记得)(?!.*了[。！!]?$)",      # not "重启以后都好了"
    r"以后(?:请|你)?都(?:用|写成?|按|改成)(?!.*了[。！!]?$)",
    r"(?:从(?:现在|今天)(?:开始|起)|今后|往后)[，,]?\s*(?:请|你|我们)?(?:都|每次|每个|所有|凡是|一律|不要|别|要)",
    r"(?:希望|要求|想要)你?(?:以后|今后|每次|凡是|一律)", r"(?:希望|要求|想要)你?(?:所有|每个).{0,24}?都(?:要|用|带|写|是|有|按|加|不|能)(?!.*(?:通过|成功|跑完))",
    r"(?:每次|凡是).{0,24}?(?:请(?!求)|必须|务必|记得)", r"一律(?:要|用|不|写|给|按)", r"永远(?:都)?(?:要|不要|别|用|不许)",
    r"(?:请|要)记住[：:，,]?", _CLAUSE + r"记住[：:，,]",
    r"\bfrom now on\b", r"\bgoing forward\b", r"\b(?:for|in) all future\b", r"\bfor (?:the )?future\b", r"\bin (?:the )?future,? (?:please|always|never|do not|don['’]t|use|make|ask)\b",
    r"\bi(?:'d)? (?:want|like|prefer) (?:all|every)\b(?!.*\bto (?:pass|succeed|work|run|finish|complete|be (?:green|fixed|done))\b)",
    r"(?:^|[,;:]\s*|\b(?:please|you (?:should|must))\s+)(?:always|never)\s+(?!mind\b|[a-z]*[^s\s]s\b)[a-z]",      # not "…, always fails"
    r"\bevery time you\b", r"\b(?:please )?remember (?:to always|that i)\b")), re.I)
WISH_HEAD = {"zh": "偏好", "en": "Preferences"}


def wishes_path():
    return os.path.join(hq_root(), "secretary", "wishes.json")


def profile_path():
    return os.path.join(hq_root(), "secretary", "profile.md")


def wishes_state():
    d = load_json(wishes_path(), {})
    d = d if isinstance(d, dict) else {}
    return {"last": d["last"] if isinstance(d.get("last"), int) else 0,
            **{k: [x for x in d[k] if isinstance(x, dict) and x.get("id") and x.get("text")] if isinstance(d.get(k), list) else [] for k in ("asked", "settled")}}


@contextlib.contextmanager
def wishes_edit():
    os.makedirs(LOCK_DIR, exist_ok=True)
    with open(os.path.join(LOCK_DIR, "wishes.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            st = wishes_state()
            yield st
            atomic_write(wishes_path(), json.dumps(st, ensure_ascii=False, indent=1) + "\n")
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def standing_wish(prompt):
    """The sentence of a prompt that says how the user wants things from now on, or ""."""
    text = str(prompt or "").strip()
    # What HQ, the board or Claude Code typed, and what was pasted, is not the user talking.
    if not text or len(text) > WISH_MAX_PROMPT or text.startswith(("[HQ", "<", "/", "!", "This session works on HQ task")) or "```" in text or "<pasted_content" in text:
        return ""
    for s in re.findall(r"[^。！？!?；;\n]+[。！？!?；;]?", re.sub(r"(?<=[a-z])\.\s+", ".\n", text)):
        s = " ".join(s.split())
        if WISH_RE.search(s) and not re.search(r"[?？]$|[吗呢][。]?$", s) and 6 <= len(s) <= WISH_MAX:
            return s.rstrip("；;")
    return ""


def note_wish(prompt, meta, sid):
    """Offers on the board to keep what this prompt says, unless it was offered before or is kept already."""
    text = standing_wish(prompt)
    if not text or not os.path.isfile(profile_path()):
        return None
    from .projects import prefs_text
    from .update import text_likeness
    had = [x["text"] for k in ("asked", "settled") for x in wishes_state()[k]] + [x.lstrip("- ") for x in prefs_text({}).split("\n")[1:]]
    if any(text_likeness(text, x) >= WISH_ALIKE for x in had):
        return None
    with wishes_edit() as st:
        st["last"] += 1
        w = {"id": f"P-{st['last']}", "text": text, "task": meta.get("id"), "project": meta.get("project") or "", "session": sid, "at": now_iso()}
        st["asked"] = (st["asked"] + [w])[-WISH_ASKED:]
    return w


def wishes_view():
    """The board's: what is offered, newest first."""
    from .core import local_dt
    young = lambda w: (d := local_dt(w.get("at"))) is not None and time.time() - d.timestamp() < WISH_DAYS * 86400
    return [{k: w.get(k) for k in ("id", "text", "task", "project", "at")} for w in reversed(wishes_state()["asked"]) if young(w)]


def _section(text, heads):
    """(the line its heading is on, the line after its last) of the "## " section named one of `heads`, or None."""
    seen = re.sub(r"<!--.*?-->", lambda m: re.sub(r"[^\n]", " ", m.group()), text, flags=re.S).split("\n")
    marks = [(i, m.group(1).strip().lower()) for i, m in ((i, re.match(r"^##\s+(.+?)\s*$", x)) for i, x in enumerate(seen)) if m]
    for n, (i, name) in enumerate(marks):
        if name in heads:
            return i, marks[n + 1][0] if n + 1 < len(marks) else len(seen)
    return None


def _keep(line):
    """Adds a line to the Preferences in profile.md."""
    from .projects import PREFS_CHARS, PREFS_HEADINGS
    from .reports import report_lang
    try:
        text = read_text(profile_path())
    except OSError:
        die("there is no secretary/profile.md to keep it in: set up the secretary first")
    lines, at = text.rstrip("\n").split("\n"), _section(text.rstrip("\n"), PREFS_HEADINGS)
    if at:
        a, b = at
        said = re.sub(r"<!--.*?-->", "", "\n".join(lines[a + 1:b]), flags=re.S).strip()
        if len(said) + len(line) + 1 > PREFS_CHARS:
            die(f"your Preferences are full ({len(said)} of {PREFS_CHARS} characters, all a session is given): shorten them in {profile_path()} first")
        while b > a + 1 and not lines[b - 1].strip():
            b -= 1
        lines[b:b] = [line]
    else:
        lines += ["", f"## {WISH_HEAD[report_lang()]}", line]
    atomic_write(profile_path(), "\n".join(lines) + "\n")


def _in_brief(name, change):
    """Changes the brief of a project: what every session on its tasks is told."""
    from .core import card_lock
    from .projects import BRIEF_CHARS, load_project, project_file, write_project_section
    with card_lock(project_file(name)):
        pr = load_project(name) or die(f"no project {name}")
        was = pr["raw"].get("brief", "")
        now = change(was)
        said = len(re.sub(r"<!--.*?-->", "", now, flags=re.S).strip())
        if len(now) > len(was) and said > BRIEF_CHARS:
            die(f"the brief of {name} is full ({BRIEF_CHARS} characters are all a session is given): shorten it in {pr['file']} first")
        write_project_section(pr["file"], "brief", now, pr["kind"])


def _drop(line, where):
    """Takes back the line that was written; False when it was changed since."""
    found = []

    def without(text):
        rows = text.split("\n")
        if line in rows:
            found.append(1)
            rows.reverse(); rows.remove(line); rows.reverse()
        return "\n".join(rows)
    if where:
        _in_brief(where, without)
    else:
        text = without(read_text(profile_path()))
        if found:
            atomic_write(profile_path(), text)
    return bool(found)


def wish_do(act, wid, text=""):
    """The user's word on an offer: keep (every task) | project | once | undo."""
    if os.environ.get("CLAUDECODE") or os.environ.get("CLAUDE_CODE_SESSION_ID"):
        die("a session can't decide what is kept: the user does, on the board")
    with wishes_edit() as st:
        frm, to = ("settled", "asked") if act == "undo" else ("asked", "settled")
        w = next((x for x in st[frm] if x["id"] == str(wid).upper()), None) or die(f"no offer {wid}")
        st[frm].remove(w)
        if act == "undo":
            how, line = w.pop("how", ""), w.pop("wrote", "")
            if line and not _drop(line, w["project"] if how == "project" else ""):
                die(f"that line was changed since: edit it in {'the project file' if how == 'project' else profile_path()}")
        else:
            # One bullet of plain words: a heading or a comment mark would cut the section short.
            said = " ".join(re.sub(r"<!--|-->", " ", str(text or w["text"])).split()).lstrip("-#*> ").strip()
            if act != "once":
                if not said or len(said) > WISH_MAX:
                    die(f"one preference, 1 to {WISH_MAX} characters")
                line = "- " + said
                if act == "project":
                    if not w.get("project"):
                        die("its task is in no project")
                    _in_brief(w["project"], lambda b: (b.rstrip() + "\n" if b.strip() else "") + line)
                else:
                    _keep(line)
                w["wrote"] = line
            w["how"] = {"keep": "kept"}.get(act, act)
        st[to] = (st[to] + [w])[-(WISH_ASKED if to == "asked" else WISH_SETTLED):]
    return w


def cmd_prefs(args):
    if args.action == "list":
        out = wishes_view()
        if args.json:
            print(json.dumps(out, ensure_ascii=False))
        else:
            print("\n".join(f"{w['id']}  {clip(w['text'], 120)}  ({w['task']})" for w in out) or "nothing offered")
        return
    w = wish_do(args.action, args.id or die("which one? hq prefs keep P-1"), " ".join(args.text))
    print(json.dumps(w, ensure_ascii=False) if args.json else f"{w['id']}: {w.get('how') or 'offered again'}")
