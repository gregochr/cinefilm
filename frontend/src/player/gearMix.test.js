import { describe, expect, it } from 'vitest';
import { depthPlan, evaluateRung } from './gear.js';
import {
  A_ONLY_BELOW_F,
  MIN_RUN_S,
  aRunS,
  evaluateMix,
  fragmentLanded,
  initialMix,
  mixFeasibility,
  nextRung,
} from './gearMix.js';

// Rungs as in gear.test.js: 4 s fragments, rates in the ratio 500 : 750 : 1,000, so at W = 0 and B kbit/s the film
// gain is B / r.
const rungOf = (id, rateKbps, deltaS = 4) => ({ id, deltaS, rateKbps, depthS: 480, bankS: null });
const P240 = rungOf('240p', 500);
const P360 = rungOf('360p', 750);
const P480 = rungOf('480p', 1000);
const P720 = rungOf('720p', 2000);
const pairOf = (a, b, floor = false) => ({ a, b, floor });
const PAIR_480 = pairOf(P360, P480);
const FLOOR = pairOf(P240, P360, true);
const YES = () => true;

const entryOf = (rung, supply, estimate = { waitS: 0, kbps: supply[0].kbps }) => ({
  rung,
  depth: depthPlan(rung),
  supply,
  estimate,
});
const FLAT = (kbps) => [{ fromS: 0, toS: 1e9, waitS: 0, kbps }];

// Plays the mix fragment by fragment on a fluid link: each fragment of a rung with film gain γ takes δ / γ of wall time,
// so the film in hand moves by δ − δ / γ. Returns the choices and the film in hand after each fragment.
function drive({ pair, f, fragments, gammaOf, feasible = YES, hS = 0, floorAt = Infinity }) {
  let state = initialMix();
  let h = hS;
  const trace = [];
  for (let i = 0; i < fragments; i++) {
    const out = nextRung({ state, pair, f, floorPassed: i >= floorAt, feasible });
    const { deltaS } = out.rung;
    h += deltaS - deltaS / gammaOf(out.rung);
    state = fragmentLanded(out.state, deltaS);
    trace.push({ which: out.which, rung: out.rung, h, state });
  }
  return trace;
}

const runLengths = (trace, which) => {
  const lengths = [];
  let n = 0;
  for (const step of trace) {
    if (step.which === which) n++;
    else if (n) {
      lengths.push(n);
      n = 0;
    }
  }
  return lengths;
};

describe('the a-run and the share', () => {
  it('an a-run lasts MIN_RUN_S x (1 - f) / f', () => {
    expect(aRunS(0.5)).toBe(240);
    expect(aRunS(0.8)).toBeCloseTo(60, 9);
    expect(aRunS(0.1)).toBeCloseTo(2160, 9);
  });

  it.each([0.1, 0.42, 0.8])('the realised share of b is within 5%% of f = %s', (f) => {
    const trace = drive({ pair: PAIR_480, f, fragments: 6000, gammaOf: () => 1 });
    const bFilm = trace.filter((s) => s.which === 'b').length * 4;
    expect(Math.abs(bFilm / (6000 * 4) - f) / f).toBeLessThan(0.05);
  });

  it('plays an a-run of the exact length, and ends it one fragment before when that is nearer', () => {
    // f = 0.42: 331.43 s is 82.9 fragments, so 83. Every b-run is 60 fragments.
    const whole = drive({ pair: PAIR_480, f: 0.42, fragments: 700, gammaOf: () => 1 });
    expect(runLengths(whole, 'a').slice(0, 3)).toEqual([83, 83, 83]);
    // f = 0.4975 gives 242.5 s of a, 60.6 fragments: 61 (nearest), not 60 and not 62.
    const nearest = drive({
      pair: PAIR_480,
      f: 240 / (240 + 242.5),
      fragments: 700,
      gammaOf: () => 1,
    });
    expect(runLengths(nearest, 'a')[0]).toBe(61);
    // f = 0.4987: 241.2 s is 60.3 fragments, so the b-run starts one fragment before the 61st: 60.
    const before = drive({
      pair: PAIR_480,
      f: 240 / (240 + 241.2),
      fragments: 700,
      gammaOf: () => 1,
    });
    expect(runLengths(before, 'a')[0]).toBe(60);
  });

  it('a held answer counts nothing: asking again without a landing gives the same rung and state', () => {
    const state = fragmentLanded(initialMix(), 0);
    const first = nextRung({ state, pair: PAIR_480, f: 0.5, feasible: YES });
    const again = nextRung({ state: first.state, pair: PAIR_480, f: 0.5, feasible: YES });
    expect(again.which).toBe('b');
    expect(again.state).toEqual(first.state);
    expect(first.state.runS).toBe(0);
  });

  it('under f = 0.05 plays a alone, and at f = 1 plays b alone', () => {
    expect(A_ONLY_BELOW_F).toBe(0.05);
    const low = drive({ pair: PAIR_480, f: 0.049, fragments: 300, gammaOf: () => 1 });
    expect(low.every((s) => s.which === 'a')).toBe(true);
    const edge = drive({ pair: PAIR_480, f: 0.05, fragments: 3000, gammaOf: () => 1 });
    expect(edge.some((s) => s.which === 'b')).toBe(true);
    const all = drive({ pair: PAIR_480, f: 1, fragments: 300, gammaOf: () => 1 });
    expect(all.every((s) => s.which === 'b')).toBe(true);
  });
});

