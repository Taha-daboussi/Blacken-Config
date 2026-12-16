# Task start

At the end of step 1, before any other work, the pane explains the task to the user in this form. The user switches between many panes, so the text must pass the 10-second test (`<skill>/templates/question.md`). Simple English (ASD-STE100). Facts only from the issue, its comments, `task.md`, and `investigation.md` (the numbers of WHY: the logs, the rows, the counts). A fact that they do not give goes under "NOT SURE YET". Never invent a number.

```
🟡 <task key> · <subject> · task start
──────────────────────────────────────────────────────────
TASK       <what the task asks, in one line>
DONE WHEN  <the visible sign that the task is done>
LANE       <quick | standard | deep>: <the reason in a few words>. Reply quick, standard or deep to change it.
CHECK      Which line is the problem?
           1 <short sentence>
           2 <short sentence>
           3 <short sentence>
──────────────────────────────────────────────────────────
Details below. Read them only if you need them.

WHY (one real case)
  <a small table with real numbers, or a timeline for a bug that depends on time>

  Money lost:  <amount, none, or unknown>
  How big:     <how many users or failures, and the source, or unknown>

NOT SURE YET
  <each fact that the issue does not give>

ALSO SEEN (not in this task)
  <each second problem that you saw, one line each, with the word that adds it to the task>

WORDS
  <each project name and business word> = <meaning in one line>

Reply 1, 2 or 3.
```

## The check

The research says that "Is this clear?" does not work: people say yes when they do not understand. A small test shows if the user understands, and it helps the user remember the task.

- Write 3 short sentences. One is the real problem. The two others are near but wrong: a common mix-up, the symptom in place of the cause, or the wrong part of the app. Never a silly one.
- Put the real problem in a random place: run `shuf -i 1-3 -n 1` and put it at that number.
- The `LANE` line comes from `dispatch-lane look1` (`references/lanes.md`). Leave it out for a task type with no lane (review, feedback). Write "ALSO SEEN" only in a repo that uses the quick lane (the scope lock of `references/lanes.md`), and leave it out when you saw nothing.
- In the quick lane, do not wait for the answer: start the next step at once, and answer the check when the user replies.
- The right answer: write "Right." and start the next step.
- A wrong answer: give the right line and the one fact that makes it right, in 1 to 2 lines. Then start the next step.
