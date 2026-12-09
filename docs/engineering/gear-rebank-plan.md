# The gear-aware re-bank: better film for low film already in hand, and the end of `'caps'`

The owner, 2026-12-08: "Yes, plan the gear-aware re-bank next." The gearing plan (`gearing-plan.md`) cut the re-bank
from stage 1, so after its flip (G4c) nothing fetches banked film again at a better rung: 360p fetched in a dip stays
360p when it plays, though the link is good again and 480p is near DVD quality. This plan is the re-bank that runs
under the gear, then the deletion the gearing plan left to it ("Not in this plan"): `'caps'`, the seam, the step gate,
the floor hold, the champagne ceiling but `champagneBase`, the curve's leftovers and the old re-bank.

**In one line:** when hls.js is full (only topping up at playing pace) and its buffer holds film below the gear's rung
past the gear's own end target, flush from the first such fragment to the end, exactly as today's re-bank does, but
only when the gear's simulation of its plan's lower rung, run from the film that stays and charged the server's
restart, still keeps every keep the gear would hold without the flush. The gear then refills at that rung, the mix held
at it until the refill ends.

**Shape of this plan.** Two parts are designed in full and are buildable as written: the decision (**R1**, pure) and
the go/no-go gate (**G0**, a planner's script that runs R1 offline over the gearing proof's journeys). Everything after
G0 (the engine R2a–R2b2, the record R3, the chart R4, the flip R5, the proof and the deletions) is an **outline** with
a checklist of every requirement the reviews found. Those PRs get their detailed design, and an adversarial review of
that design, only after G0 passes ("R2 design and review" in the order below): on the train the re-bank may fire
rarely, and G0 is there to find that out before the engine is designed.