describe('the b-run', () => {
  it('is exactly MIN_RUN_S of film: 60 fragments of 4 s', () => {
    const trace = drive({ pair: PAIR_480, f: 0.5, fragments: 500, gammaOf: () => 1 });
    expect(MIN_RUN_S).toBe(240);
    expect(runLengths(trace, 'b')).toEqual([60, 60, 60, 60]);
    expect(runLengths(trace, 'b')[0] * 4).toBe(MIN_RUN_S);
  });

  it('is exactly MIN_RUN_S in film, not in fragments, when the fragments are 6 s', () => {
    const six = pairOf(rungOf('360p', 750, 6), rungOf('480p', 1000, 6));
    const trace = drive({ pair: six, f: 0.5, fragments: 300, gammaOf: () => 1 });
    expect(runLengths(trace, 'b')[0]).toBe(40);
  });

  it('starts only when "b for MIN_RUN_S, then a" is feasible, asking for exactly that', () => {
    const asked = [];
    let ok = false;
    const feasible = (bFilmS) => {
      asked.push(bFilmS);
      return ok;
    };
    let state = initialMix();
    for (let i = 0; i < 5; i++) {
      const out = nextRung({ state, pair: PAIR_480, f: 0.5, feasible });
      expect(out.which).toBe('a');
      state = fragmentLanded(out.state, 4);
    }
    expect(asked).toEqual([MIN_RUN_S, MIN_RUN_S, MIN_RUN_S, MIN_RUN_S, MIN_RUN_S]);
    ok = true;
    const out = nextRung({ state, pair: PAIR_480, f: 0.5, feasible });
    expect(out.which).toBe('b');
    expect(out.state.phase).toBe('b');
  });

  it('is cut at the first fragment where "b for one more fragment, then a" is infeasible', () => {
    const asked = [];
    let ok = true;
    const feasible = (bFilmS) => {
      asked.push(bFilmS);
      return bFilmS === MIN_RUN_S || ok;
    };
    let state = initialMix();
    const picks = [];
    for (let i = 0; i < 12; i++) {
      ok = i < 7;
      const out = nextRung({ state, pair: PAIR_480, f: 0.5, feasible });
      picks.push(out.which);
      state = fragmentLanded(out.state, out.rung.deltaS);
    }
    // b for fragments 0 to 6, cut at fragment 7 (the first where one more fragment is infeasible), a after.
    expect(picks.join('')).toBe('bbbbbbbaaaaa');
    expect(asked.filter((x) => x === P480.deltaS)).toHaveLength(7);
    expect(state.runS).toBe(20);
  });

  it('plays the first fragment of a run it has just started, and is cut from the second', () => {
    const feasible = (bFilmS) => bFilmS === MIN_RUN_S;
    const first = nextRung({ state: initialMix(), pair: PAIR_480, f: 0.5, feasible });
    expect(first.which).toBe('b');
    const second = nextRung({
      state: fragmentLanded(first.state, 4),
      pair: PAIR_480,
      f: 0.5,
      feasible,
    });
    expect(second.which).toBe('a');
  });

  it('at f = 1 plays b whatever the feasibility asks', () => {
    const out = nextRung({ state: initialMix(), pair: PAIR_480, f: 1, feasible: () => false });
    expect(out.which).toBe('b');
  });
});

