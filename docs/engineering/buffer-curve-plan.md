# The buffer curve: one rule in place of the bank's timers

Owner, 2026-12-01, after two bugs in the train look-ahead's timing: "Why these steps and arbitrary 20 minute
timers? Surely there is a graphing function for this?" Then: "straight to the curve plan".

This replaces the timing and rung rules of `outside-bank-plan.md`: decision 2's 30-minute and 20-minute windows,
decision 7's once-a-minute rung choice (and with it `bankRung.js`), and decision 8's turn-off causes other than the
lapse. It also replaces `train-lookahead-plan.md` decision 7's single-stretch input (`ARM_WITHIN_S`, `NEXT_WITHIN_S`).

The bank itself is unchanged: the store, the manual level, the one fetcher, the loaders and the boundary copies
(outside-bank decisions 1, 3, 4, 5, 6, 9 and 11). This plan changes **when** the bank runs and **at which rung**,
not how it holds film.

## Why

The look-ahead grew one threshold at a time:

- arm when a stretch is within 30 minutes;
- turn on within 20;
- choose the rung once a minute while below F;
- turn off when the stretch is passed.

Each threshold patched the last one's edge, and each edge became a bug.

**The 26 Nov replay** covered record minutes 66 to 97, the real 26 Nov link, and the 23 Nov journey's map:

- **With the look-ahead,** the player was at 240p for 1,625 of 1,913 s.
- **Without it,** the player was at 240p for 624 s.
- Neither run stalled.

The look-ahead had chosen 240p on a poor link before the first stretch. The second stretch was within 20 minutes,
so the bank stayed on. For ten minutes on a 2–4 Mbit/s link, hls.js's own buffer (482 s) covered the need (about
173 s), yet hls.js stayed pinned to the bank's 240p.

**Proof of the cause:** a replay that releases the bank once hls.js's own buffer covers F (branch
`fix/bank-off-when-buffer-covers`, first commit) had:

- 480p for 917 s, against 200 s;
- 240p for 908 s;
- no stalls.

Both threshold fixes (`fix/bank-rung-at-f` and that branch) stay unpushed. This plan supersedes them.

## Terms

- **Stretch:** a dead interval ahead, `[start, end]` in seconds from now on the track's own times, with its need F
  from the map. F is `duration × 1.25 + 60 s`, made on the server; the margin lives there and nowhere else.
- **Rung c:** each hls.js level, with:
  - `rate(c)`, from hls.js's levels;
  - `depth(c)`, hls.js's own forward depth at c: 480 s up to 480p, about 256 s at 720p, about 130 s at a 1080p
    transcode;
  - `banked(c)`, true for 480p and below.
