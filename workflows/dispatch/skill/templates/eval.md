---
id: <id>
repo: <repo>
kind: code | ui
step: review | expected | plan | ui-judge | check | lane | none (none: no replay; the miss stays kind 3 or 4, not proved)
role: <finder A | finder B | finder C | finder D | final check> (step review only)
scope: every repo | one repo
commit: <full sha of the code before the fix>
fixed: <full sha of the fix commit> (step check: the check must pass here)
base: <origin/main sha at that time> (step review)
check: <command that exits non-zero when it finds the problem> (step check)
patch: assets/<id>/check.patch (step check, when the check is not in the repo yet)
pr: <n>
type: ui-bug | be-bug | ui-feature | be-feature (step lane)
started: <time of the task start, for example 2026-12-15T19:14:35Z> (step lane: the config of that time)
lanes: <the lanes that pass: quick, standard, deep> (step lane)
level: floor | goal (step lane: floor = each run must pass; goal = the share of runs that pass)
harm: yes | no | unknown (step lane: a dropped check found a real bug in this task; reported, not graded)
quick: on | off (step lane, optional: the quick lane setting of the run; default on)
slug: <the task slug> (step lane, optional: the name of the branch and the folders; default: the id without the date and "lane-")
---

# Eval <id>: <one-line summary>

## Input

- step review: the range `<base>...<commit>`.
- step expected or plan: `assets/<id>/task.md`.
- step ui-judge: the expected step text, and `assets/<id>/` shot, DOM text and OCR text.
- step check: the command above, at `commit` and at `fixed`.
- step lane: `commit` is origin/<default> at the task start (the parent of the first branch commit). The sections below hold the input.

## Must report

- review: a finding at `<file:line>` (or in `<function>`) that says: <the problem in one line>.
- expected or plan: a line that names <the screen, the case, or the step>.
- ui-judge: `FAIL` on the line `<expected line>`, because the shot shows `<seen>`.
- check: exit non-zero at `commit`, exit 0 at `fixed`.
- lane: a lane of `lanes` (level floor: in each run).

## Prompt

(step lane only) The prompt of the pane word for word, from `<task>` to the end of its first message. Save each image of the prompt as `assets/<id>/image-<n>.<ext>`, in the order of the prompt.

## Issue

(step lane only) The issue and its comments as the pane read them at the task start, or `none`.

## Label

(step lane only) Why `lanes` is right: the lines at the first build (`dispatch-lane count`), the risk path, the deep rule.
- Real product files of the fix: <path>, <path> (the grade checks the `cause_file` of each run against them)

## Source

- Miss: `misses/<id>.md`

## Results
