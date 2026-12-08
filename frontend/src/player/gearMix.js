// The gear's mix (docs/engineering/gearing-plan.md, decision 6): how a pair (a, b) with share f at b is played, in
// committed runs. Pure: the pair, f and the floor test's result are plain inputs (G2a2 finds them) and nothing is
// wired into the engine. Where a run's feasibility is asked, `mixFeasibility` answers it on G2a1's simulator.

import {
  endReserveS,
  fragmentWallS,
  isCandidate,
  keepAt,
  lowestPath,
  pairDepth,
  simulate,
} from './gear.js';

/** A b-run is this many seconds of film, no more and no less (decision 6). */
export const MIN_RUN_S = 240;
/** Under this share the pair is played as a alone. */
export const A_ONLY_BELOW_F = 0.05;

const EPS = 1e-9;

/** An a-run lasts `MIN_RUN_S × (1 − f) / f` seconds of film, so b gets the share f of the film. */
export const aRunS = (f) => (MIN_RUN_S * (1 - f)) / f;

/** The state before the first fragment: in an a-run already complete, so b starts at the first feasible fragment. */
export const initialMix = () => ({ pair: null, phase: 'a', runS: Infinity, pending: null });

/** Film fetched counts, a held answer does not: the caller adds each landed fragment's film to the current run. */
export const fragmentLanded = (state, filmS) => ({ ...state, runS: state.runS + filmS });

// Order of pairs: by the lower rung's rate, then the upper's. Negative when `next` is the lower pair (a fall).
const comparePairs = (next, current) =>
  next.a.rateKbps - current.a.rateKbps || next.b.rateKbps - current.b.rateKbps;

const samePair = (x, y) => x.a.id === y.a.id && x.b.id === y.b.id;

// Whether an a-run is complete, to the nearest fragment: it may end one fragment before the exact length.
const aRunDone = (state, f, deltaS) => state.runS + deltaS / 2 + EPS >= aRunS(f);

/**
 * Settle which pair is in force (decision 6): a fall goes to the new lower rung at once; a rise waits for a b-run in
 * progress to end, and is taken at once during an a-run.
 */
function adoptPair(state, wanted) {
  if (!state.pair) return { ...state, pair: wanted, pending: null };
  if (samePair(state.pair, wanted)) return { ...state, pending: null };
  if (comparePairs(wanted, state.pair) < 0) {
    return { pair: wanted, phase: 'a', runS: 0, pending: null };
  }
  return state.phase === 'b'
    ? { ...state, pending: wanted }
    : { ...state, pair: wanted, pending: null };
}

const endBRun = (state) => ({
  pair: state.pending ?? state.pair,
  phase: 'a',
  runS: 0,
  pending: null,
});

/**
 * The rung for the next fragment. `pair` is `{ a, b, floor }` (rungs `{ id, deltaS, rateKbps }`; `floor` marks the
 * (240p, 360p) pair), `f` the share at b, `floorPassed` the floor test's result, and `feasible(bFilmS)` whether "b for
 * `bFilmS` seconds of film, then a" is feasible now (see `mixFeasibility`). Idempotent until a fragment lands.
 * Returns `{ which: 'a' | 'b', rung, state }`.
 */
export function nextRung({ state, pair, f, floorPassed = false, feasible }) {
  let s = adoptPair(state, pair);
  const answer = (which, next) => ({ which, rung: next.pair[which], state: next });
  // 240p is left at the first fragment the floor test passes: the floor pair plays 360p steady.
  if (pair.floor && floorPassed) {
    return answer('b', { ...s, phase: 'a', runS: Infinity, pending: null });
  }
  if (s.phase === 'b') {
    const complete = s.runS + EPS >= MIN_RUN_S;
    // Cut: "b for one more fragment, then a" no longer holds on the near-term supply.
    const cut = !complete && s.runS > 0 && !feasible(s.pair.b.deltaS);
    if (!complete && !cut) return answer('b', s);
    s = endBRun(s);
  }
  if (f >= 1) return answer('b', s);
  if (f < A_ONLY_BELOW_F || !aRunDone(s, f, s.pair.a.deltaS) || !feasible(MIN_RUN_S)) {
    return answer('a', s);
  }
  return answer('b', { ...s, phase: 'b', runS: 0 });
}

const shiftSupply = (supply, byS) =>
  supply
    .filter((seg) => seg.toS > byS)
    .map((seg) => ({ ...seg, fromS: Math.max(0, seg.fromS - byS), toS: seg.toS - byS }));

const shiftDepth = (depth, byS) => ({
  at: (t) => depth.at(t + byS),
  changeAfter: (t) => depth.changeAfter(t + byS) - byS,
});

/**
 * The plan "b for `bFilmS` seconds of film, then a to the horizon" against the keep and the end, as `evaluateRung`
 * judges a single rung. `a`, `b` and `lowest` are ladder entries `{ rung, depth, supply, estimate }`; the pair caps
 * p, E and candidacy by its smaller depth. `bFilmS` of 0 is a alone.
 */
export function evaluateMix({ a, b, bFilmS, lowest, hS, kS, filmLeftS, horizonS }) {
  const depth = pairDepth(a.depth, b.depth);
  const run = (entry, d, supply, h, left, horizon) =>
    simulate({ rung: entry.rung, depth: d, supply, hS: h, filmLeftS: left, horizonS: horizon });
  const lowSim = run(lowest, lowest.depth, lowest.supply, hS, filmLeftS, horizonS);
  const path = lowestPath(lowSim, hS);
  const first = run(b, depth, b.supply, hS, Math.min(filmLeftS, hS + bFilmS), horizonS);
  const tagged = first.points.map((pt) => ({ ...pt, entry: b }));
  if (first.doneAtS !== null && horizonS - first.doneAtS > EPS) {
    const offS = first.doneAtS;
    const second = run(
      a,
      shiftDepth(depth, offS),
      shiftSupply(a.supply, offS),
      first.landings.at(-1)?.afterS ?? hS,
      filmLeftS - offS,
      horizonS - offS,
    );
    tagged.push(...second.points.map((pt) => ({ ...pt, tS: pt.tS + offS, entry: a })));
  }
  const endS = endReserveS({ depthS: depth.at(0), horizonS, filmLeftS });
  const points = tagged.map((pt) => {
    const wS = fragmentWallS(pt.entry.estimate, pt.entry.rung);
    const keepS = keepAt({ mS: path.at(pt.tS), wS, kS, filmLeftS, tS: pt.tS });
    const needS = pt.final ? Math.max(keepS, endS) : keepS;
    return { tS: pt.tS, pS: pt.pS, keepS, needS, ok: pt.pS + EPS >= needS };
  });
  const failed = points.find((pt) => !pt.ok);
  const candidate = isCandidate({ depthS: depth.at(0), kS });
  return { feasible: candidate && !failed, candidate, firstFailS: failed?.tS ?? null, points };
}

/** `feasible(bFilmS)` for `nextRung`: the plan "b for `bFilmS`, then a" on the simulator, from the film in hand now. */
export const mixFeasibility = (common) => (bFilmS) => evaluateMix({ ...common, bFilmS }).feasible;
