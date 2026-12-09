import { describe, expect, it } from 'vitest';
import { cautiousSupply, depthPlan, evaluateRung, largestShare, pairInputs } from './gear.js';
import {
  A_ONLY_BELOW_F,
  DROP_HOLD_S,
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
const pairOf = (a, b, floor = false, f = 0.5) => ({ a, b, floor, f });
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
function drive({
  pair,
  f,
  fragments,
  gammaOf,
  feasibleFor = () => YES,
  hS = 0,
  floorAt = Infinity,
}) {
  let state = initialMix();
  let h = hS;
  const trace = [];
  for (let i = 0; i < fragments; i++) {
    const out = nextRung({ state, pair: { ...pair, f }, floorPassed: i >= floorAt, feasibleFor });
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

  it('an a-run ends when its film reaches its length: a one fragment before, b at the length', () => {
    // f = 0.5: the length is 240 s, 60 fragments of 4 s exactly.
    const exact = drive({ pair: PAIR_480, f: 0.5, fragments: 700, gammaOf: () => 1 });
    expect(runLengths(exact, 'a').slice(0, 3)).toEqual([60, 60, 60]);
    // f = 0.42: 331.43 s is 82.9 fragments, so the a-run takes 83 whole fragments (332 s).
    const whole = drive({ pair: PAIR_480, f: 0.42, fragments: 700, gammaOf: () => 1 });
    expect(runLengths(whole, 'a').slice(0, 3)).toEqual([83, 83, 83]);
    // f = 0.4987: 241.2 s is 60.3 fragments: 61, not 60 (one fragment before the length is still a).
    const over = drive({
      pair: PAIR_480,
      f: 240 / (240 + 241.2),
      fragments: 700,
      gammaOf: () => 1,
    });
    expect(runLengths(over, 'a')[0]).toBe(61);
  });

  it('after a cut the a-run lasts x (1 - f) / f, x the b film the cut run played', () => {
    // f = 0.5, so the a-run is as long as the b film played: 5 fragments (20 s) of b, then 5 of a, then b again.
    let state = initialMix();
    const picks = [];
    for (let i = 0; i < 12; i++) {
      const cutNow = i === 5;
      const feasibleFor = () => (bFilmS) => bFilmS === MIN_RUN_S || !cutNow;
      const out = nextRung({ state, pair: PAIR_480, feasibleFor });
      picks.push(out.which);
      state = fragmentLanded(out.state, 4);
    }
    expect(picks.join('')).toBe('bbbbbaaaaabb');
    expect(aRunS(0.5, 20)).toBe(20);
  });

  it('a held answer counts nothing: asking again without a landing gives the same rung and state', () => {
    const state = fragmentLanded(initialMix(), 0);
    const first = nextRung({ state, pair: PAIR_480, feasibleFor: () => YES });
    const again = nextRung({ state: first.state, pair: PAIR_480, feasibleFor: () => YES });
    expect(again.which).toBe('b');
    expect(again.state).toEqual(first.state);
    expect(first.state.runS).toBe(0);
  });

  it('under f = 0.05 plays a alone, and from f = 0.05 mixes', () => {
    expect(A_ONLY_BELOW_F).toBe(0.05);
    const low = drive({ pair: PAIR_480, f: 0.049, fragments: 300, gammaOf: () => 1 });
    expect(low.every((s) => s.which === 'a')).toBe(true);
    const edge = drive({ pair: PAIR_480, f: 0.05, fragments: 3000, gammaOf: () => 1 });
    expect(edge.some((s) => s.which === 'b')).toBe(true);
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
    const feasibleFor = () => (bFilmS) => {
      asked.push(bFilmS);
      return ok;
    };
    let state = initialMix();
    for (let i = 0; i < 5; i++) {
      const out = nextRung({ state, pair: PAIR_480, feasibleFor });
      expect(out.which).toBe('a');
      state = fragmentLanded(out.state, 4);
    }
    expect(asked).toEqual([MIN_RUN_S, MIN_RUN_S, MIN_RUN_S, MIN_RUN_S, MIN_RUN_S]);
    ok = true;
    const out = nextRung({ state, pair: PAIR_480, feasibleFor });
    expect(out.which).toBe('b');
    expect(out.state.phase).toBe('b');
  });

  it('is cut at the first fragment where "b for one more fragment, then a" is infeasible', () => {
    const asked = [];
    let ok = true;
    const feasibleFor = () => (bFilmS) => {
      asked.push(bFilmS);
      return bFilmS === MIN_RUN_S || ok;
    };
    let state = initialMix();
    const picks = [];
    for (let i = 0; i < 12; i++) {
      ok = i < 7;
      const out = nextRung({ state, pair: PAIR_480, feasibleFor });
      picks.push(out.which);
      state = fragmentLanded(out.state, out.rung.deltaS);
    }
    // b for fragments 0 to 6, cut at fragment 7 (the first where one more fragment is infeasible), a after.
    expect(picks.join('')).toBe('bbbbbbbaaaaa');
    expect(asked.filter((x) => x === P480.deltaS)).toHaveLength(7);
    expect(state.runS).toBe(20);
  });

  it('does not ask about one more fragment before the first fragment of a run has landed', () => {
    const asked = [];
    const feasibleFor = () => (bFilmS) => {
      asked.push(bFilmS);
      return bFilmS === MIN_RUN_S;
    };
    const first = nextRung({ state: initialMix(), pair: PAIR_480, feasibleFor });
    expect(first.which).toBe('b');
    // Asked again with no landing (a held answer): still b, and still nothing asked about 4 s.
    const again = nextRung({ state: first.state, pair: PAIR_480, feasibleFor });
    expect(again.which).toBe('b');
    expect(asked).toEqual([MIN_RUN_S]);
    const second = nextRung({
      state: fragmentLanded(again.state, 4),
      pair: PAIR_480,
      feasibleFor,
    });
    expect(second.which).toBe('a');
  });

  it('at f = 1 the b-runs chain, and an infeasible next fragment cuts', () => {
    // aRunS(1) is 0: each b-run is followed by an a-run of no film, so b starts again at once.
    expect(aRunS(1)).toBe(0);
    const chained = drive({ pair: PAIR_480, f: 1, fragments: 300, gammaOf: () => 1 });
    expect(chained.every((x) => x.which === 'b')).toBe(true);
    let state = initialMix();
    const picks = [];
    for (let i = 0; i < 6; i++) {
      const feasibleFor = () => () => i < 3;
      const out = nextRung({ state, pair: { ...PAIR_480, f: 1 }, feasibleFor });
      picks.push(out.which);
      state = fragmentLanded(out.state, 4);
    }
    // Cut at fragment 3 and the start test fails too, so a: the cut's a-run is 0 s long and ends at once.
    expect(picks.join('')).toBe('bbbaaa');
  });
});

describe('a fall to a fifth on the real simulator', () => {
  // h 100, K 90, B = 1,000 kbit/s: a (360p) gains 1.33, b (480p) 1.0.
  const common = (supplyOf, hS = 100) => {
    // The estimate stays the long-run B = 1,000: the fall is the near term, in the supply only.
    const entryFor = (rung) => entryOf(rung, supplyOf(), { waitS: 0, kbps: 1000 });
    return { entryOf: entryFor, lowest: entryFor(P360), hS, kS: 90, filmLeftS: 1e6, horizonS: 900 };
  };
  const flat = () => FLAT(1000);
  // 200 kbit/s (a fifth of 1,000) for the next 60 s, then 1,000 again.
  const dips = () => [
    { fromS: 0, toS: 60, waitS: 0, kbps: 200 },
    { fromS: 60, toS: 1e9, waitS: 0, kbps: 1000 },
  ];

  it('one more b fragment is feasible on the flat link and not on the fall', () => {
    expect(mixFeasibility(common(flat))(PAIR_480)(4)).toBe(true);
    expect(mixFeasibility(common(dips))(PAIR_480)(0)).toBe(true); // a alone rides the fall out: it is b that cannot
    expect(mixFeasibility(common(dips))(PAIR_480)(4)).toBe(false);
  });

  it('cuts the b-run at the very next fragment', () => {
    const state = { pair: PAIR_480, phase: 'b', runS: 20, pending: null };
    const steady = nextRung({
      state,
      pair: PAIR_480,
      feasibleFor: mixFeasibility(common(flat)),
    });
    expect(steady.which).toBe('b');
    const fallen = nextRung({
      state: fragmentLanded(steady.state, 4),
      pair: PAIR_480,
      feasibleFor: mixFeasibility(common(dips)),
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
      const out = nextRung({ state, pair: FLOOR, floorPassed, feasibleFor: () => YES });
      state = fragmentLanded(out.state, 4);
      return out.which;
    };
    expect([play(true), play(true), play(false), play(false)]).toEqual(['b', 'b', 'b', 'b']);
    expect(state.phase).toBe('b');
    expect(state.runS).toBe(8);
  });
});

describe("the train case's drawdown", () => {
  it('from h 300 at the balance share, one b-run takes h to 247 and the a-run returns it to 300 (open loop)', () => {
    // 480p at gain 0.82, 360p at 1.43: the share that holds h level is f = (1 - 1/γa) / (1/γb - 1/γa).
    // Settling in closed loop, with f from the search each step, is G4a1's test.
    const gamma = { '480p': 0.82, '360p': 1.43 };
    const f = (1 - 1 / 1.43) / (1 / 0.82 - 1 / 1.43);
    const trace = drive({
      pair: PAIR_480,
      f,
      fragments: 104,
      gammaOf: (rung) => gamma[rung.id],
      hS: 300,
    });
    const afterB = trace[59];
    expect(afterB.which).toBe('b');
    expect(afterB.h).toBeCloseTo(300 - 240 * (1 / 0.82 - 1), 6);
    expect(afterB.h).toBeGreaterThan(247);
    expect(afterB.h).toBeLessThan(248);
    expect(Math.min(...trace.map((x) => x.h))).toBe(afterB.h);
    expect(trace[103].h).toBeCloseTo(300, 0);
  });
});

describe('pair changes', () => {
  const NEXT = pairOf(P480, P720);
  const LOWER = pairOf(P240, P360);
  const inRun = (phase, runS, pair = PAIR_480) => ({ pair, phase, runS, pending: null });

  it('a fall goes to the new lower rung at once, even in the middle of a b-run', () => {
    const out = nextRung({ state: inRun('b', 100), pair: LOWER, feasibleFor: () => YES });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P240);
    expect(out.state).toMatchObject({ pair: LOWER, phase: 'a', runS: 0, pending: null });
  });

  it('a fall in the upper rung alone, with the same lower rung, is also at once', () => {
    const lowerB = pairOf(P360, P480);
    const wasB = pairOf(P360, P720);
    const out = nextRung({
      state: inRun('b', 100, wasB),
      pair: lowerB,
      feasibleFor: () => YES,
    });
    expect(out.state.pair).toBe(lowerB);
    expect(out.state.phase).toBe('a');
  });

  it('a rise waits for the b-run in progress and takes the new lower rung after it', () => {
    let state = inRun('b', 0);
    const picks = [];
    for (let i = 0; i < 62; i++) {
      const out = nextRung({ state, pair: NEXT, feasibleFor: () => YES });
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

  it('a rise during an a-run goes to the new lower rung first, with a fresh a-run', () => {
    // At f 0.9 the a-run is 26.7 s; the old run (200 s, after a long infeasible start) is over, yet the new pair
    // starts at 480p, not 720p.
    let state = initialMix();
    for (let i = 0; i < 50; i++) {
      const out = nextRung({
        state,
        pair: { ...PAIR_480, f: 0.9 },
        feasibleFor: () => () => false,
      });
      expect(out.rung).toBe(P360);
      state = fragmentLanded(out.state, 4);
    }
    const out = nextRung({ state, pair: { ...NEXT, f: 0.9 }, feasibleFor: () => YES });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P480);
    expect(out.state).toMatchObject({
      pair: expect.objectContaining({ a: P480, b: P720, f: 0.9 }),
      phase: 'a',
      runS: 0,
      pending: null,
    });
  });

  it('a pair change, fall or rise, starts afresh: the a-run is MIN_RUN_S x (1 - f) / f again', () => {
    // After a cut at 20 s of b film the a-run would be 20 s; the pair changes, and the new run is as for a full b-run.
    const afterCut = { pair: PAIR_480, phase: 'a', runS: 0, pending: null, bPlayedS: 20 };
    const fall = nextRung({ state: afterCut, pair: LOWER, feasibleFor: () => YES });
    expect(fall.state.bPlayedS).toBe(MIN_RUN_S);
    const rise = nextRung({ state: afterCut, pair: NEXT, feasibleFor: () => YES });
    expect(rise.state.bPlayedS).toBe(MIN_RUN_S);
    // Five fragments in, the old length (20 s) would be over and 720p would start; the full one is not.
    let state = rise.state;
    for (let i = 0; i < 5; i++) {
      const out = nextRung({ state, pair: NEXT, feasibleFor: () => YES });
      expect(out.which).toBe('a');
      state = fragmentLanded(out.state, 4);
    }
  });

  it('asks the pair that takes over, once the b-run it waited for has ended', () => {
    const asked = [];
    const feasibleFor = (pair) => (bFilmS) => {
      asked.push([pair.b.id, bFilmS]);
      return true;
    };
    // f = 1: no a-run, so the start test comes in the same call as the take-over.
    const out = nextRung({ state: inRun('b', MIN_RUN_S), pair: { ...NEXT, f: 1 }, feasibleFor });
    expect(out.rung).toBe(P720);
    expect(asked).toEqual([['720p', MIN_RUN_S]]);
  });

  it('asks about the pair in force, not the pair waiting to take over', () => {
    const asked = [];
    const feasibleFor = (pair) => (bFilmS) => {
      asked.push([pair.b.id, bFilmS]);
      return true;
    };
    const out = nextRung({ state: inRun('b', 8), pair: NEXT, feasibleFor });
    expect(out.state.pending).toBe(NEXT);
    expect(asked).toEqual([['480p', 4]]);
  });

  it('a rise that is withdrawn before the b-run ends is forgotten', () => {
    const waiting = nextRung({ state: inRun('b', 8), pair: NEXT, feasibleFor: () => YES });
    expect(waiting.state.pending).toBe(NEXT);
    const back = nextRung({ state: waiting.state, pair: PAIR_480, feasibleFor: () => YES });
    expect(back.state.pending).toBeNull();
    expect(back.state.pair).toBe(PAIR_480);
  });

  it('a cut while a rise waits drops the rise and keeps the old pair, its a-run sized by the film played', () => {
    // (360p, 480p) in force, 8 s into a b-run, (480p, 720p) waiting; 480p fails the next fragment.
    const feasibleFor = () => () => false;
    const out = nextRung({ state: inRun('b', 8), pair: NEXT, feasibleFor });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P360);
    expect(out.state).toMatchObject({ pending: null, phase: 'a', runS: 0, bPlayedS: 8 });
    expect(out.state.pair).toBe(PAIR_480);
  });

  it('after a cut the old pair is sized by its own f, not the waiting pair f', () => {
    // The waiting pair says f = 1 (no a-run at all); the old pair, at 0.5, still owes an a-run as long as the b film.
    const feasibleFor = () => (bFilmS) => bFilmS === MIN_RUN_S;
    const out = nextRung({
      state: inRun('b', 8),
      pair: { ...NEXT, f: 1 },
      feasibleFor,
    });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P360);
  });

  describe('the hold after a cut is a cap on rungs', () => {
    const P1080 = rungOf('1080p', 4000);
    const capped = (heldS = 0) => ({ capRung: P480, heldS });
    const cutOnce = () =>
      nextRung({ state: inRun('b', 8), pair: NEXT, feasibleFor: () => () => false });
    // Plays plans from `plans` (one per fragment, the last repeated) from `state`; returns what each fragment was.
    const play = (state0, plans, fragments = plans.length, feasibleFor = () => YES) => {
      let state = state0;
      const out = [];
      for (let i = 0; i < fragments; i++) {
        const plan = plans[Math.min(i, plans.length - 1)];
        const r = nextRung({ state, pair: plan, feasibleFor });
        out.push({ rung: r.rung, state: r.state, fetchedS: 4 * i });
        state = fragmentLanded(r.state, 4);
      }
      return out;
    };
    const firstOf = (steps, rung) => steps.find((x) => x.rung === rung)?.fetchedS ?? null;

    it('a cut with a rise waiting caps at the cut b-rung, counted from zero', () => {
      const cut = cutOnce();
      expect(cut.state.hold).toEqual(capped());
    });

    it('a cut with nothing waiting sets no hold', () => {
      const out = nextRung({
        state: inRun('b', 8),
        pair: PAIR_480,
        feasibleFor: () => () => false,
      });
      expect(out.state.hold).toBeNull();
    });

    it('a plan above the cap with a at the cap plays a only, and a plan at or under it is untouched', () => {
      const state = { ...inRun('a', 0), hold: capped() };
      const above = nextRung({ state, pair: { ...NEXT, f: 0.8 }, feasibleFor: () => YES });
      expect(above.rung).toBe(P480);
      expect(above.state.pair).toMatchObject({ f: 0 });
      const under = nextRung({ state, pair: { ...PAIR_480, f: 0.8 }, feasibleFor: () => YES });
      expect(under.state.pair.f).toBe(0.8);
    });

    it('a plan whose a is above the cap is clipped to the cap rung alone', () => {
      const state = { ...inRun('a', 0), hold: capped() };
      const out = nextRung({ state, pair: pairOf(P720, P1080), feasibleFor: () => YES });
      expect(out.rung).toBe(P480);
      expect(out.state.pair).toMatchObject({ f: 0 });
      expect(out.state.pair.a).toBe(P480);
      expect(out.state.pair.b).toBe(P720);
    });

    it('cut, fall to (240p, 360p), then (480p, 720p): 480p within a fragment, 720p only when the hold ends', () => {
      const start = fragmentLanded(cutOnce().state, 4);
      const steps = play(start, [LOWER, { ...NEXT, f: 0.5 }], 200);
      expect(steps[0].rung).toBe(P240);
      expect(steps[1].rung).toBe(P480);
      const first720 = firstOf(steps, P720);
      // The cut fragment and the first call are 8 s in by the second call; the hold ends at DROP_HOLD_S since the cut.
      expect(first720 + 4).toBe(DROP_HOLD_S);
      expect(steps.filter((x) => x.fetchedS + 4 < DROP_HOLD_S).some((x) => x.rung === P720)).toBe(
        false,
      );
    });

    it('cut, (240p, 360p), (360p, 480p), (480p, 720p): no 720p before DROP_HOLD_S', () => {
      const start = fragmentLanded(cutOnce().state, 4);
      const steps = play(start, [LOWER, PAIR_480, { ...NEXT, f: 0.5 }], 200);
      const first720 = firstOf(steps, P720);
      expect(first720).not.toBeNull();
      expect(first720 + 4).toBeGreaterThanOrEqual(DROP_HOLD_S);
    });

    it('f jitter on the dropped rungs changes nothing', () => {
      const start = fragmentLanded(cutOnce().state, 4);
      const plans = Array.from({ length: 100 }, (_, i) => ({
        ...NEXT,
        f: 0.5 + (i % 2 ? 1e-7 : -1e-7) * (i + 1),
      }));
      const steps = play(start, plans);
      expect(steps.some((x) => x.rung === P720)).toBe(false);
    });

    it('a flicker between the pair in force and the dropped one changes nothing', () => {
      const start = fragmentLanded(cutOnce().state, 4);
      const plans = Array.from({ length: 100 }, (_, i) => (i % 2 ? NEXT : PAIR_480));
      const steps = play(start, plans);
      expect(steps.some((x) => x.rung === P720)).toBe(false);
    });

    it('a dip to f 0.04 and a recovery to f 0.8: 720p only when the hold ends', () => {
      const start = fragmentLanded(cutOnce().state, 4);
      const steps = play(
        start,
        [
          { ...NEXT, f: 0.04 },
          { ...NEXT, f: 0.8 },
        ],
        200,
      );
      expect(firstOf(steps, P720) + 4).toBe(DROP_HOLD_S);
    });

    it('the hold ends at exactly DROP_HOLD_S of film, not a fragment before', () => {
      expect(DROP_HOLD_S).toBe(aRunS(0.5) + MIN_RUN_S);
      expect(DROP_HOLD_S).toBe(480);
      const before = { ...inRun('a', 400), hold: capped(DROP_HOLD_S - 4) };
      const held = nextRung({ state: before, pair: { ...NEXT, f: 0.8 }, feasibleFor: () => YES });
      expect(held.state.hold).not.toBeNull();
      expect(held.state.pair.f).toBe(0);
      const done = nextRung({
        state: { ...before, hold: capped(DROP_HOLD_S) },
        pair: { ...NEXT, f: 0.8 },
        feasibleFor: () => YES,
      });
      expect(done.state.hold).toBeNull();
      expect(done.state.pair.f).toBe(0.8);
    });

    it('after the hold ends 720p is fetched normally', () => {
      const start = fragmentLanded(cutOnce().state, 4);
      const steps = play(start, [{ ...NEXT, f: 0.5 }], 400);
      const b720 = steps.filter((x) => x.rung === P720);
      expect(b720.length).toBeGreaterThan(40);
      expect(b720[0].state.hold).toBeNull();
    });

    it('a second cut with nothing waiting keeps the cap and the count', () => {
      const state = { ...inRun('b', 8), hold: capped(300) };
      const out = nextRung({ state, pair: PAIR_480, feasibleFor: () => () => false });
      expect(out.which).toBe('a');
      expect(out.state.hold).toEqual(capped(300));
    });

    it('a new cut with a rise waiting starts a fresh hold at the new cut rung', () => {
      const state = { ...inRun('b', 8, LOWER), hold: capped(400), pending: PAIR_480 };
      const out = nextRung({ state, pair: PAIR_480, feasibleFor: () => () => false });
      expect(out.state.hold).toEqual({ capRung: P360, heldS: 0 });
    });

    it('a completed b-run on the cap rung ends the hold, one on another rung does not', () => {
      const onCap = nextRung({
        state: { ...inRun('b', 244), hold: capped(100) },
        pair: PAIR_480,
        feasibleFor: () => YES,
      });
      expect(onCap.state.hold).toBeNull();
      const elsewhere = nextRung({
        state: { ...inRun('b', 244, LOWER), hold: capped(100) },
        pair: LOWER,
        feasibleFor: () => YES,
      });
      expect(elsewhere.state.hold).toEqual(capped(100));
    });

    it('a floor plan under a cap at its lower rung plays that rung, not the floor pass above the cap', () => {
      const P352 = rungOf('352p', 450);
      const state = {
        ...inRun('a', 0, pairOf(P352, P360, true)),
        hold: { capRung: P352, heldS: 0 },
      };
      const out = nextRung({
        state,
        pair: pairOf(P352, P360, true, 0.3),
        floorPassed: true,
        feasibleFor: () => YES,
      });
      expect(out.rung).toBe(P352);
    });

    it('one transient far-above plan in a hold does not delay the dropped pair: the first 720p is at DROP_HOLD_S', () => {
      const P1440 = rungOf('1440p', 8000);
      const start = fragmentLanded(cutOnce().state, 4);
      const plans = [
        ...Array.from({ length: 110 }, () => ({ ...NEXT, f: 0.5 })),
        pairOf(P1080, P1440),
        { ...NEXT, f: 0.5 },
      ];
      const steps = play(start, plans, 200);
      expect(firstOf(steps, P720) + 4).toBe(DROP_HOLD_S);
    });

    describe('a pair that plays a only and another with the same a', () => {
      const SLOW = pairOf(P360, P480, false, 0.04);
      const UP = pairOf(P360, P720, false, 0.5);

      it('in an a-run the new upper rung is taken and the run goes on', () => {
        const out = nextRung({ state: inRun('a', 100, SLOW), pair: UP, feasibleFor: () => YES });
        expect(out.state.pair).toBe(UP);
        expect(out.state.runS).toBe(100);
      });

      it('with another a it is an ordinary rise: the new lower rung first, with a fresh run', () => {
        const wanted = pairOf(P480, P720, false, 0.5);
        const out = nextRung({
          state: inRun('a', 100, SLOW),
          pair: wanted,
          feasibleFor: () => YES,
        });
        expect(out.state.pair).toBe(wanted);
        expect(out.state.runS).toBe(0);
      });

      it('in the middle of a b-run it waits as an ordinary rise', () => {
        const out = nextRung({ state: inRun('b', 40, SLOW), pair: UP, feasibleFor: () => YES });
        expect(out.state.pair).toBe(SLOW);
        expect(out.state.pending).toBe(UP);
      });

      it('when the pair in force mixes it is an ordinary rise with a fresh run', () => {
        const out = nextRung({ state: inRun('a', 100), pair: UP, feasibleFor: () => YES });
        expect(out.state.pair).toBe(UP);
        expect(out.state.runS).toBe(0);
      });
    });

    it('a completed b-run on the cap rung with a rise waiting ends the hold and hands over', () => {
      const out = nextRung({
        state: { ...inRun('b', 244), hold: capped(100), pending: NEXT },
        pair: NEXT,
        feasibleFor: () => YES,
      });
      expect(out.state.hold).toBeNull();
      expect(out.state.pair).toMatchObject({ a: P480, b: P720 });
    });

    it('the cap is the cut b-rung, not a rung of the waiting plan', () => {
      const out = nextRung({
        state: inRun('b', 8),
        pair: pairOf(P720, P1080),
        feasibleFor: () => () => false,
      });
      expect(out.state.hold).toEqual({ capRung: P480, heldS: 0 });
    });

    it('the film fetched since the cut is counted by fragmentLanded, and only while a hold stands', () => {
      expect(fragmentLanded({ ...inRun('a', 0), hold: capped(8) }, 4).hold.heldS).toBe(12);
      expect(fragmentLanded(inRun('a', 0), 4).hold).toBeNull();
    });

    it('the floor sequence: a cut under the floor pair, a floor pass, then 360p alone is adopted at once', () => {
      const FLOOR_PAIR = pairOf(P240, P360, true);
      const cut = nextRung({
        state: inRun('b', 8, FLOOR_PAIR),
        pair: PAIR_480,
        feasibleFor: () => () => false,
      });
      expect(cut.state.hold).toEqual({ capRung: P360, heldS: 0 });
      let state = fragmentLanded(cut.state, 4);
      const pass = nextRung({ state, pair: FLOOR_PAIR, floorPassed: true, feasibleFor: () => YES });
      expect(pass.rung).toBe(P360);
      state = fragmentLanded(pass.state, 4);
      const steps = play(state, [pairOf(P360, P480, false, 0)], 80);
      expect(steps.every((x) => x.rung === P360)).toBe(true);
    });
  });

  it('a fall right after the cut is adopted at once', () => {
    const cut = nextRung({ state: inRun('b', 8), pair: NEXT, feasibleFor: () => () => false });
    const fall = nextRung({ state: cut.state, pair: LOWER, feasibleFor: () => YES });
    expect(fall.rung).toBe(P240);
    expect(fall.state).toMatchObject({ pair: LOWER, phase: 'a', runS: 0, hold: { capRung: P480 } });
  });

  it('a completed b-run with no rise waiting is a full b-run, even past MIN_RUN_S', () => {
    const out = nextRung({
      state: { ...inRun('b', 244), bPlayedS: 20 },
      pair: PAIR_480,
      feasibleFor: () => YES,
    });
    expect(out.which).toBe('a');
    expect(out.state).toMatchObject({ phase: 'a', runS: 0, bPlayedS: MIN_RUN_S });
  });

  it('a completed b-run hands over to the waiting rise, as a fresh start', () => {
    const cutBefore = { ...inRun('b', 244), bPlayedS: 20 };
    const out = nextRung({ state: cutBefore, pair: NEXT, feasibleFor: () => () => false });
    expect(out.rung).toBe(P480);
    expect(out.which).toBe('a');
    expect(out.state).toMatchObject({ phase: 'a', runS: 0, pending: null, bPlayedS: MIN_RUN_S });
    expect(out.state.pair).toBe(NEXT);
  });

  it('the first call adopts the pair', () => {
    const out = nextRung({ state: initialMix(), pair: PAIR_480, feasibleFor: () => YES });
    expect(out.state.pair).toBe(PAIR_480);
    expect(out.which).toBe('b');
  });
});

describe('mixFeasibility, per pair and at the pair own share', () => {
  // 360p on a 1,000 kbit/s link, 480p on 1,200 kbit/s with a 0.6 s first byte: which link has the lower film gain at
  // the mixed rung depends on f (B below A at 0.05, A below B at 0.95), so the merged list changes with the share.
  const A = [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 1000 }];
  const B = [{ fromS: 0, toS: 1e9, waitS: 0.6, kbps: 1200 }];
  const lists = { '360p': A, '480p': B };
  const entryFor = (rung) => entryOf(rung, lists[rung.id], { waitS: 0.97, kbps: 1e9 });
  const common = {
    entryOf: entryFor,
    lowest: entryFor(P360),
    hS: 300,
    kS: 300,
    filmLeftS: 1e6,
    horizonS: 900,
  };

  it('judges a pair at its own f: the same rungs at 0.05 and at 0.95 are judged on different merges', () => {
    const feasibleFor = mixFeasibility(common);
    expect(feasibleFor(pairOf(P360, P480, false, 0.05))(MIN_RUN_S)).toBe(true);
    expect(feasibleFor(pairOf(P360, P480, false, 0.95))(MIN_RUN_S)).toBe(false);
  });

  it('the pair in force is judged at its own f while a rise waits, not at the waiting pair', () => {
    const asked = [];
    const feasibleFor = (pair) => (bFilmS) => {
      asked.push([pair.b.id, pair.f, bFilmS]);
      return true;
    };
    const inForce = pairOf(P360, P480, false, 0.3);
    const waiting = pairOf(P480, P720, false, 0.7);
    const state = { pair: inForce, phase: 'b', runS: 8, pending: null, bPlayedS: MIN_RUN_S };
    const out = nextRung({ state, pair: waiting, feasibleFor });
    expect(out.state.pending).toBe(waiting);
    expect(asked).toEqual([['480p', 0.3, 4]]);
  });

  it('the same pair again with a new f is the pair in force from then on', () => {
    // f 0.5: a-run 240 s; the search now says 0.1: 2,160 s. 100 s into the a-run it is still an a-run.
    const state = { pair: pairOf(P360, P480, false, 0.5), phase: 'a', runS: 300, pending: null };
    const out = nextRung({ state, pair: pairOf(P360, P480, false, 0.1), feasibleFor: () => YES });
    expect(out.which).toBe('a');
    expect(out.state.pair.f).toBe(0.1);
  });

  it('throws when the pair carries no f', () => {
    expect(() => mixFeasibility(common)({ a: P360, b: P480 })).toThrow('no share f');
    expect(() =>
      nextRung({ state: initialMix(), pair: { a: P360, b: P480 }, feasibleFor: () => YES }),
    ).toThrow('no share f');
  });
});

