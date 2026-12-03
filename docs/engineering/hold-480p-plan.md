# Hold 480p while the bank is deep — plan

Owner, 2026-12-03: "360 is acceptable but not optimal", then "Y" to planning a 480p hold in place of the patch
re-bank (`patch-rebank-plan.md`, parked, never merged). One PR, under 1,500 lines. It extends #302's floor hold
(`floor-hold-by-time-plan.md`), whose "Not in this change" named "a 480p floor".

## Why

On the train, once the bank is full (480 s), hls.js fetches at playing speed. At every dip it steps down, and the
240p or 360p it fetches then plays about eight minutes later, often on a good link (23 Nov replay of v0.12.1:
1,045 s of 360p and 440 s of 240p on screen with the link at 2 Mbit/s or more). The re-bank cannot replace that
film: it needs one rung all the way past + 300 s, and by the time the link has been good for two minutes the patch
is inside + 300 s (`patch-rebank-plan.md`, diagnosis; about two extra chances a journey even after a fix).

With eight minutes in hand a one-minute dip is no threat: fetching 480p at 600 kbit/s for a minute costs about 30 s
of bank. #302 already holds hls.js at 360p or above by that arithmetic. Holding 480p the same way stops the low film
being fetched at all, and fetches nothing twice.

## Estimate (a model, not a replay)

A five-second model of the bank over each record's sampled trace: film added at the trace's rate divided by the
rung's delivered bitrate (average × 1.08, the stand-in's padding), played in order, capped at 480 s. Without a hold
the rung is the highest whose rate is under 0.8 of the link; a held tier stops a step down from the rung last
fetched, by #302's rule read at that tier's peak (arm and release on the five-second trace rate).

