# Expected: <issue key> <one-line title>

Written by `dispatch-spec` before any code, only from the sources below. The builder never edits this file. A line with no source is a question for the user, not an expectation.

## Sources

- <the issue, the spec doc, the images, the client messages, the design sources of BLACKFILE.md>

## Acceptance

- [ ] <one result that a user or an operator sees> (source: <link or path>)

## Kind

UI | backend | both

## Out of scope

- <what looks related, but this task does not change>

## Backend checks (backend or both)

One block for each check. The e2e agent runs it and saves the output as evidence.

### B1. <what it proves>
- Setup: <account, data, env>
- Run: <the exact command, request, bot message, or job>
- Expect: <the output, the log line, the DB row, the state>; for a value that the task does not change: (same as origin/<default>: <file:line of the answer>; path: <entry file:line> -> ... )
- Money path: no | <chain, order state, limit>

## UI steps (UI or both)

The full flow from the first screen to the change, one action in each step. A step that shows a changed screen has the full screen as text: each text line, then each button row with the labels in order, emoji included. Mark each changed line with `← changed` and its source. Lines without the mark must stay the same as on the default branch.

Each step has its trace on the default branch, `(code: <file:line>)`: for an open step, the route, each condition before the layout that it shows and its value for this record (`branch:`), and the component that it shows; for a tap or a look-for, the line that renders that element in that component; for a record from the data, its list and its query. A step with no trace, or with a branch value that has no evidence, is an open question, not a step.

### Setup
- <what the test needs first>

### Steps
1. <one action: open, tap, send, type>
   Expect: <the screen name> (code: <route file:line>; branch: <condition at file:line> = <true | false> for this record (<DB read or file:line that sets it>), <one entry for each condition before the return>; -> <component file:line>)
2. Tap `<label exactly as the app shows it>`.
   Expect: <the screen name> (code: <file:line of the label>):
     <text line>
     [ ◀️ ] [ 1/3 ] [ ▶️ ]
     [ ⬇️ Download ]      (same as origin/<default>: <file:line>, shows when <condition>; true here: <file:line>)
     no [ Retry ] here    (same as origin/<default>: <file:line>, shows when <condition>; false here: <file:line>)
     [ ← Back ]          ← changed (source: <link or path>)

## Other screens of the same family

- <screen> (<file:line on origin/<default>> | PR #<n> <file:line>): changes in this PR | changes in PR #<n> | follow-up issue

Each screen that shows the same control, also when the issue does not name it, also on other open PRs. A screen that only an open PR has cannot change in this PR: the pane tells the user in step 3, and the owner PR takes the shared builder (or a follow-up issue does it after both merge).
