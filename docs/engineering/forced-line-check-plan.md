# Forced subtitles: hear each line, refuse files that subtitle English — plan

Status: **superseded 2026-12-18 by `forced-baseline-plan.md`** (its measure, model and three-refusal cap are replaced;
its kit K0 is reused there, not run as it stands). Was: plan, 2026-12-17, written at the owner's request ("Plan it now"); reviewed adversarially the same day and
revised. Nothing is built. The proof below comes first, and any failure of an accuracy gate ends this plan.

## Why

A forced subtitle file translates speech the viewer can't follow: a foreign language, sign language, an alien tongue.
It should not put English words on screen over English speech. On 2026-12-17, 80 of the 185 forced downloads playing
on the server had never had a timing or content check (their films have no English text track to compare with).
Reading them found song-lyric files playing as forced subtitles:

- **Lyrics marked with ♪:** Shrek (258 lines), Tangled, The Jungle Book, WALL·E, The Sword in the Stone. The ♪ rule
  (branch `fix/lyrics-not-forced`, built 2026-12-17: a FORCED download where at least half the cues are lyric cues, every
  text line starting or ending with ♪ or ♫, doesn't play) refuses these.
- **Lyrics with no ♪:** Peter Pan ("The second star to the right"), Robin Hood. No text rule can tell an unmarked
  English lyric from a translated line, and Encanto's file shows the risk: its lines are lyrics too, but of "Dos
  Oruguitas", sung in Spanish, so they are right (its file has no ♪, so the ♪ rule leaves it alone).
- **English dialogue:** Cinderella (the mice's chatter).

The owner (2026-12-17): marking films Not needed by hand is not the goal. A new film must get its forced subtitles
right on its own.

**Tried and failed the same day: the speech map's language.** For the lines that fall on speech, the share whose
stretch the `tiny` map hears as English (p_en ≥ 0.5) separated the 18 files already known (wrong lyric files 60–95%,
right files 42% or less). On the other downloads it failed: The Hobbit: The Desolation of Smaug (71%), The Da Vinci
Code (70%) and X-Men: Apocalypse (68%) have real foreign scenes and would have been refused. The map judges language
over a whole stretch of speech (several seconds, up to 30 s of audio), so a short foreign line inside an English
conversation takes the stretch's English verdict. This plan judges each line on its own.

**What the build buys, stated plainly.** The ♪ rule already catches the common case. On today's library the line check
adds two or three files (Peter Pan, Robin Hood, perhaps Cinderella), and the same kind of file in future films. For
that it costs a larger model in the image (about 480 MB), a few thousand lines of code over four PRs, and one to three
days of server CPU once, then minutes per new download. The owner asked for it on those terms; the proof decides
whether it works.

## The measure (frozen before any score)

For each line (cue) of a forced download, at the times it is **served**: `cues_text` (which already holds any retime)
shifted by the row's `offset_ms`, as the server applies it when serving.

1. **Eligible lines.** After normalising (step 6) the line has at least 3 words, and the cue lasts at least 1.0 s.
   Other lines are left out of both counts.
2. **Audio.** The film's chosen audio stream (the speech map's `choose_stream`), decoded to mono 16 kHz by seeking to
   each window (never the whole film). Only single-file editions are checked (the same rule as the drift check);
   downloads are stored against the edition's part 1, which is then the film's only file.
3. **The model.** faster-whisper `small`, int8, CPU, 1 thread, pinned to a Hugging Face revision with each file's
   SHA-256 checked, as `tiny` is in the image today. One encoder pass per clip, reused for language detection and
   generation (the pattern of `speech_map.py`'s `Language.analyse`).
4. **Language.** Detected on the cue's own clip, widened only over neighbouring cues of the same file (each starting
   within 1 s of the last), up to 3 s in all, as the cues' own clips joined end to end (the cap is on the summed length
   of the clips); never into audio that no cue of the file covers, which in a right file is
   usually English dialogue (the failure that sank the map rule). Whisper leans towards English on very short clips;
   the 0.8 floor in step 7 is the guard.
5. **Transcript.** Generated on the cue's own clip (no padding), in the detected language, never with English forced,
   `condition_on_previous_text=False`, beam size 5, temperature 0. Forcing English would make Whisper translate
   foreign speech into English, which would then match the translated subtitle.
