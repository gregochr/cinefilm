# Forced subtitles: find the files at the wrong speed from the soundtrack — plan

Status: plan, 2026-11-26, written at the owner's request ("Yes, do that") after 3e ended unproven
(`soundtrack-confirm-plan.md`, "Result: 3e ends"). Measure first (planner and owner, no PR). Build only if every
gate passes.

**Result (2026-12-07): step 1 passed; step 2 failed G1 and passed G2 and G3. By the rule above the plan ended, and
the owner chose to build it anyway** (decision 5, "Owner decision to build"). The build is planned in "Build".

## Why

Since v0.11.5 the server retimes each OpenSubtitles file by the frame rate it states
(`subtitle-frame-rate-plan.md`). Where that rate is wrong, the file still drifts: it starts near sync and ends
minutes out. The owner sets no rate (owner, 2026-11-25, and again 2026-11-26: "3e-R only, no control"). So the
only way such a file is found is from the film itself.

3e tried to confirm a file to 300 ms from the speech maps and could not. This asks a much coarser question that the
maps do answer: **does the file fit the speech far better about 4% faster or slower than it plays now?** A file 4%
off is minutes out by the end of a film, so the gap is large where it exists.

It covers forced files only: their cues lie on foreign speech, which the maps label. Full subtitles are not
covered.

## The measure (frozen now)

For a forced file with 8 or more cues, its cues as the server plays them (original cues × `retimed_by`, or × 1),
its offset c and its film's `tiny` speech map (3d's kit, `soundfit.py`):

- For k in {1, 23.976/25, 25/23.976}, a cue at t is placed at k·t + c. The k ≠ 1 tries are the one-step slip
  between a 25 fps and a 23.976 fps release, either way.
- **f(k)** is the share of the cues' time over speech labelled foreign, at the offset in c ± 2 s (100 ms steps) where
  foreign minus English speech under the cues is highest.
- k̂ is the k ≠ 1 with the larger f. **The file is flagged as at the wrong speed by k̂** when f(k̂) ≥ 0.20 and
  f(k̂) − f(1) ≥ 0.12. Otherwise it is not flagged.

Nothing else is tuned. The labels are the kit's `LABEL_DEFAULTS`.

## What the design data shows (half A, planner, 2026-11-26)

The two numbers were set on this data, so it proves nothing on its own. 26 half-A files have 8 or more cues
(`pin-tiny.json`; scratch script `d1.py` on the kit).

- **The 9 files the server has since retimed, on their cues from before the retime.** The measure flags 5, each in
  the direction the server applied: Hitman (f 0.00 to 0.49), Jack Ryan (0.03 to 0.41), Inferno (0.08 to 0.46),
  Captain America (0.01 to 0.23) and Severance (0.08 to 0.28). It misses 1917 (0.03 to 0.09). A Brilliant Young
  Mind, Batman v Superman and A Most Wanted Man show little or no foreign speech under their cues at any k (f at
  most 0.05), so they cannot be flagged either way.
- **The 9 retimed files as played:** none is flagged.
- **The 17 files not retimed (they play as they always have):** 2 are flagged, Bridge of Spies (0.03 to 0.25) and
  The Brutalist (0.16 to 0.31). They are the two files that the 25 Nov check found drifting and the server did not
  retime. Among the other 15, the largest gain at k̂ is 0.02.

## Proof (all before any build; any failure ends this plan)

### Step 1: ear checks (owner)

On design files, to learn whether a flag means what it says:

1. **Bridge of Spies**, late: "Right breast." plays at 2:01:41. If the file is 4% slow, the line is spoken about
   5 minutes earlier, near 1:56:50.
2. **The Brutalist**, late: "I love you." plays at 2:53:05 and 2:53:23. If the file is 4% slow, they are spoken
   near 2:46:10. The film has an intermission, so a cut the file was not made for is the other possible cause.
3. **A Most Wanted Man**, late (not flagged; the 3e-R review saw a weaker whole-file fit after its retime): "I'm
   stuck in traffic." plays at 1:45:02.

Each answer is recorded here. Files 1 and 2 pass only if the line is heard near its 4% position (1:56:50,
2:46:10). If either plays right as it is, or is wrong but not near that position (another cause, such as a
different cut), the flag is wrong on design data and this plan ends. File 3 is reported, not judged.

### Step 2: the held-out set (half B and the evaluation list)

