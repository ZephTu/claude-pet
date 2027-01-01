#!/bin/bash
# Install HQ: the hq CLI, its Claude Code hooks, and the /task and /board commands.
#
#   hq/install.sh --root ~/claude-hq        first install: where your task cards live
#   hq/install.sh                           upgrade, keeping the configured root
#   hq/install.sh --dev                     symlink the CLI to this checkout (for hacking on it)
#   --no-hooks       board + CLI only: settings.json is not touched (asks are not captured
#                    automatically and sessions get no task rules — everything else works)
#   --no-commands    don't add the /task and /board slash commands
#   --yes            don't ask for confirmation (scripts, CI)
#
# It prints exactly what it will change and asks before doing it. It never edits any CLAUDE.md
# outside your task root. Your task root is only scaffolded where files are missing.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
CLAUDE_DIR="$HOME/.claude"
HQ_HOME="$CLAUDE_DIR/hq"
ROOT=""
DEV=0
HOOKS=1
COMMANDS=1
YES=0

while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --dev) DEV=1; shift ;;
    --no-hooks) HOOKS=0; shift ;;
    --no-commands) COMMANDS=0; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

# Windows: run from Git Bash, which is also what Claude Code runs hooks and the slash commands'
# `~/.claude/hq/bin/hq` with. `python3` there is usually the Store's stand-in, so the installer
# finds a real Python once and bin/hq becomes a small sh script that runs it (see below).
WINDOWS=0
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WINDOWS=1 ;; esac
if [ "$WINDOWS" = 1 ]; then
  WINPY=""
  for try in "py -3" python python3; do
    # A Windows Python (an MSYS2 one would take hq's POSIX paths, os.kill on Windows pids).
    WINPY="$($try -c 'import os, sys; print(sys.executable if sys.version_info >= (3, 9) and os.name == "nt" else "")' 2>/dev/null | tr -d '\r')" || WINPY=""
    [ -n "$WINPY" ] && break
  done
  [ -n "$WINPY" ] || { echo "Python 3.9 or later is required (python.org, or: winget install Python.Python.3.12)" >&2; exit 1; }
  # UTF-8 whatever the system's code page; ~ is $HOME, as it is for bash (python reads USERPROFILE).
  python3() { USERPROFILE="$HOME" "$WINPY" -X utf8 "$@"; }
  [ "$DEV" = 1 ] && echo "--dev: Git Bash copies where it is asked for a link — installing a copy" >&2
  DEV=0
fi

command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }
[ -d "$CLAUDE_DIR" ] || { echo "no $CLAUDE_DIR — Claude Code is not installed here" >&2; exit 1; }

if [ -z "$ROOT" ] && [ -f "$HQ_HOME/config.json" ]; then
  ROOT="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["root"])' "$HQ_HOME/config.json")"
fi
[ -n "$ROOT" ] || { echo "first install needs --root <dir> (where task cards will live)" >&2; exit 2; }
ROOT="$(python3 -c 'import os,sys; print(os.path.abspath(os.path.expanduser(sys.argv[1])))' "$ROOT")"

cat <<EOF
HQ will make these changes:

  1. $HQ_HOME/
       the hq CLI (bin/hq and its modules in hqlib/), templates, config and session bindings
       (HQ's own folder)
  2. $ROOT/
       your task root: tasks/, templates/, hq.json, CLAUDE.md
       (only missing files are created; nothing there is overwritten)
EOF
if [ "$COMMANDS" = 1 ]; then cat <<EOF
  3. $CLAUDE_DIR/commands/task.md, board.md, hq-onboard.md
       the /task, /board and /hq-onboard slash commands (skipped if you already have commands by
       those names)
EOF
fi
if [ "$HOOKS" = 1 ]; then cat <<EOF
  4. $CLAUDE_DIR/settings.json — appends 4 hooks, backed up first, existing hooks untouched:
       SessionStart, UserPromptSubmit
           in a session bound to a task: add the task's rules and its open questions to the
           context. In any other session: read one small file, add nothing.
       Stop
           in a bound session: record the questions Claude put to you, and once per long turn
           remind it to update the task card.
       PreToolUse, on a mail connector's create_draft and update_draft only
           in a bound session: hold an email draft back once when it names a PR, an issue or a
           build without a link.
EOF
else cat <<EOF
  4. settings.json is NOT touched (--no-hooks). Questions are not captured automatically and
     sessions get no task rules; the board, task cards and CLI all still work.
EOF
fi
cat <<EOF

  Reads: the board's Sessions column shows each live session's latest messages by reading its
  transcript under ~/.claude/projects on this machine. Nothing is sent anywhere.
  Undo with hq/uninstall.sh (your task cards are kept). Global CLAUDE.md is never touched.

EOF
if [ "$YES" != 1 ]; then
  if [ ! -t 0 ]; then echo "not a terminal — re-run with --yes to confirm" >&2; exit 2; fi
  printf "Proceed? [y/N] "
  read -r answer
  case "$answer" in y|Y|yes|YES) ;; *) echo "Nothing changed."; exit 1 ;; esac
