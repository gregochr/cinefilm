import { describe, expect, it } from 'vitest';
import {
  BAND,
  capLadder,
  cautiousSupply,
  depthPlan,
  evaluateRung,
  floorUpperIndex,
  fragmentWallS,
  largestShare,
  mixRung,
  pairDepth,
  pickRung,
  pickWithBand,
  pickWithCut,
  reducedKeep,
  trainKeepS,
  trainState,
} from './gear.js';

const rungOf = (id, deltaS, rateKbps, depthS = 480) => ({
  id,
  deltaS,
  rateKbps,
  depthS,
  bankS: null,
});
const flat = (kbps) => [{ fromS: 0, toS: 1e9, waitS: 0, kbps }];
// A ladder on one list and one estimate for every rung.
const ladderOf = (rungs, supply, kbps) =>
  rungs.map((rung) => ({
    rung,
    depth: depthPlan(rung),
    supply,
    estimate: { waitS: 0, kbps },
  }));

// The plan's worked example: 480p at 1,220 kbit/s (D 480), 720p at 2,840 (D 256); h 480, keep 120, T 900; a dead spell
// of 60 s, then 2,000 kbit/s. The pair's r* is 2,093 and f 0.54 on the fluid figures: fragments of 1 s are close to it.
describe('the worked example: the pair (480p, 720p)', () => {
  const COMMON = { hS: 480, kS: 120, filmLeftS: 100000, horizonS: 900 };
  const supply = [
    { fromS: 0, toS: 60, waitS: 0, kbps: 0 },
    { fromS: 60, toS: 1e9, waitS: 0, kbps: 2000 },
  ];
  const ladderAt = (deltaS) =>
    ladderOf(
      [
        rungOf('240p', deltaS, 300),
        rungOf('480p', deltaS, 1220),
        rungOf('720p', deltaS, 2840, 256),
      ],
      supply,
      2000,
    );

  it('r* is 2,093 and f is 0.54, the pair on the smaller depth', () => {
    const picked = pickRung({ ladder: ladderAt(1), ...COMMON });
    expect(picked.index).toBe(1);
    expect(picked.plan.b).toBe(2);
    expect(picked.plan.f).toBeCloseTo(0.54, 2);
    expect(Math.abs(picked.plan.rateKbps - 2093)).toBeLessThan(4);
    expect(picked.plan.evaluation.endS).toBe(226);
  });

  it('with 4 s fragments the discrete plan lands within 1% of the fluid r*', () => {
    const picked = pickRung({ ladder: ladderAt(4), ...COMMON });
    expect(picked.plan.rateKbps).toBeGreaterThan(2093 * 0.99);
    expect(picked.plan.rateKbps).toBeLessThan(2093);
  });

  it('is monotone in f: feasible up to the largest share, infeasible beyond, p at T falling as f rises', () => {
    const ladder = ladderAt(4);
    const f = largestShare({ ladder, a: 1, b: 2, ...COMMON });
    const at = (share) =>
      evaluateRung({
        ...COMMON,
        rung: mixRung(ladder[1].rung, ladder[2].rung, share),
        depth: pairDepth(ladder[1].depth, ladder[2].depth),
        supply,
        estimate: { waitS: 0, kbps: 2000 },
        lowest: ladder[0],
      });
    expect(f).toBeGreaterThan(0.5);
    expect(f).toBeLessThan(0.54);
    for (const share of [0, 0.25, f - 0.01]) expect(at(share).feasible).toBe(true);
    for (const share of [f + 0.01, 0.7, 1]) expect(at(share).feasible).toBe(false);
    const finals = [0.5, 0.6, 0.8, 1].map((share) => at(share).points.at(-1).pS);
    finals.slice(1).forEach((pS, i) => expect(pS).toBeLessThan(finals[i]));
  });
});

