// Trusting a good link inside a mapped stretch (docs/engineering/trust-the-link-plan.md, decision 1): whether the
// curve may leave the stretches the train is already inside out of its ceiling's safety test. Pure: the clock is passed in.

/** The train has been inside a begun stretch at least this long (from the map), seconds, and the fetches are read over this window. */
export const TRUST_S = 30;
/** The least growth at 480p, measured over the fetches at 480p or above in the last TRUST_S, whatever their stretch tag. */
export const G_TRUST = 0.5;
/** A fetch must have completed within this many seconds. */
export const TRUST_FETCH_S = 10;

// A begun member's time inside that moved less than this between two looks is not moving (a stopped train).
const FROZEN_S = 0.5;

/**
 * `now()` is a clock in milliseconds. Returns `{ update, failed, reset }`.
 *
 * `update({ insideS, growth, keptGrowth = growth, lastFetchAt })` is the one decision, called at each curve step: `insideS` the most, over
 * the begun members, of what they have played of their stretch (`duration - end`), `null` for no begun member (trust
 * is cleared); `growth` the net growth at 480p measured over the fetches at 480p or above in the last TRUST_S,
 * whatever their stretch tag, `null` for none (never a fallback figure); `lastFetchAt` the clock time (ms) a fetch last completed, or
 * `null`. `keptGrowth` (default `growth`) is the least growth, each rung judged at its own, over the fetches at any rung in
 * the last TRUST_S: it is what keeps a trust already held (`growth` is what gains it). Trust holds when insideS (less any stop) has reached TRUST_S, growth is at least G_TRUST, a fetch completed
 * at most TRUST_FETCH_S ago and no attempt has failed in the last TRUST_S. A member whose insideS has not moved since
 * the last look is stopped: the count restarts from there and trust waits for TRUST_S of movement.
 *
 * `failed()` records a failed or no-progress fetch attempt: trust is off for the next TRUST_S. `reset()` clears
 * everything (the look-ahead lapsed).
 */
export function createTrust({ now }) {
  let failedAt = null;
  let lastInside = null;
  let lastLookAt = null;
  let base = 0;
  let held = false; // trust held at the last look

  const reset = () => {
    lastInside = null;
    lastLookAt = null;
    base = 0;
    held = false;
  };

  return {
    update({ insideS, growth, keptGrowth = growth, lastFetchAt }) {
      const at = now();
      if (insideS === null || insideS === undefined) {
        reset();
        return false;
      }
      if (lastInside !== null) {
        if (insideS < lastInside) {
          // Every fall is a correction of the estimate: the stopped count keeps its place (base moves down with it, never
          // below 0). A fall as large as the whole count (a new stretch) leaves base 0: counted from the map again.
          base = Math.max(0, base - (lastInside - insideS));
        } else if (at > lastLookAt && insideS - lastInside < FROZEN_S) base = insideS; // stopped: restart
      }
      lastInside = insideS;
      lastLookAt = at;
      // Becoming trusted needs the growth at 480p or above; keeping it needs each fetch of the last TRUST_S good at its own rung.
      const measured = held ? keptGrowth : growth;
      held =
        insideS - base >= TRUST_S &&
        measured !== null &&
        measured >= G_TRUST &&
        lastFetchAt !== null &&
        at - lastFetchAt <= TRUST_FETCH_S * 1000 &&
        (failedAt === null || at - failedAt >= TRUST_S * 1000);
      return held;
    },
    /**
     * What a look decided (`held`), for a step that gives no answer to put back. The stop bookkeeping is not part of it:
     * a stop seen on a step with no answer is still a stop. `failed` is never undone either.
     */
    save() {
      return held;
    },
    restore(saved) {
      held = saved;
    },
    failed() {
      failedAt = now();
    },
    reset,
  };
}
