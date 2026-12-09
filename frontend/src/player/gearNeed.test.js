import { describe, expect, it } from 'vitest';
import {
  NEEDED_OFF_BELOW_S,
  NEEDED_QUIET_STEPS,
  depthPlan,
  frontNeedS,
  neededStep,
  pickRung,
  pickWithCut,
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
const EVAL = { wS: 0.5, endS: 100, kS: 60 };

describe('R by hand', () => {
  // K 60 (keep_R 60), w 0.5, T 300; no supply for 100 s, then 600 kbit/s (γ 2). R = chain + w.
  const supply = [
    { fromS: 0, toS: 100, waitS: 0, kbps: 0 },
    { fromS: 100, toS: 1e9, waitS: 0, kbps: 600 },
  ];
  const curveOf = (plan) =>
    requiredCurve({
      plan,
      ladder: ladderOf([LOW, MID], supply, 600),
      filmLeftS: 1e6,
      horizonS: 300,
    });

  it('is E at T, the keep after the gain has paid it back, and the dead spell on top of the keep', () => {
    const curve = curveOf(planOf(1, EVAL));
    expect(curve.points).toEqual([
      { tS: 0, rS: 160.5 },
      { tS: 100, rS: 60.5 },
      { tS: 300, rS: 100.5 },
    ]);
    expect(curve.nowS).toBe(160.5);
    expect(curve.maxS).toBe(160.5);
  });

  it('falls with the gain: at(t) between the points is the carry, never under the keep', () => {
    const curve = curveOf(planOf(1, EVAL));
    expect(curve.at(0)).toBe(160.5);
    expect(curve.at(40)).toBe(120.5);
    expect(curve.at(100)).toBe(60.5);
    expect(curve.at(250)).toBe(60.5);
    expect(curve.at(290)).toBe(90.5);
    expect(curve.at(300)).toBe(100.5);
    expect(curve.at(-5)).toBe(160.5);
    expect(curve.at(900)).toBe(100.5);
  });

  it('names the pinch: the time of the point whose keep sets R now', () => {
    expect(curveOf(planOf(1, EVAL)).pinchS).toBe(100);
  });

  it('drops E for a floor-test plan, which has no end target', () => {
    const curve = curveOf(planOf(1, EVAL, { floorTest: true }));
    expect(curve.at(300)).toBe(60.5);
    expect(curve.at(290)).toBe(60.5);
    expect(curve.nowS).toBe(160.5);
  });

  it('takes E from the plan, so a cut depth, which lowers E, lowers R at T', () => {
    expect(curveOf(planOf(1, { ...EVAL, endS: 200 })).at(300)).toBe(200.5);
    expect(curveOf(planOf(1, { ...EVAL, endS: 30 })).at(300)).toBe(60.5);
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
      filmLeftS: 1e6,
      horizonS: 300,
    });
    expect(longer.nowS).toBe(180.5);
    const slow = requiredCurve({
      plan: planOf(1, EVAL),
      ladder: ladderOf([LOW, MID], [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 200 }], 200),
      filmLeftS: 1e6,
      horizonS: 300,
    });
    // γ(480p) at 200 kbit/s is 200/300 = 2/3: R(0) = 100 + (1 − 2/3) × 300 + w = 200.5.
    expect(slow.nowS).toBeCloseTo(200.5, 9);
    expect(slow.pinchS).toBe(300);
  });

  it('is zero when the horizon is', () => {
    const curve = requiredCurve({
      plan: planOf(1, EVAL),
      ladder: ladderOf([LOW, MID], supply, 600),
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
    expect(curve.at(300)).toBe(100.5);
    expect(curve.nowS).toBe(160.5);
    // γ is 600 / 225 = 8/3: 100 + (1 − 8/3) × 10 + w on the way up to E.
    expect(curve.at(290)).toBeCloseTo(250 / 3 + 0.5, 9);
  });

  it('treats a pair with no share as its lower rung alone, not the cautious merge', () => {
    const entry = (rung, list) => ({
      rung,
      depth: depthPlan(rung),
      supply: list,
      estimate: { waitS: 0, kbps: 600 },
    });
    const ladder = [entry(LOW, [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 600 }]), entry(MID, supply)];
    const curveFor = (plan) => requiredCurve({ plan, ladder, filmLeftS: 1e6, horizonS: 300 });
    const alone = curveFor({ a: 0, b: null, f: 0, evaluation: EVAL });
    const noShare = curveFor({ a: 0, b: 1, f: 0, evaluation: EVAL });
    // 240p at γ 4 on its own flat list: R is the keep 60 plus w throughout; the merged list's dead spell adds more.
    expect(alone.nowS).toBe(60.5);
    expect(noShare.points).toEqual(alone.points);
    expect(curveFor({ a: 0, b: 1, f: 0.5, evaluation: EVAL }).nowS).toBeGreaterThan(100);
  });
});