// 240p, 360p, 480p at 500, 750 and 1,000 kbit/s of 4 s fragments on a flat 600 kbit/s: 240p gains 1.2 film seconds a
// second, 360p 0.8. h 200 and a 400 s horizon, so 360p's p falls 0.2 a second: 180 at 100 s, 120 at 400 s.
describe('the floor test and the floor pair', () => {
  const rungs = [rungOf('240p', 4, 500), rungOf('360p', 4, 750), rungOf('480p', 4, 1000)];
  const ladder = ladderOf(rungs, flat(600), 600);
  const run = (kS) => ({ hS: 200, kS, filmLeftS: 1e6, horizonS: 400 });
  const floorOf = (kS) =>
    evaluateRung({ ...run(kS), ...ladder[1], lowest: ladder[0], floor: true });

  it('360p keeps K: it fails at K 180 where it would pass at 90, with no end target', () => {
    expect(floorOf(90).feasible).toBe(true);
    expect(floorOf(180).feasible).toBe(false);
    expect(floorOf(180).firstFailS).toBeCloseTo(85, 0);
    // The end target of 300 fails 360p at T on the plain test; the floor test does not ask it, so 360p plays at K 90.
    const picked = pickRung({ ladder, ...run(90) });
    expect(picked.evaluations[1].feasible).toBe(false);
    expect(picked.index).toBe(1);
    expect(picked.plan.f).toBe(0);
  });

  it("240p's least share keeps K: the pair at the largest 360p share holds 180, a sliver more fails", () => {
    const picked = pickRung({ ladder, ...run(180) });
    expect(picked.index).toBe(0);
    expect(picked.plan.b).toBe(1);
    expect(picked.plan.f).toBeCloseTo(0.5, 1);
    const pairAt = (share, kS) =>
      evaluateRung({
        ...run(kS),
        rung: mixRung(rungs[0], rungs[1], share),
        depth: pairDepth(ladder[0].depth, ladder[1].depth),
        supply: flat(600),
        estimate: { waitS: 0, kbps: 600 },
        lowest: ladder[0],
        floor: true,
      }).feasible;
    expect(pairAt(picked.plan.f - 0.01, 180)).toBe(true);
    expect(pairAt(picked.plan.f + 0.01, 180)).toBe(false);
    // At K 90 a 0.9 share would do: it is K that makes 240p's share what it is.
    expect(pairAt(0.9, 90)).toBe(true);
    expect(pairAt(0.9, 180)).toBe(false);
  });

  it('a link that barely holds 240p leaves 360p a sliver of share, and is not yet a stall', () => {
    const slow = ladderOf(rungs, flat(480), 480);
    const picked = pickRung({ ladder: slow, hS: 200, kS: 190, filmLeftS: 1e6, horizonS: 400 });
    expect(picked.stall).toBe(false);
    expect(picked.index).toBe(0);
    expect(picked.plan.b).toBe(1);
    expect(picked.plan.f).toBeGreaterThan(0);
    expect(picked.plan.f).toBeLessThan(0.05);
  });

  it('a stall is the lowest rung and a lone rung is itself', () => {
    const dead = ladderOf(rungs, flat(0), 0);
    const picked = pickRung({ ladder: dead, hS: 100, kS: 90, filmLeftS: 1e6, horizonS: 400 });
    expect(picked).toMatchObject({ index: 0, stall: true });
    const lone = pickRung({ ladder: ladder.slice(0, 1), ...run(90) });
    expect(lone.plan).toMatchObject({ a: 0, b: null, f: 0 });
  });
});

// 240p to 720p at 500, 750, 1,000 and 1,500 kbit/s on a flat link of B kbit/s, h 300, K 90, 900 s: the pair (480p, 720p)
// is feasible up to a mixed rate of about B.
describe('the band', () => {
  const rungs = [
    rungOf('240p', 4, 500),
    rungOf('360p', 4, 750),
    rungOf('480p', 4, 1000),
    rungOf('720p', 4, 1500),
  ];
  const common = { hS: 300, kS: 90, filmLeftS: 1e6, horizonS: 900 };
  const at = (kbps, current) =>
    pickWithBand({ ladder: ladderOf(rungs, flat(kbps), kbps), current, ...common });
  const CURRENT = { a: 1, b: 2 };

  it('r* at 1.04 r(b) stays on the pair below it, at 1.06 r(b) moves up', () => {
    expect(BAND).toBe(1.05);
    const found = pickRung({ ladder: ladderOf(rungs, flat(1040), 1040), ...common });
    expect(found.plan.rateKbps / 1000).toBeCloseTo(1.04, 2);
    const stays = at(1040, CURRENT);
    expect(stays.plan).toMatchObject({ a: 1, b: 2, f: 1 });
    expect(stays.index).toBe(1);
    const up = at(1060, CURRENT);
    expect(up.plan.rateKbps / 1000).toBeCloseTo(1.06, 2);
    expect(up.plan).toMatchObject({ a: 2, b: 3 });
    expect(up.index).toBe(2);
  });

  it('moves down the moment a alone is infeasible, with no band', () => {
    const down = at(800, { a: 2, b: 3 });
    expect(down.evaluations[2].feasible).toBe(false);
    expect(down.plan.a).toBe(1);
    expect(down.plan.rateKbps).toBeLessThan(1000);
    // The same pair on a link that still carries a alone stays where it is.
    expect(at(1100, { a: 2, b: 3 }).plan).toMatchObject({ a: 2, b: 3 });
  });

  it('has no band with no current plan, on the top rung or on the floor pair', () => {
    const found = pickRung({ ladder: ladderOf(rungs, flat(1060), 1060), ...common });
    expect(at(1060, null).plan).toEqual(found.plan);
    expect(at(1060, { a: 3, b: null }).plan).toEqual(found.plan);
    expect(at(1060, { a: 0, b: 1 }).plan).toEqual(found.plan);
  });
});

