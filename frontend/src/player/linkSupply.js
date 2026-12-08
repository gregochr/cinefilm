// The link supply estimate (gearing-plan.md, decision 2): what the link has recently given, as a cautious mean of
// active time only, in three windows (Long, Mid, Now), with the slump memory and the keep K. Pure: the clock, the
// network generation and the in-flight read are passed in. Nothing reads it yet (G1a is observational).
//
// An attempt is `{ startMs, endMs, waitS, transferS, bytes, cause }`: one network attempt by whoever made it, split
// into the wait (to the first byte, or the whole attempt when no byte came) and the transfer (first byte to end).
// Only some causes are evidence (EVIDENCE_CAUSES); an attempt that overlaps a known stretch or the minute after it
// is not either. The windows count active time (wait plus transfer), never the idle time between attempts.

export const LONG_S = 600;
export const MID_S = 180;
export const NOW_S = 30;
export const WAIT_CAUTION = 1.25;
export const RATE_CAUTION = 0.8;
export const NEAR_TERM_S = 60;
export const IN_FLIGHT_MIN_AGE_S = 4;
export const USABLE_S = 20;
export const SLUMP_SHARE = 0.25;
export const SLUMP_REMAINDER_MIN_S = 60;
export const SLUMP_REMAINDER_MAX_S = 300;
export const SLUMP_MEMORY_S = 1800;
export const KEEP_FACTOR = 1.5;
export const KEEP_MIN_S = 90;
export const KEEP_MAX_S = 240;
export const KEEP_TRAIN_S = 180;
export const STRETCH_AFTER_S = 60;

/** The causes that count as evidence of what the link gives (an abandon too: the safety net's own). */
export const EVIDENCE_CAUSES = ['completed', 'timeout', 'failure', 'abandoned'];

const ms = (s) => s * 1000;
const positive = (n) => Number.isFinite(n) && n > 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Film gain: film seconds per wall second at a rung, `δ / (W + δ × r / B)`; 0 when the link gives nothing (`kbps` 0).
 * `link` is `{ waitS, kbps }`, `rung` is `{ deltaS, rateKbps }`.
 */
export function gamma(link, rung) {
  if (!positive(link?.kbps)) return 0;
  return rung.deltaS / (link.waitS + (rung.deltaS * rung.rateKbps) / link.kbps);
}

// The mean with zeros over some attempts, with the caution on: `{ waitS, kbps }`, or null with none.
function reading(items) {
  if (items.length === 0) return null;
  let wait = 0;
  let transfer = 0;
  let bytes = 0;
  for (const it of items) {
    wait += it.waitS;
    transfer += it.transferS;
    bytes += it.bytes;
  }
  const kbps = transfer > 0 && bytes > 0 ? (bytes * 8) / 1000 / transfer : 0;
  return { waitS: (wait / items.length) * WAIT_CAUTION, kbps: kbps * RATE_CAUTION };
}

// The newest attempts (the list is oldest first) whose active time reaches `windowS`, the one that crosses it
// included; with less than that in all, all of them.
function newestWithin(items, windowS) {
  let active = 0;
  let from = items.length;
  while (from > 0 && active < windowS) {
    from -= 1;
    active += items[from].waitS + items[from].transferS;
  }
  return items.slice(from);
}

/**
 * Long's and Mid's readings of a list of attempts (oldest first, `{ waitS, transferS, bytes }`), as the estimate takes
 * them: `{ long, mid }`, each `{ waitS, kbps }` with the cautions on, or null with no attempt. For reports; the supply
 * itself reads them in `view`.
 */
export const windowReadings = (items) => ({
  long: reading(newestWithin(items, LONG_S)),
  mid: reading(newestWithin(items, MID_S)),
});

const activeS = (items) => items.reduce((sum, it) => sum + it.waitS + it.transferS, 0);

// B̂, the estimate's own rate: the more cautious of Long and Mid, null with no attempts.
function cautiousKbps(items) {
  const readings = [LONG_S, MID_S].map((s) => reading(newestWithin(items, s))).filter(Boolean);
  return readings.length === 0 ? null : Math.min(...readings.map((r) => r.kbps));
}

/**
 * `now()` is the clock in ms (the clock the attempts are stamped with); `generation()` the network generation
 * (`networkGeneration`), which empties the windows when it moves; `inFlight()` the attempts in flight,
 * `[{ startMs, firstMs, bytes, generation }]` (`firstMs` 0 before the first byte). An attempt report carries the `generation`
 * it began on; one from an older generation is dropped.
 */