The baseline is the model with the 360p hold alone, which is what v0.12.1 runs (#302 is in v0.11.0 onward). It fits
the v0.12.1 replays on 480p only (23 Nov 6,196 s against the replay's 5,980; 26 Nov 975 against 917) and
understates the low rungs (240p 196 s against 528 and 536 against 840; 26 Nov 360p 409 against 156), so only its
480p figures are used. With the 360p and 480p tiers:

- 23 Nov (136 min): 480p 6,196 → 7,720 s (76% → 95%); no stall in the model; lowest bank after the start 363 s
  (402 s without the 480p tier).
- 26 Nov (32 min): 480p 975 → 1,287 s; lowest bank 49 s either way (the longest bad stretch).

The model is optimistic: it ignores the step gate's climb of one level a minute after each step down, it releases on
the trace's five-second rate where the engine reads the lowest of the last three fragment rates (timed from
`loading.start`) and the in-flight rate, and it knows nothing of the curve's ceiling. It cannot see a stall's real
mechanism (a stuck fragment, a timeout, retries): its "no stall" is no evidence. Only the proof replays are.

## The change

**Two tiers, one rule.** `floorHold.js` is unchanged: the engine keeps two holds made by `createFloorHold()`, one
read at the 360p level's peak (as now) and one at the 480p level's peak, each with its own arm and release
(hysteresis per tier), fed the same `aheadS`, `armKbps` and `releaseKbps` (the samples, timed from `loading.start`,
and the in-flight rate: unchanged).

- **The 480p level:** in a ladder that has a held 360p level (`holdLevel`, a 240p bottom), the level whose rung is
  `480p` (`rungForLevel`), if it is above `holdLevel`; else no 480p tier. Not `champagneBase`, which is the top
  level at or below 480 lines and could be 360p on a short ladder.
- **Engaged** (each tier, as #302's `engaged` today): armed, not `troubled`, `applied` (the cap) at or above the
  tier's level, and `fetched` at or above it. A raised floor does not make hls.js step up (`stuck-rung-plan.md`), so
  the 480p tier only stops a step *down* from 480p; it never pulls hls.js up.
- **The floor:** `holdFloor` = the 480p level's bitrate when the 480p tier is engaged, else the 360p level's when
  that tier is engaged, else 0. `minAutoBitrate = max(holdFloor, rebankFloor)` as now (`writeFloor`).
- **A re-bank needs, and keeps, the tier of its own level engaged** (today: undone when the 360p hold stops being
  engaged, `wasEngaged && !engaged`). "Engaged" for this purpose is armed, `applied` at or above the level and
  `fetched` at or above it (`troubled` already undoes on its own). On every evaluation a re-bank under way to the
  480p level is undone when the 480p tier is not engaged, and one to the 360p level when the 360p tier is not. So a
  360p re-bank is not undone when only the 480p tier lets go, it is still undone when hls.js is forced below 360p
  (fetched or the cap at 240p), and a 480p re-bank is undone as soon as the bank cannot carry 480p by the 480p
  tier's own arithmetic, whether or not that tier's floor was the one written. **New start condition:**
  `rebankDecision` also takes whether the target level's tier is engaged, and returns null when it is not. The
  re-bank's headroom (first-byte rates, retried fragments left out) can pass while the tier's samples (timed from
  `loading.start`, retries counted) have not armed it; without this the flush would run and be undone on the next
  evaluation. A re-bank's floor at 480p and the hold's at 480p coexist (`max`).
  **A target level with no tier** (a copy ladder whose 362–480-line original is `champagneBase`, so it has no 480p
  rung, or any ladder with no 240p bottom, which has no tiers) **keeps today's behaviour**: no tier start condition,
  and it is undone as today, when the 360p tier stops being engaged if the ladder has one.
- **Reset:** trouble and a new network reset both tiers (today `hold.reset()`). **New:** when the look-ahead bank
  turns on (`bankOn`) both tiers are reset **and the hold's samples are emptied** (`samples = []`, as the trouble
  path does; `samples` feeds only the hold). While the bank is on, `reevaluateHold` returns and fragments the bank
  answered are not samples, so the tiers would otherwise arm again in `bankRelease`'s first `applyCap` on the rates
  from before the bad stretch; emptied, they arm again only on new fragments.

**Why the 480p tier is as safe as the 360p one.** A fragment that starts loading at or below hls.js's
`minAutoLevel` is never emergency-abandoned for its whole load, even if the floor falls meanwhile: the abandon timer
is cleared on its first tick (`abr-controller.ts:264-273`) and started again only on the next FRAG_LOADING
(`:155-166`). With a 480p floor a slow 720p fragment cannot be switched down to 480p either (`:360-380`). So the
worst one fragment costs is its full load, up to `maxLoadTimeMs` (120 s), and the hold must let go with more than
that in hand: `RELEASE_MIN_AHEAD_S` 180 holds for both tiers and leaves 60 s at 480p, as at 360p (an emergency
abort fires only when a fragment would outlast the buffer, which 180 s in hand rules out). The time-based release reads the
480p tier at 480p's peak (1,328 kbit/s), so it lets go sooner than the 360p tier on the same link: at 480 s in hand
a link of 600 kbit/s lasts 876 s at 480p (held), 300 kbit/s lasts 620 s (held), and at 400 s in hand and 300 kbit/s,
517 s (released to the 360p tier, which reads 816k: 632 s, held). A trickling 480p fragment lowers the floor for the *next*
fragment once the in-flight check sees it (4 s after its first byte, which itself may take up to 10 s); the fragment
itself loads on, within the 120 s above. When the 480p tier lets go, the 360p tier (already armed on the same
samples) holds 360p: the fall is one rung, then the 360p tier's own lines.

**The curve and the bank.** The curve's ceiling is part of `applied`; when it falls below 480p in a known bad
stretch the 480p tier is no longer engaged and the floor falls to the 360p tier or 0. The look-ahead bank is unchanged
except that turning it on resets both tiers (above). `setCurveCeiling` lowers `autoLevelCapping` and the floor in the
same synchronous `applyCap` → `reevaluateHold` call.

## Files

- `frontend/src/player/hlsjsEngine.js`: the 480p level from MANIFEST_PARSED, a second `createFloorHold()`, the tier
  choice in `reevaluateHold`, both reset where `hold.reset()` is called and in `bankOn` (with the samples emptied),
  the re-bank undo by tier. `rebank.js`: the tier-engaged start condition, with its test in `rebank.test.js`.
  Frontend only: no health counter, no backend change.
- `floorHold.js`: no change (its comment names 360p; it becomes "the held level").
- Tests and a `changelog.d/` entry. `docs/engineering/floor-hold-by-time-plan.md`: one line pointing here.

## Tests (hlsjsEngine.test.js, the hold's describe; each with the value that just fails beside the one that passes)

- the 480p tier engages on a 240p-bottom ladder once the bank is deep, the samples fast and `fetched` 480p:
  `minAutoBitrate` is 480p's bitrate; with `fetched` 360p it is 360p's (the 480p tier does not engage), and with
  `applied` below 480p (the curve or the gate) also 360p's;
- arm at 480p's peak: a rate and `aheadS` that arm the 360p tier but not the 480p one (floor 360p's), and the
  480p tier's `ARM_MIN_AHEAD_S` at 240 against 239;
