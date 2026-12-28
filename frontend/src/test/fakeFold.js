// A window that can be folded: fakes `window.viewport.segments`, the two segment media queries and
// `navigator.devicePosture`, each able to tell its listeners.
import { vi } from 'vitest';
import { BOOK_QUERY, LAPTOP_QUERY } from '../state/posture.js';

export const BOOK = [
  { x: 0, y: 0, width: 322, height: 867 },
  { x: 346, y: 0, width: 323, height: 867 },
];
export const LAPTOP = [
  { x: 0, y: 0, width: 669, height: 421 },
  { x: 0, y: 445, width: 669, height: 422 },
];

/** A target that remembers who is listening, and for what. */
function target(properties) {
  const byType = new Map();
  const of = (type) => byType.get(type) ?? byType.set(type, new Set()).get(type);
  return Object.assign(properties, {
    addEventListener: (type, fn) => of(type).add(fn),
    removeEventListener: (type, fn) => of(type).delete(fn),
    tell: () => of('change').forEach((fn) => fn(new Event('change'))),
    count: () => [...byType.values()].reduce((sum, own) => sum + own.size, 0),
  });
}

/**
 * Installs the fake. Set `segments`, `matches` (by query) or `posture.type`, then tell one source. Call `restore`
 * afterwards.
 */
export function installFold({ segments } = {}) {
  const fold = { segments, matches: { [BOOK_QUERY]: false, [LAPTOP_QUERY]: false } };
  const queries = {};
  for (const query of [BOOK_QUERY, LAPTOP_QUERY]) {
    // Defined after `target`, which would copy a getter's value once.
    queries[query] = Object.defineProperty(target({}), 'matches', {
      get: () => fold.matches[query],
    });
  }
  const resizes = new Set();
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type, fn, options) => {
    if (type === 'resize') resizes.add(fn);
    add(type, fn, options);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, fn, options) => {
    if (type === 'resize') resizes.delete(fn);
    remove(type, fn, options);
  });
  vi.stubGlobal('viewport', {
    get segments() {
      return fold.segments;
    },
  });
  // Every other query is one that does not match, and still takes listeners, as the app's own hooks expect.
  vi.stubGlobal('matchMedia', (query) => queries[query] ?? target({ matches: false }));
  const posture = target({ type: 'folded' });
  Object.defineProperty(window.navigator, 'devicePosture', { configurable: true, value: posture });
  return Object.assign(fold, {
    posture,
    queries,
    resize: () => window.dispatchEvent(new Event('resize')),
    listening: () =>
      resizes.size +
      posture.count() +
      Object.values(queries).reduce((count, list) => count + list.count(), 0),
    restore() {
      delete window.navigator.devicePosture;
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    },
  });
}
