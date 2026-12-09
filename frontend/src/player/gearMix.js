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
  TIME_EPS_S,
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
 * A hold (the cap on rungs a cut sets) lasts at most this much film fetched since the cut: a whole cycle at f = 0.5,
 * an a-run and a b-run. Without a bound a stale plan could keep the cap for ever.
 */
export const DROP_HOLD_S = aRunS(0.5) + MIN_RUN_S;

/** The state before the first fragment: in an a-run already complete, so b starts at the first feasible fragment. */
export const initialMix = () => ({
  pair: null,
  hold: null,
  phase: 'a',
  runS: Infinity,
  pending: null,
  bPlayedS: MIN_RUN_S,
});

/** Film fetched counts, a held answer does not: the caller adds each landed fragment's film to the current run. */
export const fragmentLanded = (state, filmS) => ({
  ...state,
  runS: state.runS + filmS,
  hold: state.hold ? { ...state.hold, heldS: state.hold.heldS + filmS } : null,
});

// Order of pairs: by the lower rung's rate, then the upper's. Negative when `next` is the lower pair (a fall).
const comparePairs = (next, current) =>
  next.a.rateKbps - current.a.rateKbps || next.b.rateKbps - current.b.rateKbps;

const samePair = (x, y) => x.a.id === y.a.id && x.b.id === y.b.id;

// An a-run ends when its film reaches its length, at the first fragment boundary at or after it.
const aRunDone = (state, f) => state.runS + EPS >= aRunS(f, state.bPlayedS);

/**
 * The hold is a cap on rungs, not a refusal of plans. After a cut of a b-run that had a rise waiting (the cut b-rung
 * failed), the cap is that rung until `DROP_HOLD_S` of film has been fetched or a b-run on the cap rung completes.
 * Every plan from the search passes through the clip first, then the ordinary rules: a plan whose b is above the cap
 * and whose a is at or under it plays a only (f = 0, still a pair); a plan whose a is above the cap is clipped to the
 * cap rung alone (f = 0, the plan's a as its upper rung); the rest is untouched. Nothing else is refused, so falls,
 * rises, flickers and dips are all ordinary, and no sequence of them can reach a rung above the cap.
 */
function clip(hold, plan) {
  if (!hold) return plan;
  const cap = hold.capRung.rateKbps;
  if (plan.a.rateKbps > cap) return { a: hold.capRung, b: plan.a, f: 0, floor: false };
  if (plan.b.rateKbps > cap) return { ...plan, f: 0, floor: false };
  return plan;
}

/**
 * Settle which pair is in force (decision 6): a fall goes to the new lower rung at once; a rise waits for a b-run in
 * progress to end, and during an a-run goes to the new lower rung first too, with a fresh a-run.
 */
function adoptPair(state, wanted) {
  if (!state.pair) return { ...state, pair: wanted, pending: null };
  // The same pair again: its share f is the search's latest, so the pair in force is the one just given.
  if (samePair(state.pair, wanted)) return { ...state, pair: wanted, pending: null };
  // A pair that plays a only (f under `A_ONLY_BELOW_F`) and another with the same a are one and the same play: the new
  // upper rung is taken without a fresh run, so a far-off upper rung in one plan (the hold's clip builds the pair
  // from the plan's a) cannot reset the a-run.
  if (state.phase === 'a' && state.pair.f < A_ONLY_BELOW_F && state.pair.a.id === wanted.a.id) {
    return { ...state, pair: wanted, pending: null };
  }
  const fresh = {
    pair: wanted,
    phase: 'a',
    runS: 0,
    pending: null,
    bPlayedS: MIN_RUN_S,
    hold: state.hold,
  };
  if (comparePairs(wanted, state.pair) < 0) return fresh;
  return state.phase === 'b' ? { ...state, pending: wanted } : fresh;
}

