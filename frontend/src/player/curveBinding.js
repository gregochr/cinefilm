// The replay rig's window onto the buffer curve (the step's shape: curveStep.js; the rig: scripts/replay/curve.mjs):
// a page function `__cinefilmCurve` (bound by the replay driver) gets each step as JSON text. In normal use it is absent and nothing happens.
export const CURVE_BINDING = '__cinefilmCurve';

// The page function the rig binds for the floor hold's trace (holdTrace.js), called the same way.
export const HOLD_BINDING = '__cinefilmHold';

function hand(name, value) {
  const binding = globalThis[name];
  if (typeof binding !== 'function') return;
  try {
    binding(JSON.stringify(value));
  } catch {
    // The rig's business: nothing here may break playback.
  }
}

/** Hands `step` (numbers only, never a position) to the page's binding, when it has one. */
export function reportCurve(step) {
  hand(CURVE_BINDING, step);
}

/** Hands a hold event (numbers and words only) to the page's binding, when it has one. */
export function reportHold(event) {
  hand(HOLD_BINDING, event);
}
