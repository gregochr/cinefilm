import { describe, expect, it } from 'vitest';
import {
  depthPlan,
  endReserveS,
  evaluateRung,
  filmGain,
  fragmentWallS,
  hlsDepthS,
  horizonOf,
  isCandidate,
  keepAt,
  lowestPath,
  pairDepth,
  pickRung,
  simulate,
  supplyAhead,
} from './gear.js';

// A rung of the ladder: fragment length δ, rate r (kbit per film second), hls.js's depth and the bank's.
const rungOf = (id, deltaS, rateKbps, depthS = 480, bankS = null) => ({
  id,
  deltaS,
  rateKbps,
  depthS,
  bankS,
});
// With W = 0, γ = B / r, so one link of B = 1,000 kbit/s gives 240p 2.0, 480p 1.0 here, and the rates are kept in
// that ratio (500, 750, 1,000): γ(480p) 1.5 means B = 1,500 and then γ(360p) 2.0 and γ(240p) 3.
const P240 = rungOf('240p', 4, 500);
const P360 = rungOf('360p', 4, 750);
const P480 = rungOf('480p', 4, 1000);
const LADDER = [P240, P360, P480].map((rung) => ({ rung, depth: depthPlan(rung) }));
const FLAT = (kbps, waitS = 0) => [{ fromS: 0, toS: 1e9, waitS, kbps }];
const EST = (kbps, waitS = 0) => ({ waitS, kbps });
// The link as one list and one estimate for every rung, where the case's link does not depend on the rung.
const pickShared = ({ ladder, supply, estimate, ...rest }) =>
  pickRung({ ladder: ladder.map((l) => ({ ...l, supply, estimate })), ...rest });
const BASE = { kS: 90, filmLeftS: 100000, horizonS: 900 };

describe('link figures', () => {
  it('a fragment takes W + δ r / B and γ is δ over that', () => {
    // 6 s fragments of 500 kbit/s film on 3,000 kbit/s with a 1 s first byte: 1 + 1 = 2 s, so 3.0, not 6.0.
    const rung = rungOf('240p', 6, 500);
    expect(fragmentWallS(EST(3000, 1), rung)).toBe(2);
    expect(filmGain(EST(3000, 1), rung)).toBe(3);
  });

  it('a dead link has gain 0 and an infinite fragment', () => {
    expect(fragmentWallS(EST(0), P480)).toBe(Infinity);
    expect(filmGain(EST(0), P480)).toBe(0);
  });
});

describe('depth D', () => {
  const CONFIG = { maxMaxBufferLength: 480, maxBufferLength: 120, maxBufferSize: 100e6 };

  it('is hls.js rule: the byte budget over the level bitrate, between the two lengths', () => {
    expect(hlsDepthS(CONFIG, 1_000_000)).toBe(480); // 800 s of budget, capped
    expect(hlsDepthS(CONFIG, 4_000_000)).toBe(200);
    expect(hlsDepthS(CONFIG, 20_000_000)).toBe(120); // 40 s of budget, floored
  });

  it('holds hls.js depth for an unbanked rung, or with no stretch in view', () => {
    const banked = rungOf('480p', 4, 1000, 480, 1800);
    const plan = depthPlan(banked, { leadS: 100, frontNeedS: 900 });
    expect(plan.at(500)).toBe(480);
    expect(plan.changeAfter(0)).toBe(Infinity);
    const unbanked = depthPlan(rungOf('720p', 4, 2000, 256), {
      stretchInView: true,
      leadS: 100,
      frontNeedS: 900,
    });
    expect(unbanked.at(500)).toBe(256);
    expect(unbanked.changeAfter(0)).toBe(Infinity);
  });

  it('a banked rung with a stretch in view: hls.js depth until L, the larger of it and the front need after, at most the bank', () => {
    const banked = rungOf('480p', 4, 1000, 480, 1800);
    const at = (frontNeedS) => depthPlan(banked, { stretchInView: true, leadS: 100, frontNeedS });
    expect(at(900).at(99.9)).toBe(480);
    expect(at(900).at(100)).toBe(900);
    expect(at(300).at(100)).toBe(480);
    expect(at(5000).at(100)).toBe(1800);
    expect(at(900).changeAfter(99)).toBe(100);
    expect(at(900).changeAfter(100)).toBe(Infinity);
  });

  it('a pair takes the smaller depth, and its change at the nearer time', () => {
    const wide = depthPlan(P480, { stretchInView: true, leadS: 0 });
    const narrow = depthPlan(rungOf('720p', 4, 2000, 256));
    const pair = pairDepth(wide, narrow);
    expect(pair.at(0)).toBe(256);
    const banked = rungOf('480p', 4, 1000, 480, 1800);
    const late = depthPlan(banked, { stretchInView: true, leadS: 50 });
    expect(pairDepth(late, narrow).changeAfter(0)).toBe(50);
  });

  it('a late turn-on: hls.js depth until L, the front need after', () => {
    // h 480 at D 480, then γ 4 (B 4,000 on 1,000 kbit/s film): p stays at 480 until L = 100, then climbs to F = 900.
    const banked = rungOf('480p', 4, 1000, 480, 1800);
    const depth = depthPlan(banked, { stretchInView: true, leadS: 100, frontNeedS: 900 });
    const sim = simulate({
      rung: banked,
      depth,
      supply: FLAT(4000),
      hS: 480,
      filmLeftS: 100000,
      horizonS: 300,
    });
    const before = sim.landings.filter((l) => l.tS < 100);
    const after = sim.landings.filter((l) => l.tS >= 100);
    expect(Math.max(...before.map((l) => l.afterS))).toBeLessThanOrEqual(484);
    expect(Math.max(...after.map((l) => l.afterS))).toBeGreaterThan(895);
    expect(Math.max(...after.map((l) => l.afterS))).toBeLessThanOrEqual(904);
  });
});

