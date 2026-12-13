// The fade out after "Keep watching the credits" once the film ends (owner, 2026-12-10): the picture goes dark
// over about a second, then the film's page opens.

export const END_FADE_MS = 1000;

/** True when the viewer asked the system for less motion: the fade is skipped and the page opens at once. */
export function prefersReducedMotion() {
  return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}
