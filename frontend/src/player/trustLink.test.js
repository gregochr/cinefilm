import { describe, expect, it } from 'vitest';
import { G_TRUST, TRUST_FETCH_S, TRUST_S, createTrust } from './trustLink.js';

function setup() {
  const clock = { ms: 1_000_000 };
  const trust = createTrust({ now: () => clock.ms });
  // A fetch completed just now, growth 1: only `insideS` is in question unless a test says otherwise.
  const look = (over = {}) =>
    trust.update({ insideS: 30, growth: 1, lastFetchAt: clock.ms, ...over });
  return { clock, trust, look };
}

describe('trusting the link inside a stretch', () => {
  it('exports the plan numbers', () => {
    expect([TRUST_S, G_TRUST, TRUST_FETCH_S]).toEqual([30, 0.5, 10]);
  });

  it('is trusted at 30 s inside, not at 29.9, counted from the map and not from the first look', () => {
    expect(setup().look({ insideS: 29.9 })).toBe(false);
    expect(setup().look({ insideS: 30 })).toBe(true);
  });

  it('is trusted at a growth of 0.5, not at 0.49, and never on no measure', () => {
    expect(setup().look({ growth: 0.5 })).toBe(true);
    expect(setup().look({ growth: 0.49 })).toBe(false);
    expect(setup().look({ growth: null })).toBe(false);
  });

  it('is trusted with a fetch 10 s ago, not 10.1 s, and never with none', () => {
    const { clock, look } = setup();
    expect(look({ lastFetchAt: clock.ms - 10_000 })).toBe(true);
    expect(look({ lastFetchAt: clock.ms - 10_100, insideS: 35 })).toBe(false);
    expect(look({ lastFetchAt: null, insideS: 40 })).toBe(false);
  });

  it('is cleared by a failed attempt for TRUST_S, and returns after it', () => {
    const { clock, trust, look } = setup();
    expect(look()).toBe(true);
    trust.failed();
    clock.ms += 5_000;
    expect(look({ insideS: 35 })).toBe(false);
    clock.ms += 24_999;
    expect(look({ insideS: 64 })).toBe(false);
    clock.ms += 1;
    expect(look({ insideS: 65 })).toBe(true);
  });

  it('is cleared with no begun member, and counts from the map when one begins again', () => {
    const { trust, look } = setup();
    expect(look()).toBe(true);
    expect(look({ insideS: null })).toBe(false);
    expect(look({ insideS: undefined })).toBe(false);
    expect(look({ insideS: 12 })).toBe(false);
    expect(look({ insideS: 31 })).toBe(true);
    trust.reset(); // the look-ahead lapsed
    expect(look({ insideS: 32 })).toBe(true); // the map still says 32 s inside
  });

  it('is kept through steps in which the member moves on', () => {
    const { clock, look } = setup();
    for (const insideS of [30, 35, 40, 45]) {
      expect(look({ insideS, lastFetchAt: clock.ms })).toBe(true);
      clock.ms += 5_000;
    }
  });

  it('restarts the count when a frozen member (a stopped train) moves again', () => {
    const { clock, look } = setup();
    expect(look({ insideS: 40 })).toBe(true);
    clock.ms += 5_000;
    expect(look({ insideS: 40 })).toBe(false); // stopped: the count restarts here
    clock.ms += 5_000;
    expect(look({ insideS: 40.4 })).toBe(false); // under half a second is still stopped
    clock.ms += 5_000;
    expect(look({ insideS: 69.9 })).toBe(false); // 29.5 s of movement since it stopped at 40.4
    clock.ms += 5_000;
    expect(look({ insideS: 70.4 })).toBe(true);
  });

  it('counts a member that is behind where it was as a new stretch, from the map', () => {
    const { clock, look } = setup();
    expect(look({ insideS: 50 })).toBe(true);
    clock.ms += 5_000;
    expect(look({ insideS: 20 })).toBe(false);
    clock.ms += 5_000;
    expect(look({ insideS: 31 })).toBe(true);
  });
});