describe('horizon and end', () => {
  it('T is 900 s past the last merged stretch in view, 900 s with none, at most the film left', () => {
    const stretches = [
      { start: 100, end: 200, need: 0 },
      { start: 500, end: 700, need: 0 },
    ];
    expect(horizonOf({ stretches, filmLeftS: 100000 })).toBe(1600);
    expect(horizonOf({ stretches: [], filmLeftS: 100000 })).toBe(900);
    expect(horizonOf({ stretches, filmLeftS: 1000 })).toBe(1000);
  });

  it('a stretch that starts after the film ends does not move T', () => {
    expect(horizonOf({ stretches: [{ start: 2000, end: 2100, need: 0 }], filmLeftS: 1500 })).toBe(
      900,
    );
  });

  it('E is the least of 300, D - 30 and the film left past T', () => {
    expect(endReserveS({ depthS: 480, horizonS: 900, filmLeftS: 5000 })).toBe(300);
    expect(endReserveS({ depthS: 256, horizonS: 900, filmLeftS: 5000 })).toBe(226);
    expect(endReserveS({ depthS: 480, horizonS: 900, filmLeftS: 900 })).toBe(0);
    expect(endReserveS({ depthS: 480, horizonS: 900, filmLeftS: 1000 })).toBe(100);
  });

  it('a candidate when min(300, D - 30) reaches K', () => {
    expect(isCandidate({ depthS: 256, kS: 226 })).toBe(true);
    expect(isCandidate({ depthS: 256, kS: 227 })).toBe(false);
    expect(isCandidate({ depthS: 480, kS: 300 })).toBe(true);
    expect(isCandidate({ depthS: 480, kS: 301 })).toBe(false);
  });
});

describe('supplyAhead', () => {
  const ARGS = {
    estimate: EST(3000, 0.5),
    now: null,
    slump: null,
    stretches: [],
    horizonS: 900,
    filmLeftS: 5000,
    kS: 180,
  };
  const seg = (fromS, toS, kbps, waitS = 0) => ({ fromS, toS, waitS, kbps });

  it('is the estimate throughout when nothing is known', () => {
    expect(supplyAhead(ARGS)).toEqual([seg(0, 900, 3000, 0.5)]);
  });

  it('is empty with no horizon', () => {
    expect(supplyAhead({ ...ARGS, horizonS: 0 })).toEqual([]);
  });

  it('Now stands for the near term it is given, the estimate after', () => {
    const now = EST(1000, 0.5);
    expect(supplyAhead({ ...ARGS, now, nearTerm: { forS: 60 } })).toEqual([
      seg(0, 60, 1000, 0.5),
      seg(60, 900, 3000, 0.5),
    ]);
  });

  it('Now is not used with no near term, whatever its figures', () => {
    expect(supplyAhead({ ...ARGS, now: EST(1000, 0.5), nearTerm: null })).toEqual([
      seg(0, 900, 3000, 0.5),
    ]);
  });

  it('a slump stands for its remainder, with Now, and over a near term', () => {
    const now = EST(200, 1);
    const out = supplyAhead({ ...ARGS, now, nearTerm: { forS: 60 }, slump: { remainderS: 150 } });
    expect(out).toEqual([seg(0, 150, 200, 1), seg(150, 900, 3000, 0.5)]);
  });

  it('a slump with no bytes in Now is a dead stretch of its remainder', () => {
    expect(supplyAhead({ ...ARGS, now: EST(0, 0), slump: { remainderS: 120 } })).toEqual([
      seg(0, 120, 0, 0),
      seg(120, 900, 3000, 0.5),
    ]);
  });

  it('no supply through a stretch, for its length or need less K if longer', () => {
    const at = (stretch) => supplyAhead({ ...ARGS, stretches: [stretch] });
    expect(at({ start: 100, end: 250, need: 200 })).toEqual([
      seg(0, 100, 3000, 0.5),
      seg(100, 250, 0, 0),
      seg(250, 900, 3000, 0.5),
    ]); // need - K = 20, under the 150 s length
    expect(at({ start: 100, end: 250, need: 500 })).toEqual([
      seg(0, 100, 3000, 0.5),
      seg(100, 420, 0, 0),
      seg(420, 900, 3000, 0.5),
    ]); // need - K = 320
  });

  it('a stretch that begun starts at 0', () => {
    expect(supplyAhead({ ...ARGS, stretches: [{ start: -30, end: 60, need: 0 }] })).toEqual([
      seg(0, 60, 0, 0),
      seg(60, 900, 3000, 0.5),
    ]);
  });

  it('a stretch after the film ends is ignored, one before it is not', () => {
    const stretches = [{ start: 1000, end: 1100, need: 0 }];
    expect(supplyAhead({ ...ARGS, stretches, filmLeftS: 1000 })).toEqual([seg(0, 900, 3000, 0.5)]);
    expect(supplyAhead({ ...ARGS, stretches, filmLeftS: 1001, horizonS: 1200 })).toEqual([
      seg(0, 1000, 3000, 0.5),
      seg(1000, 1100, 0, 0),
      seg(1100, 1200, 3000, 0.5),
    ]);
  });

  it('a stretch beyond the horizon is cut at it', () => {
    expect(supplyAhead({ ...ARGS, stretches: [{ start: 800, end: 1000, need: 0 }] })).toEqual([
      seg(0, 800, 3000, 0.5),
      seg(800, 900, 0, 0),
    ]);
  });

  it('a stretch over the slump leaves it dead where they overlap', () => {
    const out = supplyAhead({
      ...ARGS,
      now: EST(200, 1),
      slump: { remainderS: 100 },
      stretches: [{ start: 50, end: 150, need: 0 }],
    });
    expect(out).toEqual([seg(0, 50, 200, 1), seg(50, 150, 0, 0), seg(150, 900, 3000, 0.5)]);
  });
});