Half B was never scored by 3e or by the 25 Nov check. It is part of 3e's design set, so 3d's fits of it at
k = 1 exist, but they were not looked at for this plan, and the measure and its numbers were frozen from half A
alone. 34 of its forced files have maps on the server already (the
kit's `run2/maps`). Half A gave only 2 flags as played in 26 files, so half B alone is likely to give too few for
G2. The held-out set is therefore **half B and the forced films of 3e's 80-file evaluation list** (unspent; 3e has
ended), fixed now, before any score. The owner maps the list's films (3d's kit, nice 19) and runs one read-only
query for every held-out file's `retimed_by` and stated rate. Then, once, on the held-out files with 8 or more cues:

- **G1, coverage of known slips.** The set is every held-out file the server retimed (8 or more cues). On its cues
  from before the retime, the measure must flag at least 50% of the set, and every flag must be in the direction the
  server applied. (Half A: 5 of 9, 56%, all in the server's direction. The other 4 lie on little foreign speech.)
  This is a coverage bar, not a precision bar: a file the measure cannot see is a miss, never a pass.
- **G2, no false flags.** Every held-out file flagged as played is ear-checked by the owner at its last cues, as in
  step 1. A flag is right only if the line is heard near its 4% position in k̂'s direction. At most 1 in 10 flags
  may be wrong (with fewer than 10 flags, none): heard to play right, out for another reason, or out the other way.
  A flag on a file the server retimed is checked the same way. This is the risk that matters: a wrong flag would put
  a file minutes out.
- **G1 trusts the server's retime.** Its stated rate is right for most files but not all, so a G1 miss or hit may
  rest on a wrong rate. One rule, fixed now: a G1 file that is also flagged as played, and heard out in that k̂'s
  direction in G2, was retimed by a wrong rate, so its G1 hit counts as a miss. No file is dropped from G1's set
  after the scores are seen.
- **G3, noise.** Half B's own decoys (cross-film and shuffled cues, built by the kit's `build_decoys` and never
  scored) are measured with their cues as the source file plays them, on the decoy's map. At most 5% may be
  flagged. (Half A's 72 decoys: 62 have 8 or more cues, and none is flagged; the largest f at k̂ is 0.19. Scratch
  script `g4a.py`.)
- **Enough files.** G1 needs at least 5 files in its set, G2 at least 3 flags, G3 at least 50 decoys with 8 or
  more cues from at least 10 films (step 1's two files don't count:
  they are design data). If the held-out set gives fewer, the plan ends unproven.

The numbers and the files heard are recorded here.

### Results

**Step 1 (owner, by ear, 2026-12-06): passed.**

1. Bridge of Spies: nobody speaks at 2:01:42 when "Right breast." shows; foreign speech near 1:56:50. Out by 4%, as
   flagged.
2. The Brutalist: nothing spoken at 2:53:05; the two lines are heard at 2:46:16 and 2:46:33, 17 s apart, as 4% slow
   predicts (18 s in the file). Out by 4%, as flagged.
3. A Most Wanted Man (reported): "Sorry Dad." shows about 2 s before the foreign speech at 1:45:01. A small offset,
   not a slip; rightly not flagged.

**Step 2 (2026-12-07): run once.** The ten films of the evaluation list with no map were mapped first (`tiny`, nice
19, none failed). The measure was rebuilt from this section's definition (scratch kit `drift.py`) and checked before
any held-out score: on half A it gives exactly the design numbers above (G1 5 of 9, 2 flags in 26 files, 62 decoys
with 0 flagged and the largest f at k̂ 0.19). The design set, and so the decoys, is the 65 files that had maps when the
halves were pinned (`pin-tiny.json`): rebuilt from them, half A's 72 decoy specs equal the pinned ones. The held-out
set: 119 files (105 with 8 or more cues).

| Gate | Outcome | Numbers |
|---|---|---|
| G1, coverage of known slips | **fail** | 13 of 43 retimed files flagged on their cues from before the retime (30%, bar 50%); every flag in the server's direction. Most misses have little foreign speech under their cues (f at k̂ below 0.10) |
| G2, no false flags | pass | 3 flags as played, all heard right by the owner: Conclave (4% slow; heard near 1:42:16, shown 1:46:38), Krampus (4% slow; the grandmother's German near 1:09:41, shown 1:12:40), The Expendables (4% fast; nothing spoken at 1:18:56, speech at 1:22:18) |
| G3, noise | pass | 83 half-B decoys with 8 or more cues, from 30 films: 0 flagged; the largest f at k̂ 0.31 |
| Enough files | ok | G1's set 43, G2's flags 3, G3's decoys 83 from 30 films |

Over both steps: 5 flags as played, all 5 heard right; 0 of 145 decoys flagged.

**The Expendables' picture carries burned-in English subtitles** (the owner, 2026-12-07: "Fire" shows in the image at
1:22:18). Its owner's `.srt` is a second, 4% fast copy of them; the right fix is no forced file at all (the owner
removes it and marks the film's forced need "not needed"). The drift check cannot see burned-in subtitles.