6. **Normalising** (both texts): lower case; numbers spelt out as words; drop ♪ ♫, text in `[...]` and `(...)`, a
   leading speaker label (`GUS-GUS:`, one or two all-capitals words before a colon), leading dashes, HTML tags, and
   punctuation except an apostrophe inside a word; split on white space. Stop-words are a fixed English list of the 100
   most common words, frozen in K0.
7. **Heard as English.** A line is heard as English when both hold:
   - the detected language is `en` with probability at least **0.8**;
   - the words match: when the line has 2 or more non-stop-words, at least 2 of them, and at least half of them, are in
     the transcript; otherwise at least half of all its distinct words are.
8. **The file's score** = lines heard as English / eligible lines. **A file is refused when it has at least 10 eligible
   lines and a score of 0.4 or more.**

Translated subtitles can still be heard as English through a wrong language verdict (a foreign line Whisper calls
English and transcribes as an English rendering). Steps 4 and 7 make that less likely; the per-line gate below (G2)
measures how often it happens.

Nothing above is tuned after the proof starts. A change ends the proof and starts it again on new files.

## Proof (all before any build)

**Labelling, before any score is seen.** A file is **wrong** when it subtitles English speech or song that an English
viewer follows without help, and **right** when its lines translate foreign, signed or invented speech. Lines that
subtitle hard-to-follow English (strong accents, radio chatter, broken English: Captain Phillips' pirates, The Good
Lie) do not make a file wrong; the measure will hear them as English, and the gates below say how much of that a right
file may carry. The planner labels every file by reading its lines and the film's known languages; a file the planner
can't label goes to the owner, by its lines.

- **Wrong (must be refused):** Shrek 144, Tangled 160, The Jungle Book 187, WALL·E 210, The Sword in the Stone 202,
  Peter Pan 213, Robin Hood 136. Cinderella 80 is scored and reported, not required: the mice may not be heard as
  speech at all.
- **Right (must not be refused):** Encanto 94, Creed III 83, The Force Awakens 155, The Second Best Exotic Marigold
  Hotel 199, Captain Phillips 220, Schindler's List 141, Man on Fire 123, The Water Diviner 203, and the six that sank
  the map rule or came near it: The Hobbit: The Desolation of Smaug 183, The Da Vinci Code 169, X-Men: Apocalypse 216,
  Angels & Demons 42, Rush 140, The Good Lie 177.
- **Read and labelled before the run, or left out:** Alice in Wonderland 38, Poor Things 133, The Voyage of the Dawn
  Treader 168, Comic Book Origins 62.

None of these thresholds was fitted on these files: the 18 known files were used to try the map rule, not this
measure, and every number above is set here before any clip is heard.

**Gates (accuracy: any failure ends the plan).**

- **K-check, before any gate:** the kit must be shown to work, so that a kit fault (a wrong stream, a bad seek, an
  offset applied twice) is never read as the measure failing. (a) Ten stretches of 2–4 s from Shrek's speech map with
  p_en ≥ 0.9 are run through the same decode and model: at least 9 must be detected as `en` with probability ≥ 0.8.
  (b) The Second Best Exotic Marigold Hotel's file (Hindi; the owner heard its timing right on 2026-12-16): 13 of its
  16 lines are eligible (counted from its text on 2026-12-17, before any audio); at least 80% of them must be detected
  as a language other than `en`.
  A failed K-check may be fixed only in the kit: decoding, seeking, the choice of stream, the offset, and input and
  output handling. Nothing in "The measure" (model, window, bars, normaliser, stop-words) may change. If no such fault
  is found, or the K-check fails a second time, it counts as the measure failing and the plan ends. Each attempt and
  what was changed is recorded in the result.
- **G0, go/no-go first:** Peter Pan and Robin Hood are scored before anything else. If either scores under 0.4 the plan
  ends there: the files that justify the build are not caught, and nothing else is run.
- **G1:** all 7 required wrong files are refused.
- **G2:** no right file scores **0.2 or more** (half the threshold, so a pass is not a near miss), counted
  mechanically, with no judgement by reading. Two right files are named now as likely to subtitle hard-to-follow
  English as well as foreign speech: Captain Phillips 220 and The Good Lie 177. They are held to the refusal threshold
  instead (under 0.4), and their heard lines are listed for the owner (open question 3).
- **G3, the rest of the library:** every other present forced download of a single-file edition is scored (about 160
  files). For each file the measure would refuse, the planner reads its per-line detail: each heard line's time, its
  detected language and probability, its transcript beside the subtitle. A refused file is a pass only when its heard
  lines are English speech or song; any file whose heard lines fall on foreign speech fails G3, and any the planner
  can't decide goes to the owner, or counts as a fail. Files scoring 0.25 to 0.4 are listed in the result as the margin.

