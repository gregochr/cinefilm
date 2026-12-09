# Floor rung: libx264 "C-veryfast" at 352 lines (draft)

All code read at origin/main e8e88799.

## 0. Today (origin/main)

- **The floor:** `FLOOR_240 = Level("240p", 240, 250_000)` (Ladder.java:56), last in `LOWER` (Ladder.java:58). It is
  added when `level.height() < limit` (Ladder.java:89-93).
- **Neighbouring rungs:** 360p is 600k (Ladder.java:54). A small source (non-copy, 241 lines or fewer) gets a single
  240p rung at 400k (Ladder.java:55, 140).
- **Audio:** a non-copy rung at or below `FLOOR_VIDEO_BITRATE` gets 64k (Rung.java:20, 23, 33-34). The test is by
  bitrate, not by id, so the new floor gets 64k with no change.
- **Encoding:** every transcoded rung goes through one scale branch (FfmpegCommandBuilder.java:186-193) into h264_vaapi
  (FfmpegCommandBuilder.java:203-204).
  - VAAPI with hardware decode scales with `scale_vaapi`; with software decode it scales on the CPU, then
    `format=nv12,hwupload` (FfmpegCommandBuilder.java:52, 192).
  - Software mode is `libx264 -preset veryfast -threads plan.threads()` (FfmpegCommandBuilder.java:67, 206-207).
  - No rung sets maxrate or bufsize today.
  - `-threads 2` is an input flag (FfmpegCommandBuilder.java:148-149; application.properties:147).
- **Hardware decode** is used only for 8-bit 4:2:0 H.264 (SessionSpec.java:21, SessionService.java:143), so
  `hwdownload,format=nv12` is always valid on that path.
- **Rung heights are unique** within a film (Ladder.java:11-13). The player depends on this:
  - `rungForHeight` (ladder.js:38-41) and `rungForLevel` (ladder.js:44-48);
  - the native engine, which reads `videoHeight` (nativeEngine.js:53).
- **Every non-copy rung is listed** in the film's quality menu (FilmMapper.java:205-210).
- **EncoderProbe** returns one mode; SOFTWARE only when h264_vaapi fails and libx264 is listed (EncoderProbe.java:18-20,
  84). In VAAPI mode nothing checks that libx264 exists.

## 1. Floor identity: a new id, "352p", at 352 lines

- **(a) Keep "240p" with a new height: rejected.**
  - The quality pill would say "240p" for a 352-line picture (`rungName`, ladder.js:12).
  - At 360 lines the floor would share a height with the 360p rung, which breaks identification by height
    (ladder.js:40; hlsjsEngine.js:746-748; `bankRungOfLevel`, hlsjsEngine.js:990-993).
- **(c) Drop the 360p/600k rung: rejected.**
  - It would leave a 4× gap between 480p at 1M and the 250k floor, so a 400–900 kbit/s link would sit on the floor.
  - It would also remove the rung that the floor hold and the gearing plan's floor pair rely on.
- **(b) Recommended: id "352p", height 352.**
  - 352 is a multiple of 16 and 2% below 360, so the owner's verdict on the trial carries over.
  - Heights stay unique.
  - The floor is 352p at 250k when `352 < limit`. Otherwise it is today's 240p at 250k when `240 < limit`. So copy
    sources of 241–352 lines and non-copy sources of 242–353 lines keep a 240p floor (a non-copy top rung is the
    source height rounded down to even, Ladder.java:84).
  - "240p" stays a valid id, used by small sources and by that fallback floor, so old records parse unchanged.
  - A non-copy source of 241 lines or fewer keeps its single 240p rung at 400k. It is not a floor, so it stays on
    h264_vaapi.

### What the new id touches

**Backend**
- `Ladder.Q_352` in `QUALITY_IDS` between 360p and 240p (Ladder.java:38), and in `SOFTWARE_IDS` (Ladder.java:46).
- The `RUNG` regex (SessionService.java:48).
- The health record:
  - `MAX_RUNG_CODE` goes from 6 to 7 (HealthRules.java:38). `RUNGS` follows `QUALITY_IDS` (HealthRules.java:43-44).
  - Append 352p to `RUNG_IDS` (PlaybackHealthService.java:85-86).
  - `qualityOf` falls back to `report.quality()` only for code 0; any code above `RUNG_IDS.size()` throws on
    `RUNG_IDS.get` (PlaybackHealthService.java:304-305). PR 1 adds a bounds check that falls back the same way.
  - The `HealthDtos` javadoc (HealthDtos.java:140).