describe('simulate: p by fragment', () => {
  const run = (o) =>
    simulate({
      rung: P480,
      depth: depthPlan(P480),
      supply: FLAT(1000),
      hS: 100,
      filmLeftS: 100000,
      horizonS: 40,
      ...o,
    });

  it('tests just before each landing, then at T', () => {
    // γ 1.0, 4 s fragments: p is 96 just before each landing and 100 after; the landing at T = 40 counts, so p is 100 at T.
    const sim = run();
    expect(sim.points.slice(0, 3)).toEqual([
      { tS: 4, pS: 96 },
      { tS: 8, pS: 96 },
      { tS: 12, pS: 96 },
    ]);
    expect(sim.points.at(-1)).toEqual({ tS: 40, pS: 100, final: true });
    expect(sim.landings[0]).toEqual({ tS: 4, beforeS: 96, afterS: 100 });
  });

  it('idles while p is at or over D, then fetches when it falls to D', () => {
    // h 500 over D 480: it falls to 480 at t = 20, a fragment starts and lands at 24.
    const sim = run({ hS: 500 });
    expect(sim.landings[0]).toEqual({ tS: 24, beforeS: 476, afterS: 480 });
  });

  it('stops before T when the idle wait runs past it', () => {
    const sim = run({ hS: 500, horizonS: 10 });
    expect(sim.landings).toEqual([]);
    expect(sim.points).toEqual([{ tS: 10, pS: 490, final: true }]);
  });

  it('a dead stretch holds a fragment in flight, so its landing is tested at the first low point', () => {
    const supply = [
      { fromS: 0, toS: 50, waitS: 0, kbps: 0 },
      { fromS: 50, toS: 1e9, waitS: 0, kbps: 1000 },
    ];
    const sim = run({ supply, horizonS: 100 });
    expect(sim.points[0]).toEqual({ tS: 54, pS: 46 });
  });

  it('a fragment landing after T is not tested, T is', () => {
    const sim = run({ supply: FLAT(100), horizonS: 30 });
    expect(sim.landings).toEqual([]);
    expect(sim.points).toEqual([{ tS: 30, pS: 70, final: true }]);
  });

  it('a link that is dead for ever never lands', () => {
    expect(run({ supply: [] }).landings).toEqual([]);
    expect(run({ supply: FLAT(0) }).landings).toEqual([]);
  });

  it('never fetches past the film end, and tests nothing once all is fetched', () => {
    // 120 s of film, h 60: 60 s to fetch at γ 1, then no test at T.
    const sim = run({ hS: 60, filmLeftS: 120, horizonS: 120 });
    expect(sim.fetchedS).toBe(60);
    expect(sim.doneAtS).toBe(60);
    expect(sim.points.at(-1)).toEqual({ tS: 60, pS: 56 });
    expect(sim.points.some((pt) => pt.final)).toBe(false);
  });

  it('the last fragment is as long as what is left', () => {
    const sim = run({ hS: 98, filmLeftS: 100, horizonS: 40 });
    expect(sim.landings).toEqual([{ tS: 2, beforeS: 96, afterS: 98 }]);
    expect(sim.fetchedS).toBe(2);
  });

  it('all the film in hand is done at once, nothing tested', () => {
    const sim = run({ hS: 100, filmLeftS: 100 });
    expect(sim).toMatchObject({ points: [], fetchedS: 0, doneAtS: 0 });
  });

  it('a gain change inside a fragment is followed', () => {
    // Half a fragment (2 film s) at γ 1.0 by t = 2, the rest at γ 2.0 (1 s): lands at 3.
    const supply = [
      { fromS: 0, toS: 2, waitS: 0, kbps: 1000 },
      { fromS: 2, toS: 1e9, waitS: 0, kbps: 2000 },
    ];
    expect(run({ supply }).landings[0]).toEqual({ tS: 3, beforeS: 97, afterS: 101 });
  });
});

