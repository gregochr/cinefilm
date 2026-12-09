import { describe, expect, it } from 'vitest';
import { TRAIN_KBPS, closedLoop } from '../test/gearLoop.js';

// The train case of gearing-plan.md (decision 6, "Steady reserve"; G4a1's own test): γ(480p) 0.82 and γ(360p) 1.43 on a
// link that is the cautious estimate, K 180 and E 300. The real driver, search and mix run each step with f taken from
// the search; the film in hand settles near E less one b-run's drawdown, in a band of 245 to 320 s (measured 255 to 316 s after 2,800 s), and never under K. A second
// file starts from 200 s: each run is long (the search runs every 5 s of film), so the two run on their own workers.
describe('the train case settles from 480 s in hand', () => {
  it('to a band of 245–320 s (E less one b-run, give or take), on the (360p, 480p) pair, with no stall and never near K', () => {
    const { trace, stalls } = closedLoop({
      h0: 480,
      seconds: 3200,
      link: { waitS: 0, kbps: TRAIN_KBPS },
    });

    const settled = trace.filter((step) => step.tS > 2800);
    expect(settled.length).toBeGreaterThan(50);
    expect(stalls).toBe(0);
    expect(Math.min(...trace.map((step) => step.hS))).toBeGreaterThanOrEqual(180); // never under K (180)
    expect(Math.min(...settled.map((step) => step.hS))).toBeGreaterThanOrEqual(245);
    expect(Math.max(...settled.map((step) => step.hS))).toBeLessThanOrEqual(320);
    // The search's pair and share at each step: 360p with 480p, the share between the two (not 0, not near 1).
    for (const step of settled) {
      expect([step.a, step.b]).toEqual([1, 2]);
      expect(step.f).toBeGreaterThan(0.3);
      expect(step.f).toBeLessThan(0.8);
    }
    // Both rungs are played (the mix), never the 240p floor.
    expect(new Set(settled.map((step) => step.level))).toEqual(new Set([1, 2]));
  }, 150_000);
});
