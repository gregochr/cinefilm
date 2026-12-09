import { describe, expect, it } from 'vitest';
import { TRAIN_KBPS, closedLoop } from '../test/gearLoop.js';

// The same train case from 200 s in hand (see gearDriver.settle480.test.js): the film in hand rises to the same band.
describe('the train case settles from 200 s in hand', () => {
  it('to a band of 245–320 s (E less one b-run, give or take), on the (360p, 480p) pair, with no stall and never near K', () => {
    const { trace, stalls } = closedLoop({
      h0: 200,
      seconds: 3200,
      link: { waitS: 0, kbps: TRAIN_KBPS },
    });

    const settled = trace.filter((step) => step.tS > 2800);
    expect(settled.length).toBeGreaterThan(50);
    expect(stalls).toBe(0);
    expect(Math.min(...trace.map((step) => step.hS))).toBeGreaterThanOrEqual(180); // never under K (180), whatever the start
    expect(Math.min(...settled.map((step) => step.hS))).toBeGreaterThanOrEqual(245);
    expect(Math.max(...settled.map((step) => step.hS))).toBeLessThanOrEqual(320);
    for (const step of settled) {
      expect([step.a, step.b]).toEqual([1, 2]);
      expect(step.f).toBeGreaterThan(0.3);
      expect(step.f).toBeLessThan(0.8);
    }
    expect(new Set(settled.map((step) => step.level))).toEqual(new Set([1, 2]));
  }, 150_000);
});
