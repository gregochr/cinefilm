# Gearing on the integral: one link-driven rule for the rung in Auto (stage 1)

The owner: "we should never buffer during playback but we need to maximise playback quality", and 240p is "literally
code red for play back". The owner's idea, approved as stage 1: integrate the link supply expected ahead, find the
best steady rate it can pay for (the pinch), and gear between the two rungs either side of it. No profile, no mode,
nothing for the viewer to pick: one rule set, driven by the link.


> **Status: parked after the proof (owner, 2026-12-09). The flip (G4c) is not made; `'caps'` stays the default.**
> Every PR but the flip (G1a–G4b, G5a–G5c) is merged; they stay in the code, unused unless `levelRule: 'gear'` is passed. The short runs of the proof:
> no stalls in any run, but on a logged journey's 31-minute slice the gear showed the 352p floor for 908 s against
> the baseline's 840 s, and switched 11 times against 6, failing the journey line (more time on the floor and more switches); the 480p
> share, reported only, fell from 917 s to 104 s.
> At home it held the top rung throughout (the baseline stepped down once); the hotel run is void (an accidental media
> key paused the replay's browser). The loss is the design's own caution, not a coding slip: away from the known
> stretches the supply ahead is one flat, cautious figure, whose Long window of active time reaches back past old slow
> minutes once the bank is full; every candidate is judged over the long horizon T on it, and on the front need of the
> plan already in force, which keeps a higher rung from passing a long stretch. The baseline judges only 60 s ahead
> and rides the full bank. The long journey runs were not made.
>
> **What would unpark it: the speed map (stage 2).** A check of the logged journeys with positions, each predicted
> from the others by speed by place, did no better than one flat figure (typical error about 2–4×, the thin minutes
> mostly missed): away from the known stretches, the link varied more with the day than with the place. The check is
> rerun after each journey imported; when the map beats the flat figure, the speed map is planned and the gear proved
> on it. The gear-aware re-bank (`gear-rebank-plan.md`) is parked with the gear.

**Replaces**, in Auto once the gear is the default: hls.js's own level choice (its ABR); the step gate
(`stepGate.js`); both floor-hold tiers (`floorHold.js`); the champagne ceiling (`champagne.js` but `champagneBase`);
the buffer curve's ceiling, margin, `needed` and front need (`bufferCurve.js` but `mergeStretches`); the bank's fill
margin.

**Keeps:** the bank as the store, with its state machine, loaders, front and boundary copies; the forgotten marks
(`rungMarks.js`); the look-ahead's stretch list and merging; the hls.js settings, retries, reconnect and recovery.

**Cut from stage 1, to remove whole classes of interaction:**
- **The re-bank does not run under the gear** (owner: decided). Today it runs only with the bank off
  (`hlsjsEngine.js:476`), measures "full" by hls.js's buffer, and raises a floor for hls.js's ABR to obey; under the
  gear it would meet the mix and the manual level, which every review round found new interactions in. It is kept,
  not deleted: `rebank.js`, its engine code, `onRebank`, its health counters, DTO and rules, and everything it reads
  under `'caps'`. The gear-aware re-bank plan was to come straight after this one; it is parked with the gear (see "Status").
- **The speed map** (stage 2). Decision 3 leaves its seam.
- **The floor rung** (decided: the owner said "Yes, run the floor-rung trial now"; under way separately). The gear
  treats the floor as "the lowest rung" by position, whatever its height.

**Size:** thirteen PRs (G1a, G1b, G2a1, G2a2, G2b, G3, G4a1, G4a2, G4b, G5a, G5b, G5c, then the flip G4c), with the
replays before the flip. No deletion PRs in this plan (see "The seam and the flip").

## Why

**The latest of the three logged journeys** (a whole film, Auto): no stalls, but 480p 59% of the time, 240p 26%,
360p 15%, and 34 switches. Four times the player fell to 240p after a slump of one to two minutes, with about 480 s
of film in hand: a dead link for about 60 s at a station stop; 200–600 kbit/s for a minute; erratic first bytes then one
fragment stuck for 38 s; 3.3 Mbit/s falling to 0.2. The climb back took about 60 s a rung plus the curve's 30 s margin,
so a one-minute dip left minutes of low film queued, played later on a good link. Today's rules do read the film in hand
(the floor hold's `lastsS`, the curve's film ahead), but only as a yes or no against fixed lines; none spends it against
the supply expected ahead.

**Candidate mechanisms** (hls.js 1.7.4 and the engine). Step 0 of the proof names each drop's.
- **A. Bank off, hls.js's ABR.** `findBestLevel` takes a level when 0.95 (0.7 up) of a 3 s / 9 s EWMA covers it; the
  deep buffer only bounds one fetch. A failed fragment marks its level (`fragmentError`). The emergency switch cannot
  fire with a deep buffer (`abr-controller.ts:333-337`).
- **B. Bank off, our holds let go.** Fragment trouble resets the floor-hold tiers, and the hold releases on time
  (`floorHold.js`, `RELEASE_LASTS_S`). Then A chooses.
- **C. Bank on, the curve's ceiling.** `chooseCurve` clamps the lowest rung's growth at 0; in a collapse no rung is
  safe and the front goes to the lowest rung.
- **D. The climb.** The step gate climbs a level a healthy minute; the curve adds 30 s.

## Terms

- **Rung c**: fragment length **δ(c)**; rate **r(c)**, kbit per film second, the larger of `averageBitrate` × 1.08
  (else `bitrate`) and the measured cost once 30 film seconds are fetched at c.
- **The link in two terms:** **W**, wall seconds a request waits for its first byte; **B**, kbit/s once it flows.
  **Film gain** `γ(c) = δ(c) / (W + δ(c) × r(c) / B)`, film seconds per wall second at c; 0 in a dead stretch or a
  dead slump. (A plain kbit/s mean predicts 240p at 9.3 where 6 s fragments at 324 kbit/s, a 1 s first byte and 3 Mbit/s give 3.6.)
- **Supply ahead**: W(τ), B(τ), piecewise constant; the integral per rung, `S_c(t) = ∫₀ᵗ γ_c(τ) dτ`.
- **Film in hand h** (`filmAheadNow`): seconds ahead of the playhead, held by hls.js or the bank. **Film left Φ**:
  duration − playhead.
- **p(t)** on a plan: `p(0) = h`, falls 1 s a second, rises δ when a fragment lands, fetches while `p < D(t)` and
  film is left. **Tested just before each landing adds its δ** (p's low point between fetches, which also catches a
  dead stretch's end) **and at T; no test once all the film is fetched.**
- **Depth D(c, t)**: hls.js's rule, `min(maxMaxBufferLength, max(maxBufferLength, 8 × maxBufferSize / maxBitrate))`,
  read from `hls.config` each step: 480 s up to 480p, about 256 at 720p, about 130 at 1080p. For a banked rung while a
  stretch is in view, hls.js's depth until t = L, where L is `leadS()`, the time before the bank can cover hls.js's
  buffer (`hlsjsEngine.js:1168-1171`); after L, the larger of hls.js's depth and the front need F (the front fetches
  only while film ahead is under F, `bankFront.js:129`), at most `bankS`.
- **Keep K**, **end E**, **horizon T**, **r***, **the pair (a, b)** and **share f** at b:
  decisions 4–5. **Slump**: decision 2.

## The condition

At a steady rung c, `p(t) = h + S_c(t) − t` while `p < D`, so a plan is feasible when

    S_c(t) ≥ t − (h − keep)  for every t in [0, T],   and   S_c(T) ≥ T − h + E

"h converted appropriately" is `h − keep`: film in hand above the keep, needing no conversion, because it is played,
not fetched. With W = 0 the condition is the owner's, `S(t) ≥ r × (t − (h − keep))`, so

    r* = min( min over t in (h − keep, T] of S(t) / (t − h + keep),   S(T) / (T − h + E) )

with, where the player can be full, `S(t) − S(s) ≥ r × ((t − s) − (D − keep))`. These closed forms are the tests'
oracle only for W = 0, `h ≤ D` and a keep well under h; the code simulates p fragment by fragment and bisects.

**Worked example** (invented numbers; W = 0). 480p at 1,220 kbit/s (D 480), 720p at 2,840 (D 256), E 226 for the
pair; h 480, keep 120, T 900; a dead spell expected for 60 s, then 2,000 kbit/s. 480p alone is affordable; 720p alone
is not (p falls to 256 at 224 s, then to 56 by 900 s); the pair needs `256 + (2,000 / r − 1) × 676 ≥ 226`, so
r* = 2,093 and f = 0.54. A home or hotel link: on the train 720p is not a candidate (decision 4).

## Decisions

1. **The objective, in order** (owner). Not traded on one scale:
   1. **Never stall.** No plan takes p under its keep at any test point (just before a landing, or T) on the cautious
      supply; the safety net sits below every plan. No later objective lowers a keep.
   2. **Quality, spread evenly**, with **240p far worse than its rate says**: the gear goes below 360p only when 360p
      fails the *floor test*: 360p steady over the horizon, **keeping the same keep as any rung** at every test point,
      with no end target (owner: decided). 360p never spends the reserve that K protects; 240p takes only the rest.
   3. **Least 240p**: when 360p fails, the floor chain (decision 5). On a ladder whose floor is 240p it is the
      (240p, 360p) mix with the least 240p share that keeps the same keep, then 240p alone; on one whose floor is 352p,
      the (352p, 360p) mix with the least 352p share, then 352p alone. (The full five-step chain, with both rungs, is
      for a ladder holding both, which no planned ladder has.) The lower rung is left at the first fragment its upper rung passes the floor
      test; the safety net prefers 360p whenever Now carries it.
   4. **Few switches**: fixed runs at the pair's upper rung (decision 6).

2. **The supply estimate** (`linkSupply.js`, pure).
   - **Evidence is active time only**, one record per network attempt, from whoever made it: hls.js's loader with the
     bank off, the bank's front with it on (G1b). Each attempt is split into wait (to first byte, or the whole attempt
     with no byte) and transfer (bytes, first byte to end). Completions, timeouts, failures with no answer and the
     safety net's abandon all count.
   - **Not evidence:** idle time; held answers; aborts for a seek, flush, release or destroy; a 503 with
     `Retry-After` and its wait (the encoder after a start or seek); an attempt overlapping a merged known stretch or
     the 60 s after it.
   - **In flight**, once 4 s old: its age and bytes so far.
   - **Means with zeros, not a percentile** (owner: decided; S is an integral): `W` = total wait / requests,
     `B` = bytes × 8 / transfer seconds, with caution W × 1.25 and B × 0.8. **Long** 600 s and **Mid** 180 s of
     active time; the estimate is the more cautious of the two at each rung. **Now**: the last 30 s **of active time**,
     same caution.
   - **Near term**: where Now's γ is under the estimate's, Now stands for the next 60 s ahead.
   - **No attempts is not evidence.** A full buffer with hls.js idle, the bank on with its need met, the 60 s after a
     known stretch and the time after a network change hold no attempts; none of them is a slump, and none enters Now,
     Long, Mid or the slump memory. Known-stretch time is kept out of all of them.
   - **A slump**: Now's γ at the gear's rung under the lower of 1 and a quarter of the estimate's. It stands for its
     expected remainder (its age, 60–300 s); **with no bytes in Now, γ = 0**. It ends at the first fragment or in-flight
     reading at or above its threshold, and **Now restarts from that fragment**, so the dead seconds do not hold the
     gear low afterwards. The longest slump of the last 30 minutes feeds K. (Long keeps the dead seconds for 600 s,
     and B measured on small 240p transfers can understate 480p's; G5c measures both on the real fragments.)
   - **Usable** after 20 s of active time.
   - **A new network generation** mid-film empties Long, Mid and Now (the link changed), but **K, the slump memory and
     the train flag survive** it (they describe the journey). Until the estimate is usable again, the in-flight reading
     stands for Now: the gear holds its rung unless that reading cannot fill it, when the safety net's branches choose.
   - **It lives for the playback, not the engine** (decision 11).

3. **The supply ahead** (`gear.js`): `supplyAhead({ estimate, now, nearTerm, slump, stretches, horizonS, filmLeftS, kS })` gives
   `[{ fromS, toS, waitS, kbps }]`: the slump or Now's 60 s; **no supply through each merged stretch in view that starts
   before the film ends**, dead for `max(end − start, need − K)`; the estimate elsewhere. **Stage 2's seam:** the gear
   takes only this list.
   The supply ahead is built per rung c, from the estimate, Now and near term read at c (decision 2), with the slump,
   judged at the gear's rung, the same in every list; each rung's plan, the lowest rung's path M included, is simulated
   on its own list, and `w_c` is on c's own estimate.
   A pair (a, b) is simulated on the cautious merge of a's and b's lists (each segment the link with the lower γ at
   the pair's mixed rung); its `w` is the larger of w(a) on a's estimate and w(b) on b's.

4. **Horizon, keeps and end.**
   - **T** = 900 s past the last merged stretch in view (900 s when none), **at most Φ**.
   - **The lowest path M(t)**: the running minimum, over the test points up to t, of p on the lowest rung, through the
     slump's remainder and every known stretch ahead. No rung can keep more than M(t) at t; **m** = M(T), and **the
     forced loss λ** is `h − m` when positive.
   - **K** = 1.5 × the longest recent slump, clamped 90–240 s; on the train it starts at 180 and never falls below.
   - **The keep in force is local in time**, for a candidate c at a test point t. Let `w_c` be one fragment's wall
     time at c on the estimate (`W + δ(c) × r(c) / B`): the lowest rung's test point falls earlier than c's, so c is
     allowed that much below M.
     - where `M(t) ≥ 45`: `keep_c(t) = min(max(45, min(K, M(t) − w_c)), Φ − t)`;
     - where `M(t) < 45`: `keep_c(t) = max(0, min(K, M(t) − w_c, Φ − t))`.

     The lowest rung always meets its own keep unless its path goes under 0 (a stall in the lowest rung, reported as
     `stall`); the highest feasible plan plays, as everywhere, even then (a higher rung on longer fragments can hold
     where the lowest rung stalls). Only when no rung or pair is feasible does the gear take **the lowest rung**, the
     least stall. A loss forced
     later lowers the keep only from when it happens: before a stretch after which M is 30, the keep is still K.
   - **Worked cases** (each a G2a1 test):
     - h 300, K 180, a dead slump 120 s old (remainder 120 s), then γ(480p) 1.5: every rung is at 180 when the slump
       ends; 480p's keep is about 180 − w_low − w_480 and its first low point about 180 − w_480, so 480p passes, not the
       net;
     - h 100, a dead slump 150 s old: the lowest rung reaches −50; the lowest rung;
     - train, h 200, K 180, a 230 s dead stretch in 30 s, γ(480p) 1.5, γ(360p) 2.0, γ(240p) 3 (fluid figures): 480p
       reaches about 200 + 15 − 230 = −15, 360p about 200 + 30 − 230 = 0, 240p about 200 + 60 − 230 = 30 = M; only
       240p meets its keep (a little under 30: M less a fragment); 240p;
     - Φ 120, h 60, K 90, no stretch, a lower rung's fragment taking 0.5 s: M ≈ 59.5. The top rung at γ 1.0 (4 s
       fragments): its low points stay at 56, its keep about 59.5 − 4 = 55.5, until all is fetched at t ≈ 60, then
       nothing is tested; passes. At γ 0.6 (6.7 s a fragment) its keep is about 52.8 and p falls 0.4 s a second, under
       the keep within about 15 s, long before all is fetched at t ≈ 100: fails;
     - h 48, the top rung's first fragment taking 2 s, a lower rung's 0.5 s: M ≈ 47.5, the top's keep 45.5, its low
       point 46: passes. h 46: M ≈ 45.5, the top's low point 44 under 45: fails, and a rung whose first fragment takes
       at most 1 s plays.
   - **E** = `min(300, D − 30, Φ − T)`: at the film's end nothing more is needed. A rung or pair is a candidate only
     when `min(300, D − 30)` is at least K. **A pair uses `D = min(D(a), D(b))`** for p's cap, for E and for this
     rule (the worked example's 256 s and E 226 are the pair's, so its r* 2,093 and f 0.54 stand).
   - **p is capped at Φ − t**: no film after the end is planned or fetched.
   - **On the train, 480p and below** (owner: "keep 480p and below on the train for now"; settled). Candidates are the
     rungs at or below `champagneBase` and their pairs; **720p and above stay for home and hotel links**. On the train
     means **a stretch list** handed to the engine (only the train's own feed produces one), **sticky** for the
     playback; or **the place answer `train`** (`frontend/src/player/useEnvironment.js`, through `useStream` as
     `onTrain`), counting **only while it stands**. That answer is remembered per operator in the browser, so a hotel
     or tethered link on that operator is capped too: the owner is told it now changes quality. The chart shows
     `trainCap`. Lifting the cap is a later step, on a journey's evidence and the owner's call.
   - **Reduced depth.** hls.js lowers `maxMaxBufferLength` on a `BUFFER_FULL_ERROR` and in `clearTrackerIfNeeded`
     (`base-stream-controller.ts:628-652, 1516-1531`), and never raises it. The engine watches the config value each
     step and writes `hlsConfig`'s back 600 s after the last change it saw. While it is cut and no candidate remains,
     `K' = max(90, min(K, D − 60))` and `E' = min(D − 30, Φ − T)` at the cut rung, when `D − 30 ≥ K'`; else the safety net.

5. **r* and the pair** (`gear.js`). Every 5 s and on a safety event, searched from the top down on the simulation:
   each rung alone; for each pair whose lower rung alone is feasible, the largest feasible share f (wall time per film
   second is linear in f, so bisection is sound). r* is the best feasible plan. At or below 360p, the **floor chain**
   (`pickRung`): the floor test on 360p (360p alone, its keep, no end target), then the (352p, 360p) pair at f > 0,
   then 352p alone on the floor test, then the (240p, 352p) pair's least 240p share, then 240p alone. Under
   `floor-rung-plan.md` a ladder has 352p or 240p as its floor, never both. On today's ladders (240p as the floor,
   `floorUpperIndex` 1) the chain reduces to three steps: the floor test, the (240p, 360p) pair's least 240p share,
   then 240p alone. On a 352p-floored ladder (`floorUpperIndex` 1 too) it is the floor test on 360p, the (352p, 360p)
   pair's least 352p share, then 352p alone, unmarked (no `floorTest`). The full chain above exists only for a ladder
   holding both rungs: the code handles it, but no planned ladder has it. **A pair moves up only past 1.05 × r(b); it moves down at once,
   with no band,** when its lower rung alone is infeasible.

   G2b adds **R(t)** at r*, **needed** and the pinch. **R is the film in hand needed at t to hold the keep through every
   later test point and to reach E at T, with the forced loss left out** (M taken as unbounded), so that a dead
   stretch and a slow live spell both give "the keep plus what the link costs" (judged relative to M, R would never
   turn the bank on). Its keep is `keep_R(t) = min(max(45, K), Φ − t)`, with K' in place of K on a depth-cut plan
   (`evaluateRung` returns the `kS` it used). Over the plan's supply list, on the fluid gain γ of the plan's rung (a
   pair's mixed rung): `chain(t) = max(keep_R(t), chain(next) + (1 − γ) × (next − t))`, `chain(T) = max(keep_R(T), E)`
   (E dropped for a floor-test plan); **R = chain + w**, w the plan's one-fragment wall time, added once everywhere (the
   fluid chain runs about a fragment under the simulation; the margin errs deeper, the safe side for the bank). R(0) may
   exceed h: that is what needed detects. The chain also has a point where keep_R bends, at t = Φ − max(45, K) (where
   the film left falls to the keep), besides the supply list's cuts. **The pinch** is the earliest time whose keep or end target sets R(0).

6. **The mix** (`gearMix.js`, pure). Committed runs, sized by f:
   - **A b-run is fixed at `MIN_RUN_S` = 240 s of film**, started only when "b for `MIN_RUN_S`, then a" is feasible.
   - **An a-run lasts `MIN_RUN_S × (1 − f) / f`** with the current f; under f = 0.05, a only.
   - **A b-run is cut** at the first fragment where "b for one more fragment, then a" is infeasible on the near-term
     supply.
   - On a floor pair (a plan with `floorTest` true and f > 0, the pair (u − 1, u) of the floor chain) the same rule,
     with b = u, 360p or, after the chain steps down, 352p. `floorTest` means the plan came from the floor chain, not
     from a rung feasible on the plain test; the lowest rung alone carries no mark. The lower rung ends when u alone
     passes the floor test: the search then returns u alone (f = 0, `floorTest` true, the floor test's evaluation).
   - A pair change goes to the new lower rung: at once on a fall, after the b-run on a rise. Falls, rises, flickers
     and dips are all ordinary; the only memory of a failure is **the hold, a cap on rungs**. A cut of a b-run that had
     a rise waiting drops the rise, keeps the old pair, and caps rungs at the cut b-rung (480p when (360p, 480p)'s
     480p b-run was cut), counted from zero in film fetched. While it stands every plan from the search is clipped
     before the ordinary rules: a plan whose b is above the cap and whose a is at or under it plays a only (f = 0, still
     a pair); a plan whose a is above the cap becomes the cap rung alone (f = 0); a plan at or under the cap is
     untouched; a clipped plan is never a floor plan. During an a-run, a pair that plays a only takes another
     pair with the same a at once, with its run going on (so a far-off upper rung in one plan cannot reset the
     a-run). So no sequence of plans reaches a rung above the cap, and none is pinned below it. The hold ends after
     `DROP_HOLD_S` = 480 s of film fetched since the cut (a whole cycle at f 0.5, so it cannot last for ever), or when a
     b-run on the cap rung completes (fresh evidence that it holds). A cut with nothing waiting sets no hold; a second
     cut during a hold keeps the count and the cap; a new cut with a rise waiting starts a fresh hold. The pair comes
     from the
     search's plan with its own f (`{ a, b, f }`); the mix judges the pair in force at its own f, and needs one.
   - An a-run ends when its film reaches `MIN_RUN_S × (1 − f)/f`; after a cut, the a-run lasts `x × (1 − f)/f`, x the b
     film the cut run played. The mix judges "b for x, then a" on the same supply and `w` as the search judges the
     pair: the cautious merge of a's and b's lists, `w` = max(w(a), w(b)).
   - Runs count fetched film: hls.js's with the bank off, the front's with it on; held answers count nothing.
   - **Steady reserve:** the rolling plan steers h toward E, so at a mix h sits near E less up to one b-run's drawdown,
     `MIN_RUN_S × (1/γ(b) − 1)`: about 247–300 s on a train with γ(480p) 0.82 and γ(360p) 1.43.

7. **The bank on the gear** (G4b).
   - Armed whenever a stretch is in view, as today. On the train every candidate is a banked rung, so the bank needs
     no search of its own.
   - **Needed** (R as defined in decision 5, forced loss left out) when R at r* rises above the banked rungs' current hls.js depth (480 s, less after a cut) anywhere in
     view; off after 12 steps in a row 60 s under it, as today.
   - **Front need** = R at r* at the next stretch's start.
   - **While the bank is on, `hls.loadLevel` belongs to `holdBankLevelAt`** (and `bankWrongRung`,
     `hlsjsEngine.js:627-630, 1449-1450`). The gear acts only through `requests.setRung`, a rise at most once a minute,
     and writes neither level nor cap: else hls.js would ask for film at a rung the bank does not hold, answered with
     a `bank-rung` 503 and counted in the shared backoff.
   - **The release** writes the gear's level and cap, never `-1`: only once hls.js holds that level's playlist; until then the bank's level stands and the next landing writes it.
   - The fill margin is retired.

8. **The safety net.** Entered when h < `SAFETY_S` (45 s); left when h is back at 60 s with the estimate usable and the
   search having found a rung, feasible or not (the net guards the film in hand, not the plan's end target; only a search
   that found no rung at all, the depth cut with nothing usable, keeps it).
   **Not in the last `SAFETY_S` of the film.** Inside it, and only when the estimate is unusable (the first 20 s, after
   a network change), the Now branches choose; otherwise the plan's choice (decision 4) does.
   - If Now's γ at 360p is 1.5 or more: the highest candidate (480p at most on the train) Now fills at 1.5 ×;
   - else 360p if Now fills it at all; else the lowest rung.
   - On a dead link above the lowest rung, hls.js resolves its errors by switching level, not fatally
     (`error-controller.ts:592-598`), so today's reconnect does not fire at 360p or 480p; the net's lowest-rung branch
     is what reaches it.
   - Counted (`safetyDrops`, a count of entries) only from a planned state (a search with the estimate usable has stood with h back at 60 s outside the net, or as the net is left, since
     the last start, seek, reconnect or rebuild); **every entry while planned counts**, also one soon after a network
     change that made the estimate unusable. **As a diagnostic only** (no gate, see the proof), an entry is also marked
     forced, and counted in `forcedSafety`, when **the last search made with the estimate usable** (kept through an
     unusable estimate, dropped with `planned` on a seek or reconnect) predicted the lowest rung's film in hand under
     45 s at or before the entry's time; an entry with no such plan counts and is avoidable. That prediction is judged
     on the lowest rung's **continuous** path, which falls 1 s a second between landings and through dead time, not on
     M (whose test points sit just before landings, so it sees a dead stretch only at the first landing after it). Each
     step computes the path's first crossing of 45 exactly and logs it as `under45AtS` (null when never reached).
     Decision 4 lets the planned rung c sit up to `w_c` below M at its test points, so its h can cross 45 up to `w_c`
     before the lowest rung's, and reaches that bound whenever c's real gap between landings is longer than its
     estimated `w_c` (Now worse than the estimate; a dead stretch starting with both rungs' fragments nearly done). So
     the slack is exactly that allowance: `slackS = w_c` for the last plan's rung, or **for a pair the larger of w(a)
     and w(b)** (in practice the upper rung's). An entry is forced when it comes at or after the last plan's
     `under45AtS − slackS`; otherwise it is avoidable. Known limit: a stale plan can mark forced an entry long after its
     first crossing; this is diagnostic only and accepted.

   **The abandon.** The safety rung, in or out of the net, is the rung the net's branches (or, with a usable
   estimate, the plan, decision 4) would choose now. A fragment in flight for at least 4 s, above it, is abandoned
   when its expected remaining time exceeds h − 20 s:

       max(0, min(Ŵ_now, 10) − age) + remaining bytes × 8 / rate      (see below for Ŵ_now; no wait term once the first byte has come)

   10 s is hls.js's own first-byte limit (`fragLoadPolicy`, `hlsjsEngine.js:142`), so the wait term is bounded. **Ŵ_now
   here leaves out the attempt being judged** (decision 2 counts it as evidence once 4 s old, and after a network change
   it would be all of Now), and counts as 10 when Now holds no other attempt. The rate is B̂_now if above 0, else B̂,
   else the previous network generation's B̂ (kept in the playback-scoped memory, decision 11, as K is); with none of
   them, the transfer term is left out and the remaining time is `max(0, 10 − age)`. Where there is a rate, for a
   fragment whose response has begun (`stats.loading.first` set), from 2 s after that (`OWN_RATE_MIN_S`, so TCP slow
   start does not make a healthy fragment look slow) it is never above the fragment's own achieved rate, `loaded × 8 /
   (now − first byte)`, floored at 1 kbit/s, so a transfer stalled on a dead link is let go, one whose headers came with
   no bytes included. A slow first byte at h 300 abandons nothing, nor does a fragment with no bytes just after a Wi-Fi handover. The attempt is evidence. **It must pay**: its
   remaining time must also exceed a fresh fetch at the target (at the safety rung when no playlist is held), `min(Ŵ_now, 10) + δ_t × r_t / rate` (the same rate; with
   none there is nothing to compare, so it pays), and a fragment with all its bytes (`stats.loaded > 0 &&
   stats.loaded === stats.total`) is left alone, as hls.js's own switch does (`abr-controller.ts:265-268`). **The target is the
   highest rung at or below the safety rung whose playlist hls.js holds** (`levels[i].details`): after the abort,
   `doTickIdle` waits for an unloaded playlist on the same bad link (`stream-controller.ts:296-308`), as hls.js's own
   `abortAndSwitch` avoids. With none held, the engine only writes the level; hls.js then loads that playlist, and its
   arrival aborts the fragment in flight (`stream-controller.ts:644-652`): an abandon one playlist round trip later, by
   hls.js's hand. The engine marks the attempt abandoned first (`markAbandon`), so that abort is recorded as the
   abandon's evidence and not dropped as an ordinary abort.
   - **Bank off:** write the level and cap to the safety rung; `frag.abortRequests()`; trigger
     `FRAG_LOAD_EMERGENCY_ABORTED` (hls.js's own path: IDLE and a tick, `stream-controller.ts:1087-1096`; no retry,
     no backoff).
   - **`requests.restartAt(sn, rung)`** ends any rung-boundary gap and sets the front's own rung **without a
     `front.start` of its own**, then calls `front.start({ seq: sn, rung })` once (it cuts the fetch).
   - **Bank on, when hls.js is waiting on the front's fetch** (the front fetching `sn` and hls.js's current fragment
     `sn`): `restartAt`; `holdBankLevelAt` names the safety rung; then the same abort and event, in the same task, so
     both come before the new fetch can land. hls.js re-asks at the safety level and waits on that fetch: no
     `bank-rung` 503.
   - **Bank on, hls.js waiting on a boundary copy** (`subscribeBoundary`): no restart until the copy is answered, since
     `front.start` would drop it (`resetPosition` → `abortBoundary`) and time out hls.js's wait.
   - **Bank on, otherwise** (hls.js answered from held film, the slow fetch the front's own ahead of it): only
     `restartAt`. hls.js's load is left alone.
   - **Bank on, no playlist held at or below the safety rung** (likely on the train: the bank holds 480p, and hls.js
     may never have loaded 360p or 240p): **no abandon**. The front's rung is set for its next fetch (`setRung`), and
     nothing is restarted, because `front.start` would end hls.js's wait with a timeout, a counted retry and a
     backoff.
   - In a rung-boundary gap (the segment held at another rung) there is no abandon: the front's rung is set for its next fetch, as when no playlist is held.
   - With the bank turning off or releasing (off by the curve's rule) there is no abandon: hls.js is about to load on its own.
   - The first 20 s: `firstLevel` holds unless Now cannot fill it.

9. **Home and hotel links.** The same rule, K from 90: at home the top rung plays steadily; in a hotel at about 3
   Mbit/s the gear mixes 480p and 720p; after a seek the keep never asks more than the lowest rung can keep, so the
   plan is the link's.

10. **Who writes the level: the gear, as a manual level** (bank off).
    - `hls.loadLevel` and `autoLevelCapping` are written to the gear's rung on `FRAG_LOADED`, at each 5 s step with no
      fragment in flight (`stream-controller.ts:318` sizes the depth from the level), on `seeking`, before
      `recoverMediaError`, in the abandon and in the release; never inside `LEVEL_SWITCHING`.
    - With a manual level hls.js's ABR is not consulted (`abr-controller.ts:277`; `level-controller.ts:675-681`).
    - **Bounces.** When the shared retries run out, `getLevelSwitchAction` walks down from `loadLevel − 1`, within the
      cap, skipping levels under an unexpired error penalty (`error-controller.ts:395-420`): the bounce picks a rung at
      or under the gear's, possibly several down. It changes only `level` (`nextLoadLevel`, which leaves the manual level
      alone, `preserveManualLevelOnError`); if that rung's playlist has not been loaded, its arrival aborts the gear's
      fragment in flight (`stream-controller.ts:644-652`), cap or no cap. The retry does **not** load at the bounced
      level: the stream controller goes back to idle, and at its next idle tick `doTickIdle` reads `nextLoadLevel`, which
      is the manual level, and sets it again (`stream-controller.ts:261, 298`), so hls.js itself restores the gear's
      rung. The engine writes nothing for a bounce; the gear's own write moments stay as they are.
    - `fetched` follows `FRAG_LOADING`'s level. The forgotten marks stay (hls.js sums `fragmentError` over levels for
      the retry budget).
    - A pinned quality is untouched; the viewer still sees "Auto".

11. **Playback-scoped memory** (`useStream`). `useStream` builds a new engine for each session
    (`useStream.js:194-203, 380`), and a rebuild follows exactly the long outages that matter. So the estimate's
    windows, the slump memory and K, the previous network generation's B̂, and the train flag live in one object held by
    `useStream` (as `samplesRef` holds the probe's samples) and passed to each engine. **It is reset** on a change of
    edition or pinned quality and on Play again; a network change empties only the estimate (decision 2). The depth
    write-back is per hls.js instance and is not carried.

12. **What the record and the chart log.**
    - **The chart, every 5 s**, numbers only, never a position: `waitS`, `kbps`, `nowWaitS`, `nowKbps`, `slumpS`,
      `lossS` (λ), `under45AtS` (when the lowest rung's continuous path first crosses 45, or null), `slackS`, `keepS`,
      `kS`, `horizonS`, `rateKbps`, `pinchS`, `lower`, `upper`, `share`, `gearLevel`, `floorTest`, `safety`, `trainCap`,
      `depthCut`, `bankNeeded`, and a `reason` on a change. `parseStep` accepts steps without them.
    - **analyse.mjs**: a panel of the estimate, Now and r* against each rung, the strips, every switch with its reason,
      and totals (240p fetched and on screen, switches, safety entries). It **lists every safety-net entry and every
      low-h spell** (h under `min(90, Φ − t)`, outside the minute after a start or seek and the film's last 45 s), each
      with what the chart logged at the last step before it: `keepS`, `under45AtS`, `slackS` and the rung or pair, and
      for an entry its forced or avoidable mark.
    - **The health record**: counters `safetyDrops` and `forcedSafety`; an eighth figure per minute row, the minute's
      last r*. `HealthRules` accepts five, seven or eight figures; `foundation-plan.md` says so.

## The seam and the flip

An internal engine option, `levelRule: 'caps' | 'gear'`, **default `'caps'`** until G4c; no caller, setting, URL or
stored value can set it (owner: decided). The proof runs on a branch whose only change is the default. G4c was to flip it
after the proof and the owner's yes (not made: parked, see "Status"), and adds the older plans' "replaced by" lines.

**What is deleted, and when.** The re-bank runs only under `'caps'`, and there it reads nearly every part of today's
rules: the floor-hold tiers (`tierEngaged`, `hlsjsEngine.js:358, 449-456, 507`), the curve (`curveSafe` through
`rungSafe`), the link window, `writeFloor` and `minAutoBitrate`, the step-down time, the headroom samples, and the cap
that the step gate, the champagne ceiling and the curve's ceiling set (its `applied`). Deleting any of them breaks the
re-bank the owner keeps, and the bank-on parts of `'caps'` cannot go without changing `'caps'` itself. **So this plan
deletes nothing.** After G4c, `'caps'` is reachable only from tests; it, the seam and today's rules are deleted by the
gear-aware re-bank plan, once its re-bank replaces the old one.

## Pull requests (aimed at 1,200 changed lines, code × 3.5–4)

Order: G1a → G1b; G2a1 → G2a2 → G2b; G3 after G2a1 (it tests on the real simulator); G4a1 after G1a, G2a2 and G3;
G4a2; G4b after G1b, G2b and G4a2; G5a, G5b, G5c; the proof; G4c (not made: parked, see "Status").

1. **G1a, the estimate** (`linkSupply.js`; hls.js loader attempts; in-flight read). ~170: **595–680**. Tests: γ 3.6
   not 9.3; means with zeros; idle not evidence; a timeout split; an abandon recorded; seek-abort, held answer,
   `Retry-After` 503 and stretch overlap (60 s vs 61 s) not evidence; in-flight at 4.0 s not 3.9; Mid in a 180 s fall;
   Now's 60 s; slump thresholds both ways, 100 → 20 Mbit/s not a slump; γ = 0 with no bytes; remainder at 20, 150,
   400 s; its end; usable at 20 s; a new network keeping K.
2. **G1b, the front's attempts** (`bankFront.js`): one report per attempt with its cause (completed, timeout, failure,
   cancelled for a position change, `Retry-After`, plain-503 pause), out-of-order fetches included, an in-flight
   reading, and `Retry-After` and pauses kept out of the gear's wait. The link window's own `w` is unchanged for
   `'caps'`. ~120: **420–480**. Tests: each cause; an out-of-order fetch reported; a cancelled attempt reported; the
   window unchanged.
3. **G2a1, the simulation** (`gear.js`: `supplyAhead`, p by fragment, a rung's feasibility, keeps, λ, the film's
   end, D with L). ~150: **525–600**. Tests: the worked example's single rungs; the closed forms; **every worked case of
   decision 4** (h 48 passing and h 46 failing at the top rung; the h 300 slump giving 480p; the h 100 slump giving the
   lowest rung; the train stretch giving 240p; Φ 120 passing at γ 1.0 and failing at 0.6); **15 min before the end,
   h 480, γ(480p) 1.2: 480p to the end, E 0, nothing planned past the end**; a stretch after the end ignored; **h 190,
   K 180, a stretch 10 minutes ahead after which M is 30, γ(480p) 0.5 for the first 60 s: 480p falls to about 160 and
   fails; the keep before the stretch is K (180: M less one fragment on the estimate, about 185 with 4 s fragments, is above it), not 30**; **a pair's cap, E and
   candidacy from the smaller depth**; **a late turn-on: hls.js's depth until L, the front need after**.
4. **G2a2, the search** (`gear.js`: pairs, floor test, train cap, depth cut, the band). ~120: **420–480**. Tests: r*
   2,093 and f 0.54; monotone in f; **the floor test keeping K: 360p failing where it would pass at 90 s, and the lower rung's
   least share keeping K; the floor chain on the 240p- and 352p-floored ladders; the two-floor ladder (the 240p/352p mix, 352p alone, 240p alone) is a generalisation test**; **down the moment a alone is infeasible; r* at 1.04 r(b) staying, at 1.06 r(b) moving
   up**; the train cap from a list (sticky) and from `onTrain` (not sticky); K' never under 90.
5. **G2b, R, needed, the pinch** (`gear.js`). ~70: **245–280**. Tests: R by hand; needed at the far end of the view;
   hysteresis at 480/420 and at 240/180 after a cut; the front need; the pinch.
6. **G3, the mix** (`gearMix.js`, on G2a1's simulator). ~110: **385–440**. Tests: realised share within 5% of f at
   0.1, 0.42, 0.8; the train case's drawdown: from h 300 at the balance share, one b-run takes h to 247 and the a-run returns it to 300 (open loop); settling is G4a1's test, with f from the search each step; the b-run exactly `MIN_RUN_S`; the a-run length
   and one fragment before; a fall to a fifth cutting a b-run at the next fragment; the lower rung of a floor pair left
   when its upper rung passes the floor test (360p, or 352p after the chain steps down); pair changes.
7. **G4a1, the gear in the engine, bank off** (`hlsjsEngine.js`, `useStream.js`; built as two PRs: G4a1-i, the driver
   and the memory, `gearDriver.js` and `gearMemory.js`, nothing wired; G4a1-ii, the wiring). `levelRule` is a new
   `startHlsJs` option (default `'caps'`), added by G4a1-ii: the engine had no such switch before. The level and cap writes, the
   step, `fetched`, the marks, the first 20 s, `onTrain`, the depth watch and write-back, the playback-scoped memory.
   ~180: **630–720**. Tests: each write moment, never in `LEVEL_SWITCHING`; mechanism D (back to 480p at the next
   feasible run); a bounce leaving `fetched` alone; the write-back at 600 s not 599, also after a tracker cut; **the
   estimate, K and the train flag surviving an engine rebuild**; the train case settling, from h 480 and from h 200, f from the search each step, never under K (measured: the band
   is about 255–316 s, E less one b-run's drawdown give or take; the tests assert 245–320 s after 2,800 s of film, and
   h at or above K (180) throughout); `'caps'` as today; a pinned quality untouched.
   Mechanisms A and B are proved in the pane, not here (`fakeHls` has no ABR). The reserve recovers from a disturbance
   on a timescale of about 15 minutes (about T = 900 s): the closed-loop tests run 3,200 s to settle.
8. **G4a2, the safety net, bank off.** ~100: **350–400**. Tests: each branch, the train cap in the first, Now's
   branches only with the estimate unusable; entry at 45 s and exit at 60 s; the abandon's calls and the attempt in the
   estimate; **its target the highest rung with a held playlist, and only the level written when none is held**; the
   remaining-time boundary at h − 20 s; no bytes just before and just after Ŵ_now; **h 300 with no bytes past Ŵ_now:
   no abandon**; **Ŵ_now 12.5, B̂_now 0, age 6, h 300: no abandon**; **a new network generation, no bytes, age 6,
   h 300: no abandon, with the previous generation's B̂ and with none; the same at h 25 with the previous generation's
   B̂: abandoned** (Now holds nothing but the attempt judged, so Ŵ_now is 10; a 4 s 480p fragment at a previous B̂ of
   300 kbit/s: 4 + 16.3 = 20.3 s, over h − 20 = 5 and over a fresh 240p fetch's 10 + 4.3 = 14.3; at 3,000 kbit/s the
   5.6 s would not pay against the fresh fetch's 10.4 s, so the pays-rule below keeps it); 3.9 s age; **the
   abandon pays only when the remaining time exceeds a fresh fetch at the target (both sides), and never for a
   fragment with all its bytes**; **with no playlist held, the attempt is marked so hls.js's own abort is recorded as
   abandoned**; **an entry soon after a network change is counted and judged on the last plan that stood**; **the net
   is left at 60 s though no plan is feasible, a later dip counted again, and kept when the search found no rung**; **the
   crossing is the lowest rung's, in a 240p + 480p ladder where the plan plays 480p (6 s fragments, link 3,000 kbit/s
   with a 2 s wait, a dead stretch from 57 s: 491 by hand, slackS = w(480p), an entry at the crossing less w + 1 forced
   and less w − 1 avoidable)**; the safety rung outside the net; **an entry in the middle
   of a dead stretch, before the landing that sets M, marked forced because the last plan's `under45AtS` came first (the
   train case: about t 245 against M's about 260 + w); an entry after a plan whose `under45AtS` was null or more than
   `slackS` later marked avoidable**; **a higher rung that only just passes a dead stretch (its start `w_low` under the
   lowest rung's path) entering 1 s before `under45AtS`: forced**; **`forcedEntry` boundary cases with given numbers**
   (a ladder with lower rungs never plans 480p alone at γ 0.5, so these are not driver cases): slackS 8 (a steady
   decline, w_c 8) an entry 4 s before `under45AtS` forced and 10 s before avoidable; slackS 5 (Now worse than the
   estimate: estimated w_480 5, on Now the lowest rung's fragment takes 6 s and 480p's 11 s, so 480p's real path can
   cross 45 up to 5 s before the lowest rung's while meeting every keep) 4 s before forced (4 ≤ 5), 6 s before
   avoidable; not counted after a start or seek, nor in the last 45 s. What hls.js then does (the re-asked level, no
   retry delay) is the pane's to prove.
9. **G4b, the bank on the gear** (`hlsjsEngine.js`, `bankRequests.js` `restartAt`). ~180: **630–720**. If it nears
   1,500, the bank-on abandon moves to its own PR. Tests: **with the lowest rung's growth 0, the front's rung equals
   the gear's rung** (mechanism C); filled to R at r*; **no gear write of the level or cap while on, and no `bank-rung`
   503**; the release writing the gear's level; **the abandon while hls.js waits on `sn`: one server request at the
   safety rung, and the abort and event before it lands**; **while hls.js is answered from held film: the front
   restarted, hls.js's load untouched**; **while hls.js waits on a boundary copy: no restart until it is answered**;
   **no playlist held at or below the safety rung: no abandon, no restart, the front's rung set for its next fetch, and
   no timeout handed to hls.js**; `restartAt` during a boundary gap: the gap ended, the own rung set, one `front.start`.
   hls.js's side (`sn` at the safety level, no 503, no retry delay) is the pane's to prove.
10. **G5a, the record's server side** (`HealthRules`, the DTO and its tests, `foundation-plan.md`): the eighth figure,
    `safetyDrops` and `forcedSafety`, both nullable. ~75: **265–300**.
11. **G5b, the chart and the record's client side** (`curveStep.js`, the engine's step, `health.js`,
    `useHealthReport.js`, `analyse.mjs`). ~120: **420–480**. Tests include the listing: a made-up run with one
    safety-net entry and one low-h spell, each listed with the last step's `keepS`, `under45AtS`, `slackS` and rung or
    pair; a spell in the film's last 45 s or the minute after a seek not listed. A minute with no r* is sent as
    seven figures, never with a 0 in the eighth place (the server accepts a 0, so the test is on `health.js`).
12. **G5c, the offline gear and a jittery trace** (`scripts/replay/gear-offline.mjs`; `drive.mjs` accepting
    `--trace jitter:<whole kbit/s>:<spread>`; `trace.mjs` building it). The rig's link is one figure a minute
    (`link.mjs`), so the jitter is **one draw a minute**, evenly from `kbps × (1 − spread)` to `kbps × (1 + spread)`,
    from a fixed seed constant (`JITTER_SEED`) in `trace.mjs`. The offline gear is refused inside a checkout. ~170
    with the rig-clock stamp below: **600–680** (the stamp is the split candidate if it nears the limit). Tests: the same seed gives the same sequence; every rate in range; one figure per minute; a bad
    `--trace` refused; the offline gear's per-minute output on a made-up `segments.json`. **Also the chart's rig-clock
    stamp** (for the re-bank's gate G0, `gear-rebank-plan.md`): `collectCurve` (`scripts/replay/curve.mjs:31-39`)
    adds `rigMs`, from `standIn.clockMs()` passed in at `drive.mjs:804`, to each step it writes to `curve.jsonl`, so
    steps join `requests.json`'s `ms` (`standin.mjs:142, 229`); the step's own `atMs` is `performance.now()` shifted
    by `curveOffsetMs` (`useStream.js:326-328, 370`) and cannot. `parseStep` (`curveStep.js:24-43`) keeps only the
    step's own fields, so `rigMs` is attached after the parse and kept by `parseCall` and `readSteps`. Tests: a step's
    `rigMs` is the stand-in's clock at the binding call, and it survives the parse, the write and the read back.
13. **G4c, the flip** and the "replaced by" lines. **100–200**, after the proof and the owner's yes. Not made: parked (see "Status").

**Adversarial review against hls.js 1.7.4** (G4a1, G4a2, G4b; the reviewer gets `node_modules/hls.js/src`): the level
written between fragments, mid-fragment with a held playlist, and to an unvisited one; no ABR under a manual level;
the bounce walk and its abort of the retry in flight; the abandon's abort and event (IDLE, no retry, fragment tracker);
the depth written back while running; `recoverMediaError`, a cut-back and a seek at a manual level; the release.

**The pane check** (real hls.js against a public test stream, gear on, bank off and on), the proof of A and B:
throttled to 400 kbit/s for 60 s and one timed-out fragment, deep buffer: the gear's level stays; **the link cut for
180 s at 480p** (longer than the lowest rung's eight retries and their backoff): **the net goes to the lowest rung and
today's reconnect follows**; mid-fragment writes; **the level written with no held playlist: the playlist loads and its
arrival aborts the fragment in flight**; the abandon with 40 s in hand, bank off and on: hls.js's next
request at the safety level, no retry delay, and with the bank on one server request and no `bank-rung` answer; a
bounce with the rung below penalised; **a bounce to a level whose playlist is not loaded aborts the gear's fragment in
flight, and the retry loads at the gear's rung at the next idle tick**; a release; a seek; eight fragment errors.

## The proof

**Step 0.** For each drop of the latest logged journey, the baseline replay's `bankState` says whether the bank was
on, and its chart and the train viewer's `segments.json` (if it ran) name the mechanism. A drop the
one-figure-a-minute rig cannot reproduce is judged by G5c on its real fragments and by the pane; the owner is told which
is judged how.

**Records** stay outside the checkout under `~/train-feed-logger/`, as before (record, map, positions, segments);
never in the repository, a PR or an issue.

**Runs** (owner: decided: the three logged journeys, plus a home and a hotel replay), on `main` after G5c
(`'caps'`) and on the flip branch, same options. **Precondition:** `curve.jsonl` carries `rigMs` (G5c). If G5c
shipped without it, the fallback is an offset fit: the shift that best matches the chart's `filmAheadS` against
`samples.json`'s film ahead on the rig's clock, fitted per run and reported with its residual.
- each of the three logged journeys: `drive.mjs --record … --ladder current --trace sampled --encoder 19
  --encoder-start-ms 2000 --session-expiry 10 --away --positions … --map … --out-dir …`;
- **home**: `--trace flat:40000`, 30 minutes, no `--away`;
- **hotel**: `--trace jitter:3000:0.5`, 30 minutes, `--away`, no map: each minute a rate drawn evenly from 1,500 to
  4,500 kbit/s from G5c's fixed seed, so both builds meet the same link.

**Acceptance:**
- **zero stalls in every gear run. Any stall blocks the flip**, whatever the other lines say;
- on the journeys: less 240p (fetched and on screen) and fewer switches than the baseline; the four drops gone by
  their mechanism;
- at home and in the hotel: the top rung's share at or above the baseline's, switches at or below.

**Explained, not gated automatically:** every safety-net entry and every low-h spell that analyse.mjs lists. Exact
automatic classification of them kept misfiring at its edges, so before the flip the planner checks each one against
the chart (`safetyDrops` counts them; the forced or avoidable mark is a guide). Those the plan's own rules predicted
are explained in the proof note and do not block. **Any entry or spell the rules did not predict blocks the flip
outright: the owner gets the charts, and G4c waits until a fix is made and the proof is rerun.**

**Reported, not gating:** 480p-and-above share, bytes, the bank's on-time, the film in hand at each stretch's start,
the steady h (expected about 250–300 s at a mix on the train), the pinch, and the 240p film left on screen that a
re-bank would have replaced, for the gear-aware re-bank plan. If any line fails, the owner gets the charts and G4c
waits.

## Risks

- **A smaller steady reserve** (owner: accepted). At a mix on the train the gear settles at about 250–300 s in hand,
  against about 480 s today. An unseen dead spell longer than that stalls; the estimate is a cautious mean, not a
  bound. Any stall in the proof's replays blocks the flip.
- **The place answer now changes quality**, per operator.
- **An unrecognised train** is a hotel link, 720p possible; K still grows with its slumps.
- **No re-bank under the gear**: the gear-aware re-bank plan is parked with it (see "Status"); a 240p patch stays
  until it plays. The proof measures how much.
- **Today's rules stay in the code** after the flip, reachable only from tests, until the gear-aware re-bank plan
  deletes them.
- **Writing the depth back** may meet the same cut again; 600 s bounds how often.
- **Judgement, not measurement:** W × 1.25, B × 0.8, Now's 60 s, `MIN_RUN_S` 240, K's 1.5 × and 90–240 (180 on the
  train), E's 300, `SAFETY_S` 45 and the net's 60 s exit, the 600 s write-back. The chart shows each; the proof may
  move them.
- **Replays are real time and one figure a minute**; step 0, G5c and the pane cover the rest.

## Not in this plan

- **The gear-aware re-bank plan**, parked with the gear (see "Status"): a re-bank that runs under the gear, and the deletion of
  `'caps'`, the seam, the step gate, the floor hold, the champagne ceiling but `champagneBase`, the curve's leftovers
  and the old re-bank once the new one replaces it.
- The speed map (stage 2): a learned per-position speed shape feeding `supplyAhead`, and the Admin route speed chart.
- Lifting the train cap above 480p.
- The floor rung's resolution and encoder settings (the floor-rung trial, under way separately).
- Any profile, mode or setting for the viewer; any server change beyond `HealthRules` and its DTO.

## Decided by the owner

- **The objective order**: never stall; quality, with 240p far worse; least 240p; few switches.
- **480p and below on the train**; 720p and above for home and hotel links.
- **The floor test keeps K**, like any rung; 240p takes only the rest.
- **The steady reserve** of about 250–300 s at a mix on the train is accepted; any stall in the proof blocks the flip.
- **The re-bank** is kept and does not run under the gear; the gear-aware re-bank plan is parked with the gear (see "Status").
- **Caution**: the mean with zeros, wait × 1.25, rate × 0.8, Now standing for the next minute when lower.
- **The seam and the flip**: today's rules stay the default until a one-line flip after the proof.
- **The proof**: the three logged journeys, plus the home and hotel replays.
- **The floor-rung trial** runs now, separately.

**For information:** the place answer `train` caps quality at 480p while it stands, and it is remembered per network
operator in each browser.