describe('a fall to a fifth on the real simulator', () => {
  // h 100, K 90, B = 1,000 kbit/s: a (360p) gains 1.33, b (480p) 1.0.
  const common = (supplyOf, hS = 100) => {
    // The estimate stays the long-run B = 1,000: the fall is the near term, in the supply only.
    const a = entryOf(P360, supplyOf(), { waitS: 0, kbps: 1000 });
    return { a, b: { ...a, rung: P480 }, lowest: a, hS, kS: 90, filmLeftS: 1e6, horizonS: 900 };
  };
  const flat = () => FLAT(1000);
  // 200 kbit/s (a fifth of 1,000) for the next 60 s, then 1,000 again.
  const dips = () => [
    { fromS: 0, toS: 60, waitS: 0, kbps: 200 },
    { fromS: 60, toS: 1e9, waitS: 0, kbps: 1000 },
  ];

  it('one more b fragment is feasible on the flat link and not on the fall', () => {
    expect(mixFeasibility(common(flat))(4)).toBe(true);
    expect(mixFeasibility(common(dips))(0)).toBe(true); // a alone rides the fall out: it is b that cannot
    expect(mixFeasibility(common(dips))(4)).toBe(false);
  });

  it('cuts the b-run at the very next fragment', () => {
    const state = { pair: PAIR_480, phase: 'b', runS: 20, pending: null };
    const steady = nextRung({
      state,
      pair: PAIR_480,
      f: 0.5,
      feasible: mixFeasibility(common(flat)),
    });
    expect(steady.which).toBe('b');
    const fallen = nextRung({
      state: fragmentLanded(steady.state, 4),
      pair: PAIR_480,
      f: 0.5,
      feasible: mixFeasibility(common(dips)),
    });
    expect(fallen.which).toBe('a');
    expect(fallen.state).toMatchObject({ phase: 'a', runS: 0 });
  });
});

describe('the floor pair', () => {
  it('leaves 240p at the first fragment the floor test passes and plays 360p', () => {
    const trace = drive({ pair: FLOOR, f: 0.5, fragments: 30, gammaOf: () => 1, floorAt: 10 });
    expect(trace.slice(0, 10).map((s) => s.which)).toEqual(Array(10).fill('b'));
    // Before the test passes the mix runs as for any pair: here its first b-run, 360p from the start.
    const early = drive({ pair: FLOOR, f: 0.1, fragments: 30, gammaOf: () => 1, floorAt: 10 });
    expect(early[9].which).toBe('b');
    const held = drive({ pair: FLOOR, f: 0.1, fragments: 100, gammaOf: () => 1, floorAt: 70 });
    expect(held.slice(60, 70).map((s) => s.which)).toEqual(Array(10).fill('a'));
    expect(held.slice(70).every((s) => s.which === 'b' && s.rung === P360)).toBe(true);
  });

  it('a pair that is not the floor pair ignores the floor test', () => {
    const trace = drive({ pair: PAIR_480, f: 0.1, fragments: 100, gammaOf: () => 1, floorAt: 0 });
    // 60 b fragments, then a: the floor flag is not set, so the test passing changes nothing.
    expect(runLengths(trace, 'b')[0]).toBe(60);
    expect(trace[60].which).toBe('a');
  });

  it('returns to the mix when the floor test fails again', () => {
    let state = initialMix();
    const play = (floorPassed) => {
      const out = nextRung({ state, pair: FLOOR, f: 0.5, floorPassed, feasible: YES });
      state = fragmentLanded(out.state, 4);
      return out.which;
    };
    expect([play(true), play(true), play(false), play(false)]).toEqual(['b', 'b', 'b', 'b']);
    expect(state.phase).toBe('b');
    expect(state.runS).toBe(8);
  });
});

describe('the steady reserve on the train', () => {
  it('settles between 247 and 300 s in hand, nowhere near the keep K = 180', () => {
    // 480p at gain 0.82, 360p at 1.43: the share that holds h level is f = (1 - 1/γa) / (1/γb - 1/γa).
    const gamma = { '480p': 0.82, '360p': 1.43 };
    const f = (1 - 1 / 1.43) / (1 / 0.82 - 1 / 1.43);
    const trace = drive({
      pair: PAIR_480,
      f,
      fragments: 3 * 104,
      gammaOf: (rung) => gamma[rung.id],
      hS: 300,
    });
    const settled = trace.map((s) => s.h);
    // b first: h falls by 240 x (1/0.82 - 1) = 52.7 to 247.3 and climbs back to 300 over the a-run.
    expect(Math.min(...settled)).toBeGreaterThan(247);
    expect(Math.min(...settled)).toBeLessThan(248);
    expect(Math.max(...settled)).toBeLessThan(301);
    expect(Math.min(...settled)).toBeGreaterThan(180 + 60);
  });
});

