# Claude Pet

**English** · [中文](README.zh-CN.md)

[![CI](https://github.com/ZephTu/claude-pet/actions/workflows/ci.yml/badge.svg)](https://github.com/ZephTu/claude-pet/actions/workflows/ci.yml)

Two things for people who run many Claude Code sessions at once on a Mac — or on Windows ([how it differs](docs/windows.md)):

- **The pet** — a cat on your desktop that shows, at a glance, what every session is doing: working, finished, or waiting for you.
- **The Task Board** — a window behind the cat that keeps track of the *work*: what each session is for, what it asked you, what you still owe it — so any session can be closed and the next one picks up where it left off.

<img src="docs/images/cat.gif" width="300" alt="One turn as the cat lives it: asleep, starting work, raising a paw for approval, shouting when ignored, back to work, cheering the finished turn, and dozing off again">

## The pet: every session at a glance

The cat's posture is the state of all your sessions together — asleep when everything has stopped, typing while something works, a raised paw when a session needs your approval or an answer, on its hind legs shouting when you have ignored it for a minute. It never makes a sound and never posts a system notification; it changes in the corner of your eye.

![Every state the cat can show](docs/images/cat-states.png)

- **Click the cat** for the session list, grouped by what wants you first: *Needs you* (approvals, questions), *Finished* (turns you have not looked at, each with the first line of Claude's last reply), *Running*.
- **Allow or Deny** a permission prompt from the list without going back to the terminal — whichever answer comes first, there or here, counts.
- **Jump to the terminal tab** a session runs in (↗): Orca, iTerm2, Terminal, Ghostty 1.4+, and VS Code / Cursor (to the window).
- **English or 中文**: right-click → Settings → Language · 语言 switches the menus, the session list, the Task Board and its guide (or follows the system).
- **Finish bubbles** name the session that just finished and what it said; a count by the cat's ear says how many are unread.
- **Hover the cat** for your 5-hour and weekly quota; **hover a row** for its path, context use, model and the last tool call. Each row shows its context as `210k·70%`: the tokens, and their share of the auto-compact window (what `/autocompact` set, read from user settings only); the cat speaks up when a session crosses two thirds of it.
- **Mute, postpone, rename or pin** a session from its row. A muted one comes back the next time you type into it.
- It notices a session **going round in circles** (four failed tool calls in a row) and work **left running in the background** after a turn ended.

**The full tour** — every state, every button, and why each works the way it does: [docs/pet.md](docs/pet.md).

### What the pet can't see

- **Only sessions started after the install.** Hooks load when a session starts; windows already open are invisible until restarted.
- **An Esc interrupt sends no signal.** Claude Code emits no hook for it, so the pet reads Claude Code's own session status instead: such a turn shows *No recent activity* about 10 seconds later (90 seconds if that status is unavailable) rather than "finished".
- **A turn waiting on a background agent isn't "finished".** It is shown as waiting, and reported done only when the agent wakes the session again.
- **Multiple-choice questions** (`AskUserQuestion`) get no buttons on the pet — the picks are the answer, so its row takes you to the terminal. The Task Board can answer them: the session's row there has **Answer…**, which sends your picks to Claude Code as if chosen in the terminal (while the pet is running).
- **Jumping and messaging depend on the terminal.** Jump: Orca, iTerm2, Terminal, Ghostty 1.4+; VS Code-family editors only to the right window, not the tab; anything else has no ↗. Sending a message from the Task Board: Orca, iTerm2 and Terminal, plus background `claude --bg` sessions between turns (the board continues them with the message). Stop works for both; Resume reuses an idle tab of the same name.
- **Quota, context and model need your statusline.** Claude Code hands them only to the statusline command; [claude-hud](https://github.com/jarrodwatts/claude-hud) or `pet-emit --statusline` has to save them ([how](docs/pet.md#optional-reading-quota-from-your-statusline)). Without that, everything else works.
- **macOS 14+**, or Windows 10 / 11 (see [docs/windows.md](docs/windows.md): some board features are Mac only there). On the Mac it is not signed by an Apple Developer ID (the installer strips the quarantine flag; Gatekeeper may still ask). Click-through is a rectangle, not the cat's outline. Animating costs about 7% of one core and 310 MB.

## The Task Board

With a dozen sessions open across several repos, the hard part stops being the work. It is remembering what each session was for, what it asked you, and whether you ever answered. The Task Board (HQ) moves that out of the conversations and into **task cards**: one per piece of work, with a status, a next step, todos and a log. A session bound to a task reads the card before it starts and writes progress back, so the card — not any one conversation — is the record.

**Double-click the cat** to open it (or right-click → **Task Board…**). Already have weeks of Claude Code sessions? [Onboarding](#onboarding-start-from-the-sessions-you-already-have) turns them into a board for you.

<img src="docs/images/board-today.png" width="900" alt="The Focus page: the tasks you keep in view in four columns — Needs you, Running, Ready, Blocked — each card with its open questions, your todos, its next step and its session">

The board opens on **Focus**: the tasks you keep in view (it doesn't reset each day), in four columns — *Needs you*, *Running*, *Ready*, *Blocked* — each card with its open questions, your todos, its next step and its sessions. What you put aside folds into one line below and comes back by itself when there is news or on the day you set. The other tabs:

- **To review** — the PRs, documents and other things people ask you to look at, by whose move it is, kept apart from your own work.
- **Projects & duties** — every line of work, each with a page (below).
- **Needs you** — every unanswered question, your todos, and quick notes still to sort, with a count on its tab.
- **Helpers** — a housekeeper that follows rules (passes on results, brings up dated work, tidies; no model), the Secretary, and the jobs on a timetable (below).

Along the top: **Quick note** (jot a line, a link or a screenshot; a small model files it into the right task as a todo, a log line or a new card — also from anywhere with ⌃⌥⌘N, once you turn it on in the pet's right-click menu → Settings), a task filter, **+ New**, Settings, and the built-in **Guide**. The status bar shows sessions, open questions, todos and your quota.

### Questions, answered in one go

A session ends its reply with the questions it needs answered; they become **asks** on the board and stay there until you answer — nothing you skip is taken as "no". Answer them on the card, in **Needs you**, or in the task itself:

- **Yes** — go ahead, or as suggested. Write your own answer in the note if you like (several lines, screenshots welcome).
- **No**.
- **To todo** — it is really something you will do yourself.
- **Later** — the question stays, out of sight until tomorrow, and the session is told you'll answer later.

Pick an answer for each, then send them together as one message:

<img src="docs/images/board-asks.gif" width="560" alt="Three questions from one session in the task's window, under its conversation: an answer is picked for each, with a note on the first and the third turned into a todo, then all three are sent at once and the new todo appears">

The answer goes straight into the session that asked (Orca, iTerm2, Terminal, or a background session between turns), or reaches it at the start of its next turn. With several sessions on one task, only the one that asked is told.

### A task, opened

<img src="docs/images/board-task.png" width="900" alt="A task's window: on the left its session's conversation, the questions it asked and the reply box; on the right the next step, todos and log">

Click a card and the task opens in a window: its conversation on the left, with the questions it asked and one box to answer and reply from; the rest on the right.

- **Sessions** — a tab each, with ↗ to jump to its terminal, ■ to stop it and × to unbind it. **New session** starts Claude in the task's folder, bound to the task from its first prompt; **Earlier sessions** can be picked up with **↻ Resume**.
- **Next** — the next step. **Continue today** carries a long-running task on in a fresh card.
- **Todos** — `@me` for you, `@claude` for a session. **▶ Do it** hands a Claude todo to the task's session, or starts one to do it.
- **Log** — the decisions and findings, timestamped to the second.

### Projects and duties

<img src="docs/images/board-project.png" width="900" alt="A project page: goal, out of scope, done-when criteria with one ticked, due date, the brief given to every session, and the project's tasks in columns">

A project is a line of work, not a folder:

- a **duty** — a standing responsibility, like CI or code review;
- a **goal** — it ends, maybe on a due date, and can sit under a duty.

Each one has a page: its goal, what is out of scope, the criteria that say it's done (or, for a duty, healthy), phases, and a **brief** — the rules every session on its tasks is given, like "one PR per task" or "never touch production config". Its tasks sit in four columns: *Needs you*, *Running*, *Ready*, *Blocked*.

### Talk to a session from the board

<img src="docs/images/board-peek.png" width="900" alt="The conversation window: the last messages of a session, rendered, with a reply box at the bottom">

👁 opens a session's recent conversation — in its task's window, or in one of its own when it has no task; reply from the box at the bottom (paste or drop images too). Files it names open beside it, in the reading area: Markdown, HTML pages and pictures, two side by side if you like, with a list of everything the session made. A reply arrives exactly as if you had typed it in the terminal — queued if the session is busy.

### The secretary

<img src="docs/images/board-secretary.png" width="900" alt="The secretary's window: an evening report listing what moved, what is stuck and what waits on you; on the right, what it keeps an eye on and the jobs it runs by itself">

The **Secretary** is one Claude session for the whole board. Ask it "what is waiting on me?" or "why is T-015 stuck?". It writes an evening report on a schedule, keeps an eye on what has stalled, and can tick todos that are clearly finished. It proposes changes to the board rather than making them, and its memory (who's who, how you like reports) is plain files you can edit.

### Scheduled jobs

<img src="docs/images/board-jobs.png" width="900" alt="Scheduled jobs: three jobs with their timetable, next run, recent runs and Run now">

The lower half of the **Helpers** tab runs a Claude prompt (`claude -p`, skills and MCP tools included) or a shell command on a timetable — every N minutes, daily, weekdays, some days, or cron. It shows every job with its recent runs and the next run; each run's reply, steps and log open with a click. Jobs run under launchd, so they run with the pet closed, and a failure gets a notice from the cat. A job either starts a new session every run (keeping only the newest few) or keeps continuing one session.

**And the small things:** drafts you were typing survive a restart; removing or unbinding anything takes two clicks; the whole board, its guide included, is in English and Chinese.

HQ is optional and installed after the pet — see [hq/README.md](hq/README.md) for how it works, the `hq` CLI and the card format.

## Install

Requirements: macOS 14+, [Claude Code](https://claude.com/claude-code), and a Swift toolchain (Xcode Command Line Tools) to build from source. HQ also needs `python3` (standard library only).

```bash
./scripts/install.sh                              # the pet
hq/install.sh --root ~/claude-hq                  # optional: the Task Board; lists every change and asks first
hq/install.sh --root ~/claude-hq --no-hooks       # the board and CLI only, settings.json untouched
```

**Windows:** install the pet from the CI bundle with `install.ps1`, and HQ with the same `hq/install.sh` from Git Bash. Step by step: [docs/windows.md](docs/windows.md).

### Install with Claude

Open Claude Code anywhere and paste:

> Install Claude Pet and its Task Board from https://github.com/ZephTu/claude-pet — follow "Install with Claude" in its README — then set the board up from my existing sessions.

**For Claude, doing that install** — in this order, and ask the user wherever it says so:

On Windows: in step 1 check for Windows 10 / 11, `claude.exe`, Git Bash and a python.org Python instead of macOS and Swift; in step 4 install the pet from the CI bundle as [docs/windows.md](docs/windows.md) says; run every `hq/install.sh` in Git Bash.

1. **Check** macOS 14+ (`sw_vers -productVersion`), a Swift toolchain (`swift --version`; if missing, the user runs `xcode-select --install` — a system dialog — and tells you when it is done), `python3`, and that `~/.claude` exists. Stop and say what is missing.
2. **Clone** `main` to a folder the user is fine keeping (it is what gets built; e.g. `~/claude-pet`), and install from that checkout only — never a branch, never `--force`.
3. **Ask** where the task cards should live (suggest `~/claude-hq`). Run `hq/install.sh --root <that folder>` without `--yes`: outside a terminal it prints every change it would make (`settings.json` hooks, slash commands, folders) and stops. Show the user that list and ask before going on. If they don't want HQ's hooks, add `--no-hooks`.
4. **Install**: first ask the user to run `./scripts/make-signing-cert.sh` in their own terminal (in Claude Code: `! ./scripts/make-signing-cert.sh`): it waits on a macOS dialog for their login password, where they choose *Always Allow*, and keeps the pet's permissions across reinstalls. Then the pet with `./scripts/install.sh` (it builds, wires its hooks — `settings.json` is backed up first — and starts the cat), then HQ with `hq/install.sh --root <folder> --yes`.
5. **Onboard**: read `~/.claude/commands/hq-onboard.md` and follow it (the `/hq-onboard` command was just added, so this session may not know it yet). It asks the user before creating anything.
6. **Finish** by telling the user: double-click the cat to open the board (or right-click → Task Board…); hooks act only in sessions started from now on, so restart the ones that should be tracked; Claude Code keeps transcripts for about 30 days by default (`cleanupPeriodDays`), so older work won't show up.

**The pet's installer edits `~/.claude/settings.json`**, appending eleven hooks and leaving your own settings and hooks as they were — same keys, same values, though the file is rewritten with its keys sorted and its own indentation; the file is backed up first, written atomically and verified. A `settings.json` that is a symlink (into a dotfiles repo, say) is edited through the link, and the backup next to it is a copy of the contents. HQ adds three more (unless `--no-hooks`), which act only in sessions bound to a task. Hooks take effect in **newly started** sessions.

**`scripts/install.sh` installs the checkout it runs in**, so it first fetches `origin/main` (giving up after 20 seconds and using the last fetched copy) and checks that the checkout contains all of it. If not — a feature branch cut before a fix merged — it lists the missing commits and stops; run from an interactive terminal it asks first. `--force` (or `CLAUDE_PET_INSTALL_ANYWAY=1`) installs anyway. Otherwise the installed pet would quietly lose fixes that are already merged.

**Run `./scripts/make-signing-cert.sh` once per Mac, before the first install**, so macOS stops asking for the pet's permissions (Files and Folders, Automation for the terminal jump, the firewall's incoming connections) after every reinstall. It creates a self-signed code-signing certificate, "ClaudePet Local Signing", in your login keychain; macOS asks once whether `codesign` may use its key (enter your login password, choose *Always Allow*). From then on `scripts/build-app.sh` signs with it, so every build has the same signature and the permissions you granted stay granted; the first install signed this way asks once more. Without it builds are ad-hoc signed, which works the same but is a new app to macOS each time. Running it again checks that `codesign` can still use the key (and asks again if that dialog was dismissed); `--remove` deletes the certificate, which `scripts/uninstall.sh` keeps; `CLAUDE_PET_SIGN_IDENTITY=-` forces an ad-hoc build.

What it keeps: each session's current state, one record per finished turn (7 days), and **one line of each conversation** — the first line of Claude's last reply. Your prompts are never stored, and the pet makes **no network requests**. The Task Board reads live sessions' recent messages from their local transcripts to show them; nothing is sent anywhere. Details: [docs/pet.md](docs/pet.md#what-it-touches).

```bash
./scripts/uninstall.sh      # hooks, app and launch agent removed; settings.json keeps your settings
                            # (keys sorted and re-indented, so not byte for byte; backups stay next to it)
                            # (stops first if your statusline still runs pet-emit; lists what it leaves in ~/.claude/pet)
hq/uninstall.sh             # HQ's hooks and commands removed; your task cards are kept
./scripts/package.sh        # a tarball with a prebuilt binary and a one-click installer, to send to someone
```

## Onboarding: start from the sessions you already have

If you have used Claude Code for a while, your work is already on disk: every session's transcript is under `~/.claude/projects`. You don't need to type the board in by hand — let Claude draft it from those transcripts.

1. **Install the pet and HQ** (above), with HQ's hooks, so bound sessions get the task rules.
2. **In any Claude Code session, run `/hq-onboard`** — or `/hq-onboard 30` to look back 30 days instead of 60. Until you have projects, the board's **Projects & duties** page shows *Start from the sessions you already have*, with a button that copies the command.
3. **Claude reads your recent sessions** and drafts the board:
   - the **lines of work** — which are duties and which are goals; one repository often holds several, and some work spans repositories;
   - a **task card for each piece of work**, with a status, the next step, open todos (yours as `@me`), related PRs and tickets, and the sessions that worked on it;
   - a **confidence** for each card, because statuses are inferred from the conversations.
4. **You review the plan.** Nothing is written until you confirm. Rename, merge, move tasks between projects, or drop anything — personal and throwaway folders are common.
5. **It creates the board**: projects, task cards, and bindings. Live sessions get their task's rules with their next message. Ended sessions are listed on their cards, so **↻ Resume** brings one back where it stopped. Each card's log says it came from onboarding and how sure Claude was; check the low-confidence ones first.

Then open the board (double-click the cat) and adjust anything on **Projects & duties**. Running `/hq-onboard` again later is safe: it skips the projects and tasks that already exist and the sessions already bound.

From then on, bind each session to the task it is for:

```text
/task T-012               in a session: bind it to T-012 and pick up from its card
/task Rerun perf baseline create a new card and bind to it
                          (a session still at work on a task stays there: the other task gets its own)
/board                    open questions, your todos and every open task, in the terminal
```

— or start sessions from a card with **New session**, already bound.

The everyday loop for new work: press **⌃⌥⌘N** (turn it on in the pet's right-click menu → Settings), type a sentence and press Enter. The cat sorts it: a new card lands in Focus under its project (or the line joins the task it belongs to). Open the card, press **New session**, and the session starts bound, reads the card and reports.

Your transcripts are read on your machine. The drafting is done by Claude in the session you ran `/hq-onboard` in, the same way any session sees what it reads.

## More

- [docs/pet.md](docs/pet.md) — the pet in full
- [docs/windows.md](docs/windows.md) — Claude Pet on Windows: install, what works, what doesn't yet
- [hq/README.md](hq/README.md) — the Task Board: how it works, the `hq` CLI, the card format
- [promo/](promo/README.md) — the 3:09 demo film (Chinese narration) and how it is built
- [docs/development.md](docs/development.md) — tests, debugging hooks, and three things to know before changing anything

## License

MIT — see [LICENSE](LICENSE).
