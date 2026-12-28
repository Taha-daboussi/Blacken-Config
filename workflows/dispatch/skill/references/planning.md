# Step 2: Plan and grill

## When to plan

The plan step runs only in the deep lane (`references/lanes.md`). A task is deep when one of these is true, unless the prompt says `--no-plan`:

- The task adds a new screen, or changes 2 or more screens.
- The task adds a migration or a new table.
- The task touches a money path (BLACKFILE.md "Money path").
- The task removes or loosens a gate ("Removed gates" below).
- The task holds 2 or more issues.
- The issue or the spec leaves a decision open (a product choice, a design with no source, two sources that disagree). The exception, only in a repo that uses the quick lane (`references/lanes.md`, "Settings of one repo"): on a small task (you expect less than 150 changed lines, without tests and generated files), ask the decision as one question in step 1, and do not plan.

`--plan` in the prompt: always plan. Write the reason in `report.md`.

## Planner (sub-agent `dispatch-planner`)

1. Read `task.md`, `investigation.md`, `repro.md` (when it exists), BLACKFILE.md, the issue and its comments, the spec and its images, the misses of the area, and the code that the task touches: each caller of each function that will change, and each screen of the same family.
   - `investigation.md` holds the logs, the data, the memory, the library and the similar products of step 1 (`references/investigate.md`). Build on it; read a source again only when a decision needs more than it gives.
   - Business library: run `dispatch-knowledge` in the worktree. When it prints a path, read `AGENTS.md` and `INDEX.md` there, and follow the index to the facts of this task (the product, the users, past team decisions, known issues, gaps). Use only what the index points to; never assume a file path inside the library. Cite each fact with its library file. No output: the repo has no library.
2. Find each fact yourself. A fact is not a question for the user.
3. Be empirical: write `probes.md` (the pane runs it, "Probes" below). Each probe tests one fact that a decision of the plan depends on. Skip the facts that change no decision.
   - Each probe: an id `P1`, `P2`, ...; the claim; the kind (`control` or `edge`); the run (a command, a test, a read-only query, a call on the test env), written so that a person can run it as it is; the result if the claim holds; the result that breaks the claim. A run that cannot break the claim proves nothing: change the run.
   - `P1` is the control: one happy-path run of today's code (the normal input, the normal user). It shows that the setup works. When the control fails, no other result counts: fix the setup and run again.
   - Most probes are edge cases, picked where the risk is: real items of the set (the items that our users used, not only the top few), other users and roles, missing and default values, the failure path (an error, a timeout, a stop in the middle), old rows, and two actors at the same time. A green happy path does not prove an edge case, and a green edge case does not prove the happy path.
   - The acceptance path: for each acceptance line that a user checks on a screen, one `edge` probe follows the path of that user from the entry route of the line: the list or link that leads to the item, and the endpoint and query that feed it, run as that user (their role, their rows). The claim: the item reaches that user on this path once the planned change is in. A step where the item stays hidden for that user is in Changes, or it is a question.
   - The checks of "Removed gates" item 3 and the durations of "Timing" are probes too.
   - Read-only commands that do not run the project (`git`, `rg`, `gh` reads) are reading, not probes: run them yourself.
   - No fact that a run can show: write `none` and the reason in `probes.md`.
