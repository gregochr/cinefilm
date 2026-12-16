// The floor hold's trace for the replay rig (docs/engineering/buffer-led-rung-plan.md, step 0): what the engine's
// optional `onHold` callback is called with, and why. Numbers, words and booleans only; no behaviour reads any of it.
import { RELEASE_MIN_AHEAD_S } from './floorHold.js';

const finite = (value) => (Number.isFinite(value) ? value : null);
const tenth = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

/**
 * Why a tier's state changed, as a word: `armed` or, going the other way, `ahead` (under the seconds in hand the hold
 * keeps) or `rate` (the bank would not last at the rate read); with the arming as it was, `trouble` (a fragment in
 * trouble took the floor off, or its end gave it back) or `level` (the cap or the fetch left the tier's level).
 * `seen` and `next` are `{ armed, engaged }`.
 */
export function holdCause(seen, next, { aheadS, troubled }) {
  if (next.armed !== seen.armed) {
    if (next.armed) return 'armed';
    return aheadS < RELEASE_MIN_AHEAD_S ? 'ahead' : 'rate';
  }
  return troubled ? 'trouble' : 'level';
}

/**
 * One event for `onHold`: `at` (ms on the engine's clock), the tier (`360p` or `480p`), its `armed` and `engaged`
 * state, the last evaluation's reading (`aheadS`, `armKbps`, `releaseKbps` (with `hungZeros`, the zero readings a hung fragment added to it), and the tier's own `rateKbps`; null where
 * there is none), `troubled`, the step gate's cap, the cap in force and the level being fetched, and, for a re-bank,
 * `rebank` (`start`, `undo` or `done`) with the `cause` of an undo.
 */
export function holdEvent({
  at,
  tier,
  state,
  reading,
  troubled,
  gateCap,
  applied,
  fetched,
  rebank,
  cause,
}) {
  return {
    at,
    tier,
    armed: state.armed,
    engaged: state.engaged,
    aheadS: tenth(reading?.aheadS),
    armKbps: tenth(reading?.armKbps),
    releaseKbps: tenth(reading?.releaseKbps),
    hungZeros: finite(reading?.hungZeros),
    rateKbps: tenth(tier === '480p' ? reading?.rate480 : reading?.rate360),
    troubled: troubled === true,
    gateCap: finite(gateCap),
    applied: finite(applied),
    fetched: finite(fetched),
    rebank: rebank ?? null,
    cause: cause ?? null,
  };
}
