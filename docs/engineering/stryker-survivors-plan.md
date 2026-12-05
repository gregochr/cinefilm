# Stryker survivors: back to 95%

Status: plan, 2026-12-05, reviewed adversarially (findings at the end). The owner keeps the floor at 95% (2026-12-05:
"Keep the 95% floor") and has the mutants no test can reach ignored with a written reason (2026-12-05: "Yes, ignore
them"). A first PR for those, then small test PRs, each proved by a narrowed Stryker run, then the weekly run.

## Where it stands

The first full sharded run (run 47524967075, `main` at `a8e96938`, `stryker-shards-plan.md`) scored **89.07%**:
13,353 killed, 57 timed out, 1,611 survived, 35 with no coverage (15,056 counted; 3,367 ignored, 17 runtime errors).
95% of 15,056 is 14,304 detected: **894 short**.

The survivors per file (survived plus no coverage) are in that run's `stryker-summary` artifact, each with its line,
mutator and replacement: a builder downloads it (`gh run download 47524967075 --name stryker-summary`) and reads its
own files. 1,646 survivors in 118 files; the largest are `adminCopy.js` 197, `bankFront.js` 197, `hlsjsEngine.js`
176, `search.js` 95, `useStream.js` 80, `bankRequests.js` 52, `bufferCurve.js` 50, `useSubtitleTiming.js` 43,
`useChristmas.js` 39, `collections.js` 28, `useAdminTodo.js` 25, `editEditions.js` 24.

**253 of them no test can kill.** They are module-level code: the copy and route tables, constant objects and arrays,
top-level arrow functions (`adminCopy.js` 195, `search.js` 19, `adminRoutes.js` 17, `scanFormat.js` 5,
`healthFormat.js` 5, `ladder.js` 4, `collections.js` 4, `time.js` 2, `relativeTime.js` 2). With `ignoreStatic`, a
mutant that is static and also covered by tests is run against those tests with runtime activation
(`core/dist/src/mutants/mutant-test-planner.js`), which switches the mutant on in `beforeAll`
(`vitest-runner/dist/src/stryker-setup.js`), after the test file's imports have built the table from the original
code. Proof: `adminCopy.test.js` already asserts `findFilm` and `scanLibrary` as literal text, and their `{}`
mutants survived. Of the 13,410 mutants detected, one is module-level.

## Decisions

1. **S0: the module-level mutants are disabled, with the reason, before any test PR.** Each table gets a block
   `// Stryker disable <the mutators that survive there>: module-level, built when the test file imports it, before
   Stryker's runtime activation; ignoreStatic (stryker.config.mjs)` … `// Stryker restore <the same>`, around that
   table only, the mutators named (never `all`). A top-level arrow function that a test calls is not module-level in
   this sense: its body runs per test and stays counted; only the survivors the classifier finds are wrapped. The
   classifier (parse each survivor's location; a survivor whose enclosing function is the module, or which is
   itself a top-level arrow or literal, is module-level) is a small script in the PR's description, run once, not
   kept. A block covers every node Stryker enters after the comment until the `restore`, the table's own node
   included, so two killed mutants must be kept out by where the comments sit: in `adminCopy.js` the `disable` goes
   after the table's opening `{` (as the leading comment of its first property), so the whole table's `{}` mutant
   (killed) stays counted; in `ladder.js` line 13 an inline `/* Stryker restore ArrowFunction */` goes just before
   the body of `availableIn`, so the inner `(q) => …` arrow (killed) stays counted. The proof: a narrowed Stryker run
   on the nine files shows those 253 as Ignored and no other count changed.
   After S0, the count is 14,803, 95% is 14,063, and **653 more must be detected**.
2. **Tests that pin behaviour, never tests aimed at a mutant.** Each new assertion states something a caller or the
   owner relies on (the copy on the page, the request sent, the rung chosen, the result returned). A survivor that
   only a test of an implementation detail could kill is one of:
   - **dead code:** delete it (a production change with no behaviour change; the PR names each deletion);
   - **equivalent:** no input can change any observable result (a guard a caller already makes impossible; clearing
     a timer that is null; `>=` vs `>` at a value the input never takes; an early exit that only saves time). It
     gets `// Stryker disable next-line <Mutator>: <why no input can tell them apart>`, the mutator named (never
     `all`). `next-line` only reaches mutants whose node starts on the next line: on a statement split over lines,
     put the comment where the mutant's node starts, and check the narrowed run shows it Ignored (a misspelt mutator
     only warns). There is no cap: the reviewer checks every one against its reason, and the PR lists them all.
     Stryker counts them as Ignored, out of the score's denominator (`score.mjs`), so each is a claim, not a kill.