- **Growth at c:** film ahead gained per second of wall time while fetching at c, less the second played:
  `g(c) = 1 / (w + d × rate(c) / rate(R)) − 1`. Here `w` and `d` are the measured waiting and transfer time per
  film second at rung R (outside-bank decision 7's measure, made general below).
- **Film ahead:** the larger of hls.js's buffered film and the bank's held run, as today.

## Decisions

1. **One link measure, with its rung.** A collector (`linkWindow.js`) keeps, for every media fragment fetched by
   hls.js or by the bank front, `{ rung, film, w, d }`:
   - `d`: first byte to end;
   - `w`: everything else from the request's first attempt, so 503 Retry-After waits and retries count, as the
     front's stopwatch counts them.

   hls.js's fragments are timed in the bank loader, which already wraps the inner loader. hls.js builds a new
   loader for each attempt, so the first attempt is found by keying on the `Fragment` object:
   - its first-attempt time is carried only through error and timeout retries;
   - it is reset on an abort, a change of level and completion, because the same object is loaded again after an
     emergency abort or a flush, possibly minutes later;
   - the bank's own `bank-rung` answer is not a wait;
   - one entry's `w` is capped at hls.js's load limit (120 s).

   Fragments answered from held film are not counted.

   **Across rungs.** Entries are kept across changes of rung and scaled to the newest rung by the model itself: `w`
   per film second is taken as the same at every rung, and `d` scales with `rate`. So a climb or an ABR switch
   does not empty the window. The window is the last 60 s of fetching.

   **Usable** when it holds at least 20 s of fetching and its newest entry is under 120 s old. Otherwise the curve
   **keeps its last answer** (the ceiling and the bank state stand) until it is usable again. **Before the first
   usable window** of a playback there is no ceiling (Auto as today) and the bank is armed but not on.

   **While the bank is on** (or releasing), the window starves because the bank's held answers are not counted,
   not because the link failed: the last usable measure then stands in for an unusable window. Armed or off, an
   unusable window keeps the last answer as above.

   This one measure replaces both `bankFront`'s `window()` for the choice and any use of `headroom` kbit/s for it.
   First-byte-to-end kbit/s ignores the waiting that dominates on the train.

2. **Stretches merged.** `stretchesAhead` gives one entry per matched track. Entries whose intervals overlap or
   touch are merged into one:
   - start: the earliest start;
   - end: the latest end;
   - need: the largest of each member's `F + (start_i − start)`. The merged interval is dead from its start, so a
     member starting `start_i − start` seconds later needs that much more film at the merged start: it is played
     before the member's own stretch begins.

   A begun stretch has start 0, and its need is `F − elapsed`, where elapsed is the stretch's crossing duration (its track span, capped at the server's `durationS`) less
   its seconds to the end; the track time a past train had already spent inside it never shortens it
   (`stretch-crossing-plan.md`). So inside a stretch, film ahead is still required for what is left of it.

3. **The required curve R(t),** worked backwards from the last merged stretch within the look-ahead's view:
   - at a stretch's start, `R(start) = max(need, R(end) + (end − start))`: its need, or enough to play through it
     and arrive at the next interval with what that one requires;
   - inside a stretch, `R` falls 1 s per second towards its end;
   - before a stretch, `R(t) = max(0, R(start) − (start − t) × max(0, g(lowest)))`, the least film ahead from which
     the fastest-filling rung still gets there. When even the lowest rung cannot gain (`g(lowest) ≤ 0`), `R` stays
     at `R(start)` rather than growing without bound: no fetch can help, the ceiling is the lowest rung, and
     decision 6's window decides whether the bank is needed yet.

   `R` is the least film ahead that still meets every stretch if from then on the player does the best it can.
   Far from any stretch, `R` is 0.

4. **Safe rung: one minute ahead, not to the stretch.** Rung c is **safe** when, at every moment of the next `H`
   = 60 s at c, the projected film ahead is at least `R` at that moment, not only at the end of the minute. A
   stretch that begins and ends inside the minute would otherwise be passed over: playback could run out during it
   while the end point looked fine. (`H` is the step gate's minute: the shortest time the player holds a rung once
   it climbs to it.) The projection is piecewise linear, so the test needs only its corners: now, each stretch's
   start and end inside the minute, each point where growth stops at the limit, and `now + H`.
   - In the projection, film already buffered above c's limit drains at 1 s per second with no fetch until it is
     below the limit. Growth stops at the limit. Inside a merged stretch the projection is dead (no growth),
     whatever the rung.
   - **While the bank is needed within `L + H`** (decision 6), only rungs the bank keeps can be the ceiling. A rung
     above 480p keeps refilling hls.js with film the bank does not hold, so the bank could never cover it and turn
     on in time.
   - The limit is `depth(c)`, or the bank's limit when the bank is on (or can be on within `H`, decision 6) and c is
     banked.
   - **The ceiling** is the highest safe rung.
   - When none is safe, the ceiling is the lowest rung and the bank is needed: the fastest fill is the best there
     is. (Today's `chooseBankRung` picks the highest projection at one stretch's start; with several stretches,
     the lowest rung is what `R` already assumes.)

   Because safety looks only one minute ahead against `R`, a stretch an hour away asks nothing of the rung until the
   time it needs comes, and no rung is pinned for a far stretch.

