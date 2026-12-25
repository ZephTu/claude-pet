"""Task cards: reading and writing TASK.md, todos, retired categories, the Focus list, new cards."""
import datetime as dt
import json
import os
import re
import sys

from .core import (
    atomic_write, card_lock, CATEGORY_RE, DEFAULT_CATEGORIES, die, HOME_DIR, hq_root, is_placeholder, load_json,
    now_iso, read_text, tasks_dir, today, TODO_RE, TODO_TIME_RE,
)


# ---------------------------------------------------------------- task cards
def parse_frontmatter(text):
    """(fields, body) of a card or PROJECT.md: the `---` block's `key: value` lines, values
    unquoted, `[...]` read as JSON lists, template `# comments` dropped."""
    meta = {}
    m = re.match(r"^---\n(.*?)\n---\n?", text, re.S)
    body = text[m.end():] if m else text
    if m:
        for line in m.group(1).splitlines():
            if ":" not in line or line.lstrip().startswith("#"):
                continue
            k, v = line.split(":", 1)
            v = v.strip()
            if v.startswith('"'):
                v = v[1:v.rfind('"')] if v.count('"') >= 2 else v[1:]
            else:
                v = "" if v.startswith("#") else re.sub(r"\s{2,}#\s.*$", "", v).strip()  # template comments
                if v.startswith("[") and v.endswith("]"):
                    try:
                        v = json.loads(v)
                    except ValueError:
                        pass
            meta[k.strip()] = v
    return meta, body


# A todo's hidden stamp: when it was made, and a date the user gave it on the board —
# `<!--t:2026-12-22T12:51:26+08:00 due:2026-12-25-->`: by then; `later:…`: out of sight until then.
def todo_stamp(raw):
    """{"created", "due", "later"} of a todo line's stamp (None for what it lacks)."""
    c = TODO_TIME_RE.search(raw)
    parts = c.group(1).split() if c else []
    dates = dict(p.split(":", 1) for p in parts[1:] if re.fullmatch(r"(?:due|later):\d{4}-\d\d-\d\d", p))
    return {"created": parts[0] if parts else None, "due": dates.get("due"), "later": dates.get("later")}


def date_todo(card, lines, pick, key, day):
    """Gives a todo a date (`key` due | later), or takes its date away (`key` None)."""
    i, _, t, plain = pick
    stamp = todo_stamp(t.group(3))
    if not stamp["created"]:        # written by hand: the time HQ first saw it (board.stamp_todos)
        seen = load_json(os.path.join(HOME_DIR, "state", "todo-seen.json"), {})
        at = seen.get(f"{parse_card(card)['id']}|{plain}") if isinstance(seen, dict) else None
        stamp["created"] = at if isinstance(at, str) else None
    text = TODO_TIME_RE.sub("", t.group(3)).rstrip()
    date = f" {key}:{day}" if key else ""
    lines[i] = f"{t.group(1)}- [{t.group(2)}] {text} <!--t:{stamp['created'] or now_iso()}{date}-->"
    atomic_write(card, "\n".join(lines))
    set_fields(card, {})


def pick_todo(lines, args):
    """The todo a command names: `args.index`, and `args.text` as its caller last saw it. The card may
    have changed since (a session added or removed a todo): the text is trusted, not the position."""
    todos = card_todos(lines)
    pick = next((x for x in todos if x[1] == args.index), None)
    if args.text is not None:
        want = " ".join(args.text.split())
        if not pick or pick[3] != want:
            pick = next((x for x in todos if x[3] == want), None)
            if not pick:
                die(f"{args.task} no longer has the todo {args.text!r} — refresh and try again")
    if not pick:
        die(f"{args.task} has no todo #{args.index}")
    return pick


def put_off(t):
    """Whether a parsed todo is to come back on a later day: until then it counts nowhere."""
    return str(t.get("later") or "") > dt.date.today().isoformat()


