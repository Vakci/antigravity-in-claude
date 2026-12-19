---
description: Hand an investigation, a fix or a review to Google Antigravity (agy CLI) through the agy rescue subagent. Read-only runs need a git repository; --resume continues this repository's last agy conversation
argument-hint: "[--background|--wait] [--read-only|--write] [--resume|--fresh] [--model <neon|carbon|hydrogen|helium|id>] [--effort <none|low|medium|high|xhigh|max>] [what agy should investigate, fix, review or continue]"
allowed-tools: Agent, AskUserQuestion
---

Invoke the `agy:agy-rescue` subagent via the `Agent` tool (`subagent_type: "agy:agy-rescue"`), forwarding the raw user request as the prompt.
`agy:agy-rescue` is a subagent, not a skill — do not call `Skill(agy:agy-rescue)` or `Skill(agy:rescue)`.
The final user-visible response must be agy's output verbatim.

Raw user request:
$ARGUMENTS

Execution mode:

- If the request includes `--background`, run the subagent in the background. If it includes `--wait` or neither flag, run it in the foreground.
- `--background` and `--wait` are for Claude Code only. Do not treat them as part of the task text.
- Leave `--read-only`, `--write`, `--resume`, `--fresh`, `--model` and `--effort` in the forwarded request. The subagent turns them into flags.

Operating rules:

- The subagent is a thin forwarder. It starts the task through the agy companion script, waits for it (in rounds of up to 9 minutes when the task is long) and returns the output as it is.
- If the subagent is stopped while agy is still working, the job keeps running. Stop it with `/agy:cancel`.
- Do not paraphrase, summarize or rewrite agy's output, and do not add commentary before or after it.
- Do not ask the subagent to inspect files, monitor progress or do follow-up work of its own.
- Without `--write`, and for requests that only ask for review, diagnosis or research, agy runs in a disposable copy of the repository: it sees the uncommitted changes but cannot change the real files.
- A read-only run needs a git repository, because the disposable copy is a clone of it. Outside a repository the script says so; do not switch to `--write` on your own, ask the user.
- `--resume` continues the last agy conversation of the current repository; every repository has its own. When none is recorded the script says so; ask the user whether to run the task as a new conversation.
- If the output says the `agy` command was not found, tell the user to install the Antigravity CLI and run `agy login`.
- If the user did not supply a request, ask what agy should investigate, fix or review.
