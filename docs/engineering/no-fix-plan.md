# The player when the train has no GPS fix

Status: plan, reviewed, owner's choice made; built in the pull request that adds this file. Item 3 of the defensive work for a train whose GPS fails. Items 1 (#520, the import
keeps no position for a no-fix round) and 4 (#526, the logger says "no GPS fix") are merged; item 2 (positions
worked out from running times) was dropped by the owner on 2026-12-16: measured on five journeys it puts a train 0.7
to 1.6 km from its real fix at the median and 3 to 7 km at worst, and the link map joins stretches within 300 m, so
it would only add noise.

## What happens today

The look-ahead's scheduler (`frontend/src/player/lookaheadSchedule.js`) asks the train's feed for its position. A
no-fix answer is the feed's position answer with all seven fields `"-1"` (latitude, longitude, cmg, speed, age,
time, mode): `parseFix` (`trainFeed.js`) refuses it (an age, course, speed, time or mode of -1 is out of range), so
the player never takes "-1, -1" for a place. That part is right and stays.

What follows a refused answer is not:

- **Before any fix in the playback**, the scheduler asks every 30 s for the first 10 minutes and then stops
  (`FIRST_FIX_WINDOW_MS`), until the network changes or the player rebuilds its engine (one ask, no new window).
  The window is there so a hotel, where no train feed answers, is not asked all film (train look-ahead plan,
  decision 1, owner 2026-11-30). But a feed that answers without a fix is treated the same as no answer: after 10
  minutes the scheduler gives up, and a fix that comes back later is seen only if a network change or a rebuild
  happens to ask again.
- **After a fix**, the cycle goes on every 30 s whatever the answer. A refused answer refreshes nothing, and the
  look-ahead's input lapses 5 minutes after its last fresh match or in-date stopped fix (`LAPSE_MS`,
  `lookaheadInput.js`); until then it carries the train on along the matched track at the time elapsed.

Assumption, not yet proven: the browser sees the no-fix answers. The logger, which saw them, is not a browser; the
player sees an answer only when it carries the feed's CORS header. If no-fix answers lack it, this change does
nothing, harmlessly.

## Decisions

1. **With no fix, the player plays by its ordinary rules: no guessed positions.** No look-ahead input is made from
   anything but a fix (the bank, the floor hold, the step gate and the curve run as they do at a hotel). No position
   is worked out from running times or from anything else, and nothing new is placed on the map. The owner's rule:
   a position that cannot meet the map's 300 m is worse than none.
2. **The 5-minute carry-on after a lost fix stays** (owner, 2026-12-16: "Keep 5 minutes"). It is not a new position fed to
   the matcher or the map: it is the time to the next known stretch, from a real fix on the real track, counted on
   at the train's last pace, the same thing a silent feed or a fix over 60 s old already gets. Its error grows with
   time (at 50 m/s a 10% change of pace is about 1.5 km after 5 minutes), but it only moves when a deep bank starts;
   ending it at once would drop a known stretch's bank on any short GPS gap, possibly on the approach to a bad spell.
   The alternative put to the owner, a 60 s lapse after a no-fix answer, was not taken.
3. **A feed that answers without a fix means a train: the scheduler keeps asking every 30 s**, so a fix that comes
   back is used at its next ask. This amends decision 1 of the train look-ahead plan (owner, 2026-11-30): the
   10-minute window still ends the asking when nothing answers like the feed. An answer is the feed's when
   `parseAnswer` gives an object with all seven keys of the position answer as its own keys, whatever their values;
   anything else (no answer, a timeout, unparsable text, an object missing a key) is as today. The note that the
   feed answered is kept until a network change (`trigger`) or `begin`, so a train left mid-film stops being asked
   once the window after the change runs out.
4. **Nothing is logged, stored or sent about the answer** (as today): the only state added is that note, in memory.
   SECURITY.md rule 7 needs no change.

## The change (one pull request)

- `trainFeed.js`: the seven keys declared once, for a new pure `isFeedAnswer(text)` beside `parseAnswer` (own keys,
  `Object.hasOwn`); `parseFix` unchanged.
- `lookaheadSchedule.js`: in `onAnswer`, when `parseFix` refuses an answer that `isFeedAnswer` accepts, note it;
  the retry condition becomes "a fix, or the note, or still inside the window". Only that condition reads the note:
  `startTick`, `attach`'s push and the map load keep keying on a fix (`loadMapOnce` reads the last fix, so a map
  load on a no-fix answer would fail). The note is cleared on `begin` and `trigger`.
- Tests, exact clocks:
  - `trainFeed.test.js`: the seven `"-1"` keys are the feed's; `{latitude:"-1"}` alone, `{}`, `null`, an array,
    `cb([])` and `"null"` are not; `parseFix` unchanged.
  - `lookaheadSchedule.test.js`:
    - no-fix answers keep the asks going past 10 minutes (at 10:30, 11:00 and on), and a fix at 20 minutes loads
      the map, is placed and the engine gets its input;
    - unparsable text, an object missing a key, and `cb({"latitude":"oops"})` stop at 10:00 as nulls do (new tests:
      the window tests today answer only null);
    - a no-fix answer loads no map and hands the engine nothing; a rebuild's `attach` with the note but no fix
      starts no tick and pushes nothing;
    - the window ran out on nulls, then a rebuild's `attach` gets a no-fix answer: the asks resume past the window;
    - a no-fix answer, then an hour of nulls: the asks go on; after a `trigger`, nulls stop at the new window's end;
    - after a fix, no-fix answers every 30 s: the engine's input lapses to null at 5 minutes and 1 ms, not before;
    - `begin` after `stop` forgets the note.
- Docs: this plan's status line; `train-lookahead-plan.md` decision 1 (the amendment above); the scheduler's header
  comment.
- Changelog: `### Fixed — on a train with no GPS fix the player keeps asking for the position, so a fix that comes
  back is used`.

About 250 lines with tests. No backend change.

## Not in this plan

- A different fallback on a train with no fix (banking deeper, as if a bad spell could come anywhere): nothing
  calls for it yet; the replay of a run with no feed at all played 480p for 72% of 45 minutes with no stalls.
- Showing "no GPS fix" in the player: nothing the viewer can act on.
