import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QUERIES } from '../state/tiers.js';
import { useTier } from './useTier.js';

afterEach(() => vi.unstubAllGlobals());

/** A window of one tier at a time, with listeners per query. */
function stubTier(start) {
  let current = start;
  const listeners = new Map();
  vi.stubGlobal('matchMedia', (query) => {
    const own = listeners.get(query) ?? new Set();
    listeners.set(query, own);
    return {
      get matches() {
        return query === QUERIES[current];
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

describe('useTier', () => {
  it('is Desktop where matchMedia does not exist', () => {
    vi.stubGlobal('matchMedia', undefined);
    const { result, unmount } = renderHook(() => useTier());
    expect(result.current).toBe('desktop');
    expect(() => unmount()).not.toThrow();
  });

  it('reads a list that takes no listeners, without failing', () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query === QUERIES.medium }));
    const { result, unmount } = renderHook(() => useTier());
    expect(result.current).toBe('medium');
    expect(() => unmount()).not.toThrow();
  });

  it('follows the window from tier to tier and stops listening when it goes', () => {
    const media = stubTier('compact');
    const { result, unmount } = renderHook(() => useTier());
    expect(result.current).toBe('compact');
    for (const tier of ['medium', 'wide', 'desktop', 'compact']) {
      act(() => media.become(tier));
      expect(result.current).toBe(tier);
    }
    expect(media.watched()).toBeGreaterThan(0);
    unmount();
    expect(media.watched()).toBe(0);
  });
});