describe("the mix is judged as the search judges the pair (gear.js's pairInputs)", () => {
  const LINK = 900;
  const est = { waitS: 0, kbps: LINK };
  const flat = FLAT(LINK);
  const dead = (from, to) => [
    { fromS: 0, toS: from, waitS: 0, kbps: LINK },
    { fromS: from, toS: to, waitS: 0, kbps: 0 },
    { fromS: to, toS: 1e9, waitS: 0, kbps: LINK },
  ];
  const ladderOf = (listA, listB, estA = est, estB = est) => {
    const lists = { '360p': [listA, estA], '480p': [listB, estB] };
    return (rung) => entryOf(rung, lists[rung.id][0], lists[rung.id][1]);
  };
  const run = (entryFor, f, extra = {}) =>
    mixFeasibility({
      entryOf: entryFor,
      lowest: entryFor(P360),
      hS: 400,
      kS: 290,
      filmLeftS: 1e6,
      horizonS: 900,
      f,
      ...extra,
    })(PAIR_480)(MIN_RUN_S);

  it("uses the cautious merge of both lists: each list's dip counts, though neither alone fails", () => {
    // a's list dips at 100 s and b's at 350 s (the links swap order between the rungs): each alone is feasible, the
    // merge carries both dips and is not.
    expect(run(ladderOf(flat, flat), 0.5)).toBe(true);
    expect(run(ladderOf(dead(100, 150), flat), 0.5)).toBe(true);
    expect(run(ladderOf(flat, dead(350, 400)), 0.5)).toBe(true);
    expect(run(ladderOf(dead(100, 150), dead(350, 400)), 0.5)).toBe(false);
  });

  it("uses the larger of the two rungs' fragment wall times, whichever rung has it", () => {
    // hS 300 and K 300: only a long w lets the plan pass. a's estimate has the long first byte, or b's.
    const long = { waitS: 40, kbps: LINK };
    const tight = { hS: 300, kS: 300 };
    expect(run(ladderOf(flat, flat), 0.5, tight)).toBe(false);
    expect(run(ladderOf(flat, flat, est, long), 0.5, tight)).toBe(true);
    expect(run(ladderOf(flat, flat, long, est), 0.5, tight)).toBe(true);
  });

  it('is what gear.js judges the pair on: pairInputs and the largest share agree', () => {
    const entryFor = ladderOf(dead(100, 150), dead(350, 400));
    const [lo, hi] = [entryFor(P360), entryFor(P480)];
    const common = { hS: 400, kS: 250, filmLeftS: 1e6, horizonS: 900 };
    const ladder = [lo, hi];
    const f = largestShare({ ladder, a: 0, b: 1, ...common });
    expect(f).toBeGreaterThan(0);
    expect(f).toBeLessThan(1);
    const at = (share) => evaluateRung({ ...common, ...pairInputs(lo, hi, share), lowest: lo });
    expect(at(f).feasible).toBe(true);
    expect(at(f + 0.01).feasible).toBe(false);
    const inputs = pairInputs(lo, hi, f);
    expect(inputs.supply).toEqual(cautiousSupply(lo.supply, hi.supply, inputs.rung));
    expect(inputs.wOverrideS).toBe(at(f).wS);
    // The merged list is neither rung's own.
    expect(inputs.supply).not.toEqual(lo.supply);
    expect(inputs.supply).not.toEqual(hi.supply);
  });
});

