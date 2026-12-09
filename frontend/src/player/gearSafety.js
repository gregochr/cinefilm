// The gear's safety net, pure (docs/engineering/gearing-plan.md, decision 8; G4a2): the rung Now's branches choose, the
// first crossing of 45 s on the lowest rung's continuous path, the forced-or-avoidable mark of an entry, and the
// abandon's rule. The driver (`gearDriver.js`) holds the state and does the writes.
import { IN_FLIGHT_MIN_AGE_S } from './linkSupply.js';

/** The net is entered when the film in hand falls under this (decision 8). */
export const SAFETY_S = 45;
/** The net is left when the film in hand is back at this, the estimate is usable and the search found a rung (feasible or not). */
export const SAFETY_EXIT_S = 60;
/** Now's gain at 360p from which the net takes the highest rung Now fills at this gain. */
export const NOW_RICH_GAIN = 1.5;
/** A fragment in flight this long, and slower than the film in hand allows, may be abandoned. */
export const ABANDON_MIN_AGE_S = IN_FLIGHT_MIN_AGE_S;
/** The abandon keeps this much film in hand: a fragment is abandoned when its remaining time exceeds h less this. */
export const ABANDON_ROOM_S = 20;
/** A begun fragment's own achieved rate counts once this long has passed since its first byte (TCP slow start before). */
export const OWN_RATE_MIN_S = 2;
/** ...floored at this, so a transfer with no bytes at all is let go like a trickle (kbit/s). */
export const OWN_RATE_FLOOR_KBPS = 1;
/** hls.js's own first-byte limit (`fragLoadPolicy`, `hlsjsEngine.js`): the wait term of a fragment with no byte is bounded by it. */
export const FIRST_BYTE_LIMIT_S = 10;

/**
 * Now's branches (decision 8): `gains[i]` is Now's film gain at level i, `floorUpper` the 360p level and `candidates`
 * the number of levels that may be chosen (the train's 480p and below, else all). With Now's gain at 360p of 1.5 or more:
 * the highest candidate Now fills at 1.5 times; else 360p when Now fills it at all (a gain of 1); else the lowest rung.
 */
export function nowBranch({ gains, floorUpper, candidates }) {
  const upper = Math.min(floorUpper, candidates - 1);
  if (gains[upper] >= NOW_RICH_GAIN) {
    return gains.findLastIndex((gain, i) => i < candidates && gain >= NOW_RICH_GAIN);
  }
  return gains[upper] >= 1 ? upper : 0;
}

/**
 * Seconds from now at which the lowest rung's continuous path first crosses `SAFETY_S`, or null when it does not
 * within the horizon. `sim` is its `simulate` result (landings `{ tS, afterS }`): the path falls 1 s a second between
 * landings and through dead time, so it is read between them, not at the test points just before them. Nothing is
 * read once all the film is fetched (the last `SAFETY_S` of the film is not the net's).
 */
export function under45At({ sim, hS, horizonS }) {
  if (hS < SAFETY_S) return 0;
  let fromS = 0;
  let pS = hS;
  for (const landing of sim.landings) {
    const crossS = fromS + pS - SAFETY_S;
    if (crossS < landing.tS) return crossS;
    fromS = landing.tS;
    pS = landing.afterS;
  }
  if (sim.doneAtS !== null) return null;
  const crossS = fromS + pS - SAFETY_S;
  return crossS <= horizonS ? crossS : null;
}

/**
 * An entry is forced when it comes at or after the last plan's `under45AtS` less `slackS` (the one fragment's wall time
 * a planned rung may sit under the lowest rung's path); with no crossing predicted it is avoidable. `sinceS` is the
 * time from that plan to the entry.
 */
export const forcedEntry = ({ sinceS, under45AtS, slackS }) =>
  under45AtS !== null && sinceS >= under45AtS - slackS;

/**
 * The expected remaining seconds of a fragment in flight for `ageS` (decision 8, "The abandon"):
 * `max(0, min(Ŵ_now, 10) − age) + remaining kbit / rate`. `reading` is `{ nowWaitS, nowKbps, kbps, previousKbps }`,
 * Now's cautious wait (null when Now holds no other attempt: counted as 10 s) and rate, the estimate's rate and the
 * previous network generation's, all but the attempt judged; the rate is the first of them above 0. `begun` is whether
 * its first byte has come (no wait term then); `leftKbit` the film's data still to come. With no rate the transfer term
 * is left out and the remaining time is `max(0, 10 − age)`.
 */
export function abandonRemainingS({ ageS, begun, reading, leftKbit }) {
  const rate = rateOf(reading);
  if (rate === undefined) return Math.max(0, FIRST_BYTE_LIMIT_S - ageS);
  const waitS = begun
    ? 0
    : Math.max(0, Math.min(reading.nowWaitS ?? FIRST_BYTE_LIMIT_S, FIRST_BYTE_LIMIT_S) - ageS);
  return waitS + leftKbit / rate;
}

/**
 * The rate the abandon reads: the first of Now's, the estimate's and the previous generation's above 0, else undefined;
 * and, for a fragment whose first byte has come, never above `ownKbps`, its own achieved rate since then (a transfer
 * stalled on a dead link falls under the link's reading, which does not hold the attempt being judged).
 */
export function rateOf(reading) {
  const rate = [reading.nowKbps, reading.kbps, reading.previousKbps].find((kbps) => kbps > 0);
  return rate !== undefined && reading.ownKbps > 0 ? Math.min(rate, reading.ownKbps) : rate;
}

/**
 * Whether the abandon pays: the fragment's remaining time exceeds a fresh fetch at the target, `min(Ŵ_now, 10)` of wait
 * and `targetKbit` (its length times its rate) at the same rate. With no rate there is no transfer to compare: it pays.
 */
export function abandonPays({ remainingS, reading, targetKbit }) {
  const rate = rateOf(reading);
  if (rate === undefined) return true;
  const freshS =
    Math.min(reading.nowWaitS ?? FIRST_BYTE_LIMIT_S, FIRST_BYTE_LIMIT_S) + targetKbit / rate;
  return remainingS > freshS;
}

/** Whether a fragment is abandoned: old enough, and its remaining time over the film in hand less the room kept. */
export const slowForAbandon = ({ ageS, remainingS, hS }) =>
  ageS >= ABANDON_MIN_AGE_S && remainingS > hS - ABANDON_ROOM_S;

/** The highest level at or below `safety` whose playlist is held (`held(i)`), or -1 when none is. */
export function abandonTarget({ safety, held }) {
  for (let i = safety; i >= 0; i--) if (held(i)) return i;
  return -1;
}
