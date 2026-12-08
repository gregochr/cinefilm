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
  pairInputs,
  simulate,
} from './gear.js';

/** A b-run is this many seconds of film, no more and no less (decision 6). */
export const MIN_RUN_S = 240;
/** Under this share the pair is played as a alone. */
export const A_ONLY_BELOW_F = 0.05;

const EPS = 1e-9;

/**
 * An a-run lasts `x × (1 − f) / f` seconds of film, x the b film the run before it played (`MIN_RUN_S`, or less when
 * it was cut), so b gets the share f of the film.
 */
export const aRunS = (f, bFilmS = MIN_RUN_S) => (bFilmS * (1 - f)) / f;

/**
 * A dropped rise is refused for at most this much film fetched since the cut: a whole cycle at f = 0.5, an a-run and a
 * b-run. Without a bound a stale low f on the pair in force (a only) could refuse it for ever.
 */
export const DROP_HOLD_S = aRunS(0.5) + MIN_RUN_S;

/** The state before the first fragment: in an a-run already complete, so b starts at the first feasible fragment. */
export const initialMix = () => ({
  pair: null,
  dropped: null,
  heldS: 0,
  phase: 'a',
  runS: Infinity,
  pending: null,
  bPlayedS: MIN_RUN_S,
});

/** Film fetched counts, a held answer does not: the caller adds each landed fragment's film to the current run. */
export const fragmentLanded = (state, filmS) => ({
  ...state,
  runS: state.runS + filmS,
  heldS: state.dropped ? (state.heldS ?? 0) + filmS : 0,
});

// Order of pairs: by the lower rung's rate, then the upper's. Negative when `next` is the lower pair (a fall).
const comparePairs = (next, current) =>
  next.a.rateKbps - current.a.rateKbps || next.b.rateKbps - current.b.rateKbps;

const samePair = (x, y) => x.a.id === y.a.id && x.b.id === y.b.id;
const keyOf = (pair) => ({ aId: pair.a.id, bId: pair.b.id });
const sameKey = (key, pair) => key.aId === pair.a.id && key.bId === pair.b.id;

// An a-run ends when its film reaches its length, at the first fragment boundary at or after it.
const aRunDone = (state, f) => state.runS + EPS >= aRunS(f, state.bPlayedS);

/**
 * Settle which pair is in force (decision 6): a fall goes to the new lower rung at once; a rise waits for a b-run in
 * progress to end, and during an a-run goes to the new lower rung first too, with a fresh a-run. A rise a cut
 * dropped (`dropped`, its rungs only: the share f moves a little at every step) is refused while the plan mixes (f at
 * `A_ONLY_BELOW_F` or more). Below that the plan is a single rung, which plays a only: it is taken at once (during an
 * a-run), but `dropped` and `heldS` stay, and while the pair in force has the dropped rungs no b-run starts (see
 * `nextRung`). A fall carries `dropped` and `heldS` through, so
 * a dip and a return to the old pair cannot lift the hold. `dropped` clears on a rise to other rungs, after
 * `DROP_HOLD_S` of film fetched since the cut, and when the pair in force completes a b-run. The search returning the pair in force does not clear
 * it, so a flicker between the two cannot take the dropped pair straight back.
 */
function adoptPair(held, wanted) {
  const state =
    held.dropped && (held.heldS ?? 0) >= DROP_HOLD_S ? { ...held, dropped: null } : held;
  if (!state.pair) return { ...state, pair: wanted, pending: null, dropped: null };
  // The same pair again: its share f is the search's latest, so the pair in force is the one just given.
  if (samePair(state.pair, wanted)) return { ...state, pair: wanted, pending: null };
  if (comparePairs(wanted, state.pair) < 0) {
    // A fall carries the hold through: the dropped rungs stay refused, and the count of film goes on.
    return {
      pair: wanted,
      phase: 'a',
      runS: 0,
      pending: null,
      bPlayedS: MIN_RUN_S,
      dropped: state.dropped ?? null,
      heldS: state.heldS ?? 0,
    };
  }
  if (state.dropped && sameKey(state.dropped, wanted)) {
    if (wanted.f >= A_ONLY_BELOW_F || state.phase === 'b') return { ...state, pending: null };
    return { ...state, pair: wanted, phase: 'a', runS: 0, pending: null, bPlayedS: MIN_RUN_S };
  }
  return state.phase === 'b'
    ? { ...state, pending: wanted, dropped: null }
    : { pair: wanted, phase: 'a', runS: 0, pending: null, bPlayedS: MIN_RUN_S, dropped: null };
}

// A completed b-run hands over to a waiting rise, with a fresh start. A cut drops it: the higher rung failed, so the
// rise it waited on is stale; its rungs are remembered as dropped, and the film fetched since is counted from zero
// (`heldS`). The old pair stays, its a-run sized by the film played. A completed run is fresh evidence that the rung
// holds, so it clears `dropped`.
const endBRun = (state, cut) => {
  if (cut) {
    const dropped = state.pending ? keyOf(state.pending) : state.dropped;
    const heldS = state.pending ? 0 : (state.heldS ?? 0);
    return { ...state, phase: 'a', runS: 0, pending: null, bPlayedS: state.runS, dropped, heldS };
  }
  return state.pending
    ? {
        pair: state.pending,
        phase: 'a',
        runS: 0,
        pending: null,
        bPlayedS: MIN_RUN_S,
        dropped: null,
      }
    : { ...state, phase: 'a', runS: 0, bPlayedS: MIN_RUN_S, dropped: null };
};