- `fetched` at 720p (above 480p) engages the 480p tier;
- release at 480p's peak: a release rate that gives `lastsS` just under 600 at 480p's peak and just over 600 at
  360p's peak leaves the floor at 360p, not 0; 180 s in hand keeps both tiers, 179 s drops both;
- hysteresis per tier: the 480p tier stays engaged in its 600–900 s band; once released it re-arms only at 900 s at
  480p's peak, while the 360p tier holds;
- the in-flight release read at 480p's peak;
- re-bank by tier: a 480p re-bank is undone when the 480p tier is not engaged (not armed, or `fetched` or `applied`
  below 480p) and kept while it is; a 360p re-bank is kept when only the 480p tier lets go, undone when the 360p
  tier does, and undone when `fetched` falls to 240p with the 360p tier still armed; a fall from 480p to 0 undoes
  either;
- a copy ladder with a 400-line original above 360p and 240p: a 360p → original re-bank starts with no tier
  condition and is undone when the 360p tier stops being engaged; a ladder with no 240p bottom re-banks as today;
- `rebankDecision` with headroom passing and the target tier not engaged: null, and no flush (the engine test
  asserts no BUFFER_FLUSHING); the same with the tier engaged starts;
- `setCurveCeiling` below 480p while the 480p floor is on writes 360p's bitrate in the same call;
- trouble, a new network generation and `bankOn` reset both tiers; `bankOn` empties the samples; after a bank
  episode neither tier engages in `bankRelease`'s first evaluation, and both can arm again on new fragments;
- a ladder with no 480p rung (240p, 360p, 720p) and one whose 480p sits below 360p by index never get a 480p tier;
- a ladder with no 240p bottom holds nothing (as now);
- the look-ahead bank on: no floor written by the hold (as now);
- the existing 360p tests unchanged in meaning (updated only where the floor's value is asserted).

The test-class check and the mutation run cover `reevaluateHold`'s new branches.

## Proof before release

The replays of 26 Nov (66, 32 min) and 23 Nov (1, 136 min), and of Monday 7 Dec's record (recorded, not watched),
on the build and on v0.12.1:

- **no more stalls** than v0.12.1 on each record (all its runs so far: none);
- **more 480p and less 360p and 240p** on 23 Nov and Monday, with the lowest bank reported beside each (the
  replay report's existing lines; no new counter).

If Monday's record shows a stall, or less 480p, the PR stays merged but unreleased and the owner decides.

## Not in this change

Holding above 480p (the bank cannot stay at 480 s there: hls.js's own target is about 256 s at 720p). The patch
re-bank. Raising the 100 MB budget.
