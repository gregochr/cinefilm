# Forced subtitles: every film right first time, and the library baselined — plan

Status: plan, 2026-12-18, at the owner's request. Nothing is built. It **supersedes `forced-line-check-plan.md`**: that
plan's measure (`small`, one model, at most three refusals) is replaced here; its kit K0 (#539, never run) is the
starting point of this plan's kit, not run as it stands.

## What the owner wants (2026-12-18)

- A film may be watched once, so its forced English subtitles must be **right first time**: the cinema experience,
  better than Plex.
- Import time doesn't matter: an hour or two per film, niced, is fine (revised 2026-12-20: about three hours a film is the guide; accuracy first). Use several models, belt and braces, and test
  what we think will work, not a cheap subset.
- Recheck **every** film, including those believed right. No new film is imported until the library is **baselined**.
- Owner work stays small: questions answered once, kit commands run on the server, a short list of doubtful clips.

## Each film ends with one verdict

| Verdict | Means | Plays |
|---|---|---|
| **Good** | Foreign, signed or invented speech that the chosen file covers, on time | The chosen file |
| **Not needed** | No such speech, and no candidate subtitles anything but English | Nothing |
| **Couldn't confirm** | Anything else, with a reason and timestamps, on the owner list | Nothing, until the owner approves a file (answer 4) |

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

## Constraints (checked 2026-12-18, revised 2026-12-19)

- **Server:** dockermacmini, an Intel Mac mini running Ubuntu (Quick Sync in the compose file), 15 GiB RAM, root disk
  98 G with 29 G free, 69% used (2026-12-19, after pruning; `operations.md`). Its CPU is an i7-3615QM (2012, 4 cores,
  8 threads) **without AVX2**: Whisper large-v3 there costs 145 CPU s a pass (bench, below), so the checker does not
  run there. The app container stays as it is (`mem_limit: 2g`, `-Xmx512m`).
- **Checker host (owner, 2026-12-19): workhorse ("Study"),** the 2018 Mac mini that holds the films on its own disk.
  Intel i3-8100B (4 cores, 3.6 GHz, AVX2), 32 GB RAM, macOS 15.7, always on; also the fallback transcoder. It runs the
  checker **natively** (no Docker): a pinned, SHA-checked python-build-standalone CPython 3.12 and hash-pinned wheels,
  as `bench-mac.sh` proved. Whisper large-v3 at int8 there: 40 CPU s and 20 s of wall time a pass at 2 threads, peak
  RSS 3.9 GB (bench, below). The published float16 models load as int8 with memory to spare, so no conversion job is
  needed: models are fetched from Hugging Face at pinned revisions with every file's SHA-256 checked (`bench-models.sh`).
- **Disk on workhorse:** the internal disk is small and nearly full (16 G free on 2026-12-19, after clearing). Everything
  the checker writes (Python, venv, models, caches, temp, results) goes on `/Volumes/MediaBackup` (about 880 G free),
  never the internal disk and never the film disk.
- **Cost history:** the `tiny` whole-film map costs about 12 CPU-minutes per film-hour, 25 minutes per film at worst
  (`soundtrack-timing-plan.md`). Whisper encodes a padded 30 s window for every clip however short, so cost scales with the
  **number of passes**, not their length: short clips waste most of each pass, so the whole-film scan packs speech into
  full 30 s windows (one pass per 30 s of speech) and short clips are kept for cues and flagged segments.
- **OpenSubtitles:** VIP account, 1,000 downloads a day (`DailyDownloadLimit`). Searches use no download.
- **Single-file editions only**, as the drift check. Known multi-file: the three LOTR extended editions (`pt1`/`pt2`,
  6 files); the kit's first export prints the exact count. They get the "multi-file edition" reason, not a verdict.

## The checker

**Where it runs:** on workhorse, natively, as a small HTTP service started by `launchd` (B1). It reads the films from its
own disk (the server's `/media/<path>` is workhorse's `/Volumes/Media Library/Movies/<path>`; K1a proves the mapping on
every exported film), takes batches of clips from the app on dockermacmini (two at once, one per 2-thread worker), and has no database access.
It listens only on workhorse's LAN address with a shared secret (a server-side secret in both machines' `.env`, never
in the repo or the browser; `SECURITY.md` is updated in B1). The proof kit runs the same code by hand over ssh, as the
bench did.

**Playback first.** Each of the checker's two workers works one clip batch at a time (at most a minute or two of wall time each). Between
batches it waits while an `ffmpeg` runs on workhorse (the fallback transcoder), and the app's job sends no batch while
the server is playing (`PlaybackGuard`). A film's checking never competes with a viewing for more than one batch per worker (two at most).

**Toolchain (owner's call: belt and braces):**

1. **Silero VAD** (already used by the speech map): where the speech is.
2. **Whisper large-v3** (B), through faster-whisper, int8, CPU, 2 threads (owner, 2026-12-19: the stronger model; turbo
   was 20% cheaper on workhorse and is not used). Two uses:
   - **the scan:** the whole film's speech, packed by VAD into full 30 s windows (faster-whisper's own mode, with
     language detected per window, `multilingual=True`), transcribed with word times. A full window costs the same
     as a padded short clip, so this is far cheaper than clips: Shrek's 2,276 speech windows of the bench (2 s, hop 1 s) suggest
     roughly 40 to 75 minutes of speech, so 80 to 150 full windows against 679 short clips (the spike measures it);
   - **clips:** a 30 s pass on one clip (a cue's own clip, or a flagged segment's) for its language and transcript.