describe('the floor pass in the middle of a b-run', () => {
  it('that then fails again starts a fresh b-run, not a stuck state', () => {
    // 40 s into a b-run of the floor pair, the floor test passes; two fragments later it fails.
    let state = { pair: FLOOR, phase: 'b', runS: 40, pending: null, bPlayedS: MIN_RUN_S };
    const passed = nextRung({ state, pair: FLOOR, floorPassed: true, feasibleFor: () => YES });
    expect(passed.which).toBe('b');
    expect(passed.state.phase).toBe('a');
    state = fragmentLanded(passed.state, 4);
    const failed = nextRung({ state, pair: FLOOR, floorPassed: false, feasibleFor: () => YES });
    // The a-run (as if complete) is over: a fresh b-run starts at once, runs MIN_RUN_S, and then an a-run follows.
    expect(failed.which).toBe('b');
    expect(failed.state).toMatchObject({ phase: 'b', runS: 0 });
    let st = fragmentLanded(failed.state, 4);
    const picks = [];
    for (let i = 0; i < 70; i++) {
      const out = nextRung({ state: st, pair: FLOOR, feasibleFor: () => YES });
      picks.push(out.which);
      st = fragmentLanded(out.state, 4);
    }
    expect(picks.slice(0, 59).every((x) => x === 'b')).toBe(true);
    expect(picks.slice(59, 70).every((x) => x === 'a')).toBe(true);
  });
});

