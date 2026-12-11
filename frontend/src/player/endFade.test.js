import { afterEach, describe, expect, it, vi } from 'vitest';
import { END_FADE_MS, prefersReducedMotion } from './endFade.js';

afterEach(() => vi.unstubAllGlobals());

describe('endFade', () => {
  it('lasts about a second', () => {
    expect(END_FADE_MS).toBe(1000);
  });

  it('reads the reduced-motion setting', () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('reduce') }));
    expect(prefersReducedMotion()).toBe(true);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(prefersReducedMotion()).toBe(false);
  });

  it('counts as no preference where the browser cannot say', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(prefersReducedMotion()).toBe(false);
  });
});
