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

  it('counts from the map again after a fall as large as the whole count, and the clamp at 0 never goes negative', () => {
    const { clock, look } = setup();
    expect(look({ insideS: 50 })).toBe(true);
    clock.ms += 5_000;
    expect(look({ insideS: 20 })).toBe(false); // a fall of 30 from base 0: base stays 0, not -30
    clock.ms += 5_000;
    expect(look({ insideS: 29 })).toBe(false);
    clock.ms += 5_000;
    expect(look({ insideS: 30 })).toBe(true);
  });

  it('keeps the stopped count through a small correction backwards of the same member', () => {
    const { clock, look } = setup();
    expect(look({ insideS: 40 })).toBe(true);
    clock.ms += 5_000;
    expect(look({ insideS: 40 })).toBe(false); // stopped at 40
    clock.ms += 5_000;
    expect(look({ insideS: 39.8 })).toBe(false); // the fresh match is 0.2 s behind: not trusted
    clock.ms += 5_000;
    expect(look({ insideS: 69.7 })).toBe(false); // 29.9 s of movement since 39.8
    clock.ms += 5_000;
    expect(look({ insideS: 70.4 })).toBe(true); // over 30 s
  });

  it('moves the stopped count down with a larger fall, never below 0', () => {
    const { clock, look } = setup();
    expect(look({ insideS: 40 })).toBe(true);
    clock.ms += 5_000;
    expect(look({ insideS: 40 })).toBe(false); // base 40
    clock.ms += 5_000;
    expect(look({ insideS: 10 })).toBe(false); // base 10: 0 s of movement
    clock.ms += 5_000;
    expect(look({ insideS: 39.9 })).toBe(false);
    clock.ms += 5_000;
    expect(look({ insideS: 40.6 })).toBe(true);
  });

  describe('keeping trust (decision 5)', () => {
    it('is gained only on the growth at 480p or above, whatever the kept figure says', () => {
      const { look } = setup();
      expect(look({ growth: null, keptGrowth: 3 })).toBe(false);
      expect(look({ growth: 0.49, keptGrowth: 3, insideS: 31 })).toBe(false);
      expect(look({ growth: 0.5, keptGrowth: 0, insideS: 32 })).toBe(true); // gained on growth; kept is not asked yet
    });

    it('is then kept on the least growth over every rung fetched: 0.5 keeps it, 0.49 clears it', () => {
      const { look } = setup();
      expect(look({ growth: 1 })).toBe(true);
      expect(look({ growth: null, keptGrowth: 0.5, insideS: 35 })).toBe(true);
      expect(look({ growth: 3, keptGrowth: 0.49, insideS: 40 })).toBe(false);
      expect(look({ growth: 3, keptGrowth: 3, insideS: 45 })).toBe(true); // gained again on the 480p growth
    });

    it('is not kept with no fetch measured in the window', () => {
      const { look } = setup();
      expect(look({ growth: 1 })).toBe(true);
      expect(look({ growth: 1, keptGrowth: null, insideS: 35 })).toBe(false);
    });
  });

  describe('a look that counted for nothing (save and restore)', () => {
    const restoredLook = (trust, look, over) => {
      const saved = trust.save();
      look(over);
      trust.restore(saved);
    };

    it('leaves trust as it was: the next look is decided by growth, not by the kept figure of a look that did not count', () => {
      const { clock, trust, look } = setup();
      const saved = trust.save();
      expect(look({ insideS: 40 })).toBe(true);
      trust.restore(saved);
      clock.ms += 5_000;
      // Without the restore trust is held and the kept figure 3 keeps it; restored, it must be gained on growth 0.4
      expect(look({ insideS: 45, growth: 0.4, keptGrowth: 3 })).toBe(false);
    });

    it('keeps seeing a stop on restored looks: no trust until 30 s past it', () => {
      const { clock, trust, look } = setup();
      expect(look({ insideS: 40 })).toBe(true);
      clock.ms += 5_000;
      restoredLook(trust, look, { insideS: 40.2 }); // stopped
      clock.ms += 5_000;
      restoredLook(trust, look, { insideS: 40.3 });
      clock.ms += 5_000;
      expect(look({ insideS: 45 })).toBe(false);
      clock.ms += 5_000;
      expect(look({ insideS: 70.2 })).toBe(false); // 29.9 s since the stop at 40.3
      clock.ms += 5_000;
      expect(look({ insideS: 71 })).toBe(true);
    });
  });
});
