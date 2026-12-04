// The replay rig's window onto the buffer curve (the step's shape: curveStep.js; the rig: scripts/replay/curve.mjs):
// a page function `__cinefilmCurve` (bound by the replay driver) gets each step as JSON text. In normal use it is absent and nothing happens.
export const CURVE_BINDING = '__cinefilmCurve';

/** Hands `step` (numbers only, never a position) to the page's binding, when it has one. */
export function reportCurve(step) {
  const binding = globalThis[CURVE_BINDING];
  if (typeof binding !== 'function') return;
  try {
    binding(JSON.stringify(step));
  } catch {
    // The rig's business: nothing here may break playback.
  }
}
