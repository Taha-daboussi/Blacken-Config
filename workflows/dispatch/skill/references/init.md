# Init: write BLACKFILE.md for a repo

`dispatch --type init` starts a pane in the main checkout. The goal is a filled `~/.config/dispatch/<name>/` folder (the `BLACKFILE.md` index and its six chunks), checked by the user. Facts come from the repo. Decisions come from the user.

1. `dispatch-step 1 init`. Make `~/.config/dispatch/<repo>/` (mode 700) when it is missing.
2. Read the templates in `<skill>/templates/blackfile/` (the index and the six chunks).
3. Collect the facts, and note the source of each one:
   - the old overlay `~/.config/dispatch/overlays/<repo>.md` when it exists (it holds most of the answers);
   - `CLAUDE.md`, `AGENTS.md`, `.claude/rules/`, `README.md`, the PR template;
   - `.github/workflows/` (the test check, its triggers, a `/review` or `/test` comment trigger);
   - the build files (`go.mod`, `package.json` scripts, `Makefile`) for the gate and the scoped test command;
   - `.claude/skills/` in the repo, for a team review skill (for example `merge-blockers`);
   - the memory files of the project that name test bots, test servers, boards, and issue workspaces;
   - the log, error and database tools of the repo (compose files, deploy files, `.env.example`, the README) for "Logs and data" of `test-env.md`.
4. Write a draft of each section from the facts, in the chunk that the template names. The index gets only the project lines (`Main checkout: \`<main>\`` with the real path in `local.md`, see below; one `Remote:` line for each remote that is this repo, for example `origin` and the team `upstream` of a fork; the `Knowledge:` line of the business library, `TODO:` when you do not know it, `none` when the user says there is none), the "Always" rules, and the chunk table, under 3,000 characters. Put a niche job of this repo only (team posts in a chat app, a special test bot, a staging server, a mockup tool) into its own `custom/<job>.md`, list it in the "Custom" table, and leave one pointer line in the standard chunk. Mark each line that you could not fill with `TODO:`.
   - Machine paths: the config repo syncs to other machines, so never write a path of this machine. Write `<main>` for the main checkout and `<main>/../<folder>` for a folder next to it. Write the real main checkout path in `local.md` (`- Main checkout: \`<path>\``); the sync skips that file.
5. Grill the user on the `TODO:` lines only, in rounds (`references/planning.md`, "Grill rounds"): one question for each decision, in the form and the "Pick first" steps of `<skill>/templates/question.md`. Run `dispatch-step 1 init --wait "BLACKFILE questions"` while you wait.
6. Show the user the index and the chunks, and wait for the yes. Then save it, and commit it in the private config repo: when `~/.config/dispatch` is not a git repo yet, run `git -C ~/.config/dispatch init` first (the learn loop drafts its BLACKFILE changes on branches there). When it has an `origin` remote, `dispatch-config-sync` pushes the commit to the other machines. Make the learn files: `misses.md` (empty), `misses/`, `evals/assets/`. When an old overlay existed, move it to `~/.local/state/dispatch/overlay-backup/<time>/`.
7. Update: "update BLACKFILE" with a topic starts the same steps for that section only.
8. Close the pane (`references/pipeline.md`, "Close the pane", without the git steps).

Rules: never write a secret value (a token, a password, a key) into BLACKFILE.md. Write where the secret lives instead (for example "key in `~/.config/x/key`").
