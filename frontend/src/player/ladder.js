// The quality ladder as the client sees it: rung ids, how a level or a video height maps to a rung, which
// remembered quality is usable, and the words for an automatic change.

export const ORIGINAL = 'original';
export const AUTO = 'auto';
/** Rungs the handover calls slow: 480p and everything below it. */
// Stryker disable ArrayDeclaration: module-level, built when the test file imports it, before Stryker's runtime activation (ignoreStatic, stryker.config.mjs)
const SLOW_RUNGS = new Set(['480p', '360p', '352p', '240p']);
// Stryker restore ArrayDeclaration

// Stryker disable ArrowFunction: module-level, built when the test file imports it, before Stryker's runtime activation (ignoreStatic, stryker.config.mjs)
export const rungName = (id) => (id === AUTO ? 'Auto' : id === ORIGINAL ? 'Original' : id);
// Stryker restore ArrowFunction

// Stryker disable ArrowFunction: module-level, built when the test file imports it, before Stryker's runtime activation (ignoreStatic, stryker.config.mjs)
export const isSlowRung = (id) => SLOW_RUNGS.has(id);
// Stryker restore ArrowFunction

// Stryker disable ArrowFunction: module-level, built when the test file imports it, before Stryker's runtime activation (ignoreStatic, stryker.config.mjs)
const availableIn = (qualities, id) =>
  /* Stryker restore ArrowFunction */ qualities.some((q) => q.id === id && q.available);
// Stryker restore ArrowFunction

/**
 * The quality to start with. A remembered quality the edition does not list, or lists as unavailable, falls
 * back to Auto; with Auto itself unavailable (worker offline) only the original can play.
 */
export function resolveQuality(saved, qualities = []) {
  if (saved && saved !== AUTO && availableIn(qualities, saved)) return saved;
  return workerOffline(qualities) ? ORIGINAL : AUTO;
}

/** True when nothing but the original can play: Auto is listed but not available (the worker is offline). */
export function workerOffline(qualities = []) {
  return qualities.some((q) => q.id === AUTO) && !availableIn(qualities, AUTO);
}

/** The rung whose height is `height`. Heights are unique per film, so at most one matches. */
export function rungForHeight(renditions, height) {
  return renditions.find((r) => r.height === height)?.id ?? null;
}

/** The rung an hls.js level is: by height, else by exact bitrate. Null when neither matches. */
export function rungForLevel(renditions, level) {
  const byHeight = level.height ? rungForHeight(renditions, level.height) : null;
  if (byHeight) return byHeight;
  return renditions.find((r) => r.bitrate === level.bitrate)?.id ?? null;
}

/** The highest rung of a session (the tallest one), or the original when it has no renditions. */
export function topRung(renditions) {
  if (!renditions?.length) return ORIGINAL;
  return renditions.reduce((top, r) => (r.height > top.height ? r : top)).id;
}

/** How long the step-down message stays. */
export const STEP_DOWN_MS = 8000;

/** `from` to `to`, looked up in the session's rungs, or null when nothing changed or either is unknown. */
function change(renditions, from, to) {
  if (!from || !to || from === to) return null;
  const before = renditions.find((r) => r.id === from);
  const after = renditions.find((r) => r.id === to);
  return before && after ? after.height - before.height : null;
}

/** Whether a change of rung is a step down. */
export function isStepDown(renditions, from, to) {
  return change(renditions, from, to) < 0;
}

/** The toast for an automatic step up, "Back to Original" (decision 3), else null. */
export function levelToast(renditions, from, to) {
  const by = change(renditions, from, to);
  return by === null || by < 0 ? null : `Back to ${rungName(to)}`;
}

/**
 * The step-down message's two rungs. A second step while it shows keeps the first rung left (what the viewer was
 * watching before the connection slowed, so what "Keep" should bring back) and names the rung now playing.
 */
export function mergeStepDown(shown, { from, to }) {
  return { from: shown?.from ?? from, to };
}

export const stepDownText = (to) =>
  `The connection is slow, so the picture dropped to ${rungName(to)} to keep playing.`;

/** The words under the buffering mark: the rung now playing, when it is known. */
export const loadingText = (rung) => (rung ? `Loading at ${rungName(rung)}` : 'Loading');