describe('the train cap', () => {
  const stretches = [{ start: 600, end: 700, need: 120 }];

  it('a stretch list caps for the playback, even after it is gone', () => {
    const seen = trainState(undefined, { stretches, onTrain: false });
    expect(seen.capped).toBe(true);
    expect(trainState(seen, { stretches: [], onTrain: false }).capped).toBe(true);
  });

  it('the place answer caps only while it stands', () => {
    const on = trainState(undefined, { stretches: [], onTrain: true });
    expect(on.capped).toBe(true);
    expect(trainState(on, { stretches: [], onTrain: false }).capped).toBe(false);
    expect(trainState(undefined, { stretches: [], onTrain: false }).capped).toBe(false);
  });

  it('keeps the rungs at or below champagneBase, so 720p is not played on the train', () => {
    const rungs = [
      rungOf('240p', 4, 500),
      rungOf('360p', 4, 750),
      rungOf('480p', 4, 1000),
      rungOf('720p', 4, 1500),
    ];
    const ladder = ladderOf(rungs, flat(5000), 5000);
    const common = { hS: 300, kS: 90, filmLeftS: 1e6, horizonS: 900 };
    expect(pickRung({ ladder, ...common }).index).toBe(3);
    const capped = capLadder(ladder, 2);
    expect(capped).toHaveLength(3);
    expect(pickRung({ ladder: capped, ...common })).toMatchObject({
      index: 2,
      plan: { a: 2, b: null, f: 0 },
    });
  });

  it('starts K at 180 and never lets it fall below on the train', () => {
    expect(trainKeepS(90, true)).toBe(180);
    expect(trainKeepS(240, true)).toBe(240);
    expect(trainKeepS(90, false)).toBe(90);
  });
});

describe('the depth cut', () => {
  it("K' is max(90, min(K, D - 60)) and E' is D - 30, usable when E' reaches K'", () => {
    expect(reducedKeep({ kS: 180, depthS: 200 })).toEqual({ kS: 140, endS: 170, usable: true });
    expect(reducedKeep({ kS: 240, depthS: 400 })).toEqual({ kS: 240, endS: 370, usable: true });
  });

  it("K' is never under 90", () => {
    expect(reducedKeep({ kS: 60, depthS: 300 }).kS).toBe(90);
    expect(reducedKeep({ kS: 180, depthS: 100 }).kS).toBe(90);
    expect(reducedKeep({ kS: 180, depthS: 100 }).usable).toBe(false);
  });

  const rungs = (depthS) => [
    rungOf('240p', 4, 500, depthS),
    rungOf('360p', 4, 750, depthS),
    rungOf('480p', 4, 1000, depthS),
  ];
  const common = { hS: 170, kS: 180, filmLeftS: 1e6, horizonS: 900 };

  it("with no candidate left the highest rung keeping K' and reaching E' plays", () => {
    const ladder = ladderOf(rungs(200), flat(2000), 2000);
    const plain = pickWithCut({ ladder, ...common });
    expect(plain.evaluations.some((e) => e.candidate)).toBe(false);
    expect(plain.index).toBe(0);
    const cut = pickWithCut({ ladder, depthCut: true, ...common });
    expect(cut.index).toBe(2);
    expect(cut.safetyNet).toBeUndefined();
    expect(plain.evaluations[2].feasible).toBe(false);
    expect(cut.evaluation.feasible).toBe(true);
    expect(cut.plan).toMatchObject({ a: 2, b: null, f: 0, rateKbps: 1000 });
    expect(cut.plan.evaluation).toBe(cut.evaluation);
    const slow = ladderOf(rungs(200), flat(800), 800);
    expect(pickWithCut({ ladder: slow, depthCut: true, ...common }).index).toBe(1);
  });

  it("E' stops at the film's end: Φ - T under D - 30 is all it needs", () => {
    // 480p gains 0.944: p falls from 200 to about 150 by T. E' of D - 30 = 170 would fail it; with 50 s of film past
    // T the end needs only 50, and K' 140 is held until the keep shrinks with the film left.
    const ladder = ladderOf(rungs(200), flat(944), 944);
    const near = { hS: 200, kS: 180, filmLeftS: 950, horizonS: 900 };
    const cut = pickWithCut({ ladder, depthCut: true, ...near });
    expect(cut.index).toBe(2);
    expect(cut.evaluation.endS).toBe(50);
    const far = pickWithCut({ ladder, depthCut: true, ...near, filmLeftS: 1e6 });
    expect(far.index).toBeLessThan(2);
  });

  it("goes to the safety net when E' is under K'", () => {
    const ladder = ladderOf(rungs(100), flat(2000), 2000);
    expect(pickWithCut({ ladder, depthCut: true, ...common })).toMatchObject({ safetyNet: true });
  });

  it('is the plain search while a candidate remains or the depth is not cut', () => {
    const deep = ladderOf(rungs(480), flat(2000), 2000);
    const plain = pickRung({ ladder: deep, ...common });
    expect(pickWithCut({ ladder: deep, depthCut: true, ...common }).plan).toEqual(plain.plan);
  });
});