4. When the probes ran, read each `probes/P<n>.txt`. Write the result of each probe in `probes.md`: `holds`, `broken` (with the line of the output that breaks it), or `not run`. A broken claim changes the plan, or it is a new probe for the next round.
5. Write `plan.md`:
   - Business brief and Words: first, from `<skill>/templates/brief.md`. Take the facts from the business library, the issue, and the code; put each missing fact under "Unknown" as a question. Never invent a business reason.
   - Goal: one paragraph.
   - Changes: the files and functions, the shared builders or helpers to reuse, the migration order, the money-path order.
   - Screens: each screen that changes, and each other screen of the same family.
   - Risks: callers, old rows, two actors at the same time, pause or delete with work in flight, and each removed gate ("Removed gates" below).
   - Risks against the base: each failure where the change loses more than the base today (fewer working copies, a new window or gap, an event lost for good, a check that goes away). One line each, with an id `R1`, `R2`, ...: what goes wrong, when, the cost, and what the base does. Write `- none` when there is none. Never write "rare" or "accepted" here: only the user accepts.
   - Invariants: each rule that must always be true before and after the change (for example "the order total equals the sum of the item prices", "one charge for each order"). One line each, with an id `I1`, `I2`, ..., and the code or data that shows the rule today. Write `- none` when the change touches no such rule.
   - Timing: each time value that the plan sets or depends on (a cap, a timeout, a lease, a renew or tick period, a phase, a budget). Name the work that it waits on or that must fit in it, and the real duration of that work in each case that the change covers (each chain, region, provider or queue): p50 and max from production metrics or logs (read under the cost rules of the repo), or derived from a measure (for example items per run x the time between items), with the source and the date. A configured interval or a timeout is not a duration. Write the check: a cap or a lease at or above the max duration; a period, a phase or an offset only where the work fits in it, and what happens on an overrun, compared with the code that it replaces. No measure: write the value under "Unknown" and in Risks, never as a fact.
   - Not in scope.
   - Each fact that a decision depends on has a tag: `run P<n>` (a probe that holds) or `read` (code reading only). A `read` fact that a probe could show is a gap; a fact of a probe that did not run goes under "Unknown".
6. Write `questions.md` as a design tree: each open decision, what it depends on, and the question in the form of `<skill>/templates/question.md`. Write your recommendation and its reason under each question, apart from the options, so that the pane can show it after the user picks. Each "Unknown" line of the brief is a question too. Mark the frontier: the decisions whose prerequisites are settled. When the task touches a money path, add one question: ship the change behind a feature flag that is off by default, or ship it on. Never plan a flag without the user's yes.

## Probes (sub-agent `dispatch-prober`)