5. **The ceiling caps Auto, kept apart from the step gate** (`train-lookahead-plan.md` decision 10's rule):
   - It joins `applyCap`'s minimum as its own term, and never moves the champagne ceiling.
   - hls.js's own switch down to the curve's cap is not a step down for the gate. In the `LEVEL_SWITCHING` handler,
     `gate.switched` and `lastStepDownAt` apply only to a level **below** the curve's cap. The trouble path and the
     pull-down in `applyCap` follow the same rule.
   - The gate's tick and arrival test compare with `gateCap`, not with `applied`, so the gate does not climb
     unseen under a lower ceiling.
   - When the ceiling lifts, `gate.start(min(gateCap, fetched + 1))`: the climb goes on one level a minute from
     where hls.js is.
   - A fall is obeyed at the next 5 s step.
   - The step gate, floor hold and champagne ceiling choose below the ceiling as today.

6. **Bank on and off.** The bank is **needed** when, anywhere in `[now, now + L + H]`, `R` rises above the most
   hls.js alone holds at the highest banked rung at or below the ceiling (480 s).
   - `L` is the end of the last buffered film the store does not hold, less the playhead, plus 30 s: the time before
     the bank can cover hls.js's buffer (outside-bank decision 2). It counts film at rungs above 480p, film from
     before arming, and film the store dropped.
   - **Armed** (copies kept, playlists held) whenever the look-ahead has a match with a stretch ahead. This
     replaces the 30-minute window.
   - **On** when needed and decision 2's other conditions hold: every playlist up to 480p held, coverage of
     playhead − 30 s to hls.js's buffered end, no hls.js media request in flight. The front fetches at the ceiling
     (or the highest banked rung below it). Its need is `R` at the next merged stretch's start, never a projection's
     peak.
   - **Off** when not needed for 60 s in a row (a quiet minute, so a single optimistic sample cannot drop a bank
     about to be used). Steps with an unusable window neither count toward the minute nor reset it.
   - **Off is a prompt release** once the held run ends less than 100 s past hls.js's buffered end. The next request
     hls.js makes is passed through and releases (`bankRelease`), held or not.
     - Before that point, held film is still answered until it is, so hls.js's next request is never far behind the
       server's playhead. Otherwise `SessionManager` would have deleted that film, answer 503 and restart the
       encoder there.
     - On release only held film beyond hls.js's buffered end is dropped. The bank stays armed with the copies that
       cover the buffer, so it can turn on again without hls.js's whole buffer playing out first.
     - hls.js is then in Auto under the ceiling, and its buffer already holds what `R` asks (that is why it was not
       needed).
     - A fetch or a wait in flight is answered as today: the finishing front completes it.
   - The old turning-off state, where held film plays out at its own rung, is kept only for the lapse.
   - Nothing else turns the bank off: a stretch passing simply makes `R` small.

7. **The front's rung while on.** It is the ceiling, clamped to the banked rungs. A fall applies at the next fetch.
   A rise applies at most once a minute: each change costs a boundary copy.

8. **Re-bank** (`rebank.js`) flushes from 300 s ahead to fetch one rung higher. It may start only when the new rung
   is safe from 300 s of film ahead. This is `train-lookahead-plan.md` decision 9 in the curve's terms.

9. **What stays, and what goes.**

   These stay. They are stability and model parameters, not behaviour switches:
   - decision 7's lapse rule: no fresh answer for 5 minutes means no stretches, so `R` is 0 and the bank goes
     through turning-off as today;
   - the 5 s step (`CURVE_EVERY_MS`);
   - `H` = 60 s;
   - the off minute;
   - the window's 20 s minimum and 120 s staleness.

   These go:
   - `BANK_ARM_WITHIN_S`, `BANK_ON_WITHIN_S`, `BANK_CHOICE_EVERY_MS`;
   - `bankRung.js` and its tests;
   - `lookaheadInput`'s `ARM_WITHIN_S` and `NEXT_WITHIN_S`;
   - the "never at F" rule.

## Amendment 1 (2026-12-02): one curve per rung

**Why.** The 23 Nov replay (curve run, main `e25233b0`) held 240p on screen for ten minutes on a 2–4 Mbit/s link.
Decision 3 builds `R` before a stretch with `g(lowest)`, about 8 film seconds a second at 240p, while 480p gains
1–2. Decision 4 then tests every rung against that `R` for a minute. As soon as `R` begins to climb toward a long
stretch, it climbs faster than any rung but the lowest can follow, so every higher rung is unsafe and the whole
need is fetched at 240p in one burst: 156 segments, ten minutes of film, fetched in a minute, then played. The
26 Nov run did the same three times. `R` is the least film for the *lowest* rung; it is the wrong deadline for a
higher one, which must start earlier.

**Decision 3, amended.** For each rung `c`, `R_c` is built exactly as decision 3 builds `R`, with
`max(0, g(c))` in place of `max(0, g(lowest))` everywhere decision 3 uses it: before a stretch, and in the `R` carried
back from one stretch to the end of the one before (`re`). `growth` falls as the
rung's rate rises, so `R_c` is never below `R_lowest`: a higher rung's curve starts climbing earlier and less
steeply. `R_lowest` is today's `R`. When `g(c) ≤ 0`, `R_c` stays at `R_c(start)` before the stretch, as decision 3
already says for the lowest rung: that rung cannot gain, so it is safe only while the film already held covers
the need.

**Decision 4, amended.** Rung `c` is safe when its projection meets **its own** `R_c` at every corner of the next
`H`. The projection, the limit and the corners are unchanged.

**Decision 6, amended.** The bank is **needed** when `R_b`, anywhere in `[now, now + L + H]`, rises above `b`'s
depth (what hls.js alone holds at `b`), where `b` is the highest banked rung with `g(b) > 0` that is safe against
`R_b` with the bank's limit; when there is none, the lowest banked rung. `b` is tested with the bank's limit, not
hls.js's depth, so a ceiling held low because 480p is unsafe *until the bank counts* still turns the bank on, and
480p then becomes safe. A rung that cannot gain is never `b`: with `g(c) <= 0`, `R_c` is flat at the need all the
way back to now, and judging the bank on it would keep the bank on for a stretch forty minutes away, or flap it on
and off as `g` hovers around 0.

**The choice.** From the highest rung down, the ceiling is the first rung `c` that
- is banked, or the bank is not needed (as today: above 480p only while the bank is not needed), and
- is safe against `R_c` (limit as decision 4: the bank's when the bank counts and `c` is banked), with a margin:
  a rung **above the last ceiling** must be safe against `R_c + 30 s`; the last ceiling and the rungs below it are
  tested against `R_c` itself. Every rung's `R_c` moves with the measured `g` (by the time to the stretch times the
  change in `g`), so without the margin a ceiling would fall and rise with each small change in the link, costing a
  boundary copy and a re-bank undo each time. With no last ceiling (the first usable answer, or no cap), no margin.

The front's need is `R_f` at the next merged stretch's start, where `f` is the ceiling clamped to the banked rungs
(the rung the front fetches, decision 7). The chart's `R` is that same `R_f`. When no rung qualifies, the ceiling is
the lowest rung, the bank is needed and the curve is `R_lowest`, as today.

**Decision 8, amended.** The re-bank's test uses the new rung's own `R_c`.

**Unchanged:** decisions 1, 2, 5, 7 and 9; the off minute and prompt release; the 5 s step; `H`.

**Cost.** More of the film before a stretch is fetched at 480p or 360p rather than 240p: more bytes on a Wi-Fi that
counts them, for the picture on screen. The bank may turn on earlier and stay on longer.

**Proof.** Replay 26 and 23 Nov again from the merged code, against the same keep criterion: no more stalls than
the timer look-ahead, and 480p and above at least the better of the timer look-ahead and no look-ahead, judged as a
share of the time watched. Also report 240p on screen with the link at 2 Mbit/s or more, which should fall toward the
no-look-ahead run's.

## Amendment 2 (2026-12-02): the lowest rung's curve for safety, the bank's rung for the bank

**Why.** Amendment 1 (#400) made each rung safe only against its own curve `R_c`. The replays from `e8bc09e5`
were worse than the shared curve on both journeys: 480p and above fell from 917 s to 208 s on 26 Nov and from 70% to
61% of the time watched on 23 Nov. Two causes:
- `R_c` asks a rung to fetch the *whole* need at that rung. With stretches a few minutes apart (26 Nov) and a small
  buffer early in the film, 480p was almost never safe, so the ceiling fell early, and the film fetched then was
  watched at 360p or 240p.
- `R_c(now)` moves by the time to the stretch times the change in the measured `g(c)`, so the ceiling flapped (13
  changes in 32 minutes on 26 Nov) even with the 30 s margin.

Amendment 1 also showed what *was* wrong on 23 Nov. Staying at a high rung until `R_lowest` forces the lowest one
already fetches the least film at the lowest rung, *as long as the film ahead keeps growing at the high rung*. On 23
Nov it could not: the film ahead sat at hls.js's limit (480 s) because the bank only turned on when `R_lowest`
asked for more than 480 s, which was the moment it rose steeply. The film that the high rung could have fetched over
the minutes before was never fetched, so the whole excess came at 240p in a burst. The fix is to turn the bank on
in time for the high rung to fetch the excess, not to test every rung against its own curve.

**Decisions 3 and 4: back to the plan as first written.** One `R`, built with `max(0, g(lowest))`; every rung is
safe or not against that `R`. Amendment 1's "Decision 3, amended", "Decision 4, amended" and "Decision 8, amended"
are withdrawn: the re-bank test is decision 8's, against `R`, with the bank counted as today.

**Decision 6, amended again.** `b` is the highest banked rung with `g(b) >= 0.25` (`G_BANK_MIN`); when none
gains that much, the lowest banked rung. `R_b` is built as decision 3 builds `R`, with `max(0, g(b))`. The bank is
**needed** when either
- `R_b` rises above `b`'s depth anywhere in `[now, now + L + H]`, or
- `b` is unsafe against `R_b` (decision 4's test, the bank's limit, no margin) and the next merged stretch starts
  within `L + H` (or has begun): `b` is already behind its own curve for a stretch close enough for the bank to
  matter.

This is now the only use of a rung's own curve. It turns the bank on early enough that the film ahead can grow past
hls.js's limit at `b`, so `R` is not reached and the ceiling need not fall. Amendment 1 let `b` step down to a lower
rung when the higher one was unsafe, and a lower rung's curve could then say "not needed" while the higher one was
behind: the bank went off and on every minute or two (23 Nov, `perrung`: nine changes between minutes 21 and 31).
Here `b` moves only as `g` crosses `G_BANK_MIN`, and being behind counts as needed. The floor keeps a rung that barely
gains (`g` 0.05 reaches back hours) from holding the bank on for a stretch far away.
Inside a stretch that has begun, the bank stays needed until it ends (the film ahead and `R_b` fall together), and
the off minute starts after it: the bank cannot fetch while the link is dead, so this costs nothing.

The bank turns on only as fast as decision 6's `L` allows. On 23 Nov the bank was armed without a break from minute
15, so `L` was about 30 s when the long stretch came into view; a journey where arming begins only as a stretch
appears gets less of the early fill.

**The front's need** is `R_b` at the next merged stretch's start: the bank fills to what `b` needs, which is never
less than what `R` needs there (with several stretches, more, because `b` carries more back between them). **The chart's `R`** is `R` (the lowest rung's), as first written, so charts compare with the first curve
runs.

**The margin stays**: a rung above the last ceiling must be safe against `R + 30 s`.

**Unchanged:** decisions 1, 2, 5, 7 and 9; the off minute and prompt release; the 5 s step; `H`.

**Proof.** Replay 26 and 23 Nov again against the keep criterion. Also report 240p on screen with the link at 2
Mbit/s or more, and the ceiling's changes per hour, against the shared-curve runs (`curve`) and Amendment 1's
(`perrung`).

## The chart

Each replay draws a chart into its out-dir, outside the checkout. One series per 5 s step:

- film ahead;
- `R`;
- the ceiling;
- the rung on screen;
- the bank state;
- the link growth at the fetched rung;
- the stretches as shaded bands.

The engine hands each step to a new optional handler, `onCurve(step)`. It carries numbers only, never a position.
The replay driver logs the steps to the run's own file, and `analyse.mjs` writes `chart.html` (inline SVG, no
library) beside it.

