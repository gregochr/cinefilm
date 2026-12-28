import { describe, expect, it } from 'vitest';
import { allowedQueries, EDGES, QUERIES, tierOf } from './tiers.js';

describe('the tiers', () => {
  it('are the four of the plan, with no gap and no overlap between their edges', () => {
    expect(EDGES).toEqual({ compact: 440, medium: 760, wide: 1199 });
    expect(QUERIES.compact).toBe('(max-width: 440px)');
    expect(QUERIES.medium).toBe('(min-width: 441px) and (max-width: 760px)');
    expect(QUERIES.wide).toBe('(min-width: 761px) and (max-width: 1199px)');
    expect(QUERIES.desktop).toBe('(min-width: 1200px)');
  });

  it.each([
    [320, 'compact'],
    [440, 'compact'],
    [441, 'medium'],
    [760, 'medium'],
    [761, 'wide'],
    [1199, 'wide'],
    [1200, 'desktop'],
    [2560, 'desktop'],
  ])('puts a %ipx window in %s', (width, tier) => {
    expect(tierOf(width)).toBe(tier);
  });
});

describe('the queries that may be written', () => {
  it('pairs a width with a short or very short window, and very short with landscape', () => {
    const allowed = allowedQueries();
    expect(allowed).toContain('(min-width: 441px) and (max-height: 500px)');
    expect(allowed).toContain('(max-width: 440px) and (max-height: 620px)');
    expect(allowed).toContain('(max-height: 500px) and (orientation: landscape)');
    expect(allowed).toContain('(max-width: 1199px) and (orientation: portrait)');
    expect(allowed).toContain('(max-width: 360px)');
    expect(allowed).toContain('(min-width: 441px) and (max-width: 760px) and (min-height: 621px)');
  });

  it('names the closed screen as a query of its own, from 376 to 440 wide and up to 620 tall', () => {
    expect(QUERIES.closed).toBe(
      '(min-width: 376px) and (max-width: 440px) and (max-height: 620px)',
    );
    expect(allowedQueries()).toContain(QUERIES.closed);
    // No other use of its lower edge.
    expect(allowedQueries().filter((query) => query.includes('376px'))).toEqual([QUERIES.closed]);
  });

  it('leaves out the old edges and the pairs the plan does not name', () => {
    const allowed = allowedQueries();
    expect(allowed).not.toContain('(max-width: 600px)');
    expect(allowed).not.toContain('(max-height: 620px) and (orientation: landscape)');
    expect(allowed).not.toContain('(max-width: 360px) and (max-height: 500px)');
    // Tall is only ever paired with Medium.
    expect(allowed).not.toContain('(min-height: 621px)');
  });
});