> **Status: parked (owner, 2026-12-09)**, with the gear it runs under: the gearing proof failed its journey line, so
> the gear is not the default (`gearing-plan.md`, "Status", which says what would unpark it). R1 (#458, #459) is merged
> and stays in the code, unused; G0 and everything after it wait for the gear. `'caps'` keeps today's re-bank.

## Why

- **The rung on screen lags the decision by the film in hand.** On the second logged journey 240p played from a full
  480 s buffer: the film was fetched in a dip and played minutes later on a good link. The gear shortens the lag (it
  settles at about 250–300 s in hand on a train mix, against about 480 s today) but does not remove it.
- **A deep buffer idles a good link.** On the same journey six climbs to 720p from a deep buffer idled the link for
  about 225 s each (hls.js's depth at 720p is about 256 s, `hlsjsEngine.js:116-121`), then fetched 720p at playing
  speed. On the train the gear caps at 480p, so that case is gone there; in a hotel it is not.
- **The third logged journey's 240p** (94 of 97 minutes) was hls.js never retrying a rung after one fragment error,
  fixed in #357. Not a re-bank case; noted so the proof does not count it as one.
- **On the train it may fire rarely.** hls.js is full there only once the plan has been 480p alone long enough to
  fill its 480 s depth; on a train mix the gear settles h at about 250–300 s, under the depth, and is not full. And the
  low film must still lie past 300 s ahead when it is. G0 counts how often that happened on the three logged journeys
  before the engine is designed; a re-bank at the film's end (all fetched) is counted apart and does not count toward
  it. At home and in hotels, after a rise to 720p or above (depth 256 s or less), a deep 480p buffer is full at once:
  the case the re-bank fits best.
- **Today's re-bank cannot run under the gear.** It raises `minAutoBitrate` for hls.js's ABR to obey, reads the floor
  hold, the curve, the cap and a headroom window (`rebank.js:49-97`), and runs only with the film bank off. Under the
  gear hls.js plays a manual level and has no ABR to steer, and none of those inputs is the gear's.

## Terms

As `gearing-plan.md` ("Terms"): rung c, δ(c), r(c), W, B, γ, h, Φ, K, E, T, D(c, t), the plan (a, b, f), the safety
net, the slump, Now and the near term. File references are to main at `082289a3` (#451, G5a merged) unless named.
New here:

- **The target c\*:** the plan's lower rung a (the rung the plan can afford alone; a single-rung plan's rung). Never a
  floor rung, by id (`FLOOR_IDS`, `gear.js:268`): a 240p or 352p target is refused.
- **Low film:** fragments in hls.js's buffer (`banked`, from `FRAG_BUFFERED`, `hlsjsEngine.js:330, 841-850`) whose
  level is below c\* in the ascending ladder.
- **The cut floor E°(c):** the gear's end target without the film's-end term, `min(END_MAX_S, D(c) −
  END_DEPTH_MARGIN_S)` (`endReserveS`, `gear.js:10-12, 51-53`): 300 s at 480p and below (D 480), 226 s at 720p (D
  256), about 100 s at 1080p (D 130). A candidate rung always has E° ≥ K (`isCandidate`, `gear.js:55-57`).
- **The cut x:** the start of the first low fragment at or after playhead + E°(c\*). **h′** = x − playhead, the film
  that stays. **hls.js's buffered end**, wherever used, is the end of the `video.buffered` range holding the playhead,
  as `bankedAhead` reads it (bridging holes up to `HOLE_S`, `buffered.js:4`). **oldEnd** is it at the flush.
- **U**, the low seconds in [x, oldEnd): what the re-bank replaces. **F** = oldEnd − x: what it flushes. F − U is film
  at c\* fetched again (wasted bytes, not wasted quality).
- **lastStart:** the start of the segment the server's playhead stands on, mirrored from `follow`
  (`SessionManager.java:416-422`): it moves to any newer media segment asked of the server by any fetcher (hls.js's
  loader or the bank's front), and back only to a request more than 2 minutes behind it; and to the requested segment
  on every restart, backwards included (`ensureReaching` sets the playhead there, :458).
- **Idle (full, topping up at playing pace).** hls.js fetches whenever its buffer is under the level's depth
  (`stream-controller.ts:318-321`), and 240p, 360p and 480p all have D 480 (`hlsjsEngine.js:116-121`), so a full
  buffer on the train is topped up one fragment at a time as it plays and is never silent for long. Idle is:
  - **no media fragment in flight now** (`loadingFrag`), and **every media fragment requested in the last
    `REBANK_IDLE_S` = 30 s began with `bankedAhead` ≥ D(level) − δ − w(level)**, over a window at least 30 s old (a
    start, a seek, a reconnect or a rebuild empties it); or all the film fetched (`oldEnd ≥ duration − 0.5`);
  - `banked`'s last end agreeing with the buffered end (the island race, below);
  - hls.js able to load media: `levels[c*].details` loaded and no playlist load in flight or retrying (a level not
    loaded leaves hls.js in `WAITING_LEVEL`, `stream-controller.ts:298-311`; playlist failures are no evidence,
    `attemptLoader.js:60-63`), else `'playlist'`.

  **Why that bound:** a top-up starts as soon as h dips under D and lands w later, at about D − w + δ on a link that
  keeps pace; a request that begins more than a fragment and its wall time under D is hls.js catching up, not topping
  up. 30 s is about seven top-ups of 4 s fragments. A window with no request at all (after a rise to a rung with a
  smaller D, example C) passes. Today's re-bank asks the same once per tick, film ahead ≥ 470 s and nothing in flight
  (`rebank.js:13, 67`). A step finds nothing in flight with a chance of about 1 − w/δ (about half in example A).
  **The island race:** `banked` gets each fragment in the `FRAG_BUFFERED` handler that also clears `loadingFrag`, so
  with nothing in flight `banked` is current; `loadingFrag` is also cleared by an emergency abort and a fragment
  error, after which an append may have been partial, so `banked`'s last end must sit within a tolerance of the
  buffered end (the tolerance is measured in the pane, else `HOLE_S`; checklist).
  **All fetched** (the film's end) is a re-bank of its own kind (example F): the analysis, the proof and G0 count it
  apart, never in their minimum counts or thresholds.

## The mechanism: a flush to the end

**Settled by the spike** (`patch-rebank-plan.md`, "Spike in the browser pane"): a flush of the middle of the buffer
is rejected (hls.js refetched the tail itself, or left a 0.08 s hole and sat idle with 30 s missing); a flush to the
end, `BUFFER_FLUSHING { startOffset: x, endOffset: Infinity, type: null }`, came back as one range each time. So the
re-bank cannot replace low film in place. It flushes, and hls.js fetches again at the level the gear writes.

**What hls.js does** (1.7.4, `node_modules/hls.js/src`): with `type` null the remove is queued on every SourceBuffer
(`buffer-controller.ts:1170-1187`) and answered by one `BUFFER_FLUSHED` per type (`:1153`), or `{ start: 0, end: 0,
error }` on failure (`:1155-1165`); on it `detectEvictedFragments` drops the flushed fragments and an `ENDED` state is
reset to `IDLE` (`base-stream-controller.ts:2371-2389`); the next level loaded is the manual level
(`stream-controller.ts:262, 298`; `level-controller.ts:675-681`); the refill stops at D(c)
(`stream-controller.ts:318-321`). The engine's handling of all this is in the checklist.

**What the server does** (`SessionManager.java`, mirrored for the rig by `scripts/replay/playhead.mjs`). One encoder
run makes every rung at once. The server's playhead is the newest segment asked for (`follow`, :416-422). The sweep
(`maintain`, :353-369, every 2 s) stops a run whose newest segment is more than 3 minutes past that playhead
(`tooFarAhead`, :504-507) and deletes, at every rung, the whole segments that start more than 2 minutes before it
(`deleteBehind`, :538-548). A request for a segment not complete goes to `ensureReaching` (:448-470): a running run
that began at or before it and is no more than 10 segments short of it is waited for (:452-455); otherwise the old run
is stopped first and a new one started there (:456-458), and `startRun` (:473-493) deletes every rung from that
segment to the part's end. A request waits at most 6 s (`WAIT_MAX`, :239-240), then gets 503 with Retry-After 1. With
hls.js topping up at playing pace, the encoder runs 3 minutes ahead and stops (`tooFarAhead`, :362, 504-507;
`cleanPartial` deletes the segment it was writing, :514-536), and a later request past its last complete segment
starts it again (:448-460): the gear alone pays that too. **A climb pays it every 180 s of film:** a refill fetching
faster than playing speed reaches the stopped run's end after about 180 s of film and restarts it. Those restarts are
the re-bank's (two more in example A) and are charged (below).
- **The deletion edge:** segments starting before about lastStart − 120 are gone. **The restart is charged when x <
  lastStart + δ − 120**: one more top-up can start before the flush takes effect and move the edge a fragment on;
  at the segment straddling the edge this charges one that was kept, the safe direction.
  After a bank release lastStart can be up to `RELEASE_WITHIN_S` = 100 s past oldEnd (`hlsjsEngine.js:69,
  1179-1184`), which is why it is the server's playhead, not hls.js's.
- **Path 1, the usual one.** The request for sn(x) moves the playhead back to x; the run began after x (or has
  stopped), so it is stopped and one started at x (no race: the old run is always stopped first). `complete()` counts
  segment n only once n + 1 exists (:434), so the request waits for the start-up and two segments' encoding; past
  `WAIT_MAX` it gets one 503 and hls.js retries a second later.
- **`REBANK_RESTART_S` = 20 s, sized from path 1:** the start-up + 8 s over the encoder's speed (0.4 s at the about
  19× the rig quotes for 480p, `drive.mjs:17-18`), pushed to at least 7 s by a 503 and its retry once it passes 6 s
  (and to 14 s by a second one past 13 s), + one fragment's transfer (about 1.6 s at 480p on A's link). At a 10 s
  start-up that is about 12 s; 20 s covers a start-up up to about 18 s. The real start-up is not measured
  (`drive.mjs:20-21`); the proof runs at a pessimistic 10 s.
- **Path 2 is unreachable at 19×.** It needs a live run that began at or before x and is still within 10 segments of
  it (`ensureReaching`, :452-455), but at 19× a run is 180 s ahead and stopped within seconds; only an encoder slower
  than hls.js's fetch could meet it, and then its dead time is 7 s + the start-up + 8 s over the speed, over 15 s
  plus the start-up below 1×.
- **What is charged** (decision 2), in both simulations from h′, never in the keep path from h: **one fragment's
  wall time w at the start, always** (hls.js may first ask again for sn(x) − 1, and the flush itself takes time; a
  fixed charge rather than an input from the pane check, so R1 needs nothing measured);
  `REBANK_RESTART_S` at the start when x < lastStart + δ − 120 **or the session may have expired** (below), paid as
  wall time from the first live supply instant at or after 0. **The start's w is paid after it as one fragment's
  work through `landingTime`**, so a dead span stretches it as it stretches any fetch (a stretch starting 0.1 s in
  delays it to the span's end plus w − 0.1). The start charge may run on through a later span: it is the server's
  start-up, which goes on while the link is dead once the request has arrived, and the start w and every landing
  after it still wait for live supply, so nothing lands earlier than it could; then further restarts **until p first reaches D** (checked on a landing before a restart that falls
  due on the same landing), the first after 180 s
  of film past x for a charged cut (its new run starts at x), or after max(0, min(lastStart, oldEnd) − x) for an uncharged one (the
  stopped run's end lies anywhere in [lastStart, lastStart + 180], `tooFarAhead`, :504-507), then one every 180 s of
  film. **A restart due inside a dead span** does not overlap it: the server restarts only when the request reaches
  it (:448-460), so it costs `REBANK_RESTART_S` from the first live supply instant at or after the time it is due.
- **Session expiry.** `maintain` expires a session idle for `cinefilm.transcode.expiry` (10 minutes,
  `application.properties:159`; `SessionManager.java:355-357`) and destroys its folder; idle counts from
  `lastRequest`, set by `require()` when a request arrives (:406-412). A request after that is a rebuild plus a
  start-up, charged as one restart. So R1 takes **`lastRequestAgeS`: the age, from its send time, of the last media
  request from either fetcher (hls.js or the bank) that got any HTTP status** (a 200, a 503 or another). Playlist
  requests are left out: on VOD hls.js does not refresh a loaded playlist, and leaving them out can only make the age
  larger, which over-charges (the safe side). The threshold is expiry − `EXPIRY_MARGIN_S` = 540 s (60 s: the 5 s
  step, the sweep's 2 s grain and the time from a request's send to its arrival, rounded up); R1 passes it to
  `simulate` as **`expiryS`**, so `gear.js` holds no constant of its own. The cut is charged whenever
  `lastRequestAgeS` ≥ 540, whatever x. In `simulate`, idle runs from the send of the last fetch that began on live
  supply (before the first, from `lastRequestAgeS` ago; **a restarted fetch's send is the time its restart fell
  due**, not the end of the 20 s pause, so the margin's three reasons cover everything) to the end of each dead span; when it reaches 540 s, **the
  fetch live at the span's end** is charged one restart from that end: the next fetch begun, or a fetch begun before
  the span that lands after it (its landing runs straight through the span, so the charge is added to it). Expiry
  charges do not stop when p reaches D: the server destroys the session whatever the buffer. The rig models it
  (`--session-expiry 10`, `drive.mjs`).
- **Cutting only where the server still holds the film** (x ≥ lastStart + δ − 120, no restart) is rejected: in
  example A it would reach 40 of the 100 low seconds.
- **After a restart the encoder bounds the refill:** every refill fragment is encoded anew and arrives no faster than
  the encoder makes it. **Assumed: the encoder's speed exceeds γ(c\*)**, as measured at 19× at 480p
  (`drive.mjs:17-18`); the higher hotel rungs' speeds are not measured. The rig models it (`--encoder`); the pane has
  no server; the proof checks it (checklist).
- The restart's `completed` attempts would read as a slow link; the bounded relabel that prevents it is in the
  checklist.

## Decisions (R1's, in full)

1. **Only while the link would otherwise idle.** The re-bank is considered at the gear's 5 s step (G4a1), after the
   plan is chosen and the level written, and only when hls.js is idle (Terms). While hls.js is fetching, every byte
   the re-bank spends is a byte of new film not fetched; while it is idle, the re-bank uses time the link would waste.

2. **The safety test is the gear's own simulation, from the film that stays.** A flush to the end leaves h′ in hand
   at once, and every fragment fetched after it is an ordinary landing. So the re-bank is safe exactly when the plan
   at c\* is feasible from h′, **against the keep the gear holds without the re-bank**:

       evaluateRung({ ...ladder[c*], lowest: ladder[0], hS: h′, keepFromHS: h, chargeS, startWallS: w, firstRestartFilmS, restartEveryFilmS: 180, restartS: REBANK_RESTART_S, expiryS: 540, lastRequestAgeS, kS, filmLeftS: Φ, horizonS: T })

   with the step's own ladder entries (each rung's depth, supply ahead and estimate, `evaluateRung`, `gear.js:218`),
   K (the train's 180 floor included, `trainKeepS`, `gear.js:428`) and T.
   - **The keep comes from the pre-flush h.** `evaluateRung` builds the lowest path M from the `hS` it simulates
     (`gear.js:233-235`), and the keep is about `min(K, M − w)`, with a 45 s floor while M ≥ 45 (`keepAt`,
     `gear.js:205-211`). Run from h′ alone, M falls with h′ and so does the keep: with a known stretch after the
     flush, the re-bank would pass against a keep it had itself lowered, which gearing decision 1.1 forbids ("No
     later objective lowers a keep"). So R1 adds **`keepFromHS`** to `evaluateRung`: the lowest rung's path, and from
     it M, the keep and λ, are simulated from `keepFromHS` (h); only the candidate's own p starts from `hS` (h′).
     Without the option nothing changes for the gear. Worked example G is the case.
   - **The candidate is always simulated on its own when `keepFromHS` is set.** `evaluateRung` reuses the lowest
     rung's simulation when the candidate is the lowest rung (`gear.js:234`); with `keepFromHS` that simulation starts
     from h, so a lowest-rung candidate would be judged from the wrong film in hand. With the option set, the candidate
     is simulated from h′ whatever its rung (only on a ladder whose lowest rung is not a floor id; tested).
   - **The restarts' charge is explicit:** R1 adds to `simulate` (`gear.js:147`) an optional restart schedule, off
     by default, with the restart's cost an option, **`restartS`** (R1 passes `REBANK_RESTART_S`, so `gear.js`
     imports nothing from `gearRebank.js`): **`startWallS`** (one fragment's w, always), **`chargeS`** (`restartS`
     at the start when x < lastStart + δ − 120 or `lastRequestAgeS` ≥ `expiryS`, else 0), `chargeS` paid as wall time
     from the first live supply instant at or after 0 and `startWallS` then paid as one fragment's work through
     `landingTime` (a dead span stretches it); **`expiryS`** (the threshold, 540, passed by R1) and **`lastRequestAgeS`**
     (a restart for the fetch live at the end of a dead span that brings idle, from the last send on live supply, to
     `expiryS`; "Session expiry"); **`firstRestartFilmS`** (180 for a charged cut, max(0, min(lastStart, oldEnd) − x)
     for an uncharged one) and **`restartEveryFilmS`** (180), each restart costing `REBANK_RESTART_S` from the first
     live supply instant at or after it is due, and **none after p first reaches D**, even if a stretch later takes
     it under D ("What the server does"); **p reaching D is checked on a landing before a restart that falls due on
     that same landing** (example C). `evaluateRung` applies it to the candidate's simulation from `hS` (h′) only, never to the lowest
     path from `keepFromHS` (h), so the charge never lowers the keep it is held to; R1's own M′ (below) is simulated
     with it, the lowest rung's own w as its `startWallS`.
   - **And the lowest rung must keep the pre-flush keep too** (`'loss'`). With M′ the lowest path from h′ and
     `keep_h(t)` the keep from h, the re-bank is refused when M′(t) < keep_h(t) at any of the lowest rung's test
     points, or m′ < min(K, m). (These cover a stall from h′ that h did not have: m′ < 0 ≤ min(K, m) whenever m ≥ 0.
     A plain "m′ ≥ m" cannot be the rule: `lowestPath`'s running minimum starts at its `hS`, `gear.js:187-201`, so
     m′ ≤ h′ < m from a full buffer and every re-bank would be refused.) Examples A, C and F pass it; G does not.
   - E at T is the same; stretches in view are dead in the supply ahead as for any plan. The refetched film is film
     gained from h′, not from h, so the re-bank's bytes are charged by construction; the restart schedule is the only
     new term in `simulate`.
   - **The refill is held at c\*.** R1 adds one pure function, **`heldPlan(plan, hold)`**, used wherever the gear's
     plan becomes a written level (G4a1's level writes call it): while a refill is held at c\*, any plan above c\*
     writes c\*, and a fall passes through. Without it a single-rung plan that rose during the refill would fetch the
     refill above the rung that was tested.
   - **A pair is tested at a alone, and held there.** While the plan is a pair (a, b, f), c\* is a, and the refill
     would otherwise run at the mix's rungs, b among them. R1 adds a **`holdA`** flag to gearMix's `nextRung` (G3),
     the same rule for pairs.
     **One rule: while held, the mix's run state changes only by a fall.** A fall runs `adoptPair` as now
     (`adoptPair` in `gearMix.js` on `feat/gear-mix`, whose head moves; cited by name: a fresh a-run of the lower pair); **a rise is refused while held**: the
     pair and state stay, and c\* is written. `nextRung` never starts a b-run while held, and the engine does not add
     the refill's landings to the run. At the refill's end the mix resumes from the state as it stood or as a fall set
     it, and a rise is taken at the next step. **A fall during the hold:** the new pair's a is written and its
     first landing below c\* in [x, oldEnd) cuts the re-bank, which ends the hold. A b-run already under way refuses
     (`'brun'`). **The floor pair whose floor test has passed is left alone:** `nextRung` writes its b, 360p, steady
     (`nextRung`'s floor branch), and the hold does not touch that branch. (Refusing every pair is rejected: above 480p the
     plan is usually a pair, so c\* above 480p would be unreachable in hotels.)

3. **How far ahead: never under the gear's own end target.** x ≥ playhead + E°(c\*). The gear steers h toward E at a
   mix and accepts that reserve (gearing "Risks", owner: accepted); the re-bank never takes h lower than that, even
   where the simulation alone would allow it (K + w on the train is about 185 s, E° is 300). This also makes the
   cut floor 300 s at 480p and below, today's `REBANK_KEEP_S` (`rebank.js:15`). **Owner question 1.**

4. **Which film, and to what.**
   - **The cut:** the first low fragment at or after playhead + E°(c\*); film at or above c\* before it stays.
   - **Straight to the gear's rung**, as the owner decided for today's re-bank ("straight up"): the refill is fetched
     at whatever the gear writes after the flush: c\* while held (a rise waits for the refill's end), a lower rung on
     a fall (a cut).
   - **Nothing better is thrown away:** any banked fragment above c\* in [x, oldEnd) refuses (`'better'`). Film at c\*
     after x is flushed and fetched again (F − U).
   - **Worth a flush:** U ≥ `REBANK_MIN_GAIN_S` = 30 s (`'small'`).
   - **Above 480p only if the hotel replay shows it** (question 4, answered: conditional): R1 takes an input
     **`aboveBaseAllowed`**, default false, set at R5 only if the proof's `jitter:6000:0.3` hotel replay shows at least
     one taken above-480p re-bank and passes every line (the proof's hotel runs set it true). Allowed, the same rule
     with that rung's D and E°; not allowed, a c\* above `champagneBase` is refused (`'above480'`). The train cap keeps
     c\* at or below `champagneBase` there either way.

5. **When not** (each a refusal reason; all inputs plain, so all of it is R1's pure function):
   - not Auto, `levelRule` not `'gear'`, or `rebankRule` not `'gear'`;
   - not idle (Terms), or `'playlist'`;
   - the film bank `on`, `turningOff` or `releasing`, or **needed** (G2b) at this step: no film is spare then
     (gearing decision 7);
   - the safety net in force, or within `REBANK_SETTLE_S` = 60 s of its exit, a start, a seek, a reconnect or a rebuild;
   - the estimate unusable, or under `MID_S` (180 s, `linkSupply.js:11`) of active time: **`activeSeconds()`, the
     running total of each evidence attempt's wait plus transfer on the current network generation** (R2a's getter;
     an input here);
   - a slump standing, or a near term at c\*; hls.js's depth cut (gearing decision 4);
   - within `REBANK_GAP_S` = 300 s of the last re-bank's end by anything but a seek (a flush is irreversible; a link
     that rises and falls would otherwise flush at each rise);
   - a re-bank under way; a b-run under way (`'brun'`);
   - c\* a floor rung by id, or above `champagneBase` with `aboveBaseAllowed` false (`'above480'`, decision 4); no low film at or after playhead + E°; `'better'`; `'small'`;
   - `'keep'` or `'loss'` (decision 2).

## Worked examples (each an R1 test; invented numbers, 4 s fragments, W 0.5 s)

**A. Train, the main case.** 480p at 1,220 kbit/s, D 480, so E° 300. K 180. The estimate's B 3,000 kbit/s (after
caution): `γ(480p) = 4 / (0.5 + 4 × 1,220 / 3,000) = 1.88`. No stretch in view, T 900, Φ 3,000. hls.js full:
topping up at playing pace, every request of the last 30 s begun at h ≥ 476 (≥ D − δ − w = 480 − 4 − 2.1 ≈ 473.9),
nothing in flight, h = 480 (a top-up has just landed; lastStart 476). In hand: [0, 260) 480p, [260, 340) 240p,
[340, 400) 360p, [400, 480) 480p.
- x = 300 (the first low fragment at or after 300; the 240p at [260, 300) stays). h′ = 300.
- No film above 480p after x. U = 40 + 60 = 100 ≥ 30. F = 180 s, about 27 MB at 480p, of which 80 s at 480p fetched
  again. x = 300 < lastStart + δ − 120 = 360: the server has deleted that film, so a restart, charged 20 s.
- From h′ 300, p falls through the restart and the start's w to about 277.9, then rises 0.88 s a second; after each
  180 s of film (95.7 s of wall time) another 20 s restart, D at about 340 s (no third). Its least test point is
  about 277.9 − 2.1 = 275.7 ≥ K; at T p = 480 ≥ E 300. **Feasible: flush.** The 180 s are back about
  22.1 + 180 / 1.88 ≈ 117.8 s after the flush (h then about 362); 100 s of 240p and 360p become 480p on screen, 40 s of
  240p remain.

**B. The same, a known stretch ahead.** A 230 s dead stretch starting 120 s from now. From h′ 300, p is about
362 when the second restart falls due at about 117.8 s (live then, so it runs on into the stretch), about 360 at the
stretch, about 128 after it: under K 180. **Infeasible: no
re-bank.** Without it the gear keeps 480 at the stretch and leaves it with about 250.

**C. Hotel, 720p, a pair** (with `aboveBaseAllowed` true; false, the default, refuses it `'above480'`). 720p at 2,840 kbit/s, D 256, so E° 226; K 90; link 6 Mbit/s. The gear has just risen
from 480p to the plan (720p, 1080p) with f about 0.5, h = 478, all of it 480p; c\* = 720p. hls.js is idle: 478 is past
both levels' depth (720p's 256, 1080p's 130), so nothing has been asked for in the 30 s since the rise. x = 228,
h′ = 228, U = F = 250; lastStart 474, and 228 < 474 + 4 − 120, so a restart. On the cautious 4,800 kbit/s,
`γ(720p) = 4 / (0.5 + 4 × 2,840 / 4,800) = 1.40`, w ≈ 2.86: from 228, p falls to about 205 through the restart and the start's w, then rises
0.40 s a second and first reaches 256 (about 256.1) on the 45th landing, about 151.9 s after the flush: 180 s of
film, the very landing on which the first further restart falls due. p reaching D is checked first (decision 2), so
no restart is charged (0 restarts; checked the other way round, one would be charged there); p holds at 256; its least point is about 202.3 ≥ K. 720p alone is feasible,
and alone is what is tested: the mix is held at 720p through the refill (`holdA`). **Flush:** 250 s of 480p are
fetched again at 720p instead of the link idling about 222 s while they play. h settles at 256 rather than 478, the
reserve the gear itself keeps at 720p; the mix resumes at the refill's end. Without decision 3 the cut could be at
K + w (about 93 s).

**D. Not worth it.** As A, but the only low film is one 4 s 360p fragment at [320, 324). U = 4 < 30: `'small'`.

**E. Better film after the patch.** As A, but [420, 440) is 720p fetched at a hotel before a fall: `'better'`.

**F. The end of the film.** Φ = 380, all fetched (hls.js ended), h = 380 < D, film [312, 380) at 360p, the gear at
480p. Idle (all fetched). x = 312, h′ = 312, U = 68 ≥ 30, F = 68. From 312 the plan fetches 68 s and nothing more; the cut is uncharged, so a further restart is charged after
min(376, 380) − 312 = 64 s of film (the rule errs safe: a finished part needs none), and the least point is about 307.7 (the start's w included);
its test points keep min(K, Φ − t) (gearing decision 4). lastStart 376 and x = 312 ≥ 376 + 4 − 120, so the server still
holds it: no first restart. Feasible: flush, **an end-of-film re-bank**, counted apart; hls.js leaves `ENDED` on the flush
(`base-stream-controller.ts:2386`).

**G. The keep stays the pre-flush keep** (its own inputs; A's link would give 240p `γ = 4 / (0.5 + 0.432) ≈ 4.29` and
show nothing). Train. Every rung: 4 s fragments, W 1.0 s, B 4,000 kbit/s after caution (a link with a slow first
byte). 240p at 324 kbit/s: `γ = 4 / (1.0 + 0.324) = 3.02`, w 1.32 s; 360p at 700: γ 2.35; 480p at 1,220:
`γ = 4 / (1.0 + 1.22) = 1.80`, w 2.22 s. D 480 on each, E° 300, K 180, Φ 3,000. h 480, hls.js full as in A
(lastStart 476); in hand 480p but [360, 460) at 240p; the gear at 480p, so x 360, h′ 360, U 100. x = 360 is not under
476 + 4 − 120 = 360: **an uncharged cut**, its first further restart after min(476, 480) − 360 = 116 s of film. A known
stretch, dead for 200 s, **starts now** (the train is entering it), so T = 1,100. The start's w and both
simulations' first fragments wait for the stretch's end (decision 2).
- **Without the flush** (h 480): the lowest rung's first test point after the stretch is 480 − 200 − 1.32 ≈ 278.7 = M,
  so the keep there is `min(180, 278.7 − 2.22)` = 180. 480p's is 480 − 200 − 2.22 ≈ 277.8: the gear's own plan passes.
- **Run from h′ 360 alone** (the mutant that ignores `keepFromHS`; `evaluateRung`'s lowest path is then simulated
  from h′ **uncharged**, without the start's w, which only the candidate pays): M′ = 360 − 200 − 1.32 ≈ 158.7, so
  the keep is `min(180, 158.7 − 2.22)` ≈ 156.5. 480p's first test point is 360 − 200 − 2 × 2.22 ≈ 155.6 < 156.5:
  **refused too, by 0.9 s.** So in G the verdict does not show the bug; **the keep does** (180 against 156.5).
  This is general: with a stretch that starts now, or anywhere inside the start's w (which a span stretches,
  decision 2), the candidate's first point after it trails the uncharged lowest
  path by 2w(c\*) − w(lowest), so it fails whenever the keep is under K; a wrong verdict from h′ alone needs the
  keep held up by the 45 s floor or cut by the film's-end room, and with w(lowest) < w(c\*) even the floor cannot
  give one (it needs 45 + 2w(c\*) − w(lowest) ≤ M′ < 45 + w(c\*), an empty range). The R1 test therefore defines the
  mutant explicitly and asserts the keep, not only the verdict (R1, Tests). After the first point p climbs at 0.80 s
  a second less 20 s at each of five further restarts (at 116, 296, 476, 656 and 836 s of film), first reaches D at
  about 831 s and is 480 at T (≥ E 300). (200 s of stretch is far from expiry: no expiry charge.)
- **With `keepFromHS` 480:** the keep is 180 and 155.6 < 180: **refused (`'keep'`)**, short by 24.4 s. The lowest-rung check refuses
  it too: `lossCheck`'s M′ (charged, the lowest rung's own w as `startWallS`) is 360 − 200 − 2 × 1.32 ≈ 157.4,
  under `keep_h` 180 after the stretch, and m′ ≈ 157.4 < min(K, m) = 180 (`'loss'`).
- In A, by contrast, M′ stays at about 278.1 (no stretch; the restart and w charged), above `keep_h` 180 at every
  test point, and m′ ≈ 278.1 ≥ 180: the check passes; likewise C (M′ ≈ 206.5 ≥ min(90, m)) and F (M′ ≈ 312 − 2 × 0.93 ≈ 310.1, the lowest rung's own w twice, against
  `min(K, Φ − t)`).

## Order

Parked (see "Status"): G0 and the steps after it wait for the gear to be unparked.

A PR may be built beside another only when they share no file (`CLAUDE.md` step 7).
1. **R1** after G2b and G3 merge (G2a2 is merged, #449): it edits `gear.js`, which G2b also edits, and `gearMix.js`,
   which G3 adds. **Before R1 is branched,** the planner checks every open gearing PR's file list for `gear.js` and
   `gearMix.js` (`under45AtS`, gearing decision 8, names no file and may land in `gear.js`); R1 waits for any that
   touch them.
2. **G0's clock requirement** lands with G5c (below), before the gearing proof's runs.
3. **G0** after R1 and the gearing proof's journey runs.
4. **R2 design and review**, only if G0 passes: the detailed design of R2a, R2b1, R2b2, R3, R4 and the proof, from
   the checklist below, written into this plan and reviewed adversarially (against hls.js 1.7.4 and
   `SessionManager.java`) before any of them is briefed.
5. Then R2a → R2b1 → R2b2, R3 (beside them), R4, the proof, R5 on the owner's yes, and the deletions after question 2.

## R1, the decision (full)

**Files:** `frontend/src/player/gearRebank.js` (new, pure: `rebankChoice`, `lossCheck`, `heldPlan` and the
constants) and its test; `gear.js`
(`keepFromHS` on `evaluateRung`, the restart schedule on `simulate`) and its test; `gearMix.js` (`holdA` on
`nextRung`) and its test. ~190 lines of code: **about 700 changed; briefed at 1,200.** **Pre-agreed split** if it nears
1,500: **R1a**, the options in `gear.js` and `gearMix.js` with their tests, then **R1b**, `gearRebank.js`. Returns `{ cutS, lowS, flushS, chargeS, allFetched }` or `{ no }`, `no` being **the first reason in decision 5's
order** (the cheap gates first, then `'better'` and `'small'`, then `'keep'`, then `'loss'`); `lossCheck` is exported
so `'loss'` is tested on its own for A, C, F and G. `chargeS` is the restart charge paid at the cut's start (20 for a charged cut or an uncharged one restarting at once, else 0). `heldPlan` writes c\* only when the plan's lower rung is above
c\*; a pair whose a is c\* is left to `holdA`.

**Tests:**
- worked examples A–G exactly: A flushes at 300 with U 100 and F 180, its least point about 275.7 with the restart and w
  charged; B `'keep'`; C (the pair (720p, 1080p)) both ways: `aboveBaseAllowed` true, it flushes at 228 with c\* 720p;
  false (the default), `'above480'`; D `'small'`; E `'better'`; F flushes at 312, `allFetched`; G `'keep'` (its failing point's keep 180,
  p about 155.6) and `lossCheck` `'loss'` (M′ about 157.4), an uncharged cut with five further restarts and p first
  at D about 831 s; **the mutant that ignores `keepFromHS`,** defined in the test as `evaluateRung` from h′ with the
  lowest path uncharged: its failing point's keep about 156.5 (short 0.9 s), so asserting the keep 180 fails it;
  C with 0 restarts;
- **`'loss'`:** A, C and F pass it; each of its two conditions failing alone in its own case (M′ under `keep_h` at
  one test point only; m′ under min(K, m) only);
- **`keepFromHS`:** a lowest-rung candidate simulated from h′, not reusing the lowest path from h (a two-rung ladder
  of non-floor ids, c\* its lowest, feasible from h and infeasible from h′: refused); `evaluateRung` with neither new
  option unchanged (the gear's own tests untouched and green); the candidate's p simulated from h′, not h;
- **`chargeS`:** charged at x = lastStart + δ − 120.1 and not at lastStart + δ − 120; a case feasible without the charge and
  refused with it; **the further restarts:** the first falls due on the landing that brings film fetched past x to
  `firstRestartFilmS` (180: the 45th landing; 180.1: the 46th); on a landing where p reaches D and a restart falls
  due, none charged (C); none after p first
  reaches D (a case where p reaches D, falls in a stretch and climbs again: no restart charged), and a case feasible with the first charge alone and refused with one more 20 s after the first 180 s of
  film (a known stretch starting just after it); **an uncharged cut:** feasible with the first further restart at
  x + 180 and refused with it at min(lastStart, oldEnd) − x (the rule's); lastStart reset by a restart to an earlier
  segment (`SessionManager.java:458`); **a restart due inside a stretch that starts now** charged
  from the stretch's end (G's link, a charged cut at h′ 300 instead: first points 75.56 and 77.34, not 95.56 and 97.34); **the start's w**
  charged on both h′ simulations and never on the path from h; **expiry:** a cut with `lastRequestAgeS` 539.9
  uncharged and 540 charged, whatever x; `lastRequestAgeS` 340 and a 200 s dead span starting now charging the first
  fetch after it, and 339.9 not; a fetch begun on live supply just before a dead span and landing after it charged
  when the span ends 540 s after its send, and not at 539.9; an expiry charge after p reached D still made; a dead span starting right after a restart's 20 s pause charged
  when it ends 540 s after the time the restart fell due (a span of 520 s), and not at 519.9; **the start's w
  through `landingTime`:** a stretch starting 0.1 s in, and the candidate's first point after it the full w (2.22 s on
  G's link) under the same run without the start's w, not 0.1 s as a wall-time charge would give; **on the h′ simulations only:** a case where the keep from h holds K uncharged and the charged
  candidate falls under it, refused, the same evaluation with the lowest path charged too shows a lower keep at the failing point;
- **`heldPlan`:** a single-rung plan rising above c\* while held writes c\*; a pair rising while held writes c\*;
  a fall passes through; no hold, the plan unchanged;
- **`holdA`:** while set, `nextRung` returns the pair's a and never starts a b-run, the state unchanged on the same
  pair; a fall while set resets to a fresh a-run of the lower pair and returns its a; a rise while set refused (pair and
  state unchanged, c\* returned); on clearing, the next call goes on from the state as left; the floor pair with its test passed still
  returns its b while set; a pair at f 0.06 tested at a alone and taken; a b-run under way `'brun'`;
- **the cut:** a fragment starting at playhead + E° − 0.1 skipped and one at exactly + E° taken; U 29.9 refused and
  30 taken; banked out of start order; c\* 240p and 352p refused by id;
- **idle:** a 30 s window of top-ups all begun at D − δ − w taken and one at D − δ − w − 0.1 refused; a window 29.9 s
  old refused; a window with no request taken; a fragment in flight refused; `banked`'s last end outside the
  tolerance refused and inside taken; all fetched taken with h under D and marked; `'playlist'` refused;
- each gate of decision 5 refusing on its own with its reason, its boundary beside it (`activeSeconds()` 179.9 and 180;
  settle 59.9 and 60; the gap 299.9 and 300 after a done, a cut, a reconnect-, a rebuild- and a net-ended re-bank
  alike, and none after a seek); the train's K 180 used, not the estimate's K.

## G0, the go/no-go gate (full)

**What it answers:** how much low film the re-bank would have replaced on the three logged journeys under the gear,
before anything after R1 is designed.

**The clock join (a requirement on G5c).** The chart's `atMs` is `performance.now()` shifted by `curveOffsetMs`
(`useStream.js:326-328, 370`), while `requests.json`'s `ms` is the stand-in's `Date.now() − t0` (`standin.mjs:142,
229`): the two cannot be joined. **G5c** (the rig's side of the gear's chart) adds, in `collectCurve`
(`scripts/replay/curve.mjs:31-39`), a `rigMs` stamp on each step from `standIn.clockMs()`, passed in at
`drive.mjs:804`, written to `curve.jsonl` beside the step. If G5c ships without it, **G0 runs on the offset fit** the gearing plan names (the
shift that best matches the chart's `filmAheadS` against `samples.json`'s film ahead on the rig's clock, per run),
with its residual reported as a limit; a residual over one 5 s step widens the reading's margin (below).

**The script**, the planner's own, kept outside the repository like the records. It calls **R1's `rebankChoice`** at
every 5 s step of the gearing proof's three journey runs (`'gear'`, with their maps), on inputs rebuilt from the run:
1. **steps left out:** `bankState` `on` or `turningOff` (`filmAheadS` then counts the store's copies,
   `hlsjsEngine.js:1027`); `bankNeeded` (the chart logs it); steps whose level written is the pair's b (`'brun'`).
   The chart has no `releasing` (`BANK_STATES`, `curveStep.js:20`): those steps are allowed (the side that favours
   the re-bank);
2. **in hand:** from the media requests of `requests.json` only (each fragment served: its `ms`, `sn` and rung;
   never playlists or init segments), the newest rung fetched for each `sn` past the playhead of the 5 s samples;
   the server model (lastStart by `follow`'s rule and the restart reset) driven by each request's `servedMs` when
   present (the time a request sent into a dead link reached the stand-in), else its `ms`; aborted `deferred`
   records left out (they never reached it; counting them in lastStart would raise it, charge more cuts and so
   disfavour the re-bank, against the one-sided reading); **expiry** resets taken from the stand-in's `rebuilt`
   marks (`standin.mjs:548-556, 595-600`; the rig runs `--session-expiry 10`), not modelled again; each step given
   `lastRequestAgeS` from the send `ms` of its last media request that got any status;
3. **idle:** the Terms rule on the same requests, nothing open at the step, all-fetched steps counted apart. h at each
   request's start is taken on the **favourable bracket**: the largest value consistent with the 5 s samples' playhead
   on either side and the served fragments' completions (`ms` + `doneMs`, contiguous `sn` from the playhead), so a
   top-up is never judged lower than it may have been;
4. **the gates the chart can show:** the safety net and settle; a slump or a near term at c\* (`slumpS`, `nowWaitS`,
   `nowKbps` on G5b's step); the depth cut (`depthCut`); `MID_S`, with active time rebuilt as `activeSeconds()` sums it, from every attempt in
   `requests.json` (on the rig every attempt reaches the stand-in): each attempt's span from arrival to `doneMs` (or
   its abort) since the run's start or its last network change, counted when its cause is evidence
   (`EVIDENCE_CAUSES`, `linkSupply.js:29`: a 200, an abort, which may be a timeout or an abandon, and a non-503
   error, `failure`; a 503 is `retry-after` and left out) and dropped when it overlaps a known stretch or the minute after one (`linkSupply.js:7,
   121, 191`). An abort the stand-in cannot tell from a seek's or a flush's is counted, the side that favours the
   re-bank; `REBANK_GAP_S` from the script's own taken re-banks; U ≥ 30, `'better'`, `'keep'` and
   `'loss'` with the restarts' charge; after a taken step the script skips the refill (charge + F over γ) and the gap,
   since the gear-alone run did not flush;
5. **the link and stretches:** the chart has one estimate, at the rung written, and stretches without their need
   (`linkSupply.js:162-170`, `curveStep.js:5`). G0 approximates rather than log more, each time on the side that favours the re-bank
   where it can: each stretch's need is taken as its length, and the dead span is `max(end − start, need − K)`
   (`gear.js:92-95`), so that is the **shortest** dead span; r(c) is `averageBitrate` without the 1.08 wrap (smaller
   fragments, higher γ). **One approximation cannot be made one-sided:** that estimate's W and B stand for every rung
   (exact where c\* is the rung written; a lower rung's real B may be above or below it);
6. **the figure:** U of the taken steps, summed over the three runs; end-of-film re-banks reported beside it, not in it.

**Reading it.** Every approximation errs toward the re-bank but one, the shared estimate, which can err either way
(non-503 errors count as evidence because `EVIDENCE_CAUSES` includes `failure`, `linkSupply.js:29`: that is the
rule, not an approximation). So the figure is an upper bound up to that one, and it is read with a **20% margin** (30% when the clock comes from the offset fit with a residual
over one 5 s step): under 0.8 × the threshold is a no-go (the plan goes back to
the owner before "R2 design and review"); from 0.8 × to the threshold goes to the owner with the figure; at or over
it is a go to design R2 only: the proof's minimum counts remain the real test. **Threshold: owner question 5** (recommended 5
minutes over the three journeys). The figure, the end-of-film figure and the decision go in the proof note; R1 may
stay merged, unused, on a no-go.

## After G0: outline (designed in "R2 design and review")

**The R2 sizes are floors** (#310's simpler re-bank was 777 changed lines); R2b1 is likely over 1,000 and is
re-measured, and split if need be, in "R2 design and review".
- **R2a, the plumbing** (`linkSupply.js`: `activeSeconds()` and the exported cause name `rebank-restart`, not
  evidence; `useStream.js`: the playback-scoped gap time and `onRebank(kind, details)` passed to `health.rebank`, which
  ignores the second argument until R3; R2a does not touch `health.js`).
  After G4a1. ~75 code: about 260–300.
- **R2b1, the flush** (`hlsjsEngine.js`): the call at the gear's step, the idle window and lastStart, the flush, its
  own state and matcher, failed and timed-out flushes, the clamp, the store drop, endings while flushing, done, cut,
  ended; `rebankRule` default `'off'`. After R2a, R1, G0, G3, G4a2, G4b, G5b. About 600–700 (#310's simpler re-bank
  was 167 engine and 610 test lines).
- **R2b2, the rest of the engine** (`hlsjsEngine.js`; `scripts/replay/drive.mjs` for the per-run `aboveBaseAllowed`
  switch, which no rig option carries today, its mechanism chosen and sized in R2 design): settle, the gap and its memory, the bank turn-on deferral,
  `holdA` and `heldPlan` wiring (at G4a1's level writes), `onRebank` details, the bounded relabel and in-flight filter. After R2b1 and G5c (G5c also changes `drive.mjs`). About 420–500, plus the rig switch.
- **R3, the record** (`HealthDtos.java`, `HealthRules.java`, `health.js` (it owns `rebank(kind, details)`), `useHealthReport.js`,
  `scripts/replay/standin.mjs:65-71` (`REPORT_NUMBERS`), `foundation-plan.md`): `rebanksCut`, `rebankFlushedS`, `rebankLowS` (0 to
  2,000,000,000), `rebanksUndone` kept for old reports. After G5b (G5a merged, #451); beside R2 (no shared file). About 265–300.
- **R4, the chart and the analysis** (the gear's step, `curveStep.js`, `analyse.mjs`): `rebank`, `rebankCutS`,
  `rebankLowS`, `rebankFlushS`, `rebankNo`, `rebankAtMs`, `rebankAllFetched`; the per-re-bank listing. After R2b2
  and G5c. About 385–440.
- **R5, the flip** (`rebankRule` default `'gear'`, and the `aboveBaseAllowed` default true only if the proof's
  `jitter:6000:0.3` hotel line passed with a taken above-480p re-bank; "replaced by" lines in `patch-rebank-plan.md` and
  `step-up-bank-plan.md`). After the proof and the owner's yes. 50–150.
- **The proof** after R4 and G4c: both builds (`rebankRule 'off'` and R5's default) on the three journeys, home, two
  hotels (`jitter:3000:0.5`, `jitter:6000:0.3`, G5c's seed; only these two runs set `aboveBaseAllowed` true), and each journey with its map less its longest stretch.
- **The deletions, after R5 and question 2, serially:** X1a (the old re-bank's conditions on today's rules, ~500) →
  X1b (the old re-bank in the engine, ~960) → X1c (`rebank.js`, the rest, ~470) → X2a (the 480p hold, ~450) → X2b
  (the floor hold, ~970) → X3 (the step gate and the champagne ceiling but `champagneBase`, ~1,190) → X4a (the curve's
  ceiling, ~360) → M1, M2 (moves of kept bank tests to `'gear'`, measured) → X4b1, X4b2 (the bank's curve under
  `'caps'`, ~400 and ~1,000) → X4c (`linkWindow.js`, ~400) → X4d (`bufferCurve.js` but `mergeStretches`, ~950) → X5
  (the seams, ~600–900). Sizes measured on main `0c15838e`; every row re-measured after R5, regrouped then (question 3):
  deletion-only PRs adding 200 lines or fewer split over 3,000 changed, M1, M2 and any adding more over 1,500. Rollback by flip until X1a, a release rollback after.

### Requirements carried forward (checklist)

**The flush (R2b1)**
- [ ] Own state and matcher (`rebankFlush`, `isOwnFlush`), not today's `flushed`/`flushFrom` (X1b deletes them).
- [ ] Own event: `BUFFER_FLUSHED` with end Infinity and start within 0.5 s of x, **one per SourceBuffer type** of
      `BUFFER_CREATED` (`buffer-controller.ts:1153`); `filling` only when every type has answered.
- [ ] A failed flush: errored or 0/0 `BUFFER_FLUSHED` (`buffer-controller.ts:1155-1165`), e.g. the "while track
      ending" throw just after `BUFFER_EOS` (`:2218-2227`, example F): ended, gap started.
- [ ] `REBANK_FLUSH_TIMEOUT_S` = 5 s with no own event: as a failed flush; a late own event ignored.
- [ ] Endings while flushing (seek, reconnect, the net's entry): ended at once, store dropped then.
- [ ] **The clamp:** while the playhead is before x, the step gets `min(filmAheadNow(), x − currentTime)`. **While
      flushing it lifts only on the full own event** (every type); after an ending, when the buffered end is at or
      before x, at most 60 s; a seek to or past x lifts it (one event per type, `buffer-controller.ts:1153`).
- [ ] The store dropped from x (`store.dropAfter`, `segmentBank.js:153-157`) on the own event, else at the ending;
      `filmAheadNow` is `max(bankedAhead, store.filmAheadHeld)` (`hlsjsEngine.js:1027`).
- [ ] **The store past oldEnd after a release** (up to 100 s, `hlsjsEngine.js:69, 1179-1184`) is dropped with it, and
      **a finishing front still in flight** (`hlsjsEngine.js:243`) must not land a copy after the drop.
- [ ] lastStart a mirror of `follow` (`SessionManager.java:416-422`) and of every restart's reset (:458), fed by both fetchers (a release's front runs up to 100 s past oldEnd, `hlsjsEngine.js:69, 1179-1184`).
- [ ] `lastRequestAgeS` tracked from both fetchers' send times; only media requests that got a status count (200,
      503 or another); playlists left out; a request sent into a dead span counts only once answered.
- [ ] The island tolerance measured in the pane (an emergency abort, a fragment error after a partial append), else
      `HOLE_S` (`buffered.js:4`); an island past the playhead's range never read as the buffered end.
- [ ] `'playlist'`: `levels[c*].details` loaded, no playlist load in flight or retrying.
- [ ] Done: own event, then the buffered end back at oldEnd with every landing in [x, oldEnd) at c\* or above; cut at
      the first landing below c\* there; ended otherwise.
- [ ] The pane check (real hls.js): first request after the flush (sn(x) or sn(x) − 1), one range after the refill,
      flush latency and `video.buffered` during it, a flush at `ENDED` and just after `BUFFER_EOS`, a seek in the
      refill, a level lowered in the refill, bank armed: the store's copy of sn(x) replaced.
- [ ] Adversarial review against hls.js 1.7.4: `type` null, `detectEvictedFragments`, the `ENDED` reset, a flush
      during `WAITING_LEVEL`, a flush racing a back-buffer flush, a 503 during a restart (since #357 no pinned rung).

**The rest of the engine (R2b2, R2a)**
- [ ] `aboveBaseAllowed` reaches `rebankChoice` from an engine default that R5 can flip (false until then), and the
      rig can set it for one run (the mechanism, an engine option `drive.mjs` passes, named in R2 design).
- [ ] `REBANK_GAP_S` after every ending but a seek (done, cut, failed flush, reconnect, rebuild, the net); the time in
      the playback-scoped memory, **written on destroy** with a re-bank under way, reset on Play again or a change of
      edition or pinned quality, kept on a network change.
- [ ] **`useStream.js` belongs to R2a alone** (gap time, `onRebank` details); R3 does not touch it.
- [ ] The bank's turn-on deferred until the clamp is lifted (its front starts from the buffered end).
- [ ] `holdA` set at the flush, cleared at done, cut and ended; landings while held not added to the mix's run.
- [ ] **The relabel bounded:** only `completed` attempts **begun and ended inside [flush, flush + 20 s]** after a
      charged flush (and inside the 20 s after each further restart of the climb, seen as a request past the
      stopped run's end) become `rebank-restart`; timeouts, failures, abandons stay evidence (`EVIDENCE_CAUSES`, `linkSupply.js:29`); 503s are already
      `retry-after` (`attemptLoader.js:94`); each retry is its own attempt (`attemptLoader.js:58-86`).
- [ ] **The in-flight filter:** the engine's `inFlight` closure (`hlsjsEngine.js:240-244`) leaves out attempts begun
      in the window until flush + 20 s (linkSupply counts in-flight attempts 4 s or older, `linkSupply.js:125-140`).
- [ ] Relabel at both `onAttempt` hand-offs (`hlsjsEngine.js:248, 1110`); `attemptLoader.js`, `bankFront.js` untouched.

**The record and chart (R3, R4)**
- [ ] `health.rebank` ignores unknown kinds, so R2's `cut` before R3 counts nowhere, not wrongly.
- [ ] `rebankAtMs` on the rig's clock; **dead time measured from it to the first 200 for sn(x) − 1 or sn(x) only**
      (first byte, else end; `standin.mjs:228-233, 480-486`), not the first request, which arrives at once.
- [ ] analyse.mjs: per re-bank c\*, h, h′, U, F, outcome, least h in the refill, safety entries, restarts and deleted
      segments (`playhead.mjs` outcomes), server-caused cuts apart, end-of-film apart; the bank-fetched low film no
      re-bank flushed (joined on `requests.json`, the chart's `bankState`, the 5 s samples).
- [ ] `parseStep` accepts steps without the new fields; the curve's `requiredS`, `growth`, `ceiling` re-sourced in the
      deletions (X4b2, X4c, X4a), never dropped (`curveStep.js:27-28`).

**The proof**
- [ ] Both builds at `--encoder-start-ms 10000` (the start-up is an input, unmeasured; a 2 s check would be circular).
- [ ] Stall attribution: a stall blocks unless the gear-alone run of the same variant stalls at the same film time
      (within 30 s) for as long; **any stall within T after a flush blocks.**
- [ ] After each re-bank: least h up to T ≥ the gear-alone h at the same film time, or ≥ K; no safety-net entry
      within T; no unpredicted net entry or low-h spell.
- [ ] Journeys: at least one taken re-bank on two of the three, end-of-film not counted; floor rung (by id) on screen
      **not higher** than the gear alone; floor plus 360p **lower over the three**.
- [ ] Hotels: top rung's share not lower; the `jitter:6000:0.3` hotel's above-480p re-banks decide `aboveBaseAllowed` only.
- [ ] The encoder outruns the refill (speed > γ(c\*)) in every run, above 480p included, and any optional speed cap
      the R2 design adds is exercised.
- [ ] Restart dead time ≤ 20 s (it checks the path, not the start-up); no cut on a link at or above the estimate
      (server-caused cuts apart).
- [ ] The unseen spell: each journey with its map less its longest stretch, removed from every track that carries it
      (the tool that writes that copy is still to be written; `feed.mjs:170-180` is only `parseMap`'s shape check;
      never no map, `drive.mjs:22-28`); a run counts only with a flush within T before the spell. **R5 needs at least
      one conclusive unseen-spell run, or the owner decides.**
- [ ] Home is a regression check only (180 s of evidence takes most of 30 minutes).

**The deletions**
- [ ] The old re-bank first (X1a–X1c), while every rule it reads is whole; then no rule PR touches re-bank code.
- [ ] `headroom` goes in X3 (the ceiling still reads it after X1c).
- [ ] `HEALTHY_MS` moves to `rungMarks.js` in X3; its importers listed by `git grep` at X3's brief, those left after
      X1–X2 re-pointed (on `082289a3`: `rungMarks.js:5`, `rungMarks.test.js:3`, `stepGate.test.js:2` and five engine test
      files).
- [ ] X2b removes the floor-hold assertions in the bank test files; X3 the step-gate mock and cases in
      `hlsjsEngine.bankWiring.test.js`; M1, M2 move kept bank cases to `'gear'` before X4b deletes `'caps'`'s bank.
- [ ] X4b2 moves `quietSteps`, `offDecided` and `answer.ceiling` to the gear's bank step where the gear reads them.
- [ ] Every PR re-measured after R5 and regrouped: deletion-only PRs adding 200 or fewer split over 3,000 changed; M1, M2 and any adding more over 1,500; `banked`, `pruneBanked`, `loadingFrag`, `rungMarks.js`,
      `champagneBase`, `mergeStretches`, the bank and its loaders stay.

## Risks

- **It may fire rarely on the train** ("Why"); G0 says how rarely before the engine is designed.
- **Less film in hand after a re-bank,** down to E° (300 s at 480p and below). An unseen dead spell longer than that
  stalls where today's full buffer would not. Question 1 is the owner's.
- **Wasted bytes:** up to F − U per re-bank (example A: 80 s of 480p, about 12 MB). Reported.
- **The flush is irreversible.** A link that falls during the refill leaves less film than the gear would have kept;
  `REBANK_GAP_S` bounds repeats.
- **The server's restarts:** 20 s charged at the cut and per 180 s of film climbed, sized from path 1 with a start-up
  up to about 18 s; unmeasured.
- **Unhandled, rare: `evictIdle`** (`SessionManager.java:371-385`). When `hls/` is over its 5 GB cap, sessions
  idle for `idleStop` (2 minutes) are expired oldest first: with one viewer it needs a pause of
  2 minutes or more while `hls/` is over the cap. R1 does not model it; a cut then pays a rebuild it did not charge.
- **Judgement, not measurement:** `REBANK_RESTART_S` 20, `REBANK_IDLE_S` 30, `REBANK_MIN_GAIN_S` 30,
  `REBANK_SETTLE_S` 60, `REBANK_GAP_S` 300, 180 s of evidence, E° as the cut floor.

## Not in this plan

- A re-bank while the film bank is on; a middle-of-the-buffer flush (rejected by the spike).
- The speed map; lifting the train cap above 480p; the floor rung's encoding.
- Any viewer setting; any server change beyond `HealthRules` and its DTO.

## Owner questions

**Answered by the owner on 2026-12-08: all five as recommended** (1: the gear's end target; 2: delete after one
real journey on a release with both flips and 14 days, whichever is later; 3: deletion-only PRs up to 3,000 changed
lines when they add at most 200; 4: above 480p only if the `jitter:6000:0.3` hotel replay shows it; 5: G0 threshold
5 minutes over the three journeys).

1. **How low may a re-bank take the film in hand?** It flushes only past the gear's own end target: 300 s at 480p and
   below, 226 s at 720p, the reserve the gear already keeps at a mix and today's re-bank's 300 s. Lower (about 185 s on
   the train) re-banks more often, with less in hand. **Recommended: the gear's end target.**
2. **When may `'caps'` and the old re-bank be deleted?** Until X1a a bad release is undone by flipping one default
   back; after it, only by a release rollback. **Recommended: once one real journey has been watched on a release with
   both flips (G4c and R5) with no stall traced to either, and 14 days have passed since that release, whichever comes
   later.**
3. **May a deletion-only PR exceed 1,500 changed lines?** **Recommended: yes, up to 3,000 changed when it adds at
   most 200,** turning twelve deletion PRs into four and saving eight rounds of CI and Codex; the moves M1, M2 stay
   under 1,500.
4. **May a re-bank lift film above 480p** (home and hotels; the train stays capped)? It turns a climb to 720p from a
   deep 480p buffer into 720p on screen sooner (example C), at the cost of the 480p bytes (about 38 MB there) and a
   226 s reserve. **Recommended: yes, provided the `jitter:6000:0.3` hotel replay shows at least one taken above-480p
   re-bank and passes every line; otherwise c\* capped at 480p.**
5. **What G0 figure is enough to go on to "R2 design and review"?** It matters again when the gear is unparked. On the
   train the re-bank may fire rarely: hls.js is full there only after the plan has been 480p alone long enough to fill
   480 s, and the gear settles a train mix at about 250–300 s. G0 runs R1's decision offline over the gearing proof's
   three journeys and adds up the low seconds it would have replaced, end-of-film re-banks apart; the figure is read
   as an upper bound with a 20% margin (under 4 minutes no-go, 4 to 5 to you, 5 or more a go). Under 4 minutes the
   engine is not designed and the plan comes back to you. **Recommended:
   5 minutes over the three journeys**; less is under one example-A re-bank (100 s) per journey, too little to justify
   five engine, record and chart PRs of at least about 1,900 changed lines by their floors (R2b1 likely more), a proof
   and a flip.
