// The gear's simulation (docs/engineering/gearing-plan.md, "Terms", "The condition" and decisions 3 and 4): the supply
// expected ahead, the film in hand p on a plan fragment by fragment, a rung's feasibility against its keep, the
// forced loss and the film's end. Pure: plain inputs only (the link estimate, the film in hand, the depth), nothing
// is wired into the engine. Pairs, the floor test, the train cap, the depth cut and the band are G2a2.

/** Seconds of film ahead no plan keeps below while the lowest rung can hold it (decision 4). */
export const KEEP_FLOOR_S = 45;
/** The most film in hand a plan must end with (decision 4's E). */
export const END_MAX_S = 300;
/** The part of a rung's depth left out of E, and of the candidacy test. */
export const END_DEPTH_MARGIN_S = 30;
/** T runs this far past the last merged stretch in view. */
export const HORIZON_PAST_S = 900;

const EPS = 1e-9;

/** Wall seconds one fragment of `rung` takes on a link of `{ waitS, kbps }`: `W + δ × r / B`; infinite when dead. */
export const fragmentWallS = ({ waitS, kbps }, { deltaS, rateKbps }) =>
  kbps > 0 ? waitS + (deltaS * rateKbps) / kbps : Infinity;

/** Film gain γ: film seconds per wall second at `rung` on `link`; 0 in a dead stretch. */
export const filmGain = (link, rung) =>
  link.kbps > 0 ? rung.deltaS / fragmentWallS(link, rung) : 0;

/** hls.js's own depth for a level of `bitrateBps`, read from `hls.config` (decision 4, "Depth"). */
export const hlsDepthS = ({ maxMaxBufferLength, maxBufferLength, maxBufferSize }, bitrateBps) =>
  Math.min(maxMaxBufferLength, Math.max(maxBufferLength, (8 * maxBufferSize) / bitrateBps));

/**
 * D(c, t) as `{ at(t), changeAfter(t) }`. A rung with no bank, or no stretch in view, holds hls.js's `depthS`. A
 * banked rung with a stretch in view holds it until t = `leadS` (L), then the larger of it and the front need
 * `frontNeedS`, at most `bankS`.
 */
export function depthPlan(rung, { stretchInView = false, leadS = 0, frontNeedS = 0 } = {}) {
  const banked = stretchInView && rung.bankS != null;
  return {
    at: (t) =>
      banked && t >= leadS ? Math.min(rung.bankS, Math.max(rung.depthS, frontNeedS)) : rung.depthS,
    changeAfter: (t) => (banked && t < leadS ? leadS : Infinity),
  };
}

/** A pair's depth, for p's cap, E and candidacy: the smaller of the two (decision 4). */
export const pairDepth = (a, b) => ({
  at: (t) => Math.min(a.at(t), b.at(t)),
  changeAfter: (t) => Math.min(a.changeAfter(t), b.changeAfter(t)),
});

/** E: at the film's end nothing more is needed. */
export const endReserveS = ({ depthS, horizonS, filmLeftS }) =>
  Math.min(END_MAX_S, depthS - END_DEPTH_MARGIN_S, filmLeftS - horizonS);

/** A rung or pair is a candidate only when `min(300, D − 30)` is at least the keep K. */
export const isCandidate = ({ depthS, kS }) =>
  Math.min(END_MAX_S, depthS - END_DEPTH_MARGIN_S) >= kS;

/** The merged stretches that start before the film ends (a stretch after it is ignored). */
const inView = (stretches, filmLeftS) => stretches.filter((s) => s.start < filmLeftS);

/** T: 900 s past the last merged stretch in view (900 s when none), at most the film left Φ. */
export const horizonOf = ({ stretches, filmLeftS }) =>
  Math.min(
    filmLeftS,
    HORIZON_PAST_S + Math.max(0, ...inView(stretches, filmLeftS).map((s) => s.end)),
  );

const sameLink = (a, b) => a.waitS === b.waitS && a.kbps === b.kbps;