// Flat 600 kbit/s: 240p gains 1.2, 360p 0.8, 480p 0.6. h 300, K 90, T 400: 360p ends at 220, under the end target of
// 300 but well over its keep of 90.
describe('the floor test passing', () => {
  const rungs = [rungOf('240p', 4, 500), rungOf('360p', 4, 750), rungOf('480p', 4, 1000)];
  const ladder = ladderOf(rungs, flat(600), 600);
  const common = { hS: 300, kS: 90, filmLeftS: 1e6, horizonS: 400 };

  it("plays 360p with the floor test's own evaluation, marked", () => {
    const picked = pickRung({ ladder, ...common });
    expect(picked.index).toBe(1);
    expect(picked.evaluations[1].feasible).toBe(false);
    expect(picked.evaluation.feasible).toBe(true);
    expect(picked.plan.evaluation).toBe(picked.evaluation);
    expect(picked.floorTest).toBe(true);
    expect(picked.plan.floorTest).toBe(true);
  });

  it('plays 360p alone, with no share of the rung above it', () => {
    // 480p has a depth of 200: a pair with it ends at E 170 where 360p alone, on 480, needs 300. At 700 kbit/s the
    // pair (360p, 480p) would hold a share of about 0.1 on the plain test, but 360p alone has failed it.
    const shallow = [rungOf('240p', 4, 500), rungOf('360p', 4, 750), rungOf('480p', 4, 1000, 200)];
    const picked = pickRung({ ladder: ladderOf(shallow, flat(700), 700), ...common });
    expect(picked.index).toBe(1);
    expect(picked.evaluations[1].feasible).toBe(false);
    expect(picked.evaluations[2].feasible).toBe(false);
    expect(picked.plan).toMatchObject({ a: 1, b: 2, f: 0, floorTest: true });
    expect(picked.plan.rateKbps).toBe(750);
  });

  it('the band has no floor: a current plan on the floor pair moves to 360p', () => {
    const picked = pickWithBand({ ladder, current: { a: 0, b: 1 }, ...common });
    expect(picked.index).toBe(1);
    expect(picked.plan.f).toBe(0);
  });
});

describe('the floor rungs by id', () => {
  const link = (rungs, kbps = 600) => ladderOf(rungs, flat(kbps), kbps);
  const common = { hS: 300, kS: 90, filmLeftS: 1e6, horizonS: 400 };

  it('360p by its id, else the lowest rung above the floor ids', () => {
    const [r240, r352, r360, r480] = [
      rungOf('240p', 4, 500),
      rungOf('352p', 4, 600),
      rungOf('360p', 4, 750),
      rungOf('480p', 4, 1000),
    ];
    expect(floorUpperIndex(link([r240, r360, r480]))).toBe(1);
    expect(floorUpperIndex(link([r352, r360, r480]))).toBe(1);
    expect(floorUpperIndex(link([r240, r352, r360, r480]))).toBe(2);
    expect(floorUpperIndex(link([r240, r480]))).toBe(1);
    expect(floorUpperIndex(link([r240, r352, r480]))).toBe(2);
    expect(floorUpperIndex(link([r240, rungOf('288p', 4, 550), r360, r480]))).toBe(2);
  });

  it('the band guard is the floor test rung too: 352p under 360p has no band', () => {
    const ladder = link([
      rungOf('240p', 4, 500),
      rungOf('352p', 4, 600),
      rungOf('360p', 4, 750),
      rungOf('480p', 4, 1000),
    ]);
    const picked = pickWithBand({ ladder, current: { a: 1, b: 2 }, ...common });
    expect(picked.index).toBe(2);
    expect(picked.plan.f).toBe(0);
  });

  it('a [240p, 480p] ladder: the floor test is on 480p', () => {
    const picked = pickRung({
      ladder: link([rungOf('240p', 4, 500), rungOf('480p', 4, 1000)], 900),
      ...common,
    });
    expect(picked.index).toBe(1);
    expect(picked.evaluations[1].feasible).toBe(false);
    expect(picked).toMatchObject({ floorTest: true });
  });

  it('a [352p, 360p, 480p] ladder: the floor test is on 360p', () => {
    const picked = pickRung({
      ladder: link([rungOf('352p', 4, 600), rungOf('360p', 4, 750), rungOf('480p', 4, 1000)]),
      ...common,
    });
    expect(picked.index).toBe(1);
    expect(picked.floorTest).toBe(true);
  });

  it('a [240p, 352p, 360p, 480p] ladder: the floor test is on 360p, not the rung at position 1', () => {
    const picked = pickRung({
      ladder: link([
        rungOf('240p', 4, 500),
        rungOf('352p', 4, 600),
        rungOf('360p', 4, 750),
        rungOf('480p', 4, 1000),
      ]),
      ...common,
    });
    expect(picked.index).toBe(2);
    expect(picked.floorTest).toBe(true);
  });
});

