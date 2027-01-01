# HQ — run Claude Code sessions as a team, not a pile of tabs

Once you keep a dozen Claude Code sessions open across several repos, the hard part is no
longer the work — it is remembering what each session was doing, what it asked you, and
whether you ever answered. HQ moves that state out of the conversations and into files:

| Layer | What it is | Lives |
|---|---|---|
| **Task card** | `tasks/T-012-slug/TASK.md`: goal, status, next step, todos, log | until the task is done |
| **Asks ledger** | `tasks/T-012-slug/asks.jsonl`: every question Claude put to you, until you answer it | with the task |
| **Session** | a working thread *bound* to one task; disposable | as long as you like |
| **Lead** (optional) | an agent role (`.claude/agents/*-lead.md`) that owns a kind of tasks | long-term |

A session can be closed at any time: the next one runs `/task T-012`, reads the card and
carries on. You look at one board instead of twelve terminals.

## Install

Requires macOS or Linux, Claude Code, and `python3` (3.9+, standard library only).

**Windows:** run the same command in Git Bash, which is also where Claude Code runs hooks and
the slash commands' `~/.claude/hq/bin/hq`. It needs a Windows Python 3.9+ (python.org or
`winget install Python.Python.3.12`; the Microsoft Store stand-in that `python3` opens doesn't
count, and neither does an MSYS2 Python). The installer looks for `py -3`, then `python`, then
installs the CLI as `bin/hq.py` and writes `bin/hq` as a sh script that runs it with that Python,
in UTF-8 (`-X utf8`, whatever the console's code page), with `USERPROFILE` set to the shell's
`$HOME`. File locks use `msvcrt.locking` instead of `fcntl`. The cards, hooks and board are the
same as on the Mac. What the Windows board can't do yet, and how to install the pet there:
[docs/windows.md](../docs/windows.md).

```bash
hq/install.sh --root ~/claude-hq      # where your task cards will live (any directory)
```

The installer first prints every change it is about to make and asks before doing anything
(`--yes` skips the question for scripts). What it can add:

| Where | What | Skip with |
|---|---|---|
| `~/.claude/hq/` | the `hq` CLI, templates, config, session bindings | — |
| your task root | `tasks/`, `templates/`, `hq.json`, a `CLAUDE.md` for that folder — only missing files | — |
| `~/.claude/commands/` | `/task` and `/board` (not if you already have commands by those names) | `--no-commands` |
| `~/.claude/settings.json` | four hooks (SessionStart, UserPromptSubmit, Stop, and PreToolUse for a mail connector's `create_draft` / `update_draft` only), appended after a backup | `--no-hooks` |

It never edits a global CLAUDE.md. The hooks are user-level because your sessions live in many
directories, but they only act in sessions bound to a task; anywhere else they read one small
JSON file and exit. With `--no-hooks` the board, cards and CLI all work — questions just aren't
captured automatically and sessions don't get the task rules.

**Reading:** `hq sessions` / `hq peek` (and the board's Sessions column) read live sessions'
recent messages from their transcripts under `~/.claude/projects`. Nothing leaves the machine.
`hq sessions --json` gives each one's `phase` (`"compacting"` while its context is being compacted, else empty) and `finished` — `{task, status, at}` once that session's own
hq-update moved its task from open to done or abandoned (the board then applies its
"Finishing a task" setting to the task's sessions; the next prompt to that session clears it), else null,
and `lastReply` — `{text, ts, prev}`, the reply its last finished turn ended on (HQ blocks stripped,
at most 6000 characters; Claude Code's `<synthetic>` stand-ins and compaction summaries skipped),
or null, and `error` — what an API error said when it ended the last turn, else `""` (`hq history
--json` has it too, and `gone`: the folder it ran in is no longer there, so it can't be resumed). Idle, it comes from the transcript; while a turn runs (`prev: true`) it is the one the
Stop hook saved for a bound session in `~/.claude/hq/state/replies/<session id>.json` (a reply of
only HQ blocks keeps the one before; files untouched for 14 days are removed).
Its `state` is the pet's, except that a turn held open only by a background command that looks
like a wait (the pet's `backgroundAgents` all `"shell"`) reads `idle` once 20 minutes have passed.
`hq peek <sid> --meta --json` also returns `items` (messages and one-line tool calls in order —
`{kind:"tool", id, name, title, label, stat, status: ok|error|pending|background|stopped, ts, endTs}`;
a slash command you ran is a user message with `command: true` and the command as typed as its text,
`/compact` placed before the compaction it ran),
and events: `{kind:"event", event:"compact", trigger: manual|auto, pre, post, ts}` for a compaction,
`{kind:"event", event:"hook", hook, text, ts}` for a hook that sent Claude's reply back),
`turn` (`start`, `done`, `ms`, output `tokens`, `context` — after a compaction with no reply
since, its `compact_boundary`'s `postTokens` plus what a request sent besides the conversation
after the previous compaction, else the session's first reply, at most 60k) and `todos` (Claude's latest
TodoWrite / TaskCreate list: `{text, status, active}`) and `queued` (messages waiting in Claude
Code's queue — sent while it was busy, not taken in yet — from the transcript's
`queue-operation` lines, matched by text: an entry leaves when a `remove` or a later user entry
holds it, or once a turn has ended and another prompt began; `[{text, ts}]`, oldest first, task
notifications left out); `hq peek <sid> --tool <tool_use id>`
prints one call's full input and output (an Edit's diff), `--json` for the fields.
`hq files [--session SID] [--task T-012] [--dir DIR | --find NAME] [--json]` lists what the board's
reading area can show (Markdown, text, HTML, pictures): what the session made, newest first, with
`roots`, its folders and the task's workdirs (`{files: [{path, mtime, size}], roots}`); with `--dir` one
folder inside those (`{dirs, files, other}`); with `--find` the files in them by name;
`hq find-file <path> [--session SID] [--task T-012] [--cwd DIR] [--json]` says which file on disk a
path in a reply means (`{path, gone}`): the session's own tool calls first (the file it wrote last
by that name), then the folders it worked in, then the task's workdirs, up to the top of their
repository; `gone` is where it was when it is no longer there;
`hq peek <sid> --commands [--json]` lists the skills the session can run as slash commands —
the newest `skill_listing` Claude Code wrote into the transcript plus skills added after it,
then the skills and commands marked `disable-model-invocation: true` (left out of that listing,
but still yours to type) from `~/.claude`, the session folder's `.claude` and those above it (up
to your home), and the plugins enabled for that folder — user settings, then the project's
`settings.json` and `settings.local.json`; a project-scope install counts only in its project —
as `plugin:name`. A file or settings it can't read is skipped;
`--json` gives `{found, skills: [{name, desc}]}` (the board's message boxes complete `/` from it).

**Jump log:** `hq jumps [--days 7] [--json]` summarises `~/.claude/pet/jumps.jsonl`, which
Claude Pet appends to on every ↗ Jump — counts by the session's state at the time
(`permission`, `question`, `replied`, `working`, `agent`, `interrupted`, `idle`, `gone`) × where
it was clicked (`board-card`, `board-sessions`, `board-peek`, `board-context`, `pet-list`,
`pet-finished`, `pet-notice`, `hotkey`; `board` if the page did not say), plus how many had
their Peek opened in the 10 minutes before. Clicks whose terminal can't be found are logged
too. One JSON object per line: `at`, `session`, `source`, `state`, and when known `view`
(board tab), `task`, `project`, `context` (% of the auto-compact window), `waited` (seconds in
that state; for `interrupted`, since it went quiet), `peekedAgo` (seconds since its Peek was
last opened — refreshes while open don't count — since the pet started), `terminal` (left out when
none was found; `board` when the click opened the session's task on the board instead — Settings →
"Clicking a Session Opens". Those are not jumps to a terminal: `hq jumps` leaves them out of the
counts and reports them as `boardOpens`).

Re-run `hq/install.sh` to upgrade. `hq/uninstall.sh` removes hooks, commands and CLI and
leaves your cards alone.

## Start from the sessions you already have

```bash
hq scan                                   # read-only: recent sessions, grouped by repository
```

Then run `/hq-onboard` in any Claude Code session (an empty board offers to copy it). Claude reads
your recent sessions, drafts a task per piece of work and groups the tasks into lines of work —
existing projects, or new duties and goals, which are not the same as repositories — shows you
everything and creates nothing until you confirm. Then it writes the whole plan as one JSON file
and runs `hq import`:

```bash
hq import plan.json --dry-run   # check the whole plan, print what it would create
hq import plan.json             # create it all: refused whole, problems listed, if any part is wrong
```

```json
{"projects": [{"name": "perf", "kind": "duty", "title": "Performance testing", "goal": "…", "paths": ["/abs/dir"]},
              {"name": "perf-427", "kind": "goal", "title": "Rebaseline 4.2.7", "parent": "perf", "due": "2026-12-31"}],
 "tasks": [{"title": "Rebaseline LDBC", "project": "perf-427", "status": "waiting-on-me", "next": "…",
            "state": ["…"], "todos": ["@me …"], "refs": ["PR #12 https://…"], "workdirs": ["/abs/dir"],
            "sessions": ["<session id or 8+ char prefix>"], "confidence": "medium"}]}
```

`projects` holds only new ones (also `done_when` — a list of criteria — and `brief`); every todo
starts with its owner (`@me`, `@claude` or `@<name>`: one with none would show in nobody's list, so
it is refused); a task names an
existing project directly (also `goal`, `log`), or with none gets the one whose directory holds its workdir. Live sessions are bound to their tasks, ended ones recorded on the
cards; a session already on a task, a taken name or an open card with the same title is refused.
`hq scan --apply-projects [--only a,b]` still makes one project per repository, without a kind —
kept for scripts; onboarding doesn't use it.

## Daily use

The full user guide (both languages) is built into the board: open it with **Guide** in the
board's top bar. Its source is `Resources/pet/board/guide.html`.


```text
/board                    in any session: open asks, your @me todos, every open task
/task T-012               bind this session to T-012 and pick up from its card
/task Rerun perf baseline create a new card and bind to it
                          (in a session on an open task: that task gets a session of its own)
```

Or from a shell: `hq board`, `hq show T-012`, `hq asks`, `hq ask resolve T-012.3 drop`,
`hq project list|show|brief|add|set|paths|rename|remove|auto|order` (see Projects), `hq ask reopen T-012.3`, `hq ask snooze T-012.3 [--until 2026-11-22T09:00] [--note WHY]` (Later: hidden until then — tomorrow by default; `--until ""` brings it back; `hq ask resolve T-012.3 later [until DATE]` is the same), `hq ref add|pin|remove|restore T-012 <url>`, `hq continue T-012 [--title TITLE] [--json]` (Card budget, below), `hq workdir add|remove T-012 <folder>` (the task's workdirs; New session starts in the first; `remove` prints `{"removed": [{i, path}]}` and `hq workdir restore T-012 '<that JSON>'` puts them back at the same place), `hq worktrees [list|scan|remove|restore|keep|fine]` (Cleaning up worktrees, below), `hq trust <folder> [--accept]` (whether Claude Code trusts a folder; see Starting sessions from the board), `hq peek <session-id-prefix> [--meta] [--tool ID] [--commands]` (live or ended), `hq history T-012` (the task's sessions, newest first, with what resuming one needs; `--json` rows carry `terminal`, the kind of terminal the session last ran in as Claude Pet's hook records it in `~/.claude/pet/terminals/<session-id>`, or null),
`hq todo T-012 2 done`, `hq set T-012 status=blocked "next=wait for token"` (`status=` also takes the board's column names: `ready` = active, `needs-you` = waiting-on-me), `hq log T-012 "…"`, `hq garden` (Tidying the board, under Secretary), `hq doctor [--fix]` (Checking HQ itself, below).

### Where things stand: `hq status`

`hq status [T-012 …] [--focus] [--flagged] [--json]` sums a task up from the card and its
sessions, without a model: status, next, the card's state section, the last 3 Log entries, open
todos (@me / @claude / others, each with how long it has been open), unanswered asks with how long
they have waited, and the task's sessions (state, last activity, context share, last messages —
about `hq peek -n 3`). About 1k tokens a task. No ids: every open task, plus done ones with a live
session; `--focus` the Focus list's; `--flagged` only tasks with a flag. `--json` gives
`{now, tasks: [{id, …, flags: [{kind, text, text_zh, …}]}]}`.

Flags — where the card and the sessions disagree:

| kind | when |
|---|---|
| `card-behind` | a session not mid-turn (neither working nor held at a prompt) called tools more than 10 min after the card was last written |
| `idle-waiting` | an open task's next/state says it waits on a run (a wait word — wait on, watching, once … finishes, 等, 盯, 跑完后 … — and a machine word — build, job, CI, test, #12345, 构建, 跑 …), but nothing is working on it, waiting on you or running in the background, for 30 min. A background call counts from its launch to its end (its notification, a TaskStop, or the kill Claude Code records when it exits) wherever those are in the transcript, not only in the tail `status` reads otherwise |
| `stale` | open and not updated for 7 days (`hq board --json` carries the days as each task's `stale`, 0 otherwise; the board tags such a card "Nd untouched") |
| `done-live` | done or abandoned with a session still running |
| `over-budget` | the card is over 16 KB, 30 links or 30 todos |

A task's sessions are the ones bound to it and the ones its card lists, less any since bound to
another task. The board shows the Focus tasks' flags as ⚠ lines on their cards (`hq status
--focus --json`, read about once a minute); done tasks leave Focus, so `done-live` shows only here.

### What a bound session does differently

The hooks inject a short protocol into the session (see `protocol()` in `hqlib/protocol.py`):

1. **The card is the source of truth.** Claude reads it first and writes progress back — not
   with `hq log/set/ref/addtodo/todo` calls (each tool call is another model round trip over
   the whole conversation; measured at 5–10% of a task session's tokens) but with a block at
   the end of its reply, which the Stop hook applies:

   ````markdown
   ```hq-update
   status: blocked
   next: wait for infra's token
   state: build is green; waiting on the token
   todo: @me send the token request
   done: rerun the suite
   change: merge #12 => merge #12 and #13
   log: picked plan v2 because it is cheaper
   chose: wrote the report in Chinese, since its readers are the team; English was the other way
   ref: PR #9 https://github.com/org/repo/pull/9
   workdir: /abs/path/it/started/working/in
   watch: https://jenkins.example.com/job/perf/4821/ ~12h => collect the numbers
   task: fix the chart colours => two series look alike => pick a palette
   to: T-034 => give the export button the new colours too
   background: the new colours are plan two, which colour-blind readers can tell apart
   task!: repair the daily report => it did not go out today => read last night's log
   ```
   ````

   Only the lines that changed. `todo` / `done` / `drop` / `log` / `chose` / `ref` / `workdir` /
   `watch` / `unwatch` / `wait` / `unwait` / `task` / `to` / `background` may repeat; `chose` (what the session settled without asking) is a log line
   written `[chose] …`, which the board lists for three days; `task: <title> => <background> => <first step>` makes a
   new card out of this one (below); `state` lines replace the card's Status (当前状态) section; `done` / `drop` match an
   open todo by its text (exactly — a todo already ticked is then a no-op — or else a substring
   that fits only one open todo). `change: <open todo's text> => <new text>` rewrites an open
   todo in place — same line, same owner unless the new text names one, same creation stamp — and
   logs `todo #N → changed (session): old ⇒ new` to HISTORY.md (reports skip that line). A todo's
   own text may hold an arrow: the split whose old part is an open todo wins. A change already
   made (the old text no longer open, the new one on the card — open or closed since — or in
   HISTORY.md), or one that changes nothing, is a no-op; a change into another open todo's text,
   to the template's placeholder, or of a todo also ticked in the block is refused.
   A `todo: @me …` from a session that repeats an open `@me` todo is refused (that line), naming the
   open one: both about installing from main (`install`/`安装`/`重装` with `main` or `install.sh`),
   both about reviewing or merging (the autoclose PR verbs) a `#N` / PR link they share, or the
   same `#N` / `ABC-12` names and text at least 80% alike (character-pair Dice). Different PRs
   with the same words are not repeats. `todo!:` adds it anyway; the same text again is skipped
   as before; todos closed or changed in the same block don't count; `@claude` and other owners,
   the board and `hq addtodo` are not checked. A `ref:` to one build, run or comment (a process link) goes to
   the task's HISTORY.md, not the card; `ref!:` keeps it on the card. `project: NAME` moves the task to an existing project — a
   name not in `hq.json` is refused, since only the user makes projects. A block holding just `touch` stamps the card when nothing
   changed. Only a block at the end of the reply counts, at the start of a line and outside any
   other fence; one shown mid-reply, or made of template placeholders (`<…>`), is an example.
   Keys take a full-width colon too, and one pair of quotes round a value is dropped.

   Line by line: the lines that can be applied are written, the others are not, and their
   problems (with candidate todos) reach the session. Sending a turn back makes the session
   re-read the whole conversation, so that happens once, and only when the block wrote nothing
   (not at the end of the reply) or its `status:` or `next:` line was refused; any other refused
   line, and an `hq-resolved` line not recorded, is told at the session's next prompt instead.
   A todo, log line or ref already on the card is never added twice, so resending lines is safe.
   If another Stop hook ends the turn
   first, everything waits for the next prompt. Card writes from hooks, the board and the CLI
   hold a per-card lock (`~/.claude/hq/state/locks/`). A turn that runs longer than two minutes
   without touching the card is reminded at the next prompt to bring the card up to date. So is
   one cut off that late by an interrupt or an API error, which fire no Stop hook: the entry in
   `sessions.json` still says `turn_open`, and the last thing the turn did in the transcript says
   whether it was cut off or still runs (a message sent meanwhile, an API error it got over). One
   still running keeps its `work_start`, so messages mid-turn don't restart the two minutes.

   `state:` lines replace the section together, so none is refused beside a good one (sent again on
   its own it would wipe the others): a heading or checkbox mark is taken off and the words kept,
   an empty or placeholder line is skipped. `state: #3346 in review` is not a heading. A session's
   `todo:` with no `@owner` becomes `@claude`'s; one already open with that text, whoever's, is not
   added again.

   **What changes on the card meanwhile reaches the session.** Its entry keeps the card as it last
   knew it (`card_seen`: status, next, a hash of the status section, the open todos). At its next
   prompt it is told, once, what differs: a todo ticked, dropped, added, reworded or given to
   someone else, a new status, next or status section — by you on the board, another session, or
   HQ itself (autoclose), or an `hq` command the session ran. At most 10 lines and about 3000
   characters. What its own `hq-update` changed is not repeated; what you changed while its turn
   ran is. When both set the same field, the reply's value is on the card, and the session is told
   what it replaced (`card_notes`). The move from `waiting-on-me` to `active` is left out when the
   same prompt brings your answer or a ticked `@me` todo.

   **The turn's echo.** The Stop hook also shows the user one line (a `systemMessage`, which
   the session does not see) of what the turn's blocks did: the status change (including the
   automatic ones), which fields and how many todos, logs and refs were actually written (a
   repeat counts nothing), new asks by id, answers recorded — and what was refused or dropped,
   with the first reason and whether the session was sent back or hears at its next prompt;
   also the write-back guard. A renamed ref counts as updated, not added; the log line a
   `project:` move adds itself is not counted. A reply with no hq block at its end (examples
   mid-reply don't count) and nothing wrong prints nothing; a trailing block that changes
   nothing — `touch`, a repeat, template placeholders — says "nothing new on the card". The
   words follow the project's language (`lang` from PROJECT.md headings); a task with no project
   uses its card's headings. The echo never raises: it can't cost the turn its `decision`. E.g.
   `HQ T-012: status active → waiting-on-me, next, +1 todo, ask T-012.5`.
2. **Questions to you are tracked.** When Claude is blocked on an answer only you can give — a
   choice with no sensible default, a requirement it doesn't have, a go-ahead for something
   outward-facing or hard to undo (merge, push, publish, an install that restarts what you use) —
   it ends its reply with a block:

   ````markdown
   ```hq-asks
   - Approve plan v2 (Neo4j first, graph500 scale 22/24/26)?
   - Ask Robin which dataset the prospect used
   ```
   ````

   The Stop hook files each item as an ask (`T-012.3`, `T-012.4`, …). With list items in the
   block, only a line starting at column 0 with `- `, `* ` or `1.` starts a new ask; every other
   line (options `a)` `b)` under a question, an indented second line) joins the one above. A
   block with no list items is one ask a line. Reading the ledger, picking the next id and
   appending hold the card's lock, so Stop hooks of several sessions asking at once never share
   an id. Unanswered asks are shown on the board until you respond — an ask you skipped is
   never treated as "no". A session is told the open asks when it starts; after that a prompt
   carries only the ones it hasn't been told of (another session's, or one you put off with
   Later), never the same list again (`asks_seen` on its entry in `sessions.json`).

   A choice lists 2–6 options right under its question — letters in a row from `a)` (`a.` and
   `a）` work too), the recommended one marked `(recommended)` or `（推荐）`, a meaning after `: `,
   `：` or ` — `, and `(pick any)` / `（可多选）` at the end of a question that takes several:

   ````markdown
   ```hq-asks
   - Which index?
     a) btree: fast range scans (recommended)
     b) hash: equality lookups only
   ```
   ````

   `hq board --json` gives such an ask an `opts` field (`question`, `multi`, and `options` of
   `key`, `label`, `desc`, `rec`), and the board shows the options as buttons; with any other
   text after the options, or with neither mark (a yes/no question may list what it does), the
   ask has no `opts` and shows as plain text. A separator inside `code` doesn't split a label. The rules ask Claude
   for 2–4 options with the recommended one first.

   What is *not* an ask, as the protocol tells the session: something for you to do or try —
   play-test, try out, look over, verify, review, install, send — is an `@me` todo saying what to
   look at, and the session carries on without waiting (you tell it in chat if something is off);
   so is "does it feel right?" once something is built. A go-ahead for the next step of work you
   already asked for, when it is local and easy to undo, isn't asked: it is done. A choice with a
   sensible default is taken, said in the reply and logged.

   **Status follows the asks, between `active` and `waiting-on-me`.** A reply that opens a
   new ask without a `status:` line puts an `active` task at `waiting-on-me` (so does taking back
   an answer, or the tick of an `@me` todo, with Undo). Once nothing is left on you — no open ask
   (a snoozed one is still open), no open `@me` todo and no legacy `waiting_on_me` — answering an
   ask (board, `hq ask resolve`, an `hq-resolved` block) or ticking off / dropping an `@me` todo
   (board, `hq todo`, `done:` / `drop:`) puts a `waiting-on-me` task back to `active`; other todos
   don't. A status written in the same reply (and applied) wins, and a reply's blocks are
   weighed together, so one that ticks the last `@me` todo and asks again just stays waiting.
   A session's new ask (no `status:` written) also moves a `blocked` task to `waiting-on-me`; a
   new `@me` todo doesn't — the session rules ask for `status: blocked` when all that is left
   waits on someone else, `@me` todos for afterwards included (each opening with what it waits for:
   with an open ask or an `@me` todo to do now the board shows the task in Needs you, or in Running while a session works on it). `done` and `abandoned` are never changed automatically, and
   `blocked` only by a new ask. Each move is logged on the card with `(auto, <via>)`.

   **A reply can't close its task over an open question.** When a session's `hq-update` says
   `status: done` (or `abandoned`) on an open task that still has an open ask — often a last one
   asked in that same reply ("delete the old worktrees?") — the close is held: the task goes to
   `waiting-on-me`, the card gets `closing: done`, and the session's entry in `sessions.json` a
   `held` mark (`{task, status, at, seq}`). Closing at once would have the board stop the session (its
   "Finishing a task" setting) and the answer would reach no one. Only that session releases it,
   at the end of a turn with no ask open that began with every answer given since the hold in
   hand — answered in its own reply, or delivered to it (`delivered`) before the turn started;
   a No (`drop` / `archive`) needs nothing done. Releasing marks the session finished, as a close
   in the reply itself would. A turn on something else, or another session on the task, never
   releases it. A No given on the board or with `hq ask resolve` closes it at once when the
   holding session isn't running and no Yes since is still waiting for it. A task already done or
   abandoned is never reopened to hold a close. A status written outright — another `hq-update`
   status, `hq set`, the board — drops `closing`.

   **A task closed outright takes its open questions with it.** When a card's status moves from
   open to `done` or `abandoned` by any write that isn't held (the board's Done / Abandon, `hq set`,
   an `hq-update` on a task with no open ask), each ask still open is resolved `drop` with `via:
   task-closed` and a note saying so — never delivered to a session (only board answers are), and
   no longer on the pet's badge or in Needs you — and the card logs `withdrew open ask …`. Moving
   the task back to an open status reopens exactly those asks (`reopened ask … withdrawn when the
   task closed`); one answered by hand stays answered.

   **The card itself comes along at session start**, so the session needn't spend a round trip
   reading it: it is shown, and the protocol says so, when the card is at most
   5000 characters and all of the start's context fits in 9800 (Claude Code keeps hook context
   up to 10,000 characters inline). Then the todo lists below shrink to their instructions, the
   todos being on the card above. Otherwise the protocol says to Read the card, as before.

   **What stands on the card comes before the rules** (`start_context()`): whose task it is, the open asks
   and the reviews that wait, the card or its todo lists, what became of its drafts, the project's brief,
   the preferences, where the history is, then the protocol. Of a longer context Claude Code shows the
   first 2,000 characters and a file path, so what is cut is what every session is told alike. When it doesn't
   fit in 9800, the todo lists are cut to 1000 characters each, the drafts to their number, then the lists to 400;
   when that is too long as well, its first lines say to read the whole file. The rules themselves are held to
   a length by `tests/test_start.py`: a new one has to make room for itself.

   **The card's open todos come along at session start.** SessionStart — for every source:
   `startup`, `resume`, `clear` and `compact` — appends the card's open `@me` todos (to tick one
   seen done, or `change:` it rather than add a near-copy) and then its open `@claude` todos to the
   context, each exactly as written on the card (each list capped as below); for the `@claude` ones with the instruction to check them against how
   things stand and tick finished ones with `done: <text>` / drop obsolete ones with
   `drop: <text>` in the next `hq-update` (after a compaction it adds that the list is the card's,
   not the session's memory of it). At most 20 todos and 2000 characters of todo text: the newest
   that fit are listed, in card order, and a last line counts the older ones left out. A session
   bound from the board gets the same list once with its first prompt; ordinary prompts never
   carry it (UserPromptSubmit stays small). The board's **Tidy todos** asks for the same check
   mid-session, and its message carries the list itself (same cap), since the one from the start
   may be stale or compacted away. `@Claude` and `@Me` count as `@claude` / `@me`.
3. **Every ask gets one of four answers:**

   | Answer | Meaning |
   |---|---|
   | `do` | yes / here is how (note says how) |
   | `drop` | won't do, stop tracking |
   | `later` | not now — the ask stays open, hidden until tomorrow (`later until 2026-12-05`: until then) |
   | `archive` | I don't have the context to answer — park it |

   On the board an ask is answered in words: what you write in its box is the answer (`do`, the
   note), and sending it empty is Yes, as suggested (`do`, no note). **✕ No** is `drop`; behind
   **⋯** are **Later** — not a resolution: the ask stays open, hidden until tomorrow (`hq ask
   snooze`, `--until` to pick the time), and the session is told you'll answer later — and **No context** (`archive`).
   There is also **⋯ → To todo**, for an ask that is really something you
   will do yourself: it becomes an `@me` todo on the task and the ask closes. Sessions are told
   to file such things as todos in the first place — an ask is only for a question they need
   answered before going on.

   `later` is the board's **Later** under another name, not a resolution: from the chat
   (`- T-012.3 later: Ping is out` or `- T-012.3 later until 2026-12-05: …` in `hq-resolved`) or
   `hq ask resolve T-012.3 later [until DATE] [note]`, it writes a `snooze` event (with the note,
   shown under the question and to the session), so the question comes back instead of being
   closed for good. `until` takes a date or a time (`2026-12-05`, `2026-12-05 09:00`, with or
   without an offset); on any other answer, or with no date after it, "until …" is just the note.
   Only an open ask can be put off, and being still open, it keeps a close held for questions
   held — closing over a question needs `drop` or `archive`. Asks closed as `later` before this
   stay closed.

   An `hq-resolved` block is one answer a line (an indented line without an ask id continues the
   note above). A line that can't be read, names no ask, or writes `later until` with no date is
   not dropped: the session is told those lines at its next prompt (the rest are recorded) —
   not sent back, which would cost a turn over the whole conversation. A reply whose only
   `hq-update` block has text after it is sent back — taken for an example, it would otherwise
   be skipped without a word.

   Only the board changes an answer in place (`--via board`): a second answer from a session
   would replace the user's own words. A session sent a board answer often writes it down again,
   so a line on an ask that is already answered is left out quietly — nothing to correct, the
   turn is not sent back — when it has the same resolution, puts it off (`later`), or the answer is
   one the user typed on the board (recorded as `do`: the session's line is its reading of those
   words, `drop: not removing it` for "don't remove it"). A different answer to a quick Yes / No
   or to one a session recorded is told back at the next prompt (the answer stands; the user can
   change it on the board), and so is one on an ask withdrawn when its task was closed (it would
   be lost). `hq ask resolve` on an answered ask fails and says to `hq ask reopen` it first (as the
   board's Undo does). An ask continued to another card, once or several times, is answered (and
   checked) where it is now.

   Answer in chat (Claude records it with an `hq-resolved` block) or on the board. A board
   answer is typed straight into the asking session when it is live in Orca, iTerm2 or Terminal, or is a background
   session between turns ("send now"); otherwise it is delivered at the start of that session's next turn. With several
   sessions on one task, an answer reaches only the session that asked — the others are not
   told, so they don't act on it too; if the asker has ended or left the task, the next session
   on it to start a turn takes the answer over. Which session was told is recorded on the ask
   (a `delivered` event in `asks.jsonl`), so unbinding a session never makes its answer go out
   again. "Ended" is read from Claude Pet's session records; without the pet installed, an
   asker keeps its answers until it is unbound.
4. **Drafts are not done.** A message Claude drafted for you to send becomes an `@me` todo
   until you tick it.

HQ no longer has standing grants ("Yes, always" on an ask, `hq grant`). What they left behind is
tolerated: an ask a session still ends with `[grant: …]` (or `[授权：…]`) is recorded without it, and
an old `## Grants` / `## 授权` section on a card or in `PROJECT.md` is left as it is and not read
(in `PROJECT.md` its heading still ends the section above it). A `state:` line that is a heading
loses its `#` marks, so an `hq-update` can't open a section of its own.

### Todos

```markdown
- [ ] @me send the reply to Atul         ← yours: shows under "your todos" on the board
- [ ] @claude rerun on build 81599
- [ ] @Robin restart the qebot pod     ← waiting on someone else
- [x] done   ·   - [-] dropped
```

Each carries a stamp: when it was written, and the date you gave it, if any —
`<!--t:2026-12-22T13:28:27+08:00 due:2026-12-25-->` (due that day) or `later:2026-12-29` (out of the
counts and lanes until then). `hq todo T-012 2 date --due DAY | --later DAY` sets it, one replacing
the other, and removes it with neither. `hq board --json` gives them as `due` / `later`.

### A task out of a task: `task:` and `hq new --from`

A `task:` line in an hq-update, `hq new TITLE --from T-012`, and **+ New task from this** in the
task window make a card in the same project and first workdir (unless others are given; the main
checkout for a git worktree), with `from: T-012` in its frontmatter. That line is the only record of the two belonging together; the
board finds a task's own spin-offs by looking for it. `hq continue` and `hq finish --move` write it
too. An open card from the same task (or from the cards it was continued from) with the same title is
not made again; one reply makes at most
three. A card from a `task:` line isn't put in Focus and no session starts on it; both cards get a
log line, the user sees the new id in the echo line, and the session is told it at its next prompt.

`task!:` also has a session started on it; the background and the first step are then required, and
the card goes in Focus. hq writes the request to `secretary/starts.json`; the pet, which looks when
hq's files change, runs `hq starts take --json` (the next request, handed out once; one older than 30 minutes (12 hours for `hq new --start`), without a
folder, or whose card has had a session since comes back as `refused` and is logged on the card), opens a session where the
board would, and runs `hq starts failed T-034 WHY` when it can't. `secretary/starts-taken.json` keeps
what was handed out for 10 minutes, so that a repeated line doesn't ask for a second session.
`hq unbind --unstarted` takes a session that never opened off its card as well.

`background:` lines go under the `task:`, `task!:`, `to:` or `to!:` line they are for, one thing a line,
and become bullets in that card's `## Background` (`## 背景` on a card with Chinese headings), a section made before
the status when there is none; under `From T-012 (<day>):` when handed over. A line that is there already isn't
added again; when the line above is refused, its background is too. A list right under a bare `background:` counts as well. `hq continue` takes the section along.

`hq split T-012 2 [--text TEXT]` (the board's **⋯** on a todo) makes todo #2 a task from this one, with
its words as `next:`, and rewrites the todo as `once T-034 is done, check: …`. Any open todo that opens
by waiting for a task (`once T-034 is done, …`, `T-034 完成后，…`) is watched like one that names a PR; a PR it names as well is
watched once that task is done.

### One task and another: `to:` and `watch: T-034`

`to: T-034 => [@owner] text` adds `- [ ] @claude text (from T-012)` to that card (（来自 T-012） for
CJK text) and a log line to this one. Refused: a task that isn't there, is closed, or is this one; a
card continued elsewhere leads to the new one; the same open todo isn't added twice. When a live
session is on T-034, `watch.json`'s `handed` list holds the message, and `hq watch run` / `pending`
give it to the pet along with watch results, for a day, to that session only. It says another
session wrote it, and that this is no go-ahead from the user. Only `@claude` todos are told.

`to!:` does the same and, when no session is running on T-034, asks for one as `task!:` does, though that task
may have had sessions before (`starts.json` keeps the todos as `what`, which the new session is told to do;
a second one before it starts joins them). Only for a `@claude` todo, and at most 3 sessions a reply, `task!:` included. A todo that
is done or dropped there already isn't handed over again.

A session stays on its open task: `hq bind T-034` run inside it changes nothing, exits 1 and says how to hand the work
over, unless given `--move`. `--session ID` (the board, resuming) moves without asking; the board's own picker
warns first.

`watch: T-034 [~2d] [=> what to do then]` (or `hq watch add T-012 "T-034 => …"`) waits for a task: its
card is read at each look, `done` and `abandoned` are results, and a task continued on a new card is
followed there. One reopened before the result was told isn't told, and the wait goes on. Refused when
T-034 waits, directly or through others, for this task.

### Closing a task with todos open: `hq finish`

`hq finish T-012 [--status done|abandoned] [--move TEXT]… [--drop TEXT]… [--done TEXT]… [--title T]
[--json]` settles the open todos named by their text, then sets the status. All of them are checked
before anything is written. The moved ones go, as they are written (owner, time, date), to one new
card titled `<title> (follow-up)` / `（后续）` with the task's project, folders, refs, lead and watched
links; they are `[-]` on the old card, and each card's log names the other. The new card takes the
old one's place in Focus. Without `--status` it settles what a closed card was closed with. The
board asks for each todo when you close a task, and calls this.

### Cleaning up worktrees: `hq worktrees`

Working in a git worktree per task leaves a folder behind each time, mostly build output.
`hq worktrees scan` looks at the linked worktrees of every repository that a card's workdirs or a
project's paths name, and sorts them; `hq worktrees [list]` shows the last look (`--json` for the board):

| Group | Means |
| --- | --- |
| Can go (`ok`) | its commits are in the default branch (as last fetched) or in one of your merged PRs, nothing is uncommitted, its tasks are closed, no program runs in it, and what git ignores in it can be made again |
| Look first (`look`) | it holds ignored files found nowhere else, commits that aren't merged, tracked files git was told not to look at (`skip-worktree`), or nothing says what it was for (no PR of its branch, no card) |
| In use (`use`) | an open task or PR, uncommitted changes, a rebase, merge or bisect half done, a program running in it or from it, commits on no branch, another worktree inside it, submodules (git won't remove those) |
| Kept (`keep`) | locked with `git worktree lock` |

A worktree belongs to a card that has it as a workdir, or whose number is in its folder's or
branch's name (`app-t194b`) and that works in the same repository. PRs are read with `gh` (your own,
the latest 500). "Can be made again" is a list of build and cache names (`WT_REGEN_RE`), matched
on the last part of the path as git names it (an ignored `.env` in a tracked `build/` isn't one), compiled
programs, links, and files identical to the main checkout's. Worktrees in a session's scratch folder
(`/tmp/claude-…`) are left out.

- `hq worktrees remove PATH… [--look]` looks at each again, then runs `git worktree remove`, never
  with `--force`. Branches stay. One to look at needs `--look`; the board passes `--sig`, what the user was
  shown, and one that reads differently now, or whose held files changed, is left. So is one with something
  in it that can't be deleted. Entries of folders moved or deleted by hand are not pruned.
- `restore PATH` checks a removed one's branch out in the same place again (removals are remembered
  for 30 days); files git ignored don't come back.
- `keep` / `unkeep PATH` locks and unlocks it. `fine` / `unfine PATH`: the ignored files it was held
  back for may go in every worktree of that repository (`--file F`: only these of them).
- `scan --task T-012` looks at one card's; `scan --older 24` only looks when the last look is older
  than that many hours, or a task it found open was closed since. Claude Pet runs that every 15
  minutes; it only looks. Settings → Sessions turns it off.

### Card budget: HISTORY.md and `hq continue`

Every session that starts on a task reads its card, so the card keeps what is in use now and the
rest moves to `HISTORY.md` beside it on every write (`enforce_budget`; nothing is deleted):

- closed todos past the 5 most recently closed (`CARD_KEEP_CLOSED`; when a todo closed comes from
  its tick record);
- todo ticks (`todo #3 → done (board): …`), written straight to history;
- log entries past the newest 20 (`CARD_KEEP_LOG`);
- process links (`process_ref`): one Jenkins build, one GitHub Actions run, a comment on a GitHub
  PR / issue or a Jira issue, or a URL matching a regex in `hq.json`'s `"process_links": […]`
  (searched in the full URL). A ref starting with `! ` (the key mark) is a key link whatever it
  points at: `hq ref pin T-012 <url>` and an `hq-update` `ref!:` line write it that way, and the
  board's Add pins. The board's `processRef` is the same test — keep them in step.

```markdown
# T-012 — history

<!-- What no longer fits on TASK.md (the card budget): … Oldest first. -->

## Links
- Build 41 https://jenkins.example.com/job/x/41/

## Todos
- [x] @claude rerun on build 81599 <!--t:2026-11-20T10:00:00+08:00-->

## Log
- 2026-11-20 10:31:02: todo #2 → done (board): rerun on build 81599
```

`hq board --json` gives each task `history` (`log`, `links`, `todos` as parsed todos) and
`historyInfo` (counts and path); the board merges them back in — log by time, history todos
read-only among the finished ones, process links folded in a last **Process** group with ↑ (pin).
A closed todo (on the card or in HISTORY.md) also carries `closed`: when its latest done/drop tick
was logged (null when it was closed by editing the card); the board lists the latest closed first.
A starting session gets one line saying how much history there is and where. `hq ref remove`
removes the link from HISTORY.md too and prints `{"removed": […], "history": […]}` ("history" only
when any went from there); `hq ref restore` puts both back. Over 16 KB, 30 links or 30 todos is
still flagged `card over budget` by `hq status`.

`hq continue T-012 [--title TITLE] [--json]` carries an open task on in a fresh card: the title's
date (`2026-11-20`, `2026/11/20`, `Nov 20[, 2026]`, `2026 Nov 20`, `[2026年]11月20日`) becomes today's,
else ` (cont. MM-DD)` is appended (`（续 MM-DD）` for a title with CJK). Goal, Status, the open todos
as written (an open sub-todo of a closed one comes unindented; checklists in Goal/Status are not
copied twice), refs, next, a non-active status, project, lead and workdirs come along; both logs point at
the other; the old card becomes `done` with `next: continued in T-new` and its Focus place goes to
the new card. Sessions bound to the old card are rebound (their next prompt says so). Open asks
move to the new card under new ids: the new card's `asks.jsonl` gets an `open` event with
`moved_from`, the old one a `{"type": "move", "id", "to"}` event, and the old ask reads as state
`moved`; `hq ask resolve` on an old id resolves the new one. `--json` prints `{"from", "to", "path",
"title", "todos", "sessions", "asks"}`, `asks` being `[{"from": "T-012.3", "to": "T-031.1"}, …]`. The
board's **Continue today** button runs it.

## Projects

A project is a line of work, not a directory: a **goal** with an end ("ship hq-v2") or a
standing **duty** ("customer RCAs"). A task belongs to one project (the card's `project` field);
its workdirs say where it is worked on, which is a separate thing — one repo can serve many
projects, and one project can span repos.

`hq.json` lists the projects — name, board order, and directories. The directories only
suggest: a task with no project gets the one of its workdir when it is created or a session is
bound (the deepest match wins). Give directories to repos that belong to one project; leave
shared repos out, and tasks started there stay in "No project" until sorted. `auto` sorts every
task that has no project by its workdirs.

On the board all of this is on Projects & duties: ＋ New project / ＋ New duty (with an optional
default directory), drag a card to reorder, and on a project's page rename it (Details → Name),
add or remove its default directories and delete it (its tasks move to another project or none
first); the list has Assign by directory (`auto`).

What the project *is* lives in `<root>/projects/<name>/PROJECT.md` (`hq project add` writes one
from `templates/PROJECT.md`; projects without one still work):

```markdown
---
name: perf                 # the short id: cards' project:, the folder, the CLI
title: 性能基线与回归        # the display name
kind: goal                 # goal = has an end · duty = a standing responsibility
status: active             # active | paused | done | abandoned (a duty: active | paused)
due: 2026-12-19            # a goal's deadline
parent: qa-oncall          # a goal can sit under a duty (only a goal, only under a duty)
phases: ["Design", "Build", "Ship"]   # a goal's phases, in order; a card's `phase:` picks one
auto: ["github-review"]    # a duty's switches for work that comes in by itself:
                           #   qahub-ci | github-review | jira-filter (github-review makes
                           #   tasks, set up in Auto intake; the others make nothing yet,
                           #   and the board doesn't show them)
jira: ["QA-9397"]          # epics it tracks
fixVersions: ["4.2.7"]
updated: 2026-11-23
---

## Goal                    ← or 目标 / 职责范围
## Out of scope            ← or 不管: what it leaves to others
## Done when               ← or 完成标准; a duty's is "Healthy when" / 健康标准. One `- ` line
                           #   per criterion, `- [x] ` once it holds (the board ticks them)
## What it remembers       ← or 它记得的: a duty's rules for PR reviews, see "What a duty remembers"
## Templates               ← or 常见的活: a duty's kinds of recurring work, see below
## Auto intake             ← or 自动来活: how a duty's sources make tasks, see "Work that comes in by itself"
## Brief                   ← or 简报: given to every session on one of its tasks
## Log                     ← or 决策记录
```

Headings are read in either language, or both (`## 目标 / Goal`). A section runs to the next
Goal / Out of scope / Done when / What it remembers / Templates / Auto intake / Brief / Log heading (or an old Grants one), so other `##` headings (a brief's own
`## Commands`) stay inside it — and inside a Brief, so do Out of scope, What it remembers, Templates and Auto intake headings
(sections that came after briefs: a brief's own `## Templates` is not cut off). A second heading
of a section (a Scope after a Goal) reads as more of it, and the next write of that section folds
it into the first. Older files' `不管：…` / `Out of scope: …` lines in the goal read as the
out-of-scope section, and move there on the next section write. A log line written to a file
whose last section isn't its Log (`hq project check`, a rename) gets a Log heading first. Two projects whose names differ only in case are refused: on
macOS they would be one folder.

**The brief.** A session bound to a task whose project has a non-empty Brief is told, whenever
it starts (SessionStart of any source, and `hq bind` from inside it): the project, its kind, due
date and status, the first line of its goal, and the Brief — background, conventions, commands,
pitfalls — whatever repo the session works in. The brief is capped at 2000 characters (past that
it is cut, pointing at PROJECT.md). `sessions.json` keeps a hash of what each session was given;
UserPromptSubmit gives it again only when it changed (any of those parts was edited, or the task
moved to another project), and says so when it is gone (emptied, the file removed, or the task
moved to a project without one). HTML comments and lone `<placeholder>` lines from the template
are not passed on. `hq project brief NAME` prints exactly what sessions get.

With the brief comes the user's **Preferences**: the `## Preferences` (or `## 偏好`) section of
`<root>/secretary/profile.md`, HTML comments left out, capped at 1500 characters. It is told the
same way and in the same text, so editing it is announced once to every bound session at its next
prompt. The secretary's own session isn't told it (it reads the whole profile). The secretary
proposes the rules from the user's answers (Reports, below), and the board offers those said in a chat (`hq prefs`, next). A PROJECT.md that
can't be read is treated as missing, and a hook never fails a turn: an error goes to stderr.

**"From now on, too?"**: when a prompt in a bound session holds a sentence that sounds meant for good
("以后都…", "from now on …": fixed words, no model), UserPromptSubmit keeps it in `<root>/secretary/wishes.json` as `P-1`, `P-2` …
unless it was offered before or the Preferences say as much; not when it is a question, pasted, in a prompt over 1500 characters, or there is no
`profile.md`. The board shows the newest 5 for 14 days (`prefs` in `hq board --json`) and nothing is written until the user picks:
`hq prefs keep P-1 [TEXT]` adds the line to the Preferences (refused when they would pass 1500 characters), `project` to the project's brief (refused past the 2000 characters a session is given),
`once` writes nothing, `undo P-1` takes the line back out (refused when it was edited since). `hq prefs [list]` shows the offers. All but `list` is refused in a session.

```
hq project list [--json]                    # open / done / on-you counts, kind, status, due;
                                            #   "[no PROJECT.md]" if none
hq project show NAME [--json]               # the file, plus task counts: open, done, done in 7
                                            #   days, waiting on you (open asks + @me todos)
hq project brief NAME
hq project add NAME [--kind goal|duty] [--title T] [--due YYYY-MM-DD] [--parent DUTY] [--path DIR]
hq project set NAME kind=duty status=paused due= title="…" jira=QA-1,QA-2 fixVersions=4.2.7
                    parent=DUTY phases=Design,Build auto=github-review
hq project section NAME goal|out|done_when|templates|intake|brief [TEXT]   # no TEXT: stdin; a missing
                                            #   section is made, in the file's language
hq project check NAME N [done|open]         # tick criterion N (1-based) of done-when; logged
hq project paths NAME DIR…                  # replace its directories
hq project rename OLD NEW                   # every card, hq.json, and projects/OLD/ follow
hq project remove NAME --to OTHER|''        # its folder goes to projects/.removed/, not deleted
hq project auto | order NAME…
hq project icon NAME [FILE|EMOJI|none]      # its icon on the board: a PNG/JPEG/WebP picture (≤ 64 KB),
                                            #   a short text, or none (drawn from the name); no 2nd arg: show
```

A project's **icon** sits by the id on its tasks' cards on the board, with the project's colour down
the card's left edge. A picture is kept as `projects/<name>/icon.png` (`.jpg`, `.webp`) beside
PROJECT.md; a text (an emoji or a letter or two, ≤ 8 characters, no spaces, quotes, slashes, `#:<>&`) as
PROJECT.md's `icon:` field — checked again when read, so one written by hand that hq wouldn't take is
not shown. `file:PATH` / `text:TEXT` say which outright (the board's way); else an existing file is a
picture. `none` (back to the drawn one) makes no PROJECT.md for a project that has none. Setting
one removes the other; both follow a rename. Only `hq board --json` gives each project `icon`: `{image: a
data URL, v}`, `{text}`, or null — the board then draws one from the name.

Sections can be edited in PROJECT.md directly, with `hq project section`, or with ✎ on the
project's page on the board. Only a goal sits under a duty; a duty with goals under it can't
become a goal, and renaming or removing a duty moves its goals along (or frees them).

**Templates** ("common work") are a duty's kinds of task that come up again and again:

```markdown
## Templates
### triage
title: Triage {date}       # {date} / {日期} and {week} / {周} are filled in; {date+1}: the day after
goal: Go through today's failures
- [ ] @claude list the new failures
```

`hq new --project NAME --template triage` makes a task from one: its title (unless one is
given), goal and todos. A recurring job on the Helpers page runs that command on a timetable
(the board's "Recurring" box on a duty's page writes it, and Helpers → Duty officer lists them all).

`--start`, with a template, also asks the pet for a session on the card (`secretary/starts.json`, as `task!:`
does, with `"timetable": true`: good for 12 hours instead of 30 minutes). Its prompt has it do the open
`@claude` todos from the top, stop at the first open `@me` todo, leave a todo with a later day for that day,
and set the card to waiting on the user. While an open card of the project has that title, none is made; if that one never
had a session, one is asked for on it. With no folder to start in, the command fails (the card is there).

`hq new` also takes `--goal` (the
card's Goal), `--phase` (the card's `phase:`; `hq set ID phase=…` changes it) and `--no-focus`.

`hq board --json` gives each project its PROJECT.md fields (`defined` says whether there is
one; also `parent`, `phases`, `auto`, `out`, `criteria` [{i, text, done}], `templates`
[{name, title, goal, todos}], `intake` ({source: {repos, workdir, run, permissions, done, focus,
title, goal, prompt, problems}}), `lang` (zh when its headings are Chinese) and `raw`, each section's text as written, comments and all — empty
for one holding only the template's hints) and `stats`, and each task a
`repo`: the git repo of its first workdir that still exists (else its first), a worktree counted
as its main repo (through the worktree's `commondir`, so bare repos too). `done_7d` goes by the
card's `closed` date — written when a task becomes done or abandoned — not `updated`, which any
later log line moves. Closing a task also writes `closed_at`, the moment, to the
second. Each task also has `lastActive`: the later of its newest timed log line (card or
HISTORY.md; date-only lines don't count) and `closed_at` (`closed` on older cards), else
`updated` — what a project page's Finished list orders by, newest first, then by id.

## Categories (retired)

Projects and duties group tasks now. New cards get no `category:` line, the board neither shows
nor edits one, and the quick-note sorter doesn't pick one. A `category:` already on a card stays
as it is; `hq continue` carries it over.

## Resources and link rules

`refs` on a card holds related tickets, PRs and docs (`hq ref add T-012 "<title> <url>"`, or just a
ticket like `QA-123`); bound sessions are asked to record a short title plus the full URL, and the
board shows the title (cut to a few words). A card lists each link once, keyed by a canonical URL
(`ref_key` / `canonical_url` in `hqlib/refs.py`; the board's `refKey` / `canonicalUrl` in `board.js` are
the same rules — keep them in step):

| URL | Canonical form |
|---|---|
| GitHub (any host containing `github`) `…/<owner>/<repo>/pull/<n>` or `issues/<n>`, plus anything after it (`/files`, `/commits/…`, `?…`, `#diff-…`) | `…/<owner>/<repo>/pull/<n>` (or `issues/<n>`) |
| GitHub, a link to one comment (`#issuecomment-<n>`, `#discussion_r<n>`, `#pullrequestreview-<n>`, `#r<n>`) | kept as written: a comment is its own entry, not merged into the PR |
| Jira `…/browse/KEY-123` with any query, fragment or trailing path | `…/browse/KEY-123` |
| Jira `…/jira/…/KEY-123`, or `…/jira/…?…selectedIssue=KEY-123` | `…/browse/KEY-123` |
| Jira, a comment (`focusedCommentId=<n>` or `#comment-<n>`) | `…/browse/KEY-123?focusedCommentId=<n>` |
| Jenkins `…/job/<a>[/job/<b>…]/<build#>/<console, testReport/…, artifact/…>` | `…/job/<a>…/<build#>` (a job URL without a build number stays as it is; on a host without `jenkins` in its name only Jenkins' own pages after the build number count, so `…/job/engineer/123/apply` is left alone) |
| anything else | as written, `#fragment` included (`#L10`, `#/runs/2`, `#Heading` point somewhere else) |

Scheme and host compare in lower case, and a trailing `/` or `).,;:` never counts. A ref with two or
more URLs, or none, is matched by its whole text (whitespace collapsed). Entries with the same key
merge into one, at the place of the first: its URL rewritten to the canonical one (an entry with
no other of its key is left exactly as written), its title that
of an entry whose URL already is the canonical one (the newest such — so a PR's title can move on
from open to merged), else the newest entry's. `hq ref add` and an `hq-update` `ref:` line merge
this way (resending the same block changes nothing), and removing one removes every entry with that
key, whichever view of it you name. The board applies the same merge when it shows a card written
before these rules. `hq ref remove` prints what it removed as JSON
(`{"removed": [{"i": 0, "ref": "…"}, …]}`), and `hq ref restore T-012 '<that JSON>'` puts every entry
back at its old place — the board's Undo after ✕ does this. The board shows them under **Links**
(Resources) in the task's right rail, grouped by source — GitHub, Jira, Confluence, Jenkins, Other —
newest first, five per group before "N more". Shorthand becomes a link through `links` rules in `hq.json`, tried in order:

```json
"links": [
  {"match": "^([\\w.-]+)#(\\d+)", "url": "https://github.com/your-org/$1/pull/$2", "kind": "pr"},
  {"match": "\\b([A-Z][A-Z0-9]+-\\d+)\\b", "url": "https://your-site.atlassian.net/browse/$1", "kind": "ticket"}
]
```

`kind` is `ticket`, `pr`, `doc` or `link`. Works for any tracker — Linear, GitHub Issues, Jira.

## Workdirs

A task's `workdirs` fill themselves: binding a session to a task adds that session's directory
(not your home folder or the task root). You can also type one when creating a task.

## Focus, Projects & duties, Needs you

The board opens on **Focus**: the tasks you keep in view, in four columns (Needs you, Running, Ready,
Blocked), each with its asks, open todos and sessions, and a ⚠ line for each `hq status` flag. New
tasks join automatically. What you put aside comes back by itself. All of it is in `<root>/focus.json`, written under a lock:

```json
{"focus": ["T-012", "T-007"],
 "parked": {"T-031": {"how": "news", "at": "…"}, "T-032": {"how": "date", "until": "2026-01-09", "at": "…"}, "T-033": {"how": "hand", "at": "…", "asked": "2026-01-05"}},
 "back": {"T-012": {"why": {"en": "…", "zh": "…"}, "at": "…"}}}
```

- `hq focus [add|remove|order T-012 …]`: the list (`order T-3 T-1 …` sets its order). An older per-day
  file carries its latest day's list over.
- `hq focus park T-012 [--how news|date|hand] [--until YYYY-MM-DD]` puts one aside. `news` (the default):
  back when something it watches has a result or an answer, a session asks something new, a todo of yours
  comes due, or the card gets a new one for you; `date`: back that day; `hand`: when you take it back (`hq focus add`). The board goes through
  those with nothing to bring them back once a week (`hq focus keep T-012`: still aside). It needn't be in Focus first.
  `hq focus undo T-012` takes the last `park` back: to its place in Focus, to how it was put aside before, or to neither.
- A question asked after its task was put aside counts in Needs you and in the pet's number whatever `how` says; those
  open before that don't until it is back.
- A `focus.json` that can't be read shows as an empty Focus and is left alone; the next change to Focus keeps it as
  `focus.json.damaged` and starts a new one.
- Each `hq board --json` and `hq watch run` settles it (`aside.py`): what has news or whose day has come goes to the
  front, with the reason in `back` for 3 days (`hq focus seen T-012` once read). Nothing is put aside by itself: a
  task that waits for others stays in Blocked. (Where an earlier version did so, `"auto": true`, or put one aside to
  make room, `"why": "swap"`, the first look takes it back in.)

**To review** is what others ask you to look at: the review queue (below) and the cards with `review: pr`, `doc` or
`other` in their frontmatter. A card `hq intake` made for a PR is one without that line; `review: no` makes it a task
of your own. They stay out of Focus unless you put them there. `hq intake add "LINK, WORDS OR T-012" [--lang en|zh]` makes such a card, with no
session, or marks the open card that has the link; for a PR the queue lists already it says so (`{"listed": …}`). **Projects & duties** is every
project and duty: a card each naming the tasks waiting on you and the ones running, and a page
each with its lanes, PROJECT.md sections, criteria, phases, templates and recurring jobs (the
guide has the details); while the board's filter is on, it lists every matching task, closed
ones too. **Needs you** is every unanswered ask and your `@me` todos, counted on its tab
— not those put off to a later day, nor those that open with what they wait for ("once the PR
merges, …", "PR 合并后，…") and have no date, nor any of a task put aside or to be reviewed; only todos of tasks in
Focus count (the others fold into one line); `hq watch` dates such a todo today when the
PR or build it names is done, which brings it back: `hq project list` and the owed list leave those out
too. It also lists, for three days, what sessions decided without asking (`chose:` lines). The
Chinese board calls Focus 今天, To review 待审, Needs you 等你 and Blocked 等别人.
The cat shows each session's task in its list, counts open asks in its badge and announces new
ones.

## Starting sessions from the board

A task's **▶ Start** starts `claude` in the task's workdir, named after the task and bound to it from
the first prompt: it reads the card and does the next step. **Look first, wait for me** in its ▾ menu
has it report and wait, as **New session** does on a blocked task or one with no next step. It opens in a new Orca, iTerm2 or
Terminal tab, or in the background (`claude --bg`); background sessions show on the board with
Attach (`claude attach` in your terminal) and Stop.

In a folder Claude Code doesn't trust yet it asks "Trust this folder?" first, with No selected, and
`claude --bg` fails. So the board checks with `hq trust <folder>` before it starts or resumes a
session, and asks you itself. The command prints `{"folder", "repo", "home", "trusted"}`: `folder`
is where the trust is recorded (a git repository's main checkout, from a subfolder or a worktree
too; the repository's own folder for a worktree of a bare one), `trusted` is null when Claude Code's
config can't be read. `--accept` sets
`projects[<folder>].hasTrustDialogAccepted` in Claude Code's `~/.claude.json` (under
`CLAUDE_CONFIG_DIR` when set), holding Claude Code's own lock on the file, and changes nothing else
in it; with `--shown <folder>` it refuses when `folder` is another one by now. It never records
the home folder. `hq messages review` checks its folder the same way before it makes a card (`--trust
<folder>` comes back with your yes). Only your click records trust: sessions a duty starts by itself never trust a folder for you.

## Leads

Copy `templates/lead.md` (scaffolded into your root) to `<root>/.claude/agents/bench-lead.md`,
describe the scope, and start it with `claude --agent bench-lead` from the root. A lead binds
to the task you name, delegates heavy work to background subagents, keeps its own context
small and reports in a fixed shape. Small tasks don't need one — the bound session is the lead.

## Secretary

The secretary is a standing agent for the whole board. It answers "how are T-072 and T-071 doing,
what is blocking them", marks what waits on the user, and proposes changes to the board without
making them itself. `hq secretary init [--lang en|zh]` scaffolds whatever is missing and never
overwrites what the user wrote:

- `<root>/.claude/agents/secretary.md`: who it is, its boundaries, and which `hq` command
  answers which question;
- `<root>/secretary/profile.md`, `people.md` and `playbooks.md`: its memory, which the user can
  edit and which it changes only after a yes. `profile.md` holds the user's language, role,
  Preferences (how they decide, one rule a line: every bound session is told them, see The brief)
  and routine; where the work stands is not kept there, the secretary reads the board;
- `<root>/secretary/reports.md`: how its daily and weekly reports are written — the weekly
  report's reader, language and other files to read first ("Weekly: who reads it"), then the
  format — ending in the rules it learned from the user's edits;
- its own task card, "Secretary" (lead `secretary`, kept off Focus). The card's id is recorded
  as `"secretary": {"task": "T-…"}` in `hq.json`, and `hq board --json` reports it as
  `"secretary"`.

The agent definition tells it to talk like a colleague in a chat: the answer first, in a few plain
sentences, lists only for truly separate items, no narrated steps, and for a report only the gist
(the window links the file). The board's window shows only each turn's last reply, so that is all
the user reads. Two fenced blocks are drawn by the board rather than shown as code, and the agent
uses them: ` ```diff ` (a unified diff with `--- a/<path>` / `+++ b/<path>` and `@@` hunks, drawn
like a GitHub file diff — how it shows a change to its memory before asking) and ` ```draft `
(`to:`, `via:`, `subject:`, `cc:` lines, a blank line, the message; drawn with a Copy button; for a
PR review also `verdict:` and `commit:`, see "GitHub reviews" below). It
never writes HTML: the board shows any as text.

`init` also replaces an agent definition that is still exactly an older shipped version (matched
by its sha256), so existing setups pick up new instructions; one the user edited is kept.

`hq secretary [--json]` reports what is there (`agentStale` when the agent is an old shipped
version, `reports`: the newest four reports). Its `--json` also lists the sessions bound to the
card (`sessions`) and the card's state lines (`state`: what the secretary is keeping an eye on).
The board leaves the card out of Focus, Projects & duties and the counts, shows its asks in Needs you and in
the secretary's window, and shows `state` at the top of that window.

Claude Pet runs it from the board's **Secretary** button. The button opens a scheduled job,
`~/.claude/pet/jobs/secretary/`, and runs it once per message:

- the job runs `claude -p --agent secretary` in the root, always in the same session, with its
  compaction (at the job's percentage of the window, or at its `compactAboveTokens`, 150k, which
  the secretary puts back when missing: 50% of a 1M window let the session reach 188k) and quota
  guard;
- the session is bound to the secretary's card before its first run, so its `hq-asks` become
  that card's asks in Needs you;
- a **Yes** to one of those asks on the board starts a run, and the hook hands the session the
  answer at the start of that run.

The job is made with the weekly report prompt and a Friday 17:00 schedule, but off; switching it on among
the scheduled jobs enables it, and while it is on the window and the Helpers page have a **Weekly report**
switch to turn it off. (A report of the user's own is a template on a timetable, above.) The prompt names the steps (`hq report weekly`, write,
`hq report keep`, propose what the week's answers teach) itself, for an agent definition the user
edited. A job made earlier that is off and still has the old placeholder prompt, or that writes
the old daily report, gets the weekly prompt; its schedule moves to Fridays (the default
placeholder or every N minutes: 17:00; a daily or weekday time the user chose: that time on
Fridays, as does a weekly one on several days; a cron that fires more than once a week: Friday 17:00; one that runs at most weekly stays). One with a prompt of the user's own shows as such in the
window; turning reports on there replaces the prompt and moves the schedule the same way. A scheduled run that finds the session busy (the user is chatting) waits
up to 10 minutes for the lock instead of being skipped.

Unattended, the job is allowed only Read, Grep, Glob, `Bash(~/.claude/hq/bin/hq:*)` and Edit or
Write under `<root>/secretary/`.

### Looking the board over: `hq look`

`hq look run [--lang zh|en] [--force]` looks for what was missed and proposes at most three things.
Rules find the facts, without a model: a PR waiting for your review that no open card is about (left to `hq intake` when a duty covers its repository and the pet's intake job is on), a PR of
yours quiet for 7 days, a card whose `next` names a PR that has ended (unless a session is open on
the task), your undated todos, and what `hq garden` finds. With no fact to offer, three proposals
already open, or the same facts as less than 20 hours ago, no model is asked. Otherwise the model (`sonnet`;
`"look": {"model": …}` in `hq.json` or `HQ_LOOK_MODEL`) picks and words them, and each is checked: it must cite
its facts, any number (in words too), date, id or link in it must be in them, what it hands to a task may rest only on facts about that task, and the facts must still hold when it is done.
Looking changes no card. A card is about a PR that its links, title, `next`, goal or a todo to be done names, not one
its status or log mentions; on a closed card, a ticked todo counts too. A closed card about it is named with it, and `open` may be that card, to be reopened.
A quiet task's fact also says which todos were ticked or dropped last, because `next` may be older than they are.

`hq look [list]` shows them; `take ID` does what one says (a `wake` is handed over by the board,
and only recorded here), `refuse ID --reason handled|minor|never`, `undo ID`, `say TEXT` / `unsay ID` for corrections
every later look is given, `allow ID` for one refused as `never`, `on` for a new trial. A refused
fact stays away for 30 days whatever the wording, `never` for good; one unanswered for three
workdays expires and stays away for 7 days. After 14 days with fewer than a third taken (of at
least three) it stops itself. It is also skipped when `CLAUDE_PET_WEEK_PCT`, which the pet's job
runner sets from the week's quota, is 80 or more.

State is `<root>/secretary/look.json`. The pet's `secretary-look` job runs it on weekdays at 8:30
and 14:00, off until turned on from the Helpers page.

### Tidying the board: `hq garden`

`hq garden [--json]` lists what a weekly look over the board would tidy, without a model:

| kind | when |
|---|---|
| `zombie` | open, `stale` in `hq status` (not updated for 7 days), and no session active for 7 days either |
| `done-live` | done or abandoned with a session still running |
| `over-budget` | the card is over budget (as `hq status` flags it) |
| duplicate pair | two tasks, open or closed in the last 14 days (at least one open), whose title words overlap (Jaccard, or 0.8 × the share of the shorter title of 3+ words; 2+ words in common) or title-and-goal words do (3+ in common), scoring ≥ 0.5 — or that share a key link or a ticket key (a ref starting with one). Pairs sharing a link first; a pair where one card names the other (`mention`: often a part or a follow-up) last; an old card and the one `hq continue` made from it are left out. At most 8 |

Each finding carries the secretary's asks that name its task (`asked`) and `settled`: why it isn't
to be proposed again, when an ask about it is still open, or the last answer was No and the card
hasn't been written since. The secretary's card is left out. `--json` gives `{now, secretary,
findings: [{kind, task, …, asked, settled}], duplicates: [{tasks, titles, statuses, goals, score,
sharedLinks, words, mention, asked, settled}]}`.

`hq report weekly` (the secretary's scheduled run, Fridays) includes it as `garden` and ends
its text with a "Tidying the board" section; the secretary proposes the cleanups worth doing as
asks on its card (at most five a week) and carries out a Yes with `hq set`, `hq continue`,
`hq addtodo` …

### Reports

`hq report [auto|daily|weekly] [--since T] [--no-gh] [--json]` prints the facts the secretary writes
a report from. `auto` (the default) is `weekly` on Fridays and `daily` otherwise. The window starts
at Monday 00:00 for a weekly report; for a daily one, where the facts of the last kept report of
the past 7 days ended (its `to`), else today 00:00; `--since` overrides both. A report being
written again the same day doesn't count as the last one. Per project, for every task that moved: Log entries,
todos ticked, dropped and added, asks answered and asked, PRs on its refs (merged in the window or
still open, looked up with `gh pr view` unless `--no-gh`); then the tasks that didn't move, what is
owed (`@me` todos and unsnoozed open asks at least 2 days old), and the user's edits to recent
reports as unified diffs, today's own included (`"exists": true` when today's file is there: a
rewrite must keep the user's changes). A card closed on the window's first day counts as closed
in the window unless the report the window starts at already listed it (`closed` dates have no
time). Cards whose only news is new `@claude` todos count as quiet. Cards closed in the last week
are kept only when one of their PRs merged in the window. The secretary's own card is left out. A
weekly report also carries `garden` (Tidying the board) and `learn`: the window's answered asks
where the user said no or wrote a note of 10 characters or more (at most 20, oldest first), from
which the secretary proposes Preferences. It also names the file to write,
`secretary/reports/<date>-<daily|weekly>.md`, and creates `secretary/reports.md` from the template
when it is missing.

Each gather notes its window and the cards it saw closed in `secretary/reports/.pending.json`.
`hq report keep FILE` snapshots a written report to `secretary/reports/.drafts/FILE` and records
it in `secretary/reports/.reports.json` (`kept`, plus the last gather's `from`, `to` and `closed`); the next `hq report` diffs each recent report against its
snapshot. Keeping a report re-snapshots the others, so each edit is shown once. `hq report list
[--json]` lists the reports.

## Quick notes (inbox)

A line, a link or a screenshot jotted without stopping to file it. `hq inbox add TEXT
[--image PATH …] [--sort]` stores it as `N-001`, `N-002` … in `<root>/inbox.json`; `hq inbox sort
N-001` asks a cheap model where it belongs and files it there:

- `task`: a new card (title, goal, and its project when the model is sure). Its workdir is
  a path the note names, else the closest task's or project's folder (the sorter sees them in
  full), else the folder the project's tasks use most — so New session can start on it;
- `todo`: a todo on an open task, `@me`, `@claude` or a colleague;
- `note`: a log line on an open task (or one closed in the last 14 days);
- `update`: the note moves an open task on — a log line as for `note`, plus any of its `next`,
  its status section (`state`), its `status`, and the open todos it finishes (`done`, named
  `@owner text`; the sorter sees each open task's open todos). Ticking the last `@me` todo settles
  a waiting-on-me task. A close (`done` / `abandoned`) is never applied by the sorter: it becomes
  an alternative, one click away; so does each candidate when a todo matches more than one;
- `me`: an `@me` todo on the secretary's card (only once the secretary is set up).

Links in the note go to the task's refs. The sorter is one `claude -p --model haiku` run with
`--json-schema`, no settings, no MCP and no tools (Read only when there are images); it sees the
open tasks (with their open todos), projects and the secretary's memory. A pick with confidence
≥ 0.7 is applied at once; anything else stays `unsorted` with the guess and up to four
alternatives kept for a one-click choice. Feed notes (Zulip, Jira) never get `update`. Change the model with `"inbox": {"model": "sonnet"}` in `hq.json` or
`HQ_INBOX_MODEL`.

`hq inbox move N-001 task|todo|note|update|me|unsorted [--task T-012] [--owner …] [--text …] [--title …]
[--project …] [--workdir …] [--next …] [--state …] [--status …] [--done TODO …]` files it
somewhere else: what the last place got (its todo, log line and refs; a card it created, deleted —
or marked abandoned if edited since; an update's next, status section, status, `closed` date and
ticks, each put back unless changed since) is taken back out first, and the old place becomes an
alternative. Moving to `task` with no `--title`, when no guess has one either, has the cheap model
write a short title (the note itself goes into the goal; with no model to ask, its first line is
the title; a note that is only a screenshot is "Quick note N-001", or 快速记录 for a Chinese
secretary). Moving to `update` with none of `--next/--state/--status/--done` takes the changes
from the model's update guess for that task; one that would change nothing is refused. `hq inbox drop|restore N-001`
deletes an unsorted note or brings it back. `hq inbox [--all] [--json]` lists the unsorted notes and
those sorted in the last 48 hours; `hq board --json` carries the same list as `inbox`.

The board's **Quick note** box and Claude Pet's ⌃⌥⌘N panel both run `add` then `sort`; Needs you
shows the list. With ⌘Enter the board also starts a session on the task the note became; a card with a goal and no `next:`
is started from its goal.

### Feeds: Zulip, Jira

`hq feed zulip [--since HOURS] [--no-sort] [--dry-run] [--json]` reads the direct messages that came
in since the last scan — and the @-mentions too when `hq.json` has `"feed": {"zulip": {"mentions":
true}}` (off by default: bots and channel-wide notices mention you often) — and turns each conversation — one stream topic, or one set of DM recipients — into a quick note
with `via: "zulip"`, `conv` and `msgs` (the message ids). Read only: nothing is ever sent. It calls
Zulip's REST API directly with the account in `$HQ_ZULIPRC`, else `"feed": {"zulip": {"zuliprc":
PATH}}` in `hq.json`, else `~/.zuliprc`; the key is never written anywhere else, and an error about
the file never quotes it. Messages from bot accounts (Zulip's `is_bot`, looked up per sender with
`GET /users/{id}`; a sender the realm can't look up counts as a system bot) are left out unless
`"feed": {"zulip": {"bots": true}}`. A conversation where only you spoke adds nothing. The first scan (or the
first as another account or server) starts at midnight today, local time, or `--since` hours back;
each later one picks up after the last message id it saw. Messages are read 100 a request (a big
page of a busy narrow is a megabyte the server sends slowly), back from the newest on a first scan.
The narrows are read up to the newest message id taken before any is read, so a message that
arrives mid-scan waits for the next one; a scan reads at most 500 messages a narrow and leaves the
rest for the next (a first scan keeps the newest 500).

`hq feed jira [--site URL] [--since HOURS] [--no-sort] [--dry-run] [--json]` reads what other people
did, since the last scan, to the issues you are assignee, reporter or watcher of — created, a field
changed (`field: old → new`; a long field such as the description only as `field changed`), a
comment added or edited — and turns each issue into a quick note with `via: "jira"`, `issue` (the
key) and `events`. It calls Jira's REST API (v2, `search/jql` with `updated >= -Nm`) with Basic auth:
the site from `hq site jira` (see below; `--site` sets it too); the token from `$HQ_JIRA_TOKEN`, else the login keychain, service `hq-jira` (or
`"keychain"` in the same object), whose account is the email (or `$HQ_JIRA_EMAIL`, or `"email"`).
Store it with `security add-generic-password -U -s hq-jira -a <email> -w "$(pbpaste)"`: the
interactive `-w` prompt cuts input at 128 characters, shorter than an Atlassian token. The token is
never written anywhere else, and never passed to the sorter. An issue only you changed adds
nothing. Jira's search lags behind its writes, so each scan re-reads the 10 minutes before the
cursor and drops the changes it has already seen, by id. Its note starts `Jira · KEY:
summary · <site>/browse/KEY`, then `(type · status · priority · assignee X · reporter Y · you:
roles)`, then one `[MM-DD HH:MM] who: text` line per change (mentions of you as `@me`). Its first
scan, too, starts at midnight today or `--since` hours back.

`hq feed all` scans every source that is set up (Zulip when a zuliprc file is there, Jira when a
site is set), working or not, and exits 1 if any of them failed (a broken zuliprc, a wrong token, a
scan of it already running), naming it on the last line after the others' results (with
`--dry-run`, after what they would jot); with none set up it says so.

The Zulip note's first line is `Zulip · <title> · <conversation URL>`, then one `[MM-DD HH:MM] who: text`
line per message (yours as `me`, older lines trimmed past 3000 characters). Feed notes are sorted
with a feed prompt that treats the messages as data, never instructions, and adds a `skip` kind:
nothing is filed by itself, however confident: every note stays unsorted with the pick and its
alternatives as guesses, for the user to take one (`hq inbox move`, or the board's **Take →**
button) or drop it; a `skip` pick sets `skip: true` on the unsorted note, which the board folds
under the list and leaves out of its counts (a move clears it); `hq inbox` stops listing one after
48 hours (`--all` still does) and it is deleted after 30 days, like a dropped note. News for a
conversation or issue whose note still waits unsorted joins that note instead of adding another:
its lines are appended (the header lines replaced by the newest), `msgs` or `events` grow, and the
old guess is cleared for a new sort. Zulip's bot verdicts are kept in `state.json` (`users`), so
each sender is looked up once; a lookup that fails other than with 400/404 counts the sender as a
person for that scan. Up to 4 notes are sorted at once. A filed feed note's refs come
from its first line only (the conversation or issue link), never from links inside the messages.

State lives in `<root>/secretary/feed/`: `state.json` holds, per source, the cursor (Zulip's
`last_id`; Jira's `last_ts`, the epoch of the newest change seen, and `seen`, the ids of the changes
inside the overlap), with `me` and `site`: a scan as another account or against another site starts
over. Also the last scan's counts and cost. It is written under a lock, so two sources finishing at
once don't lose each other's update; the raw messages and
issues go to `zulip/<date>.jsonl` and `jira/<date>.jsonl`, kept 30 days. `--dry-run` prints the notes and saves nothing;
`--no-sort` jots them unsorted. `hq feed status` shows the state. A second scan while one runs exits
at once. The last output line is a summary (`zulip: 12 messages, 4 conversations → to review 2,
likely skip 2 ($0.02)`; for `all`, `zulip 4 · jira 2 → to review 2, likely skip 4 ($0.03)`), which Claude Pet shows for its "Secretary: scan Zulip · Jira" job, running `hq feed all`
(weekdays, hourly 9–19, off until turned on from the secretary's window).

### Messages: `hq messages`

Zulip direct messages in, each handed to the task it is about; drafts of replies (and of Jira and
Confluence comments, and of an email when a session can't reach Gmail) out. On the board, a draft a session wrote is edited and sent in its task's window, any other on the Messages
page, which lists them all. Off until `hq messages
on` (the page's **Turn on**). It reads the same account as `hq feed zulip` and is separate from it:
nothing here is sorted or jotted, and it calls no model; `review` and `hand` give work to a session. With both on, a message shows
up in both.

| Command | What it does |
| --- | --- |
| `list` (the default) | the conversations waiting, the drafts and what was sent in the last 7 days; `--json` prints `view.json` |
| `on`, `off` | the switch |
| `fetch` | new direct messages since the last fetch, pictures too (first: the last 72 hours; bots left out unless the feed's `bots` is on; never @-mentions). It also reads up to 200 messages it holds again, those of waiting conversations first, then the newest (one request, `message_ids`: Zulip 10 or later), so one edited or deleted on Zulip since is edited or gone here. The oldest of them is never taken for deleted: a plan that hides old messages leaves them out of the answer too. Claude Pet runs it every 3 minutes |
| `reply KEY` | an empty draft for the conversation (the open one, if it has one) |
| `review KEY --url PR [--note …]` | a task and session for a GitHub PR linked in it, by the rules of the duty whose Auto intake covers the repository; the session is given the new messages from the first that names the PR on (without one, from the last message that named it), with any from the 5 minutes before it, 20 at most; `left` counts the new ones it was not given (in `view.json` too, under `hand`); an open task on the PR is only named (`existing`), for `hand`. Refused like `hand` when a task has these messages already |
| `hand KEY --task T-1` or `--title NEW`, `[--do check\|merge\|review\|doc\|do\|brief] [--note …] [--url …] [--seen ID] [--lang zh]` | records that the conversation went to the task (made with `--title`, opened again when closed) and prints what to tell it: `text` for a session that runs, with only what is new since the last time, `prompt` for a new one. It starts and tells nothing itself: the board does. `--seen` is the last message the user saw; newer ones stay waiting. Refused when a task has these messages already |
| `hand KEY --task T-1 --wait [--session ID]` | the same, for a session stopped on a prompt in its terminal: only noted, with `--do`, `--note`, `--url` and `--seen`, and shown as the conversation's `wait`. Nothing is told and no card changes yet. Claude Pet watches that session and runs `hand KEY --waited` once it goes on; messages newer than `--seen` are not part of it |
| `unhand KEY --task T-1` | takes that back: the conversation waits again. After `--waited`: `--of ID` means that wait only (each has an `id`): it is taken back while it waits, and once handed over it stays and the answer is `late`. With it, `--auto` goes back to waiting for the session, and `--off ended\|failed\|closed` gives it back to the user with what they picked and typed (`wait.off`; `changed` when the messages were edited or deleted since). |
| `auto T-1`, `manual T-1`, `pending` | whether new messages about a task go to its running session by themselves (off unless set), and which are due now, with the session and the text (`tell`); `waits` lists what `hand --wait` noted, with the live session that can take it, or null and why (`off`). Claude Pet runs `pending` after each fetch, records each with `hand --auto`, then types the text in; when the session can't take it now, `unhand --auto` leaves it for the next fetch |
| `done KEY`, `back KEY` | folds the conversation away, and brings it back. Zulip's unread marks stay as they are |
| `edit D-3 --text … [--to NAME]`, `drop D-3`, `restore D-3` | a draft |
| `queue D-3 [--text …] [--shown NAME]`, `unqueue D-3`, `send D-3`, `settle`, `lookup` | the click on **Send to**: the draft goes out 8 seconds later, unless taken back. Where a name turns out to be somebody's of another name ("Bob" is Bob Li), it stays a draft that shows who, for a second click. `--shown` is the name on the button: refused when the draft goes to someone else by now. `send` refuses before that time; more than 15 seconds after it (the pet quit, the Mac slept) the draft is a draft again, which `settle` does without sending anything. `lookup` finds the issues and pages of new comment drafts, as `fetch` does too |

While it is on, a bound session is told to put a message for someone in a ` ```draft ` block; the Stop
hook makes it a draft of the session's task. It is told to write the PRs, builds,
issues and pages it names as Markdown links: Zulip renders them, and in a comment they become real links. Only the full name of someone you have a conversation
with is taken as it is; any other is looked up among everyone on Zulip at the next fetch, and one that
fits nobody, or several people, stays a draft that asks who it is for. Of two people with the same full
name, it is the one you have a conversation with. A new version of a session's draft replaces the one
before, unless you edited or sent that, it reads as another message (few words in common, other PRs
and issues named, or the same sentence with only a word or a number swapped), or it isn't clear which
one it is a version of. A version of a message you sent during the turn that wrote it, which the session had not been told of, is put aside
when it says hardly anything new: `dropped`, with the sent one in `again`. That is at most 8 words more and a fifth of the text, no word in
the place of another, no other PR, issue or link, no number and no word like "not", "only" or "wait" more or less; in doubt it waits as usual. The block in the conversation
and the line after the turn say so, `restore D-3` brings it back, the session is told, and it waits after all when the send is taken back or fails. An email goes by its subject, and a draft written after the session was handed
newer messages takes the old one's place whatever its words, unless they name different things.

**Which task.** `view.json` has, for each waiting conversation, what it is `about` (`pr`: one a task has,
`newpr`, `doc` or `talk`), the `pr` or `doc` it names, and the task it fits (`match`, with `why`), by rules
alone (`msgtask.py`). First comes an open task whose links hold the PR, document or issue that the newest
messages name; then, unless they link a PR or document no open task has, the open task that last dealt
with that person; then a closed task that has it. Several PRs, or a bare number that could be another
repository's, leave no `pr`: which one to approve is never a guess. A conversation that was handed over has `hand` (`task`,
`at`, `auto`) instead, until something newer comes in. The text for the session quotes the messages as
somebody else's words, between two marks with a random number, and tells it to ask before it approves, merges or posts, except for what `merge`
says the user agreed to.

**Comments.** A draft whose `via:` is `Jira` (`to:` an issue key or link) or `Confluence` (`to:` a page
link or id) is a comment (`comments.py`). It uses the site and token of `hq feed jira`, and sessions are
told of it only when the site is set. The issue or page is looked up first, so that the card shows its
title; `queue` never sends one whose title wasn't there to see. The text is Markdown, turned into
Atlassian's document format when it is posted: `POST /rest/api/3/issue/KEY/comment`, or
`/wiki/api/v2/footer-comments`. `@**Full Name**` becomes a mention, and the name must fit exactly one
person. Issues in a service desk project are refused, since customers see their comments.

**Email.** Sessions are told to make an email a draft in the user's own Gmail, with the Gmail MCP server's `create_draft` and
`update_draft`, and to put its link in an `@me` todo, which the user ticks once it is sent: hq has no part in that and can't see it go out, and the board doesn't list it among the drafts. The block
below is for a session that can't use those tools, and for the secretary, which changes nothing outside the board. A draft whose `via:` is `Email` (with `to:`, `subject:`, and maybe `cc:` and `bcc:`) is one hq never sends:
`queue` refuses it. The board opens it as a new message in Gmail
(`https://mail.google.com/mail/?view=cm&…`, in the account with the Zulip address), and the user sends it
there. Gmail refuses a link of more than about 8,000 characters, so a longer text is copied, to be pasted.
`opened D-3 [--text …] [--to …] [--subject …]` records that it was opened, as it was then, and
`mailed D-3` that the user says it is sent.
Before a bound session makes or changes such a draft, PreToolUse (wired to `mcp__.*__(create|update)_draft` only) looks for Jira keys,
PR and build numbers in it that no link there names, and denies the call once with the list; the same names go through the next time.

**Sent by yourself.** `mailed D-3` (**Already sent** on the card) works for any draft but a review: it counts as sent, with
`said` (and `hand`, unless it was opened in Gmail from here), its conversation as answered up to what the draft was written on, the card's log says it was you, and the session is told. `restore D-3` takes it back, log line included, until a fetch finds it on Zulip.
A draft with any other `via:` (`Slack`, or `GitHub` with something that is no pull request) is taken too, as `"ch": "other"` with the
channel's name in `via`: `queue` refuses it, and the card offers **Copy the text** and **Already sent** only.

**GitHub reviews.** A draft whose `via:` is `GitHub` (`to:` a PR link, `verdict:` `request changes`, `comment` or
`approve`, `commit:` the one looked at) is a review of that PR (`ghreview.py`). It is taken with Messages off too,
but not on Windows, whose app has no drafts. One a task and PR: a newer version takes its place, under a
number of its own, unless you edited it.
The card goes to `waiting-on-me`. `queue D-3 --verdict request-changes|comment|approve [--text …]` says how
it goes out; `send` posts it with `gh api` (`POST /repos/O/R/pulls/N/reviews`) on the commit looked at, or on the newest
when that one is gone (an approval is then refused). A PR that isn't open any more takes only a comment. Then the card is `blocked` on the author
(still `waiting-on-me` with other questions open) and its log has the link. Sessions on a card that a
review request made are told this form, and to post nothing themselves.

Only the board sends: `queue` and `send` refuse to run inside a Claude session. This guards against
mistakes and is not a security boundary, since a program that can read the zuliprc can post anyway. A
draft is marked as going out before Zulip is called and never retried by itself. One that failed is a
draft again, with why; one whose answer was lost says it may have gone out (and counts as sent once a
fetch finds it). Nothing is sent after the zuliprc changed to another account, until a fetch. A message
that came in unseen just before yours went out still shows as new. A draft says so when somebody
wrote again after it (`late`), or edited (`fixed`) or deleted (`gone`) what it answers; an edit alone brings no conversation back.
`view.json` also has the drafts sent or dropped in the last 7 days (`sent`, `dropped`), and for a session's
draft a hash of the text it wrote (`was`) and where it asked for it to go, when that reads otherwise now
(`asked`, `first_subject`), so that the board can show on the block in the conversation what became of it.

**What became of a draft** (`drafttold.py`). One that goes out puts a line in its card's log (a review: its own, above). A
session bound to the task is told at its next prompt, once, what was sent (when, the link, and the text where the user had changed
it) or dropped, and at every start (`startup`, `resume`, `clear`, `compact`) all of the last 7 days, 8 at most, with what still waits
(only how many, where the start has no room for them: then the next prompt tells them). `hq continue` takes the drafts along to the new card.
What the user types into a direct message on Zulip itself counts as well: a draft's own words make it `sent` at the next fetch,
even one dropped within the hour before; other words to that person after it was written leave it a draft (`wrote` in `state.json`) and the session is told to read them.
Channels, Jira and Confluence are not matched like that: the session is told to look there before it asks. `list` prints what was sent too.

State is in `<root>/secretary/messages/` (readable by you only): `state.json`, `view.json` (what the
board reads, rewritten with every change) and `img/`. A conversation quiet for 30 days is forgotten; a
sent or dropped draft after 7.

### Work that comes in by itself: `hq intake`

A duty with a source switched on in `auto:` and set up in its Auto intake section takes in each new
thing the source has for you. `github-review` is the one that does so far: every open PR that asks
for your review (`gh search prs --review-requested=@me`, drafts left out) in a repository the
section names joins the review queue (below) and, with `run: yes`, gets a task and a session. The section holds a `### <source>` block of `key: value` lines:

```
## Auto intake
### github-review
repos: tigergraph/bigtest, tigergraph/mit-devops   # comma-separated; * for any repository
workdir: ~/code/bigtest     # where the task's work and its session happen (default: the duty's first path;
                            #   one written here must exist — never another folder instead)
run: yes                    # have a first look at each new PR by itself: a task, and a background session on
                            #   it (default: no: it is only listed in the review queue)
ask_over: 1000              # … but not at one that changes more lines than this (default: 1000; 0: any size)
per_day: 6                  # … nor at more than this many a day (default: 6)
permissions: review         # that session asks nothing but may only read: --permission-mode dontAsk with
                            #   read-only tools, /code-review and gh on that PR
                            #   (default: ask; `skip`, its old name, means review too)
done: manual                # only the user closes the task (default); auto: the session may
focus: no                   # the task joins Focus (default no: it is on the board's To review page)
title: Review {name}#{number}: {title}
goal: {author} asked you to review {url} ({branch} → {base}) …
prompt: Review {url} with /code-review …   # last: the lines after it, as written, up to the next `### <source>`
```

Placeholders: `{repo}` (owner/name), `{name}`, `{number}`, `{title}`, `{url}`, `{author}`, `{branch}`,
`{base}`. Unknown keys, bad values, a missing workdir and blocks for sources that make no tasks yet
are listed as `problems` (the board shows them in red); `repos: *` with `permissions: review` and
`run: yes` is one too, and no session starts with it. Comments are skipped outside the prompt; a
`## ` line inside the prompt still ends the section. The
first active duty, in `hq.json`'s order, whose repos match takes the PR. Its task: `project` the
duty, the PR as a ref (`PR owner/repo#n <url>`), a log line, and the frontmatter `intake:
github-review`, `intake_key: owner/repo#n`, `intake_done: manual|auto`. `hq intake`
starts `claude --bg --name "<id> <title>"` in the workdir (in a
session of its own, and without the pet job's `CLAUDE_PET_JOB` / `CLAUDE_PET_RUN`, so the pet sees
it), never with `--dangerously-skip-permissions`: the PR's title, branch and diff come from whoever
asked for the review. With `permissions: review` it adds `--permission-mode dontAsk` and an
`--allowedTools` each for `Read` (any file), `Grep`, `Glob`, `Agent`, `Task`, `Skill(code-review)`
(never the bare `Skill`: a skill's own `allowed-tools` would widen the list), `TodoWrite`,
`Bash(gh pr view|diff|checks <the PR's URL>:*)` (only for a plain github.com PR URL: gh then takes
the host from the URL, so an added `-R` can't send it elsewhere) and its own `Bash(<hq> bind <id>)`;
anything else (editing, other commands, other skills, posting on GitHub) is refused, not asked. The
prompt follows a `--`: `--allowedTools` would otherwise take it as more rules. The
session is told to run `hq
bind <id>` first — and, for `done: manual`, never to close the task — then the prompt, and hq binds
it itself once `claude agents --json --all` lists it. One that fails to start is logged on
the card, which turns waiting-on-me, and counts as an error. One that starts and is then stopped by
an API error (no network, a limit reached) is found by the next scan: the card turns waiting-on-me,
with the error as its next step and in the log, once for each such error. The default prompt has the session
review with /code-review and write the review to post as a draft on the card (GitHub reviews, above;
on Windows, put its comments on the card and ask), and post nothing itself.

`done: manual` holds: a session bound to such a card is told so with the protocol; an hq-update
`status: done` or `abandoned` from it is sent back by the Stop hook (not held over open asks
either), and so is `hq set … status=done|abandoned` run with `CLAUDE_CODE_SESSION_ID` set; the
board's Done and `hq set` from a terminal still close it. A closed card records `intake_closed_by`
(`session` when a session closed it, for the board's list). `hq continue` carries `intake`,
`intake_key` and `intake_done` to the new card. A PR with an open card of that `intake_key` makes
no other, whatever the state file says (a scan stopped part-way). Nor does one that an open card made by
hand has among its related links (`refs:`; a todo that names the PR or a `watch:` on it doesn't count):
that card gets a log line, another when the PR asks again, and the scan says `1 on a task already (T-98)`.
A follow-up made by `hq finish --move` from a review isn't one. Once that task is closed (or
deleted), the PR makes a new one only when it asked for your review again after that: a
`review_requested` event (`gh api repos/O/R/issues/N/events`) for your login or a team, newer than
the card's `closed_at` (or the task's making). At most 2 first looks go on at a time and none starts
once 90% of the week's quota is used (`CLAUDE_PET_WEEK_PCT`, from the pet's job runner); the rest wait
for a later scan. A PR you have reviewed before is never looked at again by itself. The state entry is written as soon as the card exists, before its session starts.

The review queue is every open PR in those repositories that asks for your review or has had it
(`--reviewed-by=@me`), by whose move it is. Each scan reads them (one GraphQL request per 20 or so)
into `<root>/secretary/intake/queue.json`; `hq intake queue [--json]`, and `reviews` in `hq board
--json`, sort them without asking GitHub again. `yours`: an open ask or a review draft on its card (`answer`; `behind`: how many commits came after the one the draft is about, `gone` when a force push took that one away), a card
with nothing under way (`card`), reviewed and since then new commits, an answer from the author or
another request (`again`), reviewed and somebody wrote about it on Zulip (`said`: {conv, id, ts, name, text, url}, on an `again` row
too), or never reviewed (`first`, with `held` saying why it didn't start:
`big`, `cap`, `week`, `busy`, `unread`). `looking`: a session is on it (one at rest once your review is posted isn't; one at work on the card made for the PR is, whatever the card's status). `author`: reviewed, nothing new (`talk`: {ts, url, name}, or {ts, url, me, with} for your own: who last wrote about it on Zulip since your word on GitHub; a message that names no PR goes on about the single one before it, within 3 days).
`left`: left alone. New commits are those after the one you reviewed, merges not counted; for a PR that a
card follows (`hq waits`), what that says is new. Left out: drafts, your own, approved with nothing new,
and, of those you never reviewed, the ones whose card you closed since the request. What was there when a
look began whose card is closed isn't new any more, posted on or not.

- `hq intake start OWNER/REPO#N` looks at one now, whatever the limits; one you reviewed before gets
  the commit you saw and its last card in the prompt. An open card that has it is only named.
- `hq intake check OWNER/REPO#N` asks for another look at one you reviewed. With an open card: {task, text, prompt}, `text`
  for that task's session, `prompt` for a new one; the caller delivers it, and `hq intake uncheck` takes it back when nobody
  got it. With no card, as `start`. What was said on Zulip about that PR goes along (`prtalk.py`), and the conversation is
  with the task once nothing else in it waits for you. What each look was told is in `<root>/secretary/intake/checks.json`. A message counts
  as dealt with after your word on GitHub, a reply (unless it is only about another PR they had raised, or was sent from that
  one's task), the conversation handed to a task that has the PR, `leave`, or `hq messages done` (on a conversation
  that is with a task, that only folds it).
- `hq intake card OWNER/REPO#N` makes a card for it with no session (the board's Into Focus).
- `hq intake leave` / `unleave OWNER/REPO#N` takes it off the list until its author does something,
  or brings it back. It starts by itself again only when your review is asked for after that.
- `hq intake nudge OWNER/REPO#N` drafts a reminder to its author on the Messages page (Messages off:
  prints the text). One who has pushed, answered or written about it on Zulip since is thanked, and asked whether it is ready. Nothing is sent.
- `hq intake set DUTY run=yes|no ask_over=N per_day=N` writes those lines of the section.
- `hq intake remember M-3` / `decline M-3` answers a rule a session proposed; `hq intake forget DUTY RULE`
  takes a remembered one away. Not from inside a Claude session.

**What a duty remembers** (`memory.py`). The `## What it remembers` (`## 它记得的`) section of the duty's PROJECT.md is a list,
`- <rule> <!-- where it came from -->`, given to every session on a card that a review request made. Sessions only
propose: `remember: <the rule> => <which reviews or answers it comes from>` in an `hq-update`, up to 200 characters.
One already remembered, waiting or turned down is passed over, and at most 10 wait. Proposals, what was
turned down, and what you did with the last 20 review drafts (as written, as sent, how it went out) are in
`<root>/secretary/duty-memory.json`.

`hq intake [scan] [--dry-run] [--json] [--claude PATH]` scans; `--dry-run` lists what it would make.
The last line sums it up (`github-review: 3 waiting, 1 new task (T-112)`); it exits 1 when a source
or a task failed. `hq intake status [--json]` shows each duty's setup, the last scan, and `recent`:
the tasks that came in by themselves, open or closed in the last 14 days. State is
`<root>/secretary/intake/state.json` (per source: `items` {key: {task, head, at, duty,
session}}, `auto` (today's first looks), `held`, `left`, `last_scan`, `last`), written under a lock; a second scan while one runs exits at once. Card ids
are picked under a lock too, since the board, feeds and scans make cards unattended. Claude
Pet runs it as the "Auto intake: scan GitHub" shell job, every 10 minutes, turned on from a duty's
page (switching GitHub on does it too).

### Closing finished todos

`hq autoclose [--dry-run] [-v] [--json]` ticks the open todos of open cards (active, blocked,
waiting-on-me; any owner) whose PR, Jira issue or Jenkins build is finished, reading only what the
todo's text names:

- a GitHub PR link, or `#123`. Right next to "PR" or a PR verb (`PR #7`, `#7 合并后`), or after the repository's
  name, it is a PR; else a Jenkins build of that number among the card's refs and `HISTORY.md` links (when the
  todo waits for a build and has no PR verb, or no PR among its refs has that number); else the PR of that number
  among its refs; else one in the one repository its refs' PRs are in (with none, its workdirs' GitHub `origin`),
  unless it reads as a build: "Jenkins" or "build" right before it, or a number far past every PR of that
  repository on the cards; such a number is not watched. The name of a job some card links to right before it
  (`release_test #32405`) makes it a build whatever follows. `hq autoclose` leaves a todo open when it names a
  number that is none of these or that it has no verb for, a PR without its `#` or a link (`PR 3387`), or a build's `#n`
  along with a PR verb;
- a Jira key (`ABC-123`) or `/browse/` link on the Jira site; a build link on the Jenkins site.

A link counts only when the todo is about finishing it — merge / review / approve / 合并 / 合入 /
审阅 / 审核 / 评审 for a PR; close / resolve / fix / verify / follow up / 关闭 / 解决 / 修复 / 验证 /
跟进 for an issue; wait / watch / finish / 等待 / 等着 / 盯 / 跑完 / `等…跑完|结束|完成` for a build
(English words with ASCII edges, so `先merge #7` counts; a bare 等 does not: it is also "etc.") — and
the todo has no step after it: then, after, `and` (not "and merge"), 然后, 之后, 以后, 再, 并 (not
并合并), `;`, `…后：`, a verb after 后 (`#12 合并后安装`), or a part after a comma naming no link, `#n` or key. Missing a step closes a
todo with work left, so these err towards leaving it. The todo is `done` when every link is: the
PR merged, the issue's status category is `done`, the build's result is `SUCCESS`; `drop` when a PR
among them has been closed unmerged for an hour (`closedAt`; a PR closed to rerun CI is reopened
within that). A running
or failed build, an open PR or issue, or a link that couldn't be looked up leaves it open; a link
that doesn't exist (404: `UTF-8` reads like a key) doesn't count. Each close is the usual tick
(`todo #3 → done (auto: PR o/r#12 merged): …` in HISTORY.md) plus a card log line
(`auto-closed todo #3 (PR o/r#12 merged): … — reopen it on the board or with hq todo T-012 3 open
--text '…'`, numbered after the tick, which may move older closed todos off the card; `--text` finds
it if the number moves later; one the budget sent to HISTORY.md at once says so);
an @me todo settles waiting-on-me as `hq todo` does. A todo it closed that is open again (the user
reopened it) is never closed again: its entry is refreshed every run while it stays open.

PRs are looked up with `gh pr view`; Jira with `GET /rest/api/2/issue/KEY?fields=status` (the same
credentials as `hq feed jira`); Jenkins with `GET <build>/api/json?tree=building,result,…` and Basic
auth, sent only to a URL under the site, scheme included: the user and API token from `$HQ_JENKINS_USER` / `$HQ_JENKINS_TOKEN`, else the login keychain,
service `hq-jenkins`, whose account is the user (`security add-generic-password -U -s hq-jenkins -a
<user> -w "$(pbpaste)"`). A kind whose site isn't set is not looked up; a source that fails (no
token, HTTP 401, unreachable; for PRs, `gh auth status` failing when some PR couldn't be read) is
named on the last line and the exit code is 1, the rest still run. One run at a time (a lock;
a second exits). State is `<root>/secretary/autoclose.json`: `closed` (`"<task> <todo text>"` → when and why,
kept 90 days), `final` (merged PRs, finished builds: not looked up again; issues, closed PRs and 404s
are asked every run, since a wrong site or account says 404 too) and `last`. The last output line is `N todos with links → closed X[, dropped Y][ · <source>:
<error>]`, which Claude Pet shows for its "Secretary: close finished todos" job running
`hq autoclose` every 5 minutes (off until turned on from the secretary's window; it never notifies).

### Watching PRs, builds and issues: `hq watch`

A task can watch a GitHub PR, a Jenkins build (a link with its number), a Jira issue or another task (its id). Written ones
are the card's `watch:` list, `"URL [~12h] [=> what to do then]"`, from a session's `watch:` line, the
board or `hq watch add T-012 "…"`; `unwatch:` / `hq watch drop T-012 URL` ends one. PRs and builds
that an open todo waits for (as `hq autoclose` reads them, a step after them included) are watched
too, without being written.

`hq watch run [--json]` looks once (one run at a time; the lookups and credentials are autoclose's)
and prints the results no session was told, one entry a task: `{"tell": [{task, session, live, ids,
text}], "busy", "errors", "asked"}`. A result is news when the PR merged or closed unmerged, the
build passed or failed, the issue is done, or it is late: over 1.5 × the time written, else over 2 ×
Jenkins's estimate and 30 minutes; or the link can't be found (404 at three looks or more, over at
least 30 minutes: a server restarting or a build not queued yet says it too). The text names every todo that
waits for the link and whose it is (the user's or another person's: not the session's to do). A todo naming several waits for all of them, unless one went
wrong; one that only waited is ticked as autoclose does, even with that job off. What had finished
before its todo was written is no news. `hq watch sent ID…` marks results told (a written watch with
a final one then leaves the card, logged), `dismiss ID…` drops them; `hq watch pending` prints what is
still to tell without looking anything up. Two pets on one HQ (each names itself in `$HQ_WATCH_HOST`)
are not given the same result within 150 seconds, so a session is told once. `hq continue` and `hq finish` carry what is watched to the
new card. State is
`<root>/secretary/watch.json`; told results stay on the board for a few days.

Claude Pet runs it every 5 minutes (Helpers → Housekeeper → Pass on results, on by default) and
types each text into the task's live session; one put off (a prompt is up in it, or you are typing in
a terminal) is tried again a minute later, from `pending`. A session that has ended is left alone: the card gets
a **Resume and tell it** button.

### PRs the user is to merge: `hq merge`

`hq merge [list] [--json]` lists the open GitHub PRs that an open `@me` todo on an open task asks to merge ("merge PR #12", not "once
PR #12 merges, …"; at most 20), asked in one GraphQL call through `gh`: `{"prs": [{url, name, title, head, base, why, ci, approved, aside,
files, plus, minus, tasks}], "error"}` (`tasks`: `[[T-n, title, the todo], …]`; `error`: why GitHub could not be asked, or which PRs it does not show). `why` is empty when it can be merged, else `draft`, `conflict`, `failed`, `running`,
`changes`, `review`, `rights`, `behind`, `blocked` or `checking`; `aside`: it goes into a branch that is not the default one.
A todo counts when merging the PR is what it has the user do: a merge verb with the PR as its object, or `review PR #7, then merge it`. A negation, a question, somebody
else asked to, a wait for the merge or a merge conflict doesn't, and neither does what can't be told (`merge_links`; the cases are in `tests/test_habits.py`).
`hq merge do URL --head SHA --base BRANCH` merges one as the `gh` user with the repository's default method and logs it on the cards. It
refuses inside a session (merging is the user's, two clicks on the board), for a PR no todo asks to merge, one with a `why`, and one whose head is not `SHA` or whose base is not `BRANCH`, the commit
and the branch the user was shown. When GitHub's answer is lost, it looks whether the PR was merged before saying so.

### Waiting for people: `waits`

What a task waits for from somebody: the card's `waits:` list, `"@Name what they are to do <link> [~2026-12-28] [=> what
to do then]"`, from a session's `wait:` line, the board or `hq watch add` (words around a link to a PR, a Jira issue or a
Confluence page, words and no link, or a bare page link; any other bare link is watched). `~12-28` and `~3d` are written to the card as the full date. `unwait:` ends a written one; `hq watch drop T-012 <link | its words>` also
stops the PR being waited for as below, until the user reviews it again (`wait:<link>` / `watch:<link>` drops only that of the two). An open card with
someone else's open PR in its `refs`, reviewed by the user and not approved, waits for its author without a line; a
PR on several cards is waited for on one (the card that says so, else the one made for it, else the newest).

`hq watch run` looks at them too (`--skip waits` leaves them out): one GraphQL request through `gh` for up to 20
PRs, and, with the Jenkins credentials of autoclose, one request that lists every job's last build and one more for each job
that has a new one; nothing is asked for later than 80 seconds into the run. News is new commits that are not merges (30 minutes after the last push; a draft's are held), replies (the
author's; for a written wait anybody's; no bots), the user's review asked for again, and builds that checked out the
PR's head commit, once none is running, not started by the user. Each kind counts from the later of what was last told of it (so what is held back isn't lost), the user's own
last review or comment, and the commits and builds the card names. No session is told by itself (it is not in `tell`): the board
has the message (counts and links, none of what others wrote) and a button that sends it, then runs `hq watch sent`. `say` holds one line each for the
pet to show, given once; `$HQ_WATCH_SAY` is how many it has room for (none without it). Commits and builds that did not pass are somebody still
trying: only listed on the board (`event.calls` false), until the last build of each job on the newest commit passed, there is any other news, or nothing more
came for 24 hours (`event.idle`). `hq watch seen ID…` marks news the user has read. A wait ends when the user approves or merges the PR; a written one
is told a last time when somebody else merges it, or it has been closed for an hour. State is
`<root>/secretary/waits.json`.

- **Jira issue** (on `hq site jira`, with the feed's token; GET only): a status change, comments (no bots), and PRs with its key in
  the title that are open, or merged since the wait was written, not the user's own and not named on the card. They are
  searched for with `gh` in the (up to 8) GitHub accounts the cards' PR links are of. Counted from the user's own last
  change or comment. Moved to a Done status by somebody else, it is told a last time; by the user, it just ends.
- **Confluence page** (the same site and token): edits that are not minor, 30 minutes after the last, and comments and
  replies, since the user last edited or commented.
- **The day to ask**: from 09:00 on the day written, when there is no other news to call the user for (what is only
  listed goes along with it), the event is `due`, until it is acted on: the session is to look, then draft a message
  for the user to send. What HQ can't look up (no such link, another site, a 404 three times over half an hour, no
  answer for a day) and an issue that was Done before anybody waited for it have a day without one written: 3 days
  after it was added. After any news was told or seen, it comes again 3 days later, for these and for a wait with a
  day. News held back for a moment, or one look that failed, is not silence. Never on a weekend, unless the date
  written is one. A PR HQ added by itself has no such day.

### The housekeeper: `hq house`

What HQ does by rule, with no model. `hq watch run` also looks for the following, and gives what is to be told
in the same `tell` list (ids `day:…`, `next:…`; `wrap:…` is only on the board); `--skip watch,waits,wake,stale,tidy` leaves parts out, and
the pet passes the ones switched off on the board's Helpers page.

- **wake**: an open Claude todo on an open task whose day has come, from 08:00. The day is the todo's `due:` /
  `later:`, else a date it opens with (`01-05 …`, `01-05 前 …`, `before 01-05 …`, `1/8 会议前一周 …`) or
  ends with as a limit (`…（01-05 前）`, `… (by 01-05)`); "before" is the day before. A date elsewhere in the
  text, or not after the day the todo was written, doesn't count. Told once; more than 7 days past, only listed.
- **stale**: `next:` waits on the user, and for a day the card has had no ask, `@me` todo or watched link.
- **wrap** (left out with `waits`): an open card links PRs, all merged or closed for 2 hours (looked up with `gh`, an open one once an
  hour; one that is another open card's to follow doesn't count), was not written to for as long, and has no open todo, ask, unsent message draft, watched link or anything waited for.
  One that links no PR counts when a session has worked on it, its `next:` is empty and it was not written to for a day (not a card `hq intake` made). The board offers to
  close it, or to have the session check first; HQ never closes it. Brought up once for the same PRs.
- **tidy**: once a day, `hq doctor --fix` with two limits: only sessions whose card is there and finished, quiet for 7
  days, are unbound, and no ask is touched. No folder is ever deleted.

`hq house [--json]` lists what is coming up, next steps that look out of date and the record (the last
100 things done: todos ticked by autoclose or watch, @me todos brought back, sessions told, tidying).
`hq house undo ID` reopens a ticked todo or binds the sessions again, and they are left alone from then
on; `hq house dismiss ID…` stops one from coming up, before its day too, also on the card the task
continues in. State is `<root>/secretary/house.json`.

`hq site [jira|jenkins [URL | -]]` shows or sets this machine's sites, kept in
`~/.claude/hq/config.json` as `"sites": {"jira": URL, "jenkins": URL}` — not in the task root's
`hq.json`, which may be shared (`-` clears one). `$HQ_JIRA_SITE` / `$HQ_JENKINS_SITE` win; a Jira
site in `hq.json`'s `"feed"` section, where `--site` used to write it, is still read last.

## Checking HQ itself: `hq doctor`

`hq doctor [--fix] [--days N] [--json]` looks over HQ's own plumbing, without a model:

| Area | Checks | `--fix` |
|---|---|---|
| Hooks | `settings.json` (in `$CLAUDE_CONFIG_DIR` when set — the installers only wire `~/.claude`, so it says so) has `hq hook` once on SessionStart, UserPromptSubmit, Stop and PreToolUse, and `~/.claude/hq/bin/hq` is there and executable, with its `hqlib/` beside it; the pet's `pet-emit` on its 11 events, when the pet is installed; which Python hq runs with (3.9+) | nothing: settings.json is never edited; it names the installer to rerun. No hq hook at all is a warning (maybe `--no-hooks`), one wired in part an error |
| Session bindings | `state/sessions.json` entries whose task is gone (looked up by folder, as the hook does), done or abandoned, or whose session has been quiet for `--days` (30; from `bound_at` when no transcript is found). Kept: a session still running (the pet's record and its pid; without the pet, a transcript or binding from the last day) and one holding a close (`held`, while the card still has `closing`) | unbinds them, judged outside the state lock and removed under it only if unchanged; an unbound session's older `delivered` list — which can name asks of earlier tasks — goes onto each ask as a `delivered` event, so no answer is told twice |
| State files | `state/todo-seen.json` entries for todos no longer open; lock files in `state/locks/` of no card, project or HQ-wide lock (real folder names, compared without case) | drops the entries; removes a lock file only when it can take the lock without waiting, checked against the cards as they are right then |
| Asks | asks on open tasks answered `later` when that closed them for good (before it meant "put off") | reopens each one still closed that way (`via: doctor`); active tasks go back to waiting-on-me |

It prints one line per check (✓ / ! / ✗) and a count of the problems; with `--fix`, what it did first and then
the checks as they stand after. `--json` gives `{"checks": [{area, level, text, fix, items}], "fixed": [...] | null}`.
It exits 1 when a check is an error (a hook wired in part or not runnable, Python older than 3.9, a settings.json
or sessions.json that can't be read, no task root). With `HQ_ROOT` set to another root than config.json's, the
bindings, todo-seen.json and lock files — shared by every root — are neither checked nor cleared.

## Files

```
<root>/
├── CLAUDE.md                 chief-of-staff rules for sessions started in the root
├── templates/TASK.md         card template used by `hq new` (edit freely)
├── templates/PROJECT.md      project template used by `hq project add`
├── projects/<name>/PROJECT.md  a project: kind, goal, brief
├── projects/<name>/icon.png   its icon picture on the board (or .jpg / .webp), if one is set
├── templates/lead.md         lead agent template
├── .claude/agents/           your leads, and secretary.md
├── secretary/                the secretary's memory: profile.md, people.md, playbooks.md, reports.md
│   ├── reports/              its reports; .drafts/, .reports.json and .pending.json track edits and windows
│   ├── feed/                 state.json (scan cursors and last results); zulip/ and jira/<date>.jsonl raw (30 days)
│   ├── messages/             the Messages page: state.json, view.json (what the board reads), img/
│   ├── wishes.json           `hq prefs`: what was offered (`asked`) and what became of it (`settled`, with the line written)
│   ├── house.json            the housekeeper: what was brought up, and the record of what it did
│   ├── watch.json            what `hq watch` saw last, and which results were told
│   └── intake/               state.json: what `hq intake` has made a task for, and its last scan
├── inbox.json                quick notes: {"last": n, "items": [{id, text, images, state, dest, alts, …}]};
│                             filed and deleted ones are kept 30 days
└── tasks/T-012-slug/
    ├── TASK.md               frontmatter + Goal / Status / Todo / Log
    ├── asks.jsonl            append-only events: {"type": "open"|"resolve"|"reopen"|"snooze"|"move"
    │                         |"delivered"|"undelivered", "id", …}: asked, answered, answered again,
    │                         Later, carried to a continued card, the answer handed to its session (or not)
    └── HISTORY.md            past the card budget: Links / Todos / Log, oldest first
~/.claude/hq/
├── bin/hq                    the CLI and hook entry point (thin: it imports only what the command needs)
├── hqlib/                    the CLI's code, one module per area (see Code layout below)
├── config.json               {"root": "<root>", "sites": {"jira": URL, "jenkins": URL}}
└── state/
    ├── sessions.json         session id → bound task, delivery cursor, turn start, finished
    ├── todo-seen.json        "T-012|todo text" → when an unstamped todo was first seen
    ├── worktrees.json        the last look of `hq worktrees`, what was removed, paths that may go
    ├── replies/              <session id>.json: a bound session's last reply (14 days)
    └── locks/                one lock file per card, project and HQ-wide write (`hq doctor --fix` prunes)
```

`hq board --json` is the read API for UIs (the Claude Pet panel uses it). It is compact JSON,
and an answered ask comes without `context` (the reply that raised it: the board shows it only
while the ask is open, and across every card it was most of the output, which the board reads
every few seconds); `hq asks T-012 --all --json` has it. `hq ask resolve`,
`hq todo` and `hq set` are the write API (`hq todo T-012 2 done --text "…"` matches the todo
by its text when #2 has moved, and refuses if it is gone). Everything is plain files, so cards can also live
in git.

## Code layout

`bin/hq` is a thin entry: `hq hook` imports `hqlib.hooks` and, for a session not bound to a task,
nothing past `hqlib.core` and `hqlib.sessions`; any other command builds the parser in `hqlib.cli`,
which imports only the module of the command it runs. A hook runs on every turn of every session,
so keep it that way: a module imports at its top only modules listed before it in the table below,
and reaches a later one with an import inside the function that needs it.

| Module | What it holds |
| --- | --- |
| `core` | paths and constants, small utilities, the card lock, the hq-* blocks of a reply |
| `sessions` | session bindings (`state/sessions.json`), the pet's live-session files, saved replies |
| `cards` | reading and writing TASK.md, todos, retired categories |
| `refs` | canonical URLs and keys, merging refs |
| `history` | the card budget and HISTORY.md |
| `projects` | the project registry, PROJECT.md sections, briefs, `hq project` |
| `memory` | what a duty remembers for its PR reviews |
| `asks` | the asks ledger and the status it moves |
| `protocol` | the text a bound session is given |
| `focus` | the Focus list, new cards |
| `aside` | tasks put aside: what brings them back |
| `toreview` | adding something to review by hand |
| `update` | applying an hq-update block, repeated @me todos |
| `continuation` | `hq continue` |
| `together` | tasks waiting for each other, handing a todo to another task, `hq split` |
| `starts` | sessions asked for with `task!:` or `to!:` |
| `inbox`, `feeds`, `intake`, `autoclose`, `watch`, `house` | notes, Zulip/Jira feeds, Auto intake, closing settled todos, watched links, the housekeeper |
| `messages` | `hq messages`: Zulip conversations, drafts, sending |
| `drafttold` | what became of a task's drafts: the card's log, and what its sessions are told |
| `comments` | Jira and Confluence comments for it: links, titles, mentions, Markdown to Atlassian's format |
| `merge` | `hq merge`: the PRs the user's todos ask to merge, whether each can go in, merging one |
| `wishes` | `hq prefs`: what the user said that sounds meant for good, and keeping it |
| `draftlinks` | the names in an email draft that have no link (PreToolUse) |
| `ghreview` | a PR review as a draft on its card, and posting it |
| `finish` | `hq finish` |
| `worktrees` | `hq worktrees`: sorting, removing and restoring what finished work left behind |
| `peek`, `onboard`, `status`, `garden`, `reports` | live sessions and Peek, scan/import, status, garden, the secretary's reports |
| `board`, `commands` | `hq board` / `hq show`, and the small card commands |
| `hooks`, `cli` | the hook entry, and the command line |

The tests check that no name is defined twice (in one module, or a function in two) and what a
hook loads.

## Tests

```bash
hq/tests/test_hq.sh      # installs into a throwaway HOME and exercises CLI + hooks
```