**Cost (reported, not a gate).** Seconds per line and minutes per film, from the run. The build decision weighs it;
speed doesn't change whether the measure is right.

**The kit** follows the floor-speed kit (`dev-and-testing.md`): owner-run on the server, read-only, outside the
repository (`~/line-check/`), in the `cinefilm` container's existing speech-map venv (CPython 3.12, faster-whisper
1.2.1 already installed; `docker exec` runs as the app user, and `/app/cache` is writable).

- **K0, one small PR (aim the brief at 400 lines):**
  - `scripts/linecheck/line_check.py`: the measure above as a function of one media file and one SRT text, writing one
    JSON line per file (eligible, heard, score, CPU seconds, and per line: times, detected language and probability,
    transcript, the words matched).
  - `scripts/linecheck/run.sh`: exports each download's served cues (offset applied), its media path resolved to the
    container's library path, and its id with a read-only `\copy`; fetches the pinned `small` model into
    `~/line-check/models/` with its SHA-256 checked; copies the model and script into the container's `/app/cache/line-check/`; runs at
    `nice -n 19`; refuses to start while an ffmpeg runs in the container (`docker top cinefilm`), and between files
    waits while one does; marks a file `tainted` if one appeared during it. The app's own speech-map and drift jobs keep
    running (they pause for playback themselves); the contention is accepted.
  - Order: G0's two files, then the rest of the labelled set, then the library. `run.sh ID...` runs only the named ones.
  - Plain-Python tests of normalising, numbers, stop-words, the match, eligibility and the score (`scripts/test/`).
- **Run:** the owner times two files first, then runs the rest in `tmux` (one to three days; it can be stopped and
  resumed by id). The JSON lines come back to the planner, who scores the gates and writes the result here.

## Build (only after the proof passes; each PR at most 1,500 changed lines)

- **L1, the checker in the image (about 500 lines):** `small` pinned in the Dockerfile beside `tiny`; `line_check.py`
  copied to `/app/speechmap/`; its tests in the image's Python suite.
- **L2a, storage (about 700 lines):** table `forced_line_check` (sidecar id; the check's key: served cues' hash, offset,
  media file id and size, model revision, measure version; eligible, heard, score; checked at); entity, repository, and
  the parser of the checker's output.
- **L2b, the job (about 800 lines):** after the speech-map job, the same queue rules (`PlaybackGuard`, timeout,
  back-off), newest download first, for present FORCED OPENSUBTITLES downloads of single-file editions whose stored key
  differs from the current one. A download is checked only once the retime has settled it (no pending retime or drift
  correction), so a retime doesn't throw away a check just made.
- **L3, the rule and its line (aim at 1,000 lines):** a switch `cinefilm.subtitles.line-check`: `off`, `report`
  (default: score and show, refuse nothing), `auto`.
  - Under `auto`, a download refused by the line check never plays, **even one that passed its timing check** (a lyric
    file can match a full English track, which carries the lyrics too), unless the owner chose it (`owner_chosen_at`)
    or verified it (`owner_verified_at`). Files beside the film and FULL files are not touched.
  - The downloader moves on to the next candidate, at most three line-check refusals per edition; after that the
    edition plays no forced download until the owner chooses one. A replacement plays unchecked until its check is
    made (hours); the ♪ rule is the first filter in that gap.
  - The ♪ rule stays as it is, whatever the line check says: singing is where the model is weakest, so a low score is
    not evidence against a ♪ file.
  - The Fix panel's line: "Not used: its lines are English speech, not translations." In `report`: "Would not be used:
    …".
- **Then:** `report` on the server; the planner lists what it would refuse; the owner reads the list (or hears a
  doubtful one); then `auto`.

## Not in this plan

- Trimming the English lines out of an otherwise right file (the per-line results would allow it later).
- Checking a file's timing. A file far out of time puts its clips on the wrong speech, scores low and plays, as it does
  today.
- Multi-file editions, full subtitles, and files beside the film.

## Owner's answers (2026-12-17)

1. **Model:** `small`.
2. **Report first, then `auto`**, after the list is read.
3. **Hard-to-follow English:** yes, a forced file that mostly subtitles hard-to-follow English is refused under `auto`.
   The proof lists such lines for Captain Phillips and The Good Lie; the owner sees any such file in the `report` list
   before `auto`.