describe('a pair on the cautious merge of both lists', () => {
  const lo = rungOf('480p', 4, 1000);
  const hi = rungOf('720p', 4, 1500);
  const mix = mixRung(lo, hi, 0.5);

  it('takes, over each segment of the union of cut points, the link with the lower gain', () => {
    const a = [
      { fromS: 0, toS: 100, waitS: 8, kbps: 20000 },
      { fromS: 100, toS: 1e9, waitS: 0, kbps: 2000 },
    ];
    const b = [
      { fromS: 0, toS: 60, waitS: 0, kbps: 2000 },
      { fromS: 60, toS: 200, waitS: 0, kbps: 0 },
      { fromS: 200, toS: 1e9, waitS: 0, kbps: 2000 },
    ];
    expect(cautiousSupply(a, b, mix)).toEqual([
      { fromS: 0, toS: 60, waitS: 8, kbps: 20000 },
      { fromS: 60, toS: 200, waitS: 0, kbps: 0 },
      { fromS: 200, toS: 1e9, waitS: 0, kbps: 2000 },
    ]);
  });

  it('stands the last link of the shorter list past its end, and merges equal neighbours', () => {
    const a = [{ fromS: 0, toS: 50, waitS: 0, kbps: 900 }];
    const b = [
      { fromS: 0, toS: 30, waitS: 0, kbps: 5000 },
      { fromS: 30, toS: 90, waitS: 0, kbps: 5000 },
    ];
    expect(cautiousSupply(a, b, mix)).toEqual([{ fromS: 0, toS: 90, waitS: 0, kbps: 900 }]);
    expect(cautiousSupply([], [], mix)).toEqual([]);
  });

  it('holds the pair to the worse of both lists, where neither list alone does', () => {
    const rungs = [rungOf('240p', 4, 500), lo, hi];
    const dead = (fromS, toS) => [
      { fromS: 0, toS: fromS, waitS: 0, kbps: 4000 },
      { fromS, toS, waitS: 0, kbps: 0 },
      { fromS: toS, toS: 1e9, waitS: 0, kbps: 4000 },
    ];
    const listA = dead(10, 140);
    const listB = dead(160, 290);
    const entry = (rung, supply) => ({
      rung,
      depth: depthPlan(rung),
      supply,
      estimate: { waitS: 0, kbps: 4000 },
    });
    const ladderWith = (supplyLo, supplyHi) => [
      entry(rungs[0], flat(4000)),
      entry(lo, supplyLo),
      entry(hi, supplyHi),
    ];
    const share = (ladder) =>
      largestShare({ ladder, a: 1, b: 2, hS: 300, kS: 90, filmLeftS: 1e6, horizonS: 600 });
    const merged = share(ladderWith(listA, listB));
    expect(merged).toBeLessThan(share(ladderWith(listA, listA)));
    expect(merged).toBeLessThan(share(ladderWith(listB, listB)));
  });

  it("w is the larger of the two rungs' fragment times, each on its own estimate", () => {
    const rungs = [rungOf('240p', 4, 500), rungOf('480p', 4, 1000), rungOf('720p', 4, 1500)];
    const entries = rungs.map((rung) => ({
      rung,
      depth: depthPlan(rung),
      supply: flat(1200),
      estimate: { waitS: 0, kbps: 1200 },
    }));
    const common = { hS: 250, kS: 250, filmLeftS: 1e6, horizonS: 400 };
    const picked = pickRung({ ladder: entries, ...common });
    expect(picked.plan.b).toBe(2);
    expect(picked.plan.f).toBeGreaterThan(0);
    const { evaluation } = picked.plan;
    expect(evaluation.wS).toBe(fragmentWallS(entries[2].estimate, rungs[2]));
    expect(evaluation.wS).toBeGreaterThan(fragmentWallS(entries[1].estimate, rungs[1]));
    // The keep binds at M less that fragment time: K 250 is over it.
    expect(evaluation.points[0].keepS).toBeCloseTo(evaluation.mS - evaluation.wS, 5);
  });

  it("w is the lower rung's when that is the larger, on its own estimate and rung", () => {
    const rungs = [rungOf('240p', 4, 500), rungOf('480p', 4, 1000), rungOf('720p', 4, 1500)];
    const estimates = [
      { waitS: 0, kbps: 1200 },
      { waitS: 6, kbps: 1200 },
      { waitS: 0, kbps: 1200 },
    ];
    const entries = rungs.map((rung, i) => ({
      rung,
      depth: depthPlan(rung),
      supply: flat(1200),
      estimate: estimates[i],
    }));
    const picked = pickRung({
      ladder: entries,
      hS: 250,
      kS: 250,
      filmLeftS: 1e6,
      horizonS: 400,
    });
    expect(picked.plan.b).toBe(2);
    expect(picked.plan.f).toBeGreaterThan(0);
    const wLo = fragmentWallS(estimates[1], rungs[1]);
    expect(wLo).toBeGreaterThan(fragmentWallS(estimates[2], rungs[2]));
    expect(picked.plan.evaluation.wS).toBe(wLo);
  });

  describe('the merge reads each link at the pair mixed rung', () => {
    // δ 4: X (W 2, B 4,000) and Y (W 0, B 2,000) cross at 2,000 kbit/s; X2 (W 2.4, B 2,000) and Y2 (W 0, B 1,000) at
    // 1,200. The lower gain is X below 2,000 and Y above; X2 below 1,200 and Y2 above.
    const X = { waitS: 2, kbps: 4000 };
    const Y = { waitS: 0, kbps: 2000 };
    const X2 = { waitS: 2.4, kbps: 2000 };
    const Y2 = { waitS: 0, kbps: 1000 };
    const seg = (fromS, toS, link) => ({ fromS, toS, ...link });
    const listLo = [seg(0, 50, X), seg(50, 100, X2)];
    const listHi = [seg(0, 50, Y), seg(50, 100, Y2)];
    const rLo = rungOf('480p', 4, 1000);
    const rHi = rungOf('720p', 4, 3000);

    it('at a quarter of the film at 3,000 (1,500 kbit/s) takes X then Y2, not what either rung alone would', () => {
      const mixed = mixRung(rLo, rHi, 0.25);
      expect(mixed.rateKbps).toBe(1500);
      expect(cautiousSupply(listLo, listHi, mixed)).toEqual([seg(0, 50, X), seg(50, 100, Y2)]);
      expect(cautiousSupply(listLo, listHi, rHi)).toEqual([seg(0, 50, Y), seg(50, 100, Y2)]);
      expect(cautiousSupply(listLo, listHi, rLo)).toEqual([seg(0, 50, X), seg(50, 100, X2)]);
    });

    it("the pair's evaluation is on the merge at its own mixed rung", () => {
      const rungs = [rungOf('240p', 4, 500), rLo, rHi];
      const entries = [
        { rung: rungs[0], supply: flat(4000) },
        { rung: rLo, supply: listLo },
        { rung: rHi, supply: listHi },
      ].map((e) => ({ ...e, depth: depthPlan(e.rung), estimate: { waitS: 0, kbps: 4000 } }));
      const common = { hS: 300, kS: 90, filmLeftS: 1e6, horizonS: 100 };
      const picked = pickRung({ ladder: entries, ...common });
      expect(picked.plan.b).toBe(2);
      const f = picked.plan.f;
      expect(f).toBeGreaterThan(0);
      expect(f).toBeLessThan(1);
      const mixed = mixRung(rLo, rHi, f);
      const direct = evaluateRung({
        ...common,
        rung: mixed,
        depth: pairDepth(entries[1].depth, entries[2].depth),
        supply: cautiousSupply(listLo, listHi, mixed),
        estimate: entries[2].estimate,
        lowest: entries[0],
        wOverrideS: picked.plan.evaluation.wS,
      });
      expect(picked.plan.evaluation.points).toEqual(direct.points);
      expect(picked.plan.evaluation.fetchedS).toBe(direct.fetchedS);
    });
  });
});