3. **VoxLingua107 ECAPA** (A), a second, independently trained language model, on **clips only** (cue clips and
   flagged segments, typically 2 to 8 s). On 2 s windows of film audio it does not separate English from other
   languages (bench: 81% of Shrek's English windows scored under 0.9); on longer clips it is unmeasured, so the design
   set measures it (Proof step 3). A runs on PyTorch, SpeechBrain's reference, in its own venv with the last PyTorch that
   has Intel macOS wheels (2.2.2; numpy 1 there, numpy 2 in the faster-whisper venv), SpeechBrain 1.0.3 (1.1.2 needs torch
   2.7.1 or newer). A costs well under a second a clip,
   so ONNX has nothing to gain and is dropped (owner, 2026-12-21).
4. **Text language ID** (T) of Whisper's transcript (a pinned, SHA-checked fastText `lid.176` model, CPU, milliseconds):
   used only to flag scan segments, never as a vote.
5. **Transcript match** (K0's normaliser, stop-words and word match, unchanged): an English transcript that matches
   the cue's own words marks the line as subtitling English (dialogue or lyrics).
6. **The ♪ rule** (v0.15.9) stays as it is, before everything: a mostly-♪ forced download never plays unless the owner
   chose or verified it.

**Agreement.** A window or line is **foreign** only when A and B both give 1 − p(en) at or above their bars (the top
language is logged, not used: an invented language or a mixed clip spreads its probability). A **line** is
**English** when B says English above its bar **and** B's transcript matches the cue's own words (K0's match): the
match is the second, independent evidence, so A's vote is not needed (A is weak on sung lyrics under music). A window
is English when both models say so. Everything else is **doubtful**: never counted as foreign or English, always
reported. Two independently trained models (VoxLingua107's YouTube speech, Whisper's web audio) are unlikely to fail
the same way on the same clip; the design set measures how often they do. **If A fails its design measure** (it does not
separate the right files' foreign lines from the wrong files' English lines: the share of right-file foreign-label lines
A scores foreign at the chosen bar under 90%, or its English side fails: Proof, step 3), A is dropped, the "both agree"
rule becomes B alone with a stricter bar, and the owner is told before the held-out run: the second opinion is then
only the transcript match and T.

### Per film, in order

Steps 4, 6 and 7 are kept as the starting design; "The rules, version 1" (below) replaces them.

1. **Scan (whole film).** Decode the chosen audio stream (`choose_stream`) to 16 kHz mono in 10-minute chunks, VAD,
   then B over the speech in packed 30 s windows. A segment is **flagged** when its window's language is not English,
   or T calls its text not English, or its average log-probability is under a bar (a foreign line Whisper heard as
   English babble), or it has no words (speech Whisper could not transcribe).
2. **Confirm.** Each flagged segment, cut to its own clip, gets B's own pass and A. Output: **foreign runs** (both
   agree), **doubtful runs**, and their total seconds.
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
   **Text match first (K1c, 2026-12-23).** Before any model hears a line, the file's words are looked for in the scan's own
   transcript, at any time: when enough lines are found, all moved by about the same amount, the file subtitles English
   speech or song (translations of foreign speech are not in the transcript), and it is refused without the lines step,
   even when it is out of time. Only unflagged segments count, since Whisper can render foreign speech as English. The
   starting bars: at least 10 lines at one shift (within 3 s), and at least half of the lines that fall on transcribed
   speech at that shift. The design set tests them; no right file may be refused.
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

Written for the starting design. Under the rules, version 1: U, D, M, the offset cross-check and the misplaced and
doubtful shares catch nothing; a wrong or late file is caught by not fitting, and a mostly doubtful file can be Good if it fits.

- **Short foreign line inside an English scene:** the scan's weak point, since a 30 s window starts with one
  language. It is caught by any of the flags (per-segment language with `multilingual=True`, T on the segment's text,
  a low log-probability, an empty transcript) and then judged on its own clip, never a stretch. The design set
  measures the flags' recall (at least 95%), the brief-foreign held-out stratum and H2b test it, and a candidate's
  cues are always judged on their own clips whatever the scan found.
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
- **Invented language** (Klingon, Dothraki, alien): A and B may call it something not English, English, or nothing at all. A film on the
  invented-language list is never Not needed (rules, 4). No right file for such a film was in the design set.
- **Sign language:** no speech under the lines, so the candidate is unplaced (step 7) and the film Couldn't confirm,
  never Not needed.

## The rules, version 1 (2026-12-31)

Set on the design set. They are **frozen by the commit that records the last of the owner's three answers**: the design set's
disputed clips (open; Proof, step 3), flag recall (**answered 2026-12-31: 81% accepted, on the condition in Proof, step 4**), and answer 4 (**answered 2026-12-31:** nothing plays
while a film is Couldn't confirm, until the owner approves a file by hand). Only the disputed clips are open. That comes before the held-out set is drawn. They **replace steps 4, 6 and 7 of "The checker"** and all their bars (E, M, S, C, F, X, U, R, D);
where older text here disagrees, these rules win. The models, the scan, confirm, the text match's bars and the agreed foreign runs
(both models 1 − p(en) ≥ 0.8, gaps up to 1 s joined) are unchanged. Everything is computed offline from the scan, confirm and text
results; the lines step decides nothing any more and is kept as evidence.

**1. Does the film need subtitles?** Over the flagged segments of 100 ms or more (each counted up to the 30 s heard), yes when either holds:

- **unsure speech:** the segments whose p(en) by B is under **0.35** total **45 s** or more;
- **one sure clip:** a segment of 2 s or more where B names one language at p ≥ 0.8 and A's p(en) is at most 0.2. The language
  must not be English, Welsh or Nynorsk: Whisper gives the last two to noise.

**2. Is the candidate the film's English?** The text match at the served speed: refused.

**3. Does it fit the film's foreign speech?** The score is the agreed foreign time under a cue (cues joined where they overlap; all
times rounded to 100 ms). A route is passed when both hold:

- **better than chance:** the same score, search included, with the foreign time rotated round the film by a random amount, 999 times. At
  most 4 of the 999 do as well (p ≤ 0.005). The rotation is between 10 minutes and the film's length less 10 minutes: a
  smaller one lets the ±300 s search undo it and find the true match again, which hides a file far out of time.
- **more than luck in one scene:** the score is at least 5 times what the cues' share of the film would give. Then two shares: at
  least 26% of the foreign runs are 30% covered; at least 22% of the joined cues lie 30% on foreign time. A *moved* file
  needs both, having had thousands of places to match; the other routes need one.

The routes, in order; the first passed gives the timing:

- **moved:** the best shift within ±300 s (100 ms steps) at three speeds (served, ×23.976/25, ×25/23.976), tried only when it scores at
  least 1.5 times the served timing with no shift. Ties: the smallest shift, then the served speed. It plays at that speed and shift.
- **served:** the best shift within ±1 s (200 ms steps) at the served speed. It plays as served: the shift is not applied.
- **by its words:** the speed of the three at which the text match finds most cues (ties: served), when that is at least 4, moved by
  that match's own shift; then as *served*. It plays at the match's speed and shift. A file that reads as the film's
  English only at a changed speed is not refused.

A file that passes no route is **unplaced**. Three routes at 0.5% each make up to about 1.5% a wrong file by chance alone; the "one scene"
condition must bring it down, and gate H1b measures that. The random generator is not fixed: a file whose chance count is 2 to 7 of 999
is run again with 9,999 rotations (at most 49).

**4. Verdict.**

- **Good:** the film needs subtitles and a candidate fits. A file that only fits moved or at another speed is Good once it is.
  Of several that fit, those within 0.05 of the highest coverage (share of foreign time, on the route each passed) stay; of them the one with fewest cues found by the text
  match at the speed it would play at, so that right lines plus English ones don't win; then the existing precedence. No design film had two that fit, so this
  order is untested.
- **Not needed:** no need, every candidate is refused or none exists, and the film is not on the invented-language list.
- **The invented-language list** (owner, 2026-12-31: invented speech matters): films that published sources say have dialogue in an
  invented language (alien, Elvish and so on). For films outside the design set it is written before their results are read. The sound can't rule
  such speech out (Proof, step 3), so a listed film is Good through a file that fits, or Couldn't confirm; never Not needed. A film that
  belongs on the list and isn't there gets no such protection.
- **Couldn't confirm:** everything else, and nothing plays until the owner approves a file (answer 4). The reason is one of: "invented language: the sound can't settle it" (no need,
  on the list, no candidate left), "foreign speech, no file" (need, no
  candidate, or all refused), "no file fits: another cut, or out of time?" (need, unplaced), or "a file, but no foreign speech
  heard" (no need, a candidate not refused). The times to listen at are the three longest foreign runs, or the unplaced file's first three cues;
  with neither, the three longest flagged segments whose p(en) by B is under 0.35, if any.

Uncovered foreign runs of 2 s or more are reported, never a bar: right files leave runs of up to 23 s.

## Cost

Measured on workhorse (bench, below), reported per film, and reported against the three-hour guide (G-cost below), at 2 threads, large-v3:

- **Lines:** about 190 cue clips a film with candidates (61.8 eligible cues × 3.07 candidates) × 20 s = about 1.1 h
  of wall time (2.1 CPU h). A line widened over its neighbours takes two encoder passes (joined clip, own clip), so it can
  cost up to about twice that before sharing between candidates; K1b-1 measures it.
- **Scan:** one 30 s pass per 30 s of speech, plus decoding a full window's words (dearer than a short clip's). It was
  estimated at 20 to 25 s a window; **measured (2026-12-21) at 42 to 44 s a window**, 112 and 153 windows, so 1.4 and 1.8 h
  of wall time on Shrek and Marigold.