## Coverage: a speech-based variant (measurement, pre-registered 2026-12-07)

The owner asked whether the two in three slips the measure cannot see can be seen ("Coverage first"). The misses have
little speech labelled foreign under their cues at any rate: the language labels, not the speech, are thin. Speech
itself (any language) is far denser in the maps, and a 4% slip moves a film's later cues minutes away from it. This
section is written and committed **before any score of these variants is seen**.

**Data.** Every forced file on a single-part edition whose media file has a `tiny` map and that has 8 or more cues
(135 files, 121 films, 2026-12-07 export), leaving out the 5 files heard wrong (Bridge of Spies 60, The Brutalist
166, Conclave 81, Krampus 117, The Expendables 19): 130 files. Each file as played is an **original**; its cues
scaled by 23.976/25 and by 25/23.976 (about t = 0, as a real slip) are two **slipped copies**, each with a known
direction. The films are split once, seeded (seed 7, sorted film ids, shuffled, first half **design**, the rest
**test**).

**Variants** (k, c, the ±2 s search at 100 ms and k̂ as in "The measure"; s(k) at the best offset for k):

- **S1, cover:** s(k) is the share of the cues' time over speech of any label (`Timeline.pa`).
- **S2, starts:** s(k) is the share of cue starts with speech within ±200 ms (`Timeline.pd`).
- A file is flagged in k̂'s direction when s(k̂) − s(1) ≥ T.

**Tuning, on the design half only.** For each variant, T is the smallest value (0.01 steps) at which at most 2% of the
design originals are flagged. The variant with the higher share of design slipped copies flagged in the right
direction is chosen (S1 on a tie). The chosen variant and its T are then written here and not changed.

**The test half, once:**

- **C1, coverage:** at least **60%** of the test slipped copies are flagged in the right direction, and more than
  the foreign measure flags of the same copies. A flag in the wrong direction counts as a miss.
- **C2, wrong direction:** at most 2% of the test slipped copies are flagged the wrong way.
- **C3, originals:** at most 3% of the test originals are flagged. Every flagged original is heard by the owner as
  in step 1; at most 1 in 10 may be heard right (with fewer than 10, none). A flag heard wrong is a found slip, not
  an error.
- **C4, decoys:** at most 5% of half B's 92 decoys (as built in step 2) are flagged.
- **Reported, not judged:** the real slips (the 52 retimed files of G1 on their cues from before the retime; seen
  data), and the union of the chosen variant with the foreign measure on the test half.

**Tuned (design half, 66 files from 58 films, 2026-12-07):** S1 needs T 0.30 and flags 27 of 132 slipped copies
right (20%), 1 the wrong way; S2 needs T 0.23 and flags 63 of 132 right (48%), 3 the wrong way; 1 of 66 originals at
each T. **Chosen: S2, T = 0.23**, frozen.

If every gate passes, the build uses the chosen variant (with the foreign measure beside it if the union is
reported higher with no extra wrong flag). If any fails, the build uses the foreign measure as measured in step 2.

**Test half (run once, 2026-12-07): every gate failed.**

- C1: 36 of 128 slipped copies right (28%; bar 60%); the foreign measure 31 (24%).
- C2: 10 of 128 the wrong way (7.8%; bar 2%).
- C3: 5 of 64 originals flagged (7.8%; bar 3%): Air Force One (37), Apocalypse Now (44), Avengers: Endgame (53),
  Creed III (83), Spy (149). Not sent to the owner's ear: with C4 at 15% these flags are not believed.
- C4: 14 of 92 decoys flagged (15.2%; bar 5%).
- Reported: real slips, S2 19 of 52; with the foreign measure beside it 28 of 52.

The design half's 48% did not hold out of sample (28%), and speech alone lines up with a wrong file far too often.
**The build uses the foreign measure as measured in step 2.** The files it cannot see (about two in three slipped
ones) stay uncaught; raising that needs a signal other than the speech maps.

## Build (planned 2026-12-07; each PR at most 1,500 changed lines)