describe('lowestPath', () => {
  const sim = {
    points: [
      { tS: 10, pS: 90 },
      { tS: 20, pS: 70 },
      { tS: 30, pS: 80 },
    ],
  };

  it('is the running minimum of p over the test points up to t, from p(0) = h', () => {
    const path = lowestPath(sim, 100);
    expect(path.at(0)).toBe(100);
    expect(path.at(9.9)).toBe(100);
    expect(path.at(10)).toBe(90);
    expect(path.at(25)).toBe(70);
    expect(path.at(30)).toBe(70);
    expect(path.m).toBe(70);
  });

  it('the forced loss is h - m when positive, else 0', () => {
    expect(lowestPath(sim, 100).lossS).toBe(30);
    expect(lowestPath(sim, 60).lossS).toBe(0);
    expect(lowestPath(sim, 60).m).toBe(60);
  });
});

describe('keepAt', () => {
  const keep = (o) => keepAt({ mS: 100, wS: 4, kS: 90, filmLeftS: 1000, tS: 0, ...o });

  it('M at or over 45: K, or M less a fragment, never under 45', () => {
    expect(keep({ mS: 200 })).toBe(90);
    expect(keep({ mS: 100 })).toBe(90);
    expect(keep({ mS: 60 })).toBe(56);
    expect(keep({ mS: 48 })).toBe(45);
    expect(keep({ mS: 45 })).toBe(45);
  });

  it('M at or over 45: never over the film left after t', () => {
    expect(keep({ filmLeftS: 100, tS: 70 })).toBe(30);
  });

  it('M under 45: M less a fragment, K and the film left, never under 0', () => {
    expect(keep({ mS: 44 })).toBe(40);
    expect(keep({ mS: 44, wS: 50 })).toBe(0);
    expect(keep({ mS: -10 })).toBe(0);
    expect(keep({ mS: 44, kS: 30 })).toBe(30);
    expect(keep({ mS: 44, filmLeftS: 100, tS: 70 })).toBe(30);
  });
});

// The worked example: 480p at 1,220 kbit/s (D 480) and 720p at 2,840 (D 256); h 480, keep 120, T 900; a dead spell
// of 60 s, then 2,000 kbit/s. W = 0.
describe('the worked example (single rungs)', () => {
  const R240 = rungOf('240p', 4, 300);
  const R480 = rungOf('480p', 4, 1220, 480);
  const R720 = rungOf('720p', 4, 2840, 256);
  const supply = [
    { fromS: 0, toS: 60, waitS: 0, kbps: 0 },
    { fromS: 60, toS: 1e9, waitS: 0, kbps: 2000 },
  ];
  const ladder = [R240, R480, R720].map((rung) => ({ rung, depth: depthPlan(rung) }));
  const common = {
    supply,
    estimate: EST(2000),
    hS: 480,
    kS: 120,
    filmLeftS: 100000,
    horizonS: 900,
  };
  const pick = () => pickShared({ ladder, ...common });

  it('480p alone is affordable', () => {
    expect(pick().evaluations[1]).toMatchObject({ feasible: true, firstFailS: null });
  });

  it('720p alone is not: p falls to 256 at 224 s, then to about 56 by 900 s', () => {
    const e = pick().evaluations[2];
    expect(e.feasible).toBe(false);
    expect(e.endS).toBe(226);
    const last = e.points.at(-1);
    expect(last.tS).toBe(900);
    expect(last.pS).toBeCloseTo(55.9, 0);
    expect(last.needS).toBe(226);
    // p is 100 at the fragment before 683.8 s; the landing at 672.72 is the first whose p, just before it, is under 120.
    expect(e.firstFailS).toBeCloseTo(672.72, 1);
  });

  it('plays 480p', () => {
    expect(pick().index).toBe(1);
  });
});