- **Confirm:** one clip pass per flagged segment, unbounded in advance (a mostly foreign film flags most of its speech);
  measured at 20 to 21 s a pass with a transcript (168 and 235 passes), about 40% of the scan's cost. The `confirm` step
  does not rescan: it reads the scan's result and runs A (well under a second a clip) and B's language-only pass (one
  encoder pass, no decoding) on each flagged clip, and a transcript only on the K-check lines. It prints a would-skip
  projection (how many flagged clips A calls English at p(en) 0.9, 0.95 and 0.99, how many of those B calls not English,
  and how many Marigold cue lines would be lost) but skips nothing. **Measured (2026-12-22):** neither saving is
  real, so every flagged clip gets both models. At p(en) 0.9 A would skip 19 of 380 flagged clips (5%), and B's
  language-only pass takes about 41 CPU s a clip, the same as a full pass on the bench (40): the encoder is the cost.
- **A shared machine:** workhorse is also the owner's build machine by day, so the backfill runs slower then than these
  figures.
- **Total:** about 1.6 to 2.1 h of wall time for a film with candidates, and under 1.5 h for one without, before
  confirm: the estimate from before the scan was measured. Measured: scan and clip passes took 2.4 and 3.1 h on Shrek
  and Marigold, before the lines.
  The upper end can pass two hours; the spike (Proof step 2) measures the scan and confirm on Shrek and Marigold, and
  G-cost reports it to the owner. Wall times are one worker's; the spike also measures a pass with both workers busy.
- **The budget (owner, 2026-12-20):** about **three hours of wall time per film on workhorse** (niced) is a guide, not a hard
  limit; getting the subtitles right comes first. (It was "an hour or two", then two hours.)
- **Backfill:** the scan for all 1,080 films and the lines for the 197 with candidates. Two processes of 2 threads
  side by side (workhorse has 4 cores), round the clock, paused for playback: about nine weeks on a quiet machine by the K-check
  costs, before the lines step is measured. The owner accepted weeks; the spike gives the figure, and past six weeks it is
  reported to the owner.
- Never a smaller Whisper than large-v3 without the owner's word.

## Proof (before any build)

**The kit, two PRs (aim 1,200 lines each), in `scripts/forcedcheck/`** (K0's cue normalising and word match, and the
bench's Python, venv and model fetching on workhorse, are reused; `scripts/linecheck/` is deleted afterwards in a
deletion-only PR):

- **K1a, two PRs:** **K1a-1** (export, run script, scan, B's clip pass, the K-checks' B parts) and **K1a-2** (the `confirm` step, never
  a rescan: A, VoxLingua107 on PyTorch in its own venv, and B's language-only pass on every flagged clip, with the full
  transcript only for the K-check lines). `export.sh`, run on dockermacmini: read-only psql export
  of each film's media path, audio streams (no chosen stream is stored; `run-mac.sh` chooses it as the speech map does)
  and stored candidates as served, copied to workhorse. `run-mac.sh`, run on workhorse over ssh: the pinned Python and wheels
  the models, the path mapping check, the disk check on `--home`, `nice -n 19`, the
  ffmpeg wait between batches. `forced_check.py` steps 1–2 (scan, flags, confirm) with both models' raw outputs.
  Plain-Python tests in `scripts/test/forcedcheck/`. Its runs are the K-checks, then the spike (Proof steps 1 and 2).
