# Plan review on the drawing board

An agent draws its plan on the board before it writes code. You review it in the Draw panel, and the answer goes back to the agent's terminal.

Idea from [herdr-architect](https://github.com/jordyvanvorselen/herdr-architect). This version uses our own board.

## Agent side

Run this in a Herdr terminal, with the board running (`herdr-draw start`):

```sh
node ~/.config/herdr-app/mods/draw-board/plan/cli.mjs open plan.json
```

Example `plan.json`:

```json
{
  "id": "share-links",
  "title": "Add expiring share links",
  "summary": "A user shares one report with a link that stops after 7 days.",
  "views": [{
    "id": "flow",
    "title": "The API checks each link before it shows a report",
    "nodes": [
      { "id": "api", "label": "Report API", "status": "changed" },
      { "id": "links", "label": "share_links table", "kind": "store", "status": "new" }
    ],
    "edges": [{ "from": "api", "to": "links", "label": "checks expiry", "status": "new" }]
  }],
  "decisions": [{ "id": "expiry", "question": "How long does a link live?", "options": ["7 days", "30 days"] }],
  "steps": [{ "id": "table", "text": "Add the share_links table." }],
  "risks": [{ "id": "leak", "text": "A forwarded link works until it expires." }]
}
```

- `kind`: `service`, `store`, `queue`, `person`, `external`.
- `status`: `new`, `changed`, `removed`.
- A view holds 12 nodes at most. Each arrow needs a label.
- Keep the ids between versions. The next `open` marks what changed. An answer is dropped when its question or options change.

## Your side

The Draw panel shows a Plan card. In a panel narrower than 800 px the card is at the bottom, else on the right. A new plan opens at its top, zoomed to at least 60%. Fold the card to see more of the drawing.

1. Pick an option for each decision.
2. Select a shape and type a comment, then press Enter. With no selection, the comment is on the whole plan. You can also draw on the board.
3. **Send review** writes `review-vN.md` and tells the agent to read it. **Approve plan** tells the agent to start, and lists what you drew after the plan opened.
4. **×** closes the plan and tells the agent not to implement it.

Nothing is sent when the terminal ended, has no agent, or has an agent that waits for an answer.

## Data and tests

Plans are saved in `~/.local/share/herdr-draw/plans/<id>/`.

```sh
node --test plan/plan.test.mjs store.test.mjs
```
