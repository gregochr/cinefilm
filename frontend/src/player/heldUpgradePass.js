// What a held-film upgrade pass measures of itself (held-upgrade-plan.md, decision 3, "Where its figures come from"):
// the figures the gate re-runs on, from the pass's own landed segments only, never the link window. Pure: no engine,
// no timers, no I/O.

import { encoderSpeed, isRestart, restartCostS } from './heldUpgrade.js';

/**
 * `timings`: the front's `timings` of each landed segment of the pass, in landing order, `{ start, first, end,
 * saw503 }` in clock ms (`start` the segment's first attempt, kept across 503 retries); `films`: each one's film
 * seconds. Returns the pass's own figures:
 * - `d`: transfer seconds per film second over every landed segment, null with none;
 * - `w`: the wait for the first byte per film second over the segments that were not a restart, 0 with none;
 * - `restartS`: the mean cost of the restarts detected (a 503, or a first byte later than two seconds), null with
 *   none;
 * - `vE`: the encoder's speed from the film between the last two detected restarts and v_f, null while there is no
 *   measurement.
 */
export function measurePass({ timings, films }) {
  let transfer = 0;
  let film = 0;
  let wait = 0;
  let waitFilm = 0;
  const restarts = [];
  const costs = [];
  timings.forEach((t, i) => {
    const firstByteS = (t.first - t.start) / 1000;
    film += films[i];
    transfer += (t.end - t.first) / 1000;
    if (isRestart({ status: t.saw503 ? 503 : null, firstByteS })) {
      restarts.push(i);
      costs.push(restartCostS({ startedMs: t.start, firstByteMs: t.first }));
    } else {
      wait += firstByteS;
      waitFilm += films[i];
    }
  });
  if (film === 0) return { d: null, w: 0, restartS: null, vE: null };
  const d = transfer / film;
  const w = waitFilm > 0 ? wait / waitFilm : 0;
  const restartS = costs.length > 0 ? costs.reduce((a, b) => a + b, 0) / costs.length : null;
  let vE = null;
  if (restarts.length >= 2) {
    const [from, to] = restarts.slice(-2);
    const between = films.slice(from, to).reduce((a, b) => a + b, 0);
    vE = encoderSpeed(between, 1 / (d + w));
  }
  return { d, w, restartS, vE };
}
