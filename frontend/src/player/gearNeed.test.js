import { describe, expect, it } from 'vitest';
import {
  NEEDED_OFF_BELOW_S,
  NEEDED_QUIET_STEPS,
  depthPlan,
  frontNeedS,
  neededStep,
  pickRung,
  requiredCurve,
} from './gear.js';

const rungOf = (id, deltaS, rateKbps, depthS = 480) => ({
  id,
  deltaS,
  rateKbps,
  depthS,
  bankS: null,
});
const ladderOf = (rungs, supply, kbps) =>
  rungs.map((rung) => ({ rung, depth: depthPlan(rung), supply, estimate: { waitS: 0, kbps } }));
// A plan by hand: the rung `a` alone, its evaluation's w and E as given.
const planOf = (a, evaluation, extra = {}) => ({ a, b: null, f: 0, evaluation, ...extra });

// 240p at 150 kbit/s and 480p at 300, 1 s fragments; on a 600 kbit/s link 480p gains 2 film seconds a wall second.
const LOW = rungOf('240p', 1, 150);
const MID = rungOf('480p', 1, 300);
const EVAL = { wS: 0.5, endS: 100 };

describe('R by hand', () => {
  // h 200, K 60, T 300; no supply for 100 s, then 600 kbit/s (γ 2). M stays 99.75 so the keep is 60 throughout.
  const supply = [
    { fromS: 0, toS: 100, waitS: 0, kbps: 0 },
    { fromS: 100, toS: 1e9, waitS: 0, kbps: 600 },
  ];
  const curveOf = (plan) =>
    requiredCurve({
      plan,
      ladder: ladderOf([LOW, MID], supply, 600),
      hS: 200,
      kS: 60,
      filmLeftS: 1e6,
      horizonS: 300,
    });

  it('is E at T, the keep after the gain has paid it back, and the dead spell on top of the keep', () => {
    const curve = curveOf(planOf(1, EVAL));
    expect(curve.points).toEqual([
      { tS: 0, rS: 160 },
      { tS: 100, rS: 60 },
      { tS: 300, rS: 100 },
    ]);
    expect(curve.nowS).toBe(160);
    expect(curve.maxS).toBe(160);
  });

  it('falls with the gain: at(t) between the points is the carry, never under the keep', () => {
    const curve = curveOf(planOf(1, EVAL));
    expect(curve.at(0)).toBe(160);
    expect(curve.at(40)).toBe(120);
    expect(curve.at(100)).toBe(60);
    expect(curve.at(250)).toBe(60);
    expect(curve.at(290)).toBe(90);
    expect(curve.at(300)).toBe(100);
    expect(curve.at(-5)).toBe(160);
    expect(curve.at(900)).toBe(100);
  });

  it('names the pinch: the time of the point whose keep sets R now', () => {
    expect(curveOf(planOf(1, EVAL)).pinchS).toBe(100);
  });

  it('drops E for a floor-test plan, which has no end target', () => {
    const curve = curveOf(planOf(1, EVAL, { floorTest: true }));
    expect(curve.at(300)).toBe(60);
    expect(curve.at(290)).toBe(60);
    expect(curve.nowS).toBe(160);
  });

  it('takes E from the plan, so a cut depth, which lowers E, lowers R at T', () => {
    expect(curveOf(planOf(1, { wS: 0.5, endS: 200 })).at(300)).toBe(200);
    expect(curveOf(planOf(1, { wS: 0.5, endS: 30 })).at(300)).toBe(60);
  });

  it('raises R by a longer dead spell and lowers it by a faster link', () => {
    const longer = requiredCurve({
      plan: planOf(1, EVAL),
      ladder: ladderOf(
        [LOW, MID],
        [
          { fromS: 0, toS: 120, waitS: 0, kbps: 0 },
          { fromS: 120, toS: 1e9, waitS: 0, kbps: 600 },
        ],
        600,
      ),
      hS: 200,
      kS: 60,
      filmLeftS: 1e6,
      horizonS: 300,
    });
    expect(longer.nowS).toBe(180);
    const slow = requiredCurve({
      plan: planOf(1, EVAL),
      ladder: ladderOf([LOW, MID], [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 200 }], 200),
      hS: 200,
      kS: 60,
      filmLeftS: 1e6,
      horizonS: 300,
    });
    // γ(480p) at 200 kbit/s is 200/300 = 2/3: R(0) = 100 + (1 − 2/3) × 300 = 200.
    expect(slow.nowS).toBeCloseTo(200, 9);
    expect(slow.pinchS).toBe(300);
  });

  it('is zero when the horizon is', () => {
    const curve = requiredCurve({
      plan: planOf(1, EVAL),
      ladder: ladderOf([LOW, MID], supply, 600),
      hS: 200,
      kS: 60,
      filmLeftS: 1e6,
      horizonS: 0,
    });
    expect(curve.at(10)).toBe(0);
    expect(curve.points).toEqual([]);
    expect(curve.maxS).toBe(0);
    expect(curve.nowS).toBe(0);
    expect(curve.pinchS).toBe(0);
  });

  it('judges a pair on its mixed rung and the cautious supply', () => {
    // Half of the film at 480p: a rung of 225 kbit/s and 1 s fragments, γ 600/225 = 8/3 on the link.
    const curve = curveOf({ a: 0, b: 1, f: 0.5, evaluation: EVAL });
    expect(curve.points.map((p) => p.tS)).toEqual([0, 100, 300]);
    expect(curve.at(300)).toBe(100);
    expect(curve.nowS).toBe(160);
    // γ is 600 / 225 = 8/3: 100 + (1 − 8/3) × 10 on the way up to E.
    expect(curve.at(290)).toBeCloseTo(250 / 3, 9);
  });

  it('treats a pair with no share as its lower rung alone', () => {
    const alone = curveOf({ a: 1, b: null, f: 0, evaluation: EVAL });
    const noShare = curveOf({ a: 1, b: 1, f: 0, evaluation: EVAL });
    expect(noShare.points).toEqual(alone.points);
  });
});