fi

echo "==> CLI and templates → $HQ_HOME"
mkdir -p "$HQ_HOME/bin" "$HQ_HOME/state"
# bin/hq is a thin entry; the code is in hqlib/ next to bin/. A hook may run mid-install: the new
# hqlib and bin/hq are put in under temporary names and swapped in by rename — never seen half-copied,
# bin/hq never missing — and the new bin/hq goes in only after the new hqlib.
rm -rf "$HQ_HOME/template" "$HQ_HOME/hqlib.new" "$HQ_HOME/hqlib.old" "$HQ_HOME/bin/hq.new"
if [ "$DEV" = 1 ]; then
  ln -s "$SRC/hqlib" "$HQ_HOME/hqlib.new"
  ln -s "$SRC/template" "$HQ_HOME/template"
else
  cp -R "$SRC/hqlib" "$HQ_HOME/hqlib.new"
  rm -rf "$HQ_HOME/hqlib.new/__pycache__"
  cp -R "$SRC/template" "$HQ_HOME/template"
fi
if [ -e "$HQ_HOME/hqlib" ] || [ -L "$HQ_HOME/hqlib" ]; then mv "$HQ_HOME/hqlib" "$HQ_HOME/hqlib.old"; fi
mv "$HQ_HOME/hqlib.new" "$HQ_HOME/hqlib"
rm -rf "$HQ_HOME/hqlib.old"
# Compiled now, so the first hook after an upgrade doesn't pay for it. In place, not before the
# rename: macOS's own python3 keeps bytecode under ~/Library/Caches by the source's path. Best
# effort: where the bytecode can't be written, each run compiles again.
[ "$DEV" = 1 ] || python3 -m compileall -q "$HQ_HOME/hqlib" >/dev/null 2>&1 || true
chmod +x "$SRC/bin/hq"
if [ "$WINDOWS" = 1 ]; then
  # The entry goes in as bin/hq.py, before the bin/hq that runs it.
  cp "$SRC/bin/hq" "$HQ_HOME/bin/hq.py.new"
  mv -f "$HQ_HOME/bin/hq.py.new" "$HQ_HOME/bin/hq.py"
  cat > "$HQ_HOME/bin/hq.new" <<EOF