**Frontend**
- `RUNG_CODES` gains `'352p': 7` (health.js:20). Code 6 stays 240p.
- `SLOW_RUNGS` (ladder.js:8), `BUCKET_OF_RUNG` gains `'352p': 'low'` (playbackChart.js:24-31), and `RUNG_ORDER`
  (healthFormat.js:11).
- Floor-hold qualification today requires `levels[0] === '240p'` (hlsjsEngine.js:746-748). It becomes: the bottom
  level is 352p or 240p and a 360p level exists.
- Comments in hlsjsEngine.js, and the rung-code comment in fixtureServer.js:201.
- The shared fixture frontend/src/test/fixtures/session.json keeps its 240p floor in every PR. The frontend reads rung
  ids and their order, never the ladder rule, and a ladder ending at 240p is still one the server sends (§1). The
  352p floor gets its own focused tests in PR 1 instead.
- The bank needs no change: 352 is within `FRONT_MAX_HEIGHT` 480 (bankFront.js:9).
- The slow-connection card prints the rung id, so it will read "Playing at 352p …" (PlayerOverlays.jsx:33).

**Replay scripts**
- The rung ids in standin.mjs, drive.mjs and analyse.mjs (`RUNG` at analyse.mjs:30; the "240p on screen" line at
  analyse.mjs:390).
- analyse.mjs:299 counts the floor by `/240p/`; it should count the floor id instead.
- **No new ladder era.** `LADDERS.current` in trace.mjs gains `7:` the floor's rate, the same 250k video and 64k audio
  as code 6; today an unknown code falls back to 360p's rate (trace.mjs:90). The ladder names stay `2026-11-12` and
  `current`, so drive-journey.test.mjs:240 and trace.test.mjs:226 are unchanged. This lands in PR 1, which makes
  code 7 readable, with a trace.test.mjs assertion that code 7 equals code 6.
- **The stand-in moves to the 352p ladder** in PR 2c (in PR 2b it would pass 1,300 lines): standin.mjs:73, :79,
  :97-104 and :344; every floor `240p` in standin.test.mjs (about 35 lines); home-replay.md:19 in the same PR, so it
  stays true. Until then the stand-in keeps today's 240p floor, which is still a ladder the server sends (§1).
- analyse.mjs, drive.mjs and their tests (analyse.test.mjs, drive.test.mjs) in PR 2c.
- **Tests that read the server's source** (all in the required Shell check):
  - trace.test.mjs:262-263 asserts the `FLOOR_240` and `LOWER` lines verbatim: PR 2b updates them with the ladder.
  - trace.test.mjs:250-251 asserts `Rung.audioBitrate()`'s rule, and standin.test.mjs:550-587 its body: the body
    stays verbatim, so they hold.
  - standin.test.mjs:586-588 asserts the builder's literal audio arguments and no `-ar`: the builder keeps
    `"-c:a", "aac", "-b:a", Long.toString(rung.audioBitrate()), "-ac", "2"` verbatim, for the floor too.

**Existing backend tests that name 240p or the ladder**
- PR 1: LadderTest:204 (`QUALITY_IDS`); HealthRulesTest:407 and :429 (code 7 passes, 8 is refused);
  PreferencesServiceTest:240 and :249; PlaybackApiTest:363 (the error text); PlaybackHealthSummaryTest:193 (a code-7
  row); frontend health.test.js:1268-1276 (`352p` codes as 7).
- PR 2b: LadderTest, FilmMapperTest, FilmMapperPartsTest:101, IndexDurationAgreementTest:98, StartRungTest,
  SessionServiceTest, TranscodeRealToolsTest (:182 and the rest), FilmServiceTest, FilmsApiTest, PlaylistWriterTest.

