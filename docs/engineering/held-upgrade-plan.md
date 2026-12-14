# Held film: upgrade what the bank holds, so the floor plays only when it must

Owner request (on the fifth train journey): fix everything at 480p first, with the goal "never play back 352p
unless absolutely necessary". The rules today plan every known stretch for the worst case and never revisit it: the
owner's words, the profile "doesn't feel optimal except in the worst possible environment". Owner decisions:

- Hold most of the stock in the bank, where an upgrade is safe, and keep the browser's own buffer short.
- At the end of a film, swap segments in the buffer one at a time, writing the better copy over the old one only
  once it has arrived.
- Never use hls.js's smooth switch, which flushes the whole forward buffer: "too much", and a real risk of stalls.

- **Code references** are to `main` at 837f313f.
- **Ladder of the films watched:** 480p (its top, about 1,000 kbit/s of video), 360p (600k), the 352p floor (250k).
- **Rules in force:** gear parked; the bank and look-ahead live.

## What the records show

Two headless viewings on the fifth journey. Both had no stalls worth the name.

- **Film A, 100 min.**
  - 480p 62 min, 352p 24 min, 360p 14 min.
  - 1,575 downloads, a median of 2.5 Mbit/s and a 10th percentile of 0.76.
  - Its last download ended about 7 min before the film did. The link then sat idle with the rest in hls.js's
    buffer. The logger, alone on the link, measured 0.3 to 3.6 Mbit/s with 3 modems up.
  - About 55 of the last 120 segments (4 s each) played at 352p or 360p.
- **Film B, 69 min played.**
  - **352p 4,137 s, 480p 1 s.**
  - 1,090 downloads, a median of 2.3 Mbit/s and a 10th percentile of 1.7. 480p needs about 1.13 Mbit/s on the wire.
  - The map held a known stretch about 214 s ahead with a need of 1,616 s, and a second with a need of 2,669 s.
  - The bank filled about 66 min of film at 352p in 15 min.
  - It then fetched nothing for about 50 min, with the bank full and 0 re-banks.

## Why

1. **The floor is chosen at turn-on.**
   - `projectionSafe` fails at t = 0 whenever film ahead is below R(0) + margin (bufferCurve.js:111). With no
     rung safe, the ceiling falls back to the floor: `(chosen ?? rungs[0]).id` (bufferCurve.js:242).
   - At turn-on, film ahead is only hls.js's buffer of at most 480 s, while R(0) is near the whole need. So the
     floor comes from the map, not from the link.
2. **The need assumes a dead link.** The server sets a stretch's need to the longest passage any journey made through
   it × 1.25 + 60 s (LinkStretches.java, `GROWTH`, `MARGIN_S`). A point bad on any one journey makes the whole stretch
   count as dead, on every journey.
3. **The fill goes deep.** The front's need is R_b at the first merged stretch, with later stretches chained backwards
   into it (bufferCurve.js:62-68, 244). So the second stretch's need sets the first's target: about 66 min against
   27.
4. **Held film is never upgraded.**
   - The front's in-order path never fetches film the store holds, at any rung (bankFront.js:510-518).
   - The re-bank is off while the bank is on: `rebankStep` begins `if (!auto || bank || gear) return;`
     (hlsjsEngine.js:544).
   - The bank releases only once its held run has played down to within `RELEASE_WITHIN_S` of hls.js's buffered end
     (hlsjsEngine.js:1364-1367).
   - So 66 min of 352p, once held, was always going to play.
5. **The end of a film is out of the bank's reach.** Near the end, `clipStretches` and `restIsBuffered` give no
   stretch (hlsjsEngine.js:1439), so the bank is most likely off and hls.js loads the rest for itself, into its own
   buffer of up to 480 s (`MAX_BUFFER_AHEAD_S`, hlsjsEngine.js:121). No rule replaces buffered film, and Phase 4 of
   the dip plan rightly stopped any rule from discarding it.