#!/bin/sh
# hq on Windows, written by hq/install.sh: runs hq.py beside it with the Python found at install
# time, in UTF-8 whatever the code page, and with ~ as this shell's \$HOME.
case "\$0" in */*) d="\${0%/*}" ;; *) d=. ;; esac
USERPROFILE="\$HOME" exec "$(cygpath -u "$WINPY")" -X utf8 "\$d/hq.py" "\$@"
EOF
  chmod +x "$HQ_HOME/bin/hq.new"
elif [ "$DEV" = 1 ]; then
  ln -s "$SRC/bin/hq" "$HQ_HOME/bin/hq.new"
else
  cp "$SRC/bin/hq" "$HQ_HOME/bin/hq.new"
  chmod +x "$HQ_HOME/bin/hq.new"
fi
mv -f "$HQ_HOME/bin/hq.new" "$HQ_HOME/bin/hq"
python3 - "$HQ_HOME/config.json" "$ROOT" <<'PY'
import json, os, sys
path, root = sys.argv[1], sys.argv[2]
cfg = {}
if os.path.exists(path):
    cfg = json.load(open(path))
cfg["root"] = root
json.dump(cfg, open(path, "w"), indent=1)
PY

echo "==> task root → $ROOT"
mkdir -p "$ROOT/tasks" "$ROOT/templates" "$ROOT/.claude/agents"
[ -f "$ROOT/templates/TASK.md" ] || cp "$SRC/template/TASK.md" "$ROOT/templates/TASK.md"
[ -f "$ROOT/templates/PROJECT.md" ] || cp "$SRC/template/PROJECT.md" "$ROOT/templates/PROJECT.md"
[ -f "$ROOT/templates/lead.md" ] || cp "$SRC/template/agents/lead.md" "$ROOT/templates/lead.md"
[ -f "$ROOT/CLAUDE.md" ] || cp "$SRC/template/CLAUDE.md" "$ROOT/CLAUDE.md"
[ -f "$ROOT/hq.json" ] || cp "$SRC/template/hq.json" "$ROOT/hq.json"

if [ "$COMMANDS" = 1 ]; then
echo "==> slash commands → $CLAUDE_DIR/commands"
mkdir -p "$CLAUDE_DIR/commands"
for c in task board hq-onboard; do
  dst="$CLAUDE_DIR/commands/$c.md"
  if [ -f "$dst" ] && ! grep -q '.claude/hq/bin/hq' "$dst"; then
    echo "    skip /$c: $dst exists and is not HQ's (rename it, then re-run)"
  else
    cp "$SRC/template/commands/$c.md" "$dst"
  fi
done
fi

if [ "$HOOKS" = 1 ]; then
echo "==> hooks → $CLAUDE_DIR/settings.json (backup first)"
python3 - "$CLAUDE_DIR/settings.json" <<'PY'
import json, os, shutil, sys, time
path = sys.argv[1]
CMD = "$HOME/.claude/hq/bin/hq hook"
# PreToolUse: only before an email draft is made or changed (a Gmail connector's tools), to check its links.
EVENTS = {"SessionStart": None, "UserPromptSubmit": None, "Stop": None, "PreToolUse": "mcp__.*__(create|update)_draft"}
s = json.load(open(path)) if os.path.exists(path) else {}
hooks = s.setdefault("hooks", {})
changed = False
for ev, matcher in EVENTS.items():
    groups = hooks.setdefault(ev, [])
    if any(".claude/hq/bin/hq hook" in h.get("command", "") for g in groups for h in g.get("hooks", [])):
        continue
    groups.append({**({"matcher": matcher} if matcher else {}), "hooks": [{"type": "command", "command": CMD, "timeout": 10}]})
    changed = True
if not changed:
    print("    already wired")
    sys.exit(0)
if os.path.exists(path):
    backup = f"{path}.hq-backup-{time.strftime('%Y%m%d-%H%M%S')}"
    shutil.copy2(path, backup)
    print(f"    backup: {backup}")
# A settings.json that is a symlink (dotfiles) is written through to its file: replacing
# the link itself would cut it off from the repo, and leave the pet's hooks stranded there.
real = os.path.realpath(path)
tmp = real + ".hq-tmp"
with open(tmp, "w") as f:
    json.dump(s, f, indent=2, ensure_ascii=False)
    f.write("\n")
json.load(open(tmp))  # parse-back check before replacing
os.replace(tmp, real)
print("    wired: " + ", ".join(EVENTS))
PY
fi

echo ""
echo "Done. New Claude Code sessions pick up the hooks."
echo ""
echo "Optional — start from the sessions you already have:"
echo "  $HQ_HOME/bin/hq scan            see your recent sessions, grouped by repository (read-only)"
if [ "$COMMANDS" = 1 ]; then
echo "  /hq-onboard                    in any Claude Code session: Claude drafts task cards and the duties"
echo "                                 and projects they belong to, shows you and asks before creating"
fi
echo ""
echo "Open the board: double-click the Claude Pet cat (or right-click → Task Board…)."