The health record is not changed in this plan. The server refuses minute rows of another shape (`HealthRules`),
so a record change needs its own backend PR, and the Admin chart of a real journey is a later plan.

## Pull requests (each aimed at 1,200 changed lines, tests included)

Each PR leaves the player working: no PR breaks a caller another PR fixes.

1. **C1, the link window** (`linkWindow.js`, pure, with the bank loader's timing hook and the front's feed; about
   150 lines of code). Added beside today's front window, used by nothing yet.

   Tests:
   - `w` and `d` from first attempt, first byte and end;
   - 503 waits and retries counted;
   - the first attempt reset on an abort, a level change and completion;
   - `bank-rung` answers not counted as waits;
   - `w` capped at 120 s;
   - held answers not counted;
   - entries across rungs scaled by rate;
   - usable at 20 s, not at 19.9;
   - stale at 120 s.
2. **C2, the curve** (`bufferCurve.js`, pure; about 200). Merging (decision 2), `R` (3), safety and the ceiling
   (4), needed and its lead (6), the front's need.

   Tests, by hand arithmetic:
   - one stretch at, just under and just over the need;
   - overlapping stretches with different starts (e.g. `[0, 100]` and `[90, 190]`, each F 185: the merged need is
     275, not 185 − 90);
   - a stretch that starts and ends inside the minute, with the end point safe but playback running out during it
     (unsafe);
   - two stretches whose gap cannot refill;
   - duplicate stretches from two tracks merged (not counted twice);
   - a stretch an hour away that asks nothing of the rung;
   - the 26 Nov case (buffer 482, need 173, good link): the ceiling at the top and the bank not needed;
   - a stretch whose need exceeds 720p's depth, with 720p unsafe only once `R` rises past 256;
   - buffered film above a rung's depth draining, not clamped at once;
   - a begun stretch still requiring `F − elapsed`;
   - a merged interval longer than its need;
   - `g(lowest) ≤ 0`;
   - a buffer full of 720p film with the bank needed within `L + H` (the ceiling clamped to 480p);
   - none safe;
   - an unusable window.
