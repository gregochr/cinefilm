// The rule for upgrading held film (held-upgrade-plan.md, decisions 1, 3 and 4): pure decisions on plain inputs, no
// engine, no timers, no I/O. Nothing here is in use yet; the front's upgrade path and the engine come in later phases.

import { BANK_LIMIT_BYTES } from './segmentBank.js';

// Decision 1: the session has had no request for this long: the server's idle stop (120 s), its 2 s upkeep sweep
// and a margin, so a pass's first request always finds the run stopped and restarts it. And the first wait after a pass
// that landed nothing; the wait doubles after each such pass, up to the maximum.
export const UPGRADE_IDLE_S = 130;
export const UPGRADE_BACKOFF_START_S = 120;
export const UPGRADE_BACKOFF_MAX_S = 960;
// Decision 2: a 503 with Retry-After is retried for at most this long.
export const UPGRADE_RETRY_S = 60;
// Decision 3: film is upgraded only this far past hls.js's buffered end.
export const UPGRADE_GUARD_S = 120;
// A pass goes on only while its wall time is at most film / UPGRADE_MIN_GROWTH, that is 1.5 times the film.
export const UPGRADE_MIN_GROWTH = 2 / 3;
// First guesses, each replaced by a measurement: the restart cost, and the encoder's speed in film s per wall s.
export const UPGRADE_RESTART_S = 5;
export const UPGRADE_ENCODER_SPEED = 4;
// The server ends a run that is this far ahead of the latest request (`LOOK_AHEAD`).
export const LOOK_AHEAD_S = 180;
// After an idle spell shorter than this the front's next ordinary fetch is a restart the pass caused
// (`REBANK_EXPIRY_S`).
export const UPGRADE_RESUME_EXPIRY_S = 540;
// A first byte later than this is taken for a restart.
export const UPGRADE_RESTART_WAIT_S = 2;

/** The wait after the failed passes so far: `afterPass` moves it. `waitS` 0 means none has failed since a landing. */
export const INITIAL_BACKOFF = Object.freeze({ waitS: 0 });

/**
 * The reasons a pass ends with nothing landed that say nothing about the pass's effect on the link: the viewer or the
 * session's lifecycle ended it (a seek, a start or move of the front, an Admin stop, the session ending, a phase
 * change, the bank turning off or closing, a stop, finish (which a release also ends with), abandon or pause), or it finished (`done`). Every other
 * reason counts as a failed pass and doubles the backoff: a link or server failure (`network`, `timeout`, `status`,
 * `unavailable`, `retry-limit`, `session-lost`, `stopped`, `gate`, `not-stored`, `error`), a stall, reconnect or
 * network change (the pass shares the link, so it may have caused them) and the ordinary path wanting the link back
 * (`fetch`, `boundary`, `forced`, `playlist`).
 */
const UNCOUNTED_REASONS = new Set([
  'seek',
  'start',
  'move',
  'admin-stop',
  'session-ended',
  'phase-change',
  'stop',
  'finish',
  'abandon',
  'pause',
  'done',
]);
export const passCountsAsFailed = (reason) => !UNCOUNTED_REASONS.has(reason);

/** The backoff after a pass: reset by a landed segment, else 120 s, then doubled up to 960 s. */
export function afterPass(backoff, landed) {
  if (landed) return INITIAL_BACKOFF;
  if (backoff.waitS === 0) return { waitS: UPGRADE_BACKOFF_START_S };
  return { waitS: Math.min(backoff.waitS * 2, UPGRADE_BACKOFF_MAX_S) };
}

/**
 * Decision 1. The bank's off decision does not refuse a pass: while the bank winds down towards its release, the held
 * film is still answered and still worth upgrading, and the release cancels the pass (the front's `finish`).
 * `sinceFetchS`: seconds since the last request of any kind to the session (the front's or a pass's). `sinceFailedPassS`: seconds since the last pass
 * that landed nothing, null when the last pass landed or none has run.
 */