/**
 * Decision 3, for one rung c: `[{ fromS, toS, waitS, kbps }]` over [0, horizonS], from the estimate, Now and the near
 * term read at c (decision 2; `nearTerm` is `{ forS }` where Now's gain at c is under the estimate's, else null), and
 * the slump (`{ remainderS }`, judged once at the gear's rung and the same in every list). While the slump or the near
 * term stands, Now stands (a `now` with no bytes is `kbps: 0`); the estimate elsewhere; and no supply through each
 * merged stretch in view that starts before the film ends, dead for `max(end - start, need - kS)`.
 */
export function supplyAhead({
  estimate,
  now,
  nearTerm,
  slump,
  stretches,
  horizonS,
  filmLeftS,
  kS,
}) {
  if (horizonS <= 0) return [];
  const DEAD = { waitS: 0, kbps: 0 };
  const nowUntilS = slump ? slump.remainderS : nearTerm ? nearTerm.forS : 0;
  const nowLink = now && now.kbps > 0 ? now : DEAD;
  const baseAt = (t) => (t < nowUntilS ? nowLink : estimate);
  const dead = inView(stretches, filmLeftS).map((s) => ({
    from: Math.max(0, s.start),
    to: s.start + Math.max(s.end - s.start, s.need - kS),
  }));
  const cuts = [0, horizonS, nowUntilS, ...dead.flatMap((d) => [d.from, d.to])]
    .filter((t) => t >= 0 && t <= horizonS)
    .sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < cuts.length; i++) {
    const [fromS, toS] = [cuts[i - 1], cuts[i]];
    if (toS - fromS < EPS) continue;
    const mid = (fromS + toS) / 2;
    const link = dead.some((d) => d.from <= mid && mid < d.to) ? DEAD : baseAt(mid);
    const last = out.at(-1);
    if (last && sameLink(last, link)) last.toS = toS;
    else out.push({ fromS, toS, waitS: link.waitS, kbps: link.kbps });
  }
  return out;
}

// The supply segment holding wall time `t`, as its end and film gain at `rung`; the last one stands for ever.
function segmentAt(supply, t, rung) {
  const seg = supply.find((s) => t < s.toS);
  if (!seg) {
    const last = supply.at(-1);
    return { endS: Infinity, gain: last ? filmGain(last, rung) : 0 };
  }
  return { endS: seg.toS, gain: filmGain(seg, rung) };
}

// The wall time at which `needS` film seconds of work started at `fromS` are done, or Infinity if never.
function landingTime(supply, fromS, needS, rung) {
  let t = fromS;
  let left = needS;
  while (left > EPS) {
    const { endS, gain } = segmentAt(supply, t, rung);
    if (gain <= 0) {
      if (endS === Infinity) return Infinity;
      t = endS;
    } else if (t + left / gain <= endS) {
      return t + left / gain;
    } else {
      left -= gain * (endS - t);
      t = endS;
    }
  }
  return t;
}

/**
 * p by fragment on a steady plan at `rung` (the condition): `p(0) = hS`, falls 1 s a second, rises by a fragment's
 * length when it lands, and fetches while `p < D(t)` and film is left. Tested just before each landing adds its
 * film (`{ tS, pS }`, landings at or before `horizonS`) and at `horizonS` (`final`); no test once all the film is
 * fetched, and nothing is fetched past the film's end. `filmLeftS` is Φ.
 */
export function simulate({ rung, depth, supply, hS, filmLeftS, horizonS }) {
  const toFetchS = Math.max(0, filmLeftS - hS);
  const points = [];
  const landings = [];
  let t = 0;
  let fetchedS = 0;
  let doneAtS = toFetchS <= EPS ? 0 : null;
  let startNow = false;
  while (doneAtS === null) {
    const p = hS + fetchedS - t;
    const fullS = depth.at(t);
    if (!startNow && p > fullS) {
      // Idle until p falls to D (then it fetches), or D changes first.
      const hitS = t + (p - fullS);
      const changeS = depth.changeAfter(t);
      const nextS = Math.min(hitS, changeS);
      if (nextS >= horizonS) break;
      t = nextS;
      startNow = hitS <= changeS;
      continue;
    }
    startNow = false;
    const lengthS = Math.min(rung.deltaS, toFetchS - fetchedS);
    const landS = landingTime(supply, t, lengthS, rung);
    if (landS > horizonS) break;
    t = landS;
    const beforeS = hS + fetchedS - t;
    fetchedS += lengthS;
    points.push({ tS: t, pS: beforeS });
    landings.push({ tS: t, beforeS, afterS: beforeS + lengthS });
    if (toFetchS - fetchedS <= EPS) doneAtS = t;
  }
  if (doneAtS === null) points.push({ tS: horizonS, pS: hS + fetchedS - horizonS, final: true });
  return { points, landings, fetchedS, doneAtS };
}

