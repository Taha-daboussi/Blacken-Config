---
name: optimize
description: >
  Make a program measurably faster with many serial rounds of profile-driven
  optimization. Phase 1 profiles the real workload and ranks hotspots with
  evidence. Phase 2 freezes behavior with golden outputs. Phase 3 runs N rounds
  (default 10), each in a fresh subagent with a different focus; each round
  ships one lever, proves the output is unchanged, and keeps it only if the
  benchmark gain is larger than the noise. USE ONLY WHEN the user types
  "/optimize" or names the "optimize" skill. Do NOT load it on similar phrases
  ("make this faster", "speed this up", "optimize this function") unless the
  skill name is also mentioned.
disable-model-invocation: true
argument-hint: "[target: command, endpoint, or path] [rounds, default 10]"
---

# Optimize

Profile first, then apply many focused rounds of optimization, one lever at a time, with proof that behavior did not change.

Idea from [Jeffrey Emanuel](https://x.com/doodlestein/status/2131438503539978365): profiling, then 10 or more rounds of "extreme optimization" driven by a "repeat this skill" loop. His skills are paid; this is an independent version written from the public description of the method.

Arguments: `$ARGUMENTS`. The first argument is the target. A number is the round count. With no target, ask for one.

## Hard rules

- Never guess a bottleneck. Every change targets a row of the hotspot table, and every row cites an artifact (a profile file, a span summary, a query plan).
- One lever per commit. A lever is one idea (for example "replace the O(n^2) dedupe with a hash set"). Never mix two levers in one commit.
- Behavior must not change. Golden outputs, tests, and type checks pass after every lever. Order, tie-breaking, float rounding, RNG seeds, error messages, and side effects count as behavior.
- Keep a lever only when the gain is outside the noise band of the baseline and at least 1%. Otherwise revert it and log it as rejected, with its numbers.
- Rounds run strictly one after another. Never run two rounds at the same time: each one measures the result of the last.
- A round with no kept lever is allowed, but it must show the profile evidence and the levers it tried. A round that only reads code and reports "nothing to do" is a hollow round: run it again.
- Later rounds go deeper, not lighter. When the easy wins are gone, move to structure: algorithms, data layout, I/O shape, caching, concurrency.
- Follow the repo rules (CLAUDE.md, AGENTS.md, BLACKFILE.md): own worktree and branch, no code comments, no plan files in git, conventional commits.

## Phase 0: Set up

1. Create a worktree and a branch for the work (`perf/<slug>`), from the latest default branch.
2. Make the work folder `.optimize/` in the worktree, and add `.optimize/` to `.git/info/exclude`. All artifacts and the progress file live there. Never commit it.
3. Write `.optimize/DEFINE.md`:
   - The workload: the exact command, request, or test that represents real use. Prefer a real input size over a toy one.
   - The metric: wall time, p50/p95/p99 latency, throughput, peak memory, or startup time. Pick one primary metric.
   - The scope: the folders and files that rounds may change, and the public behavior that must stay the same.
   - The round count N.
4. If the workload, the metric, or the scope is not clear, ask the user before you measure anything.

## Phase 1: Profile

1. Fingerprint the environment into `.optimize/fingerprint.txt`: CPU model, core count, governor, kernel, runtime and compiler versions, build flags. Build in release mode.
2. Baseline: run the workload at least 20 times after warm-up (`hyperfine --warmup 3 --runs 20 --export-json .optimize/baseline.json '<cmd>'`, or the language benchmark tool). Record the mean, p50, p95, and the coefficient of variation in `.optimize/BASELINE.md`. If the variation is above 10%, find the noise source (other load, thermal, network, cold cache) and fix it before you go on.
3. Profile with the right tool for the stack. Save each output in `.optimize/profiles/`:

| Stack | CPU | Memory | Other |
|---|---|---|---|
| Rust | `samply record`, `cargo flamegraph`, `perf` | `heaptrack`, `dhat` | `criterion` for micro benches |
| Go | `pprof` CPU profile | `pprof` heap and allocs | mutex and block profiles, `benchstat` |
| Node / TS | `node --cpu-prof`, `0x`, `clinic flame` | `node --heap-prof` | `clinic doctor` for event loop delay |
| Python | `py-spy record`, `pyinstrument` | `memray`, `scalene` | `py-spy dump` for stuck threads |
| C / C++ | `perf record -g` | `heaptrack`, `valgrind --tool=massif` | `perf stat` for cache misses |
| SQL | `EXPLAIN (ANALYZE, BUFFERS)` | | `pg_stat_statements`, slow query log |
| Web UI | Chrome DevTools performance trace | heap snapshot | Lighthouse, bundle size report |

   Also check off-CPU time: time spent waiting on I/O, locks, the network, or sleep. A flat CPU profile with a slow wall time means the time is off-CPU.
4. Write `.optimize/hotspots.md`: a ranked table with one row per hotspot.

| # | Hotspot | Share of metric | Evidence (artifact path) | Lever idea | Impact 1-5 | Confidence 1-5 | Effort 1-5 | Score |
|---|---|---|---|---|---|---|---|---|

   Score = Impact × Confidence ÷ Effort. Only rows with a score of 2.0 or more are targets. Need two signals that agree (for example a flame graph and a span timing) before a confidence of 4 or 5.

## Phase 2: Freeze behavior

1. Run the full test suite, the type check, and the lint. Record the result. If something already fails, tell the user before you change code.
2. Make golden outputs: run the workload on 3 to 10 representative inputs, including edge cases, and save the outputs and their `sha256sum` in `.optimize/golden/`.
3. Write `.optimize/check.sh`: it runs the tests and compares the golden checksums. It exits non-zero on any difference. Every round runs it.

## Phase 3: Rounds

Write `.optimize/PROGRESS.md` before round 1. It survives context compaction. Read it again at the start of each round.

```
Target: <workload>   Metric: <metric>   Baseline: <value ± noise>
Rounds: <done>/<N>   Current: <value>   Total gain: <x%>

| Round | Focus | Lever | Before | After | Gain | Kept | Commit |
```

Pick a different focus for each round, in the order that the hotspot table suggests. Example focus list:

1. Algorithmic complexity of the top hotspot
2. Data structures and lookups (hash vs scan, indexes)
3. Allocation and copying (reuse buffers, avoid clones, avoid repeated parse or serialize)
4. I/O shape (batch calls, fewer syscalls, N+1 queries, buffering, streaming)
5. Caching and memoization of pure, repeated work
6. Database queries (indexes, query plans, round trips)
7. Concurrency and parallelism (independent work in parallel, lock contention)
8. Startup and initialization (lazy loads, imports, cold paths)
9. Memory layout and cache behavior (struct of arrays, false sharing)
10. The new top hotspot after rounds 1 to 9, with a fresh profile

Rounds past 10 repeat the list on the new top hotspots, deeper each time.

For each round, start one fresh subagent with the Agent tool (one at a time, wait for it), so that each round has a clean context. Give it this brief, with the values filled in:

```
You run round <k> of <N> of the /optimize skill in <worktree path>.
Read .optimize/DEFINE.md, .optimize/PROGRESS.md and .optimize/hotspots.md first.
Focus of this round: <focus>.
Steps:
1. Profile the workload again (bottlenecks move after each change). Save it as .optimize/profiles/round-<k>.*
2. Update the hotspot table from this profile. Pick the best target with a score of 2.0 or more that fits the focus.
3. Write the isomorphism proof in .optimize/rounds/<k>.md before you change code: why the output stays the same (order, ties, floats, RNG, errors, side effects).
4. Make one lever. No code comments. Follow the repo rules.
5. Run .optimize/check.sh. If it fails, fix it or revert the lever.
6. Benchmark with the same command and run count as the baseline. Compare with the result of the last kept round.
7. Keep the lever only if the gain is outside the noise band and at least 1%. Commit it as "perf(<scope>): <lever> (<before> -> <after>)". Otherwise revert it with git checkout of only your changed files and log it as rejected.
8. If the first lever is rejected, try the next lever from the table. Try at least 2 levers before you report a round with no kept lever.
9. Add one row to .optimize/PROGRESS.md for each lever that you tried.
Report: the lever(s), before and after numbers, kept or rejected, the commit hash, and the new top 3 hotspots.
```

After each round, the orchestrator (you) checks before the next round starts:

- `git log` and `git diff` show at most one new commit for each kept lever, and no uncommitted changes.
- `.optimize/check.sh` passes on the current head.
- The numbers in `PROGRESS.md` match the benchmark JSON files.
- The round was not hollow. If it was, run the round again with the same focus and say what was missing.

## Phase 4: Report

1. Run the final benchmark with the baseline command and run count, on the same machine.
2. Run the full test suite, the type check, and the lint again.
3. Give the user:
   - Total gain: baseline vs final, with the noise band.
   - The round table from `PROGRESS.md`, with the kept and the rejected levers.
   - What you did not test (for example other inputs, other machines, concurrency under load).
   - The branch and the worktree path, and the next step (open a PR, or run more rounds).
4. Do not push or open a PR unless the user asks.
