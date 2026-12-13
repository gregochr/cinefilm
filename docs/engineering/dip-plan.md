# Dips: keep the picture through a short dip, climb back fast, and small fixes from the same journey

Owner request (after the fourth train journey): "plan it", for the drops seen on the train, plus the small player
and Admin fixes noticed on the same evening.

- **Ladder of the film watched:** 480p (its top, about 1,000 kbit/s), 360p (600k), the 352p floor (250k).
- **Rules in force:** gear parked; caps live.
- **Code references** are to `main` at 75109454.

## What the record shows

Two playbacks of one viewing; a reload split it. The minute rows give the median fragment kbit/s, the seconds
ahead and the rung fetched.

- **Stalls:** none worth the name during the film (8 ms, and 0.4 s at the reload's start). The record also holds 19 s
  of stalls, but they happened after the film, when playback started again from 0 on a weak link.
- **The fault is the picture:** 352p was on screen for about 26 of 91 minutes, and 360p for under 5.
- **First playback:**
  - Minute 37: 2,223 kbit/s, 461 s ahead, fetching 480p.
  - Minute 38: 917 kbit/s (59 by minute 41), 450 s ahead. The fetch went **480p → 352p in one step**.
  - Minutes 42–45: the link was back at 2.1–2.3 Mbit/s, and the fetch **stayed at 352p for four minutes**.
  - Minute 46: back to 480p, **with no minute at 360p**.
  - The 352p fragments reached the screen from minute 45, about 8 minutes after the dip: the buffer holds up to
    480 s (`MAX_BUFFER_AHEAD_S`, hlsjsEngine.js:120).
  - No low stretch was fetched again (`rebanksStarted` 0).
- **Second playback:** the same pattern.
  - Minute 11: 614 kbit/s and 428 s ahead; the fetch went 480p → 352p.
  - Minute 16: straight back to 480p.
- **The look-ahead was on** for both playbacks: the journey's known stretches were loaded, and the bank changed rung.

## Why (traced in the code; which path fired is inferred)

A minute row keeps the last rung fetched in that minute (health.js:138-141). Every route back up through the step
gate must fetch 360p for 60 s:

- the gate's tick needs `fetched >= gateCap` (engine 964), and `HEALTHY_MS` is 60000 (stepGate.js:4, 35);
- a curve lift with the bank off restarts the gate one level above the fetch, `gate.start(Math.min(gateCap,
  fetched + 1))` (engine 617-618; train-lookahead-plan.md decision 10);
- the bank's release restarts it at the bank's last level (engine 1697-1714).

Each of these would leave a minute row at 360p. **Neither playback has one.** The only way straight from 352p to
480p is the bank's front, while the bank is on: `steerFront` takes the curve's ceiling, clamped to the banked rungs,
and the fetch follows it on a manual level (engine 655-660, 1419-1446).

So the inference is that **the bank was on from the dip to the return**, with its front following the curve's
ceiling:

- **The fall.**
  - `chooseCurve` takes the highest rung that is safe against R, the required-film curve. R is built with the lowest
    rung's growth on the link window, the last 60 s of fetching (`WINDOW_S`, linkWindow.js:9). When no rung is
    safe, it answers the lowest (bufferCurve.js:209-221).
  - In a dip the window holds little or no growth. R then stacks the needs of every stretch ahead with no refill
    between them. It rises past what any rung can hold, so 480p and 360p are both unsafe: **straight to 352p**.
  - `steerFront` applies a fall at once (engine 1435-1447).
- **The four-minute wait.**
  - While the bank is on, a window with nothing usable in it is replaced by `lastLink`, the last usable measure (engine
    1333-1337). A window goes stale after 120 s with no fetch (`STALE_S`, linkWindow.js:52).
  - With a full buffer and a held front, fetches are few, so the dip's measure can stand for minutes. R then stays
    high until fresh fetches refill the window.
  - The other limits cost less: the 30 s `MARGIN_S` a rise needs (bufferCurve.js:216), and the front's
    once-a-minute rise (engine 1441-1443).
- **Ruled out.**
  - **The floor hold (floorHold.js:48-52).** Released alone, its 480p tier would leave `minAutoBitrate` at 360p, so 352p
    could not be fetched. Releasing both tiers needs a far slower reading, fragment trouble, or under 180 s ahead.
    `bankOn` resets both tiers anyway (engine 1682).
  - **hls.js's own choice.** Once the floor is 0 it could land on 352p, but its way back is the gate's, through 360p.
  - **Fragment trouble.** It caps only at the level being fetched (engine 987-1003).
- **No re-bank.** Each blocker is listed in Phase 3. The decisive one is the 10-minute cool-down that every stall,
  seek, restart, trouble or new network starts (`undoRebank` sets `lastUndoAt` always, engine 397-404;
  `REBANK_COOLDOWN_MS` 600000, rebank.js:23).
- **The end of the film is not special** (buffered.js:7-21, floorHold, rebank): the film ahead shrinks to the end,
  and the rules read that as danger.

**The flaw in one line:** a short window of a dip, sometimes frozen while the bank holds, is taken as the link for
every refill between all the stretches ahead, and the answer to "nothing is safe" is the floor. This is the same
mistake that sank the gear: a short window projected over a long horizon (gearing-plan.md "Status").

## The plan

### Phase 0: confirm the path (no code)

1. The owner saves the journey's ride folder (record, map without this journey, positions), as for the earlier
   proofs.
2. Replay minutes 30–60 of the first playback in the home replay rig (home-replay.md). The rig's `onCurve` chart
   shows the ceiling and the bank state every 5 s.
3. **Bar:** through the dip and the wait, the chart shows the ceiling at 352p and the bank state `on`, and then a
   direct rise to 480p. If it shows anything else, this plan is revised before any build.

The rig runs in real time, about 35 min of the Mac. No build runs beside it.

**Outcome (run on the evening of the journey, minutes 30–58, look-ahead on):** the curve is confirmed as the
cause, though the bank was in a different state from the one the bar expected.

- **What the replay asked for over the network** (the rig's `asked(net)` column) **followed the curve's ceiling
  step for step**, with no stall:
  - 480p through minute 38;
  - 360p and 352p at minutes 39–40;
  - 352p at minutes 41–43;
  - 480p at minutes 44–47;
  - 352p at minutes 48–56;
  - 480p from minute 57.
- **The rig's `fetched` column lags `asked(net)`.** It shows the record's own last-fetched rung. While the bank is
  on, that is the rung of the bank's fragments hls.js loads, so it trails what the network was asked for by up to
  the bank's depth.
- **Matched against the record:**
  - The screen showed 352p from minute 46; the record showed it from minute 45.
  - The record keeps only the lagging fetched rung, never what was asked over the network. So its fall "in one
    step" and its return at minute 46 cannot be compared like for like with the replay's `asked(net)`. Its own
    "no minute at 360p" (see "Why") may be the same lag. Phase 1's fields close this gap for later journeys.
- **The fall was the curve's ceiling, with the bank armed, not on.**
  - At minutes 38–42 the short window's growth went down to −0.5.
  - R, the film the curve requires ahead, rose from about 270 s to 1,721–3,943 s, while the film ahead was 423–483 s.
  - The ceiling went to 352p, and through the curve's cap on hls.js (`applyCap`, while the bank is armed) it held
    Auto there.
- **The return at minute 43 came when the bank turned on.**
  - The film ahead then counted the bank: 485–889 s through minute 47.
  - Growth read 0.9–4.9 and R fell to 105–356 s.
  - The ceiling went back to 480p, and the bank's front followed it.
- **Minutes 48–56 are a different case.**
  - The bank was on with 574–863 s ahead, and the link was far weaker than the 352p rung's rate (growth about
    −0.9, measured at 352p).
  - R was about 3,100–3,550 s, the ceiling was 352p, and the bank's front followed it (`steerFront`; with the bank
    on, `applyCap` does not act).
  - 2a's long window will by then hold mostly this weak link, so it is not expected to change the answer here. Nor
    is it clear that 360p would have been right on a link that weak. These minutes are **a case to observe, not a
    bar**: a later phase may compare the film ahead with what the stretches actually need, rather than with R alone.