describe('the floor pair on its lower rung alone', () => {
  it('is not marked as a floor test when no share of 360p holds the keep', () => {
    // 360p has depth 100: under K 90 it is no candidate, alone or in a pair, so the floor test and every share fail.
    const rungs = [rungOf('240p', 4, 500), rungOf('360p', 4, 750, 100), rungOf('480p', 4, 1000)];
    const picked = pickRung({
      ladder: ladderOf(rungs, flat(600), 600),
      hS: 300,
      kS: 90,
      filmLeftS: 1e6,
      horizonS: 400,
    });
    expect(picked.stall).toBe(false);
    expect(picked.index).toBe(0);
    expect(picked.plan).toMatchObject({ a: 0, b: 1, f: 0 });
    expect(picked.floorTest).toBeUndefined();
    expect(picked.plan.floorTest).toBeUndefined();
    expect(picked.evaluation).toBe(picked.evaluations[0]);
    expect(picked.plan.evaluation).toBe(picked.evaluations[0]);
  });
});

describe('the floor chain on a ladder with 352p under 360p', () => {
  const rung = (id, rateKbps, depthS = 480) => rungOf(id, 4, rateKbps, depthS);
  const common = { hS: 200, kS: 180, filmLeftS: 1e6, horizonS: 400 };
  const pick = (rungs, kbps) => pickRung({ ladder: ladderOf(rungs, flat(kbps), kbps), ...common });

  it("the 240p/352p mix when nothing above holds: Codex's case, 510 kbit/s", () => {
    const picked = pick(
      [rung('240p', 500), rung('352p', 600), rung('360p', 750), rung('480p', 1000)],
      510,
    );
    expect(picked.stall).toBe(false);
    expect(picked.index).toBe(0);
    expect(picked.floorTest).toBe(true);
    expect(picked.evaluation.feasible).toBe(true);
    expect(picked.plan).toMatchObject({ a: 0, b: 1, floorTest: true });
    // Fluid: p(400) = 200 + 400 (gamma - 1) >= 180 keeps wall time per film second under 1.0526: share of 352p
    // (1.176 against 240p's 0.98) at most 0.37; the test point just before a landing costs about one 4 s fragment more.
    expect(picked.plan.f).toBeGreaterThan(0.3);
    expect(picked.plan.f).toBeLessThan(0.37);
    expect(picked.plan.f).toBeCloseTo(0.3147, 3);
  });

  it('352p alone when it holds and 360p does not, whatever share 360p is given', () => {
    const picked = pick(
      [rung('240p', 500), rung('352p', 600), rung('360p', 750, 100), rung('480p', 1000)],
      600,
    );
    expect(picked.index).toBe(1);
    expect(picked.plan).toMatchObject({ a: 1, b: 2, f: 0, floorTest: true });
    expect(picked.evaluation.feasible).toBe(true);
    expect(picked.evaluation).toBe(picked.plan.evaluation);
  });

  it('240p alone when no share of 352p or 360p holds, and not a stall', () => {
    const picked = pick(
      [rung('240p', 500), rung('352p', 600, 100), rung('360p', 750, 100), rung('480p', 1000)],
      510,
    );
    expect(picked.stall).toBe(false);
    expect(picked.index).toBe(0);
    expect(picked.plan).toMatchObject({ a: 0, f: 0 });
    expect(picked.floorTest).toBeUndefined();
    expect(picked.evaluation).toBe(picked.evaluations[0]);
  });
});

