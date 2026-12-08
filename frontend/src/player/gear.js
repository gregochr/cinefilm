// The gear's simulation (docs/engineering/gearing-plan.md, "Terms", "The condition" and decisions 3 and 4): the supply
// expected ahead, the film in hand p on a plan fragment by fragment, a rung's feasibility against its keep, the
// forced loss and the film's end. Pure: plain inputs only (the link estimate, the film in hand, the depth), nothing
// is wired into the engine. The search (pairs, the floor test, the train cap, the depth cut and the band) is at the
// foot of the file (decisions 4 and 5).

/** Seconds of film ahead no plan keeps below while the lowest rung can hold it (decision 4). */
export const KEEP_FLOOR_S = 45;
/** The most film in hand a plan must end with (decision 4's E). */
export const END_MAX_S = 300;
/** The part of a rung's depth left out of E, and of the candidacy test. */
export const END_DEPTH_MARGIN_S = 30;
/** T runs this far past the last merged stretch in view. */
export const HORIZON_PAST_S = 900;

const EPS = 1e-9;
/** Two test points this close in time are the same instant (a path is read at a point's time plus this). */
export const TIME_EPS_S = 1e-6;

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

// The first wall time at or after `t` with live supply (a link with bytes), and its film gain at `rung`; `atS` is
// Infinity when the supply is never live again.
function firstLive(supply, t, rung) {
  let from = t;
  for (;;) {
    const { endS, gain } = segmentAt(supply, from, rung);
    if (gain > 0) return { atS: from, gain };
    if (endS === Infinity) return { atS: Infinity, gain: 0 };
    from = endS;
  }
}

// The wall time at which `needS` film seconds of work started at `fromS` are done (Infinity if never), `landingTime`
// in the plans. It also charges the session's expiry (gear-rebank-plan.md, "Session expiry"): `sendS` is the send of
// the last fetch that began on live supply; where a dead span ends with this fetch still live and `endS - sendS` has
// reached `expiryS`, one restart of `restartS` is paid from that end (the fetch's work resumes after it) and the end
// is the new send. Returns the landing and the send as it stands. With `expiryS` Infinity nothing is charged.
function landingWithExpiry(supply, fromS, needS, rung, { expiryS, restartS, sendS }) {
  let t = fromS;
  let left = needS;
  let send = sendS;
  while (left > EPS) {
    const { endS, gain } = segmentAt(supply, t, rung);
    if (gain <= 0) {
      if (endS === Infinity) return { landS: Infinity, sendS: send };
      t = endS;
      if (segmentAt(supply, t, rung).gain > 0 && t - send + EPS >= expiryS) {
        send = t;
        t += restartS;
      }
    } else if (t + left / gain <= endS) {
      return { landS: t + left / gain, sendS: send };
    } else {
      left -= gain * (endS - t);
      t = endS;
    }
  }
  return { landS: t, sendS: send };
}

/**
 * p by fragment on a steady plan at `rung` (the condition): `p(0) = hS`, falls 1 s a second, rises by a fragment's
 * length when it lands, and fetches while `p < D(t)` and film is left. Tested just before each landing adds its
 * film (`{ tS, pS }`, landings at or before `horizonS`) and at `horizonS` (`final`); no test once all the film is
 * fetched, and nothing is fetched past the film's end. `filmLeftS` is Φ.
 *
 * The optional restart schedule of the re-bank (gear-rebank-plan.md, decision 2), off unless an option is given; all
 * wall times are from the start of the simulation, and nothing is fetched while a charge is paid:
 * - `chargeS`: paid as wall time from the first live supply instant at or after 0 (the server's restart at the cut);
 * - `startWallS`: only the switch (> 0) for the start's fragment: one fragment of `rung` (its `deltaS` of work) paid
 *   after the charge through the landing walk, so a dead span stretches it as it stretches any fetch and a link
 *   that changes gain is followed;
 * - `firstRestartFilmS` of 0 or less: the very first request restarts the server, a charged cut: `restartS` is paid
 *   from the first live instant at or after 0, before the start's fragment, unless `chargeS` already pays it;
 * - `firstRestartFilmS`, `restartEveryFilmS`: a further restart falls due on the landing that brings the film fetched
 *   to `firstRestartFilmS`, then every `restartEveryFilmS` more, and costs `restartS` from the first live supply
 *   instant at or after it falls due; none once p has reached D (checked on a landing before a restart due on it);
 * - `expiryS`, `lastRequestAgeS`: a fetch live at the end of a dead span that brings the idle time to `expiryS` pays
 *   one restart from that end, whatever p; idle runs from the send of the last fetch that began on live supply, before
 *   the first from `lastRequestAgeS` ago, and a restarted fetch's send is the time its restart fell due.
 */