/**
 * The rung for the next fragment. `pair` is the search's plan `{ a, b, f, floor }` (rungs `{ id, deltaS, rateKbps }`,
 * `f` the share at b, `floor` a floor pair); the pair in force carries its own latest f. `floorPassed` the floor test's result, and `feasibleFor(pair)(bFilmS)` whether "b for
 * `bFilmS` seconds of film, then a" is feasible now for the pair in force (see `mixFeasibility`). Idempotent until a fragment lands.
 * Returns `{ which: 'a' | 'b', rung, state }`.
 */
export function nextRung({ state, pair, floorPassed = false, feasibleFor }) {
  if (!Number.isFinite(pair.f)) throw new Error('nextRung: the pair carries no share f');
  let s = adoptPair(state, pair);
  const answer = (which, next) => ({ which, rung: next.pair[which], state: next });
  // The floor pair (u - 1, u) of the floor chain (`floor`, a plan with floorTest and f > 0) leaves its lower rung at
  // the first fragment u alone passes the floor test (`floorPassed`; u is 360p, or 352p after the chain steps down):
  // the search then returns u alone, and u plays steady.
  if (pair.floor && floorPassed) {
    return answer('b', { ...s, phase: 'a', runS: Infinity, pending: null, bPlayedS: MIN_RUN_S });
  }
  if (s.phase === 'b') {
    const complete = s.runS + EPS >= MIN_RUN_S;
    // Cut: "b for one more fragment, then a" no longer holds on the near-term supply.
    const cut = !complete && s.runS > 0 && !feasibleFor(s.pair)(s.pair.b.deltaS);
    if (!complete && !cut) return answer('b', s);
    s = endBRun(s, cut);
  }
  const f = s.pair.f;
  // While the pair in force has the dropped rungs and the hold has not run out, a only, whatever f the search gives.
  const held = Boolean(s.dropped) && sameKey(s.dropped, s.pair);
  if (held || f < A_ONLY_BELOW_F || !aRunDone(s, f) || !feasibleFor(s.pair)(MIN_RUN_S)) {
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
 * p, E and candidacy by its smaller depth. `bFilmS` of 0 is a alone. `floor` (a floor pair) drops the end target, as
 * the floor test does. `pairSupply` and `pairW`, when given, are the
 * pair's own list and fragment wall time (the cautious merge of a's and b's), used for both phases in place of each
 * rung's own.
 */
export function evaluateMix({
  a,
  b,
  bFilmS,
  lowest,
  hS,
  kS,
  filmLeftS,
  horizonS,
  pairSupply = null,
  pairW = null,
  floor = false,
}) {
  const depth = pairDepth(a.depth, b.depth);
  const run = (entry, d, supply, h, left, horizon) =>
    simulate({ rung: entry.rung, depth: d, supply, hS: h, filmLeftS: left, horizonS: horizon });
  const lowSim = run(lowest, lowest.depth, lowest.supply, hS, filmLeftS, horizonS);
  const path = lowestPath(lowSim, hS);
  const first = run(
    b,
    depth,
    pairSupply ?? b.supply,
    hS,
    Math.min(filmLeftS, hS + bFilmS),
    horizonS,
  );
  const tagged = first.points.map((pt) => ({ ...pt, entry: b }));
  if (first.doneAtS !== null && horizonS - first.doneAtS > EPS) {
    const offS = first.doneAtS;
    const second = run(
      a,
      shiftDepth(depth, offS),
      shiftSupply(pairSupply ?? a.supply, offS),
      first.landings.at(-1)?.afterS ?? hS,
      filmLeftS - offS,
      horizonS - offS,
    );
    tagged.push(...second.points.map((pt) => ({ ...pt, tS: pt.tS + offS, entry: a })));
  }
  const endS = endReserveS({ depthS: depth.at(0), horizonS, filmLeftS });
  const points = tagged.map((pt) => {
    const wS = pairW ?? fragmentWallS(pt.entry.estimate, pt.entry.rung);
    const keepS = keepAt({ mS: path.at(pt.tS), wS, kS, filmLeftS, tS: pt.tS });
    const needS = pt.final && !floor ? Math.max(keepS, endS) : keepS;
    return { tS: pt.tS, pS: pt.pS, keepS, needS, ok: pt.pS + EPS >= needS };
  });
  const failed = points.find((pt) => !pt.ok);
  const candidate = isCandidate({ depthS: depth.at(0), kS });
  return { feasible: candidate && !failed, candidate, firstFailS: failed?.tS ?? null, points };
}

/**
 * `feasibleFor` for `nextRung`: `pair => bFilmS => boolean`, the plan "b for `bFilmS`, then a" on the simulator, from
 * the film in hand now. `entryOf(rung)` gives the rung's ladder entry `{ rung, depth, supply, estimate }`. The pair is
 * judged as the search judges it (`pairInputs`, at the pair's own share `pair.f`, which is required): on the cautious
 * merge of a's and b's lists at the mixed rung, with `w` the larger of the two rungs' own.
 */
export const mixFeasibility =
  ({ entryOf, ...common }) =>
  (pair) => {
    if (!Number.isFinite(pair.f)) throw new Error('mixFeasibility: the pair carries no share f');
    const [a, b] = [entryOf(pair.a), entryOf(pair.b)];
    const merged = pairInputs(a, b, pair.f);
    return (bFilmS) =>
      evaluateMix({
        ...common,
        a,
        b,
        bFilmS,
        floor: Boolean(pair.floor),
        pairSupply: merged.supply,
        pairW: merged.wOverrideS,
      }).feasible;
  };