describe('needed at the far end of the view', () => {
  // h 480, K 60, a dead stretch 1000-1400 s ahead on a 600 kbit/s link (γ 2), T 2400. The lowest path stays near 80
  // through it, so the keep is 60 and R at the stretch's start is 60 + 400.
  const supply = [
    { fromS: 0, toS: 1000, waitS: 0, kbps: 600 },
    { fromS: 1000, toS: 1400, waitS: 0, kbps: 0 },
    { fromS: 1400, toS: 1e9, waitS: 0, kbps: 600 },
  ];
  const curve = requiredCurve({
    plan: planOf(1, EVAL),
    ladder: ladderOf([LOW, MID], supply, 600),
    hS: 480,
    kS: 60,
    filmLeftS: 1e6,
    horizonS: 2400,
  });

  it('R now is only the keep, but the largest R in view is the stretch far ahead', () => {
    expect(curve.nowS).toBe(60);
    expect(curve.at(1000)).toBe(460);
    expect(curve.maxS).toBe(460);
  });

  it('is needed when that far R is above hls.js depth, not when it is at it', () => {
    expect(neededStep({ requiredS: curve.maxS, depthS: 459 }).needed).toBe(true);
    expect(neededStep({ requiredS: curve.maxS, depthS: 460 }).needed).toBe(false);
  });

  it('the front need is R at the next stretch start', () => {
    expect(frontNeedS({ curve, stretches: [{ start: 1000, end: 1400 }] })).toBe(460);
  });
});

describe('the front need', () => {
  const supply = [
    { fromS: 0, toS: 100, waitS: 0, kbps: 0 },
    { fromS: 100, toS: 1e9, waitS: 0, kbps: 600 },
  ];
  const curve = requiredCurve({
    plan: planOf(1, EVAL),
    ladder: ladderOf([LOW, MID], supply, 600),
    hS: 200,
    kS: 60,
    filmLeftS: 1e6,
    horizonS: 300,
  });

  it('is 0 with no stretch, and skips a stretch that is over', () => {
    expect(frontNeedS({ curve, stretches: [] })).toBe(0);
    expect(frontNeedS({ curve, stretches: [{ start: -50, end: 0 }] })).toBe(0);
  });

  it('takes the first stretch not yet over, and a begun one counts from now', () => {
    expect(frontNeedS({ curve, stretches: [{ start: 100, end: 150 }] })).toBe(60);
    expect(frontNeedS({ curve, stretches: [{ start: -10, end: 20 }] })).toBe(160);
    expect(
      frontNeedS({
        curve,
        stretches: [
          { start: -50, end: -1 },
          { start: 40, end: 90 },
          { start: 100, end: 150 },
        ],
      }),
    ).toBe(120);
  });
});