Cause 4 is what turned a cautious start into an hour of the floor. Causes 1 to 3 are the worst-case planning. Their
real fix is the position curve: an expected speed per place from all journeys, in place of "dead for the longest time
ever seen". That is the next plan, after this journey's data is in. This plan fixes cause 4. Cause 5 needs its own
plan (see "What this plan does not do").

## The rule

**Idle link time is spent upgrading held film.** While the bank is on and holds film below the best banked rung
(480p here), the front has nothing it must fetch, and the link has time to spare even after the server's restarts,
the front fetches that film again at the better rung. Each copy replaces the held one only when it has arrived
whole and is still wanted.

The rule never leaves less film ahead than there is now: a held segment stays until its replacement is complete, and
an upgrade fetch gives way at once to any fetch the film needs. What it spends is spare link time and memory. Memory is
the one way it could cost film later: bytes spent on 480p copies are bytes the bank cannot spend on a later rise in the
need. Decision 4's reserve is there for that.

## What the server does with an upgrade

The server has one encoder run per session, making every rung at once (TranscodePlan.java; `startRun`,
SessionManager.java:473).

- **Its playhead:** `follow()` (SessionManager.java:415-422) runs on every request. It moves the playhead forward
  always, and back only when a request is more than `BEHIND` (2 min) behind it.
- **Deletion:** `deleteBehind` (SessionManager.java:538-548) removes every rung's files more than 2 min behind that
  playhead.
- **Stopping:** an idle run stops after `cinefilm.transcode.idle-stop` = 2 min (application.properties:170). Its
  files stay until the session expires (10 min).

While the bank is ahead, the playhead sits at the front's last request, often an hour ahead, so the 480p copies of
held film are long gone on the server.

- **Every pass is a restart.** `ensureReaching` (SessionManager.java:449-470) sets the playhead to the asked segment,
  stops the run and starts one there. `startRun` deletes all rungs from there to the end of the part
  (SessionManager.java:479). The front holds everything it needs, so nothing it uses is lost. The pass's own later
  requests move the playhead forward with it.
- **What a restart costs, measured.**
  - **The source:** the viewer's timings of the fifth journey's 2,665 segment downloads on the real server.
  - **The result:** a first byte after more than 3 s happened 3 times (4.2, 4.6 and 5.7 s), against a median of 98
    to 280 ms.
  - **Why it looks like that:** the server holds a request up to `WAIT_MAX` = 6 s, so a restart mostly answers 200
    late. It answers 503 with `Retry-After: 1` (HlsSessionController.java:71) only past that.
  - **The working figure:** about 5 s, not the 20 s of `REBANK_RESTART_S`.
- **How often a pass restarts.** A run is ended when it is more than `LOOK_AHEAD` = 3 min ahead of the latest
  request (`tooFarAhead`, SessionManager.java:504-507). With the encoder at v_e and the pass's fetch at v_f, both in
  film seconds per wall second, L = 180 · v_e / (v_e − v_f) s of film pass between restarts. When v_f ≥ v_e the run
  never gets ahead, so there are no run restarts, and the pass's wall time is at least film / v_e.
- **The front's resume can pay a restart it would not have paid.** After idle-stop the files the run made up to 3 min
  past the front's position are still there until expiry. The pass's `startRun` deletes them, so the front's next
  ordinary fetch is a restart when the idle spell was shorter than `REBANK_EXPIRY_S` = 540 s (gearRebank.js:33-37).
  The gate charges it.

No server change. U1a's builder pins this in backend tests (SessionManagerTest):
- a request more than 2 min behind the playhead, to a session whose run has idle-stopped, restarts there and
  answers; the files from that segment on are deleted, and those below it stay;
- a run that is still running from before that segment is not restarted, even when the segment's files were
  deleted: the request waits `WAIT_MAX` and answers 503. Decision 1's idle rule is what keeps a pass from meeting
  it.

