# Blacken-Config

My settings, Claude Code parts, and workflows: Herdr (the terminal app `herdr` and the desktop app `herdr-app`), Claude Code hooks, and the `dispatch` workflow.

## Layout

```
config/       app settings, copied to ~/.config
claude/       Claude Code parts, copied to ~/.claude
workflows/    Claude Code workflows, each with its own README and install.sh
tools/        the repo scripts and the sync units (systemd, Windows)
```

- `config/herdr/` goes to `~/.config/herdr`
  - `config.toml`: keys, theme, sidebar, toast, worktrees
  - `scripts/confirm-close-pane.sh`: asks before a pane closes (`prefix+x`)
  - `plugins/config/`: settings for the plugins
  - `plugins.txt`: the plugin repos and the commit that I use
- `config/herdr-app/` goes to `~/.config/herdr-app`
  - `settings.json`, `keys.json`, `programs.json`
  - `layouts/`: `main-drag` is the active layout
  - `themes/`
  - `mods/`: my own mods and mods that do not ship with Herdr
    - `agents-drag`, `pane-drag`, `tabs-drop`: drag an agent onto a tab to move it there
    - `herdr-md`, `linear`, `over9k-usage`, `revive`, `space-switcher`, `tmux-prefix`
- `claude/hooks/session-namer.sh` goes to `~/.claude/hooks`. It names each Claude Code session, for example `DAW-16 E2E test copytrade limit entry`. Herdr shows these names in the agents list.
- `claude/hooks/shift-left.sh` goes to `~/.claude/hooks`. It is a `Stop` hook. When my last message corrects the agent, the agent must end its reply with a `Shift left:` block: the mistake, a check that catches this class of mistake earlier (a lint rule, test, or hook first; a text rule only when no check fits), the file, and "Add it? yes or no".
  - A Sonnet call with no tools reads my last message and the agent's reply before it, and answers `correction` true or false (about 2 to 3 s, once per message). It uses the saved login of the Claude config folder. Claude Code does not pass `CLAUDE_CODE_OAUTH_TOKEN` to hooks, so a machine that has only a token login (pcpc) needs `/login` first.
  - It blocks the stop one time per message. It skips dispatch panes (`DISPATCH_TASK_DIR`), because their mini-retro does the same job.
  - The log is `~/.cache/claude-shift-left/shift-left.log`. When the Sonnet call fails, the session shows a warning and the turn ends with no check.
- `claude/statusline-command.sh`, `claude/session-summary.sh` and `claude/session-pr.sh` go to `~/.claude`. They make the Claude Code status line under each pane: the folder, the branch, the PR of the pane, and a line `↳ PR #339 · DAWN-295 · <task summary>`.
  - `session-pr.sh` finds the PR of the pane. A pane in its own worktree shows the PR of its branch. Other panes show the PR linked to their issue key (branch or title). When an issue has more than one PR, the pane shows the PR that its `gh pr` commands and PR links use most. When an issue has no PR, the pane shows `no PR`. A pane with no issue key uses only that count. A pane that starts in its own worktree always shows that folder.
  - `session-summary.sh` asks Haiku for one line (max 64 characters) about the task of the pane and its state, not about the latest step.
  - Both write to `~/.cache/claude-session-namer/`. The Herdr agents list shows the same summary.