- **What this changes:** Phase 2a's long figure, for the refill between stretches, is the fix for the armed fall
  of minutes 38–42 whatever the bank's state. The bar's "bank on" was the inference's detail, not the cause. 2a's
  line about a starved window while the bank is on stays, as one case among others.

### Phase 1: say why in the record (frontend and backend)

Each minute row gets the curve's ceiling (a rung code, 0 for none) and the bank state, one of the four the
curve step carries (curveStep.js:11, 29): 0 off, 1 armed, 2 on, 3 turning off. HealthRules refuses a state above 3.

- **Row shape.**
  - Today the backend takes rows of 5, 7 or 8 fields (HealthRules.java:32-37, 143-144). The 8th field, r*, is
    optional (health.js:211-212).
  - A new row has **10 fields**: r* is written as 0 when there is no gear, then the ceiling, then the bank state.
  - In a row of 10, an r* of 0 means none. Today, in a row of 8, a 0 there would be read as a value (health.js:211).
    Every r* reader, playbackChart.js:298-302 among them, treats 0 as none for rows of 10.
  - Rows of 5, 7 and 8 fields still parse.
- **Wiring:** from the existing `onCurve` step in useStream.js (:372-395) only. No change to hlsjsEngine.js, so
  Phase 1 shares no file with Phase 2.
