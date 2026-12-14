# Short buffer while the bank is on: upgraded film reaches the screen sooner

Owner request: "never play back 352p unless absolutely necessary". This is the owner's option 3: while the bank is on,
keep hls.js's own forward buffer short, and raise it back to its full depth before the bank lets go.

Code line references are to `main` at c9e1abc8, before the held upgrade's engine wiring (PR 495, since merged)
moved most of hlsjsEngine.js by 80 to 260 lines: S2's builder finds each place by the name given beside it. hls.js
references are to `frontend/node_modules/hls.js/src` at 1.7.4. This plan depends on the held upgrade (U2a-1 merged,
U2a-2 in review): without passes there is no upgraded film to bring forward.

## Why

- While the bank is on, hls.js keeps up to `MAX_BUFFER_AHEAD_S` = 480 s ahead (hlsjsEngine.js:121, 135), fetched at
  the rung it was on then, often the floor.
- A pass only touches film that begins at least `UPGRADE_GUARD_S` = 120 s past hls.js's buffered end
  (heldUpgrade.js:15, 64), so about 600 s just ahead of the playhead can never be upgraded.
- The bank already holds that film in memory. While the bank is on, hls.js's own depth is not what protects against a
  dead link.

## How hls.js's depth changes at run time (checked in 1.7.4)

- **One shared config, read every tick.** Every controller holds `this.config = hls.config`
  (base-stream-controller.ts:148), and the engine already writes it live (`minAutoBitrate`, hlsjsEngine.js:416). The
  stream controller ticks every 100 ms and stays idle while `bufferLen >= getMaxBufferLength(...)`
  (stream-controller.ts:65, 148, 318-323).
- **The depth that binds is `maxMaxBufferLength`.** The depth is
  `min(max(8·maxBufferSize/bitrate, maxBufferLength), maxMaxBufferLength)` (base-stream-controller.ts:1480-1492). At
  480p and below the 100 MB budget allows more than 480 s, so lowering `maxMaxBufferLength` alone sets the depth;
  `maxBufferLength` stays at `MIN_BUFFER_AHEAD_S` = 120 (hlsjsEngine.js:119, 134).
- **Nothing is flushed.** No hls.js path trims the forward buffer for depth: `frontBufferFlushThreshold` defaults to
  Infinity (config.ts:458; buffer-controller.ts:1577-1594) and `hlsConfig` does not set it. After a lowering hls.js
  fetches nothing until what it has falls below the new depth. So the first gain in an episode comes about 360 s after
  the lowering. We never flush (the owner rejected the smooth switch).
- **hls.js writes `maxMaxBufferLength` too.** On a buffer-full error `reduceMaxBufferLength` lowers it, to no less than
  half (base-stream-controller.ts:1516-1532). Our writer must not undo a reduction blindly (decision 5).

## Decisions

1. **The switch.** A new engine option, `shortBuffer`, default false, beside `heldUpgrade` and `levelRule`. It is
   ignored under the gear (parked; it plans with a depth of 480, gear.js:41, 671-680) and with the rung pinned (no
   bank: `auto` false, hlsjsEngine.js:361, 544). The proof runs on a branch that sets it on and is never merged; a one-line flip PR
   follows once the bars pass.
2. **The short depth: `SHORT_DEPTH_S` = 120 s** (`MIN_BUFFER_AHEAD_S`).
   - With the guard, film from about 240 s ahead can be upgraded, against about 600 s today.
   - The bank answers held film from memory in a microtask (bankLoader.js:279, 294). hls.js waits on it only at a
     rung cut (a `bank-rung` 503 retried after 1 s, hlsjsEngine.js:95, bankRequests.js:43-44 and 153) or for film the bank
     does not hold, which decision 3 rules out within reach.
   - 180 s is the fallback if the pane check or the rig shows a stall. Below 120 s is not proposed.