What the build can promise, from step 2: it finds about **one slipped file in three** (G1, 30%), and every flag heard
so far was right (5 of 5 as played, 0 of 145 decoys). It never sees burned-in subtitles
(`burned-in-subtitles-plan.md`: both tests failed; they stay found by hand).

**The measure is the one measured, unchanged.** Same maps (`tiny`, the kit's pipeline and pinned wheels), same labels
(`LABEL_DEFAULTS`), same three k, same search, same two numbers. Anything else would be a new, unproven instrument.

**What it runs on.** Every forced download (origin `OPENSUBTITLES`) with 8 or more cues on an edition whose media
file has a current speech map. The owner's own files (origin `FILE`) are not measured: the retime never rewrites them
(`subtitle-frame-rate-plan.md`), and the only `FILE` flag so far, The Expendables, was a burned-in copy. The cues
measured are the download's **original × its played k**: the k it plays at without any drift fix. That is 1 on an
`OFF` or `OFF_FITS` row, on a row whose `retime` is not yet decided, and when the stated or the film's rate is unknown;
otherwise the stated k, `FrameRateRetime.factor`. The offset is the current one. The measure never runs on
drift-corrected cues, so a fix cannot undo itself on the next run. A result is kept per (cues hash of the original,
played k, offset, map id) and made again when any of them changes: the measure searches only ±2 s around the
offset, so a new fitted offset can change the answer. The offset counts only while the row plays without the drift
fix. The fix's own rewrite resets the offset, and an offset fitted after it belongs to the corrected cues, so it
neither makes the flag stale nor is measured (counting it would undo the fix and redo it, run after run). A row whose `retime` is not yet decided and whose
stated k is not 1 is not measured until the retime decides it, since its played k is about to change. Each flag stores
the played k it was measured at, and `drift_k` applies only while the row's played k still equals it; otherwise it is
ignored until the measure runs again.

**What a flag does (owner: automatic).** A flag stores `drift_k` (23.976/25 or 25/23.976) on the download, and the
retime puts its cues at original × stated k × `drift_k` (on an `AUTO` row the played k is the stated k). All five files flagged as played had a stated k of 1 (no
stated rate, or one matching the film), which today's retime never touches, so `SubtitleRetimeService` changes:
- `findRetimeCandidateIds` also returns rows with `drift_k` set.
- With `drift_k` set (and applying, above), the target is the flag's stored played k × `drift_k`; an unknown stated
  or film rate no longer leaves the row alone. That target is what is compared with `retimed_by` (so a second run finds it equal
  and does nothing) and what is written to it. The original is kept once, as today: never scaled twice.
- `retime` null, a stated k of 1 and `drift_k` set go through the same first decision as any other row:
  `timingSetByHand`, then `OffFitsRule`. `OFF` and `OFF_FITS` rows are never rewritten for drift.
- **The owner's timing wins.** A row whose timing the owner set (an OWNER offset or a verification,
  `timingSetByHand`) is not rewritten for drift: the rewrite would wipe both (`changed()` resets the offset and the
  verification). The Admin shows the flag with "not corrected: your timing".
- The rewrite itself is today's: the offset resets to 0, the checks are made again.

**The switch,** `cinefilm.subtitles.drift`: `off`; `report` (measure and show, rewrite nothing; the default until the
first full run is checked); `auto` (flag and fix). After the first full run under `report`, its flags are compared
with step 2's: the four OpenSubtitles files heard out (Bridge of Spies 60, The Brutalist 166, Conclave 81, Krampus
117) must be flagged in the heard direction, and any other flag is heard by the owner as in step 2 before `auto` is
set. A flag heard wrong stops the switch at `report`.