describe('hysteresis on the bank', () => {
  const step = (state, requiredS, depthS = 480) =>
    neededStep({ requiredS, depthS, previous: state });
  const run = (state, requiredS, n, depthS = 480) => {
    let s = state;
    for (let i = 0; i < n; i++) s = step(s, requiredS, depthS);
    return s;
  };

  it('has the plan constants: 60 s under, 12 steps', () => {
    expect(NEEDED_OFF_BELOW_S).toBe(60);
    expect(NEEDED_QUIET_STEPS).toBe(12);
  });

  it('turns on above 480 and not at 480', () => {
    expect(step(undefined, 480)).toEqual({ needed: false, quietSteps: 0 });
    expect(step(null, 480.5)).toEqual({ needed: true, quietSteps: 0 });
    expect(step({ needed: false, quietSteps: 0 }, 481).needed).toBe(true);
  });

  it('turns off only after 12 steps in a row under 420', () => {
    const on = step(undefined, 500);
    expect(run(on, 419, 11)).toEqual({ needed: true, quietSteps: 11 });
    expect(run(on, 419, 12)).toEqual({ needed: false, quietSteps: 0 });
  });

  it('420 is not under it: the count restarts, and 480 itself keeps it on', () => {
    const on = step(undefined, 500);
    expect(run(on, 420, 30)).toEqual({ needed: true, quietSteps: 0 });
    expect(run(on, 480, 30)).toEqual({ needed: true, quietSteps: 0 });
    expect(run(run(on, 419, 11), 420, 1).quietSteps).toBe(0);
  });

  it('a step above the depth restarts the count, so the quiet steps must be in a row', () => {
    const on = step(undefined, 500);
    const almost = run(on, 100, 11);
    expect(step(almost, 481)).toEqual({ needed: true, quietSteps: 0 });
    expect(run(step(almost, 450), 100, 11).needed).toBe(true);
    expect(run(step(almost, 450), 100, 12).needed).toBe(false);
  });

  it('after a cut the depth is 240: on above 240, off under 180', () => {
    expect(step(undefined, 240, 240).needed).toBe(false);
    const on = step(undefined, 241, 240);
    expect(on.needed).toBe(true);
    expect(run(on, 180, 40, 240)).toEqual({ needed: true, quietSteps: 0 });
    expect(run(on, 179, 11, 240).needed).toBe(true);
    expect(run(on, 179, 12, 240).needed).toBe(false);
  });

  it('stays off while it is off, however quiet', () => {
    expect(run(undefined, 0, 20)).toEqual({ needed: false, quietSteps: 0 });
  });
});

describe('the pinch on a searched plan', () => {
  // The plan's worked example: the pair (480p, 720p) on a 60 s dead spell then 2,000 kbit/s, h 480, K 120.
  const COMMON = { hS: 480, kS: 120, filmLeftS: 100000, horizonS: 900 };
  const supply = [
    { fromS: 0, toS: 60, waitS: 0, kbps: 0 },
    { fromS: 60, toS: 1e9, waitS: 0, kbps: 2000 },
  ];
  const ladder = ladderOf(
    [rungOf('240p', 1, 300), rungOf('480p', 1, 1220), rungOf('720p', 1, 2840, 256)],
    supply,
    2000,
  );
  const picked = pickRung({ ladder, ...COMMON });
  const curve = requiredCurve({ plan: picked.plan, ladder, ...COMMON });

  it('R now is E plus the dead spell plus what the link under r* falls short by, worked by hand', () => {
    expect(picked.plan.b).toBe(2);
    // E 226 (the pair's depth 256 less 30) at T; 840 s at gain 2000 / r* from 60 s, then the 60 s dead spell.
    const byHand = 226 + 840 * (1 - 2000 / picked.plan.rateKbps) + 60;
    expect(curve.nowS).toBeCloseTo(byHand, 6);
    expect(curve.nowS).toBeLessThan(480);
    expect(curve.at(900)).toBe(226);
  });

  it('the end target is the pinch: the keep is met on the way, so only E at T sets R now', () => {
    expect(curve.pinchS).toBe(900);
    expect(curve.at(60)).toBeCloseTo(curve.nowS - 60, 6);
  });
});
