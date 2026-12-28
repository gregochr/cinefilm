# Development and testing

How to run CineFilm locally, what the test suites are, and the rules for changing the database. The plan for the
CI, test and deploy series is `ci-test-deploy-plan.md`; later phases extend this file.

## Local PostgreSQL (dev profile)

Dev and production run on PostgreSQL 17. The dev Mac uses Homebrew, not Docker:

```bash
brew install postgresql@17 && brew services start postgresql@17
scripts/dev-db.sh        # idempotent: creates role `cinefilm` (password `cinefilm`) and database `cinefilm`
cd backend && ./mvnw spring-boot:run -Dspring-boot.run.profiles=dev
curl -i localhost:8080/api/session
```

`postgresql@17` is keg-only, so put it on the PATH once: `export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`.
Without the helper script: `createuser cinefilm -P` then `createdb -O cinefilm cinefilm`.

Configuration comes from the environment, never from committed files:

| Variable | Dev default | Prod |
|---|---|---|
| `CINEFILM_DB_URL` | `jdbc:postgresql://localhost:5432/cinefilm` | required |
| `CINEFILM_DB_USER` | `cinefilm` | required |
| `CINEFILM_DB_PASSWORD` | `cinefilm` | required |
| `CINEFILM_LIBRARY_ROOT` | `/media` | the films folder (read-only mount); media paths are stored relative to it |
| `CINEFILM_CACHE_DIR` | `$TMPDIR/cinefilm-cache` | `/app/cache` by default (the deploy mounts the writable cache there; checked by `scripts/test/config-agreement.test.sh`); generated WebVTT subtitles live here |
| `TMDB_READ_TOKEN` | empty (TMDB off) | the owner's TMDB Read Access Token (sent as a Bearer header, never logged) |
| `OMDB_API_KEY` | empty (ratings off) | the owner's OMDb API key (IMDb and Rotten Tomatoes ratings; sent as a query parameter, so the URL is never logged) |
| `OPENSUBTITLES_API_KEY` | empty (subtitle search off) | the owner's OpenSubtitles API key (sent in the `Api-Key` header, never in a URL or log) |
| `OPENSUBTITLES_USERNAME`, `OPENSUBTITLES_PASSWORD` | empty (downloads off) | the OpenSubtitles account's login; with the key they switch on downloads (the check of the owner's forced `.srt` files). Never logged, never in an error message |

The prod profile has no fallbacks for the database values, so a missing one fails start-up. The library values have
defaults; `ffprobe` and `ffmpeg` must be on the PATH (`brew install ffmpeg` on a Mac) for a real scan. The dev profile applies every Flyway migration
to the real database and seeds the sample library when the database has no films. To start over:
`dropdb cinefilm && scripts/dev-db.sh`.

## Test suites

- **Fast suite (default).** Unit and MockMvc tests on in-memory H2 with `MODE=PostgreSQL` and Flyway on. H2 is
  `test` scope only: it is not on the dev or prod classpath. Rule: migrations are written for PostgreSQL and never
  contorted for H2. The day one cannot run on H2, switch the test profile to `ddl-auto=create-drop` with Flyway off;
  Testcontainers then remains the only migration proof (it already is the authoritative one).
- **Integration suite** (`gregochr.cinefilm.integration`, classes extending `IntegrationTestBase`). A Testcontainers
  `postgres:17-alpine`, Flyway migrations on an empty database, Hibernate `ddl-auto=validate`. Covers the migrations,
  the library queries on the dev seed, playback state persistence and the library scan's V2 columns, queries and
  bulk edition move.
- **Library scan tests.** ffprobe parsing runs on recorded-shape JSON in `src/test/resources/ffprobe`; the TMDB client
  and matcher run on responses recorded from the live API in `src/test/resources/tmdb` (`TmdbFixtures` serves them;
  an unrecorded search answers with no results). To record more, call the API once with the token from your
  environment, keep the JSON, and never write the token down. `RealToolsTest` runs the real `ffprobe`/`ffmpeg` and
  skips itself when they are not on the PATH (CI installs ffmpeg). Tests that scan use the shared
  `${java.io.tmpdir}/cinefilm-test-library` folder (`cinefilm.library.root` in the test profile) and clean it.

**No Docker on the dev Mac**, so Testcontainers cannot run locally. The local gate excludes the package:

```bash
cd backend && ./mvnw clean verify --batch-mode --no-transfer-progress -Dtest='!**/integration/**' -DfailIfNoSpecifiedTests=false
```

CI's backend job (`ubuntu-latest`, Docker available) runs plain `./mvnw clean verify`, which includes the
integration classes, and prints their test counts so "0 tests ran" cannot pass as green. Migrations are therefore
proven before merge only by CI, plus a local `dev`-profile run on Homebrew Postgres.

Name integration classes `*IntegrationTest` and keep them under `integration/`: the exclusion is by package. Always
extend `IntegrationTestBase`; its Javadoc explains why `@DirtiesContext(AFTER_CLASS)` must stay.

## Migration policy: expand, then contract

Migrations in `backend/src/main/resources/db/migration` are **append-only** from the PostgreSQL switch onwards
(`V1__schema.sql` was edited in place once, because nothing was deployed). Never edit an applied migration; add a new
`V<n>__<what>.sql`.

Every migration must be **expand-only** in the release that introduces it:

- add columns nullable or with a default, add tables and indexes;
- do not drop, rename or tighten (NOT NULL, narrower type) anything the previous release still uses.

A **new value of a stored enum** (`@Enumerated(STRING)`) is a schema change too: the previous image cannot read a row that
holds it (the load fails, and with it every screen that lists films). Say so in the PR, and give the rollback step in
`operations.md` ("Roll back") before the release that introduces it.

Contract (drop the old column, add the constraint) in a **later** release, once no running image reads the old shape.

Why: the automatic rollback planned for deployment restores the previous *image*, never the database. The previous
image must therefore start and work against the new schema.

## The build ladder (backend)

`./mvnw clean verify` runs Checkstyle (validate), compile, tests with JaCoCo, the JaCoCo per-class and bundle check,
then SpotBugs with FindSecBugs. Climb the ladder from cheap to expensive and stop at the first red rung:

```bash
cd backend
./mvnw compile -q                                    # signatures and imports, seconds
./mvnw test -Dtest=PlaybackServiceTest -q            # one class: the inner loop
./mvnw checkstyle:check@validate                     # Javadoc, indentation, line length, ~10 s
./mvnw clean verify --batch-mode --no-transfer-progress -Dtest='!**/integration/**' -DfailIfNoSpecifiedTests=false
```

The last line is the local gate and the only one that proves a change; the earlier rungs are for speed. Do not skip
Checkstyle or SpotBugs (`-Dcheckstyle.skip`, `-Dspotbugs.skip`) in anything you report as done.

**Vitest workers (frontend).** Locally Vitest uses half the cores (`maxWorkers: '50%'` in `frontend/vite.config.js`),
because several sessions often run gates at once and an oversubscribed machine makes screen tests hit their 5 s
timeout. CI keeps Vitest's default. `VITEST_MAX_WORKERS=<number>` (for example `2`, or `8` for every logical core) overrides it; Vitest parses it as an
integer, so a percentage string is not understood there. Do not raise
`testTimeout` to cope with load.

**Gate on exit codes, never on a grep of output.** `$?` after a pipeline is the status of the last command in it
(usually `grep`, which is almost always 0), and with `-q` Checkstyle's violation lines are not printed at all, so a
grep for `ERROR` finds nothing and looks clean. Run Maven by itself, read its exit status as its own statement, and
only then look at the output: redirect to a file, `echo "exit=$?"`, then read the file.

## What the backend gates enforce

| Gate | Rule | Where |
|---|---|---|
| Checkstyle (validate) | Javadoc on every public type, method and constructor in `src/main` (tests exempt; bean getters/setters and `@Override` exempt); 4-space indentation; 120 columns; no unused imports | `backend/config/checkstyle/` |
| JaCoCo per class | **95% line and 90% branch for every class**, measured on the unit and MockMvc suite | `backend/pom.xml`, `check` execution |
| JaCoCo bundle | a floor at the measured total (figures in `test-standards.md`) | same |
| SpotBugs + FindSecBugs | effort Max, threshold High; any finding fails the build. Suppressions only in `backend/spotbugs-exclude.xml`, each with a reason | `backend/pom.xml`, `spotbugs-check` |

**How to read JaCoCo.** After a run open `backend/target/site/jacoco/index.html` (class table; sort by Missed
Instructions) or `backend/target/site/jacoco/jacoco.csv`. A failure reads `Rule violated for class
gregochr.cinefilm.x.Y: lines covered ratio is 0.85, but expected minimum is 0.95`: open that class's page, red lines
are missed lines and yellow lines are a branch not taken. Fix it with a test of the behaviour on that line, not by
lowering the number. The integration package does not run locally, so the figures here are the **minimum** CI sees:
the integration tests only add coverage.

**Ratchet rule.** Floors only go up. When coverage rises, raise the bundle floor in the same PR; never lower a
floor, never add an exclusion and never add a per-class override to fit a change. A per-class override exists only
for a line that truly cannot run (for example the `NoSuchAlgorithmException` branch after a SHA-256 lookup), is
written as its own `<rule>` at the measured figure and carries an XML comment naming the line and the reason.
Anything else gets a test. Lowering anything needs the owner.

**Time.** Production code reads the time only through the injected `java.time.Clock` (`ClockConfig`; zone from
`cinefilm.time-zone`, `Europe/London`). Tests run on `TestData.CLOCK`; see `test-standards.md`.

**Actuator.** Only `/actuator/health` and `/actuator/info` are exposed, and `/actuator/health` answers a signed-out caller. `/actuator/info` answers only a request that carries
`X-CineFilm-Trusted` (or, in `dev`, a bare loopback request: the dev exception); any other request is refused.
`/actuator/health/container` (database and ping, status only) is the probe for the Docker healthcheck and the deploy
smoke. `/actuator/info` carries `git.commit.id.full` from `git.properties`, written at build time by
`git-commit-id-maven-plugin` (the build never fails for lack of a `.git` directory, but the info is then empty).

## Mutation-checking a test without destroying work

Break the production code on purpose to prove a test can fail. Never restore with `git checkout --`,
`git restore` or `git stash`: they revert to HEAD and silently delete any uncommitted change in the file, usually the
very change under test. Back the file up with `cp` and restore with `cp`, or commit first, or mutate in a separate
worktree, and confirm with `git diff` that the file is exactly as you started.

## Mutation testing

Coverage says a line ran; mutation testing says a test would notice if it were wrong. Two weekly workflows mutate the
code and report how many mutants the tests kill. Neither is a PR gate. Each has a score floor and a red run opens a
`ci-failure` issue (`ci-failure-issue.yml`).

