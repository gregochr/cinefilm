# Burned-in forced subtitles: can the credits frame test see them?

Status: **measured 2026-12-07: FAILED (B2, B3).** Nothing is built on this rule. See Result.

## Why

The Expendables (sidecar 19) carries its foreign lines burned into the picture ("Fire" at 1:22:18 is in the frame), so
its forced file puts a second copy of each line on screen. The owner found it by ear and eye in the drift check's step 1
(`subtitle-drift-check-plan.md`); the fix by hand is to remove the file and mark forced subtitles not needed. The owner
wants this found automatically, before a viewing (2026-12-07: "WHY? CAN WE BUILD THIS?").

Credits detection already measures text in the bottom of a frame: `credits/FrameFeatures.measure` counts thin, sharp,
bright runs in lines inside the central 70% of the width, and calls a frame's text "subtitles" when at least 80% of it
lies in the bottom 30% of the picture (`CreditsTuning.SUBTITLE_BAND_START`, `SUBTITLE_MIN_SHARE`), to keep burned-in
subtitles from looking like credits. The question is whether that same test, at the times a forced file's lines are
shown, separates films whose picture carries the lines from films whose picture does not.

## The measurement (frozen now)

**Films:** every media file with a forced owner file in the export of 2026-12-06 (`forced.jsonl`: 207 files on 200
media files, single-part editions). A media file with two forced files uses the lower sidecar id.

**Frames, per media file**, read the credits way (one decoded frame per seek, the pixel aspect un-squeezed, scaled to
480 wide, grey), with PyAV in the measurement container (the server's ffmpeg libraries are not used; the scale is one
bicubic step, not the credits reader's two):

- **Cue frames:** up to 12 of the file's lines, evenly spaced by index, at each line's middle as played (its cue time plus
  the offset the server applies: the applied alignment's offset, else the owner's, else 0).
- **Control frames:** as many as cue frames, at seeded random times (seed = media file id) between 3 minutes in and
  8 minutes before the end, each at least 15 s from every line as played.

**Amended 2026-12-07, after The Expendables' trial frames and before any score was read:** its 12 cue frames as
played showed no text, because its file plays at the wrong rate ("Fire!" plays at 1:18:56; the picture's line is at
1:22:18, 25/23.976 later). The check runs after the drift check, so a file the drift measure flags (frozen,
`subtitle-drift-check-plan.md`, on the 2026-12-06 maps) has its cue times at the corrected rate: each cue at k·t plus
the offset. Five files are flagged: Bridge of Spies, Conclave, Krampus and The Brutalist (k = 23.976/25), The
Expendables (k = 25/23.976). Files with no map stay as played.

**Per frame:** the credits code's measure, ported line for line: the active area from all the film's frames
(`ActiveArea.of`), the peak from the frame itself (`PeakLuma.of` over one frame; credits uses a window of frames), then
`FrameFeatures.measure`. The frame **shows subtitles** when the code's own test holds: text > 0 and band text / text
>= 0.8.

**Per film:** `s_cue` and `s_ctl`, the shares of cue and control frames that show subtitles; `d = s_cue - s_ctl`.
**Flagged** when `s_cue >= 0.5` and `d >= 0.4`.

## Truth, by eye, labelled blind

The run writes each film's cue frames as a sheet (the lower 45% of each frame, stacked) apart from the scores. The
planner labels, **before reading any score**, a fixed set: the named candidates (The Expendables, The Expendables 2,
Avatar, Dances with Wolves, every Star Wars film in the export: media files 94, 210, 662, 710, 711, 729, 730, 731, 732,
733, 736, 740, 742, 743, 832, 834) and 30 other media files drawn now (seed 2026, from the other 184, sorted ids: 2, 11,
96, 141, 142, 147, 161, 306, 368, 388, 397, 440, 476, 488, 639, 676, 723, 754, 796, 803, 814, 854, 858, 874, 887, 898,
917, 924, 963, 986). A film is
**burned-in** when at least one cue frame shows English text in the picture saying what the forced line says; **clean**
when no cue frame does; **unclear** otherwise (left out of the gates, reported). After the scores are read, every flagged
film outside the set is also looked at.

**Labels, 2026-12-07, written before any score was read.** Two clarifications made while labelling: a line that only
repeats an on-screen caption (a title, a place and year) does not count, only spoken lines; and text cut off by the frame
edge so that only the tops of the letters show is **clean**, since a viewer cannot read it and still needs the file. The
46: **17 burned-in** (media 11, 94, 142, 306, 388, 476, 488, 662, 711, 731, 733, 742, 754, 796, 834, 887, 963; three
show the line on only 2 to 4 of 12 frames), **28 clean** (two of them, 736 and 740, with cut-off text), **1 unclear**
(397: captions only). Two copies of the same film can differ (SOLO 710 clean, 711 burned-in). In passing: The Happening's
(874) cue frames land in its end credits, so its forced file's timing is wrong.

## Gates (any failure ends this plan: burned-in stays found by hand)

- **B1:** The Expendables is flagged.
- **B2:** every burned-in film of the blind set is flagged.
- **B3:** no clean film of the blind set is flagged.
- **B4:** every flagged film, looked at, is burned-in. A wrong flag would hide subtitles a film needs, so none is allowed.

Reported, not judged: the scores of every film, and how many films are flagged in all.

## If it passes

A build plan follows: the check runs with the credits frame reader (and its `PlaybackGuard`) on any forced file or
download, and a flagged film is shown in the Admin as "the picture already carries these lines". Whether the server then
stops serving the file without asking is the owner's call, asked with these numbers.

## Result (2026-12-07): failed

- **B1 passed:** The Expendables flagged (s_cue 0.58, d 0.50).
- **B2 failed:** 9 of 17 burned-in films flagged. Missed: both Rogue One copies (662, 742), Love Actually (476),
  Superman (754), In Hell (388), Fury (306), Dracula (142) and Man of Tai Chi (488).
- **B3 failed:** Dances with Wolves (210, clean) flagged at s_cue 0.50.
- B4 not judged (the plan had already failed). Raiders (397, unclear) was flagged; 26 films outside the set were
  flagged and not looked at; 37 of 200 flagged in all.

**Why (seen data, not a proof):**

- The credits test calls a frame "subtitles" on a handful of text pixels: Dances with Wolves' six false frames had 7 to
  62 pixels of band text. A burned-in line measures 139 to 745 (10th to 90th percentile, median 407) at 480 wide. With a
  floor of 100 pixels, 125 of 129 burned-in cue frames pass, 3 of 29 false cue frames of clean films, and 38 of 2,140
  control frames (1.8%).
- Several films carry only some of their forced lines in the picture (Rogue One 5 of 9, Love Actually 5 of 12, In Hell
  4 of 12, Fury 3 of 12, Dracula 2 of 12). A rule that decides per film cannot be right for them: dropping the file
  loses the other lines, keeping it doubles these. The decision has to be per line.
- Burned-in lines are common: 17 of the 46 labelled films (37%), so about a third of the films with a forced file
  probably show some lines twice today.

Any rule built from these numbers is tuned on seen data and needs a fresh blind test before a build.

## Second measurement: per line (pre-registered 2026-12-07, owner: "Yes, plan it")

The first result says the decision belongs to each line, not each film: hide a forced line when the picture already
shows it, keep the rest. The rule below takes its one new number from the first measurement's seen data, so it is
tested only on films nobody has looked at.

**The rule (frozen now).** For each forced line, as played (at the drift check's corrected rate where it flags the
file), two frames: at one third and at two thirds of the line's time on screen. Each is measured as before (the credits
code's test, active area from the film's frames, peak from the frame) and **passes** when the credits test calls it
subtitles **and** its band text is at least **100 pixels** at 480 wide. The line is **in the picture** when **both**
frames pass. A burned-in line stays for the line's whole time; noise in a moving picture rarely holds across two frames,
so both must pass. A line shown in only one frame is kept: a doubled line is better than a missing one.