- `claude/skills/be-delusional` and `claude/skills/be-ambitious` go to `~/.claude/skills`. They come from [DannyMac180/skills](https://github.com/DannyMac180/skills) (MIT). My change: each one loads only when I type its name.
- `claude/skills/optimize` goes to `~/.claude/skills`. `/optimize <target> [rounds]` profiles the real workload, freezes the behavior with golden outputs, then runs N rounds (default 10) of one-lever optimization, each in a fresh subagent. A lever stays only when tests pass and the gain is larger than the noise. It loads only when I type `/optimize`. Idea from [Jeffrey Emanuel](https://x.com/doodlestein/status/2131438503539978365); his skills are paid, so this is my own version of the method.
- `workflows/dispatch/`: one dispatcher session sends each task to one Claude pane in the right herdr tab, with its own git worktree; the pane runs the whole pipeline with role sub-agents. The private project files stay in `~/.config/dispatch/<repo>/BLACKFILE.md`, not here. See its README.
- `slack-gw` and `discord-gw` moved to their own repos: [slack-gw](https://github.com/Taha-daboussi/slack-gw) (watch Slack over one websocket and reply in threads) and [discord-gw](https://github.com/Taha-daboussi/discord-gw) (read-only Discord listener). Clone each to `~/<tool>` and run its `install.sh`.
- `tools/`
  - `sync.sh`: copies the current settings into the repo
  - `install.sh`: copies the repo settings onto a machine
  - `autopush.sh` and `systemd/`: the auto push (laptop). It commits the herdr settings, then runs `autopull.sh`, then pushes.
  - `autopull.sh` and `systemd/blacken-config-autopull.*`: every 15 minutes on the other machines. It rebases on `origin`, runs `workflows/dispatch/install.sh --no-hook` and `tools/claude-tg/install.sh`, then `dispatch-config-sync`. A failure goes to `~/.local/state/dispatch/sync-error-skill`, and the dispatch hook shows it. Set `DISPATCH_BIN_DIR` and `CLAUDE_CONFIG_DIR` in a unit drop-in when the machine uses other folders.
  - `windows/`: the same auto pull on Windows (Git Bash), as a hidden scheduled task
  - `claude-tg/`: sends Telegram messages and files from Claude panes and services (see its README)

Not saved: logs, sockets, sessions, window state, telemetry, and the mods that ship with Herdr.

## Save the current settings

```sh
tools/sync.sh
git add -A && git commit -m "chore: sync settings" && git push
```

`sync.sh` writes `__HOME__` in place of your home folder path.

## Sync between machines

Two repos keep every machine on the same dispatch skill and the same project rules:

| What | Repo | Folder on each machine | Who writes |
|---|---|---|---|
| Herdr settings, the dispatch skill, agents and scripts, `claude-tg` | this repo | `~/Blacken-Config` | the main machine (auto push) and merged PRs |
| The private project rules (`BLACKFILE.md`, chunks, misses, evals) and the global `CLAUDE.md` and `REVIEW.md` (`global/`) | a private repo, for example `dispatch-config` | `~/.config/dispatch` | every machine |

Every 15 minutes each machine runs `tools/autopull.sh`:

1. Rebase this repo on `origin`. It stops when the repo has changes that are not committed.
2. Run `dispatch-config-sync` when `~/.config/dispatch` has an `origin` remote: commit the local changes, rebase on `origin` (merge when the local commits hold a merge), push.
3. Run `workflows/dispatch/install.sh --no-hook` and `tools/claude-tg/install.sh`. They link only what is new or changed, also `~/.config/dispatch/global/CLAUDE.md` and `REVIEW.md` to `~/.claude/`.

When a step fails (a conflict, a possible secret, no network), nothing goes to the remote, and the error goes to `~/.local/state/dispatch/sync-error-skill` or `sync-error-config`. The dispatch hook shows it at the start of each Claude session on that machine. Fix it by hand; the next run removes the file.

The project rules write machine paths as `<main>` (the main checkout of the repo) and `<main>/../<folder>`. The hook prints the real `<main>` of the machine. Each machine keeps its real main checkout in `~/.config/dispatch/<repo>/local.md` (``- Main checkout: `<path>` ``), which the private repo ignores.

Edit the global `CLAUDE.md` and `REVIEW.md` in `~/.config/dispatch/global/`. On Linux the files in `~/.claude/` are links to them. On Windows they are copies: the next run replaces a changed copy and moves the old one to `~/.local/state/dispatch/install-backup/`.

### Main machine: auto push

A systemd user service pushes each settings change to GitHub.

- `blacken-config-autopush.path` starts the push a few seconds after a watched file or folder changes.
- `blacken-config-autopush.timer` also runs it every 15 minutes. This catches changes inside mod folders and in `workflows/`.
- `autopush.sh` runs `sync.sh`, checks the new lines for secrets, commits, runs `autopull.sh`, and pushes. If it finds a possible secret, it pushes nothing and shows a desktop alert.

The service expects the repo at `~/Blacken-Config`. Turn it on:

```sh
ln -sf "$PWD"/tools/systemd/blacken-config-autopush.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now blacken-config-autopush.path blacken-config-autopush.timer
```

See the log: `journalctl --user -u blacken-config-autopush.service`

### Other Linux machines: auto pull

```sh
cp tools/systemd/blacken-config-autopull.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now blacken-config-autopull.timer
```

The systemd `PATH` is short, and the unit expects the repo at `~/Blacken-Config`. When the machine uses other folders, or `claude` is in `~/.local/bin`, add a drop-in `~/.config/systemd/user/blacken-config-autopull.service.d/local.conf`:

```ini
[Service]
ExecStart=
ExecStart=%h/<repo folder>/tools/autopull.sh
Environment=DISPATCH_BIN_DIR=%h/<bin folder>
Environment=CLAUDE_CONFIG_DIR=%h/<claude config folder>
Environment=PATH=%h/<bin folder>:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
```

Turn on lingering (`loginctl enable-linger $USER`) so the timer also runs with no login. See the log: `journalctl --user -u blacken-config-autopull.service`

### Windows: auto pull

Use Git for Windows. Clone this repo to `%USERPROFILE%\Blacken-Config`, then run `tools\windows\install-autopull.cmd`. It makes the scheduled task `blacken-config-autopull` (every 15 minutes), which starts `tools/autopull.sh` through `autopull.vbs` with no window. The log is `~/.local/state/dispatch/autopull.log`.

Windows without Developer Mode cannot make symbolic links. The installers then use a junction for each folder, a small wrapper script for each script (`exec "<real path>" "$@"`), and a copy for each agent file. They change a file only when its content is new.

### The private rules repo on a new machine

1. Back up the old folder: `mv ~/.config/dispatch ~/.config/dispatch.old`.
2. Clone the private repo to `~/.config/dispatch` and `chmod 700` it.
3. Write `~/.config/dispatch/<repo>/local.md` for each repo that has a main checkout on this machine.
4. Compare the old folder with the clone. Put each newer rule into the repo by a normal commit; never copy an old folder over the clone.

A machine that is logged in to another GitHub account cannot see the private repo. Give it a deploy key for that repo only: `ssh-keygen -t ed25519 -f ~/.ssh/dispatch-config`, add the `.pub` file in the repo settings with write access, clone with `git@github.com:...`, and run `git config core.sshCommand "ssh -i ~/.ssh/dispatch-config -o IdentitiesOnly=yes"` in the clone.

## Install on a new machine

1. Clone the repo to `~/Blacken-Config`.
2. Install `herdr` and `herdr-app`.
3. Run `tools/install.sh`. It makes a `.bak.<time>` copy of each settings file first.
4. Install the plugins in `config/herdr/plugins.txt`.
5. Add the session namer to `~/.claude/settings.json` as a `UserPromptSubmit` hook: `bash "$HOME/.claude/hooks/session-namer.sh"`.
   Add the shift-left hook to the same file as a `Stop` hook: `bash "$HOME/.claude/hooks/shift-left.sh"`, with `"timeout": 90`.
   Set the status line in the same file: `"statusLine": {"type": "command", "command": "bash \"$HOME/.claude/statusline-command.sh\"", "refreshInterval": 5}`. Add the over9k-usage script path as a second argument if that mod is installed.
6. Optional: run `workflows/dispatch/install.sh`.
7. Turn on the sync for this machine ("Sync between machines").
8. Restart `herdr-app`.