3. **When the buffer is short.** All of these, checked on every 1 s `bankStep` (hlsjsEngine.js:1644-1708):
   - the option is on, and neither the gear nor a pinned rung is in charge;
   - `phase === 'on' && !offDecided` (hlsjsEngine.js:1678-1699);
   - the held run from the playhead has no gap and reaches at least `MAX_BUFFER_AHEAD_S` + 60 s ahead
     (`store.filmAheadHeld(t)`, segmentBank.js:255-258), so every second hls.js would buffer today is held. The
     depth goes back up when that run falls below 480 s; the 60 s between the two stops it flapping;
   - every rung cut between the buffered end and t + 480 can be answered from memory
     (`boundaryRungOf(n) === rungOf(n + 1)`, segmentBank.js:168-171); otherwise the re-ask goes to the server at play
     time;
   - more than `MAX_BUFFER_AHEAD_S + RELEASE_WITHIN_S` = 580 s of film is left (hlsjsEngine.js:396-399), so the end
     of a film behaves as today (`restIsBuffered`, hlsjsEngine.js:400-404, filmEnd.js:13-19).

   When any condition fails, the depth goes back to 480 s on the same tick.
4. **The release.**
   - **Today** it fires on the first hls.js request once the held run ends less than `RELEASE_WITHIN_S` = 100 s past
     the buffered end (hlsjsEngine.js:72, 1364-1367; bankRequests.js:281-288).
   - **What a short buffer breaks:** with the held run 200 s ahead and the depth at 120 s, held end − buffered end =
     80 < 100, so the next request releases with 120 s ahead, where today hls.js would have had 200 s. That is the
     gap the held-upgrade reviews found.
   - **So the depth is raised first,** on the tick that sets `offDecided` (hlsjsEngine.js:1694-1699), and
     `releaseReady` (hlsjsEngine.js:1318) also requires hls.js to be full: buffered end − t ≥ min(the depth in force,
     held end − t) − 8 s (two segments). hls.js then lets go with min(480, held ahead) s, the same as today.
   - **The fallback:** if hls.js is not full `RAISE_SETTLE_S` = 30 s after the raise (a browser out of buffer space,
     say), today's condition alone applies, so the bank is never stuck releasing.
5. **One writer, `writeDepth(short)`,** like `writeFloor` (hlsjsEngine.js:412-417): it writes
   `hls.config.maxMaxBufferLength` only on a change.
   - Lowering saves the value it finds (perhaps already an hls.js reduction) and writes `min(found, SHORT_DEPTH_S)`.
   - **hls.js writes the same setting** (a buffer-full error writes `max(len − 3·fragDuration, maxMax/2, …)`, which can
     be above the short depth just after a lowering). Each step while short compares the setting with what we wrote:
     a different value is hls.js's, counted once (`depthReducedByHls`), and its least value since the lowering is the cap.
     The short depth is written again, never above the cap.
   - Raising writes the saved value, never above it: a cap below the short depth scales it as hls.js alone would have
     (saved × cap ÷ short depth, so 60 from 120 writes 240 from 480); a cap at or above the short depth writes
     `min(saved, cap)`. A raise that meets an hls.js write in the same call writes once, with no short depth between.
   - **Raised on every way off, before `bankRelease`:** entering turningOff (hlsjsEngine.js:1679-1688), `offDecided`,
     `promptRelease` (:1339-1360), `closeEpisode` (:1229-1252, which also covers a seek beyond held film), a seek to
     film not held (decision 3 fails), and `destroy` (:1812).
   - **And inside `engine.bankRelease`** (:1795-1811), as a backstop. The invariant: the depth is 480 s whenever
     `bank === null`. One test per path, and a property test over random phase sequences.
6. **What does not change.**
   - The curve's view of hls.js's depth stays 480 (`curveRungs().depthS`, hlsjsEngine.js:1379-1385;
     bufferCurve.js:226): it is the depth hls.js will have after the release.
   - `filmAheadNow` (hlsjsEngine.js:1135) reads the same: the store covers hls.js's buffer from the turn-on.
   - The cap, the step gate, the champagne ceiling and the floor hold are suspended while the bank is on (`applyCap`
     returns at :618); rebank.js does not run with the bank on (`rebankStep`, :544) and after the release sees a buffer
     as deep as today's.
   - The held upgrade's idle clock counts only requests that reach the server, so a short buffer asking the bank every
     4 s does not block passes. The guard stays 120 s.
   - The guard is checked against the live buffered end, which moves 1 s per second whenever hls.js tops up: always
     with a short buffer, and with today's full one too. A pass therefore picks film a lead past the guard (its
     restart, the probe and the first segment's transfer) and ends `overtaken` before fetching a segment that could
     no longer land. That fix belongs to the held upgrade (U2a-2), which this plan depends on; this plan's gain is
     measured with it in place.

