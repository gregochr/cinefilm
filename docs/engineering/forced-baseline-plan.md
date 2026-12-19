# Forced subtitles: every film right first time, and the library baselined — plan

Status: plan, 2026-12-18, at the owner's request. Nothing is built. It **supersedes `forced-line-check-plan.md`**: that
plan's measure (`small`, one model, at most three refusals) is replaced here; its kit K0 (#539, never run) is the
starting point of this plan's kit, not run as it stands.

## What the owner wants (2026-12-18)

- A film may be watched once, so its forced English subtitles must be **right first time**: the cinema experience,
  better than Plex.
- Import time doesn't matter: an hour or two per film, niced, is fine. Use several models, belt and braces, and test
  what we think will work, not a cheap subset.
- Recheck **every** film, including those believed right. No new film is imported until the library is **baselined**.
- Owner work stays small: questions answered once, kit commands run on the server, a short list of doubtful clips.

## Each film ends with one verdict

| Verdict | Means | Plays |
|---|---|---|
| **Good** | Foreign, signed or invented speech that the chosen file covers, on time | The chosen file |
| **Not needed** | No such speech, and no candidate subtitles anything but English | Nothing |
| **Couldn't confirm** | Anything else, with a reason and timestamps, on the owner list | Owner's answer 4 |

Never a silent guess. The owner's own choice (`owner_chosen_at`), verification (`owner_verified_at`) or need setting
(`forced_need_source = OWNER`) always wins and is never rechecked over. Admin shows a film **Preparing** until its
checks finish; until then it plays no forced file it didn't already play (a new import plays none).

Reasons on the owner list (each with the times to listen at): "foreign speech, no file: burned in, or left
unsubtitled?"; "best file misses foreign speech at …"; "every file's lines fall on English speech"; "models disagree at
…"; "file's lines don't sit on speech: out of time?"; "multi-file
edition: not checked".

## What failed before, and what this plan does instead

- **The speech map's language per stretch** (`tiny`, p_en; `forced-line-check-plan.md` "Why"): a short foreign line
  inside an English scene took the stretch's English verdict. Here language is judged on **short windows and on each
  cue's own clip**, never on a whole stretch.