export function mayStartPass({
  optionOn,
  phase,
  finishing,
  filmAhead,
  need,
  atLimit,
  sinceFetchS,
  backoff,
  sinceFailedPassS,
}) {
  // Fail closed: a missing or NaN number never starts a pass.
  if (optionOn !== true || phase !== 'on' || finishing !== false) return false;
  if (!(filmAhead >= need) || atLimit !== false) return false;
  if (!(sinceFetchS >= UPGRADE_IDLE_S)) return false;
  return sinceFailedPassS === null || sinceFailedPassS >= backoff?.waitS;
}

/** The film second from which a segment may be upgraded: hls.js's buffered end plus the guard. */
export const guardStart = (bufferedEnd) => bufferedEnd + UPGRADE_GUARD_S;

/**
 * Decision 3's choice of film. `held`: the held segments as `{ seq, start, duration, rung }` in any order;
 * `rungOrder`: rung ids from the lowest to the highest; `target`: the best banked rung. Returns the first held
 * segment below the target that begins at least UPGRADE_GUARD_S past `bufferedEnd`, with the contiguous run from it
 * to the first segment held at the target or above, or the end of the held run; null when there is none.
 * `{ firstSeq, lastSeq, seqs: [{ seq, rung }], filmS }`: the run may cross rungs below the target (352p then 360p), so
 * each seq carries its own rung, the `fromRung` its swap needs. `leadS` (see `passLeadS`) is how far past the guard the
 * first segment must begin: the buffered end moves on while the pass fetches, so the first landing is checked against a
 * later guard than the choice was made against.
 */
export function chooseFilm({ held, rungOrder, target, bufferedEnd, leadS = 0 }) {
  const rank = (rung) => rungOrder.indexOf(rung);
  const below = (s) => rank(s.rung) < rank(target);
  const bySeq = new Map(held.map((s) => [s.seq, s]));
  const from = guardStart(bufferedEnd) + leadS;
  const first = [...held].sort((a, b) => a.seq - b.seq).find((s) => below(s) && s.start >= from);
  if (first === undefined) return null;
  const run = [first];
  for (let n = bySeq.get(first.seq + 1); n !== undefined && below(n); n = bySeq.get(n.seq + 1)) {
    run.push(n);
  }
  return {
    firstSeq: first.seq,
    lastSeq: run[run.length - 1].seq,
    seqs: run.map((s) => ({ seq: s.seq, rung: s.rung })),
    filmS: run.reduce((sum, s) => sum + s.duration, 0),
  };
}

/**
 * How far past the guard the first segment must begin to still be past it when it lands: the restart, the
 * `fetchesBeforeSwap` fetches before the first swap (1 to 3: the segment itself, plus a start cut and an end cut when
 * the film needs them), each at most 1 / UPGRADE_MIN_GROWTH wall seconds per film second (what the gate allows; a
 * non-finite figure counts as that), and one segment of slack.
 */
export function passLeadS({ restartS, segmentS, transferPerFilmS, fetchesBeforeSwap }) {
  const perFilmS = Math.min(
    Number.isFinite(transferPerFilmS) ? transferPerFilmS : Infinity,
    1 / UPGRADE_MIN_GROWTH,
  );
  return restartS + fetchesBeforeSwap * segmentS * perFilmS + segmentS;
}

/** The most fetches a pass makes before its first swap: a start cut, an end cut, then the segment. */
export const MOST_FETCHES_BEFORE_SWAP = 3;

/**
 * True when the next segment of a pass cannot land: it begins before the guard will have moved to by the time it has
 * been fetched (`expectedWallS` of fetching, the buffered end advancing as fast as the wall clock) plus one segment of
 * slack. Its bytes would be fetched for nothing.
 */
export const passIsOvertaken = ({ nextStartS, bufferedEnd, expectedWallS: wallS, segmentS }) =>
  nextStartS < guardStart(bufferedEnd) + wallS + segmentS;

/** Wall seconds of transfer per film second at the last ordinary fetch's rate, for the target rung's bitrate. */
export function guessTransferPerFilmS(lastBytesPerS, targetBitrateBps) {
  // Stryker disable next-line EqualityOperator: `>=` is equivalent (a rate of 0 divides to Infinity too); this also disables `<=`, which the 250_000 case in heldUpgrade.test.js kills
  return lastBytesPerS > 0 ? targetBitrateBps / 8 / lastBytesPerS : Infinity;
}