describe('needed at the far end of the view', () => {
  // K 60, w 0.5, a dead stretch 1000-1400 s ahead on a 600 kbit/s link (γ 2), T 2400: R at the stretch's start is
  // 60 + 400 + w, and R now is only the keep.
  const supply = [
    { fromS: 0, toS: 1000, waitS: 0, kbps: 600 },
    { fromS: 1000, toS: 1400, waitS: 0, kbps: 0 },
    { fromS: 1400, toS: 1e9, waitS: 0, kbps: 600 },
  ];
  const curve = requiredCurve({
    plan: planOf(1, EVAL),
    ladder: ladderOf([LOW, MID], supply, 600),
    filmLeftS: 1e6,
    horizonS: 2400,
  });

  it('R now is only the keep, but the largest R in view is the stretch far ahead', () => {
    expect(curve.nowS).toBe(60.5);
    expect(curve.at(1000)).toBe(460.5);
    expect(curve.maxS).toBe(460.5);
  });

  it('is needed when that far R is above hls.js depth, not when it is at it', () => {
    expect(neededStep({ requiredS: curve.maxS, depthS: 460.4 }).needed).toBe(true);
    expect(neededStep({ requiredS: curve.maxS, depthS: 460.5 }).needed).toBe(false);
  });

  it('the front need is R at the next stretch start', () => {
    expect(frontNeedS({ curve, stretches: [{ start: 1000, end: 1400 }] })).toBe(460.5);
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
    filmLeftS: 1e6,
    horizonS: 300,
  });

  it('is 0 with no stretch, and skips a stretch that is over', () => {
    expect(frontNeedS({ curve, stretches: [] })).toBe(0);
    expect(frontNeedS({ curve, stretches: [{ start: -50, end: 0 }] })).toBe(0);
  });

  it('takes the first stretch not yet over, and a begun one counts from now', () => {
    expect(frontNeedS({ curve, stretches: [{ start: 100, end: 150 }] })).toBe(60.5);
    expect(frontNeedS({ curve, stretches: [{ start: -10, end: 20 }] })).toBe(160.5);
    expect(
      frontNeedS({
        curve,
        stretches: [
          { start: -50, end: -1 },
          { start: 40, end: 90 },
          { start: 100, end: 150 },
        ],
      }),
    ).toBe(120.5);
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
  const curve = requiredCurve({ plan: picked.plan, ladder, filmLeftS: 100000, horizonS: 900 });

  it('R now is E plus the dead spell plus what the link under r* falls short by, worked by hand', () => {
    expect(picked.plan.b).toBe(2);
    // E 226 (the pair's depth 256 less 30) at T; 840 s at gain 2000 / r* from 60 s, then the 60 s dead spell.
    const wS = picked.plan.evaluation.wS;
    const byHand = 226 + 840 * (1 - 2000 / picked.plan.rateKbps) + 60 + wS;
    expect(curve.nowS).toBeCloseTo(byHand, 6);
    expect(curve.nowS).toBeLessThan(480);
    expect(curve.at(900)).toBe(226 + wS);
  });

  it('the end target is the pinch: the keep is met on the way, so only E at T sets R now', () => {
    expect(curve.pinchS).toBe(900);
    expect(curve.at(60)).toBeCloseTo(curve.nowS - 60, 6);
  });
});

// The plan's train worked case (decision 4): h 200, K 180, a 230 s dead stretch from 30 s, 240p at γ 3 on a 300 kbit/s
// link (100 kbit/s, 1 s fragments, w 1/3); T 1160. Its keep_R is 180 and E 300 at T.
describe('the train case and its slow-spell twin', () => {
  const W = 1 / 3;
  const evaluation = { wS: W, endS: 300, kS: 180 };
  const rungs = [rungOf('240p', 1, 100), rungOf('360p', 1, 150), rungOf('480p', 1, 200)];
  const deadSupply = [
    { fromS: 0, toS: 30, waitS: 0, kbps: 300 },
    { fromS: 30, toS: 260, waitS: 0, kbps: 0 },
    { fromS: 260, toS: 1e9, waitS: 0, kbps: 300 },
  ];
  const curveFor = (supply, horizonS, plan = planOf(0, evaluation)) =>
    requiredCurve({ plan, ladder: ladderOf(rungs, supply, 300), filmLeftS: 1e6, horizonS });
  const dead = curveFor(deadSupply, 1160);
  // 240p at 50 kbit/s is γ 0.5 for 300 s, then γ 3.
  const slow = curveFor(
    [
      { fromS: 0, toS: 300, waitS: 0, kbps: 50 },
      { fromS: 300, toS: 1e9, waitS: 0, kbps: 300 },
    ],
    1200,
  );

  it('the dead stretch: R is the keep after it, the keep plus the stretch at its start, less what 30 s earn', () => {
    expect(dead.at(260)).toBeCloseTo(180 + W, 9);
    expect(dead.at(30)).toBeCloseTo(180 + 230 + W, 9);
    expect(dead.nowS).toBeCloseTo(180 + 230 - 2 * 30 + W, 9);
    expect(dead.maxS).toBeCloseTo(410 + W, 9);
    expect(dead.pinchS).toBe(260);
    expect(frontNeedS({ curve: dead, stretches: [{ start: 30, end: 260 }] })).toBeCloseTo(
      410 + W,
      9,
    );
  });

  it('the slow spell: 300 s at γ 0.5 loses 150 s, and R is again the keep plus the loss', () => {
    expect(slow.nowS).toBeCloseTo(180 + 150 + W, 9);
    expect(slow.at(300)).toBeCloseTo(180 + W, 9);
    expect(slow.pinchS).toBe(300);
  });

  it('the margin is one fragment wall time, added once everywhere', () => {
    const wide = curveFor(deadSupply, 1160, planOf(0, { ...evaluation, wS: 5 }));
    expect(wide.nowS - dead.nowS).toBeCloseTo(5 - W, 9);
    expect(wide.at(30) - dead.at(30)).toBeCloseTo(5 - W, 9);
    expect(wide.at(1160) - dead.at(1160)).toBeCloseTo(5 - W, 9);
    expect(wide.maxS - dead.maxS).toBeCloseTo(5 - W, 9);
  });
});

describe('the keep a depth cut leaves', () => {
  it("a plan from pickWithCut at K 240 and D 240 uses K' 180 throughout R", () => {
    const cutRungs = [
      rungOf('240p', 4, 500, 240),
      rungOf('360p', 4, 750, 240),
      rungOf('480p', 4, 1000, 240),
    ];
    const ladder = ladderOf(cutRungs, [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 2000 }], 2000);
    const common = { hS: 240, kS: 240, filmLeftS: 1e6, horizonS: 900 };
    const cut = pickWithCut({ ladder, depthCut: true, ...common });
    expect(cut.evaluation.kS).toBe(180);
    const curve = requiredCurve({ plan: cut.plan, ladder, filmLeftS: 1e6, horizonS: 900 });
    // 480p: γ 2, w 2 s; E' 210 at T falls to the keep 180 at once.
    expect(cut.plan.evaluation.wS).toBe(2);
    expect(curve.nowS).toBe(182);
    expect(curve.at(900)).toBe(212);
  });
});

describe("where keep_R bends near the film's end", () => {
  it('is a point of the chain: R(0) is 670, not 580, at γ 0.5 with Φ = T 1160 and K 180', () => {
    // The film left falls to the keep 180 at t = 980; from there R is 180 + 0.5 × 980 back to now.
    const curve = requiredCurve({
      plan: planOf(0, { wS: 0, endS: 0, kS: 180 }),
      ladder: ladderOf([LOW, MID], [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 75 }], 75),
      filmLeftS: 1160,
      horizonS: 1160,
    });
    expect(curve.nowS).toBe(670);
    expect(curve.pinchS).toBe(980);
    expect(curve.at(980)).toBe(180);
  });
});