3. **C3, the input** (`lookaheadInput.js`): a new `stretches(nowMs)` beside today's `input(nowMs)` (additive), with
   the begun state per merged stretch for `onLookaheadHeld`. Tests: the list as the train moves, stops and lapses.
4. **C4a, the bank on the curve** (`hlsjsEngine.js`, `bankRequests.js`):
   - the 5 s step;
   - armed on a match;
   - on and off by decision 6, with the prompt release;
   - the front's need and its rung by decision 7;
   - the timers and `chooseFrontRung` deleted;
   - the engine's input contract: `lookaheadSchedule.pushInput` hands the engine the merged stretch list (C3)
     beside today's input, which C4b deletes; `test/lookaheadFixtures.js`, `useStream.lookahead.test.js` and
     `PlayerEnvironment.test.jsx` change here;
   - the release mechanics:
     - Once off is decided, the front gets need 0, so the held run shrinks towards hls.js's buffered end. If the
       bank is needed again before the release point, it simply stays on: this never enters today's `turningOff`,
       which has no way back.
     - `bankFront.finish()` is final, so the next turn-on builds a new front.
     - The store gains `dropAfter(t)` beside `clear()`.
     - `closeEpisode`'s seal and the clear apply only to the old front's fetches, never to the kept copies.

   The ceiling is not yet applied to Auto, which is already safe: while the bank is off hls.js runs as today.

   Wiring tests:
   - on when needed and covered, not before coverage;
   - off only after a quiet minute, unusable steps neither counting nor resetting;
   - the prompt release on the next request once the held run ends within 100 s of the buffered end;
   - held film answered until then;
   - only held film beyond the buffer dropped, the bank still armed and covering, so it can turn on again at once;
   - the 26 Nov case;
   - the lapse still turning off as today;
   - the pinned rung untouched.

   The deletions count toward the limit; if it runs past 1,500, the timer tests' removal goes in C4b.