/** The restart cost to use: the last pass's measured figure, else the first guess. */
export const restartCost = (lastMeasuredS) => lastMeasuredS ?? UPGRADE_RESTART_S;

/** Film seconds that pass between two run restarts: 180 · v_e / (v_e − v_f); Infinity when v_f >= v_e. */
export function runRestartEveryS(vE, vF) {
  // Stryker disable next-line EqualityOperator: `>` is equivalent (at v_f == v_e the other branch divides by zero and is Infinity too); this also disables `<`, which the runRestartEveryS cases in heldUpgrade.test.js kill
  return vF >= vE ? Infinity : (LOOK_AHEAD_S * vE) / (vE - vF);
}

/**
 * The expected wall seconds of a pass over `filmS` film seconds. `d`: transfer, `w`: wait for the first byte, each
 * per film second; `restartS`: one restart's cost; `vE`: the encoder's speed in film s per wall s. One restart at the
 * start, one per L s of film, and one for the front's resume when `resumeRestart`. With the pass at least as fast as
 * the encoder there are no run restarts, and the wall time is at least film / v_e.
 */
export function expectedWallS({ filmS, d, w, restartS, vE: measuredVE, resumeRestart }) {
  const vE = Number.isFinite(measuredVE) && measuredVE > 0 ? measuredVE : UPGRADE_ENCODER_SPEED;
  const vF = 1 / (d + w);
  const restarts = 1 + filmS / runRestartEveryS(vE, vF) + (resumeRestart ? 1 : 0);
  const wall = filmS * (d + w) + restarts * restartS;
  // Below the encoder's speed the wall time already exceeds film / v_e, so the floor binds only at or above it.
  return Math.max(wall, filmS / vE);
}

/** True when the front's resume would pay a restart the pass caused: the idle spell is under 540 s. */
export const resumePaysRestart = (idleS) => idleS < UPGRADE_RESUME_EXPIRY_S;

/** The gate: the pass's expected wall time is at most film / UPGRADE_MIN_GROWTH (inclusive). */
export function gateAllows(figures) {
  return expectedWallS(figures) <= figures.filmS / UPGRADE_MIN_GROWTH;
}

/** A restart is a 503 or a first byte later than UPGRADE_RESTART_WAIT_S. */
export const isRestart = ({ status, firstByteS }) =>
  status === 503 || firstByteS > UPGRADE_RESTART_WAIT_S;

/** A restart's cost from the pass's own stopwatch, started at the segment's first attempt: its time to first byte. */
export const restartCostS = ({ startedMs, firstByteMs }) => (firstByteMs - startedMs) / 1000;

/**
 * v_e from the film L between two detected run restarts and v_f: L · v_f / (L − 180). null when there is no
 * measurement (L at most 180 or not finite, v_f not finite and above 0): the caller keeps its last figure, or the
 * first guess (UPGRADE_ENCODER_SPEED) before any.
 */
export function encoderSpeed(filmBetweenRestartsS, vF) {
  if (!Number.isFinite(filmBetweenRestartsS) || !(filmBetweenRestartsS > LOOK_AHEAD_S)) return null;
  if (!Number.isFinite(vF) || !(vF > 0)) return null;
  return (filmBetweenRestartsS * vF) / (filmBetweenRestartsS - LOOK_AHEAD_S);
}

/**
 * Decision 4's reserve: the further film the curve may still ask for beyond what is held, in bytes at the front's
 * current rung. `curve`: `{ t, r }` points, empty gives 0.
 */
export function reserveBytes({ curve, filmAhead, bitrateBps }) {
  const furthest = curve.reduce((m, p) => Math.max(m, p.r), 0);
  return (Math.max(0, furthest - filmAhead) * bitrateBps) / 8;
}

/** Decision 4's memory test: held + in flight + reserve stay strictly under the bank's limit. */
export function memoryAllows({ heldBytes, inFlightBytes, reserve, limitBytes = BANK_LIMIT_BYTES }) {
  return heldBytes + inFlightBytes + reserve < limitBytes;
}
