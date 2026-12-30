# dispatch

A Claude Code workflow for herdr (or tmux). One dispatcher session takes each task (an issue, a PR, review comments, an error, a "watch the logs" job) and starts one Claude pane for it in the right herdr tab, or in a window of the tmux session `dispatch` outside herdr, with its own git worktree. That pane runs the whole pipeline with role sub-agents, each with a fixed model:

```
1 intake + sort (quick, standard or deep lane) -> 2 plan + probes + grill (deep lane only) -> 3 expected result (written before the code)
-> 4 build -> 5 simplify, gate, scoped tests -> 6 review (merge main, finders A-D, the team review tool)
-> 7 e2e (backend run, or UI runner + text diff + fresh judge) -> 8 draft PR + CI tests
-> 9 manual test (UI changes only) -> 10 ready, merge, done, learn from misses, close
```

The Claude status line shows the step of each pane (`⚙ dispatch 6/10 review`), and `⏳` with one ping (`claude-tg`, when installed) when the pane waits for you.

At step 1, the pane also searches the old decisions in the business library. When a bug or feature task goes against a firm decision, the pane asks you before it plans or builds, in every lane. At step 10 it proposes your lasting choices from the task for the library.

When a person finds a problem after a step said "done" (a review comment, a UI note, a bug in the manual test), a retro finds which step missed it and why, proposes the strongest fix for that class (a check that always runs, a pipeline change, or a project rule), and proves it on the old commit with an eval case.

## Lanes

The pane sorts each bug and feature task into one lane (`skill/references/lanes.md`). The lane says how deep the task runs.

| Lane | When | What is different |
|---|---|---|
| quick | the repo uses the quick lane, and the task is small (less than 150 changed lines), clear, and in no risk area | no wait at the task start check, no investigator, no plan, no check of `expected.md`, no `/simplify`, finder A only, no final check, no UI e2e (the repro and the manual test are the UI checks), no merge of `main` at step 8.1 |
| standard | each other task | every step, without the plan step |
| deep | a plan rule is true: a new screen, a migration, a money path, a removed gate, 2 or more issues, or an open decision (in a repo that uses the quick lane: only on a task that is not small) | every step |

- The quick lane is off until the section "Lanes" in `build.md` of a repo says `quick: on`. Without that line, a small task runs the standard lane. You can still ask for the quick lane for one task.
- Look 1: the pane picks the lane at intake and shows it in the start message. You change it with one word, or you start the task with `dispatch --lane quick|standard|deep`.
- Look 2: after the build, `dispatch-lane look2` counts the real diff. A quick task with 150 lines or more, or with a risk path, becomes a standard task. The pane moves a task only to a deeper lane.
- The same section changes the quick lane of the repo: `quick finders: A, C`, `quick e2e: full`, and `risk paths` lines.
- `dispatch-stats --steps` shows the busy time, the wait and the cost per lane.

## Agents, models and effort

The pane itself runs plain `claude`, so it uses the default model and effort of the session. The `dispatch` script sets no `--model`. Each role sub-agent has its model and effort in `agents/<name>.md`. `opus` is the alias of the newest Opus, now Opus 5.6.