## Decisions

1. **When a pass may start.** All of these must hold:
   - the engine option `heldUpgrade` is on (decision 10);
   - the bank is on: the engine's `phase === 'on'`, and the front is not finishing. A bank that has decided to
     wind down (`offDecided`, need 0 for a few quiet steps) still allows a pass: it is when the link is good, nothing
     is feared ahead and the most floor film is held (U2a-3, from the first proof replay);
   - the front's ordinary work is done: `filmAhead ≥ need` and not `atLimit` (bankFront.js:151);
   - no request of any kind, the front's or a pass's, has gone to the session for `UPGRADE_IDLE_S` = 130 s: the
     server's idle stop (120 s) plus its 2 s upkeep round and a margin. So the run has stopped, and the pass's first
     request restarts it (a running run would answer 503 instead, above);
   - no failed pass in the last `UPGRADE_BACKOFF_S`. This starts at 120 s and doubles after each pass that ends
     without landing a segment, up to 960 s. A landed segment resets it. A pass therefore cannot repeat every 120 s
     on a dead link. A pass that landed nothing but was ended by the viewer or the session's lifecycle leaves the
     wait as it was (`passCountsAsFailed`, U2a-2): a seek, a start or move of the front, an Admin stop, the session
     ending, a phase change, a stop, the front finishing (at turning off and at the
     release), the gear's abandon, a pause, or the pass running out of film (`done`). Every other end counts as
     failed: a link or server failure (`network`, `timeout`, `status`, `unavailable`, `retry-limit`, the session
     lost or stopped), `gate`, `overtaken`, `not-stored`, a callback that threw (`error`), a stall, reconnect or
     network change (the pass shares the link, so it may have caused them), and the ordinary path wanting the link
     back (`fetch`, `boundary`, `forced`, `playlist`).

   In practice the front is idle that long only inside a begun stretch, whose need falls at 1 s per second
   (`memberNeed`, bufferCurve.js:31). Outside one, `rs` holds the need steady and the front tops up every segment.
   So that is where passes run, and that is what happened in Film B.
2. **When a pass ends.** The upgrade fetch in flight is cancelled (only its bytes are lost) when:
   - the ordinary path is about to start a request: a playlist is missing, `wants()` or `boundaryNeeded()` is true,
     or a fetch is forced (`fetchNow`, `start`, `movePast`, a seek);
   - the bank does any of: `stop`, `finish` (which every release and `closeEpisode` calls first), `pause`, `abandon`, a
     phase change;
   - the player does any of: a network change, a reconnect, a stall, an Admin stop;
   - the held run ends, or an upgrade fetch has a network error or a timeout.

   The engine's 1 s `bankStep` (hlsjsEngine.js:79, 1327) calls `update()` → `pump()` on every tick. So `update` and
   `pump` cancel only in the first case above, never merely because they were called.

   A 503 with Retry-After does not end a pass: it retries with the front's backoff and `RETRY_AFTER_CAP_MS`
   (bankFront.js:399-406), for at most `UPGRADE_RETRY_S` = 60 s of wall time.