5. **C4b, the ceiling and the re-bank** (`hlsjsEngine.js`): decision 5's term in `applyCap` and decision 8.

   Tests:
   - the ceiling written and lifted;
   - `LEVEL_SWITCHING` to the curve's cap not moving the gate or `lastStepDownAt`, and a switch below it moving
     both;
   - no unseen climb under a lower ceiling;
   - the lift's `gate.start(min(gateCap, fetched + 1))`;
   - a re-bank refused when unsafe and allowed when safe.

   It also deletes `bankRung.js`, today's single-stretch input (from `pushInput` and `bankInput`) and the old
   constants.
6. **C5, the chart** (`onCurve`, the replay driver's log, `analyse.mjs`'s `chart.html`). Tests: the chart from a
   made-up run (mid-ocean, invented times); `onCurve`'s numbers.
7. **Then, before any release,** six replays: 23 and 26 Nov, each without the look-ahead, with today's timer
   look-ahead, and with the curve. The charts are read with the owner.

   The curve is kept only if neither journey stalls more than with the timer look-ahead, and time at 480p **and
   above** is at least the better of the other two. Otherwise the findings go to the owner before anything ships.
   The records and maps are already saved outside the checkout (`~/train-feed-logger/ride-*`).

At C2, `outside-bank-plan.md` and `train-lookahead-plan.md` each get one line pointing here for the replaced
decisions.