/**
 * The lowest path M(t): the running minimum, over the lowest rung's test points up to t (and the start, p(0) = h), of
 * its p. `m` is M(T) and `lossS` the forced loss λ, `h − m` when positive.
 */
export function lowestPath(sim, hS) {
  let low = hS;
  const steps = [{ tS: 0, mS: hS }];
  for (const pt of sim.points) {
    low = Math.min(low, pt.pS);
    steps.push({ tS: pt.tS, mS: low });
  }
  return {
    at: (t) => steps.findLast((s) => s.tS <= t).mS,
    m: low,
    lossS: Math.max(0, hS - low),
  };
}

/**
 * The keep in force for a candidate at a test point (decision 4): local in time, from M(t) there, `wS` one of its
 * fragments' wall time on the estimate, K, and the film left after t.
 */
export function keepAt({ mS, wS, kS, filmLeftS, tS }) {
  const roomS = filmLeftS - tS;
  if (mS >= KEEP_FLOOR_S) return Math.min(Math.max(KEEP_FLOOR_S, Math.min(kS, mS - wS)), roomS);
  return Math.max(0, Math.min(kS, mS - wS, roomS));
}

/**
 * A rung's plan against its keep and the end: feasible when it is a candidate and p is at or above the keep at every
 * test point, and at T also at or above E. `supply` is the list built at this rung and `estimate` its own
 * (`w_c` is on it); `lowest` is `{ rung, depth, supply }` of the ladder's lowest rung, whose path on its own list is M. A stall is the lowest rung's path going under 0, which no rung can avoid.
 */
export function evaluateRung({
  rung,
  depth,
  supply,
  estimate,
  lowest,
  hS,
  kS,
  filmLeftS,
  horizonS,
}) {
  const run = (r, d, s) => simulate({ rung: r, depth: d, supply: s, hS, filmLeftS, horizonS });
  const lowSim = run(lowest.rung, lowest.depth, lowest.supply);
  const sim = rung === lowest.rung ? lowSim : run(rung, depth, supply);
  const path = lowestPath(lowSim, hS);
  const wS = fragmentWallS(estimate, rung);
  const endS = endReserveS({ depthS: depth.at(0), horizonS, filmLeftS });
  const candidate = isCandidate({ depthS: depth.at(0), kS });
  const points = sim.points.map((pt) => {
    const keepS = keepAt({ mS: path.at(pt.tS), wS, kS, filmLeftS, tS: pt.tS });
    const needS = pt.final ? Math.max(keepS, endS) : keepS;
    return {
      tS: pt.tS,
      pS: pt.pS,
      keepS,
      needS,
      final: Boolean(pt.final),
      ok: pt.pS + EPS >= needS,
    };
  });
  const failed = points.find((pt) => !pt.ok);
  return {
    feasible: candidate && !failed,
    candidate,
    firstFailS: failed ? failed.tS : null,
    points,
    mS: path.m,
    lossS: path.lossS,
    stall: path.m < 0,
    endS,
    wS,
    fetchedS: sim.fetchedS,
    doneAtS: sim.doneAtS,
  };
}

/**
 * The highest feasible single rung of `ladder` (ascending, each `{ rung, depth, supply, estimate }`, the
 * last two read at that rung); the lowest rung when none is (the least stall). `common` is what `evaluateRung` takes
 * besides the rung's own four.
 */
export function pickRung({ ladder, ...common }) {
  const evaluations = ladder.map((l) => evaluateRung({ ...common, ...l, lowest: ladder[0] }));
  const index = Math.max(
    0,
    evaluations.findLastIndex((e) => e.feasible),
  );
  return { index, evaluation: evaluations[index], evaluations, stall: evaluations[0].stall };
}
