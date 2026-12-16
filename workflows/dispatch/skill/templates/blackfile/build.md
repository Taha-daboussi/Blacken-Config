# build: <repo>

A chunk of `~/.config/dispatch/<name>/BLACKFILE.md`. Read it before code, the gate, and the tests.

## Gate

- Command (build, vet, lint; no tests here): for example `timeout 900 go build ./... && go vet ./...`, or `none`.
- Lint rule: for example "only new lint errors count; compare with clean main".

## Rule scan

Rules that a script checks on each added line of the branch (`dispatch-rule-scan`, step 5), or `none`. A hit is a fix round, so name only rules with no exceptions in normal code. POSIX ERE (use `[[:space:]]`, not `\s`). Examples:

- no code comments: added `^[[:space:]]*(//|/\*|\*[[:space:]])` in `\.(go|ts|tsx|js)$` except `//(go:|nolint|export )`
- no type-only imports: added `import[[:space:]]+type[[:space:]]|[{,][[:space:]]*type[[:space:]]` in `\.(ts|tsx)$`
- no raw console: added `console\.(log|warn|error|info|debug)\(` in `^apps/` except `createWebLogger`
- no test edits: file `(\.test\.|\.spec\.|/__tests__/|_test\.go$)`

## Reuse scan

Settings of `dispatch-reuse-scan` (the builder runs it after the rule scan), or `none`. It lists code on the base branch that already does the job of the new code. `dispatch-reuse-scan --help` lists every setting. Example for a Go repo:

- finders: `dupl literals`
- paths: `^(internal|cmd)/.*\.go$`
- except: `_test\.go$`

The `ccc` finder (same meaning, not same text) is optional. With its default model it found 2 of 3 seeded copies only in its top 10, so test it on the repo before you add it.

## Tests

- Scoped local command: the tests of the changed packages and of the packages that import them, or `none`.
- CI check: the name of the check that must be green, or `none`.
- CI trigger: for example "post `/test` on the PR", "runs on ready", or `none`.

## File rules

- Test edits: `allowed` or `ask first` or `never`.
- Markdown edits: `allowed` or `ask first` or `never`.
- Glossary and ADRs in the repo (`GLOSSARY.md`, `docs/adr/`): `allowed` or `ask first` or `never`.

## Models

- Overrides of the default model of a role, for example `reviewer: opus only`.
- UI part paths and logic part paths (`references/pipeline.md`, "UI part and logic part"), when the split is not clear from the change, for example `UI: templates/, *_screen.go; logic: internal/trade/, internal/store/`.

## Lanes

- none

Settings of the quick lane for this repo (`references/lanes.md`). `none` means: the quick lane is off. To turn it on, put these lines in place of the `none` line (`dispatch-lane` reads each line that starts with `- ` in this section, and stops at a line that it does not know):

| Line | Meaning |
|---|---|
| `- quick: on` | this repo uses the quick lane (default: off) |
| `- quick finders: A, C` | the finders of the quick lane (default: A) |
| `- quick e2e: full` | the UI e2e runs in the quick lane (default: no UI e2e) |
| ``- risk paths: `<path ERE>` `` | a changed file that matches is a risk area for the sorter; one line for each pattern (POSIX ERE) |
