// Replace a low patch in a full bank with the level hls.js fetches now (docs/engineering/patch-rebank-plan.md,
// after step-up-bank-plan.md, PR B). When the bank is full and the film from playhead + REBANK_KEEP_S onwards holds
// fragments below that level T, the film from the first such fragment to the end is thrown away and fetched again
// at T, straight up, never above 480p. Film above T after the patch refuses the re-bank (it is never thrown away),
// and so does more than REBANK_REFUSE_GOOD_S of film at T after it (bytes spent twice on a link that counts them).
// Pure: the engine feeds it the levels, the banked fragments, the playhead and the times of the last trouble, step
// down, re-bank and undo. It starts only when hls.js is already fetching T, which is what it means by T: a raised
// `minAutoBitrate` does not make hls.js step up, and in Auto hls.js names its level on every tick
// (docs/engineering/stuck-rung-plan.md).
import { champagneBase } from './champagne.js';
import { lowerMiddle } from './throughput.js';

/** The bank is at least this many seconds ahead before a re-bank. */
export const REBANK_MIN_AHEAD_S = 470;
/** The film this many seconds ahead of the playhead is never touched. */
export const REBANK_KEEP_S = 300;
/** A re-bank in progress is undone when the bank falls under this many seconds. */
export const REBANK_UNDO_BELOW_S = 270;
/** A re-bank is refused when more than this many seconds of film at T follow the patch: it would be thrown away. */
export const REBANK_REFUSE_GOOD_S = 60;
/** No re-bank within this long (ms) of trouble, a step down or the last re-bank. */
export const REBANK_QUIET_MS = 120000;
/** No re-bank within this long (ms) of an undo. */
export const REBANK_COOLDOWN_MS = 600000;
/** The link's headroom against the new rung's peak bitrate. */
export const REBANK_HEADROOM = 3;
/** The smaller headroom, allowed when the long link figure agrees (dip-plan.md, Phase 3). */
export const REBANK_HEADROOM_LONG = 2;
/** The long figure agrees when it carries the new level at this growth (2x real time) or better. */
export const REBANK_LONG_GROWTH = 1;
/** Fewest headroom rates the decision reads. */
export const REBANK_MIN_RATES = 3;

const peakOf = (level) => level.maxBitrate || level.bitrate;
// Milliseconds since `at`; Infinity when the thing never happened.
const since = (now, at) => (Number.isFinite(at) ? now - at : Infinity);

/**
 * Whether to re-bank now: null, or `{ level, from }`: fetch again at `level` (T, the level hls.js fetches now,
 * `fetched`), the flush starting at `from`, the start of the first banked fragment at or after playhead +
 * REBANK_KEEP_S whose level is below T (a flush that starts mid-fragment brings that fragment back at the old
 * rung). Film at T or above between the kept film and `from` stays. `levels` are hls.js levels lowest first,
 * `applied` the cap Auto is under (T must be at or below it, and at or below the 480p level: refused, never
 * clamped), `fetched` the level hls.js is fetching (null before the first LEVEL_SWITCHING), `banked` the fragments
 * `{ start, end, level }` in any order (every one from `from` onward must be at T or below), `headroom` the recent
 * first-byte fragment rates in kbit/s, `inFlight` whether a fragment is loading, `troubled` fragment trouble since
 * the last load, and `lastTroubleAt`, `lastStepDownAt`, `lastRebankAt`, `lastUndoAt` times in ms (null when it
 * never happened) read against `now`, and `longGrowth(level)` the long link figure's growth at `level` (null: none; at REBANK_LONG_GROWTH or better the headroom is REBANK_HEADROOM_LONG, unless `inStretch`), and `curveSafe(level, filmAheadS)` whether `level` is safe by the buffer
 * curve from that much film ahead (null: no curve), and `tierEngaged(level)` whether the floor hold's tier at
 * `level` is engaged (true when it has none; null: no condition). `from` must lie inside the unbroken run ahead
 * (under playhead + `aheadS`). The film at T from `from` onward must total no more than REBANK_REFUSE_GOOD_S. Every condition must hold.
 */
export function rebankDecision({
  levels,
  applied,
  fetched = null,
  banked,
  playhead,
  aheadS,
  headroom,
  inFlight,
  troubled,
  now,
  lastTroubleAt = null,
  lastStepDownAt = null,
  lastRebankAt = null,
  lastUndoAt = null,
  curveSafe = null,
  tierEngaged = null,
  longGrowth = null,
  inStretch = false,
}) {
  if (!(aheadS >= REBANK_MIN_AHEAD_S) || inFlight || troubled) return null;
  if (since(now, lastUndoAt) < REBANK_COOLDOWN_MS) return null;
  const quiet = Math.min(
    since(now, lastTroubleAt),
    since(now, lastStepDownAt),
    since(now, lastRebankAt),
  );
  if (quiet < REBANK_QUIET_MS) return null;
  const keepFrom = playhead + REBANK_KEEP_S;
  const t = fetched;
  // Above 480p or above the cap: refused. `!levels[t]` only keeps `peakOf` below from reading an undefined level
  // (defensive: a null `fetched` lands here, and the 480p limit already refuses a level past the ladder).
  if (!levels[t] || t > champagneBase(levels) || (applied ?? -1) < t) return null;
  let from = null;
  for (const f of banked) {
    if (f.start >= keepFrom && f.level < t && (from === null || f.start < from)) from = f.start;
  }
  if (from === null) return null;
  // The cut must lie inside the unbroken run ahead of the playhead: a patch in a later buffered range would flush
  // film the run's end never covered, and the re-bank would read done with nothing fetched again.
  if (!(from < playhead + aheadS)) return null;
  // Better film after the patch is never thrown away.
  if (banked.some((f) => f.end > from && f.level > t)) return null;
  // Nor is more than a minute of film already at T: the flush would fetch it again at the same rung.
  let goodS = 0;
  for (const f of banked) if (f.start >= from && f.level === t) goodS += f.end - f.start;
  if (goodS > REBANK_REFUSE_GOOD_S) return null;
  // The floor hold's tier at T, if it has one, must be engaged: else the flush would be undone at once.
  if (tierEngaged !== null && !tierEngaged(t)) return null;
  // T must keep the buffer curve (buffer-curve-plan.md, decision 8) from the film that stays: 300 s ahead.
  if (curveSafe !== null && !curveSafe(t, REBANK_KEEP_S)) return null;
  if (headroom.length < REBANK_MIN_RATES) return null;
  const kbps = lowerMiddle(headroom);
  const peakKbps = peakOf(levels[t]) / 1000;
  if (!(kbps >= REBANK_HEADROOM * peakKbps)) {
    // 2x is enough when the long figure carries T at 2x real time or better and no known stretch is under the
    // playhead (inside one the figure is the stretch's own).
    if (inStretch || !(kbps >= REBANK_HEADROOM_LONG * peakKbps)) return null;
    const g = longGrowth?.(t);
    if (!(g >= REBANK_LONG_GROWTH)) return null;
  }
  return { level: t, from };
}
