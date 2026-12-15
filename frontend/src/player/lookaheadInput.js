// The look-ahead's input to the film bank (train look-ahead plan, 2b; buffer-curve-plan.md, C3). Pure: the clock is
// passed in, nothing is stored beyond the last fresh match held in the object, nothing is sent. Its output,
// `stretches`, is the engine's `bankStretches`.
import { stretchesAhead, MAX_FIX_AGE_S, MIN_SPEED_MPS } from './trackMatch.js';

/** The rule lapses when the feed has not answered for longer than this (exactly this long still counts). */
export const LAPSE_MS = 300_000;
/**
 * A holder of the last fresh match (with the tracks it was matched against), turning it into the stretch list at
 * any later time.
 *
 * A fix in date (age within the limit) that is too slow to match means the train is stopped on the line: the feed
 * is answering, so the lapse clock restarts, and the advance along the track freezes until a fix moves again.
 * A fix too old, or no fix, refreshes nothing.
 *
 * @returns {{
 *   noteMatch: (result: { match: object|null, fresh: boolean }, fix: object, tracks: object[], nowMs: number) => void,
 *   stretches: (nowMs: number) => {start: number, end: number, need: number, duration: number, begun: boolean}[]|null,
 * }}
 */
export function createLookaheadInput() {
  let match = null;
  let tracks = null;
  let answeredMs = null; // last time the feed answered for this match (a fresh match or a stop)
  // The advance along the track is `offsetS` plus the wall time since `baseMs`, until the train is seen stopped:
  // then it stands at `offsetS`, for the moment `stoppedAtMs`. Invariants: baseMs <= stoppedAtMs <= now, and no
  // moment is counted twice (a resume restarts from stoppedAtMs or later).
  let baseMs = 0;
  let offsetS = 0;
  let stoppedAtMs = 0; // the latest moment an in-date slow fix says the train was stopped (never before baseMs)
  let frozen = false;

  const elapsedS = (nowMs) => (frozen ? offsetS : offsetS + (nowMs - baseMs) / 1000);

  return {
    /** Takes each `matchFix` result with the fix and the tracks it was made from, and when. */
    noteMatch(result, fix, tracksUsed, nowMs) {
      if (result.fresh) {
        match = result.match;
        tracks = tracksUsed;
        answeredMs = nowMs;
        baseMs = nowMs;
        stoppedAtMs = nowMs;
        offsetS = 0;
        frozen = false;
        return;
      }
      if (match !== null && nowMs - answeredMs > LAPSE_MS) match = null; // lapsed: only a fresh match revives it
      if (match === null || !(fix.ageS <= MAX_FIX_AGE_S)) return;
      const fixMs = nowMs - fix.ageS * 1000;
      if (!(fix.speedMps >= MIN_SPEED_MPS)) {
        // Stopped on the line: answer the lapse. The fix is `ageS` old, so the train stopped then; the clock
        // stands there, never earlier than what has already been counted.
        answeredMs = nowMs;
        stoppedAtMs = Math.max(stoppedAtMs, fixMs);
        if (!frozen) {
          offsetS += (stoppedAtMs - baseMs) / 1000;
          frozen = true;
        }
      } else if (frozen) {
        // Moving again but off the map: advance again from when the fix says the train moved, but never from
        // before the last moment it was seen stopped (nothing refreshed).
        baseMs = Math.max(stoppedAtMs, fixMs);
        stoppedAtMs = baseMs;
        frozen = false;
      }
    },

    /**
     * Every stretch not yet passed on the matched tracks, one entry per (track, stretch), for the buffer curve:
     * `start` and `end` in seconds from `nowMs` (start 0 once begun), `need`, the stretch's `duration` (its
     * crossing: the track span, capped at the server's `durationS`), and `begun`. Sorted by start, no window, no merging. Null when there is no answer or the rule has lapsed.
     */
    stretches(nowMs) {
      if (answeredMs === null || nowMs - answeredMs > LAPSE_MS) return null;
      const e = elapsedS(nowMs);
      return stretchesAhead(tracks, match)
        .map((s) => ({
          start: Math.max(0, s.secondsTo - e),
          end: s.secondsToEnd - e,
          need: s.need,
          duration: s.duration,
          begun: s.secondsTo - e <= 0,
        }))
        .filter((s) => s.end >= 0)
        .sort((a, b) => a.start - b.start);
    },
  };
}
