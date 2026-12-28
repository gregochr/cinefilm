// A window of one tier at a time: a `matchMedia` that answers the tiers' queries and tells its listeners of a change.
import { vi } from 'vitest';
import { QUERIES } from '../state/tiers.js';

/**
 * Stubs `matchMedia` for a window of tier `start`; `also` are other queries that match, such as `(hover: none)`.
 * `become(tier)` turns the window into another. Undo with `vi.unstubAllGlobals()`.
 */
export function stubTier(start, also = []) {
  let current = start;
  const listeners = new Map();
  vi.stubGlobal('matchMedia', (query) => {
    const own = listeners.get(query) ?? new Set();
    listeners.set(query, own);
    return {
      get matches() {
        return query === QUERIES[current] || also.includes(query);
      },
      addEventListener: (type, fn) => own.add(fn),
      removeEventListener: (type, fn) => own.delete(fn),
    };
  });
  return {
    // As a browser does: only the lists whose answer changed are told.
    become(next) {
      const before = current;
      current = next;
      for (const [query, own] of listeners) {
        if ((query === QUERIES[before]) !== (query === QUERIES[next])) own.forEach((fn) => fn());
      }
    },
    watched: () => [...listeners.values()].reduce((count, own) => count + own.size, 0),
  };
}
