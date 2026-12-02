// The link window (buffer-curve-plan.md, decision 1): what the last minute of fetching cost per film second, over
// every media fragment hls.js or the bank front fetched, at any rung. Pure: the clock is passed in.
//
// Each entry is `{ rung, rate, film, w, d, at }`: `film` seconds of film, `w` seconds of waiting before the first
// byte (retries, Retry-After waits and all), `d` seconds first byte to end, `rate` the rung's kbit/s, `at` the
// clock's time (ms) when it was added. The model takes `w` per film second as the same at every rung and `d` as
// proportional to `rate`, so a measure made at one rung is scaled to another.

export const WINDOW_S = 60;
export const MIN_MEASURED_S = 20;
export const STALE_S = 120;
export const MAX_WAIT_S = 120;

const positive = (n) => Number.isFinite(n) && n > 0;

/** `now` is a clock in milliseconds. */
export function createLinkWindow({ now = () => Date.now() } = {}) {
  let entries = [];

  // The newest entries whose wall time (unscaled `w + d`) reaches WINDOW_S: the oldest first, with their total.
  function newest() {
    let wall = 0;
    let from = entries.length;
    while (from > 0 && wall < WINDOW_S) {
      from -= 1;
      wall += entries[from].w + entries[from].d;
    }
    return { held: entries.slice(from), from, wall };
  }

  return {
    /** Adds a completed fetch: `{ rung, rate, film, w, d }`. One that cannot be measured (no film, no rate) is dropped. */
    add({ rung, rate, film, w, d }) {
      if (!positive(film) || !positive(rate) || !Number.isFinite(w) || !Number.isFinite(d)) return;
      entries.push({
        rung,
        rate,
        film,
        w: Math.min(Math.max(w, 0), MAX_WAIT_S),
        d: Math.max(d, 0),
        at: now(),
      });
      // Memory upkeep only: measure() itself stops at WINDOW_S.
      entries = entries.slice(newest().from);
    },

    /**
     * `{ w, d, rate, measuredWallS }`: per film second, scaled to `rung` at `rate` kbit/s; null when the window holds
     * less than MIN_MEASURED_S of wall time or its newest entry is STALE_S old.
     */
    measure(rung, rate) {
      if (!positive(rate) || entries.length === 0) return null;
      if ((now() - entries.at(-1).at) / 1000 >= STALE_S) return null;
      const { held, wall } = newest();
      if (wall < MIN_MEASURED_S) return null;
      let film = 0;
      let w = 0;
      let d = 0;
      for (const e of held) {
        film += e.film;
        w += e.w;
        d += e.rung === rung ? e.d : (e.d * rate) / e.rate;
      }
      return { w: w / film, d: d / film, rate, measuredWallS: wall };
    },
  };
}