**Test films:** 40 media files drawn now (seed 20261207) from the 154 not labelled in the first measurement, whose
frames nobody has seen: 21, 44, 86, 125, 126, 166, 204, 215, 218, 237, 251, 378, 392, 394, 422, 431, 474, 564, 574,
592, 604, 614, 691, 739, 765, 773, 775, 826, 842, 864, 877, 934, 967, 980, 990, 1001, 1014, 1024, 1057, 1079. Per film
up to 24 lines, evenly spaced by index: 737 lines, 1,474 frames.

**Truth, by eye, labelled blind.** The run writes each film's sheet (per line, its two frames' lower part side by side,
the line's text beside its number in a separate file) apart from the scores. The planner labels every line before
reading any score: **in** when either frame shows a subtitle-style line in the picture (bottom or lower part, plain
caption type) carrying this line or a neighbouring one; **out** when neither does; **unclear** when a frame is
unreadable (left out of the gates, counted). On-screen captions in English that the line repeats count as **in**:
hiding the line loses nothing.

**Gates (any failure ends the per-line rule: burned-in stays found by hand):**

- **P1, wrong hides:** at most **1** line hidden that is labelled out, in all 737; **none** in a film with no line
  labelled in. Each wrong hide is listed.
- **P2, coverage:** at least **80%** of the lines labelled in are hidden.
- **P3, The Expendables** (from the first set, its 39 lines checked the same way, labels made before its scores): at
  least 80% of its lines labelled in are hidden, none labelled out.

Reported, not judged: per film, lines in and hidden; films with only some lines in.

**If it passes:** a build plan: the check runs after the drift check on every forced file and download (the credits
frame reader and its `PlaybackGuard`), stores per line whether it is in the picture, and the served forced subtitles
leave those lines out. The Admin shows "N lines already in the picture, hidden" with a way to show them again. Whether
that runs without asking is the owner's call with these numbers; the owner has asked for the import to be automatic.

**Labels made (2026-12-07, before any score was read):** all 41 films, 776 lines (737 test, 39 The Expendables), none
unclear; 242 labelled in (215 test, 27 The Expendables). Conventions settled while labelling, before any score: a
burned line whose words differ from the cue (the burn and the file are timed or worded differently) is **in** when a
subtitle-style line is in either frame; an English story caption in plain type (The Great Wall's opening title card) is
**in**; credits, logos, storybook pages, a HUD readout and signage are **out**; text cut by the frame's top edge (a
credit scrolling away) is **out**.

## Second result (2026-12-07): failed all three gates

- **P1 ✗:** 3 wrong hides, all in films with no line in: Carlito's Way (166) rows 8 and 11, Rise of the Planet of the
  Apes (967) row 4. Each would have taken a real subtitle away from a film that has no burned-in line.
- **P2 ✗:** 113 of 215 test lines labelled in are hidden (53%), against 80%.
- **P3 ✗:** The Expendables 20 of 27 (74%), against 80%; none labelled out was hidden.

Why lines in were missed (all 242, seen after the gates, not used to change anything): 63 passed in one frame only
(the burn and the cue are timed apart, so the line is on screen for only part of the cue), 34 were not flagged in
either frame (faint or thin type: The Hobbit, The Great Wall, Dune), 12 were flagged but under 100 pixels. Accepting
one frame would reach about 81% but takes in the single-frame noise the two-frame rule was there to stop.

**Decision:** the per-line rule ends here as pre-registered. Burned-in forced lines stay found by hand (the owner
removes a film's forced file or marks forced not needed). No further measurement is planned.
