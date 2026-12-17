# Question form

Every decision that the pane asks the user uses this form: plan questions, expected-result questions, builder questions, feedback decisions, and retro mitigations. Simple English (ASD-STE100): short sentences, common words, no idioms. The rules are in "Clear Explanations" of the global CLAUDE.md.

The user switches between many panes and forgets the context of each one. Each question must pass the 10-second test: in 10 seconds, with no memory of earlier messages, the user knows the task, the question, and the answers.

## Form

One decision in each question. The top block comes first; the details come after the line.

```
🟡 <task key> · <subject> · decision <n> of <m>
──────────────────────────────────────────────────────────
TASK      <what this task or PR does, in one line>
QUESTION  <one real question that ends with "?">
ANSWER    1 <option, one short line>
          2 <option, one short line>
          3 <option, one short line>
──────────────────────────────────────────────────────────
Details below. Read them only if you need them.

WHY <IT FAILS / IT MATTERS> (one real case)
  <a small table with real numbers, read from top to bottom>
  <a bug that depends on time: a timeline, one line for each clock time and event>

  Money lost:  <amount, or none>
  How big:     <how many users, coins, calls, or failures, and the source>

THE OPTIONS      1 <short name>     2 <short name>     3 <short name>
  What happens   <...>              <...>              <...>
  Worst case     <with a number>    <with a number>    <with a number>
  Undo           <easy / hard, how> <...>              <...>

WORDS
  <each project name and business word> = <meaning in one line>

Reply 1, 2 or 3.
```

- Max 3 options. A yes or no question: start each option with "Yes" or "No".
- Use one word for one meaning. Never use a word that has a different meaning in the project. Example: in a trading bot, "buy" means "buy a coin", so for a paid data call write "download".
- Never write "small change" or "medium change" alone. Say what it means for the user.
- Do not explain basic engineering words. Explain project names and business words.
- A fact that you do not know: write `<unknown: ...>`. Never invent a number.
- No status lines in a question (for example "waiting for an agent"). The status goes in the footer.
- An approval (for example "post on GitHub?") is a separate message that the user answers with "yes" or "no".
- The reply is one number or one word. Never a code with more than one part (for example "1A, 2B, post yes").

## Pick first

- Do not show your pick in the question. Do not write "my pick" or "(Recommended)".
- Put your pick in a random place. Run `shuf -i 1-<number of options> -n 1` and put your pick at that number. Fill the other places in any order.
- Ask the user to pick.
- After the answer, show your pick and its reason in 1 to 2 lines.
- The same pick: go on.
- A different pick: go on with the user's pick, and write it in `handoff.md` "Decisions". Do not ask "keep your pick, or change it?", except for a strong objection.
- A strong objection: the user's pick will fail, or it will cause real harm (money lost, data lost, a security hole, a break in production, a broken hard rule, or a step that nobody can undo). Then give the one fact that shows it, in 1 to 2 lines, and ask one time: "keep your pick, or change it?". The user's last answer wins. Write it in `handoff.md` "Decisions".
- A better way, a matter of taste, or a small trade-off is not a strong objection.
- `AskUserQuestion`: put the top block lines `TASK` and `QUESTION` in the question text, so the question stands alone. Each option label is the option in 1 to 5 words; the description holds "What happens", "Worst case", and "Undo". Put the options in the random order of the step above. One `AskUserQuestion` call can hold more than one question, but each question stands alone.
