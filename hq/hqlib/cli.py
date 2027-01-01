"""The command line: `hq <command>` parsed, and only the module that runs it imported.

Each command names its function as "module.function": importing every module up front would cost
each `hq` run (the board runs several a refresh) the time to load all of them.
"""
import argparse
import importlib

from .core import SITE_SERVICES
from .projects import PROJECT_KINDS


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(prog="hq", description="task headquarters for Claude Code")
    sub = ap.add_subparsers(dest="cmd")

    p = sub.add_parser("board", help="print the board"); p.add_argument("--all", action="store_true")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="board.cmd_board")
    p = sub.add_parser("show", help="print a task card and its open asks"); p.add_argument("task")
    p.set_defaults(fn="board.cmd_show")
    p = sub.add_parser("new", help="create a task card: hq new TITLE [--project P] [--template T] [--goal G] [--phase PH]")
    p.add_argument("title", nargs="?", default=""); p.add_argument("--slug")
    p.add_argument("--category", help=argparse.SUPPRESS)   # retired: projects group tasks now
    p.add_argument("--project"); p.add_argument("--goal", help="what done looks like (the card's Goal section)")
    p.add_argument("--template", help="one of the project's templates (PROJECT.md \"Templates\"): title, goal, todos")
    p.add_argument("--phase", help="the phase of its project this task belongs to")
    p.add_argument("--no-focus", action="store_true", help="don't add it to Focus")
    p.add_argument("--start", action="store_true", help="with --template: have a session started on it, which does Claude's todos up to the first of yours")
    p.add_argument("--from", dest="origin", metavar="TASK", help="the task it came out of: its project and first folder unless given, and the two are linked")
    p.add_argument("--lead"); p.add_argument("--workdir", action="append"); p.set_defaults(fn="commands.cmd_new")
    p = sub.add_parser("continue", help="continue an open task on a new card (its open todos, status and links "
                                        "carried over; the old card closed): hq continue T-072 [--title T]")
    p.add_argument("task"); p.add_argument("--title", help="the new card's title (default: the old one, re-dated)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="continuation.cmd_continue")
    p = sub.add_parser("secretary", help="the secretary: hq secretary [init [--lang zh|en]] [--json]")
    p.add_argument("action", nargs="?", choices=["show", "init"], default="show")
    p.add_argument("--lang", default="en"); p.add_argument("--json", action="store_true")
    p.set_defaults(fn="reports.cmd_secretary")
    p = sub.add_parser("report", help="the secretary's reports: hq report [auto|daily|weekly] [--since T] [--json] "
                                      "| keep FILE | list [--json]")
    p.add_argument("action", nargs="?", choices=["auto", "daily", "weekly", "keep", "list"], default="auto")
    p.add_argument("name", nargs="?", help="keep: the report's file name")
    p.add_argument("--since", help="start of the window (date or local time) instead of the default")
    p.add_argument("--no-gh", action="store_true", help="don't look up PR states with gh")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="reports.cmd_report")
    p = sub.add_parser("inbox", help="quick notes: hq inbox [list] | add TEXT [--image P] [--sort] | sort N-1 | "
                                       "move N-1 task|todo|note|update|me|unsorted [--task T-1 …] "
                                       "[--next … --state … --status … --done TODO …] | drop N-1 | restore N-1")
    p.add_argument("action", nargs="?", choices=["list", "add", "sort", "move", "drop", "restore"], default="list")
    p.add_argument("rest", nargs="*"); p.add_argument("--image", action="append")
    p.add_argument("--via", default="cli"); p.add_argument("--sort", action="store_true")
    p.add_argument("--claude", help="the claude CLI to sort with (default: found on PATH)")
    for f in ("task", "owner", "text", "title", "project", "workdir", "next", "state", "status"):
        p.add_argument("--" + f)
    p.add_argument("--done", action="append", help="update: an open todo it ticks (repeat for more)")
    p.add_argument("--category", help=argparse.SUPPRESS)   # retired: accepted, ignored
    p.add_argument("--all", action="store_true"); p.add_argument("--json", action="store_true")
    p.set_defaults(fn="inbox.cmd_inbox")
    p = sub.add_parser("feed", help="messages from outside into the inbox: hq feed [status] | zulip | jira "
                                      "[--site URL] | all [--since HOURS] [--no-sort] [--dry-run] [--json]")
    p.add_argument("action", nargs="?", choices=["status", "zulip", "jira", "all"], default="status")
    p.add_argument("--site", help="hq feed jira: your Jira site (https://<you>.atlassian.net), remembered as hq site jira")
    p.add_argument("--since", type=float, help="how many hours the first scan looks back (default: from the start of today)")
    p.add_argument("--no-sort", action="store_true"); p.add_argument("--dry-run", action="store_true")
    p.add_argument("--claude", help="the claude CLI to sort with (default: found on PATH)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="feeds.cmd_feed")
    p = sub.add_parser("messages", help="the board's Messages page: hq messages [list] | on | off | fetch | "
                                          "reply|done|back CONVERSATION | review CONVERSATION --url PR | "
                                          "hand CONVERSATION --task T-1|--title NEW [--do WHAT] [--note N] | unhand CONVERSATION --task T-1 | auto|manual TASK | pending | "
                                          "edit|queue DRAFT [--text T] [--to WHO] | unqueue|send|drop|restore DRAFT | opened|mailed EMAIL | settle | lookup [--json]")
    p.add_argument("action", nargs="?", default="list", choices=[
        "list", "on", "off", "fetch", "reply", "done", "back", "review", "hand", "unhand", "auto", "manual", "pending", "edit", "queue", "unqueue", "send", "settle", "lookup", "drop", "restore", "opened", "mailed"])
    p.add_argument("id", nargs="?", help="a conversation's key (dm:12) or a draft's id (D-3), as list prints them")
    p.add_argument("--text", help="the draft's text"); p.add_argument("--to", help="who it goes to: a name, '#channel > topic', a comment's issue or page link, or email addresses")
    p.add_argument("--subject", help="edit, opened: an email's subject"); p.add_argument("--verdict", help="queue: how a review goes out: request-changes, comment or approve")
    p.add_argument("--shown", help="queue: the name the user saw; refused when it is another now")
    p.add_argument("--url", help="review, hand: the PR's (or document's) link"); p.add_argument("--lang", default="en")
    p.add_argument("--task", help="hand, unhand: the task"); p.add_argument("--title", help="hand: a new task's title")
    p.add_argument("--do", default="", choices=["", "check", "merge", "review", "doc", "do", "brief"], help="hand: what the session is to do")
    p.add_argument("--note", default="", help="hand, review: the user's own words to the session")
    p.add_argument("--trust", default="", metavar="FOLDER", help="review: the user trusts this folder, the one it said is untrusted")
    p.add_argument("--seen", type=int, help="hand: the last message's id the user saw"); p.add_argument("--auto", action="store_true", help="hand: by itself")
    p.add_argument("--wait", action="store_true", help="hand: once the task's session, stopped on a prompt in its terminal, goes on"); p.add_argument("--session", help="hand --wait: that session")
    p.add_argument("--waited", action="store_true", help="hand: what --wait left, now"); p.add_argument("--off", default="", choices=["", "ended", "failed", "closed"], help="unhand: what waited is the user's again, and why")
    p.add_argument("--of", default="", help="unhand, hand --waited: that wait only (its id)")
    p.add_argument("--claude", help="the claude CLI to use (default: found on PATH)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="messages.cmd_messages")
    p = sub.add_parser("intake", help="work that comes in by itself (a duty's Auto intake): hq intake [scan] "
                                        "[--dry-run] [--json] | status | queue [--json] | start | check | uncheck | leave | unleave | nudge OWNER/REPO#N | "
                                        "add \"LINK OR WORDS\" | card OWNER/REPO#N | set DUTY run=yes|no ask_over=N per_day=N | remember|decline M-1 | forget DUTY RULE")
    p.add_argument("action", nargs="?", choices=["scan", "status", "queue", "start", "check", "uncheck", "leave", "unleave", "nudge", "set", "remember", "decline", "forget", "add", "card"], default="scan")
    p.add_argument("rest", nargs="*"); p.add_argument("--lang", choices=["zh", "en"], default="en"); p.add_argument("--trust", default="")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--claude", help="the claude CLI to start sessions with (default: found on PATH)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="intake.cmd_intake")
    p = sub.add_parser("autoclose", help="close todos whose PR merged, Jira issue is done or Jenkins build passed: "
                                           "hq autoclose [--dry-run] [--verbose] [--json]")
    p.add_argument("--dry-run", action="store_true"); p.add_argument("-v", "--verbose", action="store_true")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="autoclose.cmd_autoclose")
    p = sub.add_parser("site", help="this machine's Jira / Jenkins sites: hq site [jira|jenkins [URL | -]]")
    p.add_argument("service", nargs="?", choices=list(SITE_SERVICES)); p.add_argument("url", nargs="?")
    p.set_defaults(fn="feeds.cmd_site")
    p = sub.add_parser("bind", help="bind this Claude session to a task"); p.add_argument("task")
    p.add_argument("--session")
    p.add_argument("--move", action="store_true", help="move this session off the open task it is on"); p.set_defaults(fn="commands.cmd_bind")
    p = sub.add_parser("unbind"); p.add_argument("--session")
    p.add_argument("--unstarted", action="store_true", help="it never ran (its terminal didn't open): off its card too"); p.set_defaults(fn="commands.cmd_unbind")
    p = sub.add_parser("whoami", help="task bound to this session"); p.add_argument("--session")
    p.set_defaults(fn="commands.cmd_whoami")
    p = sub.add_parser("touch", help="mark a card as reviewed today"); p.add_argument("task")
    p.set_defaults(fn="commands.cmd_touch")
    p = sub.add_parser("log", help="append a decision/progress line"); p.add_argument("task")
    p.add_argument("message"); p.set_defaults(fn="commands.cmd_log")
    p = sub.add_parser("set", help="set frontmatter fields: hq set T-1 status=done next=...")
    p.add_argument("task"); p.add_argument("fields", nargs="+"); p.set_defaults(fn="commands.cmd_set")
    p = sub.add_parser("todo", help="mark todo #n: hq todo T-1 2 done|drop|open | date [--due D | --later D]")
    p.add_argument("task"); p.add_argument("index", type=int)
    p.add_argument("state", choices=["done", "drop", "open", "date"]); p.add_argument("--via", default="cli")
    p.add_argument("--due", help="date: do it by this day (YYYY-MM-DD)")
    p.add_argument("--later", help="date: out of sight until this day; neither: no date")
    p.add_argument("--text", help="the todo's text as last seen; used if #n no longer matches")
    p.set_defaults(fn="commands.cmd_todo")
    p = sub.add_parser("split", help="make todo #n a task of its own; the todo then waits for it: hq split T-1 2")
    p.add_argument("task"); p.add_argument("index", type=int); p.add_argument("--text", help="as for hq todo")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="together.cmd_split")
    p = sub.add_parser("starts", help="sessions asked for with task!: (the pet's): take | failed T-1 WHY")
    p.add_argument("action", choices=["take", "failed"]); p.add_argument("rest", nargs="*")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="starts.cmd_starts")
    p = sub.add_parser("finish", help="close a task with its open todos settled: hq finish T-1 [--status done|abandoned] "
                                        "[--move TODO …] [--drop TODO …] [--done TODO …] (moved ones go to a new card)")
    p.add_argument("task"); p.add_argument("--status")
    for f, h in (("move", "an open todo that goes to the follow-up card"), ("drop", "one you won't do"), ("done", "one that is done")):
        p.add_argument("--" + f, action="append", metavar="TODO", help=h + " (its text; repeat for more)")
    p.add_argument("--title", help="the follow-up card's title"); p.add_argument("--via", default="cli")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="finish.cmd_finish")
    p = sub.add_parser("watch", help="builds, PRs and other tasks a task waits on: hq watch [list] | add T-1 'URL [~12h] [=> what to do then]' | add T-1 '@Name what they are to do PR-URL [=> …]' | "
                                       "drop T-1 URL | run|pending [--lang zh|en] | sent|seen|dismiss KEY… (--json)")
    p.add_argument("action", nargs="?", choices=["list", "add", "drop", "run", "pending", "sent", "seen", "dismiss"], default="list")
    p.add_argument("rest", nargs="*"); p.add_argument("--lang", choices=["zh", "en"], default="en")
    p.add_argument("--session", help="sent: the session that was told")
    p.add_argument("--skip", help="run | pending: leave these out (watch,waits,wake,stale,tidy)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="watch.cmd_watch")
    p = sub.add_parser("house", help="the housekeeper: dated @claude todos and when they come up, next steps that look out of date, "
                                       "and what HQ did by itself: hq house [list] | undo h12 | dismiss ID")
    p.add_argument("action", nargs="?", default="list", choices=["list", "undo", "dismiss"]); p.add_argument("rest", nargs="*")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="house.cmd_house")
    p = sub.add_parser("look", help="the secretary's look over the board: what it proposes, at most three at a time, each checked against its source: "
                                      "hq look [list] | run [--force] | take L3 | refuse L3 --reason handled|minor|never | undo L3 | "
                                      "say TEXT | unsay S4 | allow L3 | on (--json)")
    p.add_argument("action", nargs="?", default="list", choices=["list", "run", "take", "refuse", "undo", "say", "unsay", "allow", "on"])
    p.add_argument("rest", nargs="*"); p.add_argument("--reason", choices=["handled", "minor", "never"], default="minor")
    p.add_argument("--lang", choices=["zh", "en"]); p.add_argument("--claude", help="the claude CLI to run")
    p.add_argument("--force", action="store_true", help="run: also when it is stopped, past the quota, or nothing is new")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="look.cmd_look")
    p = sub.add_parser("worktrees", help="git worktrees finished work left behind: hq worktrees [list] | scan [--task T-1] | "
                                           "remove PATH … [--look] | restore|keep|unkeep|fine|unfine PATH (--json)")
    p.add_argument("action", nargs="?", choices=["list", "scan", "remove", "restore", "keep", "unkeep", "fine", "unfine"], default="list")
    p.add_argument("rest", nargs="*"); p.add_argument("--task", help="scan: only this card's worktrees")
    p.add_argument("--older", type=float, metavar="HOURS", help="scan: only when the last look is older than this, or a task it found open was closed since")
    p.add_argument("--look", action="store_true", help="remove: also one with files found nowhere else, or commits not merged")
    p.add_argument("--sig", action="append", help="remove: what you were shown of each path (list --json); one that changed since is left")
    p.add_argument("--file", action="append", help="fine: only these of the files it is held back for (all of them without it)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="worktrees.cmd_worktrees")
    # Retired (projects and duties group tasks now): kept for old cards and scripts, not advertised.
    p = sub.add_parser("category")
    p.add_argument("action", choices=["list", "add", "rename", "remove"]); p.add_argument("names", nargs="*")
    p.add_argument("--to"); p.add_argument("--json", action="store_true"); p.set_defaults(fn="commands.cmd_category")
    p = sub.add_parser("project", help="hq project list | show NAME | brief NAME | add NAME [--kind goal|duty] "
                                         "[--title T] [--due D] [--parent DUTY] [--path DIR] | set NAME key=value... | "
                                         "section NAME goal|out|done_when|templates|intake|brief [TEXT] | check NAME N [done|open] | "
                                         "paths NAME DIR... | rename OLD NEW | remove NAME [--to OTHER] | auto | order NAME... | "
                                         "icon NAME [PICTURE | EMOJI | none]")
    p.add_argument("action", choices=["list", "show", "brief", "add", "set", "section", "check", "paths",
                                      "rename", "remove", "auto", "order", "icon"])
    p.add_argument("names", nargs="*"); p.add_argument("--path", action="append"); p.add_argument("--to")
    p.add_argument("--kind", choices=list(PROJECT_KINDS)); p.add_argument("--title"); p.add_argument("--due")
    p.add_argument("--parent", help="the duty a goal sits under")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="projects.cmd_project")
    p = sub.add_parser("focus", help="the Focus list: hq focus [add|remove|order T-012 ...] | park T-012 [--how news|date|hand] "
                                       "[--until YYYY-MM-DD] | undo|keep|seen T-012 [--json]")
    p.add_argument("action", nargs="?", choices=["show", "add", "remove", "order", "park", "undo", "keep", "seen", "carry"], default="show")
    p.add_argument("--how", choices=["news", "date", "hand"], default="news", help="park: what brings it back"); p.add_argument("--until", default="", help="park --how date: the day")
    p.add_argument("tasks", nargs="*"); p.add_argument("--json", action="store_true"); p.set_defaults(fn="commands.cmd_focus")
    p = sub.add_parser("ref", help="hq ref add|pin|remove T-1 <url or ticket> | restore T-1 <JSON from remove>")
    p.add_argument("action", choices=["add", "pin", "remove", "restore"]); p.add_argument("task"); p.add_argument("ref")
    p.set_defaults(fn="commands.cmd_ref")
    p = sub.add_parser("workdir", help="hq workdir add|remove T-1 PATH | restore T-1 <JSON from remove> — the task's folders (New session starts in the first)")
    p.add_argument("action", choices=["add", "remove", "restore"]); p.add_argument("task"); p.add_argument("path")
    p.set_defaults(fn="commands.cmd_workdir")
    p = sub.add_parser("trust", help="whether Claude Code trusts a folder yet, as JSON; --accept records that you do")
    p.add_argument("path"); p.add_argument("--accept", action="store_true")
    p.add_argument("--shown", help="--accept: the folder the user was asked about; refused when it is another by now")
    p.set_defaults(fn="trust.cmd_trust")
    p = sub.add_parser("addtodo", help="append a todo: hq addtodo T-1 '@me send the reply'")
    p.add_argument("task"); p.add_argument("text"); p.set_defaults(fn="commands.cmd_addtodo")
    p = sub.add_parser("ask", help="hq ask add <task> <text…> | resolve <ask-id> <res> [note…] | reopen <ask-id>")
    p.add_argument("action", choices=["add", "resolve", "reopen", "delivered", "snooze"]); p.add_argument("target")
    p.add_argument("rest", nargs="*"); p.add_argument("--via", default="cli"); p.add_argument("--note")
    p.add_argument("--session"); p.add_argument("--undo", action="store_true")
    p.add_argument("--until", help="snooze, resolve … later: hide the ask until this local time (default: tomorrow 00:00; \"\" clears)")
    p.set_defaults(fn="commands.cmd_ask")
    p = sub.add_parser("asks", help="list open asks"); p.add_argument("task", nargs="?")
    p.add_argument("--all", action="store_true"); p.add_argument("--json", action="store_true")
    p.set_defaults(fn="commands.cmd_asks")
    p = sub.add_parser("scan", help="recent sessions from existing transcripts, grouped by repository (onboarding)")
    p.add_argument("--days", type=int, default=60); p.add_argument("--json", action="store_true")
    p.add_argument("--apply-projects", action="store_true"); p.add_argument("--only")
    p.set_defaults(fn="onboard.cmd_scan")
    p = sub.add_parser("import", help="create the projects and task cards of an onboarding plan (JSON; /hq-onboard writes it)")
    p.add_argument("plan", help="the plan's file, or - for stdin")
    p.add_argument("--dry-run", action="store_true", help="check it and show what it would create; write nothing")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="onboard.cmd_import")
    p = sub.add_parser("sessions", help="live Claude Code sessions (needs Claude Pet)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="peek.cmd_sessions")
    p = sub.add_parser("peek", help="recent messages of a live session"); p.add_argument("session")
    p.add_argument("-n", type=int, default=8); p.add_argument("--json", action="store_true")
    p.add_argument("--meta", action="store_true",
                   help="with --json: an object with title, cwd, live, tool calls, the turn, Claude's todos")
    p.add_argument("--tool", metavar="ID", help="one tool call's full input and output (id from --meta items)")
    p.add_argument("--commands", action="store_true",
                   help="the skills this session can run as slash commands, as Claude Code listed them")
    p.set_defaults(fn="peek.cmd_peek")
    p = sub.add_parser("files", help="documents, pages and pictures a session made, or in its folders")
    p.add_argument("--session", default=""); p.add_argument("--task", default="")
    p.add_argument("--dir", default="", help="list this folder (one of the session's or the task's, or inside one)")
    p.add_argument("--find", default="", help="search those folders by file name"); p.add_argument("--json", action="store_true")
    p.set_defaults(fn="peek.cmd_files")
    p = sub.add_parser("find-file", help="the file on disk a path in a session's reply means")
    p.add_argument("path"); p.add_argument("--session", default=""); p.add_argument("--task", default="")
    p.add_argument("--cwd", default=""); p.add_argument("--json", action="store_true")
    p.set_defaults(fn="peek.cmd_find_file")
    p = sub.add_parser("jumps", help="how often you jumped to a terminal, by session state and where you clicked")
    p.add_argument("--days", type=int, default=7); p.add_argument("--json", action="store_true")
    p.set_defaults(fn="peek.cmd_jumps")
    p = sub.add_parser("history", help="sessions that worked on a task, newest first (to resume one)")
    p.add_argument("task"); p.add_argument("--json", action="store_true"); p.set_defaults(fn="peek.cmd_history")
    p = sub.add_parser("status", help="where tasks stand, with flags where card and sessions disagree "
                                        "(default: every open task)")
    p.add_argument("tasks", nargs="*"); p.add_argument("--focus", action="store_true", help="the Focus list's tasks")
    p.add_argument("--flagged", action="store_true", help="only tasks with a flag")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="status.cmd_status")
    p = sub.add_parser("garden", help="what a look over the board would tidy: zombie tasks, finished tasks with a "
                       "session still running, cards over budget, likely duplicates [--json]")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="garden.cmd_garden")
    p = sub.add_parser("doctor", help="check HQ itself: hook wiring, stale session bindings, state files, asks an old "
                       "`later` closed — --fix clears what is HQ's own state [--json] [--days N]")
    p.add_argument("--fix", action="store_true"); p.add_argument("--json", action="store_true")
    p.add_argument("--days", type=int, default=30, help="a bound session quiet this long is over (default 30)")
    p.set_defaults(fn="doctor.cmd_doctor")
    p = sub.add_parser("merge", help="the PRs your open todos ask you to merge, and whether each can go in [list] | do URL --head SHA --base BRANCH [--json]")
    p.add_argument("action", nargs="?", choices=["list", "do"], default="list"); p.add_argument("url", nargs="?", default="")
    p.add_argument("--head", default="", help="do: the commit you looked at; another one by now is not merged")
    p.add_argument("--base", default="", help="do: the branch you were shown it goes into; not merged when it goes into another by now")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn="merge.cmd_merge")
    p = sub.add_parser("prefs", help="what you said you want from now on, to keep or not: [list] | keep P-1 [TEXT] | project P-1 [TEXT] | once P-1 | undo P-1 [--json]")
    p.add_argument("action", nargs="?", choices=["list", "keep", "project", "once", "undo"], default="list"); p.add_argument("id", nargs="?", default="")
    p.add_argument("text", nargs="*"); p.add_argument("--json", action="store_true"); p.set_defaults(fn="wishes.cmd_prefs")
    p = sub.add_parser("hook", help="(internal) Claude Code hook entry point")
    p.set_defaults(fn="hooks.cmd_hook")

    args, extra = ap.parse_known_args()
    if extra:
        # Python < 3.12's argparse fills a nargs="*" positional with the first run of positionals
        # only, so `hq inbox add --sort TEXT` (or `add --json -- "-x"`) leaves TEXT over. For inbox
        # the leftovers are more of `rest`, in order; anything option-like before "--" is a typo.
        cut = extra.index("--") if "--" in extra else len(extra)
        bad = [x for x in extra[:cut] if x.startswith("-")]
        if getattr(args, "fn", None) != "inbox.cmd_inbox" or bad:
            ap.error("unrecognized arguments: " + " ".join(bad or extra))
        args.rest = list(args.rest or []) + extra[:cut] + extra[cut + 1:]
    if not getattr(args, "fn", None):
        ap.print_help()
        return
    module, name = args.fn.split(".")
    getattr(importlib.import_module("." + module, __package__), name)(args)