For approved repeatable guest web probes, use the functional command in [Guest checks](e2e-ui.md#guest-checks) first. Include the exact steps and assertion in the probe. Keep the configured project tool for authenticated, state-changing or visual work.

The planner returns `probes.md` first. When it lists probes (not `none`):

1. Make the probe worktree at the commit of the task worktree: `git -C <main> worktree add --detach <task folder>/probe-wt $(git -C <worktree> rev-parse HEAD)`.
2. Start `dispatch-prober` (Sonnet, the default) with the task folder, the probe worktree, the round, and the path of `test-env.md`. It writes `probes/P<n>.txt` and `probe-run.md`.
3. Each probe that the prober marks NOT RUN with "needs <tool>": run it yourself with that tool, read only, when you have it. Save the command and the full output to `probes/P<n>.txt` and change its line in `probe-run.md`. You do not have the tool either: leave it NOT RUN.
4. Remove the probe worktree: `git -C <main> worktree remove --force <task folder>/probe-wt`.
5. Tell the same planner with `SendMessage` that the probes ran. It reads the outputs and writes `plan.md` and `questions.md`.
6. When the planner returns new probes, run one more round (steps 1 to 5). At most 2 rounds. After that, each fact with no proof goes under "Unknown" in `plan.md`.

A probe that the prober marks NOT RUN because of "Money path" or production: ask the user before you run it yourself. Never let a probe sign, pay, or send a message to a user.

## Challenger (sub-agent `dispatch-challenger`)

Right after the planner, before the plan pack and the grill, start `dispatch-challenger` with the task folder. It asks: is there a simpler or better way to reach the same goal? It writes `challenge.md`.

- `Verdict: keep`: continue with the grill rounds.
- `Verdict: replace`: run `dispatch-step 2 plan --wait "simpler plan for <issue key>"`, and ask the user one question in the form of `<skill>/templates/question.md`: two options, the current plan and the other plan of `challenge.md`, in a random order ("Pick first"), each with its cost, risk, and what it gives up. Show your recommendation only after the pick. Never pick for the user.
  - The user picks the other plan: send `challenge.md` to the same planner with `SendMessage`. The planner writes `plan.md` and `questions.md` again for the new approach.
  - Write the pick under "Decisions" in `handoff.md`.
- One challenger round only. Do not start it again after the planner writes the plan again.

**Removed gates.** The task removes or loosens a gate: a check, a filter, an exclusion, an allow list, a flag or a route rule that keeps some items off a path today. The gate's comment or commit names one reason. It can protect against more. Before the design:

1. The set. Name every item that the gate keeps off the path today, from its condition in the code, not from its stated reason.
2. The needs. Compare the new path with the path that these items take today, step by step. Each step that the new path adds or changes for them is a need: a hop through our own contract or service, a transfer, an approval, a refund to a new caller, a new limit, a new format. Name each need. A need is closed only by a check on real items of the set (item 3), never by reasoning about one trait of the items ("taxed items already go elsewhere"): an item can fail the need for another reason.
3. Real items. Check each need on real items of the set. The items come first from what our users used in a recent window: the test env, or production rows or logs that BLACKFILE.md permits, read only. A sample from the market comes only in addition; when no user source is readable, say so in `plan.md`. When one read for each item is cheap, check every distinct item of the window, not the top few. A few items that pass do not prove the set. Write the sample, the source and the result of each need in `plan.md`, and each item that fails as a risk.
4. The e2e. Plan a replay of real items of the set through the new path and through today's path, on a copy of the real state (a fork or the test env), with no real money, next to the live run. Each item must get the same result on both paths, or the difference is a decision for the user.

## Grill rounds (the pane)

Use the method of the `grilling` skill. Load it with the Skill tool when it is installed.

1. Send the plan pack of `<skill>/references/visuals.md` (card, where we change for a UI change, video, appendix), so the user sees the task before the questions.
2. Run `dispatch-step 2 plan --wait "plan questions for <issue key>"`.
3. Ask the whole frontier in one round with `AskUserQuestion` (max 4 questions in one call; use 2 calls for a bigger frontier). Use the form and the "Pick first" steps of `<skill>/templates/question.md`: no "(Recommended)" label, the pick in a random place, and the recommendation only after the user's pick.
4. Each answer settles a branch and opens the next frontier. Ask the next round. A question whose answer depends on an open question of this round belongs to a later round.
5. A question that needs a fact: start a sub-agent to find it, and ask the rest of the frontier now.
6. Stop when the frontier is empty. Write each answer into `plan.md` and close `questions.md`.

## Glossary and decisions

Follow BLACKFILE.md "File rules", line "Glossary and ADRs".

- `allowed`: use the `domain-modeling` skill during the grill. A term that the user and you settle goes into `GLOSSARY.md`. A decision that is hard to reverse, surprising, and a real trade-off goes into `docs/adr/NNNN-<slug>.md`. Commit them on the task branch with the code.
- `ask first`: ask the user before you write each file.
- `never`, or no line: write the terms and decisions only in `plan.md`.

## Critic (sub-agent `dispatch-critic`)

After the grill, start `dispatch-critic` with the task folder. Each gap in `critic.md`: correct `plan.md`, or ask the user when it is a decision. One critic round only; a second round only when you changed the plan a lot.

## Approval

Show the user the business brief first (lines 1 to 9, one line each), then the plan in 15 lines or less: the goal, the changes, the screens, the risks, the open items. Explain each hard word in the same line, or point to "Words". Wait for the yes (`--wait`). Then continue with step 3.
Then ask yes or no for each `R` line of "Risks against the base" (max 4 in one `AskUserQuestion` call), with its line as the question. Write each answer under "Decisions" in `handoff.md` with its id, word for word (for example `R2 accepted by the user: "<quote>"`). A yes to the plan is not a yes to an `R` line. A no: the planner changes the design, or the risk stays open as a question.
