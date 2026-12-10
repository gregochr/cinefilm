# Dips: keep the picture through a short dip, climb back fast, and small fixes from the same journey

Owner request (after the fourth train journey): "plan it", for the drops seen on the train, plus the small player
and Admin fixes noticed on the same evening. Ladder of the film watched: 480p (its top, about 1,000 kbit/s), 360p
(600k), the 352p floor (250k). Gear parked; caps live. Code references are to `main` at 75109454.

## What the record shows

Two playbacks of one viewing (a reload split it). Minute rows: median fragment kbit/s, seconds ahead, rung fetched.

- **Stalls:** none worth the name during the film (8 ms; 0.4 s at the reload's start). The record also holds 19 s of
  stalls, which happened after the film: playback started again from 0 on a weak link.
- **The fault is the picture.** 352p was on screen for about 26 of 91 minutes and 360p under 5.
- **First playback:**
  - Minute 37: 2,223 kbit/s, 461 s ahead, fetching 480p.
  - Minute 38: 917 kbit/s (59 by minute 41), 450 s ahead. The fetch went **480p → 352p in one step**.
  - Minutes 42–45: the link was back at 2.1–2.3 Mbit/s, and the fetch **stayed at 352p for four minutes**. It went
    back to 480p at minute 46, **with no minute at 360p**.
  - The 352p fragments reached the screen from minute 45, about 8 minutes after the dip: the buffer holds up to
    480 s (`MAX_BUFFER_AHEAD_S`, hlsjsEngine.js:120).
  - No low stretch was fetched again (`rebanksStarted` 0).
- **Second playback:** the same pattern. At minute 11, with 614 kbit/s and 428 s ahead, the fetch went 480p → 352p.
  It came back at minute 16, straight to 480p.
- **The look-ahead was on** for both playbacks: the journey's known stretches were loaded and the bank changed rung.

## Why (traced in the code; which path fired is inferred)

Four paths can lower the fetch. Only one fits all of the record.

- **The floor hold** (floorHold.js:48-52) is ruled out.
  - It lets the 480p tier go below about 25% of 480p's rate at 450 s ahead, and the 360p tier below about 25% of
    360p's. Both tiers go at once only on a very slow reading, on fragment trouble (`resetHolds`), or under 180 s
    ahead.
  - With only the 480p tier gone, `minAutoBitrate` stays at 360p, so 352p cannot be fetched.
- **hls.js's own choice** once both tiers are gone lands straight on 352p whenever its estimate is under 360p's.
  - The climb back would then go through the step gate, which must fetch 360p for 60 s (stepGate.js:4, 35; engine 964,
    820-828). That would leave a minute row at 360p.
  - **No such row exists in either playback**, so the climb was not the gate's.
- **Fragment trouble** only caps at the level being fetched (engine 987-1003), so it never lowers the fetch itself.
- **The look-ahead curve and the bank** (inferred to be the path that fired) fit every row.
  - `chooseCurve` takes the highest rung that is safe against R, the required-film curve built with **the lowest
    rung's growth on the last 60 s of fetching** (`WINDOW_S`, linkWindow.js:9). When none is safe it answers the
    lowest rung (bufferCurve.js:209-221).
  - `setCurveCeiling` obeys a fall at once (engine 609-620).
  - In a dip the 60 s window holds little or no growth. R then stacks the needs of every stretch ahead with no refill
    between them. It rises past what any rung can hold, so 480p and 360p are both unsafe: **straight to 352p**.
  - The way back waits for the window to refill with good fetches. A rise also needs `MARGIN_S` 30 s of slack, and
    the bank front may rise only once a minute (engine 1441-1443). The bank's `turnOn` / release then goes back to
    480p directly.
  - This matches the last row of the four-minute wait and the direct return.
- **No re-bank** for three reasons:
  - Every stall, seek or trouble starts a 10-minute cool-down (`undoRebank` sets `lastUndoAt` always, engine 397-404;
    `REBANK_COOLDOWN_MS` 600000, rebank.js:23).
  - Headroom must reach 3 × the 480p peak (rebank.js:25, 95), about 3 Mbit/s, which the train link rarely gives.
  - During minutes 42–45 nothing sits below the rung fetched.
- **The end of the film** is not special (buffered.js:7-21, floorHold, rebank): the film ahead shrinks to the end
  and the rules read that as danger.

**The flaw in one line:** a 60 s window of a dip is taken as the link for every refill between all the stretches
ahead, and the answer to "nothing is safe" is the floor. This is the same mistake that sank the gear (a short window
projected over a long horizon, gearing-plan.md "Status").

## The plan

### Phase 0: confirm the path (no code)

1. The owner saves the journey's ride folder (record, map, positions) as for the earlier proofs.
2. Replay its minutes 30–60 in the home replay rig (home-replay.md). The rig's `onCurve` chart shows the ceiling and
   the bank state each 5 s.
3. **Bar:** the curve ceiling falls to 352p at the dip, while both hold tiers are still armed or the gate is above
   352p. If the chart shows another path, this plan is revised before any build.

The rig runs in real time (about 35 min of the Mac). No build runs beside it.

### Phase 1: say why in the record (small; frontend and backend)

Add to each minute row the curve ceiling and the bank phase (off / armed / on), as the last two fields, coded like
the rungs. Old rows parse unchanged. Then a real journey shows which rule chose the rung, with no replay.

- **Files:** health.js (row shape), useHealthReport, `PlaybackHealthService` row parsing.
- **Tests:** the row codes and a backend round trip of an old and a new row.
- **Size:** about 400 lines.

### Phase 2: the curve keeps the picture through a dip (frontend, the core change)

1. **Two link figures.**
   - The next minute is judged on the 60 s window, as now.
   - Refill between stretches is judged on a **long figure**: the lower middle of the fetch rates over the last 10
     minutes of active fetching (the speed-by-place map is parked, so a flat long figure is used).
   - `requiredCurve` takes the long figure's growth for the gaps between stretches. `projectionSafe` keeps the
     short one for H.
2. **One rung at a time.** A fall of the ceiling lowers it by one rung per step. Only when the film ahead is under
   the next stretch's need does it go straight to the rung that is safe. So 480p → 360p first, and 352p only if 360p
   is still unsafe at the next step (5 s later).
3. **Fast return.**
   - A lift goes straight to the highest rung that is safe against R + `MARGIN_S` on **both** figures.
   - The once-a-minute limit on the bank front's rise is kept only for rises above 480p.
   - The step gate is not involved when the curve's cap lifts.

**Bar, checked with the Phase 0 replay rerun:**
- Minutes 38–46 of the first playback fetch nothing below 360p, and 480p is fetched again within 60 s of the
  link's return.
- No stall that the current rules do not have.
- The 26 Nov and 7 Dec replays stall no more than today.

**Files:** bufferCurve.js, curveStep.js, the engine's `curveStep` / `setCurveCeiling`, linkWindow.js (a long
figure). **Tests:** pure tests of the two figures, the one-rung fall and the lift; engine tests of a dip with a full
buffer. **Size:** aim at 1,200 lines; split 2a (figures) / 2b (fall and lift) if the brief estimates more.