describe('pair changes', () => {
  const NEXT = pairOf(P480, P720);
  const LOWER = pairOf(P240, P360);
  const inRun = (phase, runS, pair = PAIR_480) => ({ pair, phase, runS, pending: null });

  it('a fall goes to the new lower rung at once, even in the middle of a b-run', () => {
    const out = nextRung({ state: inRun('b', 100), pair: LOWER, f: 0.5, feasible: YES });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P240);
    expect(out.state).toMatchObject({ pair: LOWER, phase: 'a', runS: 0, pending: null });
  });

  it('a fall in the upper rung alone, with the same lower rung, is also at once', () => {
    const lowerB = pairOf(P360, P480);
    const wasB = pairOf(P360, P720);
    const out = nextRung({ state: inRun('b', 100, wasB), pair: lowerB, f: 0.5, feasible: YES });
    expect(out.state.pair).toBe(lowerB);
    expect(out.state.phase).toBe('a');
  });

  it('a rise waits for the b-run in progress and takes the new lower rung after it', () => {
    let state = inRun('b', 0);
    const picks = [];
    for (let i = 0; i < 62; i++) {
      const out = nextRung({ state, pair: NEXT, f: 0.5, feasible: YES });
      picks.push([out.which, out.rung.id]);
      if (i === 0) expect(out.state.pending).toBe(NEXT);
      state = fragmentLanded(out.state, 4);
    }
    // 60 fragments of the old b (480p), then the new pair's a (480p, its lower rung); b is 720p only later.
    expect(picks.slice(0, 60).every(([w, id]) => w === 'b' && id === '480p')).toBe(true);
    expect(picks[60]).toEqual(['a', '480p']);
    expect(state.pair).toBe(NEXT);
    expect(state.pending).toBeNull();
  });

  it('a rise during an a-run is taken at once', () => {
    const out = nextRung({ state: inRun('a', 8), pair: NEXT, f: 0.5, feasible: YES });
    expect(out.rung).toBe(P480);
    expect(out.state).toMatchObject({ pair: NEXT, phase: 'a', runS: 8, pending: null });
  });

  it('a rise that is withdrawn before the b-run ends is forgotten', () => {
    const waiting = nextRung({ state: inRun('b', 8), pair: NEXT, f: 0.5, feasible: YES });
    expect(waiting.state.pending).toBe(NEXT);
    const back = nextRung({ state: waiting.state, pair: PAIR_480, f: 0.5, feasible: YES });
    expect(back.state.pending).toBeNull();
    expect(back.state.pair).toBe(PAIR_480);
  });

  it('the first call adopts the pair', () => {
    const out = nextRung({ state: initialMix(), pair: PAIR_480, f: 0.5, feasible: YES });
    expect(out.state.pair).toBe(PAIR_480);
    expect(out.which).toBe('b');
  });
});

describe('evaluateMix', () => {
  const entries = (kbps) => ({
    a: entryOf(P360, FLAT(kbps)),
    b: entryOf(P480, FLAT(kbps)),
    lowest: entryOf(P360, FLAT(kbps)),
  });
  const base = { hS: 200, kS: 90, filmLeftS: 1e6, horizonS: 900 };

  it('with no b film it is the lower rung alone', () => {
    for (const kbps of [900, 1500, 3000]) {
      const e = entries(kbps);
      const single = evaluateRung({ ...base, ...e.a, lowest: e.a });
      expect(evaluateMix({ ...e, ...base, bFilmS: 0 }).feasible).toBe(single.feasible);
    }
  });

  it('b for a run costs film: feasible on a good link, not on a poor one', () => {
    // 480p's gain is B / 1,000, so 700 kbit/s drains 0.43 s a second: 240 s of it is about 103 s of film short.
    expect(evaluateMix({ ...entries(2000), ...base, bFilmS: 240 }).feasible).toBe(true);
    const poor = evaluateMix({ ...entries(700), ...base, bFilmS: 240 });
    expect(poor.feasible).toBe(false);
    expect(poor.firstFailS).toBeGreaterThan(0);
  });

  it('judges the b film and then the a film, each against its own wall time', () => {
    const result = evaluateMix({ ...entries(2000), ...base, bFilmS: 40 });
    const times = result.points.map((pt) => pt.tS);
    expect(times).toEqual([...times].sort((x, y) => x - y));
    expect(result.points.at(-1)).toMatchObject({ tS: 900 });
  });

  it('is not a candidate when the smaller depth is too small for the keep', () => {
    const e = entries(2000);
    e.b = { ...e.b, depth: depthPlan({ ...P480, depthS: 100 }) };
    const result = evaluateMix({ ...e, ...base, bFilmS: 240 });
    expect(result.candidate).toBe(false);
    expect(result.feasible).toBe(false);
  });

  it('a b-run still going at the horizon is the whole plan, with the end test', () => {
    const result = evaluateMix({ ...entries(2000), ...base, bFilmS: 1e6, horizonS: 300 });
    expect(result.points.at(-1)).toMatchObject({ tS: 300 });
    expect(result.points.at(-1).needS).toBeGreaterThanOrEqual(result.points.at(-1).keepS);
  });

  it('plays the b film from the film left when little is left', () => {
    const result = evaluateMix({ ...entries(2000), ...base, bFilmS: 240, filmLeftS: 220 });
    expect(result.feasible).toBe(true);
  });
});