// The closed forms, as the plan's oracle for W = 0, h <= D and a keep well under h: r* is the least of
// S(t) / (t - h + keep) over t in (h - keep, T] and S(T) / (T - h + E), S the kbit supplied by t.
describe('the closed forms', () => {
  const kbitBy = (t) => 3000 * Math.min(t, 200) + 3000 * Math.max(0, t - 400);
  const supply = [
    { fromS: 0, toS: 200, waitS: 0, kbps: 3000 },
    { fromS: 200, toS: 400, waitS: 0, kbps: 0 },
    { fromS: 400, toS: 1e9, waitS: 0, kbps: 3000 },
  ];
  // h 300, K 120, D 480, Φ = T = 900 so E is 0: only the interior term binds (2,727 at t = 400).
  const closedForm = () => {
    let best = Infinity;
    for (let t = 181; t <= 900; t++) best = Math.min(best, kbitBy(t) / (t - 300 + 120));
    return best;
  };
  const feasibleAt = (rateKbps) => {
    const rung = rungOf('x', 1, rateKbps);
    const low = rungOf('240p', 1, 300);
    const ladder = [low, rung].map((r) => ({ rung: r, depth: depthPlan(r) }));
    return pickShared({
      ladder,
      supply,
      estimate: EST(3000),
      hS: 300,
      kS: 120,
      filmLeftS: 900,
      horizonS: 900,
    }).evaluations[1].feasible;
  };

  it('r* is where the interior term binds', () => {
    expect(closedForm()).toBeCloseTo(2727.3, 0);
  });

  it('a rung at 0.97 r* is feasible and at 1.03 r* is not', () => {
    const rStar = closedForm();
    expect(feasibleAt(0.97 * rStar)).toBe(true);
    expect(feasibleAt(1.03 * rStar)).toBe(false);
  });

  it('with the film left past T the end term binds: S(T) / (T - h + E)', () => {
    // E 300: r* = 2,100,000 / 900 = 2,333 for the same supply.
    const check = (rateKbps) => {
      const rung = rungOf('x', 1, rateKbps);
      const low = rungOf('240p', 1, 300);
      const ladder = [low, rung].map((r) => ({ rung: r, depth: depthPlan(r) }));
      return pickShared({
        ladder,
        supply,
        estimate: EST(3000),
        hS: 300,
        kS: 120,
        filmLeftS: 100000,
        horizonS: 900,
      }).evaluations[1].feasible;
    };
    expect(check(0.97 * (kbitBy(900) / 900))).toBe(true);
    expect(check(1.03 * (kbitBy(900) / 900))).toBe(false);
  });
});

describe('the supply and the estimate are read per rung', () => {
  const fromLink = (rung, estimate, extra) => ({
    rung,
    depth: depthPlan(rung),
    estimate,
    supply: supplyAhead({
      estimate,
      now: null,
      nearTerm: null,
      slump: null,
      stretches: [],
      horizonS: 900,
      filmLeftS: 900,
      kS: 90,
      ...extra,
    }),
  });
  const COMMON = { hS: 400, kS: 90, filmLeftS: 900, horizonS: 900 };

  it('the near term applies at the rung where Now is under the estimate: 480p on gamma 1.40, not 1.71', () => {
    // Estimate W 1.0 s, B 3,000; Now W 0.2 s, B 1,500; 4 s fragments. At 240p (500 kbit/s) Now gains 2.61 against
    // the estimate's 2.40, so it is not used; at 480p (1,000 kbit/s) Now gains 1.40 against 1.71, so it stands 60 s.
    const estimate = EST(3000, 1);
    const now = EST(1500, 0.2);
    const ladder = [
      fromLink(P240, estimate, { now, nearTerm: null }),
      fromLink(P480, estimate, { now, nearTerm: { forS: 60 } }),
    ];
    expect(filmGain(now, P240)).toBeGreaterThan(filmGain(estimate, P240));
    expect(filmGain(now, P480)).toBeLessThan(filmGain(estimate, P480));
    expect(filmGain(ladder[1].supply[0], P480)).toBeCloseTo(1.395, 3);
    expect(filmGain(ladder[1].supply[1], P480)).toBeCloseTo(1.714, 3);
    expect(ladder[0].supply).toHaveLength(1);
    const r = pickRung({ ladder, ...COMMON });
    // 480p's first fragment lands after 0.2 + 4 x 1000 / 1500 s; the lowest rung's path runs on its own list.
    expect(r.evaluations[1].points[0].tS).toBeCloseTo(2.8667, 4);
    expect(r.evaluations[0].points[0].tS).toBeCloseTo(1.6667, 4);
    expect(r.evaluations[1].wS).toBeCloseTo(1 + 4000 / 3000, 9);
  });

  describe('Mid is the cautious figure at 240p, Long at 1080p', () => {
    // Long W 0, B 2,000; Mid W 1.5, B 8,000; 4 s fragments. At 240p (300 kbit/s) Long takes 0.6 s, Mid 1.65 s;
    // at 1080p (6,000 kbit/s) Long takes 12 s, Mid 4.5 s.
    const LONG = EST(2000, 0);
    const MID = EST(8000, 1.5);
    const R240 = rungOf('240p', 4, 300);
    const R1080 = rungOf('1080p', 4, 6000);
    const cautious = (rung) => (fragmentWallS(LONG, rung) >= fragmentWallS(MID, rung) ? LONG : MID);

    it('the figures pick differently at the two rungs', () => {
      expect(cautious(R240)).toBe(MID);
      expect(cautious(R1080)).toBe(LONG);
    });

    it('h 400, K 90, the film ends at T: 1080p on its own estimate (12 s a fragment) fails, on the 240p estimate it would pass', () => {
      const own = [fromLink(R240, cautious(R240)), fromLink(R1080, cautious(R1080))];
      const r = pickRung({ ladder: own, ...COMMON });
      expect(r.evaluations[1].wS).toBe(12);
      expect(r.evaluations[1].feasible).toBe(false);
      expect(r.index).toBe(0);
      // One estimate for every rung (the old behaviour) reads 1080p on 4.5 s a fragment and plays it.
      const shared = [fromLink(R240, MID), fromLink(R1080, MID)];
      const old = pickRung({ ladder: shared, ...COMMON });
      expect(old.evaluations[1].wS).toBe(4.5);
      expect(old.evaluations[1].feasible).toBe(true);
      expect(old.index).toBe(1);
    });

    it('the lowest rung path runs on the lowest rung own list', () => {
      const slowLow = { ...fromLink(R240, MID), supply: FLAT(300) };
      const r = pickRung({ ladder: [slowLow, fromLink(R1080, LONG)], ...COMMON });
      expect(r.evaluations[0].points[0].tS).toBe(4);
      expect(r.evaluations[1].mS).toBe(396);
    });
  });
});