3. **Each PR's proof is a narrowed Stryker run** on its own files, once, at the end, after the gates and never beside
   them (`npx stryker run --mutate <its files>` in `frontend/`), and never on a day a measured replay runs: the PR
   body gives each file's survivors before (from the artifact) and after, and lists the disables. The weekly run is
   the score of record.
4. **The floor is never lowered**, and once the weekly run scores a whole point above it, the floor rises in the same
   PR that records the score (floors only ratchet up).
5. **PRs of 1,200 changed lines or fewer** (the 1,500 limit, with room), split by file. After S0:
   - **T1** `bankFront.js` (197).
   - **T2** `hlsjsEngine.js` (176).
   - **T3** search: `search.js` (76 left after S0), `searchIndex.js`, `searchSheet.js`, `useSearchCombobox.js` (93).
   - **T4** the bank's other files: `useStream.js`, `bankRequests.js`, `bankLoader.js`, `segmentBank.js` (167).
   - **T5** `bufferCurve.js`, `useSubtitleTiming.js`, `useChristmas.js`, `collections.js` (24 after S0),
     `useAdminTodo.js`, `editEditions.js` (205).
   - **T6** the admin hooks: `useSettings.js`, `useAdmin.js`, `useResource.js`, `useLeftUnmatched.js`,
     `journeyFile.js`, `useUndoableFilmActions.js`, `useAdminShell.js`, `adminTodo.js`, and what is left of
     `adminCopy.js` (2) (about 140).

   T1–T6 hold about 980 survivors. The reviewer's sample of 35 put the equivalents at about a third, so expect about
   six in ten killed and most of the rest disabled with reasons. The test is kills + 0.95 × disables ≥ 653 (a disable
   leaves the denominator, so it is worth 0.95 of a kill): about 590 kills alone fall about 60 short, and about 325
   disables bring it to about 900. So the margin rests on the disables being real; if the reviewers reject many,
   decision 6 covers the shortfall.
6. **Then measure.** After T1–T6 merge, dispatch the weekly run. If it is under 95, **T7** onwards take the next
   files from that run's list, largest first, until it passes. Issue #65 is closed after the first weekly run that
   passes.
7. **Order and overlap.** S0 first (it changes the denominator every later PR is measured against). T1–T6 touch
   disjoint source and test files: two builders may run at once (owner, 2026-11-15), no more, to keep the laptop's
   narrowed runs apart. New code meanwhile brings its own mutants: a new file arrives with tests that kill its
   mutants (`dev-and-testing.md`), and the weekly run shows any file that falls behind.

## Per-PR brief (for each builder)

The survivors of its files from the artifact; decisions 2–3; the gates; the narrowed Stryker run; the self-check
from `dev-and-testing.md`; the changelog entry. The fresh Claude reviewer checks every new assertion against decision
2 and every `Stryker disable` against its reason.

## Not in scope

The backend PIT run (its own floor, 98); changing which files Stryker mutates or `ignoreStatic` (the scope stays as
`stryker-shards-plan.md` left it); `StringLiteral` (excluded by design).

## Review (round 1, 2026-12-05)

A fresh Opus reviewer, against the run's summary and Stryker 10.1.1. Accepted: 253 module-level survivors are
unkillable under `ignoreStatic` with runtime activation, and the first draft's cause for `adminCopy.js` (tests read
the copy object) was wrong, since its tests already assert literal text (now S0, on the owner's word); the first
draft's totals (1,133 survivors in T1–T6, about 890 short) were 1,095 and 894; "four in five killed" was optimistic
(a sample of 35 put equivalents at about a third), and a one-in-ten cap on disables contradicted it (the cap is gone,
the reviewer checks each); the `next-line` reach and the warning-only misspelling; T1, T2 and T5 did not in fact share
test files. Checked and right: the disable syntax, disabled mutants counting as Ignored out of the denominator,
literal-text tests fitting `test-standards.md`, the narrowed run fitting the rules on mutation runs, the line sizes.

## Review (round 2, 2026-12-05)

A second fresh reviewer, on the revised plan. Accepted: a `disable` block also covers the wrapping table's own node
and nested arrows, which would have ignored two killed mutants (`adminCopy.js` the table's `{}`, `ladder.js` line 13's
inner arrow), so S0 places the comments to keep them counted; the margin in decision 5 rests on the disables, not
the kills (now said). Checked and right: every number (253 and its split, 14,803, 14,063, 653, the group totals), the
directive mechanics, no unkillable survivor hidden in an import-time callback, no other killable mutant caught.
