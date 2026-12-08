import { describe, expect, it } from 'vitest';
import { fragmentLanded, initialMix, nextRung } from './gearMix.js';

// `holdA` on `nextRung` (gear-rebank-plan.md, decision 2): while the re-bank's refill is held at the pair's a, the
// run state changes only by a fall. Rungs as in gearMix.test.js.
const rungOf = (id, rateKbps, deltaS = 4) => ({ id, deltaS, rateKbps, depthS: 480, bankS: null });
const P240 = rungOf('240p', 500);
const P360 = rungOf('360p', 750);
const P480 = rungOf('480p', 1000);
const P720 = rungOf('720p', 2000);
const pairOf = (a, b, floor = false, f = 0.5) => ({ a, b, floor, f });
const PAIR_480 = pairOf(P360, P480);
const NEXT = pairOf(P480, P720);
const LOWER = pairOf(P240, P360);
const FLOOR = pairOf(P240, P360, true);
const FEASIBLE = () => () => true;

// A state in a run of `phase`, `runS` seconds of film long, on `pair` (as the mix leaves it between fragments).
const inRun = (phase, runS, pair = PAIR_480) => ({
  pair,
  hold: null,
  phase,
  runS,
  pending: null,
  bPlayedS: 240,
});
// An a-run that is complete: without the hold the next fragment starts a b-run.
const READY = inRun('a', Infinity);

describe('holdA: the refill stays at a', () => {
  it('without it the ready state starts a b-run; with it the answer is a and the state stays', () => {
    const free = nextRung({ state: READY, pair: PAIR_480, feasibleFor: FEASIBLE });
    expect(free.which).toBe('b');
    expect(free.state).toMatchObject({ phase: 'b', runS: 0 });
    const held = nextRung({ state: READY, pair: PAIR_480, feasibleFor: FEASIBLE, holdA: true });
    expect(held.which).toBe('a');
    expect(held.rung).toBe(P360);
    expect(held.state).toEqual(READY);
  });

  it('never starts a b-run however much film lands', () => {
    let state = initialMix();
    for (let i = 0; i < 200; i++) {
      const out = nextRung({ state, pair: PAIR_480, feasibleFor: FEASIBLE, holdA: true });
      expect(out.which).toBe('a');
      expect(out.state.phase).toBe('a');
      state = fragmentLanded(out.state, 4);
    }
    // The state went on with the film (the engine adds the refill's landings only when it chooses to).
    expect(state.runS).toBe(Infinity);
  });

  it('the first call on the initial state adopts the pair and still answers a', () => {
    const out = nextRung({
      state: initialMix(),
      pair: PAIR_480,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    expect(out.which).toBe('a');
    expect(out.state).toMatchObject({ pair: PAIR_480, phase: 'a' });
  });

  it('a b-run under way is left as it is: a is answered, the run does not advance or end', () => {
    const state = inRun('b', 100);
    const out = nextRung({ state, pair: PAIR_480, feasibleFor: () => () => false, holdA: true });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P360);
    expect(out.state).toEqual(state);
  });

  it('the same pair again takes its latest share f and nothing else changes', () => {
    const out = nextRung({
      state: inRun('a', 100),
      pair: { ...PAIR_480, f: 0.3 },
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    expect(out.state).toEqual({ ...inRun('a', 100), pair: { ...PAIR_480, f: 0.3 } });
  });
});

describe('holdA: a fall runs, a rise is refused', () => {
  it('a fall resets to a fresh a-run of the lower pair and answers its a, even from a b-run', () => {
    const out = nextRung({
      state: inRun('b', 100),
      pair: LOWER,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P240);
    expect(out.state).toMatchObject({ pair: LOWER, phase: 'a', runS: 0, pending: null });
  });

  it('a rise leaves the pair and the state, and answers the pair in force a', () => {
    for (const state of [inRun('a', 100), inRun('b', 100), READY]) {
      const out = nextRung({ state, pair: NEXT, feasibleFor: FEASIBLE, holdA: true });
      expect(out.which).toBe('a');
      expect(out.rung).toBe(P360);
      expect(out.state).toEqual(state);
      expect(out.state.pair).toBe(PAIR_480);
    }
  });

  it('a pair of the same rates under other ids is not a fall: refused too', () => {
    const twin = pairOf({ ...P360, id: '360p-alt' }, { ...P480, id: '480p-alt' });
    const out = nextRung({
      state: inRun('a', 100),
      pair: twin,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    expect(out.state.pair).toBe(PAIR_480);
  });

  it('without the hold the same rise is taken as always (a fresh a-run in an a-run)', () => {
    const out = nextRung({ state: inRun('a', 100), pair: NEXT, feasibleFor: FEASIBLE });
    expect(out.state).toMatchObject({ pair: NEXT, phase: 'a', runS: 0 });
  });

  it('on clearing, the next call goes on from the state as left', () => {
    const held = nextRung({ state: READY, pair: PAIR_480, feasibleFor: FEASIBLE, holdA: true });
    const free = nextRung({ state: held.state, pair: PAIR_480, feasibleFor: FEASIBLE });
    expect(free.which).toBe('b');
    expect(free.state).toMatchObject({ phase: 'b', runS: 0 });
    // A refused rise is taken at the first call after the hold, from the state left.
    const refused = nextRung({
      state: inRun('a', 100),
      pair: NEXT,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    const taken = nextRung({ state: refused.state, pair: NEXT, feasibleFor: FEASIBLE });
    expect(taken.state).toMatchObject({ pair: NEXT, phase: 'a', runS: 0 });
    // A fall set the state; clearing goes on from it.
    const fell = nextRung({
      state: inRun('b', 100),
      pair: LOWER,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    const after = nextRung({ state: fell.state, pair: LOWER, feasibleFor: FEASIBLE });
    expect(after.state).toMatchObject({ pair: LOWER, phase: 'a', runS: 0 });
  });
});

describe('holdA: the floor pair', () => {
  it('whose floor test has passed still answers its b, steady', () => {
    const state = inRun('a', 100, FLOOR);
    const out = nextRung({
      state,
      pair: FLOOR,
      floorPassed: true,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    expect(out.which).toBe('b');
    expect(out.rung).toBe(P360);
    expect(out.state).toMatchObject({ phase: 'a', runS: Infinity });
  });

  it('with its test not passed it is held at a like any pair', () => {
    const state = inRun('a', 100, FLOOR);
    const out = nextRung({
      state,
      pair: FLOOR,
      floorPassed: false,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P240);
    expect(out.state).toEqual(state);
  });

  it('a rise to the floor pair is refused, so its passed test does not return b', () => {
    const state = inRun('a', 100, pairOf(P240, P360));
    const rise = pairOf(P360, P480, true);
    const out = nextRung({
      state,
      pair: rise,
      floorPassed: true,
      feasibleFor: FEASIBLE,
      holdA: true,
    });
    expect(out.which).toBe('a');
    expect(out.rung).toBe(P240);
    expect(out.state).toEqual(state);
  });
});