describe('the pinch on a tie', () => {
  it('is the earlier time when the keep exactly equals what the link carries back', () => {
    // 480p at 300 kbit/s on a 300 kbit/s link is γ 1: the carry over [0, 100] changes nothing, so it ties the keep.
    const curve = requiredCurve({
      plan: planOf(1, EVAL),
      ladder: ladderOf(
        [LOW, MID],
        [
          { fromS: 0, toS: 100, waitS: 0, kbps: 300 },
          { fromS: 100, toS: 1e9, waitS: 0, kbps: 600 },
        ],
        300,
      ),
      filmLeftS: 1e6,
      horizonS: 300,
    });
    expect(curve.nowS).toBe(60.5);
    expect(curve.pinchS).toBe(0);
  });
});

describe('the keep R holds: at least 45 s, at most the film left', () => {
  const flat = [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 600 }];
  const curveOf = (evaluation, filmLeftS) =>
    requiredCurve({
      plan: planOf(1, evaluation),
      ladder: ladderOf([LOW, MID], flat, 600),
      filmLeftS,
      horizonS: 300,
    });

  it('a keep under 45 s is 45 s', () => {
    const curve = curveOf({ wS: 0.5, endS: 0, kS: 30 }, 1e6);
    expect(curve.nowS).toBe(45.5);
    expect(curve.at(300)).toBe(45.5);
  });

  it('is no more than the film left after t', () => {
    const curve = curveOf({ wS: 0.5, endS: 0, kS: 60 }, 320);
    expect(curve.at(300)).toBe(20.5);
    expect(curve.nowS).toBe(60.5);
  });
});
