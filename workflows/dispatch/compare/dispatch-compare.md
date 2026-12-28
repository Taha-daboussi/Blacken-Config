# Dispatch browser comparisons

When asked for side-by-side browser automation, use `dispatch-compare --demo --open` for the offline fictional feed. It expands a post, scrolls, switches to Following and saves six screenshot pairs. On a remote terminal omit `--open`. Return the printed path to `index.html` and keep its folder together.

For a requested comparison of an approved real test surface, use `dispatch-compare --task <task> --url <approved-url>` with the task's existing `ui-steps.py` only when every desktop step qualifies under "Guest checks" in the Dispatch UI instructions. Add `--open` only when asked to display it locally. Require `check_guest(page)`. Never replay sign-in, writes, private data, signed links or payment flows. Treat failed runs as incomplete. Retain the normal Chromium verification and visual evidence.

Do not record, open or send comparisons automatically. Keep files local unless the user asks to share them.