- **K1b, two PRs:** **K1b-1** (steps 3 and 5: the `lines` step, both models' raw outputs on every eligible line of every
  stored candidate, as served) and **K1b-2** (steps 4 and 6, offline from the saved JSON, no model: runs, the offset
  cross-check, line verdicts, scores and doubtful seconds, with the bars as parameters).
- **K1c, one PR:** the text match (step 5), and a `queue` command that takes every film of an export through scan, confirm,
  text match and lines, skips what is already done, goes on past a film that fails, and can be stopped and started again.
  Its scan leaves out the clip pass, which confirm repeats (about an hour a film).

- **K1d, one PR (before the held-out gates are scored):** the rules, version 1, as a kit step, offline from the saved JSON, tested against
  the design set's verdicts. The planner's own scripts produced those. It takes the invented-language list as an input and prints each listed film's
  verdict with and without it.

The rules, the flag bars and run merging are applied offline from the JSON: tuning never reruns the
models, because the scan transcribes every window and confirm runs on every segment any flag would catch at its
widest setting (fixed before the design run).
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
   two hours for some model, and the backfill fits three months; else the owner decides before any code is written.
   (This is the gate as run on the server. On workhorse it is replaced by the Cost section's budget, with six weeks
   for the backfill, and by G-cost.)

   **Bench result (server, 2026-12-19).**
   - The server's CPU is an Intel i7-3615QM (2012, 4 cores and 8 threads) without AVX2.
   - On Shrek, VoxLingua107 scored 1,851 of 2,276 speech windows (81%) below 0.9 English, in 679 clips. At 0.5 the
     count barely moved. So on 2 s windows of film audio the cheap filter does not filter. This was checked: the
     log-probabilities are exponentiated correctly. Map CPU: decode+VAD 84 s, A 1,105 s.
   - Whisper at int8 with 2 threads, CPU seconds per pass including the clip's decode: large-v3 145, peak RSS 3.9 GB
     (cgroup peak at the 4 GB cap); turbo 115, peak 2.4 GB.
   - Cues: 61.8 eligible per forced file (209 files); 3.07 candidates per film (corrected for the cap; 197 films have
     any, 73 at the cap); 1,080 films.
   - Gate FAILED, as the bench reported it (869 passes a film plus the map's 0.33 CPU h; turbo's end implies about
     110 s a pass against the 115 above, a gap not explained, and with 115 s it would be 28.1 h): 26.8 to 35.3 CPU h per film against 2 h, and 1,206 to 1,590 days of backfill against 90.
   - Owner's decision (2026-12-19): the checker moves to workhorse ("Study"), the 2018 Mac mini that holds the films.
     It has an Intel i3-8100B (4 cores, 3.6 GHz, AVX2), 32 GB of RAM and macOS 15.7, and is always on. The bench is
     rerun there natively for Whisper (`bench-mac.sh`, `dev-and-testing.md`).

   **Bench result (workhorse, 2026-12-19),** the same 20 clips, CPU and wall seconds per pass with the clip's decode:

   | Model | 2 threads | 4 threads | Peak RSS |
   |---|---|---|---|
   | large-v3 | 40.1 CPU, 20.4 wall | 59.2 CPU, 17.0 wall | 3.9 GB |
   | turbo | 31.8 CPU, 16.0 wall | 46.4 CPU, 13.3 wall | 3.0 GB |

   - About 3.6 times the server's speed. Four threads barely beat two, so the checker runs two processes of 2 threads.
   - Cue clips only, large-v3 at 2 threads: 2.1 CPU h and 1.07 wall h a film; the 197 films with candidates take about
     9 days in one process. Within the budget.
   - The wide net of short clips still fails (10 CPU h a film), so it is replaced by the scan in packed 30 s windows
     (The checker), whose cost K1a measures first.
   - **Owner's decision (2026-12-19): large-v3.**