describe('the closed form for a full player', () => {
  // S(t) - S(s) >= r x ((t - s) - (D - keep)); at T it binds as (D - E). h 480 = D 480, K 120, T 900, E 300 (the film
  // goes on past T), 1 s fragments: 4,000 kbit/s to 300 s, dead to 640 s, then 3,000. Taking s = 300:
  // r* = 3,000 x 260 / ((900 - 300) - (480 - 300)) = 780,000 / 420 = 1,857.1.
  const supply = [
    { fromS: 0, toS: 300, waitS: 0, kbps: 4000 },
    { fromS: 300, toS: 640, waitS: 0, kbps: 0 },
    { fromS: 640, toS: 1e9, waitS: 0, kbps: 3000 },
  ];
  const feasibleAt = (rateKbps) => {
    const rung = rungOf('x', 1, rateKbps);
    const low = rungOf('240p', 1, 300);
    return pickShared({
      ladder: [low, rung].map((r) => ({ rung: r, depth: depthPlan(r) })),
      supply,
      estimate: EST(3000),
      hS: 480,
      kS: 120,
      filmLeftS: 100000,
      horizonS: 900,
    }).evaluations[1].feasible;
  };

  it('a rung at 0.97 r* is feasible and at 1.03 r* is not', () => {
    expect(feasibleAt(0.97 * (780000 / 420))).toBe(true);
    expect(feasibleAt(1.03 * (780000 / 420))).toBe(false);
  });
});

