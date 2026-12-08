// The gear-aware re-bank's decision (docs/engineering/gear-rebank-plan.md, "The mechanism", decisions 1 to 5 and R1).
// When hls.js is full and idle and its buffer holds film below the gear's rung past the gear's own end target, the film
// from the first such fragment to the end is flushed and fetched again at the gear's rung, provided the gear's own
// simulation of the plan's lower rung c*, run from the film that stays and charged the server's restarts, keeps every
// keep the gear would hold without the flush. Pure: plain inputs only, nothing is read from the engine and nothing
// calls it yet. `gear.js` knows nothing of this file: the restart's cost is passed into its options.
import {
  END_DEPTH_MARGIN_S,
  END_MAX_S,
  FLOOR_IDS,
  TIME_EPS_S,
  evaluateRung,
  fragmentWallS,
  keepAt,
  lowestPath,
  simulate,
  trainKeepS,
} from './gear.js';
import { HOLE_S } from './buffered.js';
import { MID_S } from './linkSupply.js';

/** The server's restart at a cut, in wall seconds (sized in the plan's "What the server does", path 1). */
export const REBANK_RESTART_S = 20;
/** A re-bank replaces at least this many seconds of low film. */
export const REBANK_MIN_GAIN_S = 30;
/** No re-bank within this long of the safety net's exit, a start, a seek, a reconnect or a rebuild. */
export const REBANK_SETTLE_S = 60;
/** No re-bank within this long of the last one's end, by anything but a seek. */
export const REBANK_GAP_S = 300;
/** hls.js has only topped up at playing pace for this long. */
export const REBANK_IDLE_S = 30;
/** The server expires a session idle for this long (`cinefilm.transcode.expiry`, 10 minutes). */
export const SERVER_EXPIRY_S = 600;
/** The margin taken off it: the 5 s step, the sweep's 2 s grain and a request's flight, rounded up. */
export const EXPIRY_MARGIN_S = 60;
/** The idle time that charges a restart: `SERVER_EXPIRY_S - EXPIRY_MARGIN_S`. */
export const REBANK_EXPIRY_S = SERVER_EXPIRY_S - EXPIRY_MARGIN_S;
/** The server deletes segments starting more than this many seconds before its playhead. */
export const SERVER_BEHIND_S = 120;
/** A restarted run stops 3 minutes ahead: a further restart for every this much film fetched after a cut. */
export const REBANK_RESTART_EVERY_FILM_S = 180;
/** Active time of evidence the estimate needs before a re-bank. */
export const REBANK_EVIDENCE_S = MID_S;
/** Film this close to the end of the film counts as all fetched. */
export const ALL_FETCHED_S = 0.5;

const EPS = 1e-9;

/**
 * The cut floor E°(c): the gear's end target without the film's-end term, `min(300, D(c) - 30)`, from the rung's depth
 * at the start of its plan.
 */
export const cutFloorS = (entry) => Math.min(END_MAX_S, entry.depth.at(0) - END_DEPTH_MARGIN_S);

/** All the film is fetched: the buffered end is within `ALL_FETCHED_S` of the film's end. */
const isAllFetched = ({ bufferedEndS, playheadS, filmLeftS }) =>
  bufferedEndS - playheadS >= filmLeftS - ALL_FETCHED_S;

/**
 * Why hls.js is not idle (decision 1, "Terms"), or null when it is: `'busy'` (a fragment is in flight, or a request of
 * the last `REBANK_IDLE_S` began with less than `D - δ - w` ahead, or the window is younger than that; all fetched
 * needs none of this), `'island'` (`banked`'s last end is further than `islandToleranceS` from the buffered end),
 * `'playlist'` (the target level's playlist is not loaded, or loading or retrying).
 * `requests` are the media requests `{ ageS, aheadS, depthS, deltaS, wS }` (`aheadS` the buffered film ahead when it
 * began, the rest its level's); `windowAgeS` the age of the window they are kept in.
 */
