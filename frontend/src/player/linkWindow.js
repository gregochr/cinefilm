// The link window (buffer-curve-plan.md, decision 1): what the last minute of fetching cost per film second, over
// every media fragment hls.js or the bank front fetched, at any rung. Pure: the clock is passed in.
//
// Each entry is `{ rung, rate, film, w, d, at }`: `film` seconds of film, `w` seconds of waiting before the first
// byte (retries, Retry-After waits and all), `d` seconds first byte to end, `rate` the rung's kbit/s, `at` the
// clock's time (ms) when it was added. The model takes `w` per film second as the same at every rung and `d` as
// proportional to `rate`, so a measure made at one rung is scaled to another.
//
// Two measures of the same entries (dip-plan.md, Phase 2a): the short one, the last WINDOW_S of fetch wall time, for
// the next minute; and the long one, the last LONG_WINDOW_S, for the refill between stretches far ahead. The long
// one has its own staleness cut-off (LONG_STALE_S), so a dip that starves the short one does not blank it.
//
// The long one measures the link between the known stretches (dip-plan.md, the amendment to 2b), so an entry fetched
// in a known stretch (`inStretch`) is left out of it. It keeps its own LONG_WINDOW_S of such gap wall time, however
// long a stretch ran, and is null when too few are left. The short one counts every entry, kept as before.

export const WINDOW_S = 60;
export const MIN_MEASURED_S = 20;
export const STALE_S = 120;
export const LONG_WINDOW_S = 600;
export const LONG_STALE_S = 600;
export const MAX_WAIT_S = 120;

const positive = (n) => Number.isFinite(n) && n > 0;

/** `now` is a clock in milliseconds. */
export function createLinkWindow({ now = () => Date.now() } = {}) {
  let entries = [];
  let gap = []; // the entries fetched outside a stretch: the long figure's own store

  // The newest of `list` whose wall time (unscaled `w + d`) reaches `windowS`: the oldest first, with their total.
  function newest(list, windowS) {
    let wall = 0;
    let from = list.length;
    while (from > 0 && wall < windowS) {
      from -= 1;
      wall += list[from].w + list[from].d;
    }
    return { held: list.slice(from), from, wall };
  }

  return {
    /**
     * Adds a completed fetch: `{ rung, rate, film, w, d, inStretch }`, `inStretch` true when a known stretch was under
     * the playhead (absent: false). One that cannot be measured (no film, no rate) is dropped.
     */
    add({ rung, rate, film, w, d, inStretch = false }) {
      if (!positive(film) || !positive(rate) || !Number.isFinite(w) || !Number.isFinite(d)) return;
      const made = {
        rung,
        rate,
        film,
        w: Math.min(Math.max(w, 0), MAX_WAIT_S),
        d: Math.max(d, 0),
        at: now(),
      };
      entries.push(made);
      if (inStretch !== true) gap.push(made);
      // Memory upkeep only: each measure stops at its own window, the long one at most.
      entries = entries.slice(newest(entries, LONG_WINDOW_S).from);
      gap = gap.slice(newest(gap, LONG_WINDOW_S).from);
    },

    /**
     * `{ w, d, rate, measuredWallS }`: per film second, scaled to `rung` at `rate` kbit/s; null when the window holds
     * less than MIN_MEASURED_S of wall time or its newest entry is STALE_S old.
     */
    measure(rung, rate) {
      return measureOver(entries, rung, rate, WINDOW_S, STALE_S);
    },

    /**
     * The same over the last LONG_WINDOW_S of wall time of the entries not fetched in a stretch (`w`, `d` and the wall
     * time of those only); null when too few are left, or nothing at all has been fetched for LONG_STALE_S.
     */
    measureLong(rung, rate) {
      return measureOver(gap, rung, rate, LONG_WINDOW_S, LONG_STALE_S);
    },

    /**
     * `{ w, d, rate }` per film second, scaled to `rung` at `rate` kbit/s, over only the entries fetched at `minRate`
     * kbit/s or above that were added in the last `windowS` seconds, whatever their `inStretch` tag (trust-the-link-plan.md,
     * decision 1: the tag is set only once the look-ahead list has arrived); null when none is left. No minimum of
     * measured time and no fallback: what a trusting caller reads.
     */
    measureRecent(rung, rate, minRate, windowS) {
      if (!positive(rate)) return null;
      const since = now() - windowS * 1000;
      return totals(
        entries.filter((e) => e.rate >= minRate && e.at >= since),
        rung,
        rate,
      );
    },

    /**
     * `[{ rung, rate, w, d }]`, one per rung fetched in the last `windowS` seconds (any rung, whatever the stretch tag),
     * each measured at its own rung: `w` and `d` per film second of that rung's entries, `rate` its kbit/s. Empty when
     * none (trust-the-link-plan.md, decision 5).
     */
    measureByRung(windowS) {
      const since = now() - windowS * 1000;
      const rungs = new Map();
      for (const e of entries)
        if (e.at >= since) rungs.set(e.rung, [...(rungs.get(e.rung) ?? []), e]);
      return [...rungs].map(([rung, held]) => ({ rung, ...totals(held, rung, held[0].rate) }));
    },

    /** The clock time (ms) the newest entry was added, or null when there is none. */
    lastAt() {
      return entries.at(-1)?.at ?? null;
    },
  };

  function totals(held, rung, rate) {
    if (held.length === 0) return null;
    let film = 0;
    let w = 0;
    let d = 0;
    for (const e of held) {
      film += e.film;
      w += e.w;
      d += e.rung === rung ? e.d : (e.d * rate) / e.rate;
    }
    return { w: w / film, d: d / film, rate };
  }

  function measureOver(list, rung, rate, windowS, staleS) {
    if (!positive(rate) || list.length === 0) return null;
    // Stale when nothing at all, of either kind, has been fetched for `staleS`: a long stretch keeps the gap figure.
    if ((now() - entries.at(-1).at) / 1000 >= staleS) return null;
    const { held, wall } = newest(list, windowS);
    if (wall < MIN_MEASURED_S) return null;
    return { ...totals(held, rung, rate), measuredWallS: wall };
  }
}