// A completed b-run hands over to a waiting rise, with a fresh start, and a b-run on the cap rung ends the hold (fresh
// evidence that the rung holds). A cut drops a waiting rise: the cut b-rung is the new cap, counted from zero, and the
// old pair stays, its a-run sized by the film played. A cut with nothing waiting keeps the hold, if any, as it is.
const endBRun = (state, cut) => {
  if (cut) {
    const hold = state.pending ? { capRung: state.pair.b, heldS: 0 } : (state.hold ?? null);
    return { ...state, phase: 'a', runS: 0, pending: null, bPlayedS: state.runS, hold };
  }
  const hold = state.hold?.capRung.id === state.pair.b.id ? null : state.hold;
  return state.pending
    ? { pair: state.pending, phase: 'a', runS: 0, pending: null, bPlayedS: MIN_RUN_S, hold }
    : { ...state, phase: 'a', runS: 0, bPlayedS: MIN_RUN_S, hold };
};

/**
 * The rung for the next fragment. `plan` is the search's plan `{ a, b, f, floor }` (rungs `{ id, deltaS, rateKbps }`,
 * `f` the share at b, `floor` a floor pair); the pair in force carries its own latest f. `floorPassed` the floor test's
 * result, and `feasibleFor(pair)(bFilmS)` whether "b for `bFilmS` seconds of film, then a" is feasible now for the
 * pair in force (see `mixFeasibility`). Idempotent until a fragment lands. The plan goes through the hold's clip (see
 * `clip`) first. Returns `{ which: 'a' | 'b', rung, state }`.
 *
 * `holdA` (the re-bank's refill is held at the pair's a, gear-rebank-plan.md decision 2): the run state changes only
 * by a fall, which runs `adoptPair` as always. The answer is a and no b-run ever starts; a rise is refused (the pair
 * and the state stay, a is returned); the floor pair whose floor test has passed still returns its b. Clearing it, the
 * next call goes on from the state as left.
 */
export function nextRung({ state, pair: plan, floorPassed = false, feasibleFor, holdA = false }) {
  if (!Number.isFinite(plan.f)) throw new Error('nextRung: the pair carries no share f');
  const open = state.hold && state.hold.heldS >= DROP_HOLD_S ? { ...state, hold: null } : state;
  const pair = clip(open.hold, plan);
  const refused =
    holdA && open.pair && !samePair(open.pair, pair) && comparePairs(pair, open.pair) >= 0;
  let s = refused ? open : adoptPair(open, pair);
  const answer = (which, next) => ({ which, rung: next.pair[which], state: next });
  // The floor pair (u - 1, u) of the floor chain (`floor`, a plan with floorTest and f > 0) leaves its lower rung at
  // the first fragment u alone passes the floor test (`floorPassed`; u is 360p, or 352p after the chain steps down):
  // the search then returns u alone, and u plays steady.
  if (!refused && pair.floor && pair.f > 0 && floorPassed) {
    return answer('b', { ...s, phase: 'a', runS: Infinity, pending: null, bPlayedS: MIN_RUN_S });
  }
  if (holdA) return answer('a', s);
  if (s.phase === 'b') {
    const complete = s.runS + EPS >= MIN_RUN_S;
    // Cut: "b for one more fragment, then a" no longer holds on the near-term supply.
    const cut = !complete && s.runS > 0 && !feasibleFor(s.pair)(s.pair.b.deltaS);
    if (!complete && !cut) return answer('b', s);
    s = endBRun(s, cut);
  }
  const f = s.pair.f;
  if (f < A_ONLY_BELOW_F || !aRunDone(s, f) || !feasibleFor(s.pair)(MIN_RUN_S)) {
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
  } else if (first.doneAtS !== null && hS + bFilmS + EPS < filmLeftS) {
    // The b film ends at the horizon with film still to fetch: the first run takes its run boundary for the film's end
    // and emits no final point, and the second run is skipped, so judge the horizon here, as a final point (E applies).
    const handoverS = first.landings.at(-1)?.afterS ?? hS;
    tagged.push({
      tS: horizonS,
      pS: handoverS - (horizonS - first.doneAtS),
      final: true,
      entry: a,
    });
  }
  const endS = endReserveS({ depthS: depth.at(0), horizonS, filmLeftS });
  const points = tagged.map((pt) => {
    const wS = pairW ?? fragmentWallS(pt.entry.estimate, pt.entry.rung);
    const keepS = keepAt({ mS: path.at(pt.tS + TIME_EPS_S), wS, kS, filmLeftS, tS: pt.tS });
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
