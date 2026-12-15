# A minute the bank fed is not a bad minute (plan)

## Finding

The server marks each point of a journey good, bad or unknown from the minute rows of the viewings
(`PartMinutes.verdict`, decision 5 of `train-lookahead-plan.md`). A playing minute whose median is 0 (no
fragment completed in it) is read as **bad** unless the bank had reached the film's end (`noFragment`). The rule was
written when a playing minute with no fragment meant a dead link.

Since the film bank, the player plays from memory when the bank is full. hls.js then takes its segments from the
bank, not the network, so no throughput sample is taken and the minute's median is 0, though the link was never
tried. The film ahead stays where it was (about 480 s) instead of falling.

- **The latest journey:** about 70 such minutes, with the film ahead held at 480 to 485 s through each of them.
- **Two earlier journeys:** a few the same.

Every one of them reads bad today, so the map grows false stretches wherever the bank was full, and the player
then banks the floor rung for them. A minute with no fragment in which the film ahead fell by a minute's play
(nothing came in) still reads bad, as before. The row's "ahead" is the browser buffer, which the outside bank keeps
full even while the link is dead, so a held minute cannot tell an idle link from a dead one: it is unknown and the
logger's check for that round decides.

## Change (backend only)

`PartMinutes.verdict`, the no-fragment case (median 0, played at least 45 s, no stall):

- **Before the end-of-film rule,** compare the row's seconds ahead with the row for minute − 1 of the same part (only
  that minute: a gap counts as no previous row). When both have the figure (rows of seven or more), the minute before
  was itself a playing minute (moved at least 45 s), and the film ahead **fell by less than 30 s**, the minute is
  **unknown**: the bank fed the player, whether the link was idle or dead.
- Unknown falls through to the logger's own check for that round (`TrackPointService.checkState`), as any
  unknown minute does.
- Otherwise, the rule is as today:
  - a fall of 30 s or more;
  - no previous row, or a previous minute that was not a playing minute;
  - a row without the figure;
  - the first minute.

A stalled minute and a minute with a median above 0 are unchanged. Nothing is stored differently: the map is
worked out on every request, so every stored journey is read the new way at once. The API shape is unchanged.

`train-lookahead-plan.md` decision 5's sentence "A dead spell the bank rode out still reads bad (no fragment)" is
changed as in that file: a dead spell the bank rode out is bad only by the logger's check, and unknown on a journey
with no checks.

## Tests (`PartMinutesTest`, and `TrackPointServiceTest` if the fall-through is not already covered)

- **Held:** no fragment, 60 s moved, ahead 480 after 482 → UNKNOWN. With a fast check on the round the point is
  GOOD; with a slow one, BAD.
- **Boundary:** ahead fell by exactly 29 → UNKNOWN; by exactly 30 → today's rule (BAD well before the end).
- **Drained:** 461 → 401 → BAD (as today), and at the film's end → UNKNOWN (as today).
- **Grew:** ahead grew → UNKNOWN.
- **No previous row, or a five-figure row:** today's rule.
- **Previous row of another part:** never used. Rows are per part, and a part's first minute has no previous.
- **Previous minute not playing:** moved 44,999 ms → today's rule; 45,000 ms → used.