1. **K-checks** (kit faults only; fixable only in decoding, seeking, stream choice, offsets, I/O):
   - Shrek's ten English stretches (2–4 s, speech-map p_en ≥ 0.9): at least 9 English by B. A's results are reported,
     not gated (A is measured in the design set).
   - Marigold's Hindi file (sidecar 199, 13 eligible lines): at least 80% foreign by B; A reported.
   - The scan flags at least 10 of Marigold's 13 eligible cue times (a flagged segment overlapping the cue).
   - A second failure after a kit fix counts as the toolchain failing: the plan stops and is rethought.
   - 2026-12-20, first run on workhorse: (a) 9/10 and (b) 11/13 passed; (c) 3/13 failed because faster-whisper returned no
     segment for 10 of the lines. This was a kit fault: the plan's step-1 flag "no words (speech Whisper could not
     transcribe)" had been built as empty segment text, which faster-whisper never returns. The fix builds that flag as
     written (VAD speech with no segment: `untranscribed`), so it changes no bar or rule of the measure. Under the
     second-failure rule, a failure of the rerun stops the plan. Cost, for the spike: the scan took about 40 s of
     wall time a window, not 20; Shrek 112 windows and Marigold 153, plus 71 and 125 clip passes at about 19.5 s; peak RSS
     6.9 and 7.4 GB.
   - 2026-12-21 rerun after the fix: (a) 9/10, (b) 11/13, (c) 12/13, all PASS. Cost, for the spike: Shrek scan 4,960 s,
     112 windows at 44.3 s; clip passes 3,566 s, 168 passes at 21.2 s; 158 of 1,076 segments flagged. Marigold scan
     6,390 s, 153 windows at 41.8 s; clip passes 4,784 s, 235 passes at 20.4 s; 222 of 1,556 flagged. Peak RSS 6.8 and 7.4
     GB. The clip passes are about 40% of the cost, so K1a-2 builds the confirm step without a rescan (below).
   - 2026-12-22, the confirm step (reported, no gate). The K-check clips: A calls 13 of 13 Marigold lines foreign (B 11)
     and 6 of 10 Shrek stretches English (B 9). Cost: A 73 s and 65 s a film; B 6,892 and 9,721 CPU s for 168 and 235 passes.
     Its wall times are not used: the owner's builds were running for at least part of the run.
     A failed on 8 flagged segments, all 2 to 8 ms long: too short to hold speech, so K1b marks them "too short".
     On the other flagged segments, at the default bars (0.8):

     | | Shrek (156) | Marigold (216) |
     |---|---|---|
     | both foreign | 1 | 35 |
     | both English | 19 | 4 |
     | A foreign, B English | 28 | 47 |
     | anything else (one or both unsure) | 108 | 130 |

     Agreement keeps false foreign runs rare on an English film (1 of 156), where A alone would give 101. But 136 of
     Shrek's 156 are **doubtful**, so its doubtful seconds may pass D's default (60 s) and turn Not needed into
     Couldn't confirm. K1b-2 reports each film's doubtful seconds; D and the window rule are settled on the design set.
   - 2026-12-23, the lines step and the scores (reported, no gate):
     - **Marigold 199:** 13 eligible lines: 10 foreign, 1 silent, 2 doubtful; coverage 28% of 73 s of agreed foreign speech, 8
       uncovered runs, the longest 6.3 s; the shift agrees. C's default (0.8) would reject this right file.
     - **Shrek 144:** 235 eligible lines: 188 silent, 41 doubtful, 6 misplaced; 1.1 s of agreed foreign speech. The file is
       **out of time**: the scan's transcript holds the words of 35 of its lines, 27 of them 19 to 30 s before the cue
       (about 23.5 s), from minute 2 to 71. The offset cross-check cannot see this, having almost no foreign speech to
       lay the cues on. Hence the text match (The checker, step 5).
     - **Doubtful time:** 270 s and 338 s against D's 60 s. 221 and 257 s of it is `untranscribed`: the VAD heard speech and
       Whisper no words. Letting B alone call a window English at 0.8 leaves 155 and 162 s and touches one foreign line,
       so the rule for wordless sound is what the design set must settle.
     - **Line transcripts:** 18 of 37 agree with the scan's text at the same time; clips cut mid-word explain some of it. Not settled.
     - **Cost:** Shrek B 14,829 s wall (10,961 CPU s), 241 passes, on a machine busy with something else; Marigold 386 s, 14
       passes. Widening rarely needs a second pass: 45 to 48 CPU s a line.
2. **Spike** (cost only; A runs on PyTorch, settled in K1a-2): the scan's and confirm's cost on two whole films
   (Shrek and Marigold, already K-check films; the spike prints cost only, no score): wall and CPU time, passes, peak
   RSS, disk, and wall time per pass with both workers busy. The model is settled (large-v3).