3. **Which film, which rung, and the gate.**
   - **Which film:** the first held segment below the target rung that begins at least `UPGRADE_GUARD_S` = 120 s past
     hls.js's buffered end, plus a lead (`passLeadS`, U2a-2): the swap's guard is checked against the live buffered
     end, which moves forward a second every second while hls.js tops up, so the first segment must lie far enough
     past it to cover the restart and up to three fetches before the first swap (start cut, end cut, the segment),
     at the transfer rate capped at 1.5, plus one segment. Before each further fetch the pass ends `overtaken` if the
     next segment could no longer land. From there it runs forward and contiguously, one segment at a time, to the
     first segment
     held at or above the target rung, or the end of the held run. The run may cross rungs below the target (352p
     then 360p), so each segment carries its own held rung, and the landing check compares against that.
   - **Which rung:** the best banked rung (480p today), never above it.
   - **The gate.** A pass goes on only while its expected wall time is at most 1.5 times the film it upgrades
     (`film / UPGRADE_MIN_GROWTH`, with `UPGRADE_MIN_GROWTH` = 2/3). The expected wall time counts:
     - the transfer time per film second (`d`, from bytes and duration);
     - the wait before the first byte per film second (`w`), from the pass's own fetches;
     - one restart at the start, one per L s of film, and one for the front's resume when the idle spell is under
       540 s.
   - **Where its figures come from: the pass's own fetches only.** Never `linkWindow`: its short figure is always
     stale when a pass starts (`STALE_S` = 120 < `UPGRADE_IDLE_S`), and `measureLong` leaves out film fetched in
     stretches.
     - **The opening.** The pass's first fetch is the probe. Before it is timed, the gate decides from `d` at the
       last ordinary fetch's rate, scaled to the target rung's bitrate, and the restart figure of the last pass.
       Before any pass has run, it uses `UPGRADE_RESTART_S` = 5 s, the measured figure above.
     - **After the probe:** the probe's `d` replaces the guess. After each landed segment the gate is re-run on the
       pass's figures so far, and a pass that falls below the bar ends (no backoff: it landed segments).
   - **Measuring restarts.**
     - The pass keeps its own stopwatch from the first attempt of each segment, across 503 retries; the front's
       `timings` hold the last attempt only.
     - A restart is detected as a 503, or a first-byte wait above 2 s (more than six times today's 90th percentile).
       Its cost is that stopwatch's time to first byte.
     - v_f is measured from the pass's landed segments. v_e = L · v_f / (L − 180), from the measured film L between
       two detected run restarts. Until a pass has measured one, v_e = 4.
     - No figure is a constant about the server's speed: each is a first guess, replaced by a measurement (owner,
       the long-term rule).
4. **Memory.** A pass, and each fetch in it, starts only while the held bytes, plus the upgrade in flight's bytes,
   plus a reserve, stay under `BANK_LIMIT_BYTES`.
   - **The reserve:** `max(0, max(curve r) − filmAhead)` seconds of film at the bitrate of the front's current rung
     (`requests.chosenRung()`). `curve r` is the curve the engine already has (`answer.curve`, bufferCurve.js:244).
     It is the further film the curve may still ask for beyond what is held.
   - **Film B:** passes start around minute 17, inside the first stretch, with film ahead at the need. The reserve
     there has not been worked out from the curve. The proof records it, with the held bytes, once a minute; a
     reserve that stops every pass fails the `heldUpgradedMs` bar and holds the flip.
5. **The front's upgrade path.** It is separate from the ordinary fetch.
   - **Its own state:** its own context and a silent notify, outside `current`, `busy` and `flights`. It never
     touches `next`, `lockedRung`, `filmAhead`, `entries`, `answer()`, `linkWindow` or `onThroughput`. So hls.js's
     level (`frontLevel()`, hlsjsEngine.js:1622), `fetchedBankLevel`, `bankRungNow`, the curve and the record's
     speed samples never see it.
   - **Cancelled first, before anything else,** by the cases of decision 2. The builder lists every entry point of
     bankFront.js (`pump`, `fetchSegment`, `fetchBoundary`, `forceFetch`, `start`, `movePast`, `update`, `stop`,
     `finish`, `pause`, `abandon`, `serverAnswered`, `resume`) and writes one test per entry point. Each test shows
     the entry point either cancels the pass or, for `update`, `pump`, `serverAnswered` and `resume`, leaves it
     running when the ordinary path starts nothing.
   - **A 404 or 410** still goes to `stop`, `onStopped` and `onSessionLost`, as any fetch's does.
   - **The stopwatch:** no reset when a pass ends. The pass's time never reaches the front's stopwatch, which counts
     only ordinary wants and fetches; a reset would erase ordinary waiting time and change what the curve reads. A
     test pins that the front's figures are the same with and without a pass.
