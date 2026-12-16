# A stretch lasts its crossing, not a past train's stop (plan)

## Finding

The player decides how much film to hold ahead from the link map's stretches. `trackMatch.stretchesAhead` places a
stretch in time ahead from the matched track's own seconds: `secondsTo = from - along` (or `along - to` reversed),
`secondsToEnd = to - along` (or `along - from`), `duration = to - from`. `bufferCurve` then treats the whole
`[start, end]` as dead (no fetch), and `requiredCurve` sets `rs = max(need, re + end - start)`.

One past journey stood still on the line for about 38 minutes, with a bad link, while its logger ran. Its bad run
covers the standstill, so on that track the stretch is `from 0, to 2639` (track seconds). The server's own `need`
for it is 360, i.e. a crossing duration of 240 s (`need = duration x 1.25 + 60`, where the duration is the longest
passage of any track that went through the whole extent).

A train going past that spot in the other direction matches the track reversed and sees a dead stretch of 2,648 s.
In the replay:

- the curve's R at the start is 3,782 s;
- the ceiling is the floor rung (352p) until 3,324 s of film are banked;
- the 60 minutes play 352p for 2,392 s, 1,425 s of them with the link at 2 Mbit/s or more.

Only that one stretch, of 131 in the map, has a span longer than its crossing.

## Change (one PR, backend and frontend)

1. **Backend:** `LinkMap.Stretch` gains `durationS`, a number of seconds: the crossing duration `need` is made from,
   the same for every run of one merged stretch. `LinkStretches.need` keeps its rule and carries the duration it
   finds out with `need`. `need` is unchanged for every stretch.
2. **API:** `GET /api/journeys/link-map` returns each stretch as `{ from, to, need, durationS }`, and
   foundation-plan.md's row says so.
3. **Frontend, `api/linkMap.js` `readStretch`:** `durationS` is optional. When it is present, finite and above 0 it
   is kept. When it is missing, null or anything else, the stretch is kept without it (an older server) and is never
   dropped for it.
4. **Frontend, `player/trackMatch.js` `stretchesAhead`:**
   - `span = to - from`;
   - `cross = durationS ? min(span, durationS) : span`;
   - `secondsToEnd = min(rawToEnd, max(0, toStart) + cross)`;
   - `duration = cross`;
   - `secondsTo` and `begun` are unchanged.

   With no `durationS`, or `durationS >= span`, every output is exactly as before.
5. **What else sees the shorter window, as intended:** the curve and the bank (through `lookaheadInput`), the gear's
   `mergeStretches(stretchList)` and the chart's `stretches` in `hlsjsEngine.js`. The record (`lookaheadStretches`:
   needS, aheadS, rung) and `onLookaheadHeld` are unchanged.
6. **The replay rig and its Shell tests:** `scripts/test/replay/feed.test.mjs` asserts the `Stretch` components and
   the stand-in map's keys. Add `durationS` to the expected components and to the `MAP` fixture's stretches, and
   update `docs/engineering/home-replay.md` (the `--map` shape) and the comment in `scripts/replay/drive.mjs`.
7. **Docs whose meaning changes:**
   - the `stretchesAhead` JSDoc (`duration` is the capped crossing, not `to - from`);
   - the `lookaheadInput.js` doc of `duration`;
   - `buffer-curve-plan.md` on a begun stretch's elapsed time;
   - `train-lookahead-plan.md` decision 6, if it defines the window.

**Why a server field, not the client deriving `(need - 60) / 1.25`:** the growth and margin live on the server and
nowhere else (`buffer-curve-plan.md`); a client copy of them would go wrong silently the day either changes.

**Never** shorten a begun stretch by the track time already passed (`min(raw, cross + toStart)`): with the
standstill at the entry, `along` can sit 2,000 s into it, and that formula reports nothing left with the whole bad
crossing ahead. `stretchesAhead` carries a comment saying so.

## Why it is safe

- How much film to hold (`need`) is unchanged. Only the length of the dead window shrinks, and only where a past
  train spent longer inside the stretch than the slowest train that went through it.
- A stretch ahead is still at the same `secondsTo`, and a begun stretch ends no later than before.
- An older server, sending no `durationS`, gives exactly today's answer.
- `durationS` is `(need - 60) / 1.25` exactly, so the map reveals nothing new (`SECURITY.md`: points and stretches
  only).

**Accepted, not changed:** a later stretch on the same track still sits as late as that past train reached it,
standstill included. A forward match to the stalled track alone would credit growth over time that train spent
standing. This is the same as any standstill with a good link today (it is never a stretch, so it already delays
every later one), and other tracks usually give the true, earlier time, which the merge takes.

## Tests

- **`LinkStretchesTest`:** a track that stands still inside a bad run, beside one that goes through it. The
  stretch's `durationS` is the through track's passage, and `need = durationS x 1.25 + 60`. Existing tests assert
  `durationS` wherever they assert `need`.
- **`LinkMapApiTest`, `LinkMapControllerTest`, `LinkMapServiceTest` and `LinkMapTest`:** the stretch in the JSON
  has `durationS`.
- **`linkMap.test.js`:** a stretch with a valid `durationS` keeps it. A stretch whose `durationS` is missing, null,
  0, negative, NaN or a string is kept without it.
- **`trackMatch.test.js`:** cover forward and reversed, each not begun and begun:
  - span > durationS: capped;
  - span <= durationS: unchanged;
  - no durationS: unchanged;
  - begun with the standstill at the entry: forward `from 0, to 2639, along 2000, durationS 240` gives
    `secondsToEnd 240` and `duration 240`, and the same shape reversed with the standstill at the `to` end.
- **`lookaheadInput.test.js`:** a begun capped entry keeps its whole need through `memberNeed`.
- **`linkMap.test.js`:** its deep-equal fixtures gain `durationS`.
- **Shell:** `scripts/test/replay/feed.test.mjs` as in step 6.

## Proof

Replay the same hour as the baseline run with the saved map plus `durationS = (need - 60) / 1.25` on every stretch,
and compare against `sb-base`. The hour is minutes 101–160 of the record, with the held upgrade on and the short
buffer off. Bars:

- no new stall;
- 480p on screen goes up, in minutes 30–59 and over the hour;
- the floor rung on screen while the link is at 2 Mbit/s or more goes down.

## Measured before the build

The same hour replayed with the saved map, its one long stretch shortened to its 240 s crossing (what this change
does), against the same map unchanged. Neither run stalled.

- 480p on screen: 1,722 s against 1,198 s.
- The floor rung on screen: 1,540 s against 2,392 s.
- 480p in minutes 30–59: 80% against 67%.

The first 17 minutes still bank the floor rung, which is left for the next look at the map.