| | Backend (PIT) | Frontend (Stryker) |
|---|---|---|
| Workflow | `pitest.yml`, Mondays 06:30 UTC | `stryker.yml`, Wednesdays 03:30 UTC |
| Mutated | `gregochr.cinefilm.*` minus `config.*`, `seed.*`, `*Dtos*`, `*Controller`, `CineFilmApplication` | `src/player/*.js`, `src/api/*.js` (not `fixtureServer.js` or `fixtureSearchIndex.js`), `src/state/*.js`, `src/components/placeholder.js`, `src/components/useSlashFocus.js` |
| Tests that kill | Unit, MockMvc/`@WebMvcTest` and `ApiTestBase` (H2) tests; the Testcontainers `integration` package is excluded (same locally and in CI so scores compare) | The Vitest tests related to each mutated file (per-test coverage; the runner narrows the dry run with `related`), `pool: 'forks'`; each shard's dry run runs only the tests related to its files |
| Floor | `mutationThreshold` 98 in `backend/pom.xml` (98.19%, 1196 of 1218, after the Plex import) | `STRYKER_BREAK` 95 in `stryker.yml`'s `score` job (read by `scripts/stryker/score.mjs`; `thresholds.break` applies only when it is set for a local run) |
| First measured (2026-11-08) | 96.25% (282 of 293 mutants killed) | 92.22% (498 of 540) |
| After the first new tests | 97.95% (287 of 293) | 95.56% (516 of 540) |
| Runtime | about 5 minutes on a laptop and on the runner | about 15,000 mutants: hours on a laptop in one process (the 10 minutes and 28 minutes of 2026-11-08 were 540 mutants); on the runner 16 shards of about 45 minutes each, plus install and a dry run |
| First runner run (2026-11-08) | 97.95%, same as local | 96.30% (4 mutants time out on the runner and count as killed, so the score varies a little with load; the floor has room) |
| Report artifact | `pitest-report` (`pit-reports/`) | `stryker-report-<shard>` (`stryker-incremental.json`, the shard's report, `mutation.html`, and `complete` when the shard finished) and `stryker-summary` (`stryker-summary.json`: every mutant with status, location, mutator and duration, no test ids) |

Run them locally (neither needs Docker):

```bash
cd backend && ./mvnw test-compile org.pitest:pitest-maven:mutationCoverage    # report: backend/target/pit-reports/index.html
cd frontend && npm run test:mutation                                          # everything in one process: hours; report: frontend/reports/mutation/mutation.html
cd frontend && npx stryker run --mutate "$(node ../scripts/stryker/shard.mjs 3 16)"   # one of the weekly run's 16 shards
```

Rules:

- **Floors only ratchet up.** A floor is the measured score rounded down. When a run scores a whole point higher,
  raise the floor in the same PR; never lower one without the owner's say-so. A new class or file should arrive with
  tests that kill its mutants, not with a lower floor.
- **Never switch Stryker to `inPlace`** (it would mutate your working tree and a killed run leaves it mutated). The
  default sandbox copies `frontend/` into `frontend/.stryker-tmp/sandbox-*` and mutates the copy. Interrupt a run
  with SIGINT (Ctrl-C), not SIGKILL, so it cleans up. `frontend/reports/` and `.stryker-tmp/` are git-ignored.
- **The whole suite has to pass from that copy**, or the dry run fails before any mutant is tested. The copy holds
  only `frontend/`, so a relative import that climbs out of it, or a path built on `process.cwd()`, leads nowhere
  there. The two tests that read a table the backend suite reads too
  (`backend/src/test/resources/shared/edition-validation-cases.json`, `docs/design/search/vectors.json`) load it
  with `readRepoJson('<path from the repo root>')` from `frontend/src/test/repoFile.js`, which walks up from the
  copy to the repository; that is also why `tempDirName` stays inside the repo. ESLint fails a test that names a
  `../…/backend/` or `../…/docs/` path. No PR check runs Stryker: after adding a test that reads a file outside
  `frontend/`, run `npx stryker run --dryRunOnly` (a few minutes, no mutants).
- **A wall-clock budget in a test widens under Stryker.** Its instrumentation makes hot loops many times slower (the
  search speed tests in `search.test.js`: the fuzzy query takes 2 ms plain, 57 ms instrumented on its own and over a
  second in the full dry run, against a 30 ms bound), and the dry run fails on any failing test, Vitest's 5 s per-test
  timeout included. Stryker sets `STRYKER_MUTATOR_WORKER` in the processes that run the tests, so such a test reads
  `process.env.STRYKER_MUTATOR_WORKER`, widens its bound there and measures once instead of five times
  (`search.test.js`: 30 ms to 10 s, which only catches a search that has become orders of magnitude slower); `npm test`
  and CI keep the real budget. Check with `npm run test:mutation -- --dryRunOnly`.
- **Stryker runs the suite with `vitest.stryker.config.js`**, `vite.config.js` plus a 30 s test and hook timeout and a
  15 s testing-library `asyncUtilTimeout` (`src/test/strykerSetup.js`), because a different slow test missed its
  5 s limit under instrumentation each week. The normal suite and CI keep the shorter limits. A test must not import
  from outside `frontend/`: ESLint fails three or more `../` and any `../` to `backend/`, `docs/` or `scripts/` in a test (the curve step's reader is `src/player/curveStep.js` for that reason).
- **The dry run has a limit of its own**: `dryRunTimeoutMinutes` is 15 in `stryker.config.mjs` (Stryker's default is 5). The
  initial test run took 1 minute 27 seconds for 938 tests on the runner on 2026-11-10 and takes 3.5 to 5 minutes for
  1,500 on a loaded laptop; "Initial test run timed out" means the machine is too busy or the suite has outgrown it.
- **The weekly run is 16 shards and carries no state between runs.** `scripts/stryker/shard.mjs <shard> <count>`
  expands the `mutate` list of `stryker.config.mjs` and deals the files by size (largest first, to the shard with the
  fewest bytes); `scripts/stryker/score.mjs` adds the shards' reports up. Stryker's incremental file is written only at
  the end of a run or on SIGINT, so each shard runs under `timeout -s INT` (150 minutes; the dispatch input
  `timeout-minutes` changes it) and `incremental: true` stays so that the stop leaves the mutants tested so far. A
  shard that did not finish has no `complete` marker: the score job names it and fails. Incremental files cannot be
  merged across shards (test ids are numbered per report). Locally `reports/stryker-incremental.json` is reused as
  before; force a full local run with `--force`. Only plain globs and `!` entries belong in `mutate`: the shard script
  expands them with `fs.globSync`, which must agree with Stryker's own matcher.
- **`@stryker-mutator/core` and `vitest-runner` are pinned to the same exact version**; Dependabot bumps them as one
  `stryker` group.
- **PIT's mutators are the defaults; Stryker excludes `StringLiteral` and ignores static mutants** (module-level
  tables re-run every covering test and string literals are mostly labels).
- If PIT approaches 20 minutes, first exclude `*ApiTest` and rely on the service unit tests, then shard by package as
  goldenhour's `pitest.yml` does.

### Known survivors (2026-11-08), not worth a test

- `WatchedRule.isWatched`, `threshold >= 0` to `> 0`: equivalent, the threshold is never 0 (a marker is positive and
  the 92% fallback of a positive runtime is at least 1).
- `SecurityConfig` and `CsrfHeaderFilter` `setCharacterEncoding(UTF-8)`: JSON responses carry UTF-8 anyway in the
  mock layer; the visible header is unchanged.
- `SecurityConfig.securityFilterChain` and `unauthorizedJson` null returns: PIT credits them to tests that never
  exercise the returned object; the security rules themselves (401, 403, route drift) are pinned by
  `RouteSecurityDriftTest`, `CsrfHeaderFilterTest` and the controller tests.
- `BrowseRules.matchesSearch`, `q == null` conditional (line 72): not understood yet; the null-query path is tested
  (`BrowseRulesTest.searchMatchesTitleActorAndDirectorCaseInsensitively`). Look at it when the floor next moves.
- Frontend: React effect dependency arrays (`[]` to `["Stryker was here"]`) and `n + 1` to `n - 1` in tick counters
  are equivalent behaviour, and the `autohide`/`exitReport`/`usePlayback` ref-update effects are covered only through
  the rendered player. Killing those needs timing tests that pin implementation, not behaviour.

## Layout checks

jsdom has no layout, so `frontend/e2e/` runs the app in Chromium (Playwright, pinned) and measures it
(`iphone-duo-plan.md` decision 12). They compare no screenshots.

```bash
cd frontend
npm run test:layout                            # builds a fixtures bundle into dist-e2e/ and serves it; no backend
npx playwright test insets -g "closed 382"     # one file, one size
```

The first time on a machine without a browser: `npx playwright install chromium`. A browser at `/opt/pw-browsers/chromium`,
or in `PLAYWRIGHT_CHROMIUM_PATH`, is used instead. `LAYOUT_PORT` moves the server from 4179.

Sizes and pages are tables in `e2e/helpers.js`: the Duo's five poses, 390 × 844, 1440 × 900, and for overflow the tier
edges 441, 760, 761 and 1199. What is measured:

| File | Measures |
|---|---|
| `overflow.spec.js` | the document does not scroll sideways, and no text or control is cut off by a side of the window (`.app` clips, so the scroll width alone would not see it), and only the boxes named in `e2e/helpers.js` (`SCROLLERS`) scroll sideways |
| `insets.spec.js` | with a faked 60px right, 60px left or 24px left safe-area inset, no control is under it, and no text or sideways row's far end is within it or the 8px past it (the player's full-window tap surface and what a row can scroll into view are let through) |
| `back.spec.js` | the back button is in the same place on the film, person and player |
| `resize.spec.js` | across 382 → 669 → 951 → 382: the scroll position, an open dialog with what was typed, still fitting the window, the same `<video>` element |
| `open.spec.js` | the open Duo, and the closed one on its side: Resume and the next row on the first screen, an even number of posters across, Admin's tabs, the hero's sizes, and what a turn of the phone does to focus and scroll |
| `film.spec.js` | the film page at Medium: two equal columns with level tops, the loading picture in place, long names, and that a tall aside on a desktop does not stretch the play block |
| `laptop.spec.js` | with a real emulated fold (`fold` in `e2e/helpers.js`), 0 and 24px wide: the video is the top half with nothing over it, the controls and cards are below the fold, and folding and opening keeps the same `<video>` and its time |
| `closed.spec.js` | the closed screen (376 to 440 wide, up to 620 tall): the 56px header, the strip with the words under it, Resume and the next row above the tab bar, equal buttons, two edition tiles and cast columns, loading shapes where the page's will be, long names, the player's quality line inside the bar and its card under it; and that a 375px phone keeps the ordinary layout on both sides of 620px |
| `book.spec.js` | the open Duo folded like a book, with a real emulated fold: the film page, Library, Home, Admin and the header lie in two halves with nothing to read or press within 16px of the fold, and folding and opening keeps what was typed |
| `bookSheets.spec.js` | the same pose: dialogs, the search sheet, a card's sheet or popover, toasts and the sign-in card keep to one half; the dialogs stand there as on a phone 390 wide; folding and opening keeps a dialog, its focus and words; where focus goes when the sheet's opener is gone |

Nothing outside the app is fetched (artwork is its placeholder), `/api` requests are refused and the date is fixed. No
skips and no sleeps (lint). A check that fails has found something: fix the layout, or take it to the planner.

## UI work: review cadence

Adapted from goldenhour. Every code commit that touches the UI is built, tested, adversarially reviewed against the
working tree, fixed and re-verified before it is committed, in that order. A green suite, clean lint and a good
build all pass over real defects (a token that silently resolves to nothing, an escape hatch that vanishes when a
fetch fails), so review after green is where the defects are.

- **Reviewers are read-only.** A reviewer that mutates source to probe a test, then tidies with `git checkout --`,
  deletes unstaged work it never knew about. Tell review agents to read only; anything that must mutate runs in its
  own worktree.
- **Verify in the browser, do not assert.** Run the backend with the `dev` profile against Homebrew Postgres (it
  seeds the sample library) and the frontend with `npm run dev`, sign in with the dev password and look at the
  screen. State which claims were seen and which were only tested; where the browser cannot reach (a state the seed
  does not produce), say so.
- **Report what was not examined** as plainly as what was.

## Poor-network check (by hand)

A train is not reproducible, so a change to playback is checked on a deliberately bad link before it is released
(`network-resilience-review.md`, item 13). In Chrome, add three custom profiles under DevTools, Network, throttling:

| Profile | Download | Upload | Latency |
|---|---|---|---|
| Train, bad | 300 kbit/s | 150 kbit/s | 150 ms |
| Train, typical | 500 kbit/s | 250 kbit/s | 150 ms |
| Train, good | 800 kbit/s | 400 kbit/s | 150 ms |

On each profile, with a film on Auto:

1. Play from the start, and again from a resume point. Note the time to the first frame.
2. Watch two minutes, then seek forward ten minutes. Note every stall.
3. Switch the throttle to Offline for 30 seconds and back, then for 3 minutes and back. The browser knows it is
   offline, so hls.js waits quietly: the film plays on from its buffer with no notice (BUFFERING only if the buffer
   runs dry) and, back online, carries on by itself from the same place, without a reload and without falling back
   to the original file.
4. The same with the stream unreachable while the browser believes it is online, as on a train's Wi-Fi with no
   uplink: DevTools, Network request blocking, a pattern for `/api/sessions/` (it blocks the playlists and segments,
   not the session), for 30 seconds and for 3 minutes. After 30 seconds there is no notice: hls.js's own retries
   take about 47 seconds to run out, and the film plays on from its buffer. After 3 minutes "Reconnecting…" shows
   once the retries are spent and clears by itself once unblocked; playback carries on from the same place, without
   falling back.
5. Open Admin, Playback health: the viewing is there, and its start-up time, stalls and reconnects match what you
   saw (`playback-health-plan.md`).

Once per release, with no throttling: let a film bank its buffer, pause it for more than ten minutes (or close the
lid for longer) and play. It must carry on at once from its buffer under the same session id (DevTools: no new
`POST …/sessions`, no new `master.m3u8`), with no "Reconnecting…", and Playback health must show no recovery and no
reload for that viewing (`long-pause-plan.md`).

Once per change to how a session starts (`poor-link-plan.md`):

6. Set Offline, then open a film: "Reconnecting…", never the original file; back online, the film starts within a
   second or two.
7. On "Train, bad" from a cold start: Auto starts on the lowest rung, and DevTools Network shows each segment as one
   request that completes however long it takes (no restart every 20 s, and none every 5 s while "Reconnecting…"
   shows).
8. Play a second film within 10 minutes of the first: it starts without the 1.5 s probe (no `Range` request to
   `/stream`).
9. With Disable cache ticked (cached files keep their old headers): a rung's `index.m3u8`, the JavaScript and the
   stylesheet come back with `content-encoding: gzip` (the master playlist is too small to compress).
10. Block `hls-*.js` alone (request blocking, Disable cache ticked) and open a film: the server still answers, so
    after one more try the film plays the original file, as before, and Admin shows a fall back. A second blocked
    request for the chunk shows that the browser fetches a failed chunk again; none means it remembers the failure,
    as Safari does.
11. Sign out in another tab, then open a film: the sign-in card, with no "Reconnecting…" and no fall back; sign in
    and it streams.
12. On the host, restart the app (`docker restart cinefilm`) just as a film is opened: "Reconnecting…" while the
    proxy answers 502, then the sign-in card (a restart forgets sign-ins), then it streams.

Once per change to the ladder or the buffer (`train-link-plan.md`):

13. Choose Quality, 352p on a film: it plays, and the picture is one you would sit through a bad spell with. While
    a film plays on Auto, Admin, Transcoding shows the encoder's speed: it now makes one more rung, and must stay
    well above 1×.
14. On "Train, typical" Auto plays at 352p without stalling. On "Train, bad" from a cold start some stalling is
    expected: 300 kbit/s is under the 340 or so the floor needs on the wire, and only a banked buffer covers that.
15. With no throttling, choose Quality, 360p and let the film play for five minutes: the scrubber's buffered bar
    reaches about eight minutes ahead of the playhead and stays there, and the console shows no hls.js warning
    about reducing the buffer length. Afterwards Admin, Playback health, Full record: the sixth figure of the
    minute rows climbs to about 480. Then switch to "Train, bad": the film plays on from the buffer for minutes.
16. On Auto with no throttling, wait until about eight minutes are buffered, then switch to "Train, bad". Auto
    steps down to 360p and stays there, not 352p, while the buffered bar shrinks; once under four minutes are
    buffered it goes to 352p. In the Full record the seventh figure of the minute rows (the rung being fetched) is 5
    (360p) while the sixth is above 240, and 7 (352p) after.
17. With Auto fetching 360p or above, block the 360p segment address in DevTools (Network, Block request URL)
    for one fragment and unblock it. Auto drops to 352p; with no further trouble it is fetching 360p again within
    about a minute and a half, and the Full record's seventh figure shows it.

- DevTools throttles the page's own requests (the hls.js segments included) and only while DevTools is open. It
  does not reach Safari: use Network Link Conditioner there (macOS: Additional Tools for Xcode; iPhone: Settings,
  Developer).
- The added latency makes the player take home for somewhere else, so it may ask "Where are you watching?" (handover
  decision 18). Answer **Hotel or away** or **Not now**. A wrong answer is undone in Admin, Playback health, "Remembered
  networks on this device", **Forget**.
- The question card can be seen without a backend: `VITE_FIXTURES=1 npm run dev` gives the player a latency of
  48 ms and the operator "Example Rail Wi-Fi", so the card shows on any film until it is answered; **Forget** in
  Admin brings it back.

## Train look-ahead: what to look at by hand

The look-ahead (`train-lookahead-plan.md`, PR 3c) asks the train's feed, which resolves only on a train, so on the
Mac no answer ever comes back, and no stand-in answer ships in the site on purpose (the replay rig's stand-in is
PR 4a). What can be seen by hand is when it asks and what it never asks. Dev server, Chrome, a film on Auto, the
Network panel open (filter `link-map`), and the Elements panel to watch for the `train-feed-frame` iframe:

1. **At home** (no throttle: latency under 20 ms): no `train-feed-frame` appears, and no `link-map` request.
2. **Away**: switch the throttle to a custom profile with 150 ms latency, reload the film (on Auto, so hls.js
   runs: with the film direct-playing, or on Safari's native player, nothing is asked, as there is no engine to
   hand an input to). Once the latency measurement ends (a second or so), one `train-feed-frame` appears, then goes
   (the answer is null, off the train). No `link-map` request, ever: the map is asked for only after a feed answer
   that parses. Away from a train, a `train-feed-frame` appears every 30 s for 10 minutes from the first ask after
   playback starts or the network changes, then stops. (On a train, after the first parsed fix, the asks go on
   every 30 s whatever an answer is; the tests cover that.)
3. **A network change**: set Offline, then the 150 ms profile again: a frame
   at once, then every 30 s for a fresh 10 minutes, never two at once.
   An Admin Stop or a switch to direct play ends the asking until an engine is back.
4. Leave the player (Back): no frame is left in the page and no timer keeps asking.

The whole path with an answer (feed, map, match, input to the engine, a rebuilt engine given it at once) is covered
by `useLookahead.test.jsx` and `useStream.lookahead.test.js`, with made-up coordinates; the first full look is
PR 4's replay rig. Nothing about the position goes to the console, the health record or any request.

## The floor-speed kit (owner-run, by hand)

The speed proof for the 352-line floor (`floor-rung-plan.md` section 3, with its gate). Four steps on two machines
(the Mac has no Docker; files move by `scp`, as in `operations.md`'s auto-check kit). **Every file the kit reads or
writes holds film paths, so it all lives outside the worktree and the repository**, in `~/floor-speed/` on both
machines: `in/` (the CSVs), `out/` (the printer's files and, on the server, `out/times/`), and `times/` back on the Mac.

**Before you start.** Pick single-file films only: at least three whole 1080p 8-bit H.264 films (one grainy with lots
of motion, one dark, one ordinary) and one 10-bit or HEVC file for the software-decode path. Nothing else may encode
while the kit runs (no film playing; the credits and keyframe jobs idle): `run.sh` refuses to start a run while
`docker top cinefilm` shows an ffmpeg or ffprobe, and while `~/cinefilm-data` has under 10 GB free, and a foreign one
that appears during a run marks that run tainted. The kit needs the release that holds PR 2a (the floor-encoder
switch); it changes nothing in the library or the database.

1. **Server: export one CSV per film** (the film's edition id in place of `101`, `202`, `303`; F1, F2 and so on name the
   films in the table, with no titles). `\copy` takes the rest of its line as its argument, so the query is one long
   line; the columns are the printer's header, `path,cuts,duration_ms,fps,height,codec,pixel_format`, and `codec` is
   the stored display name (`H.264`). An edition with more than one file gives a CSV with only a header: check each is
   two lines.

   ```bash
   mkdir -p ~/floor-speed/in && i=0
   for edition in 101 202 303; do
     i=$((i + 1))
     docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 -q <<SQL > ~/floor-speed/in/F$i.csv
   \copy (SELECT m.path, k.cuts, m.duration_ms, k.fps, m.height, m.video_codec AS codec, m.pixel_format FROM media_file m JOIN media_keyframes k ON k.media_file_id = m.id WHERE m.edition_id = ${edition} AND m.kind = 'ORIGINAL' AND m.presence = 'PRESENT' AND (SELECT count(*) FROM media_file o WHERE o.edition_id = m.edition_id AND o.kind = 'ORIGINAL' AND o.presence = 'PRESENT') = 1) TO STDOUT WITH (FORMAT csv, HEADER)
   SQL
   done
   wc -l ~/floor-speed/in/*.csv
   ```

   Then on the Mac: `mkdir -p ~/floor-speed && scp -r <server>:floor-speed/in ~/floor-speed/`.
2. **Mac: print the commands.** From the real command builder, one run per variant and film (today, C, E; seeks at
   10, 25, 50, 75 and 90 percent for today and C; one SOFTWARE-mode run). Spell the home directory out (Maven does not
   expand `~`):

   ```bash
   cd backend && ./mvnw test -Dtest=FloorSpeedPrintTest -Dfloorspeed.in=/Users/me/floor-speed/in -Dfloorspeed.out=/Users/me/floor-speed/out
   ```

   It writes `plans.json`, `runs.txt` and `args/` (one NUL-separated command and one `.info` per run) into `out/`.
3. **Server: run.** Copy `out/` and `scripts/floor-speed/run.sh` over, and run it from a session that survives a dropped
   connection (`tmux` or `screen`; or `nohup bash ... > run.log 2>&1 &`). It takes several hours: a whole-film run lasts
   about a quarter to half of the film's length.

   ```bash
   # on the Mac:
   scp -r ~/floor-speed/out <server>:floor-speed/ && scp scripts/floor-speed/run.sh <server>:floor-speed/
   # on the server:
   cd ~/floor-speed/out && bash ../run.sh plans.json
   ```

   `bash ../run.sh plans.json RUN...` runs only the named runs (do this for a tainted or interrupted one). Ctrl-C stops
   the run that is going and removes its folder, even if the run was already stopping; further Ctrl-Cs are ignored until
   it exits (if its ffmpeg will not die even after `kill -9`, the folder is left and the script says so). It writes only inside the container's `/app/cache/floor-speed/` (and
   removes it again: a whole film never sits on the disk), and `out/times/<run>/` on the host. After a crash, a leftover
   folder is removed with `docker exec cinefilm rm -rf /app/cache/floor-speed`. If docker itself hangs, `kill -9` the script.
4. **Mac: read.** `rm -rf ~/floor-speed/times && scp -r <server>:floor-speed/out/times ~/floor-speed/` (the `rm` first: `scp` never deletes, so a run made again would keep its old `tainted` file), then
   `node scripts/floor-speed/read.mjs ~/floor-speed/out/plans.json ~/floor-speed/times`. It prints each run's mean and
   slowest 120 s window, each seek's first segment, and the verdict of the gate (exit 0 pass, 1 fail, 3 not decidable,
   because a run is tainted, missing or incomplete: do those runs again by name and copy `times/` over again the same way, `rm` first).

`scripts/test/floor-speed.test.sh` runs `run.sh` under the Mac's bash 3.2 against a stubbed `docker`, `df` and clock,
and reads its `times/` with `read.mjs`; `scripts/test/floor-speed-read.test.sh` covers the reader.

## The line-check kit (owner-run)

The proof of `forced-line-check-plan.md`: does each line of a forced download sound like English? Owner-run on the
server, read-only (nothing in the library or the database changes), outside the repository: everything it reads or
writes is in `~/line-check/` (`models/`, `in/`, `out/`), because it holds film paths and subtitle text. It runs
`scripts/linecheck/line_check.py` in the `cinefilm` container's speech-map venv at `nice -n 19`, on the pinned
`Systran/faster-whisper-small` (revision `536b0662`, each file's SHA-256 checked), which `run.sh` fetches the first
time. Needs the release that holds the speech-map venv (it does today).

Nothing may encode while it runs: `run.sh` refuses to start while `docker top cinefilm` shows an ffmpeg, waits between
files while one runs, and marks a file `"tainted": true` if one appeared during it. The app's own speech-map and drift
jobs keep running; the contention is accepted.

The server has no checkout. From the Mac, in the repository on the merged `main`, copy the two scripts beside
where the kit keeps its files (`run.sh` finds `line_check.py` beside itself, and the container already holds
`/app/speechmap/speech_map.py`, whose `choose_stream` the checker imports; `run.sh` stops if either is missing):

```bash
ssh <server> mkdir -p line-check && scp scripts/linecheck/run.sh scripts/linecheck/line_check.py <server>:line-check/
```

Then on the server, in `tmux`:

```bash
bash ~/line-check/run.sh kcheck             # K-check (a) and (b): both must say PASS before anything else
bash ~/line-check/run.sh 213 136            # G0: Peter Pan and Robin Hood, timed one at a time
```

**After G0, stop here and send the summary.** If either scores under 0.4, run nothing more. Otherwise:

```bash
bash ~/line-check/run.sh 144 160 187 210 202 80 94 83 155 220 141 123 203 183 169 216 42 140 177   # the labelled list
bash ~/line-check/run.sh all                # every present forced download of a single-file edition
bash ~/line-check/run.sh summary            # id, eligible, heard, score, refused, errors, tainted, wall seconds
```

A path is the library root's `/media` plus the file's stored path. Ids are subtitle sidecar ids. `run.sh ID...` runs
only those ids; an id that is not a present single-file forced download is skipped with a line saying so. A clip that
cannot be decoded or heard is recorded on its line as an `error` and counted in `errors`; it is left out of the
eligible lines. A file whose eligible clips all failed is not recorded (the run says FAILED and its stderr is in
`out/log/ID.json.err`). A file with `errors > 0` is unscored until the planner has read its errors, so send those lines
too.

**Stop and resume.** `Ctrl-C` stops the file in progress (it also ends the python inside the container) and nothing is
recorded for it. Run the same command again: a finished id is in `~/line-check/out/results.jsonl` and is skipped. A file
that failed leaves its stderr in `~/line-check/out/log/ID.json.err`. K-check (b) writes `out/kcheck-b.json`, never
`results.jsonl`, and runs afresh every time. **After any change to the kit (a new `line_check.py`), move
`results.jsonl` aside before running again**, or finished ids keep results made by the old code.

**Do not release or redeploy during the run.** If the container is recreated anyway, start `run.sh` again: it stages
the scripts and the model into `/app/cache/line-check/` every time (the model only when its size differs). That folder is on the host's cache
volume (the app user can write it, as with the floor-speed kit's) and the kit leaves it after a run, about 480 MB:
remove it when the proof is over with `docker exec cinefilm rm -rf /app/cache/line-check`.

**Paste back:** after `kcheck`, its output (the two PASS or FAIL lines and the ten stretches); after `213 136`, the
`summary` and the wall seconds; at the end, `~/line-check/out/results.jsonl` (the per-line detail is in it; it holds
subtitle text but no film paths) and the `summary`.

## The forced-check bench (owner-run)

Proof step 0 of `forced-baseline-plan.md`: what one film costs the planned checker, and whether the library fits.
Owner-run on the server, read-only (nothing in the library or the database changes), and everything it reads or writes
is in `~/forced-check/` (`models/`, `deps/`, `in/`, `out/`, `code/`), because it holds film paths and subtitle text. It
needs **11 G free** on `/` and refuses to start with less, saying what it found.

It reads Shrek's path, every present forced file's cues, each film's candidate count and the film count with read-only
`psql`; maps Shrek's whole soundtrack (step A: Silero VAD, then the VoxLingua107 classifier on every 2 s speech window);
and times 20 wide-net clips (step B) on `Systran/faster-whisper-large-v3` and on the large-v3-turbo CTranslate2 repo
that faster-whisper itself names (`mobiuslabsgmbh/faster-whisper-large-v3-turbo`, now `dropbox-dash/` on Hugging Face),
**one at a time**: fetched, run, deleted. Each model is fetched at a pinned revision with every file's SHA-256 checked.
The python runs in `docker run --rm` of the deployed app image's speech-map venv (never in the live `cinefilm`
container), with `--memory 4g`, `--cpus $BENCH_CPUS` (default 2), no network, the library mounted read-only and
`nice -n 19`. SpeechBrain and CPU PyTorch come from the hash-pinned `bench-requirements.lock`, installed once into
`~/forced-check/deps`. A step waits while `docker top cinefilm` shows an ffmpeg (checked every 10 s, so before the next
clip or batch), and a result file that exists is not made again: delete it to run the step again.

From the Mac, in the repository on the merged `main`:

```bash
ssh <server> mkdir -p forced-check && scp scripts/forcedcheck/bench.sh scripts/forcedcheck/bench-models.sh scripts/forcedcheck/bench.py scripts/forcedcheck/bench-requirements.lock scripts/linecheck/line_check.py <server>:forced-check/
```

Then on the server, in `tmux` (under an hour, plus the downloads: about 3.1 GB and 1.6 GB, and 1 GB of dependencies once):

```bash
bash ~/forced-check/bench.sh                # all steps; BENCH_CPUS=4 bash ... to try more cores
bash ~/forced-check/bench.sh summary        # the projection again, from the saved JSON
```

**Paste back** the summary it prints (the same lines are in `~/forced-check/out/bench.json`, which also holds every
window's raw p(en); it holds no subtitle text and no film path). It shows, per model, the CPU per film and the
backfill in days, with PASS or FAIL against two hours per film and 90 days, for the wide net (windows under p(en)
0.9) and for the plan's first fallback (windows under 0.5). A model that fails (the 4 GB cap kills it: exit 137) is
reported as `NO RESULT` with its exit code, which is itself the answer for that model.

### The macOS bench on workhorse (owner-run)

The server failed the bench's gate (`forced-baseline-plan.md`, "Bench result"), so the checker's host is workhorse, an
Intel i3-8100B Mac mini with AVX2 running macOS 15. `bench-mac.sh` reruns step B there natively (no Docker), read-only,
with the same pinned models, SHA-256 checks and clips as the server's run. It writes everything under
`<home>/mac/` (a pinned python-build-standalone CPython 3.12, a venv from `bench-mac-requirements.lock` installed with
`--require-hashes --no-deps --only-binary=:all:`, the models one at a time, pip's cache and temp directory) and
refuses to start with under **10 G free on that volume**. workhorse's internal disk is nearly full, so give `--home` a
big disk (or set `FORCED_CHECK_HOME`; the default is `~/forced-check`). It runs each model at 2 and then 4
threads at `nice -n 19`, waits between clips while an `ffmpeg` runs on the Mac, and ends with a report per model and
thread count: CPU and wall seconds per pass (with decode), peak RSS, the projection with the server's map and cue
numbers, a cue-clips-only line, and the wall-clock backfill of the films that have candidates in one process. The
script is for macOS's `/bin/bash` 3.2.

The owner runs it over ssh, so it never prompts and needs no `tmux`. From the Mac with the checkout, copy the scripts to
workhorse, then copy the server's results (the map and cue numbers) straight from dockermacmini to workhorse's home
directory for the bench:

```bash
ssh <workhorse> mkdir -p "/Volumes/MediaBackup/forced-check"
scp scripts/forcedcheck/bench-mac.sh scripts/forcedcheck/mac-lib.sh scripts/forcedcheck/bench-models.sh scripts/forcedcheck/bench.py scripts/forcedcheck/bench-mac-requirements.lock scripts/linecheck/line_check.py scripts/speechmap/speech_map.py <workhorse>:"/Volumes/MediaBackup/forced-check/"
scp -r <dockermacmini>:forced-check/out <workhorse>:"/Volumes/MediaBackup/forced-check/server-out"
```

Then on workhorse, with Shrek's file on its own disk (it keeps running after the ssh session ends; `caffeinate -i`
stops the Mac sleeping):

```bash
cd "/Volumes/MediaBackup/forced-check"
nohup caffeinate -i bash ./bench-mac.sh --film <path to Shrek> --server-out ./server-out --home "/Volumes/MediaBackup/forced-check" > "/Volumes/MediaBackup/forced-check/bench-mac.log" 2>&1 &
tail -f "/Volumes/MediaBackup/forced-check/bench-mac.log"        # Ctrl-C stops the tail, not the bench
bash ./bench-mac.sh summary --home "/Volumes/MediaBackup/forced-check"     # the report again, when it has finished
```

**Paste back** the summary it prints (the same rows are in `<home>/mac/out/bench-mac.json`; no subtitle text, no film
path). The server's copy needs only `map.json` and `bench.json`. Downloads: about 3.1 GB and 1.6 GB of models, 22 MB of
Python and the wheels, once.

### The forced-check kit (K1a)

The proof kit of `forced-baseline-plan.md` ("Proof", the kit), part K1a-1: the whole-film scan (large-v3, int8, 2 threads,
faster-whisper's VAD-packed mode, a language per 30 s window, word times), the flags (window language not English, text
language not English by fastText `lid.176.ftz`, average log-probability, of its window or of its own words, under a bar, empty text) and B's clip pass on each
flagged segment, then the K-checks' B parts: (a) Shrek's ten stretches, (b) Marigold's eligible lines foreign on their own
clips, (c) a flagged segment over 10 of her 13 eligible cue times. The gates print PASS or FAIL with their numbers. Model A
(VoxLingua107) comes in K1a-2. Everything is read-only. `export.sh` runs on dockermacmini (`SELECT`s through `docker exec`,
as `run.sh` of the line-check kit does); `run-mac.sh` runs on workhorse, natively, at `nice -n 19`, and shares its Python,
venv, disk check (10 G free on `--home`'s volume) and ffmpeg wait with `bench-mac.sh` through `mac-lib.sh`. It maps the
server's `/media/` to `--media-root` (default `/Volumes/Media Library/Movies`) and uses a film only if the file is there with
the exported size; otherwise it stops with a message and never picks another file.

On dockermacmini (it prints one `scp -3` line; run that line from a machine that can reach both), then, from the Mac
with the checkout, copy the scripts to workhorse:

```bash
bash scripts/forcedcheck/export.sh kcheck
scp scripts/forcedcheck/run-mac.sh scripts/forcedcheck/mac-lib.sh scripts/forcedcheck/bench-models.sh scripts/forcedcheck/forced_check.py scripts/forcedcheck/forced_lines.py scripts/forcedcheck/forced_score.py scripts/forcedcheck/forced_text.py scripts/forcedcheck/bench.py scripts/forcedcheck/bench-mac-requirements.lock scripts/forcedcheck/bench-mac-a-requirements.lock scripts/linecheck/line_check.py scripts/speechmap/speech_map.py <workhorse>:"/Volumes/MediaBackup/forced-check/"
```

Then on workhorse (the export lands in `/Volumes/MediaBackup/forced-check/export`; the first run downloads the 3.1 GB model
and the wheels, then the scan takes hours):

```bash
cd "/Volumes/MediaBackup/forced-check"
nohup caffeinate -i bash ./run-mac.sh kcheck --home "/Volumes/MediaBackup/forced-check" > "/Volumes/MediaBackup/forced-check/kcheck.log" 2>&1 &
tail -f "/Volumes/MediaBackup/forced-check/kcheck.log"        # Ctrl-C stops the tail, not the run
bash ./run-mac.sh summary --home "/Volumes/MediaBackup/forced-check"     # the report again, when it has finished
```

Speech that the VAD found but whose window returned no segment is not dropped: each such stretch (the VAD's 400 ms pad
taken off each clip side and 250 ms added each side of every segment first; merged within 300 ms, at least 1,000 ms,
split at 10 s) becomes a segment with empty text, `untranscribed: true` and the flag `untranscribed`; it
is clip-passed and counts as flagged everywhere, the cost line's count and K-check (c) included. The result also keeps
the VAD `speech` intervals and, per window, the segment count and the model's own `no_speech_prob` and log-probability.

**Paste back** the cost lines and the three `K-check` lines it ends with (no film path, no subtitle text). The full
results are `<home>/mac/out/film-<media file id>.json` (they hold film paths and subtitle text: keep them private).
`run-mac.sh scan --film-id N` runs one exported film; `run-mac.sh setup` only fetches the Python, wheels and models
(both venvs and all three models).

**One run per home.** `setup`, `kcheck`, `scan`, `confirm`, `lines` and `queue` hold `<home>/mac/run.lock` while they work: a second run on
the same home refuses and names the first one's PID. A lock whose PID is gone is taken over with a note. If that PID now
belongs to something that is not `run-mac.sh` (after a restart, say), remove the directory. `summary` and `score` take no lock, and while a run
holds it they use the code that run staged. A run
started by a copy of the script from before the lock holds none, so end it before starting another.

### The confirm step (K1a-2): A and B on the flagged clips, no rescan

`confirm` reads the scan's `film-<id>.json` (so it needs `kcheck` or `scan` to have finished) and, for every flagged
segment (untranscribed ones included) and the K-check stretches and lines, decodes the first 30 s of the clip once and runs
**A** (VoxLingua107 ECAPA on PyTorch 2.2.2, the last release with Intel macOS wheels, in its own venv `<home>/mac/venv-a`
from `bench-mac-a-requirements.lock`: top language, p, p(en)) and **B** language-only (large-v3's encoder pass and one
language-detection step, no decoding: top language, p, p(en), top 5), with the full transcript only for the K-check
lines. Each record says which pass ran. It never rescans and never skips anything: the would-skip projection is a print.
`run-mac.sh setup` or the first `confirm` installs the second venv and fetches A's model (about 1 G more disk). A is
SpeechBrain 1.0.3: 1.1.2 needs torch 2.7.1 or newer, which Intel macOS does not have. `setup` and every `confirm`, `lines`
and `queue` then run a **smoke check** before any long work: A loads the classifier and classifies 2 s of a synthetic tone, B loads
large-v3 and detects the language of 2 s of silence. It prints `A smoke: OK (<language>, <seconds> s)` and
`B smoke: OK (...)`, or the error and `cannot run ... nothing was started`, so a broken runtime costs a minute or two
(the first A load is slower, about 100 s cold) and not a night. The language printed is meaningless for a tone.

```bash
cd "/Volumes/MediaBackup/forced-check"
nohup caffeinate -i bash ./run-mac.sh confirm --home "/Volumes/MediaBackup/forced-check" > confirm.log 2>&1 &
tail -f confirm.log                                   # Ctrl-C stops the tail, not the run
```

Without `--film-id` it confirms Shrek and Marigold; `confirm --film-id N` one film. Per film it runs B (decoding the clips),
then A on the same clips, then merges them into `<home>/mac/out/film-<id>.confirm.json` (clip times, flags, both models'
records and, for the lines, B's transcripts: keep it private) and deletes the decoded clips. A clip that fails is recorded
and the run goes on; the merge then exits 1. `summary` prints the confirm lines again.

A clip under 100 ms (`MIN_CLIP_MS`) holds no speech, and A cannot take one of 2 to 8 ms, so neither model runs on it: its
record says `too_short`, it is not a failure, it is left out of the would-skip counts, and a line says how many there were.

**Paste back** `confirm.log`'s lines that start with `film`: per film, A's and B's cost (wall and CPU seconds, passes,
seconds per pass, peak RSS; B's K-check transcripts are their own line, not in its per-pass figure), the three would-skip lines (flagged clips A calls English at p(en) 0.9, 0.95 and 0.99, how
many of those B calls not English, and for Marigold how many of the 13 eligible cue lines would be lost) and A's K-check
results (reported, not gated).

### The lines step (K1b-1): both models on every eligible line of every stored candidate

`lines` needs the film's finished scan (`film-<id>.json`) and an export of its candidates. **The first `lines` run needs a
new export** (from the current `export.sh`): an older one lacks each sidecar's `origin`, and `lines` refuses it. Before
the first film starts, both films' media, scan result and candidates are checked. `export.sh kcheck` names only
sidecars 144 and 199, so to include a film's other candidates export its editions too
(`bash scripts/forcedcheck/export.sh --sidecar 144 --sidecar 199 --edition <id> ...`), copy the directory again, and copy the
scripts with the `scp` line above. The candidates are every exported sidecar of the film's file, with cues as served.

```bash
cd "/Volumes/MediaBackup/forced-check"
nohup caffeinate -i bash ./run-mac.sh lines --home "/Volumes/MediaBackup/forced-check" > lines.log 2>&1 &
tail -f lines.log                                     # Ctrl-C stops the tail, not the run
```

Without `--film-id` it does Shrek and Marigold; `lines --film-id N` one film. Each eligible cue (K0's rule: 3 or more words,
1.0 s or longer) gets B's language on the joined clip (the cue's and its neighbours' clips, up to 3 s), B's transcript of
the cue's own clip in that language, the word match, and A on the same joined samples. Candidates often share cues: a
language pass is made once for the same joined spans, a transcript once for the same own span and language. A cue starting
at or past the film's end (or with under 100 ms left of it) is marked `past_end`, gets no model and is no failure; one
running over the end is cut there. The speech under a line has the VAD's 400 ms pad taken off, as the scan does. It writes
`<home>/mac/out/film-<id>.lines.json` (every cue, ineligible ones too, with the speech under it; it holds subtitle text:
keep it private) and deletes the decoded clips. It gives no verdicts or scores: `score` (below) works them out from the JSON. A failed
clip is recorded on its line, the run goes on, and the step exits 1. `summary` prints the lines again.

**Paste back** `lines.log`'s lines that start with `film`: per film, A's and B's cost (wall and CPU seconds, passes,
seconds per pass, passes saved, peak RSS) and, per candidate, its sidecar id, cues, eligible cues, failures and cues past the
end.

### The scoring step (K1b-2): runs, line verdicts and candidate scores, no model

`score` reads each film's saved `film-<id>.json`, `film-<id>.confirm.json` and, when there are, `film-<id>.lines.json` and
`film-<id>.text.json` (the text match, below: a candidate it refused is printed as refused, with its shift, and one not
refused that has no lines as not heard yet), and works out the plan's steps 4 and 6 and step 2's runs. A lines or text
result older than the scan is ignored; failed clips are counted. It loads no model or audio, uses no network and takes
seconds. Copy the scripts with the `scp` line above first.

```bash
cd "/Volumes/MediaBackup/forced-check"
bash ./run-mac.sh score --home "/Volumes/MediaBackup/forced-check"            # every confirmed film
bash ./run-mac.sh score --film-id N --home "/Volumes/MediaBackup/forced-check"
```

It takes no lock; while a run holds the home it uses the code that run staged, and stops if that has no scoring step.
The result is `<home>/mac/out/film-<id>.score.json` (every window, run, line and candidate verdict with times: keep it
private); a film that fails to score has its older one removed. **It gives no verdict on the film**: ranking and deciding (the plan's step 7) are not built.

- **Segment time:** a segment's span where the scan found speech (the VAD's pad taken off), or the whole span when that
  is nothing. Only the first 30 s of a flagged segment's clip was heard: time after it is doubtful, and the window line
  counts those segments. Unflagged segments count in no total.
- **Windows** (flagged segments): foreign (A and B), English (both), too short (under 100 ms, counted nowhere) or doubtful.
  Segments of one verdict at most 1 s apart make a run, unless another verdict or an unflagged segment lies between them
  (foreign and doubtful time win where they overlap one).
- **Lines** (eligible cues; those past the film's end apart): silent (no speech under it, before anything else), then
  foreign (A and B), English (B English at 0.8 and the words match), misplaced (B English at 0.9 and no match), or
  doubtful (the rest, failed lines included). The ♪ rule is off.
- **Candidates:** the share of foreign time under any cue (coverage), the uncovered foreign runs of 2 s or more, and the
  shift within 30 s either way that lays the cues best over the foreign time ("agrees" at 1 s or less; no shift and no
  agreement when none covers any of it). Uncovered pieces never join across time a cue covers.

The bars can be changed without a rerun of the models, with a JSON object naming only those to change (the names and
defaults are `BARS` in `forced_score.py`; an unknown name or an unusable value is refused, and the bars used are in the
result). `run-mac.sh score` takes no `--bars`, so run the module it staged in `mac/code`:

```bash
cd "/Volumes/MediaBackup/forced-check"
mac/venv/bin/python -B mac/code/forced_score.py score --out-dir mac/out --bars FILE.json
```

**Paste back** the lines that start with `film <id> score`: windows by verdict, foreign and doubtful seconds and runs,
and per candidate its sidecar id, origin, line counts, coverage, uncovered runs and best shift. They hold no path, title
or subtitle text.

### The text match and the overnight queue (K1c)

The text match asks, with no model, whether a candidate's words turn up in the scan's own unflagged segments, all moved by
about the same amount. A cue is usable when eligible with 3 or more distinct words outside K0's stop words, and found where
a stretch of transcript no more than 2 s longer than it holds three quarters of them (never fewer than 3). At least 10 cues
found within 3 s of one shift, and half the usable cues on transcribed speech at that shift, make it the film's English:
refused. The bars are `BARS` in `forced_text.py`; the result, `<home>/mac/out/film-<id>.text.json`, holds no subtitle text.

`queue` takes each film of the export's `films.jsonl` in order: the scan without its clip pass, `confirm`, the text match,
and `lines` on the candidates not refused (`lines --skip-text-english`, which names those left out; none left, no lines
step). Copy the scripts and the export (`export.sh --edition <id> ...` for the films wanted) as above, then:

```bash
cd "/Volumes/MediaBackup/forced-check"
nohup caffeinate -i bash ./run-mac.sh queue --home "/Volumes/MediaBackup/forced-check" > queue.log 2>&1 &
tail -f queue.log                                     # Ctrl-C stops the tail, not the run
kill "$(head -n 1 mac/run.lock/holder)"               # stops the queue and the step it is in
```

- **Resume:** run `queue` again. A scan is kept when complete and of the exported file (its size); a confirm or lines result
  when no older than the scan, with at most 5% of its clips failed, and covering the flagged segments, or every candidate
  not refused with its cues as exported now. The text match always runs. Delete a kept result's file to redo it.
- **A film that fails** (media missing or of another size, a step that wrote no result, or one with more than 5% of its
  clips failed) is reported and skipped from there on; films with fewer failed clips are named in
  `queue: films with some failed clips: ...`. The last line is `queue: N films: X done, Y failed (ids)`; exit 1 if any
  failed. The queue stops before a film when `--home`'s volume has under 10 G free.

**Paste back** the lines of `queue.log` that start with `queue:` or `film`: progress, each step's cost, and per candidate
`film <id> text candidate ...` (eligible, usable, found, on speech, shift, refused or not); `summary` prints these too.

## Review before every push (Codex runs only on the PR)

Codex's review quota is small and shared by local and PR runs; it ran out twice on 2026-11-12/13. So Codex reviews
**only the PR**, and everything that can be found before a push is found by cheaper means first (owner,
2026-11-13). Before **every** push, the first and each fix round, in this order:

1. **The gates pass** (`CLAUDE.md`), run by Sonnet until green, and **Sonnet has committed**: the check and the
   reviewer read commits, so uncommitted work would look clean (the check refuses to run on it).
2. **The planner's test-class check prints nothing** (below).
3. **A fresh read-only Claude reviewer finds nothing, or only nits.** The planner starts a new subagent (Agent tool,
   Opus or Fable, never the session that wrote the code) whose brief holds:
   - the worktree path and the diff to read (`git diff origin/main...HEAD` before the first push; `git diff <the head
     already pushed>..HEAD` for a fix round, or `git diff <the commit last reviewed>..HEAD` for a fix round before the
     first push);
   - `AGENTS.md`, `docs/engineering/test-standards.md` and the plan section the change implements, to be read in full;
   - the task "find what Codex would flag": rule breaches, tests that would still pass if the code were wrong,
     races, early or wrong results, missing unit tests;
   - read-only: no edits, checkouts or stashes; mutation probes on a copy only;
   - findings ranked, each with file:line and the fix, or "No findings".

   It never gets the planner's conclusions or Sonnet's report, only the code and the rules. Its findings go to Sonnet
   in one round. The reviewer runs again on that fix only, until it reports nothing, or only nits (below).

   **A round with nothing but nits** (wording, comments, naming, which file a test sits in when `test-standards.md`
   doesn't settle it: no bug, no test that would pass on wrong code, no rule broken) is fixed and pushed without
   another review (owner, 2026-11-15); steps 1 and 2 still run on the fix. On a code PR, green CI and Codex's clean
   review of the exact head commit still gate the merge. A docs-only PR is the exception: Codex does not review its
   fix pushes, so the reviewer reads the nit fix too (`CLAUDE.md` step 6 needs it clean on the head).

**Then:** push. Codex reviews the PR when it opens. After that:

- **All of one Codex review's findings go into one fix push** (through steps 1–3 again), and `@codex review` is
  commented only **after CI is green** on that push, so a CI failure never costs a review.
- **Docs-only PRs** (only `docs/`, `*.md`, `changelog.d/`): the opening review counts. Fix pushes rely on step 3 and
  don't ask Codex again.
- **No branch update for docs-only moves of `main`** (`CLAUDE.md` step 6): when every commit added to `main` touches
  only `docs/`, `*.md` or `changelog.d/` and none of the PR's files. An update makes a new head, which needs a new
  Codex review.
- **When Codex can't review** (quota out, a failed review, or a review not posted within an hour of CI going green,
  including a docs-only PR's opening review): don't merge on CI alone. Ask the owner, who can reset the quota or decide.
- **No routine local `codex review`.** It spends the same quota. Use it only when the owner asks for it.

History: until 2026-11-12, local Codex ran before every push (two clean runs in a row, then one). It caught real
issues (#128) but used up the quota. On #129 it also passed a service with no unit test that the PR's Codex then
flagged: local Codex is not an `AGENTS.md` audit, which is why steps 2 and 3 exist.

### Keeping a change short

Review rounds and waiting, not coding, are most of the time a change takes, and both grow with the size of the diff:
#186 (about 3,900 lines) went through eight review rounds over many hours. The owner asked on 2026-11-16 for later
plans to take less time without lowering quality. Nothing here drops a check: the gates, the fresh reviewer and
Codex's review stay as they are above.

The owner's rules:

- **A PR is 1,500 changed lines or fewer, tests included** (additions plus deletions, as GitHub counts them; owner,
  2026-11-16). A plan splits a phase that would be bigger. The target before was half of phase 4a's size (#118,
  about 8,000 lines), which allowed about 4,000.
  **One exception** (owner, 2026-12-08): a deletion-only PR may be up to 3,000 changed lines when it adds at most
  200. It applies only to the deletions planned in `gear-rebank-plan.md` (X1a–X5).
- **Nits ride along.** The fresh reviewer's nits go to Sonnet with that round's bugs, and a round with only nits is
  fixed and pushed without another review (owner, 2026-11-15; step 3 above, with its exception for a docs-only PR).
  Codex's findings are not nits in this sense: all of one review's findings go into the fix push (`CLAUDE.md`
  step 5).
- **A later phase may be built while the one before waits on CI or Codex**, in its own worktree, only when the two
  touch no file in common (owner, 2026-11-15). It is branched from the current `main` (`CLAUDE.md` step 7), and step 6
  there still says when it must be updated from `main` before it merges.

The planner's own practice, not an owner rule:

- **A plan says at the start** how many PRs it needs and roughly how long they will take.
- **A by-hand check that takes real time** (a film played through, a replay) runs once, on the commit about to be
  pushed, and again only after a fix that changes what it checks.
- **The planner tells the owner early** when a change will take hours, not after being asked.

### Planner's test-class check (every diff review)

Step 2 above, in Sonnet's worktree, from the repo root, after Sonnet has committed. Paste it as it is, in any shell: it runs itself in bash
(`BASE=<commit>` in front checks against something other than `origin/main`). It prints nothing when all is well,
and one line for:

- **a new or changed `@Service` or `@Component`** (on a line of its own or after other annotations; comments are
  ignored everywhere) **when every one of its own
  test classes boots Spring**, or it has none. Its own tests are `<Class>Test`, `<Class>UnitTest` and
  `<Class><Suffix>Test` when `<Class><Suffix>` is not itself a main class, outside `integration/`. Booting Spring
  means `@SpringBootTest`, `@WebMvcTest`, `@DataJpaTest`, `@SpringJUnitConfig`, `@ContextConfiguration` or
  `SpringExtension` on the test or on any test base class it extends, however deep (`ApiTestBase`,
  `SubtitleTestBase`).
- **a new or changed `@RestController` or `@Controller` with no own test that uses MockMvc** (`@WebMvcTest`,
  `@AutoConfigureMockMvc`, a `MockMvc` or `MockMvcTester` field, or `MockMvcBuilders`, on the test or a base class). When the MockMvc test lives in another
  class (`SessionController` is covered by `AuthApiTest`), say which.
- **a new frontend module with no `.test.js` or `.test.jsx` beside it.** When it is tested through another file,
  say which.

Each line goes back to Sonnet before the push. Renames count as new files (`--no-renames`), so a renamed and changed
class is checked. Fully qualified annotations (`@org.springframework.stereotype.Service`), annotations with arguments (nested
annotations included) before `@Service` on the same line, and comments of every kind, across lines too, are
ignored or handled (`perl` strips them, leaving `//` and `/*` inside strings, text blocks and char literals alone; it ships with macOS). Not followed: a custom annotation
that wraps `@SpringBootTest`, and an interface carrying Spring annotations that a test `implements`. Neither exists in this repo; add one to `SPRING` if it is ever made.

```bash
bash -s "${BASE:-origin/main}" <<'EOF'
base=$1
[ -z "$(git status --porcelain)" ] || { echo "UNCOMMITTED CHANGES: commit first, the check reads commits only"; exit 1; }
code() { perl -0pe 's{("""(?s:(?:\\.|[^\\])*?)"""|"(?:\\.|[^"\\\n])*"|\x27(?:\\.|[^\x27\\\n])+\x27)|/\*.*?\*/|//[^\n]*}{$1 // ""}gse' "$1"; }  # the file without comments; strings, text blocks and chars kept
# chain_has FILE REGEX: true when the test class, or any test base class it extends, matches REGEX outside comments.
chain_has() {
  local t=$1 re=$2 sup n=0
  while [ -n "$t" ] && [ "$n" -lt 8 ]; do
    code "$t" | grep -qE "$re" && return 0
    sup=$(code "$t" | tr '\n' ' ' \
      | grep -oE "class $(basename "$t" .java)[[:space:]]*(<[^{]*>)?[[:space:]]+extends[[:space:]]+[A-Za-z0-9_]+" \
      | head -1 | awk '{print $NF}')
    [ -n "$sup" ] || return 1
    t=$(git ls-files "backend/src/test/java/*/$sup.java" | head -1); n=$((n + 1))
  done
  return 1
}
SPRING='@([a-z0-9_]+\.)*(SpringBootTest|WebMvcTest|DataJpaTest|SpringJUnitConfig|ContextConfiguration)\b|SpringExtension'
MOCKMVC='@([a-z0-9_]+\.)*(WebMvcTest|AutoConfigureMockMvc)\b|MockMvc(Tester)?[[:space:]]+[a-zA-Z_]+[[:space:]]*[;=]|MockMvcBuilders\.'
ANNOTATED='^[[:space:]]*(@[A-Za-z0-9_.]+(\(([^()]|\([^()]*\))*\))?[[:space:]]+)*@([a-z0-9_]+\.)*'  # other annotations may come first on the line
# own_tests CLASS: <Class>Test, <Class>UnitTest, or <Class><Suffix>Test when <Class><Suffix> is not itself a main class.
own_tests() {
  git ls-files 'backend/src/test/java/*.java' | grep -v '/integration/' | grep -E "/$1[A-Za-z0-9]*Test\.java$" \
    | while read -r t; do
        stem=$(basename "$t" .java); stem=${stem%Test}
        if [ "$stem" = "$1" ] || [ "$stem" = "$1Unit" ] || [ -z "$(git ls-files "backend/src/main/java/*/$stem.java")" ]; then
          echo "$t"
        fi
      done
}
git diff --no-renames --name-only --diff-filter=AM "$base"...HEAD -- 'backend/src/main/java/*.java' | while read -r f; do
  [ -f "$f" ] || continue
  cls=$(basename "$f" .java)
  tests=$(own_tests "$cls")
  if code "$f" | grep -qE "${ANNOTATED}(RestController|Controller)\b"; then
    ok=no
    while read -r t; do [ -n "$t" ] && chain_has "$t" "$MOCKMVC" && ok=yes; done <<< "$tests"
    [ "$ok" = yes ] || echo "NO MOCKMVC TEST: $f (own tests: $(echo $tests))"
  elif code "$f" | grep -qE "${ANNOTATED}(Service|Component)\b"; then
    ok=no
    while read -r t; do [ -n "$t" ] && ! chain_has "$t" "$SPRING" && ok=yes; done <<< "$tests"
    [ "$ok" = yes ] || echo "NO UNIT TEST: $f (own tests: $(echo $tests))"
  fi
done
git diff --no-renames --name-only --diff-filter=A "$base"...HEAD -- 'frontend/src/*.js' 'frontend/src/*.jsx' \
  | grep -vE '\.test\.jsx?$|/test/|main\.jsx$' | while read -r f; do
  stem=${f%.*}
  [ -f "$stem.test.js" ] || [ -f "$stem.test.jsx" ] || echo "NO TEST FILE (say which test covers it, or add one): $f"
done
EOF
```

**Proven (2026-11-13)**, in bash, in a script run by zsh, and pasted into zsh:

- **A fixture repo** with one case per known trap gave exactly the expected lines and nothing on stderr. Flagged:
  - a test extending `ApiTestBase`, directly or through a base in another package, or through a generic base;
  - `SpringExtension`;
  - `extends` on the next line;
  - `S7Test` booting Spring beside a plain `S7BarTest` that belongs to main class `S7Bar`;
  - `@Service("named")` with no test;
  - a `@Component` with no test;
  - a renamed and changed service;
  - `@Slf4j @Service` and `@Transactional(readOnly = true) @Service` on one line, and a fully qualified
    `@org.springframework.stereotype.Service`, with no test;
  - a test with a fully qualified `@SpringBootTest`, `/* boots */ @SpringBootTest`, or
    `@SpringBootTest(properties = …)` with a `@Nested` class;
  - `@Retryable(backoff = @Backoff(delay = 100)) @Service` with no test;
  - a controller whose test only mentions MockMvc in a comment or in a commented-out field (one-line or block),
    and one with no test;
  - an untested frontend module, and a renamed one.

  Passed: a plain `S1Test`; `S6Test` on `ApiTestBase` beside a plain `S6UnitTest`; a plain `S8EdgeTest`; a record
  whose Javadoc says `@Service`; a plain test whose Javadoc says `@SpringBootTest`; a plain test with a nested
  `static class Helper extends ApiTestBase`; a controller test with a `MockMvcTester` field or `MockMvcBuilders.standaloneSetup`; `@Service` inside a block
  comment above a record; a plain test with `@SpringBootTest` inside a block comment; a `@WebMvcTest` controller test; a controller test on `ApiTestBase` with
  `@AutoConfigureMockMvc`; controller tests whose MockMvc field follows `"/api/**"`, `// guards /api/* paths` or
  `"*/*"`; modules with `.test.js` or `.test.jsx`. Also flagged: a service whose only test has
  `@TestPropertySource(properties = "tmdb.url=http://localhost:0") class … extends ApiTestBase` on one line.
- **Real history:**
  - #129 as first pushed: only `CreditsDetectionService`, the gap the PR's Codex found.
  - #129 with its unit test: nothing.
  - Commit `0d32250`: `SidecarCheckService` (its test inherits Spring through `SubtitleTestBase`) and the older
    `LibraryIngest`.

History: the first two versions missed inherited test bases, broke on frontend modules with one test extension
(both found by the PR's Codex on #130), and silently passed everything when pasted into zsh, missed renames, counted
other classes' tests, matched MockMvc in comments, missed `@Slf4j @Service` and `MockMvcTester`, read a nested
class's `extends`, missed fully qualified and argument-carrying annotations, read code inside block comments, and reported clean on
uncommitted work
(all found by the Claude reviewer). Its fixture repo and expected output are rebuilt from the cases listed above.

### Self-check in every Sonnet brief

Codex's past PR findings (#9–#46) fall into three groups. Put this list in the brief so Sonnet checks its own diff
before reporting done:

- **Rules already in `test-standards.md`:** no `container.querySelector`, `parentElement`/`firstChild` walking or
  class-name queries; `userEvent`, not `fireEvent.click`; keys go to the focused element; no `Thread.sleep`; no
  `any()` in `verify()`; no `verify(..., never())` on repositories. Lint enforces the ones it can.
- **`AGENTS.md` items:** a changed request or response shape updates `foundation-plan.md` and the HTTP contract
  tests; every new script has tests; every new interactive element has a 44px target; **every new or changed
  service or component has its own unit test class with mocked collaborators** (`<Class>Test` or
  `<Class>UnitTest`), beside any full-application test. A test that boots Spring, itself or through a base class
  such as `ApiTestBase` or `SubtitleTestBase`, is not a unit test and never stands in for one. **Every controller
  has a MockMvc test** with the 401 and missing-CSRF-header cases (`AGENTS.md` rule 5; missed in #129, owner
  2026-11-13).
- **Async state:** for each request the diff starts, what happens on a second click, an undo, or a newer request
  while the first is in flight, and on cancel? Most of the logic findings (#39, #42) were races of this kind.

## CI workflows

One workflow runs the checks (`.github/workflows/ci.yml`, name `CI`); the others support it. The job names below are
stable strings: branch protection and `dependabot-auto-merge.yml` both read them. Do not rename them.

**What GitHub enforces (since 2026-11-10).** The repo is public, which is why Actions minutes, CodeQL and SonarQube
Cloud are free; a private repo on the free plan has a monthly Actions quota and stops starting jobs when it runs out.

- **Branch protection on `main`:** the `Backend`, `Frontend` and `Shell` checks are required; force-pushes and
  deletion are blocked; no review is required; admins are not bound. Auto-merge is allowed on the repo, and with
  these required checks it merges on green CI. It does not wait for Codex: read Codex on the head commit before
  enabling it, and still merge by hand with `gh pr merge --match-head-commit` otherwise (`CLAUDE.md`).
- **Ruleset "CodeQL: no new high-severity alerts"** on the default branch: a PR that adds a CodeQL security alert
  of `high` or above (or an `error`) cannot merge. It is a ruleset rather than a required check so a docs-only PR is
  never left waiting. Proven on 2026-11-10 with a throwaway path-injection PR (#56, closed unmerged).

### CodeQL (GitHub default setup, no workflow file)

GitHub-managed: `java-kotlin`, `javascript-typescript` and `actions`, extended query suite, on every PR, every push
to `main`, and weekly. Results are in the repo's Security tab and as the `CodeQL` check on a PR. There is no
`codeql.yml`; change the setup in the repo's code-scanning settings (or the `code-scanning/default-setup` API).

- **A real finding is fixed in the PR that raised it.** A false positive is dismissed in GitHub with a written
  reason (never suppressed in code), by the planner, and named in the PR description.
- **Baseline, 2026-11-10:** 20 alerts on the first scan, 0 open after PR #54. Dismissed with reasons: the disabled
  Spring CSRF (replaced by `auth/CsrfHeaderFilter`), path injection in `ArtworkController` and
  `HlsSessionController` (inputs are pattern-checked and file names rebuilt server-side), the array index in
  `CutList.startMs` (range-checked in `SessionManager.segment` and again in `CutList.checkSegment`, which CodeQL
  does not follow), and a relative command in a test.
- **Third-party actions are pinned to commit SHAs** with the version in a trailing comment; Dependabot's
  `github-actions` updates move both. First-party `actions/*` stay on tags.

### `ci.yml` — CI

Triggers: push to `main`, every pull request (any base), `workflow_call` (for a later deploy or mutation workflow to
reuse), `workflow_dispatch` (the auto-merge workflow builds `main` after a `GITHUB_TOKEN` merge). Concurrency
cancels superseded runs of the same ref.

| Job | Name | What it runs |
|---|---|---|
| `changes` | `Detect docs-only change` | Classifies the PR diff. |
| `backend` | `Backend — Build, Test & Coverage` | `./mvnw clean verify` in full (Checkstyle, tests incl. Testcontainers integration, JaCoCo per class and bundle, SpotBugs + FindSecBugs), then the integration test count, then on PRs diff-cover at 90% of changed `backend/src/main` lines (JaCoCo XML). Uploads the JaCoCo and SpotBugs reports. 25 min timeout (was 20 before the ffmpeg retry budget). |
| `shell` | `Shell — ShellCheck & script tests` | Pinned ShellCheck v0.11.0 (`-o check-unassigned-uppercase`) over `scripts/*.sh`, `scripts/lib/*.sh`, `scripts/floor-speed/*.sh` and `scripts/test/*.sh`, then `bash scripts/test/run-all.sh`: the tests stub `npx`/`sleep` on PATH to prove `npm-audit.sh` (clean passes, findings fail without retry, transport errors retry with 15s/30s backoff, exhausted retries fail) and run `ci-docs-only.sh` against throwaway git repos. Run both locally the same way. Also runs a pinned actionlint (`rhysd/actionlint:1.7.12`, which shellchecks `run:` blocks too) over `.github/workflows/`: run `actionlint` locally before pushing a workflow change; `.github/actionlint.yaml` lists the self-hosted runner label (`cinefilm-prod`). It first sets up Node 24, because `replay-rig.test.sh` runs the home replay rig's tests with `node --test` (the rig's and the train viewer's: `home-replay.md`, `train-viewer.md`); run locally they need Node 22 or newer. |
| `frontend` | `Frontend — Lint, Test & Build` | `npm ci --ignore-scripts`, `npm run lint`, `npm run format:check` (Prettier), `npm run test:coverage` (95/90 per file plus the global floor), on PRs diff-cover at 90% of changed `frontend/src` lines (lcov, with the `SF:` prefix rewrite), `scripts/npm-audit.sh frontend high`, `npm run build`. 20 min timeout. |
| `layout` | `Layout — Playwright checks` | `npm ci --ignore-scripts`, `./node_modules/.bin/playwright install --with-deps chromium`, `npm run test:layout` ("Layout checks" above). Uploads the report when it fails. Not a required check. Its steps are skipped on a tag (`deploy.yml`'s reuse), so it never blocks a release. 15 min timeout. |
| `docker` | `Docker — image builds` | Builds the production `Dockerfile` (SPA, jar, ffmpeg runtime) without pushing, then checks it runs as uid 1001 with `ffmpeg`, `ffprobe` and `vainfo` present, and that the speech map maker works as uid 1001: its venv imports `faster_whisper`, `ctranslate2`, `av` and `numpy` at the versions in `scripts/speechmap/requirements.lock`, `speech_map.py --help` exits 0, and `/app/speechmap` is not writable. The Mac has no Docker, so this is the only proof the image builds. 20 min timeout. |
| `sonar` | `SonarQube Cloud — Analysis` | Needs `backend` and `frontend`. Downloads their artifacts (`backend-sonar-inputs`: classes, test classes and dependency jars; `jacoco-report`; `frontend-lcov`), rewrites the lcov `SF:` paths, and runs the pinned `sonarqube-scan-action` with `sonar.qualitygate.wait=true`, so the job fails when the quality gate on **new code** fails. Config: `sonar-project.properties` (backend, frontend, `scripts/`, Dockerfiles, `deploy/`, `.github/`). **Advisory, not a required check** (see `code-quality-plan.md` phase 4). Skips and reports success when `SONAR_TOKEN` is empty: fork PRs, and `deploy.yml`'s reuse of this workflow. 15 min timeout. |

**Installs run no package scripts.** `npm ci` in CI, in the Stryker workflow and in the image carries
`--ignore-scripts`, and CI's `pip install` of diff-cover carries `--only-binary :all:`, so a dependency cannot run code
of its own at install time (SonarQube rules `S6505` and `S8541`). Nothing needs a script today: the only package in
`frontend/package-lock.json` with one is `fsevents`, which is for macOS and is not installed on the runners or in the
image. A dependency that needs its script later will fail where it is first used: run that one package's script in the
step that needs it (`npm rebuild <package>`) and say why in the PR. `npm ci` on a developer's machine is unchanged.

**The backend job's ffmpeg install** (`scripts/ci-install-ffmpeg.sh`, tests in `scripts/test/ci-install-ffmpeg.test.sh`).
`RealToolsTest` needs ffmpeg, and two outages shaped the step. 2026-11-11, DNS: `apt-get update` alone took six minutes,
so `update` is capped on its own (300 s) and fails fast with an `::error::`. 2026-11-19, a slow mirror: `update`
worked but single packages of the 66 MB install stalled and four runs in a row timed out. Now the install is split.
`apt-get install --download-only` writes the `.deb` files to `$RUNNER_TEMP/ffmpeg-debs` (`Dir::Cache::archives`, no
sudo needed for the dir) under a 240 s cap and is retried once after a timeout or an apt error (exit 100, e.g. a
fetch failure), ending at the latest 120 s (`FFMPEG_INSTALL_RESERVE`) before the 720 s total; then the real
`apt-get install` runs once, never retried, with that reserved share of the budget at least. `DPkg::Lock::Timeout=60` is set, and an `autoclean`
afterwards (non-fatal, a `::warning::` on failure) drops stale `.deb` versions. `actions/cache/restore@v6` fills the
dir before the install (3-minute step timeout, `continue-on-error`; key
`ffmpeg-debs-<os>-<arch>-<run id>-<run attempt>`, because cache keys are immutable and a re-run keeps the run id;
the `restore-keys` prefix finds the newest earlier one, and apt re-fetches only what changed). `actions/cache/save@v6`
stores it after, **only** when the script wrote `debs_changed=true` to its step output (the sorted `.deb` list
differs from the one restored, so a version swap counts), also when the install failed (completed `.deb` files are
whole; in-flight ones stay in `partial/`, and the `*.deb` glob leaves out `partial/` and apt's root-owned lock),
and not when the run was cancelled. The step's `timeout-minutes: 14` is only the backstop, and the backend job's
timeout is 25 minutes (12-minute worst-case install plus the verify). Reading a run: a `::notice::` at the start
says "cache hit (<key>)" or "cache miss" with how many `.deb` files were already present; a `::warning::` says the
first download did not finish and a retry started; the closing notice says how many new `.deb` files were
downloaded. A cache miss is not an error (only slower); `::error::` still means the budget ran out or apt failed
for another reason.

**SonarQube Cloud** project `gregochr_cinefilm`, organization `gregochr`, Automatic Analysis off. `SONAR_TOKEN` is an
Actions secret and a Dependabot secret (the owner's personal token; when it expires the job fails at the scan step).
Results are public at `https://sonarcloud.io/project/overview?id=gregochr_cinefilm` and the same API serves
measures without a token. The separate `SonarCloud Code Analysis` check on a PR is the Sonar GitHub App's
decoration of the same analysis. A finding in new code is fixed in the PR. An accepted finding is recorded in
`sonar-project.properties` (`sonar.issue.ignore.multicriteria`: one entry per finding, exactly one rule and one
file, a dated reason in the comment, no wildcards), so the decision is reviewed in a PR; sessions cannot sign in to
the Sonar UI. Never `NOSONAR` or `@SuppressWarnings`.

**Read issues by impact, not by the legacy severity.** The dashboard groups issues by software quality (Security,
Reliability, Maintainability) with an impact severity; the API's older `severities` field rates the same issues
differently (an issue can be `MAJOR` there and `BLOCKER` by impact). Query `impactSeverities` and
`impactSoftwareQualities` on `api/issues/search`. The dashboard's ratings are for the whole code base; only the
quality gate judges new code.

**Docs-only path.** There are deliberately no `paths:` filters: a workflow filtered out by path never reports, and a
check that never reports cannot be satisfied. Instead both jobs always run; when every changed file is `docs/**` or
`*.md` (changelog entries included) `scripts/ci-docs-only.sh` (diffing with `--no-renames`, so moving code into `docs/x.md` still counts as code) outputs `docs_only=true` and every real step is skipped by a
step-level `if:`, leaving one echo step, so both checks go green in seconds. It is fail-safe: anything but a
non-empty all-docs pull request diff (push, dispatch, call, empty diff, any other path including
`.github/workflows/**`) runs everything.

**diff-cover** reads the same coverage files as the local gate, so you can reproduce it before pushing (the
percentages must be real numbers; "No lines with coverage information" on a diff that changes covered code means
the path mapping is wrong):

```bash
pip install --only-binary :all: diff-cover==10.0.0
git fetch origin main
diff-cover backend/target/site/jacoco/jacoco.xml --src-roots backend/src/main/java --compare-branch=origin/main --fail-under=90
sed 's#^SF:#SF:frontend/#' frontend/coverage/lcov.info > /tmp/lcov-root.info
diff-cover /tmp/lcov-root.info --compare-branch=origin/main --fail-under=90
```

**Frontend audit.** `scripts/npm-audit.sh frontend high` is `npm audit --audit-level=high` run under npm 11 with
retries on registry transport errors only (never on a finding). Run it locally the same way. A short dated allow list in the
script (`ALLOWED_ADVISORIES`: id, expiry, reason) lets a finding pass only when every advisory behind it is listed and
not yet expired (UTC); the log names each ignored advisory. Today it holds the unpatched picomatch one until 2026-12-31:
remove the entry once a fix ships, and never extend a date without asking the owner.

### `ci-failure-issue.yml` — CI failure issue

A reusable workflow (`workflow_call`, input `workflow-name`) that opens one `ci-failure` issue per failing
unattended workflow and comments on it for later failures. `pitest.yml` and `stryker.yml` call it from a final
`notify-failure` job that runs when the mutation job fails or is cancelled (a timeout ends as `cancelled`); for `stryker.yml` that is any `shard` or the `score` job.

### `pitest.yml` and `stryker.yml` — weekly mutation testing

Scheduled (Monday 06:30 UTC and Wednesday 03:30 UTC) and `workflow_dispatch`, on `ubuntu-latest`. They do not call
`ci.yml` and are not PR gates. `pitest.yml` is one job. `stryker.yml` is a `shard` job in a 16-way matrix (each shard
mutates its own files and uploads `stryker-report-<n>`) and a `score` job that downloads the reports, writes the score
and a line per shard to the run summary, uploads `stryker-summary` and fails on a missing or unfinished shard or a score
under the floor. A dispatch with `timeout-minutes: 15` proves the stop-and-save path (it ends red on purpose). See
"Mutation testing" above and `stryker-shards-plan.md`.

### `dependabot-auto-merge.yml` — Dependabot auto-merge

Copied from CineLight. Job `label` (on the PR event) adds `automerge-ok` to minor and patch Dependabot PRs and removes
it from majors. Job `merge` (on `workflow_run` of `CI`) squash-merges only when the label is present, the head has not
moved, all three required check-runs above succeeded, no other check-run on the head failed, and CI ran against the
current `main`; the merge is pinned to the head commit and then dispatches `ci.yml` on `main`. Major updates are never
merged automatically.

**Trust never rests on the event's actor** (`github.actor`, `workflow_run.actor`): that names whoever triggered the
event, which a fork can arrange to be Dependabot. `label` runs only for a PR authored by Dependabot from a branch in
this repo. `merge`'s job-level `if:` (same repo, `dependabot/` branch) is only a prefilter; the script re-reads the PR
from the API and requires a Dependabot author and, through `scripts/dependabot-commits-trusted.sh`, that every commit
is authored by `dependabot[bot]` with a verified signature. That script fails closed (no commits, bad JSON, an API
error) and is tested by `scripts/test/dependabot-commits-trusted.test.sh`. The `merge` job checks out the default
branch only, never the PR head, so the script judging a PR always comes from `main`. Not yet exercised end to end:
the first minor or patch Dependabot PR after 2026-11-10 is the proof.

### `dependabot.yml`

Weekly (Monday): Maven (`/backend`), npm (`/frontend`, with `vitest` and `@vitest/*` grouped, and `@stryker-mutator/*` grouped, so each family bumps together)
and GitHub Actions.

**ESLint is held at 9** (`ignore` for major updates of `eslint` and `@eslint/js`): `eslint-plugin-jsx-a11y` (our
accessibility gate) and `eslint-plugin-react` do not declare ESLint 10 in `peerDependencies`, so `npm ci` fails with
ERESOLVE, and we do not use `--legacy-peer-deps` or `overrides`. Remove the `ignore` when both plugins support 10
(checked 2026-11-10: 6.10.2 and 7.37.5 cap at 9).