- **Files:**
  - health.js, useStream.js, HealthRules.java, and playbackChart.js where it reads the row codes;
  - the replay rig, which reads records by field position. standin.mjs:685 takes rows of 5, 7 or 8 fields and must
    take 10, or the next journey's record could not be replayed. drive.mjs:360 and analyse.mjs:204, 281 are checked
    for the same.
  - The rig's tests run in the Shell gate, which the frontend gate does not cover.
- **Tests:**
  - the row of 10 and the minute's last ceiling and state;
  - a backend round trip of rows of 5, 7, 8 and 10 fields;
  - a row of 9 or 11 refused.
- **Size:** about 800 lines with the rig; split the rig into its own PR if the brief estimates more.

### Phase 2: the curve keeps the picture through a dip (frontend, the core change)

Two PRs, planned as such.

**2a, a long figure.**

- linkWindow.js gains a second measure of the same model, `{ w, d, rate }` per film second, over the last 600 s of
  fetch wall time (`LONG_WINDOW_S`).
- `requiredCurve` uses the long figure's growth for the gaps between stretches. `projectionSafe` keeps the short
  figure for the next minute (H).
- While the bank is on and the short window is starved or stale, the curve uses the long figure in its place, never
  the dip's frozen `lastLink`.
  - The long measure has its own staleness cut-off of 600 s with no fetch, not the short window's 120 s
    (linkWindow.js:52-53). Otherwise it would go null at exactly the moment it is needed.
  - When both figures are unusable, the last answer stands, as today.
- With no long figure yet (the first minutes), the rules behave as today.
- **Tests:** pure tests of the long measure and of R with two figures. An engine test of a dip with a full buffer: the
  ceiling stays above 352p, and comes back once the window refills.
- **Size:** aim 1,000 lines.

**2b, one rung at a time.**

- A fall of the ceiling lowers it by one rung. A further fall waits `FALL_DWELL_S` (60 s), unless the film ahead is
  under 180 s, when it goes to the lowest rung at once.
- Rises are unchanged: the step gate (decision 10) and the front's once-a-minute rise stay as settled.
- **Tests:** the fall, the dwell, the under-180-s escape, and the bank front following one rung.
- **Size:** aim 600 lines.

**Bar after 2b**, checked with the Phase 0 replay run again and judged on the rig's `asked(net)` column (what was
asked over the network), or, once Phase 1 has landed, on the curve's ceiling and the bank state. Never on the
`fetched` column, which trails while the bank is on:

- minutes 38–46 of the first playback ask for nothing below 360p;
- 480p is asked for again within 2 minutes of the link's return;
- no stall the current rules do not have;
- the replays of the two earlier journeys stall no more than today.

#### Amendment (after the 2a replay)

**Amendment (after the 2a replay).**

**What the 2a replay showed.** Minutes 48-56 were a known stretch, already under the playhead: the first stretch began
at 0 s. The long figure counted the fetches made inside it, and the curve uses that figure for growth in the gaps
between stretches. So for minutes 54-58 it gave a gap growth near or below 0. R rose to 1,676-3,302 s, and the
ceiling stayed at the lowest rung. Meanwhile the short figure was already back at 4.03 by minute 58.

The fix follows from what the long figure is for. It measures the link **between** stretches, so a fetch made in a
known stretch is left out of it.

- `linkWindow` records whether each sample was fetched in a stretch, and `measureLong` skips those samples.
- When too few gap samples are left to measure, the long figure is null. R then uses the short figure, as before 2a.
- The short figure counts every sample, unchanged: the next minute must be judged on what the link really does.
- With no look-ahead (no stretches), every sample counts, as today.

**2b's fall, as built.**

- A fall of the Auto cap lowers it by one rung (a null ceiling is the top, in `curveRungs()` order). A further fall
  waits `FALL_DWELL_S` (60 s) after the last.
- With less than `FALL_ESCAPE_S` (180 s) of film ahead, the fall goes straight to `chooseCurve`'s ceiling. This
  departs from the plan's "the lowest rung": the curve's answer is already the highest safe rung, and going further
  down would discard a safe rung.
- The gear path is untouched. Rises are unchanged.
- The ceiling is a cap. hls.js still picks a lower rung on its own estimate, so the dwell never forces a fetch above
  what the link carries.