6. **The store, and rung boundaries.** When hls.js changes level it asks again for the segment before the cut, at the
   new level (segmentBank.js:77-82, bankRequests.js:46-54, 293-311). Today `putBoundary` keeps one copy per seq and
   replaces it (segmentBank.js:83-90), and `putSegment` drops the seq's boundary copy (segmentBank.js:62-63). A re-ask
   of seq n is answered from a boundary copy only when that copy is at `rungOf(n + 1)` (bankRequests.js:297-311);
   otherwise it is fetched at play time. So the
   store gets one new method, `replaceHeld(seq, copy, { startCut })`, which swaps atomically:
   - **The start cut.** When s − 1 is held at any rung other than the target (hls.js re-asks s − 1 at s's new rung
     whatever s − 1 is held at), the probe fetches s − 1 at the target rung. Its bytes are held aside in the pass, not stored. They are committed as s − 1's
     boundary copy only in the same step as s's swap (`startCut`). Any boundary copy s − 1 already had is left
     alone until then. If s never lands, the probe is discarded and nothing in the store changed. A pass that
     follows an upgraded patch needs no start cut.
   - **The end cut.** On each swap of a seq e, e's boundary copy must end up at `rungOf(e + 1)`, or absent:
     - if e's old rung equals `rungOf(e + 1)`, e's old copy becomes its boundary copy;
     - otherwise, if e has a boundary copy at `rungOf(e + 1)`, it is kept;
     - otherwise e is left with no boundary copy. When e + 1 is held at another rung that no copy covers (the front
       dropped it, bankFront.js:555-559), the pass first fetches e at `rungOf(e + 1)` as e's boundary copy, held aside
       and committed with e's swap. If that is not possible, the pass ends before e, without swapping it;
     - when e + 1 is at the target rung (the pass met a 480p patch), e keeps no boundary copy at all: none is asked
       for, and dead bytes would count against the limit.

     The same holds one segment back: after any swap of e, e − 1's boundary copy must be at `rungOf(e)` or absent.
     So the swap of e drops e − 1's boundary copy whenever e − 1 is held at the target rung, whoever landed it. So the end cut is
     answered wherever the pass stops, including at a rung change inside the held film (a 352p run followed by
     360p). U1a tests that mixed-rung stop.
   - **Landing checks, inside `replaceHeld`.** A replacement is stored only if:
     - the seq's held rung is still the one the pass started from (`rungOf` is null after `clear()`, so a
       `closeEpisode` fails this too);
     - the seq still begins at least `UPGRADE_GUARD_S` past hls.js's buffered end, passed in by the caller;
     - it was not dropped (`dropBehind`, a seek, `dropAfter`) or overwritten by a fetch at an asked rung
       (bankRequests.js:221-225).

     Otherwise nothing is stored and the pass ends.
   - **Accounting.** Both copies count in the store's bytes.
7. **The record.** It counts the seconds of film upgraded and the passes started, as two new fields of the playback
   report: `health.js`, the server's entity and migration, the API, and Admin's detail. Then a train record says how
   much floor the rule removed.
8. **Data.** The owner allows the extra data with no cap ("Yes, no cap", 2026-12-14). A full pass on Film B is about
   400 MB on the train Wi-Fi, which counts each device's bytes.
9. **What does not change.** The curve, the map's need, the floor at turn-on, hls.js's buffer depth, the release, the
   champagne ceiling, the floor hold and the re-bank of hls.js's buffer (rebank.js) all stay as they are. Pass
   fetches never reach `linkWindow`, so the curve reads exactly what it reads today.