export function idleReason({
  filmLeftS,
  playheadS,
  bufferedEndS,
  inFlight,
  windowAgeS,
  requests = [],
  bankedEndS,
  islandToleranceS = HOLE_S,
  playlistReady,
}) {
  const allFetched = isAllFetched({ bufferedEndS, playheadS, filmLeftS });
  const toppingUp =
    !inFlight &&
    windowAgeS >= REBANK_IDLE_S &&
    requests
      .filter((r) => r.ageS <= REBANK_IDLE_S)
      .every((r) => r.aheadS + EPS >= r.depthS - r.deltaS - r.wS);
  if (!allFetched && !toppingUp) return 'busy';
  if (Math.abs(bankedEndS - bufferedEndS) > islandToleranceS) return 'island';
  if (!playlistReady) return 'playlist';
  return null;
}

/**
 * The cut (decision 4): the first low fragment (its `level` below `cStar`) at or after playhead + E°, `cutS`; the
 * low seconds in [cutS, bufferedEnd) `lowS`; and `better`, any fragment above `cStar` in that range. `banked` is
 * `{ start, end, level }` in any order, `level` an index of the ladder. `cutS` is null when there is no low film.
 */
export function cutOf({ ladder, cStar, banked, playheadS, bufferedEndS }) {
  const floorS = playheadS + cutFloorS(ladder[cStar]);
  const low = banked.filter((f) => f.level < cStar && f.start + EPS >= floorS);
  if (low.length === 0) return { cutS: null, lowS: 0, better: false };
  const cutS = Math.min(...low.map((f) => f.start));
  const inRange = banked.filter((f) => f.start + EPS >= cutS && f.start < bufferedEndS);
  return {
    cutS,
    lowS: inRange.filter((f) => f.level < cStar).reduce((sum, f) => sum + (f.end - f.start), 0),
    better: inRange.some((f) => f.level > cStar),
  };
}

/**
 * The server's playhead after a media request for the segment starting at `requestStartS` (`follow`,
 * `SessionManager.java:416-422`): any newer segment moves it, an older one only when it lies more than
 * `SERVER_BEHIND_S` behind it; a restart sets it to the requested segment, backwards included (`ensureReaching`).
 * It is the start of the segment the server's playhead stands on, hls.js's and the bank's front both feed it.
 */
export function serverPlayhead({ lastStartS, requestStartS, restarted = false }) {
  const behindS = lastStartS - requestStartS;
  return restarted || behindS < 0 || behindS > SERVER_BEHIND_S ? requestStartS : lastStartS;
}

/**
 * The restart schedule of a cut at `cutS` (decision 2, "What the server does"), the options `simulate` takes, less
 * `startWallS` (the rung's own w). A cut is **charged** when `cutS < lastStart + δ - 120` (the server has deleted that
 * film) or the session may have expired (`lastRequestAgeS` at least `REBANK_EXPIRY_S`): `chargeS` is the restart at the
 * start and the first further restart is 180 s of film on (the new run starts at the cut); the other charged form,
 * `firstRestartFilmS` 0 with no `chargeS`, is the same schedule. An uncharged cut's first further restart falls after
 * `max(0, min(lastStart, bufferedEnd) - cutS)` of film (the stopped run's end lies at or after `lastStart`).
 */
export function restartSchedule({
  ladder,
  cStar,
  lastStartS,
  lastRequestAgeS,
  bufferedEndS,
  cutS,
}) {
  const deltaS = ladder[cStar].rung.deltaS;
  const charged =
    cutS < lastStartS + deltaS - SERVER_BEHIND_S || lastRequestAgeS >= REBANK_EXPIRY_S;
  const firstRestartFilmS = charged
    ? REBANK_RESTART_EVERY_FILM_S
    : Math.max(0, Math.min(lastStartS, bufferedEndS) - cutS);
  return {
    restartS: REBANK_RESTART_S,
    chargeS: charged || firstRestartFilmS <= 0 ? REBANK_RESTART_S : 0,
    firstRestartFilmS,
    restartEveryFilmS: REBANK_RESTART_EVERY_FILM_S,
    expiryS: REBANK_EXPIRY_S,
    lastRequestAgeS,
  };
}

