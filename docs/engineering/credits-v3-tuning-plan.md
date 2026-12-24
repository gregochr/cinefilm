# Credits detection version 3: tuning on banked frames

Owner, 2026-12-17: iterate detection until it is reliable; truth comes from the film itself (stills), never Plex.
Target: no film's marker inside the story, and most films' marker within 30 s of the first credit.

## What we know

The explain tool (round 2) showed that version 2 misses credits because its thresholds are strict and brittle, not
because a rule is wrong:

- **Crawl motion.** A crawl whose shift alternates between two values a frame (e.g. 16 and 18 px) fails the ±1 px
  steady rule. Match errors land just over `CRAWL_MATCH_MAX_ERROR`. A periodic text pattern can make a wrong shift
  win. Dim text gives empty row profiles, because the motion check thresholds every frame at
  `BRIGHT_FRACTION` × the *window's* peak, not the frame's own text limit.
- **Cards.** A slow fade never changes more than `CARD_CHANGE_DIFF_FRACTION` × peak between two frames.
- **Coarse classifier.** Text on dark often fails `TEXT_LIKE_SHARE` (the sharp-edge test at 480 px), small or dim
  text falls under `TEXT_BRIGHT_MIN`, and some credits sit under `TEXT_DARK_SHARE`.

The frame bank and replay (#538, #540, #541) let us score a rule change against the owner's still-judged labels on
the Mac in seconds. The first replay of version 2 confirms the diagnosis across every label kind.

## Method

1. **Hold out a check set.** The labelled films are split once, by a hash of the media file id, into a tuning
   two-thirds and a check third. Values are chosen on the tuning part only; the check third is scored once per
   candidate value set, and a set that does worse there than on the tuning part is overfitted and refused.
2. **Refuse anything in the story.** A value set is accepted only if it puts no film `IN_STORY` on either part,
   with cue starts given (`--cues`), and does not lower `ON_TIME` for any label kind.
3. **Sweep without rebuilding.** Values are set from the replay's command line, so a sweep is a shell loop.

## Phases (each a PR of 1,200 lines or fewer)

### T1: tuning values become settable (no behaviour change)

- `CreditsTuning`'s detection thresholds (the frame, motion and finder values; not `ANALYSIS_VERSION`) move into an
  immutable record with a `DEFAULTS` instance holding today's values. `FrameFeatures`, `CreditsMotion`,
  `CreditsFinder` and `CreditsAnalysis.run` take it as a parameter; the product passes `DEFAULTS`.
- `CreditsReplayMain` gains `--set NAME=VALUE` (repeatable; unknown names, bad numbers and duplicates refused with
  the usage line) and prints in its summary the values that differ from the defaults (or "tuning: defaults"); `tuning.txt` in
  the run directory holds every value in force. `CreditsExplainMain` gains the same flag.
- Tests: every product caller passes `DEFAULTS` (a test pins the record's values equal to version 2's constants, one
  assertion per field); `--set` parsing and refusals; a replay of a synthetic bank under one changed value gives a
  different, exact outcome.

### T2: new rule shapes, off by default (no behaviour change)

Each is a new tuning value whose default reproduces version 2 exactly:

- `CRAWL_STEADY_TOLERANCE_PX` (default 1): the steady rule accepts shifts within this many pixels of the median
  shift, so an alternating crawl whose two speeds differ by two passes at 2.
- `CRAWL_ALIAS_GUARD` (default 0 = off): among the shifts whose error is within this share of the best error
  (best error times one plus the guard), the smallest is chosen.
- `MOTION_FRAME_TEXT_LIMIT` (0 default = the window's peak, 1 = the frame's own text limit): which brightness
  threshold the motion check's row profile uses for each frame.
- `CARD_FADE_PAIRS` (default 1): card changes compare a text frame with the one this many text frames earlier, so a
  fade over two or three frames counts.
- Tests: each new value at its default gives today's exact result on the existing synthetic fixtures; each new value
  turned on catches the synthetic case it exists for (alternating crawl, aliasing pattern, dim crawl, slow fade)
  and is refused on a still frame.

### T3: choose the values and ship version 3

- Sweep on the Mac (planner work, no code): first the crawl values, then the classifier values, then cards.
- Set the chosen values as `DEFAULTS`, `ANALYSIS_VERSION` 3 and `CreditsApply.AUTO_ANALYSIS_VERSION` 3, so the
  library is re-analysed and the new markers apply automatically. The changelog says what moved; the PR body gives
  no film titles and no library counts.
- After release: the owner checks the stills of the films whose marker moved most (contact sheets, as round 1).

## Not in scope

Films that genuinely have no credits (marker at the end of the file), credits over moving picture and styled title
sequences beyond what the values above catch: later rounds, each scored the same way.
