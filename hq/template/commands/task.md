---
description: Bind this session to an HQ task (or a new one) and pick up from its card; one that has a task already hands the work to a session of its own
argument-hint: "[T-012 | title of a new task]"
---
HQ binds a Claude Code session to a task card so the card, not the conversation, carries the state. Each task has a session of its own: one already at work on an open task stays on it.

Argument: `$ARGUMENTS`

1. If the argument is empty: run `~/.claude/hq/bin/hq board` and show the user the open tasks whose `workdirs` include the current directory first. Ask which task to work on, or whether to create a new one. Stop there.
2. If the argument looks like a task id (`T-` followed by digits): run `~/.claude/hq/bin/hq bind <id>`. If it answers that this session stays on the task it has, do what it says: hand the work over with its background, tell the user in a line that a session of its own takes it up there, and skip step 4. Add `--move` only if the user said that this very session is to move.
3. Otherwise treat it as the title of a new task. Run `~/.claude/hq/bin/hq whoami`, then `~/.claude/hq/bin/hq new "<title>" --workdir "$PWD"` (add `--lead` if the user said so), with `--from <id>` when whoami printed a task id (without it if hq finds no such task). Go on with the id it prints as in step 2.
4. After binding, follow the rules the bind command prints for the rest of this session. Read the card, then reply with three short lines: where the task stands, the next step, and anything waiting on the user.
