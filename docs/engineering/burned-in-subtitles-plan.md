# Burned-in forced subtitles: can the credits frame test see them?

Status: **measurement pre-registered 2026-12-07, not run.** Nothing is built until it passes.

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