### Phase 3: re-bank after a dip (frontend)

- The cool-down starts only when a re-bank is undone or a stall happens, not on every seek or trouble.
- The headroom bar is lowered to 2 × the 480p peak when the curve's long figure agrees.

**Bar:** the replay re-banks the low stretch of minutes 42–45 at 480p and stalls no more. **Size:** about 500 lines.

### Phase 4: the end of the film (frontend)

- Film ahead that reaches the film's end counts as unbounded for the hold, the curve and the re-bank.
- With the rest of the film in the buffer, no rule lowers the rung.

**Size:** about 400 lines.

### Phase 5: player fixes (frontend)

1. **A reload resumes.**
   - The "from the beginning" buttons add `start=0` to the address (FilmDetail.jsx:198, ContinueMenu.jsx:161). The
     player keeps it (Player.jsx:130), so a reload starts the film again.
   - Fix: once playback starts, replace the address without `start=0` (history replace, no new entry). A reload then
     resumes from the saved position.
2. **After the credits, fade to the film's page** (owner's choice over the home screen).
   - When "Keep watching the credits" was chosen and the film ends, the picture fades out over about 1 s and the
     player goes to the film's page.
   - No autoplay and no countdown. Esc during the fade goes at once.
   - The handover gets the line under "End of film".

**Size:** about 500 lines.

### Phase 6: Admin playback list (backend and frontend)

1. **One row per viewing.**
   - The list uses `ViewingJoiner`, as the chart already does.
   - The rule widens: a part that starts within 60 s of the last part's last report joins whatever its position (a
     reload). Today the position must be within 120 s (`MAX_POSITION_DRIFT_MS`), and this viewing's second part
     started 381 s earlier in the film after a drag.
   - The row shows its parts, as the chart does.
2. **Delete a playback.**
   - A Delete… on the details panel, with a confirm that says it cannot be undone.
   - Backed by `DELETE /api/admin/playback-health/{id}`.

**Size:** about 900 lines; split backend and frontend if over.

## Order and overlap

- Phase 0 first.
- Phases 1, 5 and 6 touch none of the curve's files and may run beside Phase 0 and Phase 2.
- Phases 3 and 4 follow Phase 2 (same files).
- Each phase is its own PR of 1,500 lines or fewer, under the CLAUDE.md process.

## Risks

- **The inference is wrong** (Phase 0 catches it before any build).
- **The long figure hides a real, lasting fall.** The one-rung fall and the short window still guard the next minute,
  and the hold rules are untouched.
- **A replay is not the train:** the next journey's record, with Phase 1's fields, is the real proof.