export function createLinkSupply({ now, generation = () => 0, inFlight = () => [] }) {
  let attempts = []; // oldest first, each with a `seq`
  let seq = 0;
  let nowFromSeq = 0; // Now counts the attempts from this one on (a slump's end restarts it)
  let seenGeneration = generation();
  let stretches = [];
  let slump = null; // { startedMs, threshold, rung }
  let slumps = []; // ended: { startedMs, endedMs }
  let train = false;
  let previousKbps = 0; // B̂ of the network generation before this one (the abandon's last resort)

  const endSlump = (fromSeq, endedMs) => {
    slumps.push({ startedMs: slump.startedMs, endedMs });
    slump = null;
    nowFromSeq = fromSeq; // Now restarts here: the dead seconds do not hold the gear low afterwards
  };

  // A slump is not carried through a known stretch: it ends where the stretch starts, and begins none inside it.
  const inStretch = (t) =>
    stretches.some((s) => t >= s.startMs && t <= s.endMs + ms(STRETCH_AFTER_S));

  const sync = () => {
    const g = generation();
    if (g !== seenGeneration) {
      seenGeneration = g;
      previousKbps = cautiousKbps(attempts) ?? previousKbps;
      // The link changed: a slump ends at the change and the windows go; the slump memory, K and the train flag are
      // the journey's.
      if (slump !== null) endSlump(seq, now());
      attempts = [];
      nowFromSeq = seq;
    }
    if (slump !== null) {
      const t = now();
      // Any stretch that has begun and whose tail reaches into the slump, even one that began before it did.
      const hits = stretches.filter(
        (s) => s.startMs <= t && s.endMs + ms(STRETCH_AFTER_S) >= slump.startedMs,
      );
      if (hits.length > 0) {
        endSlump(seq, Math.max(slump.startedMs, Math.min(...hits.map((s) => s.startMs))));
      }
    }
  };

  const overlapsStretch = (startMs, endMs) =>
    stretches.some((s) => startMs <= s.endMs + ms(STRETCH_AFTER_S) && endMs >= s.startMs);

  // In-flight attempts of 4 s or more, as provisional attempts ending now.
  const flights = () => {
    const t = now();
    const out = [];
    for (const f of inFlight()) {
      if (f.generation !== undefined && f.generation !== generation()) continue; // began on another link
      const age = (t - f.startMs) / 1000;
      if (age < IN_FLIGHT_MIN_AGE_S || overlapsStretch(f.startMs, t)) continue;
      const began = f.firstMs > 0;
      out.push({
        waitS: began ? (f.firstMs - f.startMs) / 1000 : age,
        transferS: began ? (t - f.firstMs) / 1000 : 0,
        bytes: f.bytes ?? 0,
      });
    }
    return out;
  };

  const longestSlumpS = () => {
    const t = now();
    let longest = slump === null ? 0 : (t - slump.startedMs) / 1000;
    for (const s of slumps) {
      if (t - s.endedMs <= ms(SLUMP_MEMORY_S))
        longest = Math.max(longest, (s.endedMs - s.startedMs) / 1000);
    }
    return longest;
  };

  // The estimate, Now and the near term at `rung`, from what is held (windows of an older network generation count
  // as empty), changing nothing.
  const view = (rung) => {
    const stale = generation() !== seenGeneration;
    const held = stale ? [] : attempts;
    const live = flights();
    const withLive = [...held, ...live];
    const long = newestWithin(withLive, LONG_S);
    const usable = activeS(long) >= USABLE_S;
    let estimate = null;
    for (const c of [
      { source: 'long', link: reading(long) },
      { source: 'mid', link: reading(newestWithin(withLive, MID_S)) },
    ]) {
      if (c.link === null) continue;
      const g = gamma(c.link, rung);
      if (estimate === null || g < estimate.gamma)
        estimate = { ...c.link, gamma: g, source: c.source };
    }
    const from = stale ? seq : nowFromSeq;
    const nowItems = newestWithin([...held.filter((a) => a.seq >= from), ...live], NOW_S);
    const nowLink = usable ? reading(nowItems) : reading(live);
    const nowRead = nowLink === null ? null : { ...nowLink, gamma: gamma(nowLink, rung) };
    return {
      usable,
      estimate,
      now: nowRead,
      nearTerm:
        nowRead !== null && estimate !== null && nowRead.gamma < estimate.gamma
          ? { forS: NEAR_TERM_S }
          : null,
    };
  };

  return {
    /** Records one attempt (see the top); only evidence counts. */
    record(attempt) {
      sync();
      const { startMs, endMs, waitS, transferS, bytes, cause } = attempt;
      if (!EVIDENCE_CAUSES.includes(cause) || overlapsStretch(startMs, endMs)) return;
      if (attempt.generation !== undefined && attempt.generation !== seenGeneration) return; // began on another link
      if (![waitS, transferS, bytes].every((n) => Number.isFinite(n) && n >= 0)) return;
      const item = { seq, startMs, endMs, waitS, transferS, bytes };
      const alone = reading([item]);
      if (slump !== null && gamma(alone, slump.rung) >= slump.threshold) endSlump(seq, now());
      seq += 1;
      attempts.push(item);
      attempts = newestWithin(attempts, LONG_S);
    },

    /** The known stretches, `[{ startMs, endMs }]` in the clock: no evidence overlaps one or the minute after it. */
    setKnownStretches(list) {
      stretches = list;
    },

    setTrain(value) {
      train = value === true;
    },

    /** Forgets everything, the train flag too (a new edition or quality, or Play again). */
    reset() {
      attempts = [];
      nowFromSeq = seq;
      slump = null;
      slumps = [];
      stretches = [];
      train = false;
      previousKbps = 0;
      seenGeneration = generation();
    },

    /**
     * What the abandon judges a fragment in flight on (decision 8), with no attempt in flight counted (the one judged is
     * not evidence yet): Now's cautious wait and rate (`nowWaitS` null when Now holds no attempt), the estimate's rate
     * `kbps` (0 with none) and the previous network generation's, `previousKbps` (0 with none).
     */
    abandonReading() {
      sync();
      const nowLink = reading(
        newestWithin(
          attempts.filter((a) => a.seq >= nowFromSeq),
          NOW_S,
        ),
      );
      return {
        nowWaitS: nowLink?.waitS ?? null,
        nowKbps: nowLink?.kbps ?? 0,
        kbps: cautiousKbps(attempts) ?? 0,
        previousKbps,
      };
    },

    /** The longest slump, in seconds, of the last 30 minutes (one under way counts by its age). */
    longestSlumpS,

    /** K: 1.5 times the longest recent slump, 90 to 240 s; on the train from 180 and never under. */
    keepS() {
      const k = clamp(KEEP_FACTOR * longestSlumpS(), KEEP_MIN_S, KEEP_MAX_S);
      return train ? Math.max(KEEP_TRAIN_S, k) : k;
    },

    /**
     * The pure per-rung view: `{ usable, estimate, now, nearTerm }` at `rung` (`{ deltaS, rateKbps }`), changing
     * nothing (no slump begins or ends, nothing is forgotten). `estimate` is the more cautious of Long and Mid at
     * this rung (`{ gamma, waitS, kbps, source }`), so two rungs can take different windows; `now` the last 30 s of
     * active time (`{ gamma, waitS, kbps }`), or the in-flight reading while the estimate is unusable; `nearTerm` is
     * `{ forS }` where Now's γ is under the estimate's at this rung. A slump the in-flight reading would end shows
     * only after the next `read`.
     */
    at: view,

    /**
     * The one stateful step, called once per step at the gear's rung: advances the slump (ends it at a network
     * change, a known stretch or a good reading, begins it at `rung` when Now's γ is under the lower of 1 and a
     * quarter of the estimate's) and returns `view(rung)` with `slump`, `{ ageS, remainderS, threshold }` or null.
     */
    read(rung) {
      sync();
      const live = flights();
      if (slump !== null && live.some((f) => gamma(reading([f]), slump.rung) >= slump.threshold)) {
        endSlump(seq, now());
      }
      const v = view(rung);
      if (
        slump === null &&
        v.usable &&
        v.estimate !== null &&
        v.now !== null &&
        !inStretch(now())
      ) {
        const threshold = Math.min(1, SLUMP_SHARE * v.estimate.gamma);
        if (v.now.gamma < threshold) slump = { startedMs: now(), threshold, rung };
      }
      const ageS = slump === null ? 0 : (now() - slump.startedMs) / 1000;
      return {
        ...v,
        slump:
          slump === null
            ? null
            : {
                ageS,
                remainderS: clamp(ageS, SLUMP_REMAINDER_MIN_S, SLUMP_REMAINDER_MAX_S),
                threshold: slump.threshold,
              },
      };
    },
  };
}
