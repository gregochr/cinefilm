# Trust a good link inside a mapped stretch

Status: built in the pull request that adds this file. Owner, 2026-12-16: "Plan trusting the link". Supersedes
`start-hold-plan.md` and `early-fill-hold-plan.md` (neither built: their step 0 and review found the start's 352p
came from the curve, not from hls.js).

## What happens

The buffer curve (`frontend/src/player/bufferCurve.js`, `chooseCurve`, `limitFall`; called from `curveStep` in
`hlsjsEngine.js`) caps Auto at the highest rung that keeps enough film in hand to cross every dead stretch the link
map knows; a stretch the train is already inside still needs what is left of it. Replaying a past journey's start on
main (480p encoder at 19 times real time): the stretch list first arrived 33 s in with the train already inside a
stretch (two begun members, 18 and 29 s inside) that needed 382 s in hand; with 66 s in hand the curve capped Auto at
352p, hls.js fetched 352p fast (filmAhead 284 s by 64 s), main lifted the cap at 84 s, and that 352p played out: 352p
on screen for 266 of the first 300 s. The live link was 3.8 Mbit/s, three times what 480p needs. Leaving that stretch
out, the later stretches (270, 451 and 750 s ahead) do not force 352p: 480p is safe at once.

## Decisions

1. **Trust is an input to `chooseCurve`: `trustBegun`.** The engine sets it when all of these hold:
   - at least one stretch member has begun (start at or under 0);
   - the train has been inside a begun member for at least `TRUST_S` (30 s), counted from the map (the member's
     duration less its end), not from when the list was first seen;
   - the fetches completed at 480p or above over the last `TRUST_S` give 480p a growth of at least `G_TRUST` (0.5),
     measured on those entries only, never a fallback figure; none such means no trust. They are read whatever their
     `inStretch` tag: the condition above already puts the last `TRUST_S` inside the stretch by the map, and the tag
     is set only once the list has arrived, which on a start is after the fetches that count;
   - a fetch completed within the last 10 s, and no fetch attempt has failed or been cut for no progress since.
   It is cleared when no member is begun, when the look-ahead lapses, or when any of these stops holding; it survives
   seeks and the curve's episode closes (the train does not move with a seek). A stopped train's frozen stretch
   restarts the count when it moves again.
2. **What trust changes, and only that:** `chooseCurve` leaves the begun members (before merging, never a member
   not yet begun) out of the ceiling's safety test only, and the ceiling is clamped to 480p while trusted. `needed`,
   the bank's rung `b`, `frontNeed`, the re-bank's safety and `limitFall`'s `stretchInS` keep the full list: the bank
   keeps filling toward the real need at 480p, and nothing switches on or off because trust comes and goes.
3. **It comes back when the link goes:** the first failed or no-progress attempt, or 10 s with no completed fetch,
   clears trust; the curve then falls as today (`limitFall` escapes straight to the curve's rung under 180 s in hand,
   and inside a stretch its `stretchInS` is 0).
4. The curve's trace gains `trusted` (`emitCurve`, and `parseStep` in `curveStep.js`).

5. **Amendment after the first proof run (2026-12-16).** On the replayed start, trust came at 39 s and lifted the
   ceiling to 480p, but the step gate (`stepGate.js`: Auto climbs one level per 60 s without trouble) had followed
   the curve's fall to 352p and let hls.js climb only to 360p; with no 480p fetch in its window, trust lapsed at
   69 s and the start showed 480p for 80 s, as on main. So:
   - **Keeping trust** reads the fetches at any rung of the last `TRUST_S`, each judged at its own rung (growth of
     the rung fetched at least `G_TRUST`); getting it still needs fetches at 480p or above. The 10 s fetch rule and
     the failed-attempt rule are unchanged.
   - **When trust lifts the ceiling, the step gate's cap is raised to the ceiling's level at once**, once, on the step
     where trust turns on (the edge from untrusted to trusted, kept from the previous step; if the gate is not in play
     on that step, as with the bank on or a pinned quality, or the ceiling is not a level, there is no raise in that
     spell), and only up to that step's ceiling (480p or below); a fall the gate then sees (hls.js stepping down, a stall) works as today, and the gate is
     not raised again until trust has lapsed and turned on afresh. Nothing changes for the gate when not trusted.

The accepted risk (the owner's choice): a stretch that turns dead after trust finds less in hand than the curve would
have banked. On the replayed start: about 120 s in hand at that point against about 150 s of stretch left, a stall of
about 30 s if it died then, where main had 284 s. The proof measures it.

Known limit: trust reads only fetches at 480p or above, so once the buffer is filled at a lower rung, trust can come
only when 480p is fetched again; inside a stretch the cap may keep that from happening until the curve itself allows
480p. The start (which fetches 480p first) is the case this fixes.

## Not in this plan

The curve's growth assumes the server sends a rung as fast as the link allows. The real server encodes every rung of
an Auto session in one ffmpeg run (`SessionManager.startRun`), so its speed is the whole ladder's, about 4 times real
time with the 352p floor (the floor kit, `floor-rung-plan.md`), whatever rung is asked for. Growth at any rung is then
capped near 3, and the curve overrates a fall when the link alone would allow more. A plan of its own. (A rig change
giving the encoder a speed per rung was built and dropped: it modelled a server that does not exist. The replays use
`--encoder 4`, the whole ladder's measured speed.)

## Pull request

**The trust** (`bufferCurve.js`, `hlsjsEngine.js` `curveStep` and its link-window measure over `inStretch`
   entries, `curveStep.js`), with tests: the boundaries (29.9 / 30 s inside, counted from the map; growth 0.49 / 0.5
   on 480p entries only; a fetch 10 s ago / 10.1 s); a not-begun member merged with a begun one still counts; the
   ceiling clamped to 480p; `needed` and the bank unchanged and not cycling when trust flaps; a failed attempt clears
   it; a seek keeps it; the 1207 inputs (the members above) give 480p. Docs: `buffer-curve-plan.md` (an amendment
   pointing here), this plan's status; changelog `### Changed — inside a known bad stretch, the player keeps 480p
   while the link it measures carries it`. About 700 lines.

## Step 0 and proof

With `--encoder 4 --encoder-start-ms 1500`, on main and then on the change, with no build running alongside:

- the replayed start (proof: 480p on screen, by `rungMs`, for most of the first 5 minutes; main: 80 s of 294);
- that start with the record's link cut to nothing for its minutes 1 and 2 (the risk case; the stall is reported to
  the owner);
- the first 45 minutes of each of the five past journeys with positions and a map (their known stretches, dead or
  not, met as the train meets them): stalled time and 480p on screen;
- the bank: no on/off cycling.

Merge only if the start holds 480p and no run stalls more than main, except the cut-link run, whose stall the owner
sees first.