3. **Design set** (all seen before; tune here, freely):
   - Wrong files: Shrek 144, Tangled 160, The Jungle Book 187, WALL·E 210, The Sword in the Stone 202, Peter Pan 213,
     Robin Hood 136, Cinderella 80 (mouse chatter). Their films are expected Not needed. (Labels corrected below: 80 is right; 155, 169 and 183 are wrong.)
   - Right files: Encanto 94, Creed III 83, The Force Awakens 155, Marigold 199, Captain Phillips 220, Schindler's List
     141, Man on Fire 123, The Water Diviner 203, The Hobbit: The Desolation of Smaug 183, The Da Vinci Code 169, X-Men:
     Apocalypse 216, Angels & Demons 42, Rush 140, The Good Lie 177. Expected Good.
   - Ten English-only films with no candidate (TMDB spoken languages English only), seed 1: expected Not needed.
   - All other stored candidates of these films are scored too, so ranking is designed on real competitors.
   - A's English side is measured on the films without foreign speech (the wrong files' films and the ten English-only ones):
     the seconds that both models call foreign. The text match keeps most wrong files from the lines step, so their lines
     are no longer the measure. The foreign side is unchanged.
   - A's measure (above, "If A fails its design measure") and the scan's flag recall (the share of right files'
     eligible cue seconds that some flagged segment overlaps; it must be at least 95%) are reported here, before
     any bar is frozen. If recall is under 95%, the flag bars are widened (the kit runs confirm at the widest setting,
     so this is offline); if it stays under 95%, the owner is told before the held-out set is drawn.
   - **2026-12-31, the design run (32 films, none failed; about 5 hours a film beside other work):**
     - **Text match:** refused 6 wrong files (136, 144, 160, 187, 202, 210) and no right one.
     - **Doubtful time cannot be a bar:** 30 of 32 films are over D (60 s), at 77 to 464 s. B's p(en) under 0.35 separates them: at
       most 36 s on the 15 films that need nothing; 34 and 31 s on Cinderella and Creed III, which the sure clip catches; 52 s or more
       on the other 15.
     - **Coverage cannot be a bar:** right files cover 2 to 61% as served, 69% at best when moved.
     - **Labels corrected:** Cinderella 80 is a right file (it translates a French exchange). The Da Vinci Code 169 and The
       Hobbit 183 were cut for another version: 169's shared lines drift from -64 s to over -1,000 s even at the right speed, and
       183's cues run 12 minutes past the film's end. Both count as wrong files here. Two of the ten "English-only" films have
       foreign dialogue: One Chance (Italian) and The Ring (below). 80, 169 and 183 were settled by the planner reading
       the cues against the transcripts, not by ear.
     - **Out of time as served:** Rush 140 (+21.6 s), The Water Diviner 203 (-4.5 s), X-Men: Apocalypse 216 (+201.1 s), The Good Lie
       177 (made for 23.976 fps, the film runs at 25).
     - **155 relabelled wrong (2026-12-31).** The Force Awakens 155 is on time, but it is a fan's file: most of its lines put words to a
       droid's beeps and to creatures the film leaves untranslated. Between 43:36 and 45:27 it has nothing, and that is the gang scene whose invented
       language the film does subtitle ([Language Log](https://languagelog.ldc.upenn.edu/nll/?p=23527) quotes one of the lines). Settled by the planner's reading.
     - **The verdicts under the rules:** all 12 right files are Good (8 as served; 140, 177, 203 and 216 once moved). The Force Awakens is Couldn't
       confirm, which is correct: its only file is wrong.
       No wrong file is Good. Of the 15 films that need nothing, 14 are Not needed and Peter Pan is Couldn't confirm (its file, 213, is not
       refused). No film labelled as needing subtitles is Not needed. In all: 12 Good, 14 Not needed, 6 Couldn't confirm.
     - **Wrong pairs:** each of the 22 files against every other film that needs subtitles, 359 pairs: none fits, before any rerun with 9,999 rotations, which K1d applies (7 did when a moved file needed only one of the two shares). The "one scene" condition was
       fitted to the pairs that chance alone let through, so its real rate is for the held-out set to show.
     - **A, foreign side: passes.** Of the lines B calls foreign in the eight files that fit as served, A agrees on 343 of 344. But A calls nearly every line
       foreign, so it adds little. English side: both models call at most 17 s foreign on a film that needs nothing.
     - **Flag recall: 81%, under the 95% bar.** Of the eligible cue time that falls on speech, at the timing each of the 12 files fits, that share touches a
       flagged segment (42 and 80: 49%; 177: 63%; the others 79 to 95%; 141 has one eligible line, not flagged). Some of these cues sit on English speech. The flags already ran at their widest, so
       widening means rerunning confirm. **The owner accepted 81% on 2026-12-31, on a condition** (step 4, brief foreign speech).
     - **Disputes for the owner's ear:** nine clips of 2 s or more on six films labelled Not needed: 101, 752, 786, 789, 898 and 990 (four clips). Answers: open.
     - **The Ring (964)** is the Japanese original under the wrong catalogue entry (owner, 2026-12-31), so it is no English-only film. The owner thinks
       its subtitles are burned in: foreign speech, no file, and perhaps nothing missing. The sound can't show that (owner's answer 5).
     - **Invented speech (2026-12-31, offline):**
       - *Judging it from the file fails.* The rule tried: the cues sit on speech for which Whisper wrote no words, more than chance
         allows. It passes 155 (p = 0.001), so the fan's lines would play, and 7 of 682 wrong pairs (each file against every other design film),
         and Tangled's wrong file 160 on its own film (which the text match refuses);
         as served it misses six of the 12 right files at p ≤ 0.005 (80, 83 and 94 are on time; 140, 177 and 216 are not). Whisper also writes no words for English it can't make out, for noise and for beeps. Not adopted.
       - *A right file could still fit under the existing rules.* The models agree that one 3 s clip of the gang scene is foreign. A made-up file with only that
         scene's lines (3 or 4 cues, timed by the planner from the speech detector) fits as served on that clip alone, with none of 9,999 rotations as good. It is one
         invented example, timed by someone who had seen the results: encouraging, not proof.
       - *Need is the weak side.* The two films known to have invented speech have 58 s (The Force Awakens; 30 s of it is one long clip)
         and 52 s (The Hobbit, whose file has 102 cues) against the 45 s bar. With less such speech and no file, a film would
         come out Not needed. Hence the invented-language list (rules, 4) and the invented-language films in the held-out set.
     - **A caution:** the rules were chosen on these films, and the need margin is thin (36 s against 45 s). Only the held-out set tests them.
   - Not here: the 17 burned-in films of `burned-in-subtitles-plan.md` are not run until the bars are frozen (they
     are H2b's test films); their doubling is reported apart, never gated (owner's answer 5).
   Tuning ends by writing the frozen bars and rules into this plan in a commit **before** the held-out set is drawn.