export function simulate({
  rung,
  depth,
  supply,
  hS,
  filmLeftS,
  horizonS,
  restartS = 0,
  startWallS = 0,
  chargeS = 0,
  expiryS = Infinity,
  lastRequestAgeS = 0,
  firstRestartFilmS = Infinity,
  restartEveryFilmS = Infinity,
}) {
  const toFetchS = Math.max(0, filmLeftS - hS);
  const points = [];
  const landings = [];
  let t = 0;
  let fetchedS = 0;
  let doneAtS = toFetchS <= EPS ? 0 : null;
  let startNow = false;
  let sendS = -lastRequestAgeS;
  let restarted = false; // the next fetch is a restarted one: its send is the time its restart fell due
  let reachedD = false;
  let nextRestartFilmS = firstRestartFilmS;
  const isLive = (atS) => segmentAt(supply, atS, rung).gain > 0;
  const dueAtStart = firstRestartFilmS <= EPS;
  const startChargeS = chargeS > 0 ? chargeS : dueAtStart ? restartS : 0;
  if (dueAtStart) nextRestartFilmS = restartEveryFilmS;
  if (doneAtS === null && startChargeS > 0) {
    t = firstLive(supply, 0, rung).atS + startChargeS;
    sendS = 0;
    restarted = true;
  }
  if (doneAtS === null && startWallS > 0) {
    const { atS } = firstLive(supply, t, rung);
    if (atS < Infinity) {
      if (!restarted && atS === t) sendS = t;
      const start = landingWithExpiry(supply, t, rung.deltaS, rung, {
        expiryS,
        restartS,
        sendS,
      });
      t = start.landS;
      sendS = start.sendS;
    } else {
      t = Infinity;
    }
    restarted = false;
  }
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
    if (!restarted && isLive(t)) sendS = t;
    restarted = false;
    const fetch = landingWithExpiry(supply, t, lengthS, rung, { expiryS, restartS, sendS });
    sendS = fetch.sendS;
    const landS = fetch.landS;
    if (landS > horizonS) break;
    t = landS;
    const beforeS = hS + fetchedS - t;
    fetchedS += lengthS;
    points.push({ tS: t, pS: beforeS });
    landings.push({ tS: t, beforeS, afterS: beforeS + lengthS });
    if (toFetchS - fetchedS <= EPS) {
      doneAtS = t;
    } else {
      if (beforeS + lengthS + EPS >= depth.at(t)) reachedD = true;
      if (!reachedD && fetchedS + EPS >= nextRestartFilmS) {
        sendS = t;
        restarted = true;
        t = firstLive(supply, t, rung).atS + restartS;
        nextRestartFilmS += restartEveryFilmS;
      }
    }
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
    // The last step at or before t, by bisection (the steps are sorted by tS and the first is at 0).
    at: (t) => {
      let [lo, hi] = [0, steps.length - 1];
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (steps[mid].tS <= t) lo = mid;
        else hi = mid - 1;
      }
      return steps[lo].mS;
    },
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
 * (`w_c` is on it); `lowest` is `{ rung, depth, supply }` of the ladder's lowest rung, whose path on its own list is M. A stall is the lowest rung's path going under 0: it is reported, and the highest feasible plan plays anyway.
 * Options: `floor` drops the end target (the floor test); `endOverrideS` replaces E (the depth cut's E'); `wOverrideS`
 * replaces `w_c` (a pair's is its upper rung's); `lowSim`, the lowest rung's own simulation on this `hS`, `filmLeftS` and
 * `horizonS` (the search makes it once and hands it on; it does not depend on the keep).
 * The re-bank's options (gear-rebank-plan.md, decision 2), off unless given: `keepFromHS` simulates the lowest rung's
 * path, and from it M, the keep and λ, from that film in hand, while only the candidate's p starts from `hS` (and the
 * candidate is then always simulated on its own); the restart schedule of `simulate` (`restartS`, `startWallS`,
 * `chargeS`, `expiryS`, `lastRequestAgeS`, `firstRestartFilmS`, `restartEveryFilmS`) applies to the candidate's
 * simulation from `hS` only, never to the lowest path.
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
  floor = false,
  endOverrideS = null,
  wOverrideS = null,
  lowSim: givenLowSim = null,
  keepFromHS = null,
  ...schedule
}) {
  const lowHS = keepFromHS ?? hS;
  const lowSim =
    givenLowSim ??
    simulate({
      rung: lowest.rung,
      depth: lowest.depth,
      supply: lowest.supply,
      hS: lowHS,
      filmLeftS,
      horizonS,
    });
  // The candidate is the lowest rung's own simulation only when nothing sets it apart: `keepFromHS` or a restart
  // schedule (the candidate's alone, never the lowest path's) makes it start from its own `hS`.
  const apart = keepFromHS != null || Object.values(schedule).some((v) => v !== undefined);
  const sim =
    rung === lowest.rung && !apart
      ? lowSim
      : simulate({ rung, depth, supply, hS, filmLeftS, horizonS, ...schedule });
  const path = lowestPath(lowSim, lowHS);
  const wS = wOverrideS ?? fragmentWallS(estimate, rung);
  const endS = endOverrideS ?? endReserveS({ depthS: depth.at(0), horizonS, filmLeftS });
  const candidate = isCandidate({ depthS: depth.at(0), kS });
  const points = sim.points.map((pt) => {
    const keepS = keepAt({ mS: path.at(pt.tS + TIME_EPS_S), wS, kS, filmLeftS, tS: pt.tS });
    const needS = pt.final && !floor ? Math.max(keepS, endS) : keepS;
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
    kS,
    fetchedS: sim.fetchedS,
    doneAtS: sim.doneAtS,
  };
}

/** The rung ids that are the floor: the floor test applies to the lowest rung above them (decision 1). */
export const FLOOR_IDS = ['240p', '352p'];
/** The rung the floor test is made on, the one the floor pair rises to (decision 1). */
export const FLOOR_TEST_ID = '360p';
/**
 * The index of the floor test's rung in an ascending `ladder` of `{ rung: { id, ... }, ... }`: the rung with id
 * `FLOOR_TEST_ID`, else the lowest rung whose id is not a floor id (`FLOOR_IDS`), at least 1. The floor pair is the
 * rung just below it and it; the floor test, and the floor pair's least share, are not asked of rungs above it.
 */
export function floorUpperIndex(ladder) {
  const byId = ladder.findIndex((l) => l.rung.id === FLOOR_TEST_ID);
  if (byId > 0) return byId;
  return Math.max(
    1,
    ladder.findIndex((l) => !FLOOR_IDS.includes(l.rung.id)),
  );
}
/** A pair moves up only past this multiple of its upper rung's rate (decision 5). */
export const BAND = 1.05;
/** The train starts at this keep and never falls below it (decision 4). */
export const TRAIN_KEEP_S = 180;
/** The depth cut's least keep (decision 4, "Reduced depth"). */
export const CUT_KEEP_MIN_S = 90;
const BISECTIONS = 10;

/**
 * A pair's fluid stand-in at share `f` of the film at `b`: wall time per film second `W / δ + r / B` is linear in f,
 * so a rung of the weighted rate and the harmonic fragment length takes exactly that.
 */
export const mixRung = (a, b, f) => ({
  deltaS: 1 / (f / b.deltaS + (1 - f) / a.deltaS),
  rateKbps: f * b.rateKbps + (1 - f) * a.rateKbps,
});

/**
 * The cautious merge of two supply lists for a pair's mixed `rung` (decision 3): the union of both lists' cut points,
 * and over each segment the link with the lower film gain at `rung`. A list's last link stands past its end.
 */
export function cautiousSupply(listA, listB, rung) {
  const DEAD = { waitS: 0, kbps: 0 };
  const linkAt = (list, t) => list.find((s) => t < s.toS) ?? list.at(-1) ?? DEAD;
  const cuts = [...new Set([0, ...[...listA, ...listB].flatMap((s) => [s.fromS, s.toS])])]
    .filter((t) => Number.isFinite(t) && t >= 0)
    .sort((x, y) => x - y);
  const out = [];
  for (let i = 1; i < cuts.length; i++) {
    const mid = (cuts[i - 1] + cuts[i]) / 2;
    const [la, lb] = [linkAt(listA, mid), linkAt(listB, mid)];
    const link = filmGain(la, rung) <= filmGain(lb, rung) ? la : lb;
    const last = out.at(-1);
    if (last && sameLink(last, link)) last.toS = cuts[i];
    else out.push({ fromS: cuts[i - 1], toS: cuts[i], waitS: link.waitS, kbps: link.kbps });
  }
  return out;
}

/**
 * What a pair's plan at share `f` is judged on (decisions 3 and 4): the mixed fluid rung, the smaller depth, the
 * cautious merge of both lists at that rung, and as `w_c` the larger of the two rungs' fragment times, each on its
 * own estimate. `lo` and `hi` are ladder entries `{ rung, depth, supply, estimate }`.
 */
export function pairInputs(lo, hi, f) {
  const rung = mixRung(lo.rung, hi.rung, f);
  return {
    rung,
    depth: pairDepth(lo.depth, hi.depth),
    supply: cautiousSupply(lo.supply, hi.supply, rung),
    estimate: hi.estimate,
    wOverrideS: Math.max(fragmentWallS(lo.estimate, lo.rung), fragmentWallS(hi.estimate, hi.rung)),
  };
}

// A pair's plan on its `pairInputs`.
function evaluatePair(ladder, a, b, f, common, options = {}) {
  return evaluateRung({
    ...common,
    ...pairInputs(ladder[a], ladder[b], f),
    lowest: ladder[0],
    ...options,
  });
}

/**
 * The largest share f of the film at `b` for which the pair (a, b) is feasible, by bisection (feasibility is monotone
 * in f: wall time per film second only grows). 0 when even a sliver fails; 1 when all of b does.
 */
export function largestShare({ ladder, a, b, options, ...common }) {
  const ok = (f) => evaluatePair(ladder, a, b, f, common, options).feasible;
  if (ok(1)) return 1;
  let [lo, hi] = [0, 1];
  for (let i = 0; i < BISECTIONS; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

// A plan: the pair (a, b) at share f of b (b null on the top rung), its rate r and its evaluation.
function planOf(ladder, evaluations, a, b, f, common, { options, evaluation } = {}) {
  const rateKbps =
    b == null
      ? ladder[a].rung.rateKbps
      : (1 - f) * ladder[a].rung.rateKbps + f * ladder[b].rung.rateKbps;
  const own = b != null && f > 0 ? evaluatePair(ladder, a, b, f, common, options) : evaluations[a];
  return { a, b, f, rateKbps, evaluation: evaluation ?? own };
}

// The lowest rung's simulation on the search's `{ hS, filmLeftS, horizonS }`.
const lowestSim = (ladder, { hS, filmLeftS, horizonS }) =>
  simulate({
    rung: ladder[0].rung,
    depth: ladder[0].depth,
    supply: ladder[0].supply,
    hS,
    filmLeftS,
    horizonS,
  });

/**
 * The plan to play (decisions 4 and 5), from the top down. The highest feasible single rung from the floor test's
 * rung up (`floorUpper`, from `floorUpperIndex(ladder)` unless given), and the largest share f of the rung above it.
 * When none is: the floor test (that rung alone, its keep, no end target; then it plays alone, with no share of the
 * rung above), then the floor pair's least lower-rung share (the largest f at the upper rung that keeps the same
 * keep); when that fails, the same two steps one floor rung down (352p alone, then the pair of it and the rung
 * below), and at the end the lowest rung alone. A stall (the lowest rung's path under 0) is reported in `stall`; the highest feasible plan still plays, and the lowest rung alone only when nothing is feasible. `ladder` is
 * ascending, each `{ rung: { id, ... }, depth, supply, estimate }`; `common` is `{ hS, kS, filmLeftS, horizonS }`.
 * Returns `{ index, evaluation, evaluations, stall, plan }`, `index` the plan's lower rung; a plan decided by the
 * floor test or the floor pair carries its floor-test evaluation and `floorTest: true`.
 */
export function pickRung({ ladder, floorUpper = floorUpperIndex(ladder), ...given }) {
  // The lowest rung's own simulation is the same for every rung, pair and share the search asks about: made once.
  const common = { ...given, lowSim: lowestSim(ladder, given) };
  const evaluations = ladder.map((l) => evaluateRung({ ...common, ...l, lowest: ladder[0] }));
  const stall = evaluations[0].stall;
  const done = (a, b, f, details = {}) => {
    const plan = planOf(ladder, evaluations, a, b, f, common, details);
    const out = { index: a, evaluation: plan.evaluation, evaluations, stall, plan };
    if (!details.floorTest) return out;
    plan.floorTest = true;
    return { ...out, floorTest: true };
  };
  const above = (a) => (a + 1 < ladder.length ? a + 1 : null);
  const shareAt = (a) =>
    above(a) == null ? 0 : largestShare({ ladder, a, b: above(a), ...common });
  if (ladder.length < 2) return done(0, above(0), 0);
  const top = evaluations.findLastIndex((e, i) => i >= floorUpper && e.feasible);
  if (top >= floorUpper) return done(top, above(top), shareAt(top));
  const options = { floor: true };
  // Down the floor rungs from the floor test's own: a rung alone that passes the floor test, else the pair of it and
  // the rung below at the largest share of it that holds the keep; when nothing holds, the lowest rung alone.
  for (let u = floorUpper; u >= 1; u--) {
    const alone = evaluateRung({ ...common, ...ladder[u], lowest: ladder[0], ...options });
    if (alone.feasible) return done(u, above(u), 0, { evaluation: alone, floorTest: true });
    const f = largestShare({ ladder, a: u - 1, b: u, options, ...common });
    if (f > 0) return done(u - 1, u, f, { options, floorTest: true });
  }
  return done(0, above(0), 0);
}

/**
 * The band (decision 5): `current` is `{ a, b }` of the plan now playing. A pair moves up only when the search's
 * rate is past `BAND` times r(b), and moves down at once, with no band, when its lower rung alone is infeasible; else
 * it stays, at its own largest share. Returns what `pickRung` does. There is no band on or below the floor pair.
 */
export function pickWithBand({ ladder, current, floorUpper = floorUpperIndex(ladder), ...common }) {
  const found = pickRung({ ladder, floorUpper, ...common });
  const { a, b } = current ?? {};
  if (a == null || b == null || a < floorUpper || !found.evaluations[a].feasible) return found;
  if (found.plan.rateKbps > BAND * ladder[b].rung.rateKbps) return found;
  if (found.plan.a === a && found.plan.b === b) return found; // the search's own pair, at its own largest share
  const f = largestShare({ ladder, a, b, ...common });
  const plan = planOf(ladder, found.evaluations, a, b, f, common);
  return { ...found, index: a, evaluation: plan.evaluation, plan };
}

/** The train's state: a stretch list is sticky for the playback, `onTrain` counts only while it stands. */
export function trainState(previous, { stretches, onTrain }) {
  const fromList = Boolean(previous?.fromList) || stretches.length > 0;
  return { fromList, capped: fromList || Boolean(onTrain) };
}

/** On the train the rungs at or below `champagneBase` (an index) are candidates, and K starts at 180. */
export const capLadder = (ladder, champagneIndex) => ladder.slice(0, champagneIndex + 1);
export const trainKeepS = (kS, capped) => (capped ? Math.max(kS, TRAIN_KEEP_S) : kS);

/** The depth cut's keep and end at a rung of depth D: `K' = max(90, min(K, D - 60))`, `E' = D - 30` (less the film past T). */
export function reducedKeep({ kS, depthS }) {
  const keepS = Math.max(CUT_KEEP_MIN_S, Math.min(kS, depthS - 60));
  const endS = depthS - 30;
  return { kS: keepS, endS, usable: endS >= keepS };
}

/**
 * `pickRung`, and while hls.js's depth is cut (`depthCut`) with no candidate left, the highest rung that keeps K' and
 * reaches `E' = min(D - 30, Φ - T)`: its plan is that rung alone with its cut evaluation. `safetyNet: true` when no
 * rung does.
 */
export function pickWithCut({ ladder, depthCut = false, ...common }) {
  const found = pickRung({ ladder, ...common });
  if (!depthCut || found.evaluations.some((e) => e.candidate)) return found;
  const cutEvaluations = ladder.map((l) => {
    const cut = reducedKeep({ kS: common.kS, depthS: l.depth.at(0) });
    const endOverrideS = Math.min(cut.endS, common.filmLeftS - common.horizonS);
    return cut.usable
      ? evaluateRung({ ...common, ...l, lowest: ladder[0], kS: cut.kS, endOverrideS })
      : null;
  });
  const index = cutEvaluations.findLastIndex((e) => e?.feasible);
  if (index < 0) return { ...found, safetyNet: true };
  const evaluation = cutEvaluations[index];
  const plan = { a: index, b: null, f: 0, rateKbps: ladder[index].rung.rateKbps, evaluation };
  return { ...found, index, evaluation, plan };
}

/** The bank is off once R sits this far under hls.js's depth for `NEEDED_QUIET_STEPS` steps in a row (decision 7). */
export const NEEDED_OFF_BELOW_S = 60;
/** Steps (5 s each) in a row under `depth - NEEDED_OFF_BELOW_S` before the bank is off: a quiet minute. */
export const NEEDED_QUIET_STEPS = 12;

/**
 * R(t) at the plan's rate r* (decisions 5 and 7): the film in hand needed at t to hold the keep through every later
 * test point and to reach E at T, **with the forced loss left out** (M taken as unbounded, so a dead stretch and a
 * slow live spell both give "the keep plus what the link costs"): `keep_R(t) = min(max(45, K), Φ − t)`, K being the
 * keep the plan was judged on (`plan.evaluation.kS`, K' for a depth-cut plan). Worked backwards over the plan's supply
 * list on the fluid gain γ of the plan's rung (the pair's mixed rung for a pair):
 * `chain(t) = max(keep_R(t), chain(next) + (1 − γ) × (next − t))`, `chain(T) = max(keep_R(T), E)` (E left out for a
 * floor-test plan, as in `evaluateRung`), and **R = chain + w**, one fragment's wall time (the plan's own) added once
 * everywhere: the fluid chain runs up to about a fragment under the simulation, and the margin errs deeper. Not
 * capped at the depth, and it may exceed h: that is what "needed" detects. Returns `{ at(t), points, maxS, nowS,
 * pinchS }`: `points` `[{ tS, rS }]` at the list's cuts, `maxS` the largest R in view, `nowS` R(0), and `pinchS` the
 * earliest time whose keep or end target sets R(0): the pinch.
 */
export function requiredCurve({ plan, ladder, filmLeftS, horizonS }) {
  if (horizonS <= 0) return { at: () => 0, points: [], maxS: 0, nowS: 0, pinchS: 0 };
  const paired = plan.b != null && plan.f > 0;
  const { rung, supply } = paired
    ? pairInputs(ladder[plan.a], ladder[plan.b], plan.f)
    : ladder[plan.a];
  const { wS, endS, kS } = plan.evaluation;
  const keepOf = (tS) => Math.min(Math.max(KEEP_FLOOR_S, kS), filmLeftS - tS);
  const finalS = Math.max(keepOf(horizonS), plan.floorTest ? 0 : endS);
  // keep_R bends where the film left falls to the keep: a point of the chain too.
  const bendS = filmLeftS - Math.max(KEEP_FLOOR_S, kS);
  const cuts = [...new Set([0, horizonS, bendS, ...supply.flatMap((s) => [s.fromS, s.toS])])]
    .filter((t) => Number.isFinite(t) && t >= 0 && t <= horizonS)
    .sort((x, y) => x - y);
  const linkAt = (t) => supply.find((s) => t < s.toS) ?? supply.at(-1);
  let chainS = finalS;
  let pinchS = horizonS;
  const segments = [];
  const points = [{ tS: horizonS, rS: chainS + wS }];
  for (let i = cuts.length - 1; i >= 1; i--) {
    const [fromS, toS] = [cuts[i - 1], cuts[i]];
    const gain = filmGain(linkAt((fromS + toS) / 2), rung);
    segments.push({ fromS, toS, gain, endChainS: chainS });
    const carryS = chainS + (1 - gain) * (toS - fromS);
    const keepS = keepOf(fromS);
    if (keepS >= carryS) {
      chainS = keepS;
      pinchS = fromS;
    } else {
      chainS = carryS;
    }
    points.unshift({ tS: fromS, rS: chainS + wS });
  }
  const at = (t) => {
    const tS = Math.min(Math.max(t, 0), horizonS);
    const seg = segments.find((s) => s.fromS <= tS && tS <= s.toS);
    return wS + Math.max(keepOf(tS), seg.endChainS + (1 - seg.gain) * (seg.toS - tS));
  };
  return { at, points, maxS: Math.max(...points.map((p) => p.rS)), nowS: chainS + wS, pinchS };
}

/**
 * The bank's need with hysteresis (decision 7). On when R at r* rises above hls.js's current depth `depthS` (480 s,
 * 240 s after a cut) anywhere in view (`requiredS`, the curve's `maxS`); off after `NEEDED_QUIET_STEPS` steps in a row
 * under `depthS - NEEDED_OFF_BELOW_S` (420 s, 180 s). A step between the two keeps it as it was and restarts the count.
 * `previous` is the last answer `{ needed, quietSteps }`.
 */
export function neededStep({ requiredS, depthS, previous }) {
  const { needed = false, quietSteps = 0 } = previous ?? {};
  if (requiredS > depthS) return { needed: true, quietSteps: 0 };
  if (!needed) return { needed: false, quietSteps: 0 };
  if (requiredS >= depthS - NEEDED_OFF_BELOW_S) return { needed: true, quietSteps: 0 };
  if (quietSteps + 1 >= NEEDED_QUIET_STEPS) return { needed: false, quietSteps: 0 };
  return { needed: true, quietSteps: quietSteps + 1 };
}

/**
 * The front need: R at r* at the start of the next merged stretch (the first one not yet over; a begun one counts
 * from now), 0 when there is none. `stretches` are merged `{ start, end }` in seconds from now.
 */
export function frontNeedS({ curve, stretches }) {
  const next = stretches.find((s) => s.end > 0);
  return next ? curve.at(Math.max(0, next.start)) : 0;
}