# The board's own copies are in board.js (WAIT_OWN …); a test keeps them the same.
WAIT_OWN = r"我(?!的)|你|咱|有空|方便|看|读|跑|做|写|改(?!动)|试|装|安装|合并|部署|发布(?!会)|重启|打开|登录|从|跟|和|与|找|向|给|把|将|用(?!户)|问|联系|确认|核对|检查|审(?!批|核)|回复|答复|处理|填|提交|先"
WAIT_ON = r"合并|合入|通过|跑完|修完|结束|出来|回来|回复|答复|回信|同意|批准|发布|上线|部署|到货|到账|寄到|变绿|恢复|(?:构建|编译|测试|部署|迁移|重算|同步|发布|审批|评审|训练|CI)\s*完成?|(?:要求|通知|提出)[^，,。；]{0,16}?"
WAIT_SRC = (
    r"^(?:once|after|when|as soon as)\s+(?!(?:i|you|we|my|your|there|\w+ing\s+(?:the|an?|it|this|that|these|with|on|to|up|pr|your))\b|\w+ing\s+#)([^,，]{1,60}?\s(?:merges?|merged|lands?|landed|passes|passed|finish(?:es|ed)|complete[sd]|ends|ended|repl(?:y|ies|ied)|answers|answered|approves|approved|returns|returned|ships|shipped|deploys|deployed|closes|closed|arrives|arrived|confirms|confirmed|comes|came|asks|asked|is|are|gets|goes)(?:\s[^,，]{1,40}?)?)[,，]\s*\S",
    r"^(?:等\s*)?((?!OWN)(?:[（(][^）)]*[）)]|[^，,。；：（(）)])+?\s*(?:ON))(?:(?:以后|之后|后)(?![的续端台面果])[，,]?|(?:的时候|时)[，,])\s*\S",
    r"^等\s*((?!OWN)(?:[（(][^）)]*[）)]|[^，,。；：（(）)])+?\s*(?:ON))(?:[，,]\s*|再|就)\S",
    r"^(?:等\s*)?(T-\d+(?:\s*[、和]\s*T-\d+)*\s*(?:完成|做完|结束))(?:以后|之后|后)(?![的续端台面果])[，,]?\s*\S",
    r"^等\s*(T-\d+(?:\s*[、和]\s*T-\d+)*\s*(?:完成|做完|结束))(?:[，,]\s*|再|就)\S",
)
WAIT_URLS = (r"https?://github\.com/[A-Za-z0-9_./-]+/(?:pull|issues)/(\d+)[A-Za-z0-9_./#?=&%-]*", r"https?://[A-Za-z0-9_.:/#?=&%~+-]*?([A-Za-z0-9_-]+)/?(?![A-Za-z0-9_.:/#?=&%~+-])")
_WAIT_RES = [re.compile(x.replace("OWN", WAIT_OWN, 1).replace("ON", WAIT_ON, 1), re.I | re.A) for x in WAIT_SRC]


def waits_for(t):
    """What a parsed todo opens by waiting for ("once the PR merges, …"), or "". It can't be started
    yet, so it isn't owed; a date makes it one to do: the user's, or `hq watch`'s when the PR or
    build it names is done. The board's waitsFor (board.js)."""
    if t.get("due") or t.get("later"):
        return ""
    text = re.sub(r"^[（(][^）)]{1,12}[）)]\s*", "", str(t.get("text") or ""))
    text = re.sub(WAIT_URLS[1], r"\1", re.sub(WAIT_URLS[0], r"#\1", text))
    return next((m.group(1).strip() for m in (r.match(text) for r in _WAIT_RES) if m), "")


def todo_fields(t):
    """A TODO_RE match as {"state", "owner", "text", "created"}, and "due" or "later" when it has one."""
    txt = t.group(3).strip()
    stamp = todo_stamp(txt)
    c = TODO_TIME_RE.search(txt)
    if c:
        txt = txt[:c.start()].rstrip()
    owner = None
    o = re.match(r"@(\S+)\s+(.*)$", txt)
    if o:
        owner, txt = o.group(1), o.group(2)
        if owner.casefold() in ("me", "claude"):   # @Claude is Claude's, @Me is yours
            owner = owner.casefold()
    return {"state": {"x": "done", "-": "dropped", " ": "open"}[t.group(2).lower()],
            "owner": owner, "text": txt, "created": stamp["created"],
            **{k: stamp[k] for k in ("due", "later") if stamp[k]}}