**Bar**, from the replay, judged on `asked(net)` or the record's ceiling and bank state:

- 480p is asked again within 2 minutes of the link's return after the long stretch at minutes 48-56;
- the bar after 2b in the plan holds;
- no new stall.

**Revised after the design review (these points override the text above):**

1. **The long figure keeps its own 600 s of gap fetching.**
   - `linkWindow` trims what it stores so that it keeps the last `LONG_WINDOW_S` of gap wall time. The short window's
     entries are kept separately, as today.
   - `measureLong` sums wall time, `w` and `d` over gap samples only.
   - A stretch with 12 minutes of fetching still leaves a usable long figure.
2. **"In a stretch" comes from the known-stretch memory, not from the current list.**
   - Use the memory that `noteKnownStretches` keeps. It holds a begun stretch through a lapse of the list, and it
     includes the `STRETCH_AFTER_S` tail.
3. **The dwell limits only the Auto cap.**
   - It applies to `setCurveCeiling`, while the bank is armed or off.
   - While the bank is on, the front (`steerFront`, `turnOn`) follows the curve's own ceiling, with no dwell. With the
     bank on, the front fetches exactly that rung, so hls.js gives no protection there.
   - `answer.ceiling` stays the curve's own ceiling, so the hysteresis is unchanged. The limited cap is separate state.
4. **A rise resets the dwell.** The first fall after a rise always goes one rung.
5. **The escape**, a fall straight to the curve's ceiling, applies when any of these holds:
   - the film ahead is under `FALL_ESCAPE_S` (180 s);
   - the film ahead is under R now (`answer.curve[0].r`);
   - the first merged stretch starts within `H_S + FALL_DWELL_S`.

   In the first minutes the film ahead is under 180 s, so the dwell never acts. That is accepted and documented.
6. **No previous cap means no limit.**
   - If there is no stored cap (start, after `closeEpisode`, after a re-arm, after a seek), the curve's ceiling applies
     as it is.
   - "No cap" (null, the top) is a real previous value, and is not the same as having no stored cap.

### Phase 3: re-bank after a dip (frontend)

A re-bank today is refused by any of these (rebank.js:67-95). For each, whether it changes:

- **The cool-down.**
  - Changes: it starts only when a re-bank is undone or a stall happens.
  - `undoRebank`'s other callers (seek, restart, new network, destroy, trouble; engine 396-404) call a new
    `clearRebank` that does not touch `lastUndoAt`.
- **Headroom of 3 × the 480p peak.**
  - Changes: 2 × when the long figure (2a) agrees.
- **`curveSafe(T, 300)`.**
  - Unchanged: it gains from 2a's R.
- **The 480p tier must be engaged (`tierEngaged`).**
  - Unchanged.
- **The 2-minute quiet after a step down or trouble.**
  - Unchanged.
- **Suspended while the bank is on.**
  - Unchanged.

**Bar** (judged on `asked(net)`, as above): the replay re-banks the low stretch of minutes 42–45 at 480p, and
stalls no more.

**Size:** about 500 lines.

**As built:**

- **Two ways to end a re-bank.** `undoRebank` (a cause) sets `lastUndoAt`, and only when a re-bank is under way: a
  cause with none running starts no cool-down. `clearRebank` is the same clean-up without it.
  - Cause (`undoRebank`): the bank under 270 s; a lost or failed fragment; the curve's cap falling below the
    re-bank's level; a stall; the floor tier letting go; a restart (a fatal network error or `online`).
  - No cause (`clearRebank`): a seek; a new network; the film bank turning on; destroy.
- **Every attempt is spaced.** `lastRebankAt` is set when a re-bank starts, not only when it is done, so the
  2-minute quiet spaces each attempt and a flush, clear, refill loop cannot run.
- **Headroom of 2 ×** (`REBANK_HEADROOM_LONG`) passes when the long figure's growth at the new level is at least 1
  (`REBANK_LONG_GROWTH`, 2 × real time) and no known stretch, with its tail, is under the playhead (`inStretch`, the
  memory 2b uses). With no long figure, or inside a stretch, the rule is 3 × as before.
- Every other condition is unchanged.

### Phase 4: the end of the film (frontend)

- Film ahead that reaches the film's end counts as unbounded for the hold, the curve and the re-bank.
- With the rest of the film in the buffer, no rule lowers the rung.

**Size:** about 400 lines.

**As built:**

- **The test** (`filmEnd.js` `restBuffered`): the buffered range from the playhead reaches past the middle of the
  playlist's last fragment (`details.fragments.at(-1)`: start plus half its duration). A bare tolerance of the target
  duration was wrong: the last fragment is often shorter than the target, so a film still missing it passed. With no
  fragment list it is never true. The film's length (the media's duration, else the playlist's total) is used only to
  clip stretches.