**Docs**
- foundation-plan.md:142, :173, :316 and :498 list the quality ids of the API contract: PR 1 (AGENTS.md rule 4).
- foundation-plan.md:250; dev-and-testing.md; home-replay.md:158-160 (PR 2c); home-replay.md:19 (with the stand-in).
- operations.md: the new setting and how to apply it (§7).
- The handover: README.md:164-165 lists "360p and 240p" in the Quality menu, and the slow-connection row (README.md:206)
  quotes the card (a 480p example, so it needs no change: the card prints the rung that is playing). README.md:214 says Auto has a 240p floor and "does not step down to 240p until …". The menu
  will list 360p and 352p side by side. The owner approved the edit (decision 1): PR 2c updates the other two to
  "352p".

## 2. The ffmpeg changes (FfmpegCommandBuilder only)

- **The floor flag:** add `Rung.isFloor()`, true when the rung is not a copy and its video bitrate is at or below
  `FLOOR_VIDEO_BITRATE`. `audioBitrate()` keeps its body as it is (standin.test.mjs reads it). Add
  `FLOOR_MAX_RATE = 300_000` and `FLOOR_BUFSIZE = 500_000`. The 240p fallback floor is a floor too, so it also
  gets x264.
- **The scale filter for an x264 floor** (FfmpegCommandBuilder.java:186), with `H = rung.height()`, never a literal:
  - VAAPI with hardware decode: `hwdownload,format=nv12,scale=w=-2:h=H:flags=lanczos,format=yuv420p`
  - VAAPI with software decode, and SOFTWARE mode: `scale=w=-2:h=H:flags=lanczos,format=yuv420p`
  - The no-split branch takes the same strings (FfmpegCommandBuilder.java:170-171).
- **The floor's output flags** (FfmpegCommandBuilder.java:202-209):
  `-c:v libx264 -preset veryfast -tune film -threads <plan.threads()> -b:v 250000 -maxrate 300000 -bufsize 500000
  -g 9999 -force_key_frames <cuts>`
  - Every other rung is unchanged. The cuts, segments and audio are unchanged.
  - The maxrate is 250k × 1.2, which matches the advertised peak (Rung.java:17, 48-50).
- **Fallback E as configuration:** a new setting `cinefilm.transcode.floor-encoder=x264|vaapi`: default `vaapi`; PR 2b
  was to switch it to `x264`, but C failed the speed gate (means 2.59/2.92/3.06x against 4.0), so it stays `vaapi`.
  - **Where it is resolved:** `FfmpegTranscoder` reads the setting (application.properties, as
    `cinefilm.transcode.mode` is read) and answers a new `Transcoder.floorEncoder()`.
    `mode()` probes only in `auto` mode, and `SessionSettings` is built before any probe runs
    (FfmpegTranscoder.java:42-47), so the setting stays off `SessionSettings`, which is unchanged: its test sites
    do not move. The Transcoder mocks are FilmMapperTest:239 and IndexDurationAgreementTest:88; the hand-written
    fake is `FakeTranscoder` (SessionFakes.java:74), which gains a `floorEncoder` field defaulting to `vaapi`.
  - `SessionManager` passes `transcoder.floorEncoder()` into the plan (SessionManager.java:485). `TranscodePlan`
    keeps its convenience constructors, defaulting to `vaapi` (PR 2a's production default, so
    FfmpegCommandBuilderTest:93 is unchanged), and gains one more for the current 14-argument form, so its 21 test
    call sites (FfmpegCommandBuilderTest, FfmpegCommandBuilderPartsTest, FfmpegTranscoderTest) do not
    change.
  - `vaapi` encodes the floor at `H` with h264_vaapi, scaled as today's rungs are: `scale_vaapi` on hardware
    decode, `scale…,format=nv12,hwupload` on software decode.
  - SOFTWARE mode ignores the setting.
  - **No libx264:** EncoderProbe also reports whether libx264 is listed, and `FfmpegTranscoder` asks it whatever
    the configured mode, except SOFTWARE and UNAVAILABLE: those return before the probe, since the setting means
    nothing there. TranscodeRealToolsTest.java:128 (CI only) builds `FfmpegTranscoder` with a null probe in
    `software` mode, so it cannot throw. In VAAPI mode with `x264` set and no libx264, `floorEncoder()` answers
    `vaapi` and this is logged once.