def parse_card(path):
    meta, body = parse_frontmatter(read_text(path))
    todos = []
    n = 0                       # every todo line counts, as `hq todo <index>` counts them
    for line in body.splitlines():
        t = TODO_RE.match(line)
        if not t:
            continue
        n += 1
        # A template's placeholder ("- [ ] ...") is not a todo; keep its number, don't list it.
        if t.group(3).strip() in ("...", "…", ""):
            continue
        todos.append(dict({"i": n}, **todo_fields(t)))
    meta["todos"] = todos
    meta["body"] = body.strip()
    meta["path"] = path
    meta["dir"] = os.path.dirname(path)
    return meta


def card_paths():
    td = tasks_dir()
    out = []
    for d in sorted(os.listdir(td)):
        p = os.path.join(td, d, "TASK.md")
        if os.path.isfile(p):
            out.append(p)
    return out


def find_card(tid):
    tid = tid.upper() if re.match(r"^t-\d+$", tid, re.I) else tid
    for p in card_paths():
        d = os.path.basename(os.path.dirname(p))
        if d == tid or d.startswith(tid + "-"):
            return p
    die(f"no task {tid}")


def set_fields(path, fields):
    from .history import enforce_budget
    with card_lock(path):
        _set_fields(path, fields)
        if os.path.basename(path) == "TASK.md":
            enforce_budget(path)        # every writer ends here: the card stays within its budget


def _set_fields(path, fields):
    """Set frontmatter fields — only inside the `---` block (one is added when the file has
    none), so a body line that happens to start with `status:` is never touched. Values are one
    line: a newline in one could otherwise write new lines, even a section, into the file."""
    text = open(path, encoding="utf-8").read()
    m = re.match(r"^---\n(.*?)\n---\n?", text, re.S)
    fm, body = (m.group(1), text[m.end():]) if m else ("", text)
    fields = dict(fields)
    was = (re.search(r"^status:[ \t]*(\S*)", fm, re.M) or [None, ""])[1]
    if fields.get("status") in ("done", "abandoned") and "closed" not in fields:
        # When it was closed — `updated` moves with every later log line or edit.
        if was != fields["status"]:
            fields["closed"] = today()
            # The moment too, for ordering finished tasks (last_active); `closed` stays a date
            # for everything that reads it as one.
            fields["closed_at"] = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    for k, v in fields.items():
        if v is None:
            # None takes the field out.
            fm = re.sub(rf"^{re.escape(k)}:.*(?:\n|$)", "", fm, flags=re.M).rstrip("\n")
            continue
        if isinstance(v, list):
            val = json.dumps(v, ensure_ascii=False)
        else:
            val = re.sub(r"[ \t]*[\r\n]+[ \t]*", " ", str(v)).strip()
            if k in ("waiting_on_me", "next", "title"):
                val = '"' + val.replace('"', "'") + '"'
        if re.search(rf"^{re.escape(k)}:", fm, re.M):
            fm = re.sub(rf"^{re.escape(k)}:.*$", lambda _: f"{k}: {val}", fm, count=1, flags=re.M)
        else:
            fm = (fm + "\n" if fm else "") + f"{k}: {val}"
    if "updated" not in fields:
        fm = re.sub(r"^updated:.*$", f"updated: {today()}", fm, count=1, flags=re.M)
    atomic_write(path, f"---\n{fm}\n---\n" + body)
    st = fields.get("status")
    if os.path.basename(path) == "TASK.md" and st and st != was:
        # A task closed with questions still open takes them off the user (the pet's badge, the
        # board's Asks); reopening it puts them back (asks.withdraw_asks).
        from .asks import restore_asks, withdraw_asks
        closed = ("done", "abandoned")
        if st in closed and was not in closed:
            withdraw_asks(path, st)
        elif was in closed and st not in closed:
            restore_asks(path)


