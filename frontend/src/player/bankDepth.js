// How deep hls.js's own forward buffer is while the bank is on (docs/engineering/short-buffer-plan.md, decisions
// 2 to 5). Pure rules: the engine reads the numbers, asks here, and writes `maxMaxBufferLength` itself.
//
// FULL_DEPTH_S, SHORT_DEPTH_S and RELEASE_WITHIN_S repeat the engine's MAX_BUFFER_AHEAD_S, MIN_BUFFER_AHEAD_S and
// RELEASE_WITHIN_S as plain values: the engine will import this module, so importing them back would make a cycle.
// bankDepth.test.js pins all three to the engine's exports.

export const FULL_DEPTH_S = 480; // the engine's MAX_BUFFER_AHEAD_S
export const RELEASE_WITHIN_S = 100; // the engine's RELEASE_WITHIN_S
export const SHORT_DEPTH_S = 120; // the engine's MIN_BUFFER_AHEAD_S: the depth while the bank holds the film ahead
export const RAISE_SETTLE_S = 30; // after a raise, hls.js has this long to fill before today's release applies
export const HYSTERESIS_S = 60; // the held run needed beyond FULL_DEPTH_S to turn short; staying short needs none
export const RELEASE_SLACK_S = 8; // two segments

const finite = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * Whether hls.js's depth should be SHORT_DEPTH_S on this tick. True only when all hold: the option is on
 * (`optionOn === true`), neither the gear (`gear === false`) nor a pinned rung (`pinned === false`) is in charge,
 * the bank is on and not deciding to leave (`phase === 'on'`, `offDecided === false`), every rung cut within reach
 * can be answered from memory (`cutsAnswered === true`), more than FULL_DEPTH_S + RELEASE_WITHIN_S of film is left
 * (`filmLeftS`), and the gapless held run ahead (`heldAheadS`) is at least FULL_DEPTH_S + HYSTERESIS_S to turn short,
 * or, when it already is short (`wasShort === true`), at least FULL_DEPTH_S to stay short. Any input that is
 * missing, not the boolean or string wanted, or not a finite number fails closed (false); a `wasShort` that is not
 * `true` counts as false, the stricter threshold.
 */
export function shortWanted({
  optionOn,
  gear,
  pinned,
  phase,
  offDecided,
  heldAheadS,
  cutsAnswered,
  filmLeftS,
  wasShort,
}) {
  if (optionOn !== true || gear !== false || pinned !== false) return false;
  if (phase !== 'on' || offDecided !== false || cutsAnswered !== true) return false;
  if (!finite(heldAheadS) || !finite(filmLeftS)) return false;
  if (filmLeftS <= FULL_DEPTH_S + RELEASE_WITHIN_S) return false;
  return heldAheadS >= FULL_DEPTH_S + (wasShort === true ? 0 : HYSTERESIS_S);
}

/**
 * Whether the bank may let go. All the seconds are film time. It may when the depth is back at full
 * (`raised === true`) and hls.js is full: its buffered end less `t` is at least `min(depthS, heldEndS - t)` less
 * RELEASE_SLACK_S. Or, as the fallback, when RAISE_SETTLE_S or more have passed since the raise now in force
 * (`sinceRaiseS`, null before the raise; any lowering clears it): a browser out of buffer space must not hold the
 * bank on. The fallback applies only while `raised === true`. Any other input that is missing or not finite fails
 * closed, except that the fallback needs only `raised` and `sinceRaiseS`.
 *
 * This is only the depth half of the release. Today's condition, the held run ending less than RELEASE_WITHIN_S
 * past the buffered end, stays in the engine, which ANDs it with this.
 */
export function releaseFull({ raised, heldEndS, bufferEndS, t, depthS, sinceRaiseS }) {
  if (raised !== true) return false;
  if (finite(sinceRaiseS) && sinceRaiseS >= RAISE_SETTLE_S) return true;
  if (!finite(heldEndS) || !finite(bufferEndS) || !finite(t) || !finite(depthS)) return false;
  return bufferEndS - t >= Math.min(depthS, heldEndS - t) - RELEASE_SLACK_S;
}

/**
 * The depth to write when raising: `saved`, the value found before the lowering, scaled by any reduction hls.js
 * made while it was short (`found` over `written`, `found` being what is in the config now and `written` what we
 * wrote), so a buffer-full reduction is kept, not undone. With no reduction it is `saved`. `reducedByHls` says
 * whether a reduction was met. A `saved` that is not a positive number falls back to FULL_DEPTH_S, and a `written`
 * or `found` that is not a positive number counts as no reduction.
 */
export function raisedDepth({ saved, written, found }) {
  const base = finite(saved) && saved > 0 ? saved : FULL_DEPTH_S;
  const reduced = finite(written) && finite(found) && written > 0 && found > 0 && found < written;
  return reduced
    ? { depthS: (base * found) / written, reducedByHls: true }
    : { depthS: base, reducedByHls: false };
}

/**
 * The depth to write when lowering: what is found, but no more than SHORT_DEPTH_S. A `found` that is not a
 * positive finite number gives SHORT_DEPTH_S.
 */
export function loweredDepth(found) {
  return finite(found) && found > 0 ? Math.min(found, SHORT_DEPTH_S) : SHORT_DEPTH_S;
}
