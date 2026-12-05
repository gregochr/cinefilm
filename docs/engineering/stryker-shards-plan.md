# Stryker in shards

Status: plan, 2026-12-05, reviewed adversarially (findings at the end). One PR (S1), then a run that proves it.

## Why

The weekly Stryker run (`.github/workflows/stryker.yml`) has not finished since 11 Nov (run 43010533383: final score
89.41%, under the floor of 95). Every run since either failed its initial test run (fixed by #411, merged 2026-12-04)
or hit the 80-minute step limit. The 4 Dec run (47426480767) passed its initial test run (6,836 tests, 8 min 53 s) and
was stopped after 3,711 of 11,790 mutants, 490 of them survivors. The workflow's comment says the mutated surface is
about 1.4k lines and the docs say 540 mutants in 28 minutes: both from 2026-11-08. At the measured pace the whole run
needs about 9 hours in one job, and GitHub stops any job at 6 hours.

**Incremental state never helped.** Stryker writes its incremental file only at the end of a run, or on SIGINT (the
"partial report" handler in `@stryker-mutator/core` `mutation-test-report-helper.js`); the step timeout kills it
without either. Every artifact since 11 Nov is the 11 Nov file passed along unchanged (the 4 Dec log: "Found 151 of
655 file(s) to be mutated using incremental report with 5646 mutant(s)" before the run, nothing written after).

## Decisions

1. **Shards in a matrix, no state carried between runs.** `stryker.yml` gets a `shard` job, `strategy.matrix.shard: [1 … 16]`,
   `fail-fast: false`. Each shard tests its files from scratch every week. Merging incremental state across shards
   is not safe: Stryker carries every out-of-scope file's old results into each run's reports (`incremental-differ.js`,
   "old mutants that didn't run this time around"), and test ids are renumbered per report (`testIdMap`), so a merged
   file points `killedBy`/`coveredBy` at the wrong tests. With nothing reused, about 15,000 mutants run (the 4 Dec run
   reused 3,361 of 18,554 and had 11,790 left), about 11 to 12 hours of work, about 45 minutes a shard at 16, plus
   install and a dry run narrowed to related tests (vitest `related`, the runner's default). Sixteen leaves 4 of the
   free plan's 20 concurrent jobs for PR CI. The repo is public: the minutes are free. The force input, the monthly
   force and the walk-back step are removed.
2. **Which files a shard mutates** comes from `scripts/stryker/shard.mjs <shard> <count>`. It imports
   `frontend/stryker.config.mjs` for the `mutate` globs (one source of truth), expands them from `frontend/` with
   `fs.globSync`, the `!` entries stripped of their `!` and passed as the `exclude` option (a `!` pattern in the
   pattern list is not honoured), on Node 24 (the job moves from 22 to the frontend CI job's version), sorts the files by size in bytes, largest first, ties by path, and deals them greedily to
   the shard with the fewest bytes so far (ties to the lowest number). It prints the shard's files comma-separated for
   `--mutate`. Every file is in exactly one shard. More shards than files is an error (exit 2), never an empty shard.
   A file bigger than a share gets a shard of its own: `hlsjsEngine.js` is 68.8 KB, about 1.5 shares of 47 KB at 16,
   so about 65 minutes of mutants. Files are never split by line range: Stryker mutates only nodes wholly inside a
   range (`locationIncluded` in the instrumenter's `babel-transformer.js`), so a node across the cut, such as a
   function body, would be mutated by neither shard and drop out of the score unseen. Time (decision 3) covers the big
   file instead.
3. **Stryker stops itself before the limit, and leaves what it tested.** The step runs
   `timeout -s INT 150m ./node_modules/.bin/stryker run --mutate "$files"` (not `npx`, so nothing sits between
   `timeout` and node), in a 160-minute step of a 170-minute job: GitHub allows 360, and the old 80 was this
   workflow's own choice. On SIGINT Stryker writes nothing but its incremental file
   (`mutation-test-report-helper.js`, the unexpected-exit handler; the JSON reporter runs only on a finished run), so
   `incremental: true` stays, with `incrementalFile` a fresh per-shard path that is never downloaded: with no previous
   file there is nothing to diff and no other file's results. That file has the `mutation.json` schema; on a finished
   run it holds the full report, after SIGINT the mutants tested so far. It is the shard's report for the score
   job. The step's exit code (124 from `timeout` on expiry) fails the job, and the shard is named in the summary. Shards run with `STRYKER_BREAK`
   unset (it moves from the workflow `env` to the score job): one shard under 95% says nothing about the whole.
   Each shard uploads `stryker-report-<shard>` (the incremental file and the HTML report, `if: always()`) and writes a
   marker file `complete` beside them only when Stryker exited 0. Before Stryker runs, the step checks that every path
   `shard.mjs` printed exists (Stryker only warns when a `--mutate` entry matches nothing, so a missing file would
   otherwise vanish from the score).
4. **A `score` job** (`needs: shard`, `if: always()`, Node 24) downloads every `stryker-report-*` artifact into its own
   directory (pattern, without `merge-multiple`: every shard's report has the same file names) and runs
   `scripts/stryker/score.mjs`:
   - It recomputes the assignment with `shard.mjs`'s exported function and takes each file's mutants only from the
     shard that owns it (a report holding another shard's file would be a bug; it is ignored and logged).
   - Score = (Killed + Timeout) / (Killed + Timeout + Survived + NoCoverage), Ignored, RuntimeError and CompileError
     left out, as Stryker counts it and as today's summary step does (that step moves here).
   - The step summary: the score, the counts, the floor, and a line per shard (files, mutants, survivors, complete or
     not).
   - It fails (exit 1) when a shard has no report or no `complete` marker (named; a partial report's counts still
     show), or the score is under `STRYKER_BREAK` (95, unchanged). A file with no mutants is simply absent from the
     reports; it is not an error.
   - It uploads the merged report as `stryker-report` (`if: always()`); the HTML report stays per shard.
5. **`notify-failure`** needs `[shard, score]` and opens the issue when either failed or was cancelled.
6. **`fixtureSearchIndex.js` leaves the mutate set**, beside `fixtureServer.js`, for the same reason: only
   `fixtureServer.js` imports it, and no production path does. The existing rule already excludes the dev-only fake
   API; this is not lowering the floor.
7. **Local runs.** `npm run test:mutation` still mutates everything in one process, which now takes hours on a
   laptop (the docs' "10 minutes" is from 540 mutants). `incrementalFile` defaults to a path under `reports/`
   (git-ignored), and the workflow passes the per-shard one. One shard locally:
   `npx stryker run --mutate "$(node ../scripts/stryker/shard.mjs 3 16)"`.

## Tests (Shell suite)

`scripts/test/stryker/shard.test.mjs` and `score.test.mjs`, `node --test --test-timeout=60000`, run by a new
`scripts/test/stryker.test.sh` in the shape of `replay-rig.test.sh` (counts its own tests; zero fails). Both scripts
export pure functions over explicit inputs (file names with sizes; parsed reports) and keep the I/O in a thin `main`.

- shard: every file in exactly one of 16 shards, for a fixture set and for the real expansion of the config; the same
  answer twice; the greedy order and both tie rules; a file bigger than a share alone in its shard; `!` exclusions
  honoured through `exclude` (a fixture where a `!` entry in the pattern list would have kept the file); more shards
  than files, 0, 17 of 16 and a non-number exit 2 with a message.
- score: the exact score and counts for a two-shard fixture; a file in a non-owning shard's report ignored; under
  the floor fails, at the floor passes; a missing report and a missing `complete` marker each fail and are named,
  and a partial report's counts still reach the summary; a zero-mutant file does not fail.

## Docs and changelog

`dev-and-testing.md` "Mutation testing": the table's Mutated, Tests that kill (related tests per shard), Runtime
(hours locally) and Report rows; the incremental-file bullet (the monthly force and `--force` go); the local one-shard
command. Under "CI workflows": the `stryker.yml` paragraph (no longer "one job each") and the `notify-failure` wording
("the mutation job"). The workflow's
header comment. `AGENTS.md`'s list of script folders no linter covers gains `scripts/stryker/`.
`changelog.d/20261205-stryker-shards.md`.

## Size

Workflow about 150 lines changed, config 5, two scripts about 180, tests about 280, docs about 40: about 650.

## Proof

After the merge, dispatch the workflow on `main` in the evening (16 jobs for up to 2.5 hours would queue PR CI
behind them). It proves: every shard ends with `complete` inside 150 minutes (each shard's time is in its log; the
engine's shard is the one to watch), the score job scores, and the summary names every shard. A shard of several
files that overruns means more shards; the engine's shard overrunning means its tests are too slow under
instrumentation, a separate fix.

## The owner's question

The last complete score is 89.41% (11 Nov), against a floor of 95. The 4 Dec partial run found 490 survivors in its
first 3,711 mutants. So the first sharded run will almost certainly fail the floor. Two ways out, the owner's to
choose: tests that kill the survivors, file by file from the report (several PRs), or a lower floor (only on the
owner's say-so). Recommendation: keep 95, let the proof run give the true score and the survivors per file, then plan
the test series from that list.

## Review (round 1, 2026-12-05)

A fresh Opus reviewer checked the first draft against `@stryker-mutator/core` and `vitest-runner` 10.1.1 and three run
logs. Accepted: the incremental file is never written on a step timeout (the first draft's numbers were the 11 Nov
file's); each run's reports carry every out-of-scope file; test ids are per report, so merged incremental state
corrupts reuse; one file is bigger than a share; a zero-mutant file is absent from reports; artifacts need separate
directories; an empty shard contradicted the missing-report rule; `globSync` on Node 22; `STRYKER_BREAK` at the
workflow level reaches the shards; `AGENTS.md`'s script list. The redesign above drops incremental state rather than
remapping test ids.

## Review (round 2, 2026-12-05)

A second fresh Opus reviewer. Accepted: with `incremental` off, SIGINT writes nothing at all (so it stays on, fresh
per shard); the engine's file is 1.8 shares at 20 and would overrun 70 minutes, and a line-range split loses mutants
across the cut (so more time, not a split); a `--mutate` path that matches nothing only warns (so the step checks the
paths); `fs.globSync` ignores `!` patterns (so `exclude`); `timeout` exits 124 and `npx` sits in between (so the
binary directly); the docs rows the first list missed; 20 jobs starve PR CI (so 16). Checked and right: the Why
section's facts, the score formula, `--mutate` parsing, `related` narrowing, per-shard reports holding only their own
files, artifact directories, `notify-failure` on a matrix, decision 6.