10. **The switch.** `heldUpgrade` is an engine option, off by default until F and on since F, beside `levelRule`
    (hlsjsEngine.js:197).
    - **Where it comes in:** U2a-1, the first phase that can start a pass, so no tag between phases ships passes
      without their cancels.
    - **The proof:** it runs on a proof branch that sets it on, never merged.
    - **Switching it on for real:** a one-line flip PR, merged only once the bars pass. Turning it on or off takes
      that PR; there is no runtime setting.
    - **On by default since F**, after the proof replay: 0 stalls, film ahead within 3 s, 480p on screen for 67% of
      minutes 30-59 against 0%, 34 min upgraded. One bar was missed: 14.5 min upgraded by minute 45 against 20,
      as the first two passes landed nothing. Its cause is known and left as it is: the first two passes started on a
      slow minute of the link (one segment took 12 s, then 6.3 s per 4 s of film), the gate ended each correctly,
      and the backoff (2 then 4 minutes) delayed the pass that worked. A pass judges the link by the bank's last
      ordinary fetch, which can be minutes old once the bank stops fetching. The owner kept the backoff as it is.
      The plan holds the flip when a bar is missed; the owner was shown the miss and chose to switch it on anyway
      (2026-12-14).

## Phases

Each is one PR of 1,500 changed lines or fewer, tests included, built by Sonnet from `main`.

- **U1a:** `heldUpgrade.js`, the pure decisions 1 to 4 and the gate's arithmetic. The store's `replaceHeld` with its
  start and end cuts and landing checks (segmentBank.js, decision 6). The backend test pinning the server's
  behaviour.
- **U1b:** the front's separate upgrade path (bankFront.js, decision 5), with one test per entry point. Tests drive
  it; the engine does not yet.
- **U2a-1:** the `heldUpgrade` option, off. The engine starts passes and gives the front the gate's inputs
  (hlsjsEngine.js).
- **U2a-2:** every cancel case of decision 2 in the engine, one engine test each.
- **U2b:** the two record fields end to end. It touches no player rule, so it is built alongside U1a.
- **R (scripts):** the rig's reading of a run gains the record's two fields, and the stand-in's restarts counted by
  reason (standin.mjs:481, 531). The Shell suite runs.
- **F:** the flip PR, after the proof.

The order is U1a → U1b → U2a-1 → U2a-2 → proof → F; U2b and R run alongside.

## Proof before release

- **The pane check, with real hls.js and the bank on a stand-in link:** a held run of 352p with a 480p patch in its
  middle plays across both cuts with no stall, no bank-rung 503 loop and no second fetch of a boundary.
- **The rig**, on this journey's record, positions and map, in real time, with no builds alongside:
  - `--encoder 4`, `--encoder-start-ms 5000` (the measured restart) and session expiry on;
  - the idle minutes of Film B's record are paced from the logger's idle samples, which this journey's
    `record.json` already does;
  - Film B from its start, for 60 min: the main run first, then the proof branch.
- **The bars:**
  - no new stall;
  - film ahead never more than 60 s below the main run at the same minute (two real-time runs are not identical);
  - `heldUpgradedMs` at least 20 min by minute 45;
  - 480p on screen for at least 30% of minutes 30–60 (the main run: 0%);
  - restarts of the upgrade run, minus the main run's, at most the gate's own predicted count plus one per pass.

A run that misses a bar holds the flip: U1a to U2a-2 stay merged with the option off, and the release ships without
the rule.

## What this plan does not do

- **Plan for the expected link.** The map's need is still "dead for the longest time ever seen"; the position curve
  replaces it next.
- **Shorten hls.js's buffer while the bank is on** (the owner's option 3). The reviews found that it changes the
  release: hls.js would come off the bank with up to 360 s less film ahead, straight into the rules that switch back
  on. That needs its own plan, with the buffer raised again before the release.
- **The end of a film** (the owner's option 2 and cause 5). It is probably outside the bank, so neither this rule nor a
  short buffer reaches it. It needs a check of the bank's phase in Film A's last 15 min, then the swap inside hls.js's
  buffer, in its own plan.
- **720p.** It comes after the curve, with the server's encoding speed measured per rung.