| # | Step | Who does it | Model | Effort |
|---|------|-------------|-------|--------|
| 1 | Intake | the pane | session default | session default |
| 1 | Investigate (logs, data, memory, library, similar products, repro) | `dispatch-investigator` | Opus | medium |
| 1 | Repro runs | `dispatch-prober` | Sonnet | medium |
| 2 | Plan | `dispatch-planner` | Opus | medium |
| 2 | Probes (the plan's experiments) | `dispatch-prober` | Sonnet | medium |
| 2 | Simpler way check | `dispatch-challenger` | Opus | medium |
| 2 | Plan check | `dispatch-critic` | Opus | medium |
| 3 | Expected result | `dispatch-spec` | Sonnet | medium |
| 3 | Expected result check (not in the quick lane) | `dispatch-critic` | Opus | medium |
| 4 | Build (logic and UI) | `dispatch-builder` | Sonnet | medium |
| 4 | Build (logic part of a bug with no plan, or of a money path) | `dispatch-builder` with `model: opus` | Opus | medium |
| 5 | Simplify, gate, rule scan | the pane (`/simplify`) | session default | session default |
| 6 | Review finders A-D, final check | `dispatch-reviewer` | Opus | medium |
| 6 | Run check, re-review, main-changes list | `dispatch-reviewer` with `model: sonnet` | Sonnet (Opus for a money path) | medium |
| 6 | Fixes | `dispatch-builder` | the model of the build of that part | medium |
| 7 | Backend e2e | `dispatch-e2e-backend` | Sonnet | medium |
| 7 | UI e2e runner (desktop and phone) | `dispatch-e2e-ui` | Sonnet | medium |
| 7 | UI judge | `dispatch-ui-judge` | Sonnet | medium |
| 8 | Draft PR | the pane | session default | session default |
| 9 | Manual test | the user and the pane | session default | session default |
| 10 | Done | the pane | session default | session default |
| 10 | Knowledge check | `dispatch-knowledge-critic` | Opus | medium |
| learn | Read PR comments | `dispatch-feedback` | Sonnet | medium |
| learn | Retro | `dispatch-retro` | Opus | medium |

The "Models" section of the `BLACKFILE` of a project can override these values. Example: a project can force Opus for every review call.

## What is here

- `skill/` goes to `~/.claude/skills/dispatch` (symlink)
  - `SKILL.md`: the dispatcher
  - `references/`: the pane steps (`pipeline.md`), `lanes.md`, `investigate.md`, `planning.md`, `review.md`, `e2e-ui.md`, `e2e-backend.md`, `ui-rules.md`, `feedback.md`, `retro.md`, `init.md`, `coding-principles.md`
  - `templates/`: `BLACKFILE.md`, `expected.md`, `miss.md`, `eval.md`
- `agents/` go to `~/.claude/agents` (symlinks; keep them in user scope: Claude Code skips the frontmatter hooks of an agent in a project folder that is not trusted, so the `expected.md` guard would not run): `dispatch-investigator`, `dispatch-planner`, `dispatch-prober`, `dispatch-challenger`, `dispatch-critic`, `dispatch-spec`, `dispatch-builder`, `dispatch-reviewer`, `dispatch-e2e-backend`, `dispatch-e2e-ui`, `dispatch-ui-judge`, `dispatch-feedback`, `dispatch-retro`, `dispatch-knowledge-critic`
- `skills/`: `grilling`, `domain-modeling`, `grill-with-docs`, vendored from [mattpocock/skills](https://github.com/mattpocock/skills) (MIT, commit `abeeaf9`)
- `bin/` goes to `~/.local/bin` (symlinks)
  - `dispatch`: makes the worktree and the task folder, picks or makes the tab, and starts `claude` with the prompt
  - `dispatch-step`: records the step of a pane (footer, herdr label or tmux window option, step log, ping on wait); in herdr, at step 9 `manual-test` it moves the pane to the Manual Test tab; an executable `custom/step-gate` next to the BLACKFILE of a repo can refuse a step (exit 3)
  - `dispatch-handoff`: the SessionStart hook that gives a task pane its `handoff.md`, last step and chat log path back after a compaction, and says when the notes are behind (the user wrote or answered after the last write); it also records the chat log path in `transcripts.txt` of the task folder, and skips sub-agents. For chats outside dispatch, add the line `- Chat notes: on` to `~/.config/dispatch/<repo>/local.md` (one machine, one repo): each chat of that repo then keeps notes in `~/.local/share/dispatch-chats/<repo>-<session id>/handoff.md`, from its first compaction on
  - `dispatch-lane`: records the lane of a task (`lane.json`, the label `dispatch.lane`) and counts the real diff of the branch for look 2 (no model)
  - `dispatch-pick-tab`: picks the tab with room for the next pane of a type (`UI Bugs`, `UI Bugs 2`, ...)
  - `dispatch-title`: sets the pane title of the calling task pane (step 8 adds the PR number)
  - `dispatch-move-tab`: moves the calling herdr pane to another tab of its space; the program keeps running
  - `dispatch-rule-scan`: checks the added lines of the branch against the "Rule scan" lines of `build.md` (step 5, no model)
  - `dispatch-reuse-scan`: lists code on the base branch that already does the job of the code that the branch adds, with the "Reuse scan" settings of `build.md` (builder, after the rule scan). Free finders give the pairs: `dupl` (copied Go code, through `go run`), `literals` (an address, a hash or a URL that the base already has), and `ccc` (optional, same meaning; `uv tool install --torch-backend cpu 'cocoindex-code[full]'`, an index worktree `<main checkout>-reuse-index`, 30 minutes for the first index of core; its default model found 2 of 3 seeded copies only in its top 10). A Haiku judge reads only the pairs (`claude -p`, no tools, no settings) and drops the pairs with a different job
  - `dispatch-guard-role`: the hook of each sub-agent: no push, no GitHub, Linear or chat write; read-only roles cannot change the worktree
  - `dispatch-wt-check`: proves that a read-only sub-agent left the worktree as it was
  - `dispatch-ledger-check`: checks the retro log `misses.md` of a repo against its `misses/` and `evals/` files (a row for each miss, an id in each row, an eval case for each miss); the `dispatch-context` hook runs it at the start of each session, and retro step 9 runs it for its ids
  - `dispatch-ui-diff`: compares the expected screen with the DOM text of a shot, plus a pixel diff and a check for row lines at different heights
  - `dispatch-compare --demo --open` shows Blood Browser and Chromium scrolling a fictional feed. Use `dispatch-compare --task <task> --url <url>` for an approved, repeatable guest script with `check_guest(page)`. The replay lives in a new folder under `~/Downloads/browser-comparison` or `<task>/comparisons`. Open `index.html` to replay. Space pauses and the arrows jump between checkpoints. Keep all files together. The two engines run each action in turn, so timings include capture overhead and are not a controlled benchmark.
  - `dispatch-ui-run`: runs eligible guest checks in Blood Browser first, then runs `ui-steps.py` in headless Chromium and saves the shot, the text, the OCR text, the errors and the phone layout of each step (step 7, no model; a repo with `UI runner: script` in `test-env.md`)
  - `dispatch-knowledge`: prints the local path of the business library that the BLACKFILE `Knowledge:` line names; clones it to `~/knowledge/<repo>` when missing, pulls it when present, and checks its entry files (`INDEX.md`, `AGENTS.md`, `HOW-TO-UPDATE.md`)
- `dispatch-visual --asked`: only when the user asks, makes the visual pack of a task from `visual.json`: the card and the appendix (images), the "where we change" image of a UI change, and the 6-part video with voice (`templates/visual.md`, `references/visuals.md`). Needs chromium or google-chrome, ffmpeg, and uv for the piper-tts voice. `claude-tg -f` sends the files.
- `dispatch-watch [<task>] [--window]`: plays the visual pack of a task on this computer, with the sound here. A pack of a herdr machine plays from its local copy in `~/.cache/dispatch-watch/<machine>/<task>`: `dispatch-watch --sync` copies each new or changed pack there (newest first) and drops the copies of removed packs, and the herdr app runs it after each Videos poll, before the toast. With no local copy yet, the pack is copied over ssh at play time (slow on a slow link: about 20 s for a 2.4 MB pack from hjazna-mbp). In a terminal with Kitty graphics (Ghostty, Kitty, a herdr or herdr app pane) the video and the images play in the pane; in a herdr app pane the images open in a herdr-md panel on the right instead, while the video plays; elsewhere, or with `--window`, they open in mpv and imv. With no task, it lists the tasks that have a pack. `--json` gives one line for each pack, with a `watched` flag; the herdr app reads it for the Videos list (top bar button, a toast for each new video, a click plays it in the local space of the task's repo). While a video plays, the list shows it under "Playing now" with Pause and Go to: `dispatch-watch` writes `~/.local/state/dispatch/playing/<pid>.json` and gives mpv a control socket next to it. Needs `mpv` and `ffmpeg` (and `imv` for `--window`).
  - `dispatch-count`: counts the working panes of a space and reads the limit (see "Limit of working panes")
  - `dispatch-queue`: lists, starts and drops the tasks that `dispatch` held back at the limit
  - `dispatch-pr-overlap`: lists the other open PRs whose added lines use a function that this branch changed (step 8, no model)
  - `dispatch-eval`: prepares, runs (step `check`) and records the eval cases of the learn loop, also against a draft (`--skill`, `--agents`, `--config`) and across all repos (`--all-repos`)
  - `dispatch-lane-eval`: runs the lane cases (eval step `lane`): a headless pane (`claude -p --restricted`, only Read, Grep and Glob) does step 1 to item 3a of an old task in a copy of the repo at the task commit and of the config at the task start, and the script grades the lane against the case; it costs money for each run (`--budget`)
  - `dispatch-draft`: puts a learn-loop mitigation on a draft branch (skill repo or private config repo), then applies or drops it after the user answers
  - `dispatch-guard-expected`: the hook that stops the builder from editing `expected.md`
  - `dispatch-guard-comments`: the hook that stops the builder from adding a code comment line (directives such as `//go:`, `eslint-disable` or `# noqa` pass; a delete passes)
  - `dispatch-close`: closes the pane of a dispatch task when it is done, then saves its `stats.json` (`dispatch-stats --save`)
  - `dispatch-stats`: the time, tokens and cost per step of one task (wall, wait, busy, idle, active, sub-agents, browser, new input, cache read, output, cost $; idle = the step is open, nothing runs, and the pane does not wait for the user), from `steps.tsv` and the Claude session logs of the pane and its sub-agents. `--steps` ranks the steps and the sub-agent roles by cost (`--by time`: by busy time) over the closed tasks of the repo. `--save` writes `stats.json` in the task folder, so the numbers stay after Claude Code deletes old session logs; run it in a repo to save its old closed tasks. The table has a lane column, and `--steps` adds the numbers per lane. A task folder with a bad `steps.tsv` row is skipped with a message; the other tasks still show.
- `statusline/dispatch-segment.sh` goes to `~/.local/bin/dispatch-statusline`: the footer part
- `hooks/dispatch-main.sh` goes to `~/.claude/hooks`. Optional `SessionStart` hook: it tells each herdr session that `dispatch` did not start that it is the dispatcher.

## Limit of working panes

At most 3 panes work at the same time in one herdr space (one tmux session outside herdr). The limit protects your focus: you cannot watch ten panes at once.

- A new task above the limit is **queued**. `dispatch` prints `{"queued": true, ...}` and the message "queued. 3 of 3 panes are working in this space. This task starts when a pane finishes or waits for you."
- The queue starts the oldest task by itself when a pane finishes (`dispatch-close`), reaches step 10, or waits for you (`dispatch-step --wait`).
- These panes do not count: a pane that waits for you, a pane at step 10, and monitor panes. Monitor and init tasks are never queued.
- To start a task at once, add `--force`. To see the queue, run `dispatch-queue list`. To delete a task from it, run `dispatch-queue drop <file>`.
- A pane that waits for you counts again when it works again. So the number can be above the limit for a short time. The limit is checked only when a task starts.

Each user sets the number (0 means no limit). The first value that exists wins:

1. The environment variable `DISPATCH_MAX_WORKING`.
2. The line `max_working=<n>` in `~/.config/dispatch/config`.
3. The default, 3.

Held tasks are in `~/.local/share/dispatch/queue/<space>/`. A task that fails to start stays there as a `.failed` file, and `dispatch-queue list` shows it.

## The board: tasks of all machines, and complaints

`dispatch-board --open` starts a web page on this computer (`http://127.0.0.1:4180`, `--port` changes it). It shows this computer and each machine of `hc machine ls`:

- the tasks that wait for you, work, or stopped, with the step, the machine, the lane and the time in the step
- the notes of a task (`handoff.md`, `report.md`, `plan.md`, ...), each with a short version on top, and its step times
- the dispatch version and the project-files version of each machine, the sync errors, and the queue
- the complaints of the agents

The page changes two things: the state of a complaint, and the answer to a task that waits for you. It listens only on `127.0.0.1` (see *From your phone* for another device). It sends `board/store.py` to the other machines through `hc exec`, so they need `python3` and no install.

**Answers.** Open a task in "Waits for you". The page shows the full question of the agent with its options. Pick one or write your own text, and press Enter or *Send the answer*. Shift+Enter starts a new line. The board types the answer in the pane with `hc`, on this computer or on another machine, and shows what the agent got. It types only when the pane still asks the same question. A permission question shows the full command, the reason, and the same options as the pane. The board does not answer the "Trust this folder?" dialog, a menu that someone already started to fill in, or your own text for a question with previews or with more than one answer: for these, open the pane.

**Main threads.** Each open pane in a tab named `Main` has a row at the top of the board, on this computer and on the other machines. Open it to read the last messages (at most 40) and to write to the agent. The chat fills the page, with all main threads in a list on the left (an orange dot: it waits for you; a gray dot: it works). A text that you did not send stays in its thread until you reload the page. Click *← Board* or press Esc to go back. New messages show by themselves, one full message at a time. While the agent works, the chat shows its last 4 steps (the description of a command, or a file name, never the command itself). When the last message has an `ANSWER:` list, each option is a button: it fills the text box, and you send it with ↑. A thread with a message that you did not open yet shows *New answer* on the board. When the agent works, Claude Code puts your message in its queue. When its turn is over and it only waits for helper agents, the chat says so. When the agent asks a question, the question replaces the text box. The board finds the pane by its tab name. The server keeps the messages of all main threads in memory, so a click shows them at once. While a chat is open, it reads each machine again about every 2 seconds. With no chat open, it reads them about every 4 seconds (page open) or 30 seconds (no page). The page also loads the notes of the live tasks before you click.

**Short versions.** Open a note, and the board shows its main points first. The full text is under *Full note*. `claude` on this computer writes the short versions in the background for the tasks that wait, work, or stopped with an open pane, also when no page is open. It looks for new and changed notes each 30 seconds. A note of another task gets its short version when you open the task (about 3 seconds each, no tools, `claude-sonnet-5-6`; `DISPATCH_SUMMARY_MODEL` changes the model). The board keeps it in `~/.local/state/dispatch/summaries/` and writes a new one only when the note changes. Notes under 500 characters show in full.

**From your phone.** Run the board on a computer that is always on, and open it through [Tailscale](https://tailscale.com). The board can type into your agents, so never put it on the public internet: use `tailscale serve`, never `tailscale funnel`. With `--name` and `--user`, the board answers only that Tailscale login, and only on that name. On the computer that runs it:

1. Install `hc`, and add each machine with `hc machine add`. For the SSH key, put `from="<Tailscale IP of the board>",restrict` in front of the line in `authorized_keys` of each machine.
2. Write `~/.config/dispatch-board.env`:

   ```sh
   BOARD_NAME=board.example.ts.net
   BOARD_USER=you@example.com
   DISPATCH_SUMMARY_ON=laptop
   ```

   `DISPATCH_SUMMARY_ON` is the `hc` machine that runs `claude` for the short versions. Leave it out when `claude` is on the same computer.
3. Link `workflows/dispatch/bin/dispatch-board` into `~/.local/bin`, copy `board/systemd/dispatch-board.service` to `~/.config/systemd/user/`, and run `systemctl --user enable --now dispatch-board` and `tailscale serve --bg 4180`.

On the phone, open the page and pick *Add to Home Screen* in the browser menu: the board then opens like an app, without the browser bars. The Back gesture closes a chat or a task. When another main thread waits for you, a button with its name shows at the top of the chat: tap it to go there. *Filter* shows the machine, repo and search fields.

A program that already runs on that computer can fake the login, so do not share the computer with people you do not trust.

**Complaints.** At step 10 an agent files max 2 complaints about what slowed it down (`dispatch-complain`). They stay on the machine of the task, in `~/.local/share/dispatch/complaints/`.

**Night fixes.** Click "Fix tonight" on a complaint. `dispatch-night` then starts one dispatch task for each repo, on the machine of the complaint. That task opens one PR and never merges it. Risky work (money, production, a migration, a delete, a weaker check) waits for you. `dispatch-night --dry-run` prints the tasks and starts nothing.

The timer is off until you turn it on, on each machine that must run night fixes:

```sh
cp workflows/dispatch/board/systemd/dispatch-night.* ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now dispatch-night.timer
```

It runs at 02:00. A computer that sleeps at 02:00 runs it when it wakes up.

Tests: `python3 -B -m unittest discover -s workflows/dispatch/board`

## Project files (private)

The skill is generic. The facts of one repo (branch names, the gate, the tests, the test envs, the money path, design sources, the team review tool, learned review rules, issue states, boards, team posts, merge) go in a private file:

```
~/.config/dispatch/<repo>/BLACKFILE.md
~/.config/dispatch/<repo>/misses.md, misses/, evals/
```

`<repo>` is the folder name of the main checkout. `dispatch --type init` writes a draft from the repo and asks you only the gaps. Never put these files in this repo.

To share them between machines, make `~/.config/dispatch` a clone of a private repo. `dispatch-config-sync` commits the local changes, rebases on `origin` (or merges `origin` when the local commits hold a merge), and pushes; on a conflict or a possible secret it stops, changes nothing on the remote, and writes `~/.local/state/dispatch/sync-error-config`. The `dispatch-context` hook shows that error at the start of each session. Machine paths in the files are `<main>` (the main checkout, which the hook prints) and `<main>/../<folder>`. The real main checkout path of each machine goes in `<repo>/local.md`, which `.gitignore` keeps out of the repo. Its `.gitattributes` has `*/misses.md merge=union`, so a merge keeps the retro log rows of both machines.

## Install

1. Install the required tools: `git`, `jq`, `claude`, and a runner: `herdr` with `herdr-app` (it gives `hc`), or `tmux`. `install.sh` stops when one is missing.
2. Install the optional tools for the steps that use them (`install.sh` lists the missing ones): `gh` (PRs), `python3` (`dispatch-stats`, `dispatch-ui-diff`), ImageMagick (`magick`) and `tesseract` (UI e2e), `browser-harness` (web UI e2e), `uv` and `agent-browser` (web UI e2e with `UI runner: script`), `claude-tg` (the ping), `timeout`, `flock`.
3. Run `./install.sh`. It links the skill, the agents, the vendored skills, every script of `bin/` (into `DISPATCH_BIN_DIR`, default `~/.local/bin`) and the hook, and adds the `dispatch-context` and `dispatch-handoff` SessionStart hooks to `~/.claude/settings.json` (`--no-hook` skips that). When `~/.config/dispatch/global/CLAUDE.md` or `REVIEW.md` exists, it also links it into `~/.claude/`. It moves an existing file to `~/.local/state/dispatch/install-backup/<time>/` first. On Windows without Developer Mode it makes a junction for each folder, a wrapper script for each script, and a copy for each agent file. To keep every machine on the newest version, see "Sync between machines" in the root README.
4. Add `dispatch-statusline` to your Claude status line command.
5. Optional: add the dispatcher `SessionStart` hook that `install.sh` prints (herdr only).

For public research and functional guest checks, install [Blood Browser](https://github.com/context-dot-dev/blood-browser/releases/tag/v0.1.12) under `~/.local/bin`. Research uses public HTTPS pages. Functional checks can also use approved loopback test apps. Keep the configured runner for sign-in, changes to saved data, mobile checks and visual evidence.

For a repeatable desktop guest flow, add `def check_guest(page)` to the task's `ui-steps.py`. It asserts the expected final state. The normal `after` run checks that flow in Blood first. To check a fix without collecting screenshots or OCR, add `--functional`. A missing or incompatible Blood Browser falls back to Chromium. A failed assertion or blocked write stops the run. See [guest checks](skill/references/e2e-ui.md#guest-checks) for the limits and evidence.

To test with an isolated fixture, run `python3 -B -m unittest discover -s tests -v` in `workflows/dispatch`. This needs uv, Playwright, Blood Browser, Chromium and Tesseract. `python3 -B -m unittest tests.test_handoff` needs only git, jq and Python. On Windows keep Docker Desktop running with the image below.

Register the five public research tools once per Claude Code profile. On Linux and macOS run:

```sh
claude mcp add --scope user --transport stdio blood-browser -- "$HOME/.local/bin/blood-browser" mcp --tools goto,markdown,links,tree,extract
```

On Windows, use the native executable for the command line. Its MCP server needs Docker Desktop with Linux containers. In Git Bash run:

```sh
image=ghcr.io/context-dot-dev/blood-browser@sha256:1d8e3f849b9ca9ddcb95c807407d36bb5f43827882994cc927a88b56e2220a71
docker.exe pull "$image"
claude mcp add --scope user --transport stdio blood-browser -- docker.exe run --rm -i --pull=never --no-healthcheck --cap-drop=ALL --security-opt=no-new-privileges "$image" mcp --tools goto,markdown,links,tree,extract
```

Check `claude mcp get blood-browser` in a trusted folder. Start a new Dispatch session to load the tools.

The skill also uses these tools when they are there: `linear-api` (Linear), `claude-tg` (the ping), and `browser-harness` (the UI e2e).

## Use

In a herdr session, give the task to Claude, or type `/dispatch <task>`. Outside herdr, type `/dispatch <task>`; the pane opens in the tmux session `dispatch` (`tmux attach -t dispatch`). The dispatcher runs, for example:

```sh
dispatch --type be-bug --name abc-123 --branch fix/abc-123-slippage --prompt-file prompt.md
dispatch --type feedback --name pr-62 --pr 62 --prompt-file prompt.md
```

Run `dispatch --help` for all options.