## 3. Speed proof (an owner-run kit in `scripts/floor-speed/`)

**The trial** (whole ladder, real time multiple; the bank needs about 4×):

- today 6.4×; C-veryfast 4.21×; C-fast 3.79×; C-medium 3.83×; C-medium on GPU-scaled frames 3.91×;
  C-slow 2.87×; C-medium with `-threads 4` 3.11×.
- First segment after a seek: today 0.82 s; C-veryfast 1.37 s.
- E (h264_vaapi at 360) looked much better than today and cost almost nothing: the fallback.

**Order:** PR 2a merged → PRs 2p and 2k (the kit) merged → the owner runs the kit from `main` → §3's gate →
PR 2b merges. The kit builds its own rung lists (below), so it does not need PR 2b's ladder.

**The kit:**

- **Steps, by machine** (the Mac has no Docker; files move by `scp`, in the style of operations.md's auto-check kit).
  Kit inputs are single-file films only. `plans.json`, the CSVs and `times/` hold film paths, so on the Mac they live
  outside the worktree (as the auto-check kit's files do), and the manual says so.
  1. **Server, the owner:** a `docker exec` psql export, per chosen film, with
     `\copy (…) TO STDOUT WITH (FORMAT csv, HEADER)` (the cuts are comma-separated and a path can hold a comma), of
     `media_keyframes.cuts` (segment start times), `media_keyframes.fps`, `media_file.duration_ms`,
     `media_file.path`, height, codec and pixel format, into `~/floor-speed/in/`, one CSV per film named F1, F2 and
     so on. Copied to the Mac.
  2. **Mac:** the command printer, a backend test-scope class run only when its input property is given (skipped
     otherwise). It builds each film's `CutList` with `CutList.parse(cuts, durationMs)` and prints
     `FfmpegCommandBuilder.build` for real plans as `plans.json`, one per run. No hand-written commands. The paths
     are the container's: the source is `/media/` plus `media_file.path` (which is relative to the library root),
     the output is under `/app/cache/floor-speed/<run>/`. Beside `plans.json` it writes one NUL-separated argument
     file per run, so run.sh parses no JSON (the server has no jq). Its unit test reads a sample CSV whose path holds
     a comma and checks the JSON and the argument files against the builder. `plans.json`, the argument files and
     `scripts/floor-speed/run.sh` are copied to the server.
  3. **Server:** `run.sh plans.json`. The cache folder on the host belongs to uid 1001, as does the container, so
     run.sh creates and removes files only inside the container (`docker exec cinefilm mkdir -p …`, `rm …`,
     `rm -rf …`) and reads through the host side of the cache volume (`~/cinefilm-data/cache`).
     - **Own process:** `docker top` lists host pids, while `<run>/pid` holds the pid inside the container, so the
       two cannot be compared. run.sh tells its own ffmpeg by its arguments instead: only the run's own command
       names its output folder `/app/cache/floor-speed/<run>/`. `<run>/pid` is used only to kill it.
     - **Before every run:** it refuses to start while `docker top cinefilm` shows any ffmpeg or ffprobe (the
       credits and keyframe jobs run on schedules), or while free space on `~/cinefilm-data` (the disk Postgres is
       on) is below 10 GB. Then it makes every rung's folder (FfmpegCommandBuilder.java:14-15 needs them, as
       FfmpegTranscoder.java:52-54 makes them today).
     - **Portability:** its tests run on the Mac, so run.sh keeps to bash 3.2 and BSD tools: no `mapfile` (the
       argument file is read with `while IFS= read -r -d ''`). Times come from one `now` function that runs
       `${FLOOR_SPEED_CLOCK:-date +%s.%N}` (GNU date, sub-second, on the server); the test sets
       `FLOOR_SPEED_CLOCK` to its stub and asserts the times in `times/` keep their fraction. The whole loop
       runs under `nice`, so the kit's own polling stays out of the
       encoder's way.
     - **Launch:** it reads the run's argument file into an array and runs
       `docker exec cinefilm sh -c 'echo $$ > "$1"; shift; exec nice -n 10 "$@"' sh <run>/pid <args…>`: the
       container's own ffmpeg, with `LIBVA_DRIVER_NAME=i965` from the compose file. Nice 10 is what live encodes
       run at (`cinefilm.transcode.nice=10`, application.properties:148, applied by ProcessEncoderFactory.java:40-46),
       so the speed is representative.
     - **During the run:** it polls sub-second and writes to `times/` the launch and exit times and when each
       segment file appeared: the floor rung's on whole-film runs, every rung's on seek runs. Once a segment's next
       one has appeared and its time is written, it deletes that segment in every rung, copy rung included, with one
       batched `docker exec cinefilm rm …` per segment step, so a whole film never sits on the disk. Every few
       seconds (not on every poll) it checks `docker top`: any ffmpeg or ffprobe that is not the run's own writes a
       `tainted` flag for the run into `times/`.
     - **The `exit` file** holds `<time> <integer exit code>`. A whole-film run, or a seek run that starts in the
       last segment (it ends at its own exit), counts as ok only with exit code 0. Any other seek run is stopped by
       the kit, so its code is not 0 and is ignored (it may have no `exit` file at all).
     - **Stop:** `docker exec` does not pass signals on, so a seek run is stopped inside the container with the
       shell's own `kill` (the image may have no procps): `docker exec cinefilm sh -c 'kill "$1"' sh <pid>`, the pid
       read from `<run>/pid`. run.sh then waits until `docker top` shows no ffmpeg of the run's own; after a timeout
       (10 s) it sends `kill -9` the same way and waits again. Only then does it run `rm -rf` on the run folder.
     - **Traps:** as replay-rig.test.sh does, `trap 'exit 1' INT TERM HUP`, with the cleanup on EXIT only: stop the
       current run as above and remove its folder. No further run starts after a signal.
     - `times/` is copied to the Mac.
  4. **Mac:** `node scripts/floor-speed/read.mjs plans.json times/` prints the table and the gate's verdict. It maps
     segment numbers to film time from each plan's cuts. A segment counts as finished when the next one appears, as
     SessionManager.java:499 decides; the last segment counts as finished at process exit. Not from `-progress`.
     A run flagged `tainted` is shown as such and given no verdict.
- **Variants:** today (the builder at `vaapi`, given today's rung list with a 240p rung at 250k); C; E (floor encoder
  `vaapi` on the 352p ladder). All three come from the builder. There are no pinned runs: the kit never pins a rung. C-gpu is dropped: the trial put it at 3.91× with
  medium only.
- **Inputs:** at least 3 whole 1080p 8-bit H.264 films (one grainy with lots of motion, one dark, one ordinary), and
  one 10-bit or HEVC file for the software-decode path, which gets a today run and a C run.
- **SOFTWARE mode:** one run of one film in SOFTWARE mode (three x264 rungs), recorded for information only: the
  server runs VAAPI, and SOFTWARE is its fallback.
- **Seek test:** five seeks per film, at 10%, 25%, 50%, 75% and 90% of its duration, each snapped to the cut at or
  before it, for today and C in the same kit run. A seek run's first segment is finished, by the same rule, when
  every rung has its second segment; the run is then stopped. Time from launch to that point. A seek that starts in
  the last segment has no second one: it ends at the process's exit, with exit code 0.
- **Output:** one table of variant × film, labelled F1, F2 and so on, with no titles, and the gate's verdict.
- **Tests** (dev-and-testing.md, the Shell check):
  - `scripts/test/floor-speed.test.sh` runs run.sh against a stubbed `docker` (and a stubbed `df`) and asserts:
    - the `mkdir -p` of every rung folder comes before each ffmpeg call;
    - each segment is deleted once the next has appeared and its time is written;
    - on a seek run, the kill and the wait for the run's own ffmpeg come before the `rm -rf`;
    - a busy container (`docker top` showing ffmpeg) is refused before every run, and so is free space under 10 GB;
    - a foreign ffmpeg or ffprobe appearing mid-run writes `tainted`, and the post-kill wait ignores it;
    - the stop uses the in-container `kill`, then `kill -9` after the wait's timeout;
    - INT, TERM and a normal EXIT each kill the run's pid and remove the run folder, and no further run starts after
      INT;
    - it runs under bash 3.2 with the clock command stubbed.
  - **End to end:** the stub `docker` writes segment files into a temporary host cache folder on a schedule, run.sh
    writes `times/`, and read.mjs reads that real output with the run's `plans.json`; the test asserts the segment
    times and the verdict.
  - `node --test` covers read.mjs (mapping segments to film time from `plans.json`, the finished-by-next rule, the
    last segment at exit, the slowest 120 s window, the mean, the first segment, the verdict, and no verdict on a
    tainted run), through PR 2p's own wrapper `scripts/test/floor-speed-read.test.sh`, built like
    replay-rig.test.sh with an expected test count and a time budget (run-all.sh picks up every `*.test.sh`).

**Gate for C** (owner decision 6), all of these:

- the whole-film mean is 4.0× or more on every 8-bit H.264 film. On the software-decode film C passes if its mean
  is at least 4.0×, or at least 95% of today's own mean on that film (a 5% tolerance for run-to-run noise);
- the slowest 120 s window of film time is 2.0× or more, on every film. The trial's mean for C was 4.21×, so a 4.0×
  window would almost surely fail; a slow stretch only delays the bank's fill, and a live viewer needs the encoder
  ahead of real time;
- the first segment after a seek is checked per paired seek: for every seek, C's time minus today's is 1.0 s or less.
  The median of those differences is printed for information only and is not a check.

If C fails, the floor ships as E: PR 2b merges with the default left at `vaapi`.

## 4. The gearing plan

- Its "floor = lowest rung by position" holds. Nothing in the gearing plan or in today's player needs 240 lines; the
  only height rules are uniqueness and the bank's 480 cap.
- Its rules and examples name "240p" and "360p" as the floor pair. The build must treat these as lowest and
  second-lowest by position, never as ids.
- Its γ examples assume the floor's fragment sizes. The bitrate is unchanged, so they hold.
- Its floor rule and strict floor test stay as they are, and the floor hold stays, until its replays run with the
  new floor (owner decisions 2 and 3).
- The floor-hold change here and the gearing work: whichever lands second rebases onto the other.

## 5. Cache

Nothing persistent needs invalidating:

- Segments live under `<cache.dir>/hls/<session>/<rung>/` (SessionManager.java:88-94, 159).
- All of `hls/` is deleted at startup (SessionManager.java:110-120).
- Sessions expire after 10 minutes.
- The frontend holds no segments in persistent storage.
- A saved "240p" choice stays a valid id, but on a film taller than 352 lines the menu no longer lists 240p: the
  player falls back to Auto (`resolveQuality`, ladder.js:28-31), and a request pinned to 240p gets "Quality not
  available for this film" (SessionService.java:153-157). No mapping from 240p to 352p is added.

## 6. PRs (estimates already include the 1.5–1.9× by which past estimates ran low)

Every PR runs the gates in CLAUDE.md and `bash scripts/test/run-all.sh` (the Shell check).

1. **PR 1: the 352p id is readable everywhere** (about 400–500 changed lines). Everything in §1 except the ladder
   rule and the later replay and docs work; it includes the floor-hold qualification, fixtureServer.js, trace.mjs's
   code 7 and foundation-plan.md:142, :173, :316 and :498. Released and deployed alone first.
   - Tests (and the existing ones listed in §1): HealthRules accepts 7 and refuses 8; a stored code 6 still reads
     as 240p; `qualityOf` reads code 7 as 352p and falls back to `report.quality()` for a code past the list;
     RUNG_CODES and the chart bucket; trace.mjs's code 7 equals code 6; PreferencesService and the API error text;
     the floor hold qualifies with 352p or 240p at the bottom.
2. **PR 2a: the floor-encoder switch** (about 600–850). `Rung.isFloor`, the builder's x264 floor path, the setting
   with its default at `vaapi` (so production encodes exactly as today), `Transcoder.floorEncoder()`, the
   EncoderProbe libx264 check, operations.md.
   - Tests: FfmpegCommandBuilderTest checks exact arguments for VAAPI hardware decode, VAAPI software decode and
     SOFTWARE × (x264, vaapi), a 240-line x264 floor, E on software decode (`scale…,format=nv12,hwupload`), the
     single-rung case, and that no other rung changes; FfmpegTranscoderTest and EncoderProbeTest check the probe in
     every mode and x264 set with libx264 missing (answers `vaapi`, one log line).
3. **PR 2p: the kit's printer and reader** (about 600–850). The test-scope printer (CSV in; `plans.json` and the
   NUL-separated argument files out) and its test, including the sample path with a comma; `scripts/floor-speed/`
   read.mjs, its `node --test` tests and their wrapper `scripts/test/floor-speed-read.test.sh`. Split from PR 2k,
   which with them would pass 1,300.
