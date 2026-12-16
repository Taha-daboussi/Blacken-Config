# Lanes: how deep a task runs

A bug or feature task (`ui-bug`, `be-bug`, `ui-feature`, `be-feature`) runs in one lane. The lane says which steps of `references/pipeline.md` run. The other task types have no lane.

| Lane | When | What runs |
|---|---|---|
| quick | the repo uses the quick lane, the task is small and clear, and it touches no risk area ("Look 1") | "The quick lane" below |
| standard | each other task | each step of `pipeline.md`, without step 2 |
| deep | a rule of "When to plan" in `references/planning.md` is true | each step of `pipeline.md` |

## Look 1: at intake (step 1.3a, before the investigator)

Read the task, the issue, and the code place for at most 2 minutes (`rg`, and the files that you expect to change). Then pick the lane:

1. **Deep**: a rule of "When to plan" is true, or the prompt says `--plan`.
2. **Quick**: the repo uses the quick lane (`quick: on` in "Lanes" of `build.md`), the task is not deep, and all of these are true:
   - **No risk area**: money, auth and roles, account boundaries, jobs and schedules, migrations, CI and build files, secrets, message sending. Also no path of BLACKFILE.md "Money path" or "Hot spots", and no `risk paths` line of "Lanes" in `build.md`.
   - **Clear**: for a bug, you name one cause with its file and line, and a way to show the symptom (a test, a command, or a screen path). For a feature, the task names the exact change.
   - **Small**: you expect less than 150 changed lines, without tests and generated files.
3. **Standard**: each other task.

Record it with `dispatch-lane look1 <lane> "<the reason in one line>"`, and write the lane and the reason in `task.md` and `report.md`. A `Lane flag` in the prompt is the user's word: record it with `--user`, and do not sort. `--no-plan` in the prompt means: not deep.

- **An open decision on a small task** is one question for the user in step 1, in the form of `<skill>/templates/question.md`. Wait for the answer. The lane does not change.
- **Scope lock.** A second problem that you see, and that the task text does not name, is not a part of the task. Write it under "ALSO SEEN" in the start message, and log a follow-up in the tracker of "Issue tracker" (no tracker: the line in the start message is the record). The user adds it to the task with one word.

## The quick lane

| Step | In the quick lane |
|---|---|
| 1 | Item 4 (investigate) does not run. Item 6: send the start message and continue at once, with no `--wait`. |
| 2 | Does not run. |
| 3 | As written. |
| 4 | Tell the builder "lane quick", and give it `test-env.md` too. Bug: no `repro.md` exists, so the builder makes the repro first, then the fix, then it runs the repro again. UI change: the builder also saves a before shot and an after shot of each changed screen ("Bug tasks" in step 4). |
| 5 | Item 1 (`/simplify`) does not run. A rule of BLACKFILE.md for step 5 stays (for example `/refactor` on every task). Then look 2, then the push. |
| 6 | Step 0, then finder A only, plus each finder of `quick finders` in "Lanes" of `build.md`. Run check, fix and re-review as written. No final check. |
| 7 | UI: no e2e, unless "Lanes" of `build.md` says `quick e2e: full`. The proof is the repro, and the manual test is the UI check. Write "UI e2e not run: quick lane" in `report.md` and in the PR body. Backend: as written. |
| 8 | Item 1 (newest main) does not run. The next merge point is step 10.1. |
| 9 | As written. The test message has the E2E line of the quick lane ("The test message"). When the user said "no manual test", write in the PR body that no UI check ran after the repro. |
| 10 | As written. In item 4, "the e2e passed" means: the repro passes after the fix, and the backend e2e passed when the change has a backend part. |

## Look 2: after the build (step 5, before the push)

Run `dispatch-lane look2` in the worktree. It counts the changed lines of the branch without tests and generated files, checks the `risk paths` of "Lanes", and records the result. Then check the risk areas on the diff yourself, as the depth gate of `references/review.md` says.

- Less than 150 lines and no risk area: the lane stays.
- 150 lines or more, or a risk area: a quick task becomes a standard task. The script does this move for the line count and for a `risk paths` hit. For a risk area that you find yourself, run `dispatch-lane move standard "<the risk area and the file>"`. Then steps 5 to 10 run as written: start with step 5.1. Tell the user in one line. Do not wait.

## From quick to standard during the build

The builder returns one of these: no repro after 3 tries; the cause is not at the place that you named; the fix needs a file of a risk area. Run `dispatch-lane move standard "<the reason>"`, do step 1.4 (the investigator), and go on as a standard task. Tell the user in one line. Do not wait.

**Only deeper.** You move a task only to a deeper lane: quick, then standard, then deep. Only the user moves a task to a less deep lane: `dispatch-lane move <lane> "<the user's words>" --user`.

**A new lane from the user.** Before step 4 starts, go back to the first step that the new lane adds (step 1.4; for the deep lane also step 2). After that, the new lane applies to each step that did not start.

## Settings of one repo

The section "Lanes" of `build.md` sets the quick lane of one repo (`<skill>/templates/blackfile/build.md`):

- `quick: on`: the repo uses the quick lane. A missing section, `none`, or no such line: the quick lane is off, and a task that is small, clear and in no risk area runs as a standard task. The user can still ask for the quick lane for one task (a `Lane flag`, or the word `quick`).
- `quick finders: A, C`, `quick e2e: full`, and `risk paths` lines change the rules of this file for the repo.

BLACKFILE.md wins over this file.
