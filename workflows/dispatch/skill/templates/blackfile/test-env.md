# test-env: <repo>

A chunk of `~/.config/dispatch/<name>/BLACKFILE.md`. Read it before an e2e run, a manual test, or a live step with money.

## Where the branch runs

- Backend e2e: the test env and how to start it (a test bot, a test server, a local stack), how to claim it, and how to release it.
- UI e2e: the URL or the bot, the login, and the browser tool (`browser-harness` with an own `BU_NAME`).
- UI runner: `script` (a web app: the first pass writes a Playwright script, the other passes replay it with `dispatch-ui-run`), or no line (`browser-harness`).
- Guest checks: use Blood Browser for repeatable signed-out web steps approved for testing. Name any stricter project limits here. Keep the configured runner for final evidence.
- UI error check: the hosts of this app whose failed calls count (for example `api.example.com, localhost:3000`), or `none` (a chat app in a browser).
- Manual test: where the user tests (the same env, or another).
- E2E time cap: `20` minutes.

## Logs and data

The read-only sources of `dispatch-investigator` (step 1). Never a secret value: write where the secret lives.

- Logs: where the logs of each env are, and the command or tool that reads them (for example `docker logs <container> --since 2h`, a log service and its CLI).
- Errors: the error tracker and how to read it, or `none`.
- Data: each database that a read-only query may use, the command or tool, and the env. The databases that are never read (for example production), and the production rows or logs that may be read, read only.
- Cost rules: a paid or rate-limited read (for example a log service that bills by the query), and its limit.

## Money path

- What counts as a money path, and how to run it (for example "a real run on mainnet, so the order fills").
- Limits: the account, the asset, the most money for one test.