## Risks

- **The map's times are the old journey's.** A train running faster reaches a stretch sooner. F's 1.25 × and 60 s
  are the margin for that, as today.
- **Dead is pessimistic.** Some "bad" minutes carried a little. Taking them as dead asks for more film, never less.
- **`R` assumes the lowest rung can be fetched later.** If the link falls before the stretch, that fill is lost.
  The 5 s step sees the fall in the window and lowers the ceiling, but `R` was computed with the old growth.
  Decision 4's one minute ahead is the room for that. The replays (step 7) show whether it is enough.
- **The off minute and the rise once a minute** slow the response to a good link by up to a minute. That is
  accepted as the price of not flapping.

## Amendment 3: a long link figure (dip-plan.md, Phase 2a)

**Why.** In a dip the 60 s window's growth fell to between -0.5 and -0.9, and R, built with that growth for the refill
between all the stretches ahead, rose from about 270 s to thousands of seconds against under 500 s of film ahead.
Nothing was safe, so the lowest rung was answered and held for minutes after the link recovered.

**Decision 1, amended.** The link window keeps a second measure of the same entries over the last 600 s of fetch wall
time (`LONG_WINDOW_S`), with its own staleness cut-off of 600 s with no fetch.

**Decisions 3 and 4, amended.** R and R_b take the long figure's growth for the gaps between stretches; the
projection of the next minute (decision 4) keeps the short figure. With no long figure, or when both are equal, the
answers are unchanged. The engine uses the long figure in place of an unusable short one, whatever the bank state,
never the dip's frozen last measure; with both unusable the last answer stands, in every bank state.

## Amendment 4: trusting a good link inside a begun stretch (trust-the-link-plan.md)

**Decision 4, amended.** When the engine trusts the link (a begun stretch 30 s old by the map, the fetches made in a
stretch at 480p or above growing at 0.5 or more, a fetch within 10 s, no failed attempt in 30 s), `chooseCurve` leaves
the begun members out before merging, for the ceiling's safety test only, and the ceiling stops at 480p. `needed`, the
bank's rung, `frontNeed`, the curve and the re-bank's safety keep the full list. The whole rule is in
`trust-the-link-plan.md`.

## Not in this plan

- A link-speed timeline from the map (it holds bad and good, not rates).
- The health record's curve fields and the Admin chart of a real journey.
- The Apple TV app.