- **Rules covered** (all in `hlsjsEngine.js`, each reading the film ahead as unbounded, `UNBOUNDED_S`, a finite figure
  because the floor hold counts a non-finite one as 0):
  - the buffer curve's ceiling: the step answers "no stretch" (no ceiling, no bank needed), so a cap it held is lifted;
  - the floor hold's release (`reevaluateHold`) and its arming;
  - the step gate: hls.js switching down no longer calls `gate.switched`, so the cap is not stepped down;
  - the champagne ceiling: `applyCap` reads the unbounded `aheadS`, the ceiling never falls (`max(ceiling, raised)`,
    so trouble, a stale rate or a retry cannot lower it) and the gate is not stepped down; a change of network (in
    `currentSamples`) neither resets the ceiling to the 480p base nor releases the hold tiers; fragment trouble does
    not call `gate.switched(fetched)`;
  - the re-bank: none starts (no flush), and one under way is never undone for a short bank (`rebankStep`'s
    `aheadS`); its curve test reads the clipped stretches.
- **Stretches** (`filmEnd.js` `clipStretches`): `curveStretches()` takes the film's end, remaining film from now, out of
  the list for `chooseCurve`, `rungSafe` and the fall's `stretchInS`: one starting at or after it is dropped, one
  crossing it ends there, its `duration` and `need` losing the cut part. The bank's own list and the gear are unchanged.
- **Not covered, on purpose:** hls.js's own ABR; the restart after a fatal network error (resets the champagne
  ceiling, a recovery, not a rule); the gear (its own driver).

### Phase 5: player fixes (frontend)

1. **A reload resumes.**
   - The "from the beginning" buttons add `start=0` to the address (FilmDetail.jsx:198, ContinueMenu.jsx:161), and the
     player keeps it (Player.jsx:130), so a reload starts the film again.
   - Fix: once playback starts, the address is replaced without `start=0` (history replace, no new entry). A reload
     then resumes from the saved position.
2. **After the credits, fade to the film's page** (owner decision, the day of the journey, chosen over the home screen
   and over the page the player was opened from).
   - When "Keep watching the credits" was chosen and the video fires `ended`, the picture fades out over about 1 s,
     and the player goes to the film's page.
   - Watched is already recorded at the credits marker (handover decision 1), before this.
   - No autoplay, no countdown. Esc during the fade goes at once.
   - The handover's "End of film" gains this line, marked as the owner's decision.

**Size:** about 500 lines.

### Phase 6: Admin playback list (6a backend, 6b frontend)

1. **One row per viewing.**
   - The list uses `ViewingJoiner`, as the chart already does.
   - The position test stays (`MAX_POSITION_DRIFT_MS` 120 s). One exception is added: a part that starts within 60 s
     of the last part's last report joins if its start position is above 0 and inside the last part's span (between
     its start and end positions). That covers a reload followed by a drag back to about the same place, as here.
     The record's second part has a stored `startPositionMs` of 3,053,222: above 0, and inside the first part's span
     of 133 to 3,434,903. It is 381 s before the first part's end, so today's 120 s test refuses it.
   - A start at 0, as in "Start from beginning" after the film ends, still makes a new viewing.
   - The exception feeds the chart too (ViewingJoiner.java:94-104), and its tests say so.
2. **Delete a playback.**
   - Delete removes **one part**, one playback id: a Delete… for each part in the details panel.
   - Route `DELETE /api/admin/playback-health/{playbackId}`.
   - The confirm says it cannot be undone and, when the part is linked to a journey, that the link goes too
     (`journey_playback` cascades, V37__journey_tables.sql:103-107).

**Size:** 6a about 700 lines (joiner exception, list by viewing, delete route, tests); 6b about 700 (rows with parts,
Delete and its confirm, tests).

## Order and overlap

- Phase 0 first.
- Phases 1, 5 and 6 share no file with Phase 2 (Phase 1 is wired in useStream.js only) and may be built beside
  Phases 0 and 2.
- 2b follows 2a. Phases 3 and 4 follow 2b, because they share its files.
- Each PR is 1,500 lines or fewer, under the CLAUDE.md process.

## Risks

- **The inference is wrong.** Phase 0 catches it before any build.
- **The long figure hides a real, lasting fall.** The short window still judges the next minute, the dwell bounds a
  fall's speed but not its depth, and the under-180-s escape and the hold rules are untouched.
- **A replay is not the train.** The next journey's record, with Phase 1's fields, is the real proof.