// Below, at and above each threshold of the search.
describe('the thresholds', () => {
  it.each([
    [1049, false],
    [1050, false],
    [1051, true],
  ])('the band: a plan of %i kbit/s over r(b) 1,000 moves up: %s', (rateKbps, moves) => {
    const rungs = [
      rungOf('240p', 4, 500),
      rungOf('360p', 4, 750),
      rungOf('480p', 4, 1000),
      rungOf('720p', 4, rateKbps),
    ];
    const picked = pickWithBand({
      ladder: ladderOf(rungs, flat(5000), 5000),
      current: { a: 1, b: 2 },
      hS: 300,
      kS: 90,
      filmLeftS: 1e6,
      horizonS: 900,
    });
    expect(picked.plan.a).toBe(moves ? 3 : 1);
    expect(picked.index).toBe(moves ? 3 : 1);
  });

  it.each([
    [149, 90],
    [150, 90],
    [151, 91],
  ])("K' with D %i is max(90, min(300, D - 60)): %i", (depthS, keepS) => {
    expect(reducedKeep({ kS: 300, depthS }).kS).toBe(keepS);
  });

  it.each([
    [119, false],
    [120, true],
    [121, true],
  ])("E' = D - 30 reaches K' 90 at D %i: %s", (depthS, usable) => {
    expect(reducedKeep({ kS: 90, depthS }).usable).toBe(usable);
  });

  it.each([
    [209, true],
    [210, false],
  ])('the cut applies only with no candidate: D %i, K 180: cut %s', (depthS, cut) => {
    const rungs = [
      rungOf('240p', 4, 500, depthS),
      rungOf('360p', 4, 750, depthS),
      rungOf('480p', 4, 1000, depthS),
    ];
    const ladder = ladderOf(rungs, flat(2000), 2000);
    const common = { hS: 170, kS: 180, filmLeftS: 1e6, horizonS: 900 };
    const plain = pickRung({ ladder, ...common });
    expect(plain.evaluations.every((e) => !e.candidate)).toBe(cut);
    const picked = pickWithCut({ ladder, depthCut: true, ...common });
    if (cut) expect(picked.index).toBe(2);
    else expect(picked).toEqual(plain);
  });

  it('the cut applies only with no candidate at all: one deep rung is enough to stay on the plain search', () => {
    const rungs = [
      rungOf('240p', 4, 500, 480),
      rungOf('360p', 4, 750, 200),
      rungOf('480p', 4, 1000, 200),
    ];
    const ladder = ladderOf(rungs, flat(2000), 2000);
    const common = { hS: 170, kS: 180, filmLeftS: 1e6, horizonS: 900 };
    const plain = pickRung({ ladder, ...common });
    expect(plain.evaluations.map((e) => e.candidate)).toEqual([true, false, false]);
    expect(pickWithCut({ ladder, depthCut: true, ...common })).toEqual(plain);
  });

  it.each([
    [179, 180],
    [180, 180],
    [181, 181],
  ])('the train keep for K %i is %i', (kS, expected) => {
    expect(trainKeepS(kS, true)).toBe(expected);
  });

  it('the ladder is cut after the champagne rung, first and last included', () => {
    const ladder = ladderOf(
      [rungOf('240p', 4, 500), rungOf('360p', 4, 750), rungOf('480p', 4, 1000)],
      flat(1000),
      1000,
    );
    expect(capLadder(ladder, 0)).toHaveLength(1);
    expect(capLadder(ladder, 2)).toHaveLength(3);
  });

  it('a 360p in the lowest position is no floor test rung above a floor', () => {
    const ladder = ladderOf([rungOf('360p', 4, 750), rungOf('480p', 4, 1000)], flat(1000), 1000);
    expect(floorUpperIndex(ladder)).toBe(1);
  });

  it('the floor test rung itself is a plain candidate: feasible, it takes a share of the rung above', () => {
    const rungs = [rungOf('240p', 4, 500), rungOf('360p', 4, 750), rungOf('480p', 4, 1000)];
    const picked = pickRung({
      ladder: ladderOf(rungs, flat(800), 800),
      hS: 300,
      kS: 90,
      filmLeftS: 1e6,
      horizonS: 400,
    });
    expect(picked.evaluations[1].feasible).toBe(true);
    expect(picked.index).toBe(1);
    expect(picked.plan.f).toBeGreaterThan(0);
    expect(picked.floorTest).toBeUndefined();
  });

  it('a tie in gain takes the lower rung list link', () => {
    // δ 4 at 1,000 kbit/s: W 0 on 2,000 and W 1 on 4,000 both take 2 s a fragment.
    const first = { fromS: 0, toS: 10, waitS: 0, kbps: 2000 };
    const second = { fromS: 0, toS: 10, waitS: 1, kbps: 4000 };
    const rung = rungOf('480p', 4, 1000);
    expect(cautiousSupply([first], [second], rung)).toEqual([first]);
  });

  describe('the floor test keep', () => {
    const rungs = [rungOf('240p', 4, 500), rungOf('360p', 4, 750), rungOf('480p', 4, 1000)];
    const ladder = ladderOf(rungs, flat(600), 600);
    const floorOf = (kS) =>
      evaluateRung({
        hS: 200,
        kS,
        filmLeftS: 1e6,
        horizonS: 400,
        ...ladder[1],
        lowest: ladder[0],
        floor: true,
      });
    const lowP = Math.min(...floorOf(90).points.map((pt) => pt.pS));

    it('passes with the keep just under its lowest p, and at it, fails just over', () => {
      expect(floorOf(lowP - 0.01).feasible).toBe(true);
      expect(floorOf(lowP).feasible).toBe(true);
      expect(floorOf(lowP + 0.01).feasible).toBe(false);
    });
  });
});