4. **Held-out set** (drawn after the freeze, by seed 2, from films outside the design set and the burned-in 17; about
   50 films): 15 with stored OpenSubtitles forced downloads, 10 with an owner's file, 15 English-only with no
   candidate, 5 with **brief** foreign speech (a stored right file of under 10 lines, chosen by reading), and 5 with an **invented
   language** (from the invented-language list, with or without a file).
   - **The owner's condition on flag recall (2026-12-31):** if any brief-foreign film is missed because its speech was not flagged, the flags are
     widened and tested again on **new** films (the next seed) before the check is used on the library. Missed means that no flagged segment touches
     its right file's foreign cues, and that either it is not Good, or it is Not needed with its file withheld. This holds even when every gate passes.
   - **Invented-language films:** the list is written from published sources over the whole library (single-file editions). The five are drawn first, by seed 2, before
     any result is read; two of them have a stored right file if two exist. Listed films are then left out of every other stratum. With
     fewer than five, all are taken and the number is stated.
     - **Labels:** Good with a right file; "subtitled, no file" or "not subtitled" from a published source; else "needs ears".
     - **Gates:** they are scored with the list, so H2 and H2b can't fail on them: this stratum tests whether a right file fits (H3) and a wrong one
       doesn't (H1), not need. The number that would be Not needed without the list is reported to the owner.
   - **Foreign speech, no file:** every held-out film labelled Good is also run with its candidates **withheld**
     (offline, from the same JSON: the scan covers every film whatever its candidates), and so are the 17 burned-in films
     (labelled by the owner by eye; their need is known). Each must come out Couldn't confirm ("foreign speech, no
     file"; for a listed film, "invented language" is right too), never Not needed: gate H2b.
   - **Wrong candidates, at least 10.** Before drawing, the planner reads the cue text of every stored forced download
     outside the design set and lists the wrong ones (lyrics, English dialogue). ♪-marked lyric files count: the gates
     score the audio measure with the ♪ rule switched off. The held-out set takes at least 5 of these by seed 2. If
     fewer than 10 wrong candidates result, decoys make up the rest: another held-out film's right file (wrong film),
     which must not be chosen. Apart from the 10, right files shifted by 60 s are tried too: one may be chosen, but only moved
     back to within 1 s of the timing its unshifted file gets.
   - **Labels before any score:** the planner reads every candidate's cue text and the film's published spoken
     languages, and writes a label per film (Good with which file, Not needed, or "needs ears") and per candidate
     (right or wrong) into `~/forced-check/labels-heldout.json`; its SHA-256 goes into this plan in a commit before the
     run. "Needs ears" films go to the owner as clips with times (all held-out clips share **one budget of 25 per round**: these first, then label disputes, then
     the English-only runs below), chosen from the labels, never from
     scores. A film left without a clip when the budget runs out is "unknown"; more than 3 unknowns fail the round (the hard cases can't be dropped).
   - **Label disputes, by ear.** TMDB's spoken languages often omit a short foreign line, so a film labelled Not
     needed may be wrong. In the design set before any bar is tuned, and in the held-out set before the gates are
     scored, **every** film where the label and the agreed foreign runs disagree (a run of 2 s or more on a film
     labelled Not needed, or none on a film labelled needing) goes to the owner as a clip at that time. The owner's
     ear settles the label; each change is logged here. These clips are chosen by disagreement in both directions
     and decided by ear, not by the measure, so they are not leakage. Expected a handful. In the held-out set they come out of the 25, after
     the needs-ears clips; a disputed film left without a clip is "unknown" and counts toward the 3-unknown limit.
   - **The flags' recall is tested by the brief-foreign films and H2b only** (changed 2026-12-31). The plan had B's clip pass run
     on every segment of the 15 English-only films, to find a short foreign line that TMDB and the flags both miss. The kit
     doesn't do that, and about 1,000 clips a film at 25 s is 7 hours each. The gap is stated: an English-only film whose foreign
     line was never flagged would pass unseen.
5. **Gates on the held-out set (all must pass):**
   - **H1, no wrong file plays:** no candidate labelled wrong (decoys included, and any stored full English file of a
     held-out film, from `forced-subtitles-plan.md` phase 5 (full English subtitles) or an embedded text track, added as a superset decoy) is the file that would **play** under
     the rules, version 1. Zero allowed. A file shifted by 60 s that plays within 1 s of its unshifted file's timing is right, not wrong; shifted
     files never count toward the 10 wrong candidates.
   - **H1b, wrong pairs (added 2026-12-31):** every held-out candidate is also tried, offline, against every other held-out film that
     needs subtitles. At most 1% may fit.
   - **H2, no needed film left bare:** no film labelled needing subtitles is Not needed. Zero allowed.
   - **H2b, need found without a file:** no film in the withheld runs is Not needed. Zero allowed.
   - **H3, right files found:** at least 80% of films labelled Good with a right file are Good with **that** file (or
     another right one); the rest must be Couldn't confirm, never a wrong verdict.
   - **H4, few false doubts:** the **projected library count of false doubts** (films labelled Good or Not needed
     that end Couldn't confirm) is at most 50. Each stratum's share is weighted by that stratum's real share of the
     library (films with an OpenSubtitles download, with an owner's file, with neither; listed invented-language films are their own share, taken out of the other three). A listed film
     whose speech the cinema left unsubtitled counts as a false doubt. True doubts (films labelled
     as needing subtitles with no right file: burned in or never subtitled) are correct answers, not failures; their
     projected count is reported to the owner as its own number.
   - **G-cost:** mean wall time per film on workhorse (2 threads, niced) reported against the three-hour guide (over it, the owner is told the figure; the gate does not fail on it), **projected to every
     candidate**: each held-out film's
     OpenSubtitles forced results are counted from its stored search results (no download; distinct file ids), and
     its cue passes scaled from the stored files' (if the stored results are themselves capped, twice the cap is
     used, and the `report` run measures the real figure); peak RSS reported; the backfill projection
     (two processes) reported against six weeks, and past it the owner is told. B3a skips a downloaded file whose normalised cues hash the same as one already stored.
   A failure means iterating: the failed held-out set joins the design set, the measure may change, and a **new**
   held-out set is drawn with seed 3 (and so on) from films not yet used, labelled the same way. If the wrong
   candidates outside used sets run below 5, decoys fill the stratum and this is stated. Each round is recorded here.

**Labelling leakage rules.** The planner never reads a score of a held-out film before its label hash is committed. The
owner's ear clips are chosen from the labels file, not from scores. Every bar is fixed in a commit before its gate run.

## Build (after the held-out gates pass; each PR at most 1,500 changed lines; estimates in brackets, kept near 800 because PRs come out 1.5–1.9× their estimate)

- **B1, the checker service (about 800):** the kit's code as a native service on workhorse: a `launchd` job, a minimal
  HTTP endpoint on workhorse's LAN address with the shared secret, taking one batch and returning its JSON, with
  cancel; an install script (the pinned Python, wheels and models on `/Volumes/MediaBackup`), run by the owner over
  ssh, and the checker's own version; `operations.md` and `SECURITY.md` updated.
- **B2, storage (about 800):** tables `forced_check` (edition, verdict, reason, times, the check's key: media file id and size,
  candidate set hash, model revisions, measure version, whether the film is on the invented-language list, checked at) and `forced_check_candidate` (sidecar id, scores,
  refused, rank); entities, repositories, the JSON parser.
- **B3a, every candidate (about 700):** `DownloadPlan.MAX_DOWNLOADS` lifted for forced downloads so every
  OpenSubtitles "foreign parts only" result is stored (within the daily quota), behind the switch at `off` (nothing
  new plays: an extra download is stored, not chosen).
- **B3b, the client (about 600):** the Java client for B1 over the LAN (batches, cancel, timeouts, the secret from
  `.env`) and its tests.
- **B3c, the job (about 700):** after the speech-map job, the same queue rules
  (`PlaybackGuard`, timeout, back-off); a film imported after the job's first run (its import time later than a first-run time the job stores) goes ahead of every film imported before it (owner, 2026-12-19: the owner plans no imports before the baseline, but one that happens is not left behind the backfill); within each group, oldest import time first; the film in progress finishes first; at most two clip batches at once (one per worker) with `PlaybackGuard`
  checked between batches; waits for each candidate's alignment and retime to settle; reruns when the key changes.
  Film status Preparing until done.
- **B4a, the owner's approval always wins (about 600; needs none of B1 to B3, so it can go first):** an approval ("Looks right" or a pick) beats every automatic
  proof, among owner's files and downloads alike, and the latest approval wins; no job retimes, restores or moves the lines
  of a file marked "Looks right". A picked file is still retimed and fitted to the film, and stays picked, until it is also marked "Looks right". A forced
  track inside the film file can be approved, stored for the edition. An approval ends only when the owner changes it, or
  when what was approved is no longer there: the file's lines (other than by a picked file's own retime), the edition's part files or the film's identity (IMDb id) changed. A file rewritten with the
  same lines keeps it. Tests: an approved download against an automatically proven owner's file, and against an older proven download; two approvals;
  a retimed file approved, then a new measured rate; `retime=restore`; a picked file at another
  frame rate, retimed on arrival and still picked.
- **B4, the rule (about 800):** switch `cinefilm.subtitles.forced-check`: `off`, `report` (default: score and show, change
  nothing), `auto` (the verdict decides what plays and the film's automatic need). Owner choices always win: an approved file plays whatever the verdict or the automatic need says, tested with a recheck
  after the approval (B4a comes first). **`auto` is not switched on before B5a and B5b are released.** How an imported film gets onto the invented-language list is
  settled here. A
  refused candidate's Fix panel line: "Not used: its lines are English speech, not translations."
- **B5a, Admin status (about 600):** the Preparing chip and the baseline count ("1,094 of 1,108 settled").
- **B5b, the owner list (about 700):** Couldn't confirm films, reason, times to listen at, the existing Needed / Not
  needed / Choose file controls and "Looks right", which approves the file (answer 4), also for a forced track inside the film file (B4a). It opens Admin's subtitle picker for a film with no file.
- **B6, forced picture tracks by size (after B5; for new rips, not the backfill):** DVDFab's tracks carry no forced
  flag, so an English picture track (`dvd_subtitle`, or `hdmv_pgs_subtitle` from a Blu-ray) is a forced candidate
  when its packet count is forced-size: at least 1 and at most 500. The 2026-11-14 inventory found forced tracks at
  6–82 packets, full tracks at 1,700–5,200 and empty placeholders at 0, so the bound sits in a wide gap; a track the
  bound misjudges is still scored like any candidate, so a full track taken by mistake is refused as English. Such a
  track is OCR'd to text in the checker (the OCR engine and its size counted against the disk) and scored and ranked
  with the others; it ranks first only on its scores, not on its source. The backfill doesn't need B6: that inventory
  found no film whose only forced lines were a picture track.

**Owner list size, before `report`.** H4's two projections (false doubts, and true "no file" films) are the expected
list, stated to the owner before the library run, with the number of films on the invented-language list.

**Then:** `report` on the server over the whole library (overnight, weeks if need be); the planner reads every
Couldn't confirm and every verdict that changes what plays today (Peter Pan and Robin Hood expected to stop
playing their lyric or English files); the owner works the list; then `auto`; then the library is declared
**baselined**: every single-file edition has a verdict under the current measure version or an owner decision, and
the owner list is empty. New imports may start.

## Owner's answers (2026-12-18)

1. **Memory:** a separate checker container with its own 4 g cap; the app's 2 g is unchanged. **Superseded
   2026-12-19:** the checker runs natively on workhorse (32 GB), after the server's bench failed.
2. **Disk:** prune as recommended (`docker image prune -a`, `docker builder prune`, never `docker volume prune`); the
   owner reports `df -h /`. The bench and the kit need about 10 G free; if pruning can't reach it, the owner names
   another disk for the models directory. On workhorse everything goes on `/Volumes/MediaBackup` (2026-12-19).
3. **Ripping:** DVDFab, settled. It handles DVDs well, forced subtitles included, and struggles with Blu-rays. Its
   tracks are pictures (`dvd_subtitle`) with **no forced flag** (inventory of 2026-11-14 in `forced-subtitles-plan.md`).
   The owner keeps every English subtitle track. Blu-ray rips carry whatever tracks DVDFab keeps; otherwise
   OpenSubtitles plus the checks. B6 therefore finds a forced track by its size.
4. **Couldn't confirm** (owner, 2026-12-31, replacing the 2026-12-18 answer that let the best candidate play): "nothing plays until I approve a
   file". An approved file plays from then on, and no later check undoes it. **Part of this exists:** "Looks right" in the film page's
   Subtitles, "Fix…" panel (`owner_verified_at`), and picking an OpenSubtitles file in Admin's subtitle picker (`owner_chosen_at`). Either
   makes the file count as proven, over a failed check, the lyrics rule and a forced track inside the film file. **Not yet true, so B4a builds it:**
   an approved file can lose to another that only an automatic check has proven, and a retime job can wipe a "Looks right".
   **Also missing:** the list of these films with their reasons (B5b), and approval of a forced track inside the film file (B4a, B5b).
5. **Burned-in lines played twice:** (a) accepted for the baseline; (b) a third picture measure, different from the
   two that failed (OCR the lower band of each cue's frame and match its words to the cue's), becomes its own plan
   after the baseline.
6. **Model (2026-12-19):** Whisper large-v3, the stronger model; its line checks fit the budget on workhorse (the scan is measured in the spike).

## What the owner does, in order

1. Done: the disk is freed and the owner's questions are answered.
2. Done: the bench on the server and on workhorse. Next, the K1 kit's commands when asked: `export.sh` on
   dockermacmini, then `run-mac.sh` on workhorse over ssh (`nohup caffeinate -i …`): K-checks and spike (an hour or
   two), the design set (a few nights), the held-out set (a few nights).
3. Listen to the design set's label disputes (expected a handful), then at most 25 held-out clips per round, given
   as film and time. A failed held-out round means another held-out run and up to 25 more clips.
4. After `report` on the whole library, work the owner list (expected size stated before the run; at most about 50
   films, or the plan stops first).

## Not in this plan

- Detecting burned-in lines from the picture (failed twice; its own plan after the baseline, owner's answer 5).
- Multi-file editions (listed, not checked).
- Full subtitles for foreign-language films, and trimming English lines out of a mostly right file.
- The credits work (another session).