describe('the floor pair on the 240p-floored and the 352p-floored ladders', () => {
  const P352 = rungOf('352p', 450);
  const cases = [
    ['240p-floored', pairOf(P240, P360, true), P240, P360],
    ['352p-floored', pairOf(P352, P360, true), P352, P360],
    ['both floors after the chain steps down', pairOf(P240, P352, true), P240, P352],
  ];

  it.each(cases)(
    '%s: plays the mix, leaves the lower rung when u alone passes, then plays u',
    (_n, pair, a, u) => {
      // Before the floor test passes, b-runs of u alternate with a.
      const before = drive({ pair, f: 0.5, fragments: 150, gammaOf: () => 1 });
      expect(runLengths(before, 'b')[0]).toBe(60);
      expect(before.some((x) => x.rung === a)).toBe(true);
      // u alone passes at fragment 70, in the middle of the a-run: a is left at once, u plays.
      const after = drive({ pair, f: 0.5, fragments: 100, gammaOf: () => 1, floorAt: 70 });
      expect(after.slice(60, 70).every((x) => x.rung === a)).toBe(true);
      expect(after.slice(70).every((x) => x.which === 'b' && x.rung === u)).toBe(true);
    },
  );

  it.each(cases)(
    '%s: the search then returns u alone (u, above) at f = 0, which plays u only',
    (_n, pair, a, u) => {
      let state = initialMix();
      const play = (wanted, floorPassed) => {
        const out = nextRung({
          state,
          pair: wanted,
          f: wanted.f,
          floorPassed,
          feasibleFor: () => YES,
        });
        state = fragmentLanded(out.state, 4);
        return out.rung;
      };
      expect(play({ ...pair, f: 0.5 }, false)).toBe(u);
      expect(play({ ...pair, f: 0.5 }, true)).toBe(u);
      const alone = { a: u, b: P480, floor: true, f: 0 };
      for (let i = 0; i < 100; i++) expect(play(alone, true)).toBe(u);
      expect(a).not.toBe(u);
    },
  );

  it('a floor pair is judged without the end target, as the floor test is', () => {
    // 1,000 kbit/s on two 1,000 kbit/s rungs holds h at 200: it keeps 90 but never reaches E = 300 at the horizon.
    const low = { ...rungOf('352p', 1000), depthS: 480 };
    const high = rungOf('360p', 1000);
    const flat = [{ fromS: 0, toS: 1e9, waitS: 0, kbps: 1000 }];
    const entryFor = (rung) => entryOf(rung, flat, { waitS: 0, kbps: 1000 });
    const common = {
      entryOf: entryFor,
      lowest: entryFor(low),
      hS: 200,
      kS: 90,
      filmLeftS: 1e6,
      horizonS: 900,
    };
    expect(mixFeasibility(common)(pairOf(low, high, false))(MIN_RUN_S)).toBe(false);
    expect(mixFeasibility(common)(pairOf(low, high, true))(MIN_RUN_S)).toBe(true);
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

  describe('the b film ends exactly at the horizon', () => {
    // 360p (a, 750 kbit/s) and 480p (b, 1,000) on a flat 800 kbit/s link, depth 480: 240 s of b film takes 300 s,
    // so the b film ends at a horizon of 300 s with h 350 - 60 = 290 in hand, against E = 300.
    const flat = FLAT(800);
    const a = entryOf(P360, flat, { waitS: 0, kbps: 800 });
    const b = entryOf(P480, flat, { waitS: 0, kbps: 800 });
    const at = (extra) =>
      evaluateMix({
        a,
        b,
        lowest: a,
        hS: 350,
        kS: 180,
        filmLeftS: 1000,
        bFilmS: 240,
        horizonS: 300,
        ...extra,
      });

    it("Codex's example is infeasible: the point at the horizon is final and needs E", () => {
      const result = at({});
      expect(result.feasible).toBe(false);
      expect(result.firstFailS).toBe(300);
      const last = result.points.at(-1);
      expect(last).toMatchObject({ tS: 300, needS: 300 });
      expect(last.pS).toBeCloseTo(290, 6);
    });

    it('horizons just below and just above still fail', () => {
      expect(at({ horizonS: 299.9 }).feasible).toBe(false);
      expect(at({ horizonS: 300.1 }).feasible).toBe(false);
    });

    it('a floor pair at the boundary is not held to E', () => {
      const result = at({ floor: true });
      expect(result.feasible).toBe(true);
      expect(result.points.at(-1).needS).toBeLessThan(300);
    });

    it('when all the remaining film has been fetched the end handling is unchanged: no final point, no E', () => {
      const result = at({ filmLeftS: 590 });
      expect(result.points.some((pt) => pt.final)).toBe(false);
      expect(result.feasible).toBe(true);
    });
  });

  it('plays the b film from the film left when little is left', () => {
    const result = evaluateMix({ ...entries(2000), ...base, bFilmS: 240, filmLeftS: 220 });
    expect(result.feasible).toBe(true);
  });

  describe('the a film after the b film', () => {
    // 360p (a) gains 1.2 and 480p (b) 0.9 on 900 kbit/s: 240 s of b takes 266.7 s and costs 26.7 s of film.
    const LINK = 900;
    const dead = (from, to) => [
      { fromS: 0, toS: from, waitS: 0, kbps: LINK },
      { fromS: from, toS: to, waitS: 0, kbps: 0 },
      { fromS: to, toS: 1e9, waitS: 0, kbps: LINK },
    ];
    const est = { waitS: 0, kbps: LINK };
    const run = ({ aSupply, bSupply = aSupply, ...rest }) => {
      const a = entryOf(P360, aSupply, est);
      return evaluateMix({
        a,
        b: entryOf(P480, bSupply, est),
        lowest: a,
        horizonS: 900,
        filmLeftS: 1e6,
        ...rest,
      });
    };
    // h 400, K 290, a dead spell from 300 s to 400 s, after the b film (done at 266.7 s). The lowest rung alone ends
    // it at 360 and keeps 290; after the b film the a film reaches it 26.7 s lower, at 280 + a little.
    const SPELL = { hS: 400, kS: 290, bFilmS: 240 };

    it('is judged from the film in hand after the b film, not from h', () => {
      expect(run({ aSupply: dead(300, 400), ...SPELL, bFilmS: 0 }).feasible).toBe(true);
      const result = run({ aSupply: dead(300, 400), ...SPELL });
      expect(result.feasible).toBe(false);
      expect(result.firstFailS).toBeGreaterThan(400);
    });

    it('runs on a own list, where the dead spell is, not on the b list', () => {
      const flat = FLAT(LINK);
      expect(run({ aSupply: dead(300, 400), bSupply: flat, ...SPELL }).feasible).toBe(false);
      expect(run({ aSupply: flat, bSupply: dead(300, 400), ...SPELL }).feasible).toBe(true);
    });

    it('keeps a film to a own fragment wall time, not the b run wall time', () => {
      // a's fragment takes 3.3 s on the estimate, b's 44 s (a long first byte): the a film's first point sits under
      // M less 3.3 and over M less 44.
      const a = entryOf(P360, FLAT(LINK), est);
      const b = entryOf(P480, FLAT(LINK), { waitS: 40, kbps: LINK });
      const result = evaluateMix({
        a,
        b,
        lowest: a,
        hS: 300,
        kS: 300,
        bFilmS: 240,
        filmLeftS: 1e6,
        horizonS: 900,
      });
      expect(result.feasible).toBe(false);
      expect(result.firstFailS).toBeGreaterThan(260);
    });

    it('takes the depth a banked rung holds at the film time, after the b film', () => {
      // A banked pair: hls.js depth 150 until L = 200 s, 600 after. 240 s of the 1,000 kbit/s rung then 200 kbit/s film
      // (gain 4.5) on 900 kbit/s, and a dead spell from 350 s to 470 s: the a film has climbed far past 150 by then.
      const lowRung = { id: 'low', deltaS: 4, rateKbps: 200, depthS: 150, bankS: 800 };
      const topRung = { id: 'top', deltaS: 4, rateKbps: 1000, depthS: 150, bankS: 800 };
      const bank = { stretchInView: true, leadS: 200, frontNeedS: 600 };
      const entryBanked = (rung) => ({
        rung,
        depth: depthPlan(rung, bank),
        supply: dead(350, 470),
        estimate: est,
      });
      const a = entryBanked(lowRung);
      const result = evaluateMix({
        a,
        b: entryBanked(topRung),
        lowest: a,
        hS: 140,
        kS: 45,
        bFilmS: 240,
        filmLeftS: 1e6,
        horizonS: 900,
      });
      expect(result.feasible).toBe(true);
    });
  });

  it('the a film is cut by the film left after the b film: all the film is fetched, then no more tests', () => {
    // Link 2,000: 100 s of b film done by 50 s; the film ends at 400 s of film, so 200 s of a film follow and no more.
    const flat = FLAT(2000);
    const a = entryOf(P360, flat, { waitS: 0, kbps: 2000 });
    const b = entryOf(P480, flat, { waitS: 0, kbps: 2000 });
    const result = evaluateMix({
      a,
      b,
      lowest: a,
      hS: 100,
      kS: 90,
      bFilmS: 100,
      filmLeftS: 400,
      horizonS: 900,
    });
    // 25 landings of b and 50 of a, none after, and no test at the horizon.
    expect(result.points).toHaveLength(75);
    expect(result.points.every((pt) => pt.tS < 200)).toBe(true);
  });

  describe("the pair's own list and fragment wall time", () => {
    const flat = FLAT(900);
    const spell = [
      { fromS: 0, toS: 300, waitS: 0, kbps: 900 },
      { fromS: 300, toS: 400, waitS: 0, kbps: 0 },
      { fromS: 400, toS: 1e9, waitS: 0, kbps: 900 },
    ];
    const entries2 = {
      a: entryOf(P360, flat, { waitS: 0, kbps: 900 }),
      b: entryOf(P480, flat, { waitS: 0, kbps: 900 }),
    };
    const args = {
      ...entries2,
      lowest: entries2.a,
      hS: 400,
      kS: 290,
      filmLeftS: 1e6,
      horizonS: 900,
    };

    it('is used for both films in place of the rungs own lists', () => {
      expect(evaluateMix({ ...args, bFilmS: 240 }).feasible).toBe(true);
      expect(evaluateMix({ ...args, bFilmS: 240, pairSupply: spell }).feasible).toBe(false);
    });

    it('is used for the b film too: a spell inside the b film is seen', () => {
      const early = [
        { fromS: 0, toS: 100, waitS: 0, kbps: 900 },
        { fromS: 100, toS: 200, waitS: 0, kbps: 0 },
        { fromS: 200, toS: 1e9, waitS: 0, kbps: 900 },
      ];
      expect(evaluateMix({ ...args, bFilmS: 240, pairSupply: early }).feasible).toBe(false);
    });

    it('is used for the b film on b own list: a spell inside the b film that only b has', () => {
      const early = [
        { fromS: 0, toS: 100, waitS: 0, kbps: 900 },
        { fromS: 100, toS: 200, waitS: 0, kbps: 0 },
        { fromS: 200, toS: 1e9, waitS: 0, kbps: 900 },
      ];
      const b = entryOf(P480, early, { waitS: 0, kbps: 900 });
      const result = evaluateMix({ ...args, b, bFilmS: 240 });
      expect(result.feasible).toBe(false);
      expect(result.firstFailS).toBeLessThan(266);
    });

    it('its w stands for every keep, the a film after the b film as well', () => {
      const small = evaluateMix({ ...args, bFilmS: 240, pairW: 1 });
      const large = evaluateMix({ ...args, bFilmS: 240, pairW: 500 });
      expect(small.points[0].keepS).toBeGreaterThan(large.points[0].keepS);
      const lastSmall = small.points.at(-1);
      const lastLarge = large.points.at(-1);
      expect(lastSmall.tS).toBeGreaterThan(266.7);
      expect(lastSmall.keepS).toBeGreaterThan(lastLarge.keepS);
    });
  });
});

describe('evaluateMix, at a landing time that two paths reach with a rounding error between them', () => {
  // The lowest rung (0.3 s fragments, 0.9 s each at 100 kbit/s) lands at 0.9 × 12 and the upper rung's second fragment
  // (0.9 s of film, 5.4 s each) lands at 10.8: the same instant, the two sums a rounding error apart. The upper rung's
  // test point reads the lowest path at its own time plus `TIME_EPS_S`, so the lowest rung's landing at 10.8 counts,
  // as in `evaluateRung`.
  const low = rungOf('240p', 300, 0.3);
  const high = rungOf('480p', 600, 0.9);
  const link = { waitS: 0, kbps: 100 };
  const entries = [low, high].map((rung) => entryOf(rung, FLAT(100), link));

  it('reads the lowest path through that landing: the keep at 10.8 s is 7.1, not the 7.7 of the step before it', () => {
    const result = evaluateMix({
      a: entries[0],
      b: entries[1],
      bFilmS: 3,
      lowest: entries[0],
      hS: 20,
      kS: 45,
      filmLeftS: 1e5,
      horizonS: 12,
    });
    const point = result.points.find((pt) => Math.abs(pt.tS - 10.8) < 1e-6);

    expect(point.keepS).toBeCloseTo(7.1, 6);
  });
});