def append_log(path, msg, touch=True):
    with card_lock(path):
        text = open(path, encoding="utf-8").read().rstrip("\n")
        if os.path.basename(path) == "PROJECT.md":
            text = with_log_heading(text)
        # Local date and time to the second: a task's log often has many entries in one day.
        line = f"- {dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')}: {msg}"
        text += "\n" + line + "\n"
        atomic_write(path, text)
        if touch:
            set_fields(path, {})
        return line


def with_log_heading(text):
    """A PROJECT.md whose last section is not its Log gets one (in the file's language) before a
    log line is added at the end — else the line would land in its Done when, Templates or an old
    Grants section."""
    from .projects import is_grants_heading, project_spans
    lines = text.split("\n")
    spans = project_spans(lines)
    last = max((a, k) for k, ss in spans.items() for a, _ in ss) if spans else None
    if last and last[1] == "" and not is_grants_heading(lines[last[0]]):
        return text
    zh = any(re.search(r"[\u4e00-\u9fff]", l) for l in lines if l.startswith("## "))
    return text + "\n\n## " + ("决策记录" if zh else "Log")


# ---------------------------------------------------------------- categories
def root_config_path():
    return os.path.join(hq_root(), "hq.json")


def load_categories():
    cfg = load_json(root_config_path(), None)
    if not isinstance(cfg, dict) or not isinstance(cfg.get("categories"), list):
        return list(DEFAULT_CATEGORIES)
    return [c for c in cfg["categories"] if isinstance(c, str) and c]


def save_categories(cats):
    cfg = load_json(root_config_path(), {})
    if not isinstance(cfg, dict):
        cfg = {}
    cfg["categories"] = cats
    atomic_write(root_config_path(), json.dumps(cfg, ensure_ascii=False, indent=1) + "\n")


def check_category(name):
    name = (name or "").strip()
    if not CATEGORY_RE.match(name):
        die(f"invalid name {name!r}: 1-40 characters, no # quotes : , [ ]")
    return name


def safe_name(raw, fallback="project"):
    """A folder name made into a valid project/category name: bad characters become '-', at
    most 40 characters."""
    name = re.sub(r"[#\"'\n:,\[\]]+", "-", raw or "").strip(" -")[:40].rstrip(" -")
    return name if CATEGORY_RE.match(name) else fallback


def ensure_listed(name):
    """A category used on a card joins the list, so the board can offer it."""
    if name and name not in load_categories():
        save_categories(load_categories() + [name])
        print(f"hq: added category {name!r}", file=sys.stderr)


def recategorize(old, new):
    """Rewrite every card (open or closed) whose category is `old`. Returns how many."""
    n = 0
    for p in card_paths():
        meta = parse_card(p)
        if (meta.get("category") or "") == old:
            set_fields(p, {"category": new, "updated": meta.get("updated", today())})
            append_log(p, f"category {old!r} → {new or '(none)'!r} (category list changed)", touch=False)
            n += 1
    return n


def category_usage():
    usage = {}
    for p in card_paths():
        c = parse_card(p).get("category") or ""
        usage[c] = usage.get(c, 0) + 1
    return usage


def age_days(meta):
    try:
        return (dt.date.today() - dt.date.fromisoformat(str(meta.get("updated", "")))).days
    except ValueError:
        return None


def secretary_task_id():
    """The secretary's own task, as recorded in hq.json; None when there is none or its card is gone."""
    cfg = load_json(root_config_path(), {})
    sec = cfg.get("secretary") if isinstance(cfg, dict) else None
    tid = sec.get("task") if isinstance(sec, dict) else None
    if not isinstance(tid, str) or not re.match(r"^T-\d+$", tid):
        return None
    for p in card_paths():
        d = os.path.basename(os.path.dirname(p))
        if d == tid or d.startswith(tid + "-"):
            return tid
    return None


def card_todos(lines):
    """(line index, todo number, match, plain text) for every todo line, numbered as the board does."""
    out, n = [], 0
    for i, line in enumerate(lines):
        t = TODO_RE.match(line)
        if t:
            n += 1
            out.append((i, n, t, todo_plain(t.group(3))))
    return out


