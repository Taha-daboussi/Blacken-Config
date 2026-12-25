# Step 6: Review

The pane runs the review rounds of `<config>/REVIEW.md` with `dispatch-reviewer` sub-agents. `REVIEW.md` is the policy: what a finding is, the levels, the rounds, the stop rule. This file says who does each step, with which model, and in which order. The BLACKFILE chunk `review.md` ("Team review tool", "Review rules", "Hot spots") and `build.md` ("Models", "Tests") win over this file. Give each reviewer the paths of both chunks.

## Contents

- Rules for the whole review
- Step 0: Merge the newest main
- Step 1: Find
- Step 2: Merge and run again
- Step 3: Fix
- Step 4: Re-review
- Step 5: Final check (team review tool only)
- Review task (another person's PR)

## Rules for the whole review

- **Small context.** Do not read the full diff yourself. The finders read it. Read long command output with `tail` or `rg`.
- **Paths, not summaries.** Give each sub-agent: its role, the worktree, the range, the task folder, the report path, and the paths of BLACKFILE.md, `expected.md`, `plan.md`, and the earlier reports.
- **Reports in files.** Each sub-agent writes `review/<round>-<role>.md` and returns the path and a one-line tally.
- **Tests.** A finder may run the scoped test command of BLACKFILE.md "Tests" to confirm a claim. Only one test run at a time on the machine: tell the finders "ask the pane before a test run" when BLACKFILE.md says the machine is small.
- **P0 and P1 are always fixed in this task.** Never move one to "Follow-ups", above all on a money path.
- **A plan Risk is not a decision.** A risk that `plan.md` names (also as "rare" or "accepted"), a pick that the pane made for the user, or a "sign off" label closes no finding. Only a `handoff.md` "Decisions" line that quotes the user's yes on that risk (by its `R` id) closes it, and then the PR body still lists it. Without that line, report the item at its level and name the plan line. A loss that the base does not have is caused by the diff (`REVIEW.md` section 1 point 1). The `REVIEW.md` lines on "an infrastructure failure that the rest of the codebase does not handle either" and "rare and recoverable" do not drop it when the base handles that failure (a second copy, a retry, a fallback) or when the loss is for good.
- **Run proof.** A finding blocks only with a run (`REVIEW.md` section 1). Before the finders start, and again before a re-review, make a throw-away review worktree at the head: `git -C <main> worktree add --detach <task folder>/review-wt <head>`. Each finder writes its repros there, with its letter in each file name, runs each one, and saves the command and the output in its report. Remove the worktree after step 2 or step 4: `git -C <main> worktree remove --force <task folder>/review-wt`.
- **One full review.** Steps 1 and 2 run one time, on the finished code. After that, a fix, a rebase or a merge of `main` gets one checker (step 4), and a change of only text gets none. Steps 1 and 2 run again only for new behavior, a redesign, or a large new diff.
- **Fix policy.** BLACKFILE.md "Team review tool", line "Review policy", decides which P2 and P3 to fix (for example "only P0, P1 and UI problems"). With no line: fix only the blocking items, and write each P2 and P3 as one line under "Follow-ups" in the PR body (`REVIEW.md` section 5).

## Step 0: Merge the newest main

Reason: about one boss finding in five came from code on `main` that the branch did not have yet.

This is the only merge rule of the task. Steps 8.1 and 10.1 of `references/pipeline.md` run it too; there, the list of item 4 goes to `review/main-changes-<step>.md`, and item 5 runs.

1. `git fetch origin`. Note the base before the merge: `base=$(git merge-base HEAD origin/<default>)`. When `git rev-list --count HEAD..origin/<default>` prints 0, `main` has nothing new: write an empty list (item 4) and go on with the next step of the caller.
2. `git merge origin/<default>`. Merge, never rebase, because the branch is pushed. Fix each conflict on the branch.
3. Run the gate and the scoped tests of BLACKFILE.md. A red result goes to `dispatch-builder` as a fix round ("Fix rounds" in `references/pipeline.md`). Push. Range: `origin/<default>...HEAD`. Note the head SHA.
4. List what `main` changed since the base (`git diff <base> origin/<default>`) in the files and packages that the branch changes or calls: each changed or new function, and each new check that `main` added to a function (a minimum, a limit, a role check, a state check). For each one, name the branch code that calls it, and the branch code that is a second path for the same action and does not call it (an Edit, Retry, Resume or Import next to a Create or Buy that `main` changed). Write the list to `review/main-changes.md`. Finder A reads it. A list of only the called functions is often empty and misses the second paths. The pane does not read the diff for this: start one `dispatch-reviewer` with role `main changes`, `model: "sonnet"` and `effort: "high"`, with the base, `origin/<default>`, and the files that the branch changes; it writes the list.
5. Only in steps 8.1 and 10.1 (in step 6 all finders run next): when `git patch-id` of `origin/<default>...HEAD` is the same as at the reviewed head and item 2 had no conflicts, the earlier review still holds: skip this item. Else, when the list is not empty, or item 2 had conflicts, start one `dispatch-reviewer`, role `finder A`, on the range `origin/<default>...HEAD` with the list and the SHA of the merge commit (it checks the conflict fixes too). A P0 or P1: steps 2 to 4 below.

## Step 1: Find

**Depth gate.** Count the changed lines without tests and generated files (`git diff --stat`; for a bug or feature task, use the count of `dispatch-lane look2` from step 5, plus the lines of each product file that it did not count), and check the risk areas: money, auth and roles, account boundaries, jobs and schedules, migrations, CI and build files, secrets, message sending.

| Diff | Finders |
|---|---|
| A task in the quick lane (`references/lanes.md`) | A, plus each finder of `quick finders` in "Lanes" of `build.md` |
| Under 150 lines and no risk area | A and C |
| A risk area, or 150 lines or more | A, B, C and D |

Start the finders at the same time (one message), `subagent_type: "dispatch-reviewer"`, role `finder <letter>`:

| Finder | Focus |
|---|---|
| A | Correctness: logic, the real edge cases of `REVIEW.md` section 1, callers, old rows and old clients, each item of `review/main-changes.md`: the branch callers, and the branch paths that must also call it, and each outside answer that the diff acts on ("Outside answers" below). Each `I` line of `plan.md` "Invariants": each changed path that can break the rule, and the code or test that keeps it. Each mutant of `review/mutants.md`: equivalent (drop it, one-line reason); a changed money line that no test checks (P2, missing test: name the behaviour that the test must pin, not the mutant); a real wrong result (a normal finding). |
| B | Security and boundaries: auth, roles, tenants, secrets in logs and errors, external input, CI jobs that run PR code with base-branch rights, messages or payments to the wrong target. |
| C | Rules: each line of BLACKFILE.md "Review rules" and the repo rules (`CLAUDE.md`, `AGENTS.md`). It reports a rule only when it can quote it. Also: the PR scope against the diff, `expected.md` against the diff (each acceptance line has code), i18n or copy catalogs, and for a UI change the rules of `references/ui-rules.md`. |
| D | State and lifecycle: lock order of every writer to the same tables, pause, delete, move or "done" with work in flight, old and new state live at the same time, stale events from an old source, the same request or job twice, edits that skip create validation, slow I/O in a hot synchronous path, each time value that the diff adds or changes (a cap, a lease, a timeout, a tick, a phase) against the longest real run of the work that it waits on (that work's own timeout in the code, and its production duration from `plan.md` or the task evidence; when a new ticker or schedule replaces an old one, what each does when the work runs past its period; "the work fits in the period" or "the cap bounds it" does not disprove a candidate without a measured duration), each exit of a new wait or hand-off (below), and each line of BLACKFILE.md "Hot spots". Also failure modes against the base: for each way that a part fails (a crash, a deploy, a rollback, a hand-off, a slow or failing outside call, the database down), read the deploy and rollback files, and compare what the base loses with what the branch loses (events never read, fewer working copies, a longer window on one copy, a health signal that counts the wrong thing). Each new loss is a finding: write the failure, when it happens, the cost, and what the base does. |

Tell each finder: read `REVIEW.md` and use its method (`code-review-and-quality` is a good guide when it is installed); read-only, except its repros in `<task folder>/review-wt`; report a P0 or P1 outside its focus too, and only with a run (command and output); write the report in the format of `REVIEW.md` section 8, with the dropped candidates. Give finder D (finder A when D does not run) the "Risks against the base" list of `plan.md` (not the rest of the plan): it reports each `R` line that the code does not remove.

**Outside answers.** The diff can replace or move something that works today (a saved source, a route, a pick, a setting) because of an answer from an outside service or a fallback (a vendor API, an indexer, a ranking, a model). For each such switch, finder A checks:

1. The compare. Before the switch, the code compares the new pick with the current one on the measure that the pick is for (depth, price, freshness, size). No compare on a money path, or on a value that a user acts on, is a finding when a real item gets a worse pick. Name the item.
2. Real items. Get the answers that the new path gets for real items: the items of the live tests in the PR body, and 10 or more from a public source or the test env of BLACKFILE.md, never production. Read only. Compare each answer with a second source that does not depend on the first, and with the current pick. Write the sample, the sources, and the result in the report.

Every finder: "the answer is real, so the result is right" does not disprove a candidate. Measure it, or put it under "Needs verification" with the check.

**Finder D: each exit of a wait or hand-off.** For each new or changed loop that waits for something (a poll until a state, a retry, a lease renew, a hand-off, a ready signal, a start gate), list its exits: success, the cap or deadline, an error, and the stop signal. An error that the code folds into "no" or "done" (`err == nil && ok`, a ready signal after a failed first run) is an exit of its own. For each exit and each caller, write what the work does next (keeps running, stops, retries, starts with part of its input) and who does the work after that. Compare each exit with the failure rule of the change (`expected.md`, the plan: fail open or fail closed) and with the other exits of the same loop. A finding: an exit after which nobody does the work (the old worker stops at a cap or on an error, with no taker seen), or an exit that breaks the stated failure rule. An error branch that the diff writes is new code (`REVIEW.md` section 1 point 1), not "missing handling for an infrastructure failure". Put the exit list in the report under "Read".

## Step 2: Merge and run again

1. Read the reports. Name the root of each finding (`REVIEW.md` section 5), and merge the findings with the same root. Compare each root with the roots of the findings of earlier rounds. A match reopens the earlier finding (`REVIEW.md` section 4, re-review step 6). Set each level by `REVIEW.md` section 3.
2. For each P0 or P1, start one `dispatch-reviewer` with role `run check`, `model: "sonnet"` and `effort: "high"`, all at the same time. Give it the command of the finding, the output that the scope needs, and `<task folder>/review-wt`, not the reasoning. It runs the command one more time at the head and returns "confirmed" with the output, or "not shown".
3. Keep the confirmed P0 and P1, and the P2 and P3 that the fix policy fixes. Each other P2 and P3 goes to the "Follow-ups" list for the PR body. A finding with no run does not block: it goes to "Needs verification" (`REVIEW.md` section 3).
4. Each `R` line that the finder reports as not removed: look for its line under "Decisions" in `handoff.md`. No line: add it to the PR body section "Risks against main" and ask the user (`dispatch-step 6 review --wait`).

No findings: go to step 5.

## Step 3: Fix

1. Send the blocking findings to `dispatch-builder` as a fix round, with the report paths. For many findings in separate files, start one builder for each group of files, at the same time, and tell each one its files only. Each group gets Sonnet, the default; a group with a logic-part finding gets `model: "opus"` and `effort: "medium"` only in a case of "Builder model" (`references/pipeline.md`).
2. The builder confirms each finding first, and declines a finding that is not valid with the reason in the commit message.
3. Run the gate and the scoped tests one time. Push.

## Step 4: Re-review

Only a fixed P0 or P1 starts a re-review (`REVIEW.md` section 4). A fix of only text gets none. When `git patch-id` of the change is the same as at the reviewed head, the earlier result holds.

Start one `dispatch-reviewer`, role `re-review`, `model: "sonnet"` and `effort: "high"` (`"opus"` and `"medium"` when a fix touches a money path). Give it the range `<head before the fixes>..HEAD` and the earlier reports. Make `review-wt` again at the new head ("Run proof"). It gives each earlier finding a state, reviews the fix commits with the callers of each changed function, and reports new P0 and P1 only, each with its root and its run. A new finding with the root of an earlier finding reopens that finding.

A reopened finding: stop, `dispatch-step 6 review --wait "same root again"`, and give the user the root, each place that depends on it, and a fix at the design level. A new P0 or P1: do steps 2 to 4 again. After 3 rounds with a P0 or P1, or by the other stop rules of `REVIEW.md` section 4, stop: `dispatch-step 6 review --wait "review not converged"`, and give the open items and the trade-off to the user.

## Step 5: Final check (team review tool only)

No extra full review runs before ready (`REVIEW.md` section 4).

- **A task in the quick lane** (`references/lanes.md`): no final check. Go on with step 7.
- **BLACKFILE.md names a team review tool** (for example `.claude/skills/merge-blockers`): start one `dispatch-reviewer` with role `final check, team tool`, one time for each task, in a fresh context, on the full range `origin/<default>...HEAD`. Tell it to read the tool's `SKILL.md` from the repo at `origin/<default>` and follow it as a review of this branch against `origin/<default>`, read-only, with the scoped tests of BLACKFILE.md in place of a full test run. This is the same check that the team runs on the PR. When the task folder has `handoff.md`, also give it the path, and tell it to read only the "Decisions" part. A decision of the user there is not a finding by itself.
- **No team tool:** no final check. Go on with step 7.

Remove each finding that matches a closed item. A new P0 or P1 with a run, or a team-tool "Blocker": steps 2 to 4 with the re-review rules. A team-tool "Must happen at deploy time" or "Needs sign-off" item goes into the PR body.

Write a "Review findings" list in `report.md`: one line for each finding, with its level, its state, and its finder. Write "none" when there was none.

## Review task (another person's PR)

`dispatch --type review --pr <n>` starts a pane for a review only. Do intake (step 1 of `references/pipeline.md`, with the PR as the task), then steps 0 to 5 above.

- Push rule: when the worktree line shows the same login for the PR author and for you (gh), push the fixes to the PR branch. For another author: commit the fixes locally, show them, and ask the user before the push. For a PR from a fork, or from an author that the user does not trust: no tests, no installs, no runs of its code.
- At the end, show the report of `REVIEW.md` section 8. Post nothing on GitHub unless the user asks.
