# Antigravity in Claude Code

Hand a task, a diagnosis or a review from Claude Code to Google Antigravity (the `agy` CLI, Gemini models) and get the answer back in the same session. It works the way the Codex plugin's `/codex:rescue` does.

This is an unofficial plugin. It is not affiliated with Google or Anthropic.

## What you need

- The Antigravity CLI on your `PATH`, signed in (`agy login`). Your account must be able to run `agy --mode auto`.
- Node.js 18.17 or newer.
- Git, for read-only runs.

## Install

```
/plugin marketplace add Vakci/antigravity-in-claude
/plugin install agy@antigravity-in-claude
```

Restart Claude Code afterwards so the command and the subagent load.

## Use

```
/agy:rescue the cart total is wrong when a coupon and free shipping combine; find the cause and fix it
/agy:rescue --read-only review the changes on this branch against main and list real bugs only
/agy:rescue --resume apply the second fix you proposed
/agy:rescue --background --model <model id> --effort high port the importer to the new API
```

Claude can also call the `agy:agy-rescue` subagent on its own when it wants a second opinion.

`/agy:cancel` stops the agy job that is running for the repository.

| Flag | Effect |
| --- | --- |
| `--write` / `--read-only` | Let agy change files, or keep it away from them. The subagent picks `--write` unless the request is a review, a diagnosis or research. |
| `--resume` / `--fresh` | Continue the last agy conversation for this repository, or start a new one. |
| `--model <id>` | A model from `agy models`. Left to agy's default when not given. |
| `--effort <level>` | `none`, `low`, `medium`, `high`, `xhigh` or `max`. |
| `--background` / `--wait` | Run the subagent in the background or wait for it. |

## How read-only works

The `agy` CLI has no mode that stops it from writing: in our tests it created and edited files in plan mode, in the default mode and with `--sandbox`. So a read-only run does not trust a mode. The plugin clones your repository into a temporary folder, copies your uncommitted and untracked files over it, runs agy there and deletes the folder afterwards. agy sees the same branches, tags and `origin/*` refs, so `git diff main...HEAD` means what you expect.

What this protects is the repository: its files and its git data. agy still runs commands on your machine under its own permission system, so it is not a sandbox for the machine. Files that git ignores (`node_modules`, `.env`, build output) are not in the copy, which means agy cannot run your test suite in a read-only run.

Read-only runs need a git repository. Outside one, pass `--write`.

## Long tasks

One Bash call in Claude Code can last 10 minutes at most, so the plugin runs agy as a separate job. The subagent starts the job and waits for it in rounds of up to 9 minutes until agy is done; a task can run for as long as agy needs. Because the job is separate, stopping the subagent does not stop agy. Use `/agy:cancel` for that. Files agy had already changed stay as they are.

## Good to know

- Write runs use `agy --mode auto`, so agy edits files and runs commands without asking.
- The ids of the last conversation and the last job are kept in `.git/agy-companion.json` (in the temp folder when there is no repository).
- A prompt longer than about 20,000 characters is passed through a temporary file, because Windows limits the length of a command line.
- `agy usage` shows how much quota is left.

## Development

```
node --test plugins/agy/scripts/
claude plugin validate .
```

`plugins/agy/bin/antigravity-rescue` is the command the subagent runs; Claude Code puts a plugin's `bin/` folder on the Bash tool's PATH. It must stay executable. When you commit from Windows, set the bit yourself: `git update-index --chmod=+x plugins/agy/bin/antigravity-rescue`.

Because the plugin ships a `bin/` folder, claude.ai and Cowork do not install it. It needs the local `agy` CLI anyway, so it is for Claude Code only.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