/** The gear's simulation of the plan's rung c* from the film that stays, against the keep from the pre-flush film. */
export function cutEvaluation(inputs, cutS) {
  const { ladder, cStar, playheadS, bufferedEndS, kS, capped, filmLeftS, horizonS } = inputs;
  const entry = ladder[cStar];
  return evaluateRung({
    ...entry,
    lowest: ladder[0],
    hS: cutS - playheadS,
    keepFromHS: bufferedEndS - playheadS,
    ...restartSchedule({ ...inputs, cutS }),
    startWallS: fragmentWallS(entry.estimate, entry.rung),
    kS: trainKeepS(kS, capped),
    filmLeftS,
    horizonS,
  });
}

/**
 * Whether the lowest rung would lose against the pre-flush film (`'loss'`, decision 2): M′ is the lowest rung's path
 * from h′ with the same restarts charged (its own w as the start's), `keep_h(t)` the keep from the path from h. Lost
 * when M′(t) is under `keep_h(t)` at any of the lowest rung's test points (`path`), or m′ under `min(K, m)` (`min`).
 * Returns `{ lost, why, mPrimeS, mS, failS }`.
 */
export function lossCheck(inputs, cutS) {
  const { ladder, cStar, playheadS, bufferedEndS, kS, capped, filmLeftS, horizonS } = inputs;
  const [lowest, entry] = [ladder[0], ladder[cStar]];
  const [hS, hPrimeS, keepKS] = [
    bufferedEndS - playheadS,
    cutS - playheadS,
    trainKeepS(kS, capped),
  ];
  const simulateLowest = (options) =>
    simulate({
      rung: lowest.rung,
      depth: lowest.depth,
      supply: lowest.supply,
      filmLeftS,
      horizonS,
      ...options,
    });
  const pathH = lowestPath(simulateLowest({ hS }), hS);
  const simPrime = simulateLowest({
    hS: hPrimeS,
    ...restartSchedule({ ...inputs, cutS }),
    startWallS: fragmentWallS(lowest.estimate, lowest.rung),
  });
  const pathPrime = lowestPath(simPrime, hPrimeS);
  const wS = fragmentWallS(entry.estimate, entry.rung);
  const failed = simPrime.points.find(
    (pt) =>
      pathPrime.at(pt.tS) + EPS <
      keepAt({ mS: pathH.at(pt.tS + TIME_EPS_S), wS, kS: keepKS, filmLeftS, tS: pt.tS }),
  );
  const result = { mPrimeS: pathPrime.m, mS: pathH.m, failS: failed ? failed.tS : null };
  if (failed) return { ...result, lost: true, why: 'path' };
  if (pathPrime.m + EPS < Math.min(keepKS, pathH.m)) return { ...result, lost: true, why: 'min' };
  return { ...result, lost: false, why: null };
}

