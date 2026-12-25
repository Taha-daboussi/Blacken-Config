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
   - **No risk area**: money, auth and roles, account boundaries, jobs and schedules, migrations, CI and build files, secrets, message sending. Also no path of BLACKFILE.md "Money path" (`test-env.md`) or "Hot spots" (`review.md`), and no `risk paths` line of "Lanes" in `build.md`.
   - **Clear**: for a bug, you name one cause with its file and line, and a way to show the symptom (a test, a command, or a screen path). For a feature, the task names the exact change.
   - **Small**: you expect less than 150 changed lines, without tests and generated files.
3. **Standard**: each other task.

Record it with `dispatch-lane look1 <lane> "<the reason in one line>"`, and write the lane and the reason in `task.md` and `report.md`. For a quick bug, also write in `task.md` the cause that you named (file and line) and the way to show the symptom: the builder reads them. A `Lane flag` in the prompt is the user's word: record it with `--user`, and do not sort. For a quick bug, still read the code place, and write the cause and the way to show the symptom in `task.md`. `--no-plan` in the prompt means: not deep.

Only in a repo that uses the quick lane:

- **An open decision on a small task** is one question for the user in step 1, in the form of `<skill>/templates/question.md`. Wait for the answer. The lane does not change. With the quick lane off, an open decision makes the task deep ("When to plan").
- **Scope lock.** A second problem that you see, and that the task text does not name, is not a part of the task. Write it under "ALSO SEEN" in the start message, and log a follow-up in the tracker of "Issue tracker" (no tracker: the line in the start message is the record). The user adds it to the task with one word.

## The quick lane

| Step | In the quick lane |
|---|---|
| 1 | Item 4 (investigate) does not run. Item 5 has nothing to read again. Item 6: send the start message and continue at once, with no `--wait`. |
| 2 | Does not run. |
| 3 | Items 1, 2 and 4. Item 3 (the critic) does not run. |
| 4 | Tell the builder "lane quick", and give it `test-env.md` too. Bug: the builder runs the repro again after the fix. With no `repro.md` in the task folder (step 1.4 did not run), it makes the repro first. UI change: the builder also saves a before shot and an after shot of each changed screen. For these browser runs, claim the UI env first, as item 1 of `references/e2e-ui.md` says, and give the builder the env and a `BU_NAME` (`<slug>-quick`). When the env is not a local run of the worktree, you put each branch on it, not the builder. |
| 5 | Item 1 (`/simplify`) does not run. A rule of BLACKFILE.md for step 5 stays (for example `/refactor` on every task). |
| 6 | Step 0, then finder A only, plus each finder of `quick finders` in "Lanes" of `build.md`. Run check, fix and re-review as written. No final check. |
| 7 | UI: no e2e, unless "Lanes" of `build.md` says `quick e2e: full`. The proof of a bug is the repro. The proof of a feature is the after shot of each changed screen. The manual test is the UI check. Write "UI e2e not run: quick lane" in `report.md` and in the PR body. Backend: as written. |
| 8 | Item 1 (newest main) does not run. The next merge point is step 10.1. |
| 9 | As written. The test message has the E2E line of the quick lane ("The test message"). When the user said "no manual test", write in the PR body that no UI check ran after the build. |
| 10 | As written. In item 4, "the e2e passed" means: for a bug, the repro passes after the fix; for a feature, the after shots exist; and the backend e2e passed when the change has a backend part. |

## Look 2: after the build (step 5, after the commit, before the push)

Run `dispatch-lane look2` in the worktree. It counts the changed lines of the branch commits without test files and generated files, checks the `risk paths` of "Lanes", and records the result. Then:

- Read the list of files that the script did not count. When one of them is product code, add its lines to the count yourself (`git diff --numstat origin/<default>...HEAD -- <file>`).
- Check the risk areas, and the paths of "Money path" and "Hot spots", on the diff yourself.

The result:

- Less than 150 lines and no risk area: the lane stays.
- 150 lines or more, or a risk area: a quick task becomes a standard task. The script does this move for its own line count and for a `risk paths` hit. For your own count or for a risk area that you find yourself, run `dispatch-lane move standard "<the reason and the file>"`. Then steps 5 to 10 run as written: start with step 5.1. Tell the user in one line. Do not wait.

## A move to a deeper lane

- **Quick to standard, during the build.** The builder returns one of these: no repro after 3 tries; the cause is not at the place that `task.md` names; the fix needs a file of a risk area. Run `dispatch-lane move standard "<the reason>"` and `dispatch-step 1 intake`, do step 1.4 (the investigator) and step 1.5 (the plan rules again; when the task is deep now, also step 2), run `dispatch-step 4 build` again, and go on in the new lane. Tell the user in one line. Do not wait.
- **Quick to standard, at look 2** (above).
- **Standard to deep, at step 1.5**: the investigation shows a rule of "When to plan".

**Only deeper.** You move a task only to a deeper lane: quick, then standard, then deep. Only the user moves a task to a less deep lane: `dispatch-lane move <lane> "<the user's words>" --user`.

**A new lane from the user.** Before step 4 starts, go back to the first step that the new lane adds (step 1.4; for the deep lane also step 2). After that, the new lane applies to each step that did not start.

## Settings of one repo

The section "Lanes" of `build.md` sets the quick lane of one repo (`<skill>/templates/blackfile/build.md`):

- `quick: on`: the repo uses the quick lane. A missing section, `none`, or no such line: the quick lane is off. Then you sort each task into the standard or the deep lane, and only the user's word gives the quick lane for one task (a `Lane flag`, or a reply that names the lane).
- `quick finders: A, C`, `quick e2e: full`, and `risk paths` lines change the rules of this file for the repo.

BLACKFILE.md wins over this file.