4. **PR 2k: the kit's run script** (about 750–1,000). `scripts/floor-speed/run.sh`; floor-speed.test.sh with the
   end-to-end test (which uses PR 2p's read.mjs); `scripts/floor-speed/*.sh` added to the ShellCheck line
   (.github/workflows/ci.yml:378-379); the kit's steps in a short manual section of dev-and-testing.md.
5. **PR 2b: the floor at 352** (about 700–1,000). The ladder rule, the default to `x264` (not done: see Outcome), the existing backend tests
   of §1, and trace.test.mjs:262-263.
   - Outcome: C failed the speed gate on the server (whole-film means 2.59/2.92/3.06x against the 4.0 bar), so PR 2b
     ships as E, with the default left at `vaapi`.
   - New tests: LadderTest boundaries (non-copy 352, 353 and 354; copy 241, 352 and 353); TranscodeRealToolsTest
     checks the 352p floor at every segment.
   - Merged only after §3's gate.
6. **PR 2c: the replay on the new floor, and docs** (about 550–800). The stand-in's 352p ladder with every floor
   `240p` in standin.test.mjs and home-replay.md:19; analyse.mjs and drive.mjs and their tests;
   foundation-plan.md:250, dev-and-testing.md, home-replay.md:158-160; the handover's Quality wording and
   README.md:214 (the slow-connection card row needs no change) updated to "352p" (decision 1). Merged before PR 2b's release is tagged.

## 7. Release and rollback

- The owner tags the releases. PR 1's release is **deployed** before the one carrying PR 2b: the automatic
  rollback goes to `~/cinefilm/.previous-version`, the last deployed tag, so that must be an image that reads
  code 7.
- If the speed falls short in the field: set `CINEFILM_TRANSCODE_FLOOR_ENCODER=vaapi` in `~/cinefilm/.env`, then
  recreate the container (a restart does not reread `.env`; compose needs `CINEFILM_VERSION`, as operations.md:315
  sets it):
  `cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d cinefilm`.
  That gives E with no image change. operations.md says this.
  (C failed the speed gate on the server, with means of 2.59/2.92/3.06x against the 4.0 bar, so PR 2b ships as E
  with the default already `vaapi`: this rollback step does not apply.)
- Otherwise, roll back to the PR 1 image. Never roll back past PR 1 once code 7 has been recorded: the code before
  PR 1 throws on code 7 (PlaybackHealthService.java:305).

## Owner decisions

The owner chose the recommendation on every question.

1. **Label:** the floor shows as "352p" in the menu, the pill and the slow-connection card. PR 2c updates the
   handover's Quality wording to match; the card row (README.md:206) is a 480p example, and the card prints the rung that is playing, so it needs no change.
2. **Floor hold:** Auto keeps holding 360p for now. The gearing plan reworks it; revisit after its replays.
3. **Gearing plan:** its floor rule and strict floor test are not relaxed yet. Decide after the replays run with the
   new floor.
4. **Height:** 352 lines.
5. **Speed kit:** in `scripts/floor-speed/`, built in PRs 2p and 2k with tests.
6. **Speed gate:** a whole-film mean of 4.0× or more, and no 120 s window below 2.0×. On the software-decode
   film, where today itself may not reach 4.0×, the planner added a 5% noise tolerance: C passes at 4.0× or at 95% of
   today's mean there, whichever is lower.
7. **SOFTWARE mode:** `-tune film` and lanczos apply to the floor only.
