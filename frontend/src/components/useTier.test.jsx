import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QUERIES } from '../state/tiers.js';
import { stubTier } from '../test/tierMedia.js';
import { useTier } from './useTier.js';

afterEach(() => vi.unstubAllGlobals());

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