describe('a stall in 240p is not a stall in the ladder', () => {
  // 240p (2 s fragments) pays a 2 s first byte every 2 s on 1,500 kbit/s and stalls; 360p and 480p (6 s fragments) do not.
  const rungs = [rungOf('240p', 2, 500), rungOf('360p', 6, 750), rungOf('480p', 6, 1000)];
  const link = { waitS: 2, kbps: 1500 };
  const supply = [{ fromS: 0, toS: 1e9, ...link }];
  const common = { hS: 100, kS: 90, filmLeftS: 1e6, horizonS: 2000 };

  it('plays the highest feasible rung and still reports the lowest rung stalling', () => {
    const ladder = rungs.map((rung) => ({
      rung,
      depth: depthPlan(rung),
      supply,
      estimate: link,
    }));
    const picked = pickRung({ ladder, ...common });
    expect(picked.stall).toBe(true);
    expect(picked.evaluations[0].stall).toBe(true);
    expect(picked.index).toBe(1);
    expect(picked.plan).toMatchObject({ a: 1, b: 2 });
    // 360p takes 5/6 s of wall time a film second and 480p 1.0: p must end at E 300 from h 100 over 2,000 s, so the
    // wall time per film second is at most 1/1.1: a 480p share of at most 0.4545, a fragment less.
    expect(picked.plan.f).toBeCloseTo(0.4496, 3);
    expect(picked.evaluations[1].feasible).toBe(true);
    expect(picked.evaluations[2].feasible).toBe(false);
  });

  it('is the lowest rung alone when every rung stalls', () => {
    const dead = ladderOf(rungs, flat(0), 0);
    const picked = pickRung({ ladder: dead, ...common });
    expect(picked.stall).toBe(true);
    expect(picked.evaluations.every((e) => !e.feasible)).toBe(true);
    expect(picked.index).toBe(0);
    expect(picked.plan).toMatchObject({ a: 0, f: 0 });
  });
});