/**
 * The re-bank's decision (decision 5): `{ cutS, lowS, flushS, chargeS, allFetched }` (`cutS` the film second the flush
 * starts at, `lowS` U, `flushS` F, `chargeS` the restart charge paid at the cut's start (20 for a charged cut or an uncharged one restarting at once, else 0), `allFetched` an end-of-film re-bank), or
 * `{ no }`, the first reason in this order: `'notAuto'`, `'levelRule'`, `'rebankRule'`; `'busy'`, `'island'`,
 * `'playlist'` (idle); `'bank'` (the film bank `on`, `turningOff` or `releasing`), `'needed'`; `'net'`, `'settle'`;
 * `'estimate'`, `'evidence'`; `'slump'`, `'nearTerm'`, `'depthCut'`; `'gap'`; `'underway'`, `'brun'`; `'floor'` (c* a
 * floor rung by id), `'above480'`, `'nolow'`, `'better'`, `'small'`; `'keep'`, `'loss'`.
 *
 * Inputs: `auto`, `levelRule`, `rebankRule` ('gear'); idle's (`idleReason`); `bankState`, `bankNeeded`; `safetyNet`,
 * `settledForS` (since the net's exit, a start, a seek, a reconnect or a rebuild; Infinity when none); `estimateUsable`,
 * `activeSeconds`; `slump`, `nearTerm` (at c*), `depthCut`; `lastRebankEnd` (`{ agoS, how }` or null; a `'seek'` leaves
 * no gap); `rebankUnderWay`, `bRun`; the step's `ladder` (ascending `{ rung, depth, supply, estimate }`, a banked
 * fragment's `level` an index of it), `cStar` (the plan's lower rung), `champagneIndex` (`champagneBase`'s index) and
 * `aboveBaseAllowed`; `banked`, `playheadS`, `bufferedEndS`, `lastStartS`, `lastRequestAgeS`; `kS`, `capped` (the
 * train's K floor of 180), `filmLeftS` (Φ), `horizonS` (T).
 */
export function rebankChoice(inputs) {
  const refuse = (no) => ({ no });
  if (!inputs.auto) return refuse('notAuto');
  if (inputs.levelRule !== 'gear') return refuse('levelRule');
  if (inputs.rebankRule !== 'gear') return refuse('rebankRule');
  const idle = idleReason(inputs);
  if (idle) return refuse(idle);
  if (inputs.bankState !== 'off') return refuse('bank');
  if (inputs.bankNeeded) return refuse('needed');
  if (inputs.safetyNet) return refuse('net');
  if (inputs.settledForS < REBANK_SETTLE_S) return refuse('settle');
  if (!inputs.estimateUsable) return refuse('estimate');
  if (inputs.activeSeconds < REBANK_EVIDENCE_S) return refuse('evidence');
  if (inputs.slump) return refuse('slump');
  if (inputs.nearTerm) return refuse('nearTerm');
  if (inputs.depthCut) return refuse('depthCut');
  const { lastRebankEnd: last } = inputs;
  if (last && last.how !== 'seek' && last.agoS < REBANK_GAP_S) return refuse('gap');
  if (inputs.rebankUnderWay) return refuse('underway');
  if (inputs.bRun) return refuse('brun');
  const { ladder, cStar } = inputs;
  if (FLOOR_IDS.includes(ladder[cStar].rung.id)) return refuse('floor');
  if (cStar > inputs.champagneIndex && !inputs.aboveBaseAllowed) return refuse('above480');
  const cut = cutOf(inputs);
  if (cut.cutS === null) return refuse('nolow');
  if (cut.better) return refuse('better');
  if (cut.lowS < REBANK_MIN_GAIN_S) return refuse('small');
  if (!cutEvaluation(inputs, cut.cutS).feasible) return refuse('keep');
  if (lossCheck(inputs, cut.cutS).lost) return refuse('loss');
  return {
    cutS: cut.cutS,
    lowS: cut.lowS,
    flushS: inputs.bufferedEndS - cut.cutS,
    chargeS: restartSchedule({ ...inputs, cutS: cut.cutS }).chargeS,
    allFetched: isAllFetched(inputs),
  };
}

/**
 * The plan to write while a refill is held at c* (`hold` is `{ index, rateKbps }` of c*, null when nothing is held):
 * a plan whose lower rung is above c* writes c* (a single rung); one at c* (a pair left to `holdA`) or below (a fall)
 * passes through, and so does every plan when nothing is held.
 */
export function heldPlan(plan, hold) {
  if (!hold || plan.a <= hold.index) return plan;
  return { ...plan, a: hold.index, b: null, f: 0, rateKbps: hold.rateKbps };
}