- **Burned-in subtitles from frames** (`burned-in-subtitles-plan.md`: both measures failed). Not retried here. Burned-in
  lines are **common**: 17 of the 46 films labelled there (37%) carry some or all of their foreign lines in the
  picture, so in about a third of films with a forced file **this plan would play the lines twice**. The audio cannot
  see it: such a file is a right file by every measure here. This is the plan's one known gap, accepted by the owner for
  the baseline (owner's answer 5); the 17 labelled films are scored and reported apart, never counted as passes or fails. A film whose
  foreign speech has no file at all goes to the owner list as "burned in?", never Not needed.
- **Need from OpenSubtitles and the original language** (`forced-subtitles-plan.md` "Automatic need"): uploaders mark
  lyric files forced, and some films have no forced file at all. Here need comes **from the film's own audio**;
  OpenSubtitles and TMDB only supply candidates and context.
- **A cost cap on candidates** ("at most three refusals"): dropped. Every candidate is scored.

## Constraints (checked 2026-12-18)

- **Host:** dockermacmini, an Intel Mac mini running Ubuntu (Quick Sync in the compose file), 15 GiB RAM, root disk
  98 G with 29 G free, 69% used (2026-12-19, after pruning; `operations.md`). Its CPU is an i7-3615QM (2012, 4 cores,
  8 threads) **without AVX2**, so the checker does not run there: it runs on workhorse ("Study"), the 2018 Mac mini
  that holds the films (details pending the macOS bench, below).
- **The app container** is capped at `mem_limit: 2g` with `-Xmx512m` (`deploy/docker-compose.yml`), shared with ffmpeg
  transcodes. faster-whisper's published large-v3 is float16, about 3.1 GB on disk (turbo about 1.6 GB); converting
  to int8 at load briefly needs more memory still. Each model is therefore converted **once, off the host**, to int8
  CTranslate2 (`ct2-transformers-converter --quantization int8`, from the pinned Hugging Face revision, CPU-only
  PyTorch) by a manual GitHub Actions job added in K1a and triggered by the owner, which pushes the result to GHCR
  as an OCI artifact (`ghcr.io/gregochr/cinefilm-checker-models`, no git tag) with its SHA-256 recorded in this plan; about 1.6 GB (large-v3) or 0.8 GB (turbo) on disk, roughly 2 GB
  resident. The host never runs the converter. Audio is decoded in 10-minute chunks, never a whole film at once. Even so it **cannot** run in that
  container. K0 assumed it could
  (`docker exec cinefilm`); this plan does not.
- **Disk:** the bench (Proof step 0, before the int8 job exists) uses the published float16 models one at a time
  (3.1 GB at most) in a stock Python image (about 1.2 GB): about 4.5 GB. The kit holds one int8 model (1.6 GB) plus
  the checker image (1.5–2.5 GB if PyTorch is needed): about 4 GB. Each refuses to start unless free space is its
  need plus 5 G for the host (about 10 G). If pruning can't free that, the
  models directory goes on another disk the owner names (owner's answer 2).
- **Cost history:** the `tiny` whole-film map costs about 12 CPU-minutes per film-hour, 25 minutes per film at worst
  (`soundtrack-timing-plan.md`). A large model over the whole film would be tens of times that: the large models run
  only on clips (below). Whisper encodes a padded 30 s window for every clip however short, so cost scales with the
  **number of clips**, not their length.
- **OpenSubtitles:** VIP account, 1,000 downloads a day (`DailyDownloadLimit`). Searches use no download.
- **Single-file editions only**, as the drift check. Known multi-file: the three LOTR extended editions (`pt1`/`pt2`,
  6 files); the kit's first export prints the exact count. They get the "multi-file edition" reason, not a verdict.

## The checker

**Where it runs (owner's answer 1):** a separate container, `cinefilm-checker`, in the same compose project:
its own image (`deploy/checker/Dockerfile`), the media mount read-only, `mem_limit: 4g`, `cpus` capped below the host's
count, no published port, no database access. The app container keeps its 2 g cap. Models live in a host directory
(`~/cinefilm-data/models`, mounted read-only), pulled once from GHCR by digest with each file's SHA-256 checked (the
package holds only public model weights and is made public, so the host needs no credentials; the host never fetches
from Hugging Face except in the bench), so
they are not repeated in image layers. The checker image has **its own version**, changed only when the checker
changes, so an app release pulls nothing new for it. The proof kit runs the same image with `docker run --rm`.

**Playback first.** The checker works one clip batch at a time (at most a minute of CPU each); the kit and the app's
job check for playback (an ffmpeg in the app container, `PlaybackGuard`) **between batches** and wait while it runs,
so a film's hour of checking never competes with a viewing for more than a minute.

**Toolchain (owner's call: belt and braces):**

1. **Silero VAD** (already used by the speech map): where the speech is.
2. **Language ID A, cheap, whole film:** SpeechBrain's VoxLingua107 ECAPA (about 20 M parameters), run through
   onnxruntime if the **whole path** from raw waveform (features computed in numpy or inside the ONNX graph, not in
   torch) matches SpeechBrain's PyTorch output on the K-check clips (spike); otherwise CPU-only PyTorch, at an
   image-size cost the spike reports and the disk figures include. It labels every speech window (2 s, hop 1 s).
3. **Language ID B and transcript, expensive, on clips:** Whisper **large-v3 or large-v3-turbo** through faster-whisper,
   int8, CPU. Turbo has the same encoder and a 4-layer decoder, so it saves decoding, not detection. **The spike picks
   one on cost and memory alone**, on the K-check clips, before any design score is seen. Run on: every eligible cue
   clip of every candidate, and every speech window A does not call English with p ≥ 0.9 (a wide net, frozen before
   the design run, so tuning A's bars later never needs B run again). The net must not rest on A alone where a miss
   costs most: the design run measures **A's miss rate** (the share of right files' eligible cue seconds, at served
   times, that A scores English at p ≥ 0.9; it must be under 2%). If it fails, B runs on **every** speech window of
   any film with no unrefused candidate, and G-cost prices that.
4. **Transcript match** (K0's normaliser, stop-words and word match, unchanged): an English transcript that matches
   the cue's own words marks the line as subtitling English (dialogue or lyrics).
5. **The ♪ rule** (v0.15.9) stays as it is, before everything: a mostly-♪ forced download never plays unless the owner
   chose or verified it.

**Agreement.** A window or line is **foreign** only when A and B both give 1 − p(en) at or above their bars (the top
language is logged, not used: an invented language or a mixed clip spreads its probability). A **line** is
**English** when B says English above its bar **and** B's transcript matches the cue's own words (K0's match): the
match is the second, independent evidence, so A's vote is not needed (A is weak on sung lyrics under music). A window
is English when both models say so. Everything else is **doubtful**: never counted as foreign or English, always
reported. Two independently trained models (VoxLingua107's YouTube speech, Whisper's web audio) are unlikely to fail
the same way on the same clip; the design set measures how often they do.

### Per film, in order

1. **Map (cheap, whole film).** Decode the chosen audio stream (`choose_stream`) to 16 kHz mono in 10-minute chunks, VAD, then A on every
   speech window. Output: foreign, English and doubtful windows.
2. **Confirm (expensive).** B on every window in A's wide net, merged into clips of at most 10 s; each window keeps
   both models' results, and runs are merged offline. Output: **foreign runs** (both agree) and **doubtful runs**,
   with their total seconds.
3. **Candidates.** Every source, each fetched and parsed (in the proof, only candidates already stored: Proof, step 3):
   - files beside the film (`subtitle_sidecar`, owner's);
   - an embedded forced **text** track (none today), and from B6 on a forced-size picture track, read by OCR (owner's
     answer 3);
   - **every** OpenSubtitles "foreign parts only" English result for the IMDb id, each downloaded once (stored as a
     sidecar row of origin OPENSUBTITLES, as today) — 1,000 a day is ample for the backfill.
4. **Timing.** Each candidate goes through the existing alignment and drift retime (`subtitle-drift-check-plan.md`);
   the scores below use its **served** cues (retimed `cues_text` plus `offset_ms`). As a cross-check, the offset that
   best lays the cues over foreign runs (±30 s, 100 ms steps) must agree with the served one within 1 s; else the
   candidate is "out of time?".
5. **Lines.** For each eligible cue (K0's rule: 3 or more words after normalising, 1.0 s or longer), B's language and
   transcript on the cue's own clip, widened over neighbouring cues up to 3 s (K0's rule), and A's verdict on the same
   clip. Each line: **foreign**, **English** (B English and the transcript matches, or the ♪ rule), **misplaced**
   (B English at p ≥ 0.9 and the transcript does **not** match: a translation sitting on English speech, from a wrong
   film or out of time), **doubtful**, or **silent** (no VAD speech under it).
6. **Score each candidate.** English, misplaced, foreign, doubtful and silent shares (of eligible lines), and **coverage**:
   the share of foreign-run seconds that lie under a cue, plus the list of uncovered foreign runs of 2 s or more.
7. **Rank and decide.**
   - A candidate is **refused** when its English share is at or over bar E (it subtitles English), or its misplaced
     share is at or over bar M ("lines on English speech that don't match: wrong film or out of time"). (A mostly
     silent candidate, share at or over S, is **not** refused: it may be sign language or out of time; it is
     "unplaced".)
   - Of the rest, the best is the one with the lowest English-plus-misplaced share among those within 0.05 of the
     highest coverage; ties go to the existing precedence (owner file, embedded text track, download). This keeps a
     superset (a full English file uploaded as "foreign parts only", or right lines plus lyrics) from winning on
     coverage.
   - **Good** when the best candidate's coverage is at least C, its foreign share at least F, its English-plus-misplaced
     share under X, and no uncovered foreign run is longer than U seconds. (Over X: Couldn't confirm, "best file also
     subtitles English at …".)
   - **Not needed** when there is **no** agreed foreign run of R seconds or more (default 2 s: a single short line
     counts), doubtful runs total under D seconds, **and** every candidate is refused or none exists. An unplaced candidate blocks Not needed ("sign language, or out of time?").
   - Otherwise **Couldn't confirm**, with the reason and times: including a best candidate whose lines are mostly
     doubtful ("lines on unclear or accented speech").

E, M, S, C, F, X, U, R, D, the A and B bars and the run-merging rules are **set on the design set and then frozen**
(Proof). The defaults the design run starts from: B bar 0.8 (K0's), A bar 0.8, E 0.4 (K0's), M 0.4, S 0.5, C 0.8, F 0.5, X 0.1,
U 10 s, R 2 s, D 60 s. D is the bar most likely to fill the owner list (music, effects and shouting leave doubtful
windows in English films); the ten English-only design films set it, and the design run reports each film's doubtful
seconds.

### The failure modes, and what catches each

- **Short foreign line inside an English scene:** judged on its own clip and its own window, never a stretch.
- **Accented or hard-to-follow English** (Captain Phillips' pirates, The Good Lie): where Whisper hears English and
  transcribes the cue's words, the line is English, so a file that **mostly** subtitles such English is refused (owner,
  2026-12-17, answer 3). Where it can't, the line is doubtful and a mostly doubtful file is Couldn't confirm, never
  Good. A file that also covers real foreign runs is ranked on coverage. Both films are in the design set, labelled
  by reading before the run (Good or Couldn't confirm are both passes for them; refusal without a better file is not).
- **Singing:** language ID is weakest on song. An English lyric file is caught by the transcript match and the ♪ rule.
  A foreign song (Encanto's "Dos Oruguitas") is foreign only when both models agree; if they disagree the film gets
  "models disagree at …" rather than a guess (nothing here detects singing as such). Encanto is in the design set.
- **Background foreign speech the cinema left unsubtitled** (a radio, a crowd): it can make a film Couldn't confirm.
  U and D are tuned on the design set to keep these off the list; the held-out gate counts the list's length.
- **File out of time, or for another film:** its lines fall on English speech they don't match (misplaced: refused
  over M) or on silence (unplaced: Couldn't confirm), never Good. Where foreign runs exist, the offset cross-check
  (step 4) also flags it.
- **Burned-in lines:** see above; foreign speech with no file is never Not needed; doubled lines are accepted for now (owner's answer 5).
- **Invented language** (Klingon, Dothraki, alien): A and B call it something not English, or doubtful. A candidate
  covering it is Good when both agree; doubtful runs go to the owner list. The design set has The Force Awakens.
- **Sign language:** no speech under the lines, so the candidate is unplaced (step 7) and the film Couldn't confirm,
  never Not needed.

## Cost

Measured by the spike, reported per film, and gated (G-cost below):

- Map: VAD plus A over the whole film. A at about 20 M parameters on 2 s windows is expected at minutes per film.
- Confirm and lines: about (eligible cues across all candidates + confirm runs) × one 30 s encoder pass each. For a
  film with three candidates of 50 eligible lines and 40 runs, about 190 passes.
- The budget (owner): **two hours of niced CPU per film** on the import path, peak resident memory under the checker's
  cap. If large-v3 misses it and turbo passes, turbo is used; if neither does, the plan stops and asks the owner.
- Backfill: about 1,100 films. The projection assumes B runs on **every** film (A's wide net will catch music and
  shouting in most English films). At the two-hour budget that is up to about 2,200 CPU-hours: roughly three months
  of one niced process running round the clock, paused for viewings. The owner accepted weeks; the bench below
  gives the real figure, and past three months the owner is asked before the kit is built.
- **Cheaper fallbacks, in order, if the bench misses:** B only on cue clips plus windows A calls not-English at
  p ≥ 0.5 (giving up the wide net, so A's miss-rate gate becomes binding); turbo instead of large-v3 (it shares
  large-v3's encoder, so it saves decoding only); a second process if the host has idle cores (wall time, not
  CPU-hours). Never a smaller Whisper than turbo without the owner's word.

## Proof (before any build)

**The kit, two PRs (aim 1,200 lines each), in `scripts/forcedcheck/`** (K0's export, cue normalising, word match and
tests are reused; `scripts/linecheck/` is deleted afterwards in a deletion-only PR):

- **K1a:** `deploy/checker/Dockerfile` with hash-pinned wheels; `run.sh` (read-only export, model pull from GHCR by digest with
  SHA-256 checked, the disk check (need plus 5 G), `docker run --rm` at `nice -n 19`, K0's ffmpeg-wait between clip batches and taint
  rules); `forced_check.py` steps 1–2 (map with A, B on the wide net); plain-Python tests in `scripts/test/forcedcheck/`.
- **K1b:** steps 3–6 (stored candidates as served, the offset cross-check, lines, scores), one JSON line per film (per
  window, per run, per candidate, per line, with both models' raw outputs).

Step 7 (bars) and run merging are applied by the planner offline from the JSON: tuning never reruns the models.
The kit reads candidates **as stored**, with their served cues (alignment and retime already applied by the server);
it downloads nothing. Today at most three downloads exist per edition (`DownloadPlan.MAX_DOWNLOADS`), so the proof
ranks among stored candidates only; ranking over every OpenSubtitles result is first exercised by the `report` run.

**Order, each step's failure stated:**

0. **Bench, before K1a is built** (one owner command: the deployed app image's speech-map Python, with faster-whisper 1.2.1 already
   there, in `docker run --rm` with a 4 GB cap, plus a hash-pinned SpeechBrain and CPU-PyTorch lock installed into
   `~/forced-check/deps`; the float16 models are loaded as int8, one at a time): on one whole
   English film (Shrek), VAD and A over every speech window, giving the **measured** number of wide-net clips; then
   CPU seconds per B pass for large-v3 and turbo on 20 of those clips, at `nice -n 19` with the planned core cap;
   peak RSS, and `nproc`. **Gate:** passes per film (measured wide-net clips, plus **cue clips**: the
   mean eligible cues per stored forced file × the mean number of OpenSubtitles forced results per film that has any,
   both read from the database by the planner with a read-only query; the bench needs no credentials) × CPU per pass fits
   two hours for some model and fallback (above), and the backfill fits three months; else the owner decides before
   any code is written.

   **Bench result (server, 2026-12-19).**
   - The server's CPU is an Intel i7-3615QM (2012, 4 cores and 8 threads) without AVX2.
   - On Shrek, VoxLingua107 scored 1,851 of 2,276 speech windows (81%) below 0.9 English, in 679 clips. At 0.5 the
     count barely moved. So on 2 s windows of film audio the cheap filter does not filter. This was checked: the
     log-probabilities are exponentiated correctly. Map CPU: decode+VAD 84 s, A 1,105 s.
   - Whisper at int8 with 2 threads, CPU seconds per pass including the clip's decode: large-v3 145, peak RSS 3.9 GB
     (cgroup peak at the 4 GB cap); turbo 115, peak 2.4 GB.
   - Cues: 61.8 eligible per forced file (209 files); 3.07 candidates per film (corrected for the cap; 197 films have
     any, 73 at the cap); 1,080 films.
   - Gate FAILED: 26.8 to 35.3 CPU h per film against 2 h, and 1,206 to 1,590 days of backfill against 90.
   - Owner's decision (2026-12-19): the checker moves to workhorse ("Study"), the 2018 Mac mini that holds the films.
     It has an Intel i3-8100B (4 cores, 3.6 GHz, AVX2), 32 GB of RAM and macOS 15.7, and is always on. The bench is
     rerun there natively for Whisper (`bench-mac.sh`, `dev-and-testing.md`); the cheap whole-film filter and how need
     is found for films with no candidate are to be redesigned after that run.

1. **K-checks** (kit faults only; fixable only in decoding, seeking, stream choice, offsets, I/O):
   - Shrek's ten English stretches (2–4 s, speech-map p_en ≥ 0.9): at least 9 English by **both** A and B.
   - Marigold's Hindi file (sidecar 199, 13 eligible lines): at least 80% foreign by **both**.
   - A second failure after a kit fix counts as the toolchain failing: the plan stops and is rethought.
2. **Spike** (cost only): large-v3 versus turbo, A's ONNX against PyTorch, on the K-check clips and on two whole films
   (Shrek and Marigold, already K-check films; the spike prints cost only, no score). Records CPU per pass, peak RSS, image and model
   sizes. Picks B before any design score.
3. **Design set** (all seen before; tune here, freely):
   - Wrong files: Shrek 144, Tangled 160, The Jungle Book 187, WALL·E 210, The Sword in the Stone 202, Peter Pan 213,
     Robin Hood 136, Cinderella 80 (mouse chatter). Their films are expected Not needed.
   - Right files: Encanto 94, Creed III 83, The Force Awakens 155, Marigold 199, Captain Phillips 220, Schindler's List
     141, Man on Fire 123, The Water Diviner 203, The Hobbit: The Desolation of Smaug 183, The Da Vinci Code 169, X-Men:
     Apocalypse 216, Angels & Demons 42, Rush 140, The Good Lie 177. Expected Good.
   - Ten English-only films with no candidate (TMDB spoken languages English only), seed 1: expected Not needed.
   - All other stored candidates of these films are scored too, so ranking is designed on real competitors.
   - Not here: the 17 burned-in films of `burned-in-subtitles-plan.md` are not run until the bars are frozen (they
     are H2b's test films); their doubling is reported apart, never gated (owner's answer 5).
   Tuning ends by writing the frozen bars and rules into this plan in a commit **before** the held-out set is drawn.
4. **Held-out set** (drawn after the freeze, by seed 2, from films outside the design set and the burned-in 17; about
   45 films): 15 with stored OpenSubtitles forced downloads, 10 with an owner's file, 15 English-only with no
   candidate, and 5 with **brief** foreign speech (a stored right file of under 10 lines, chosen by reading).
   - **Foreign speech, no file:** every held-out film labelled Good is also run with its candidates **withheld**
     (offline, from the same JSON; B on every speech window if A's miss rate failed), and so are the 17 burned-in films
     (labelled by the owner by eye; their need is known). Each must come out Couldn't confirm ("foreign speech, no
     file"), never Not needed: gate H2b.
   - **Wrong candidates, at least 10.** Before drawing, the planner reads the cue text of every stored forced download
     outside the design set and lists the wrong ones (lyrics, English dialogue). ♪-marked lyric files count: the gates
     score the audio measure with the ♪ rule switched off. The held-out set takes at least 5 of these by seed 2. If
     fewer than 10 wrong candidates result, decoys make up the rest: another held-out film's right file (wrong film),
     and a right file shifted by 60 s (out of time). Each decoy must not be chosen.
   - **Labels before any score:** the planner reads every candidate's cue text and the film's published spoken
     languages, and writes a label per film (Good with which file, Not needed, or "needs ears") and per candidate
     (right or wrong) into `~/forced-check/labels-heldout.json`; its SHA-256 goes into this plan in a commit before the
     run. "Needs ears" films go to the owner as clips with times (all held-out clips share **one budget of 25 per round**: these first, then label disputes, then
     the English-only runs below), chosen from the labels, never from
     scores. A film left without a clip when the budget runs out is "unknown"; more than 3 unknowns fail the round (the hard cases can't be dropped).
   - **Label disputes, by ear.** TMDB's spoken languages often omit a short foreign line, so a film labelled Not
     needed may be wrong. In the design set before any bar is tuned, and in the held-out set before the gates are
     scored, **every** film where the label and the agreed foreign runs disagree (a run of R or more on a film
     labelled Not needed, or none on a film labelled needing) goes to the owner as a clip at that time. The owner's
     ear settles the label; each change is logged here. These clips are chosen by disagreement in both directions
     and decided by ear, not by the measure, so they are not leakage. Expected a handful. In the held-out set they come out of the 25, after
     the needs-ears clips; a disputed film left without a clip is "unknown" and counts toward the 3-unknown limit.
   - **Not trusting A for the English-only films.** TMDB and A's wide net can miss the same short line. For the
     English-only held-out films, B runs on **every** speech window, and every run B alone calls foreign
     (1 − p(en) ≥ its bar) for R or more is a dispute clip, whatever the measure says. The planner first reads each
     run's transcript and drops those plainly English or lyrics. Clips are allotted one per film first (its longest
     run), from what is left of the 25; a film whose run gets no clip is "unknown" and counts toward the 3-unknown limit.
5. **Gates on the held-out set (all must pass):**
   - **H1, no wrong file plays:** no candidate labelled wrong (decoys included, and any stored full English file of a
     held-out film, from `forced-subtitles-plan.md` phase 5 (full English subtitles) or an embedded text track, added as a superset decoy) is the file that would **play** under
     owner's answer 4's rule. Zero allowed.
   - **H2, no needed film left bare:** no film labelled needing subtitles is Not needed. Zero allowed.
   - **H2b, need found without a file:** no film in the withheld runs is Not needed. Zero allowed.
   - **H3, right files found:** at least 80% of films labelled Good with a right file are Good with **that** file (or
     another right one); the rest must be Couldn't confirm, never a wrong verdict.
   - **H4, few false doubts:** the **projected library count of false doubts** (films labelled Good or Not needed
     that end Couldn't confirm) is at most 50. Each stratum's share is weighted by that stratum's real share of the
     library (films with an OpenSubtitles download, with an owner's file, with neither). True doubts (films labelled
     as needing subtitles with no right file: burned in or never subtitled) are correct answers, not failures; their
     projected count is reported to the owner as its own number.
   - **G-cost:** mean niced CPU per film within two hours, **projected to every candidate**: each held-out film's
     OpenSubtitles forced results are counted from its stored search results (no download; distinct file ids), and
     its cue passes scaled from the stored files' (if the stored results are themselves capped, twice the cap is
     used, and the `report` run measures the real figure); peak RSS under the checker's cap; the backfill
     projection reported. B3a skips a downloaded file whose normalised cues hash the same as one already stored.
   A failure means iterating: the failed held-out set joins the design set, the measure may change, and a **new**
   held-out set is drawn with seed 3 (and so on) from films not yet used, labelled the same way. If the wrong
   candidates outside used sets run below 5, decoys fill the stratum and this is stated. Each round is recorded here.

**Labelling leakage rules.** The planner never reads a score of a held-out film before its label hash is committed. The
owner's ear clips are chosen from the labels file, not from scores. Every bar is fixed in a commit before its gate run.

## Build (after the held-out gates pass; each PR at most 1,500 changed lines; estimates in brackets, kept near 800 because PRs come out 1.5–1.9× their estimate)

- **B1, the checker service (about 800):** the K1 image as a compose service (`cinefilm-checker`, owner's answer 1), a minimal
  HTTP endpoint on the compose network taking one clip batch and returning its JSON, with cancel; models volume; the
  checker's own version pinned in compose; `operations.md` updated.
- **B2, storage (about 800):** tables `forced_check` (edition, verdict, reason, times, the check's key: media file id and size,
  candidate set hash, model revisions, measure version, checked at) and `forced_check_candidate` (sidecar id, scores,
  refused, rank); entities, repositories, the JSON parser.
- **B3a, every candidate (about 700):** `DownloadPlan.MAX_DOWNLOADS` lifted for forced downloads so every
  OpenSubtitles "foreign parts only" result is stored (within the daily quota), behind the switch at `off` (nothing
  new plays: an extra download is stored, not chosen).
- **B3b, the client (about 600):** the Java client for B1 (batches, cancel, timeouts) and its tests.
- **B3c, the job (about 700):** after the speech-map job, the same queue rules
  (`PlaybackGuard`, timeout, back-off), oldest unchecked film first, one clip batch at a time with `PlaybackGuard`
  checked between batches; waits for each candidate's alignment and retime to settle; reruns when the key changes.
  Film status Preparing until done.
- **B4, the rule (about 800):** switch `cinefilm.subtitles.forced-check`: `off`, `report` (default: score and show, change
  nothing), `auto` (the verdict decides what plays and the film's automatic need). Owner choices always win. A
  refused candidate's Fix panel line: "Not used: its lines are English speech, not translations."
- **B5a, Admin status (about 600):** the Preparing chip and the baseline count ("1,094 of 1,108 settled").
- **B5b, the owner list (about 700):** Couldn't confirm films, reason, times to listen at, the existing Needed / Not
  needed / Choose file controls.
- **B6, forced picture tracks by size (after B5; for new rips, not the backfill):** DVDFab's tracks carry no forced
  flag, so an English picture track (`dvd_subtitle`, or `hdmv_pgs_subtitle` from a Blu-ray) is a forced candidate
  when its packet count is forced-size: at least 1 and at most 500. The 2026-11-14 inventory found forced tracks at
  6–82 packets, full tracks at 1,700–5,200 and empty placeholders at 0, so the bound sits in a wide gap; a track the
  bound misjudges is still scored like any candidate, so a full track taken by mistake is refused as English. Such a
  track is OCR'd to text in the checker (the OCR engine and its size counted against the disk) and scored and ranked
  with the others; it ranks first only on its scores, not on its source. The backfill doesn't need B6: that inventory
  found no film whose only forced lines were a picture track.

**Owner list size, before `report`.** H4's two projections (false doubts, and true "no file" films) are the expected
list, stated to the owner before the library run.

**Then:** `report` on the server over the whole library (overnight, weeks if need be); the planner reads every
Couldn't confirm and every verdict that changes what plays today (Peter Pan, Robin Hood and Cinderella expected to stop
playing their lyric or English files); the owner works the list; then `auto`; then the library is declared
**baselined**: every single-file edition has a verdict under the current measure version or an owner decision, and
the owner list is empty. New imports may start.

## Owner's answers (2026-12-18)

1. **Memory:** a separate checker container with its own 4 g cap; the app's 2 g is unchanged.
2. **Disk:** prune as recommended (`docker image prune -a`, `docker builder prune`, never `docker volume prune`); the
   owner reports `df -h /`. The bench and the kit need about 10 G free; if pruning can't reach it, the owner names
   another disk for the models directory.
3. **Ripping:** DVDFab, settled. It handles DVDs well, forced subtitles included, and struggles with Blu-rays. Its
   tracks are pictures (`dvd_subtitle`) with **no forced flag** (inventory of 2026-11-14 in `forced-subtitles-plan.md`).
   The owner keeps every English subtitle track. Blu-ray rips carry whatever tracks DVDFab keeps; otherwise
   OpenSubtitles plus the checks. B6 therefore finds a forced track by its size.
4. **Couldn't confirm:** the best candidate plays only when it is not refused, not unplaced, its English-plus-misplaced
   share is under X, and at least F of its lines are on agreed foreign speech (so the film is Couldn't confirm for
   coverage or for doubtful speech elsewhere, not for the file's own lines); it is listed as "playing, unconfirmed".
   Otherwise nothing plays until the owner decides. A lyric file, mostly doubtful under music, never plays. H1 tests
   exactly this rule.
5. **Burned-in lines played twice:** (a) accepted for the baseline; (b) a third picture measure, different from the
   two that failed (OCR the lower band of each cue's frame and match its words to the cue's), becomes its own plan
   after the baseline.

## What the owner does, in order

1. Free the disk and report `df -h /` (the five questions are answered).
2. Run the bench (one command, under an hour), then the K1 kit's commands when asked: K-checks and spike (about an hour), the design set (a night or two), the
   held-out set (a few nights). Each is one command in `tmux`.
3. Listen to the design set's label disputes (expected a handful), then at most 25 held-out clips per round, given
   as film and time. A failed held-out round means another held-out run and up to 25 more clips.
4. After `report` on the whole library, work the owner list (expected size stated before the run; at most about 50
   films, or the plan stops first).

## Not in this plan

- Detecting burned-in lines from the picture (failed twice; its own plan after the baseline, owner's answer 5).
- Multi-file editions (listed, not checked).
- Full subtitles for foreign-language films, and trimming English lines out of a mostly right file.
- The credits work (another session).