## Stalls

- **Answered from memory:** no new risk.
- **A held segment missing, or a cut that cannot be answered:** the request goes to the server (bankRequests.js:55-64),
  and with 120 s ahead a dead link longer than 120 s would stall. Decision 3 keeps the depth at 480 s whenever such a
  gap or cut lies within reach, so hls.js meets it with today's slack.
- **Upgraded patches add rung cuts near the playhead:** each costs one 1 s `bank-rung` retry and a boundary answer.

## The record

- Playback report fields, end to end as the held upgrade's U2b did: `shortBufferMs` (playback ms with the depth
  lowered), `releaseAheadMinS` (the least film hls.js had ahead at any release while the option was on; absent with no
  release), and `depthReducedByHls` (each hls.js write of the depth met while short).
- The curve step gains an optional `hlsDepthS`, the depth in force, for the rig's chart.

## Phases

Each is one PR of 1,500 changed lines or fewer, tests included, built by Sonnet from `main`.

- **S1:** `bankDepth.js`, pure: `shortWanted(...)` with its hysteresis and `releaseFull(...)`. Tests: each condition
  alone, the edges at 480, 540 and 580 s, the 200 s example of decision 4, the 30 s fallback.
- **S2:** the engine: the `shortBuffer` option (off), `writeDepth` on each `bankStep`, the raise on every path of
  decision 5, the new `releaseReady`, `hlsDepthS` in the step. Engine tests: one per raise path; the depth is 480
  whenever `bank === null`; no write with the option off; a lowering flushes nothing; an hls.js reduction is kept.
- **S3:** the record fields end to end. It touches no player rule, so it is built alongside S1.
- **R:** the rig reads the fields and charts `hlsDepthS`.
- **F:** the flip PR, after the proof.

The order is S1 → S2 → proof → F, with S3 and R alongside. S2 waits for U2a-2, which edits the same `stepBank` lines.

## Proof before release

- **The pane check, with real hls.js and the bank on a stand-in link:** the depth lowers and nothing buffered is lost
  (`video.buffered` before and after); a 480p patch within the short window plays across both cuts without a stall; a
  segment dropped from the store within 480 s raises the depth before hls.js reaches it; at a quiet release,
  `releaseAheadMinS` ≥ min(480, held) − 8.
- **The rig**, on the fifth journey's record, positions and map, in real time with no builds alongside, with the held
  upgrade's proof options (`--encoder 4 --encoder-start-ms 5000 --session-expiry 10 --away`), Film B for 60 min,
  against the held-upgrade-only run.
- **The bars:** no new stall; film ahead never more than 60 s below the held-upgrade run at the same minute;
  `releaseAheadMinS` ≥ min(480, held at the raise) − 8 s at every release; 480p on screen in minutes 30–60 at least
  15 points above the held-upgrade run; no more bank bypasses or encoder restarts than that run plus one;
  `heldUpgradedMs` by minute 45 not below that run's.

A run that misses a bar holds the flip: S1 and S2 stay merged with the option off.

## What this plan does not do

- Flush film hls.js has already buffered.
- The end of a film (option 2). The last 580 s keep today's depth. In the fifth journey's Film A the bank was armed,
  not on, for its whole last half hour, so this plan would not have reached that film's end either.
- Change the guard, the curve, the need or the 100 s release distance.

## Not verified

- How fast hls.js refills 360 s from the bank after a raise. The rig's `hlsDepthS` and samples will show it.
- Whether the browser's buffer quota at 480 s has room after a short spell.
- Whether a gap can open inside the held run between two 1 s checks (`replaceHeld` failing, or the front dropping a
  segment, bankFront.js:555-559). The next tick raises the depth; the pane check drops a segment inside the window.