describe('decision 4 worked cases', () => {
  // Each plan is judged on its own ladder; B sets γ(c) = B / r(c) with W = 0.
  const pickWith = (o) => pickShared({ ladder: LADDER, estimate: EST(1000), ...BASE, ...o });

  it('h 300, K 180, a dead slump 120 s old, then γ(480p) 1.5: 480p, not the net', () => {
    const supply = supplyAhead({
      estimate: EST(1500),
      now: EST(0),
      slump: { remainderS: 120 },
      stretches: [],
      horizonS: 900,
      filmLeftS: BASE.filmLeftS,
      kS: 180,
    });
    const r = pickWith({ supply, estimate: EST(1500), hS: 300, kS: 180 });
    expect(r.index).toBe(2);
    expect(r.stall).toBe(false);
    // Every rung is at 180 at the slump's end; the lowest rung's first landing is w_low before that.
    expect(r.evaluations[0].mS).toBeCloseTo(180 - 4 / 3, 3);
    const first = r.evaluation.points[0];
    expect(first.tS).toBeCloseTo(120 + 4 / 1.5, 3);
    expect(first.pS).toBeCloseTo(180 - 4 / 1.5, 3);
    expect(first.keepS).toBeCloseTo(180 - 4 / 3 - 4 / 1.5, 3);
  });

  it('h 100, a dead slump 150 s old: the lowest rung reaches -50, and is the choice', () => {
    const supply = supplyAhead({
      estimate: EST(1500),
      now: EST(0),
      slump: { remainderS: 150 },
      stretches: [],
      horizonS: 900,
      filmLeftS: BASE.filmLeftS,
      kS: 180,
    });
    const r = pickWith({ supply, estimate: EST(1500), hS: 100, kS: 180 });
    expect(r.index).toBe(0);
    expect(r.stall).toBe(true);
    expect(r.evaluations.map((e) => e.feasible)).toEqual([false, false, false]);
    expect(r.evaluations[0].mS).toBeCloseTo(-50 - 4 / 3, 3);
    expect(r.evaluations[0].lossS).toBeCloseTo(150 + 4 / 3, 3);
  });

  it('train: h 200, K 180, a 230 s dead stretch in 30 s: only 240p meets its keep', () => {
    const supply = supplyAhead({
      estimate: EST(1500),
      now: null,
      slump: null,
      stretches: [{ start: 30, end: 260, need: 100 }],
      horizonS: 1160,
      filmLeftS: BASE.filmLeftS,
      kS: 180,
    });
    const r = pickWith({ supply, estimate: EST(1500), hS: 200, kS: 180, horizonS: 1160 });
    expect(r.index).toBe(0);
    expect(r.stall).toBe(false);
    expect(r.evaluations.map((e) => e.feasible)).toEqual([true, false, false]);
    // M is a little under 30 (a fragment short); 480p reaches about -15 and 360p about 0.
    // 22 fragments land by 29.33 s, the 23rd is half done at 30 s and lands 0.67 s after the dead stretch.
    expect(r.evaluations[0].mS).toBeCloseTo(27.33, 2);
    expect(r.evaluations[2].points.find((pt) => !pt.ok).pS).toBeCloseTo(-15 - 4 / 1.5, 0);
    expect(r.evaluations[1].points.find((pt) => !pt.ok).pS).toBeCloseTo(0 - 2, 0);
  });

  describe('a film of Φ 120 with h 60, K 90 and no stretch', () => {
    // The lowest rung's fragments take 0.5 s (δ 1 at γ 2); the top rung's 4 s (γ 1.0) or 6.7 s (γ 0.6).
    const LOW = rungOf('240p', 1, 500);
    const top = (rateKbps) => rungOf('480p', 4, rateKbps);
    const run = (topRung) => {
      const ladder = [LOW, topRung].map((r) => ({ rung: r, depth: depthPlan(r) }));
      return pickShared({
        ladder,
        supply: FLAT(1000),
        estimate: EST(1000),
        hS: 60,
        kS: 90,
        filmLeftS: 120,
        horizonS: 120,
      });
    };

    it('passes at gamma 1.0: its low points stay at 56 against a keep of 55.5, nothing tested once all is fetched', () => {
      const e = run(top(1000)).evaluations[1];
      expect(e.feasible).toBe(true);
      expect(e.mS).toBe(59.5);
      expect(e.points.map((pt) => pt.pS)).toEqual(Array(15).fill(56));
      expect(e.points[0].keepS).toBeCloseTo(55.5, 9);
      expect(e.doneAtS).toBe(60);
      expect(e.points.some((pt) => pt.tS > 60)).toBe(false);
    });

    it('fails at gamma 0.6: p falls 0.4 s a second under a keep of about 52.8', () => {
      const e = run(top(1000 / 0.6)).evaluations[1];
      expect(e.feasible).toBe(false);
      expect(e.points[0].keepS).toBeCloseTo(52.83, 2);
      expect(e.firstFailS).toBeCloseTo(13.33, 2);
      expect(e.points[1].pS).toBeCloseTo(50.67, 2);
    });
  });

  describe('the top rung at h 48 and 46, a lower rung fragment of 0.5 s', () => {
    // On B 2,000 the top rung's first fragment takes 2 s (δ 4, 1,000 kbit/s film) and the lowest rung's 0.5 s (δ 1,
    // 1,000 kbit/s film).
    const LOW = rungOf('240p', 1, 1000);
    const run = (hS, topRung) => {
      const ladder = [LOW, topRung].map((r) => ({ rung: r, depth: depthPlan(r) }));
      return pickShared({
        ladder,
        supply: FLAT(2000),
        estimate: EST(2000),
        hS,
        kS: 90,
        filmLeftS: 100000,
        horizonS: 900,
      }).evaluations[1];
    };
    const slowTop = rungOf('480p', 4, 1000); // 2 s a fragment on 2,000 kbit/s

    it('h 48: M is about 47.5, the keep 45.5 and the low point 46: passes', () => {
      const e = run(48, slowTop);
      expect(e.mS).toBe(47.5);
      expect(e.points[0]).toMatchObject({ pS: 46, keepS: 45.5, ok: true });
      expect(e.feasible).toBe(true);
    });

    it('h 46: M is 45.5, the low point 44 is under 45: fails', () => {
      const e = run(46, slowTop);
      expect(e.mS).toBe(45.5);
      expect(e.points[0]).toMatchObject({ pS: 44, keepS: 45, ok: false });
      expect(e.feasible).toBe(false);
    });

    it('h 46: a rung whose first fragment takes 1 s plays', () => {
      const e = run(46, rungOf('360p', 2, 1000)); // 1 s a fragment
      expect(e.points[0]).toMatchObject({ pS: 45, keepS: 45, ok: true });
      expect(e.feasible).toBe(true);
    });
  });
});