def mark_todo(card, lines, pick, state, via):
    with card_lock(card):
        _mark_todo(card, lines, pick, state, via)


def _mark_todo(card, lines, pick, state, via):
    from .history import log_tick
    i, num, t, _ = pick
    mark = {"done": "x", "drop": "-", "open": " "}[state]
    lines[i] = f"{t.group(1)}- [{mark}] {t.group(3)}"
    atomic_write(card, "\n".join(lines))
    log_tick(card, f"todo #{num} → {state} ({via}): {TODO_TIME_RE.sub('', t.group(3))}")
    set_fields(card, {})


def todo_plain(raw):
    """A todo line's text as the board shows it: no time stamp, no @owner, spaces collapsed."""
    txt = TODO_TIME_RE.sub("", raw.strip()).rstrip()
    o = re.match(r"@(\S+)\s+(.*)$", txt)
    return " ".join((o.group(2) if o else txt).split())
LOG_ENTRY_RE = re.compile(r"^- (\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d)?)?): (.*)$")


def add_todo(card, text):
    """Appends the todo; returns the line written (`hq inbox` takes it out again on a move)."""
    with card_lock(card):
        return _add_todo(card, text)


def _add_todo(card, text):
    lines = open(card, encoding="utf-8").read().split("\n")
    item = f"- [ ] {text.strip()} <!--t:{now_iso()}-->"
    head = next((i for i, l in enumerate(lines) if re.match(r"^##\s+(Todo|待办)", l, re.I)), None)
    last_todo = None
    for i, l in enumerate(lines):
        if TODO_RE.match(l) and (head is None or i > head):
            last_todo = i
    if last_todo is not None:
        lines.insert(last_todo + 1, item)
    elif head is not None:
        j = head + 1
        while j < len(lines) and lines[j].strip().startswith("<!--"):
            j += 1
        lines.insert(j, item)
    else:
        lines += ["", "## Todo", item]
    atomic_write(card, "\n".join(lines))
    set_fields(card, {})
    return item


STATUS_HEADING_RE = re.compile(
    r"^##[ \t]*(?:Status|Current state|当前状态|状态)(?:[ \t]*[(（][^\n]*)?[ \t]*\n(.*?)(?=^##\s|\Z)",
    re.M | re.S | re.I)


def todo_owner(raw):
    o = re.match(r"@(\S+)\s", TODO_TIME_RE.sub("", raw.strip()) + " ")
    return o.group(1).casefold() if o else None
LOG_LINE_RE = re.compile(r"^- (\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?): (.*)$")
LOG_HEADING_RE = re.compile(r"^##[ \t]*(?:Log|决策记录)\b.*?\n(.*?)(?=^##\s|\Z)", re.M | re.S | re.I)


def last_active(meta, history):
    """When the task last moved, to the second: its newest timed log line (on the card or moved to
    HISTORY.md) or when it was closed (`closed_at`; `closed`, a date, on cards closed before that
    was kept), whichever is later; else its `updated` date. What the board's Finished list orders
    by. Log lines with a date alone (hq-onboard writes one) don't count: they would put a card
    onboarded today above one that really moved today."""
    m = LOG_HEADING_RE.search(meta.get("body", "") + "\n")
    lines = (m.group(1) if m else "").splitlines() + [x.split("\n", 1)[0] for x in history.get("Log", [])]
    stamps = [x.group(1).replace("T", " ") for x in (LOG_ENTRY_RE.match(l.strip()) for l in lines)
              if x and len(x.group(1)) > 10]
    closed = meta.get("closed_at") or meta.get("closed")
    stamps += [str(closed)] if closed else []
    return max(stamps) if stamps else str(meta.get("updated") or "")


def card_state_lines(body):
    m = STATUS_HEADING_RE.search(body + "\n")
    lines = [l.strip() for l in (m.group(1) if m else "").splitlines()]
    return [l for l in lines if l and not l.startswith("<!--") and not is_placeholder(l)]