**The Admin** (the forced download's row): "Drift check: plays 4% slow, corrected" (or "fast"); under `report`, or on
an `OFF`, `OFF_FITS` or owner-timed row, "plays 4% slow, not corrected" with the reason. "Undo" sets the download's
`drift` to `OFF`: `drift_k` is ignored from then on, the row goes back to its stated k at once (by the same rewrite or
restore), and no later run sets it again. No line when not flagged.

**Speech maps on the server.** The kit's map maker runs on the server, unchanged in what it computes:
- The runtime image (`eclipse-temurin:25-jre`, now Ubuntu 26.04, whose apt `python3` is newer than the kit's 3.12)
  gains a standalone CPython 3.12 (python-build-standalone, pinned by URL and SHA-256, unpacked under
  `/app/speechmap/python`), a virtual env built from it and installed from a hash-pinned lock (the kit's
  `faster-whisper` 1.2.1 lock, `--require-hashes`, cp312 wheels), and the `tiny` model files, fetched at image build
  and checked by SHA-256. The build fails if that python is not 3.12. No network at run time. (As planned, this said
  Ubuntu noble with apt's `python3`; the base image moved to 26.04 before D2a was built. The `Dockerfile` is the
  record.)
- The backend starts it as a child process per media file (`nice -n 19`, one at a time, a timeout of 3 hours of wall
  time), reading the file it would play. It starts only when `PlaybackGuard.check()` passes; while the child runs, the job
  calls `check()` every 5 s (one indexed query) and, on `Busy`, destroys the child (forcibly after 10 s), keeps nothing of its output, and
  tries the film again later.
- The map (stretches with start, end, Silero probability, p(en), no-speech probability) is stored per media file with
  its `size_bytes` and model name; a replaced file is mapped again.
- Only media files with a forced download are mapped, newest download first. Expect 10 to 30 CPU minutes a film at
  nice 19; the first run over the library is days of background time, done once.
- **Parity, before `report` is trusted:** two films the kit mapped (Bridge of Spies, Conclave) are mapped by the
  server; their stretches must equal the kit's maps (same wheels, same model, same input). A difference stops the
  build there.

**PRs, in order** (sizes are estimates with tests; past backend PRs came out 1.5–1.9× the estimate, so each is aimed
at about 800):

1. **D1, the measure** (about 600). A pure class (cues, offset, map stretches in; f(1), f(k̂), k̂, flagged out), ported
   from the kit's `drift.py` and the parts of `soundfit.py` it uses. Tests: hand-built maps for each branch (fewer
   than 8 cues, the two thresholds at and just under, both directions, offset search edges), and a golden test on cue
   times and map stretches only (no cue text: the repo is public) for three real files whose kit results are known.
   Before merge, the planner runs it on all 105 held-out files and half A and requires the kit's flags exactly.
2. **D2a, the map maker in the image** (about 800). The Dockerfile changes, the lock, the map maker (from the kit's
   `speech_map.py`, emitting the map as JSON on stdout) with its Python tests run in CI's Shell job.
3. **D2b, maps stored** (about 900). The map table and migration, the job that picks media files, the child process
   with its timeout and `PlaybackGuard` polling, and their tests. Runs only when the switch is not `off`.
   *As built, part 1 (the table):* `speech_map` (V41: one row per media file and model, `source_size` = the file's
   `size_bytes` when mapped, `stretches`/`versions`/`settings` as JSON text, unique on file and model, rows go with the
   file). `SpeechMapRepository.findDue` lists every original file of an edition that has a forced OpenSubtitles download
   and no current map, newest download first. `SpeechMaps.current(id)` returns the current map's `List<SpeechStretch>`
   for D3a.
   *As built, part 2 (the job):* `SpeechMapJob` is started hourly by `SpeechMapScheduler` on a thread of its own, and
   the scheduler is a bean only when `cinefilm.subtitles.drift` is not `off` (default `off`; `report` and `auto` get
   their meaning in D3a) and the scan schedule is on. A failed file (non-zero exit, bad JSON, timeout, not on disk) is
   left alone for 6 hours unless its size changes (in memory, as in the credits job); a child stopped for playback
   leaves no trace. Paths are `cinefilm.subtitles.speech-map.python|script|model-dir`, defaulting to
   `/app/speechmap/...`. The container's `mem_limit` is 2g with a 512 MB heap (`deploy/docker-compose.yml`); the map
   maker peaks near 620 MB, so a map and a transcode together are tight.
4. **D3a, the check and the fix** (about 900). The result table, `drift_k` and `drift` on the download, the job that
   measures, the `SubtitleRetimeService` changes above, the switch. Built in two PRs: the check, then the fix.
   *As built, part 1 (the check):* V42 (`drift_check`, one row per download with the key: cues hash of the original,
   played k, offset, map id and size; `drift_k`, `drift_played_k` and `drift` on `subtitle_sidecar`). `DriftCheckJob`
   (nightly 07:30, on `timingCheckExecutor`; in `auto` a run that flagged something starts the retime at once) visits
   every present forced OpenSubtitles download with 8 or more cues through `DriftCheckService`, under the library lock.
   It measures only an edition with **one** original file (a split edition is skipped, as in the measurement), with that
   file's current map, and only while the row really plays at its played k (`DriftRule.playedK`; a row waiting for the
   retime to catch up, or already corrected, is left as it is). The offset is the row's `offset_ms` (the applied fit, or
   the owner's, as the kit's `candidate_ms` took it). A row with `drift` OFF is never measured. The switch's default is
   now `report`: it also starts the speech map job and the nightly check; nothing is rewritten until part 2.
   *As built, part 2 (the comparisons):* a drift-corrected download is compared as served in the timing fit and the
   forced-download check (`RateComparison.Side.driftFixed`), so a fit after the fix belongs to the corrected cues and an
   unknown stated rate still gets a verdict; `subtitle-frame-rate-plan.md` "How two files are compared" notes the exception.
   *As built, part 2 (the fix):* `SubtitleRetimeService` applies a flag only in `auto`, when the row still plays at the
   k it was measured at (`drift_played_k`), `drift` is not OFF and the owner's timing is not on the row: the target is
   `drift_played_k` x `drift_k`, compared with and written to `retimed_by`, from the kept original, so a second run
   finds it equal. An unknown rate no longer leaves a flagged row alone, and a null-retime row with stated k 1 goes
   through `timingSetByHand` then `OffFitsRule`. OFF and OFF_FITS rows are never rewritten for drift. In `report` or
   `off` a corrected row goes back to its stated k, except one whose timing the owner has since set, which is left as it
   is when only the switch leaves `auto` (the owner's timing wins). The owner's own Undo (`drift` OFF) puts such a row
   back at once, by the same rewrite or restore, which clears the offset and verification set on the corrected cues. A
   flag whose target is exactly 1 leaves the original cues with no `retimed_by`; that row still counts as corrected.
   The retime's candidates include rows with `drift_k`.
5. **D3b, the Admin** (about 600). The line, its reason, the undo route, backend and frontend.
   *As built:* `SidecarDto.drift` (`DriftDto`: SLOW or FAST from `drift_k` below or above 1, a whole percent with halves up, corrected, reason) comes from `DriftLine`, which reads `DriftRule` and tests the reasons in the retime's order: UNDONE, REPORT_ONLY (the switch is not `auto`), YOUR_TIMING, RETIME_OFF, FITS_AS_IS, else PENDING. It is null for an owner's file, a full download and an unflagged row, and for a flagged row whose flag no longer applies (it no longer plays at `drift_played_k`) unless the owner undid it (UNDONE is tested first, and a row is shown as corrected only while its flag still applies). `POST /api/admin/subtitles/{id}/drift-undo` sets `drift` OFF and calls `SubtitleRetimeService.applyDriftUndo`, the same per-row path as the retime route, under the library lock, so the row is put back at once; under `cinefilm.subtitles.retime=restore` it restores the original cues instead (`RetimeMode.RESTORE`), as the retime route refuses an "on" then; it is idempotent, 400 for a row that is not a flagged forced download, 404 for an unknown id. The line and an "Undo" button sit in Film detail's Fix… panel, where the download's other per-file tools are (Admin's Subtitles page no longer lists files); Undo has no confirming step, as "Don't retime" has none, and is not offered once undone. There is no way back from Undo.

Then a release, the parity check and the `report` run, then the owner's ears on any new flag, then `auto`.

**Released and run (v0.14.0, 2026-12-10; read-only queries the owner ran, 2026-12-15):**
- **Maps:** every media file of an edition with an OpenSubtitles forced download is mapped (none left).
- **Parity: passed.** The server's maps of the two kit films equal the kit's (`backend/src/test/resources/drift/`),
  compared by count, the sums of `start_ms`, `end_ms`, `vad_p`, `p_en` and `no_speech_p`, the number of stretches
  with `p_en`, and the last stretch field by field:

  | Film | Stretches | Σ start | Σ end | Σ vad_p | With p_en | Σ p_en | Σ no_speech_p |
  |---|---|---|---|---|---|---|---|
  | Bridge of Spies | 1564 | 6274301464 | 6277465512 | 1257.593946 | 979 | 845.272522 | 58.644760 |
  | Conclave | 1064 | 3212829744 | 3215114420 | 850.291366 | 725 | 452.038800 | 54.643546 |

- **The `report` run** (11 to 14 Dec): 148 downloads measured, 8 flagged, every flag `SLOW_TO_FAST` with
  `drift_k` 0.959 (plays 4% slow). The four OpenSubtitles files heard out in step 2 are all flagged in the heard
  direction: Bridge of Spies (60), The Brutalist (166), Conclave (81), Krampus (117).
- **New flags, to be heard before `auto`** (f(1) → f(k̂)):
  - The Second Best Exotic Marigold Hotel (199): 0.000 → 0.664.
  - The Martian (194): 0.000 → 0.425.
  - Captain Phillips (220): 0.150 → 0.323.
  - Patriots Day (212): 0.079 → 0.294, flagged **as played at 0.959**: it is already retimed for its frame rate
    (`retime` AUTO), so the flag asks for 0.959 × 0.959 ≈ 0.920 in all. No single frame-rate step gives that, so
    it is heard first. If it plays right as it is, the flag is heard wrong and the switch stays at `report`.
- **Patriots Day, heard by the owner (2026-12-15): the flag is wrong.** The app pitch is spoken, and subtitled in
  the picture, at 18:42; the download's line shows at 19:01, 19 s late. The flag would have moved it to 18:14, 28 s
  early. The download is out, but by about 1.7% or a fixed 19 s (another release, likely), not by a frame-rate step.
  By the rule above, **the switch stays at `report`**. The film's foreign lines are burned in, so the owner marks it
  Not needed. The amendment below is the owner's answer.

## Amendment 1: flag only files at their original speed (owner, 2026-12-15)

**What changes.** The check measures a download only while it plays at its original speed (played k exactly 1:
retime OFF or OFF_FITS, or a stated k of 1). A download the stated-rate retime has scaled is not measured, and a
flag already stored on one no longer counts. So a flag can only move a file one frame-rate step from the speed its
author made it at. It can never stack a second step on a retime, which is what Patriots Day's did (0.959 × 0.959).

**This sets the pre-registered stop aside, by the owner's decision.** "The switch" says that a flag heard wrong
stops it at `report`, and G2 kept retimed files in scope ("A flag on a file the server retimed is checked the same
way"). Narrowing what is flagged after a flag has failed is an override of that rule, not an answer within it,
as decision 5 overrode G1. The rule is fitted to one heard failure.

**The evidence, honestly counted.**
- **Not new evidence:**
  - The four files heard in step 2 (Bridge of Spies, The Brutalist, Conclave, Krampus) were the run's required known
    answers.
  - Bridge of Spies and The Brutalist are step 1's design data, which step 2 does not count.
- **New, out-of-sample evidence:** the run's four other flags. One (Patriots Day, the only flag on a retimed file)
  was heard wrong. Three are not yet heard.
- **So the bar for `auto` is those three new files**, all heard right. It is not "7 of 7".

**What it costs.**
- **Files with a wrong stated rate.** A download whose stated rate is wrong (labelled 23.976 but made for 25, say) is
  retimed by the stated-rate rule. The check could have caught that with a flag back to 1, and no longer can. None
  appeared in the run. Those files keep the Fix panel's "Don't retime", as today.
- **How many files drop out:** the run did not report how many of the 148 measured downloads are retimed. D4's PR
  description gives the owner a read-only query that counts them.
- **Undone rows on retimed files.** An undone flag on a retimed row loses its Fix panel line ("you undid it"), and
  pressing Undo there again answers 400 instead of succeeding. Neither matters (Undo is for live flags), but D4
  states and tests both.

**Build: D4, one PR (about 500 lines with tests).**
- `DriftRule.target` is null when `drift_played_k` is not exactly 1.0, so a stored flag on a retimed row stops
  counting everywhere a flag is read:
  - the Fix panel line;
  - the retime's fix;
  - the Undo route's refusal;
  - the comparisons.

  It holds from the release, before the next run.
- The target is then always `drift_k`, never 1, so the "flag that undoes the stated k" design goes, with its code:
  - the snap to 1 in `target`;
  - the `target == 1.0` side of `corrected` (a corrected row is one whose `retimed_by` equals the target);
  - DriftLine's comment about it.

  The whole-project coverage floor would fail on the dead branches otherwise. Tests built on flags at a played k
  other than 1 are rewritten or removed, in these classes:
  - `DriftRuleTest`, including `aFlagThatUndoesTheStatedKHasATargetOfExactlyOne`;
  - `DriftLineTest`;
  - `SubtitleRetimeServiceUnitTest`;
  - `SubtitleAdminServiceUnitTest`;
  - `DriftCheckServiceTest`;
  - `DriftCheckRepositoryTest`;
  - `DriftCheckIntegrationTest`;
  - any other that uses one.
- **`DriftCheckService` clears only on the one new reason.** After the existing checks (edition, file, map, a
  decided row), and before the Undo skip, a row whose played k is non-null and not 1.0 is not measured. On that row
  only, the service clears `drift_k` and `drift_played_k`, keeps `drift`, and deletes the download's
  `drift_check` row. A row skipped for any other reason keeps its flag. In particular, a row the drift fix has
  corrected is not playing at its played k, so it is skipped as today and not cleared. Clearing it would restore it,
  and the next run would flag it again.
- **Rows left untouched:** a row already corrected under `auto`. Its played k is 1: `drift_played_k` is written only
  by the check, and the drift fix is not a stated-rate retime. None exist yet, because the switch never left
  `report`.
- **Tests:**
  - the rule at played k 1, 0.959 and 1.0427;
  - Patriots Day's case: played 0.959 with flag 0.959 gives no target, no line, no fix, and a 400 on Undo;
  - the check clearing a retimed row while keeping `drift`, including an undone one;
  - the check not clearing a corrected row, nor one skipped for another reason;
  - an unretimed row flagged as before.

*As built (D4):* `DriftRule.target` returns `drift_k` only when `drift_played_k` is exactly 1.0 and is null otherwise; the
snap to 1, the `target == 1.0` side of `corrected` (now: `retimed_by` equals the target) and DriftLine's comment on
it are gone, and the retime's `retimed && corrected` test lost its `retimed`. `DriftCheckService` now looks up the
map before the played k, then clears `drift_k`, `drift_played_k` and the `drift_check` row of a row whose played k is
non-null and not 1.0 (outcome `CLEARED` when a flag went, else `SKIPPED`), and only after that skips an undone row
and one that does not play at its played k. The Undo skip moved below the new test, so an undone retimed row is
cleared too and keeps `drift`; an undone row at played k 1 keeps its flag as before.

**Order before `auto`.**
1. The owner hears the three new flags (The Second Best Exotic Marigold Hotel, The Martian, Captain Phillips), as in
   step 2. Their played k is 1, so they are flagged the same under either rule, and the hearing can come before D4.
2. D4 is merged and released. This must come before `auto`: on v0.14.0, Patriots Day's stored flag still passes the
   retime's test, and `auto` would rewrite it to the 18:14 the owner heard as wrong. Its "Not needed" stops it
   playing, but not the rewrite.
3. If all three are heard right, the owner may set `auto`. One heard wrong keeps `report` and ends the automatic fix.
   Any new flag on a later run is heard before `auto` is set, as decision 8 says.

**Heard (owner, 2026-12-16): all three right.** The Martian: the meeting is spoken at about 1:20:42; the file shows it at 1:24:09. The Second Best Exotic Marigold Hotel: the haggling is spoken at 58:36; the file shows it at 1:01:06. Captain Phillips: "My name is Nemo" is spoken at 1:20:42; the file shows it at 1:24:07. Each is the flag's 4% (0.959), so step 1 is done.

## Decisions taken in this plan

1. **Three tries, as played.** The server's stated-rate retime is right for most files, so the measure looks only
   for the one-step slip left over. The smaller 24 / 23.976 slip (0.1%) is not tried: the maps cannot see it.
2. **Forced files only.** Their cues lie on foreign speech, which is what the maps label.
3. **Heard, not assumed.** A flag as played is a claim that a file plays wrongly today, so G2 is judged by ear.
4. **No Plex input or answer** (`no-plex-baselines`).
5. **Owner decision to build (2026-12-07),** with step 2's numbers in hand: build it although G1 failed, because
   every flag heard was right; a file it misses is no worse than today. The fix is automatic (answering open
   question 1).
6. **The measured instrument, unchanged,** maps included: the speech-based variant failed (C1–C4), so nothing is
   added to it.
7. **The owner's timing wins:** origin `FILE` files are not measured (the retime's rule, kept), and a download
   whose offset or verification the owner set is flagged but not rewritten.
8. **`report` before `auto`,** for one full run, so the server's first flags are checked against the measured ones.
9. **Original speed only (owner, 2026-12-15),** after Patriots Day's flag was heard wrong: Amendment 1. The owner
   overrides the pre-registered stop on a wrong flag, as decision 5 overrode G1, by narrowing what is flagged. The bar
   for `auto` is the three new flags not yet heard, all heard right, with D4 released first.

## Open questions for the owner

1. ~~May a flag retime a file automatically?~~ Answered: yes, automatically (decision 5), after one `report` run
   (decision 8).