describe('the film end', () => {
  it('15 min before the end, h 480, gamma(480p) 1.2: 480p to the end, E 0, nothing planned past the end', () => {
    const ladder = LADDER;
    const r = pickShared({
      ladder,
      supply: FLAT(1200),
      estimate: EST(1200),
      hS: 480,
      kS: 180,
      filmLeftS: 900,
      horizonS: 900,
    });
    expect(r.index).toBe(2);
    const e = r.evaluation;
    expect(e.endS).toBe(0);
    expect(e.fetchedS).toBe(420);
    // p cannot pass D 480, so the film is fetched at the pace it plays: 420 s, less the last fragment's lead.
    expect(e.doneAtS).toBeCloseTo(419.33, 2);
    expect(e.points.every((pt) => !pt.final)).toBe(true);
  });

  it('with film left past T the same plan is held to E 300', () => {
    const r = pickShared({
      ladder: LADDER,
      supply: FLAT(1200),
      estimate: EST(1200),
      hS: 480,
      kS: 180,
      filmLeftS: 100000,
      horizonS: 900,
    });
    expect(r.evaluation.endS).toBe(300);
    expect(r.evaluation.points.at(-1).final).toBe(true);
  });
});

describe('a keep that is local in time', () => {
  it('h 190, K 180, a stretch 10 min ahead after which M is 30: 480p falls and fails, the keep before it is K', () => {
    // Now is 0.5 gamma(480p) for the first 60 s (B 500), then B 4,000 (240p gains 8, 480p 4). The stretch at 600 s
    // is dead for 450 s, so the lowest rung's p falls from D 480 to about 30.
    const estimate = EST(4000);
    const supply = supplyAhead({
      estimate,
      now: EST(500),
      nearTerm: { forS: 60 },
      slump: null,
      stretches: [{ start: 600, end: 1050, need: 0 }],
      horizonS: 1950,
      filmLeftS: 100000,
      kS: 180,
    });
    const r = pickShared({
      ladder: [LADDER[0], LADDER[2]],
      supply,
      estimate,
      hS: 190,
      kS: 180,
      filmLeftS: 100000,
      horizonS: 1950,
    });
    const e = r.evaluations[1];
    expect(e.feasible).toBe(false);
    expect(e.points[0]).toMatchObject({ tS: 8, pS: 182, keepS: 180, ok: true });
    expect(e.points[1]).toMatchObject({ tS: 16, pS: 178, keepS: 180, ok: false });
    expect(e.firstFailS).toBe(16);
    // The lowest path ends near 30 after the stretch, yet M at 16 s was still about 186: the keep is K, not 30.
    expect(r.evaluations[0].mS).toBeGreaterThan(28);
    expect(r.evaluations[0].mS).toBeLessThan(34);
    expect(r.evaluations[0].lossS).toBeGreaterThan(156);
    expect(r.evaluations[0].lossS).toBeLessThan(162);
    expect(r.index).toBe(0);
  });
});

describe('a pair on the smaller depth', () => {
  const R480 = rungOf('480p', 4, 1220, 480);
  const R720 = rungOf('720p', 4, 2840, 256);

  it('caps p, E and candidacy at 256: E 226, and K 240 is no candidate', () => {
    const depth = pairDepth(depthPlan(R480), depthPlan(R720));
    expect(depth.at(0)).toBe(256);
    expect(endReserveS({ depthS: depth.at(0), horizonS: 900, filmLeftS: 100000 })).toBe(226);
    const common = {
      rung: R480,
      lowest: { rung: P240Like(), depth: depthPlan(P240Like()), supply: FLAT(5000) },
      supply: FLAT(5000),
      estimate: EST(5000),
      hS: 100,
      filmLeftS: 100000,
      horizonS: 900,
    };
    expect(evaluateRung({ ...common, depth, kS: 226 }).candidate).toBe(true);
    expect(evaluateRung({ ...common, depth, kS: 240 })).toMatchObject({
      candidate: false,
      feasible: false,
    });
    expect(evaluateRung({ ...common, depth: depthPlan(R480), kS: 240 }).candidate).toBe(true);
  });

  it('p is capped at the pair depth in the simulation', () => {
    const depth = pairDepth(depthPlan(R480), depthPlan(R720));
    const sim = simulate({
      rung: R480,
      depth,
      supply: FLAT(5000),
      hS: 100,
      filmLeftS: 100000,
      horizonS: 600,
    });
    const top = Math.max(...sim.landings.map((l) => l.afterS));
    expect(top).toBeGreaterThan(252);
    expect(top).toBeLessThanOrEqual(260);
    const wide = simulate({
      rung: R480,
      depth: depthPlan(R480),
      supply: FLAT(5000),
      hS: 100,
      filmLeftS: 100000,
      horizonS: 600,
    });
    expect(Math.max(...wide.landings.map((l) => l.afterS))).toBeGreaterThan(470);
  });
});

function P240Like() {
  return rungOf('240p', 4, 300);
}
