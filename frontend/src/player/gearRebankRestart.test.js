import { describe, expect, it } from 'vitest';
import { fragmentWallS, simulate } from './gear.js';
import {
  EXPIRY_MARGIN_S,
  REBANK_EXPIRY_S,
  REBANK_RESTART_S,
  cutEvaluation,
  lossCheck,
  rebankChoice,
  restartSchedule,
  serverPlayhead,
} from './gearRebank.js';
import {
  G_ESTIMATE,
  TRAIN_ESTIMATE,
  TRAIN_RUNGS,
  evaluateWith,
  exampleA,
  exampleG,
  frags,
  ladderOf,
  landingsOf,
  leastP,
  withLadder,
} from '../test/rebankFixtures.js';

// The restart schedule the decision charges (gear-rebank-plan.md, decision 2 and "What the server does"): which cuts
// are charged, the further restarts, the start's fragment and the session's expiry, each seen through `rebankChoice`,
// `cutEvaluation` or the candidate's own landings. A charged cut passes `chargeS` = REBANK_RESTART_S with
// `firstRestartFilmS` 180 (the same schedule as `firstRestartFilmS` 0, tested below).
const near = (actual, expected, digits = 6) => expect(actual).toBeCloseTo(expected, digits);
const w480 = fragmentWallS(TRAIN_ESTIMATE, TRAIN_RUNGS[2]);
const gapsOf = (landings) => landings.map((l, i) => (i ? l.tS - landings[i - 1].tS : 0));
const schedule = (over, cutS) => restartSchedule({ ...exampleA(over), cutS });

describe('the constants', () => {
  it('names the expiry threshold as the server expiry less the margin', () => {
    expect(REBANK_RESTART_S).toBe(20);
    expect(EXPIRY_MARGIN_S).toBe(60);
    expect(REBANK_EXPIRY_S).toBe(540);
  });
});

describe('which cuts are charged', () => {
  it('charges x = lastStart + delta - 120.1 and not lastStart + delta - 120', () => {
    // lastStart 476 and delta 4: the edge is 360.
    expect(schedule({}, 476 + 4 - 120.1)).toMatchObject({ chargeS: 20, firstRestartFilmS: 180 });
    expect(schedule({}, 476 + 4 - 120)).toMatchObject({ chargeS: 0, firstRestartFilmS: 116 });
  });

  it('reads delta from the target rung', () => {
    const longer = { ...exampleA(), cStar: 2 };
    longer.ladder = longer.ladder.map((l, i) =>
      i === 2 ? { ...l, rung: { ...l.rung, deltaS: 6 } } : l,
    );
    expect(restartSchedule({ ...longer, cutS: 476 + 6 - 120.1 }).chargeS).toBe(20);
    expect(restartSchedule({ ...longer, cutS: 476 + 6 - 120 }).chargeS).toBe(0);
  });

  it('charges whatever x once the last request is 540 s old, and not at 539.9', () => {
    expect(schedule({ lastRequestAgeS: 539.9 }, 360)).toMatchObject({ chargeS: 0 });
    expect(schedule({ lastRequestAgeS: 540 }, 360)).toMatchObject({
      chargeS: 20,
      firstRestartFilmS: 180,
    });
    expect(schedule({ lastRequestAgeS: 540 }, 470)).toMatchObject({
      chargeS: 20,
      firstRestartFilmS: 180,
    });
    expect(schedule({ lastRequestAgeS: 0 }, 300)).toMatchObject({ chargeS: 20 });
  });

  it('passes the schedule the simulation takes: the restart cost, the 180 s step and the expiry', () => {
    expect(schedule({}, 300)).toEqual({
      restartS: 20,
      chargeS: 20,
      firstRestartFilmS: 180,
      restartEveryFilmS: 180,
      expiryS: 540,
      lastRequestAgeS: 4,
    });
  });

  it('is the same schedule as a first restart at film 0 with no charge', () => {
    const inputs = exampleA();
    const viaCharge = landingsOf(inputs, 300);
    const viaFirst = landingsOf(inputs, 300, { chargeS: 0, firstRestartFilmS: 0 });
    expect(viaFirst.landings).toEqual(viaCharge.landings);
    expect(viaFirst.points).toEqual(viaCharge.points);
  });

  it('returns the charge in the result: 20 charged, 0 uncharged', () => {
    expect(rebankChoice(exampleA())).toMatchObject({ chargeS: 20 });
    expect(rebankChoice(exampleA({ lastStartS: 360 }))).toMatchObject({ cutS: 300, chargeS: 0 });
  });

  it('is feasible without the charge and refused with it', () => {
    // A stretch from 30 s to 140 s: the cut's 20 s charge takes the first point after it under K.
    const stretches = [{ start: 30, end: 140, need: 110 }];
    const charged = withLadder({ stretches });
    const uncharged = { ...charged, lastStartS: 360 }; // 300 >= 360 + 4 - 120: the server holds the film
    expect(restartSchedule({ ...uncharged, cutS: 300 }).chargeS).toBe(0);
    expect(rebankChoice(uncharged)).toMatchObject({ cutS: 300, chargeS: 0 });
    expect(rebankChoice(charged)).toEqual({ no: 'keep' });
    near(leastP(cutEvaluation(uncharged, 300)) - leastP(cutEvaluation(charged, 300)), 22.48, 1);
  });
});

describe('the further restarts', () => {
  it('the first falls due on the landing that brings the film fetched to 180: the 45th', () => {
    const { landings } = landingsOf(exampleA(), 300);
    const gaps = gapsOf(landings);
    near(landings[44].tS, 20 + 46 * w480); // the restart, the start's fragment, 45 fragments
    near(gaps[45], REBANK_RESTART_S + w480); // the 46th landing waits for the restart
    expect(gaps.slice(1, 45).every((g) => Math.abs(g - w480) < 1e-9)).toBe(true);
    near(landings[44].afterS - landings[44].beforeS, 4);
  });

  it('then one every 180 s of film', () => {
    const { landings } = landingsOf(exampleA(), 300);
    const waits = gapsOf(landings).flatMap((g, i) => (g > 10 ? [i] : []));
    expect(waits).toEqual([45, 90]);
  });

  it('none after p first reaches D: it falls in a stretch and climbs again, no restart', () => {
    const stretches = [{ start: 400, end: 520, need: 120 }];
    const inputs = withLadder({ stretches });
    const { landings } = landingsOf(inputs, 300);
    const reached = landings.find((l) => l.afterS >= 480 - 1e-9);
    near(reached.tS, 338.6, 1);
    const after = landings.filter((l) => l.tS > reached.tS);
    const long = gapsOf(after).filter((g) => g > 10);
    expect(long).toHaveLength(1); // only the stretch itself
    expect(long[0]).toBeGreaterThan(100);
    expect(long[0]).toBeLessThan(130); // no 20 s restart added to it
    expect(after.at(-1).tS).toBeGreaterThan(520 + 100); // it climbed again, 180 s of film more than once
  });

  it('is refused with one more 20 s after the first 180 s of film, feasible with the first charge alone', () => {
    // A stretch from 140 s (just after the 45th landing's pause) of 170 s.
    const inputs = withLadder({ stretches: [{ start: 140, end: 310, need: 170 }] });
    expect(rebankChoice(inputs)).toEqual({ no: 'keep' });
    const alone = evaluateWith(inputs, 300, {
      firstRestartFilmS: Infinity,
      restartEveryFilmS: Infinity,
    });
    expect(alone.feasible).toBe(true);
    expect(leastP(alone) - leastP(cutEvaluation(inputs, 300))).toBeGreaterThan(20);
  });

  it('an uncharged cut: its first further restart falls after min(lastStart, oldEnd) - x of film', () => {
    // x = 360, lastStart 476: the stopped run's end lies at 476 at the earliest, so 116 s of film.
    const inputs = withLadder({ stretches: [{ start: 80, end: 310, need: 230 }] });
    expect(schedule({}, 360).firstRestartFilmS).toBe(116);
    const late = evaluateWith(inputs, 360, { firstRestartFilmS: 180 }); // x + 180: the charged cut's rule
    expect(late.feasible).toBe(true);
    expect(cutEvaluation(inputs, 360).feasible).toBe(false); // the rule's 116
    const banked = frags([
      [0, 360, 2],
      [360, 400, 0],
      [400, 480, 2],
    ]);
    expect(rebankChoice({ ...inputs, banked })).toEqual({ no: 'keep' });
  });

  it('an uncharged cut takes min(lastStart, oldEnd): a server run past the buffered end counts to the end', () => {
    expect(restartSchedule({ ...exampleA({ lastStartS: 500 }), cutS: 400 }).firstRestartFilmS).toBe(
      80,
    );
    expect(restartSchedule({ ...exampleA({ lastStartS: 500 }), cutS: 400 }).chargeS).toBe(0);
  });

  it('an uncharged cut at or after the stopped run end restarts at once (first restart film 0)', () => {
    const inputs = exampleA({ lastStartS: 400, bufferedEndS: 480 });
    const { chargeS, firstRestartFilmS } = restartSchedule({ ...inputs, cutS: 400 });
    expect([chargeS, firstRestartFilmS]).toEqual([0, 0]);
    expect(landingsOf(inputs, 400).landings[0].tS).toBeCloseTo(20 + 2 * w480, 6);
  });

  it('a restart reaches lastStart back to the requested segment: the cut is then uncharged', () => {
    // The mirror of the server's playhead: lastStart 476, then a restart at segment 300 sets it to 300.
    const reset = serverPlayhead({ lastStartS: 476, requestStartS: 300, restarted: true });
    expect(reset).toBe(300);
    expect(restartSchedule({ ...exampleA({ lastStartS: 476 }), cutS: 300 }).chargeS).toBe(20);
    expect(restartSchedule({ ...exampleA({ lastStartS: reset }), cutS: 300 }).chargeS).toBe(0);
  });
});

describe('serverPlayhead (the server follows requests)', () => {
  it('moves forward to any newer segment', () => {
    expect(serverPlayhead({ lastStartS: 100, requestStartS: 104 })).toBe(104);
    expect(serverPlayhead({ lastStartS: 100, requestStartS: 500 })).toBe(500);
  });

  it('stays on the same segment and on a request up to 2 minutes behind', () => {
    expect(serverPlayhead({ lastStartS: 100, requestStartS: 100 })).toBe(100);
    expect(serverPlayhead({ lastStartS: 300, requestStartS: 180 })).toBe(300);
  });

  it('goes back only to a request more than 2 minutes behind', () => {
    expect(serverPlayhead({ lastStartS: 300, requestStartS: 179.9 })).toBe(179.9);
    expect(serverPlayhead({ lastStartS: 300, requestStartS: 180 })).toBe(300);
  });

  it('goes to the requested segment on every restart, backwards included', () => {
    expect(serverPlayhead({ lastStartS: 300, requestStartS: 290, restarted: true })).toBe(290);
    expect(serverPlayhead({ lastStartS: 300, requestStartS: 400, restarted: true })).toBe(400);
  });
});

describe('the start fragment goes through the landing', () => {
  it('a stretch starting 0.1 s in costs the candidate the full w, not 0.1 s', () => {
    const wG = fragmentWallS(G_ESTIMATE, TRAIN_RUNGS[2]); // 2.22 on G's link
    const inputs = exampleG({
      ladder: ladderOf({
        rungs: TRAIN_RUNGS,
        estimate: G_ESTIMATE,
        stretches: [{ start: 0.1, end: 200, need: 199.9 }],
        horizonS: 1100,
      }),
    });
    const withStart = evaluateWith(inputs, 360);
    const without = evaluateWith(inputs, 360, { startWallS: 0 });
    near(without.points[0].pS - withStart.points[0].pS, wG, 6);
    near(wG, 2.22, 2);
    expect(wG - 0.1).toBeGreaterThan(2);
  });

  it('is charged on both h-prime simulations and never on the path from h', () => {
    const g = exampleG();
    const wLow = fragmentWallS(G_ESTIMATE, TRAIN_RUNGS[0]);
    const check = lossCheck(g, 360);
    near(check.mPrimeS, 360 - 200 - 2 * wLow); // the start's fragment and the first, on the lowest rung
    near(check.mS, 480 - 200 - wLow); // the path from h pays the first fragment only
    near(leastP(cutEvaluation(g, 360)), 360 - 200 - 2 * fragmentWallS(G_ESTIMATE, TRAIN_RUNGS[2]));
  });

  it('charges the restarts on the candidate only: the keep from h stays K, a charged lowest would lower it', () => {
    const stretches = [{ start: 0, end: 285, need: 285 }];
    const inputs = withLadder({ stretches, horizonS: 1200 }, { horizonS: 1200 });
    const real = cutEvaluation(inputs, 300);
    const failing = real.points.find((pt) => !pt.ok);
    expect(real.feasible).toBe(false);
    expect(failing.keepS).toBe(180); // M from h is 194, so the keep is K
    const lowest = inputs.ladder[0];
    const chargedLowest = simulate({
      rung: lowest.rung,
      depth: lowest.depth,
      supply: lowest.supply,
      hS: 480,
      filmLeftS: 3000,
      horizonS: 1200,
      ...schedule({ horizonS: 1200 }, 300),
      startWallS: fragmentWallS(lowest.estimate, lowest.rung),
    });
    const lowered = evaluateWith(inputs, 300, { lowSim: chargedLowest });
    expect(lowered.points.find((pt) => !pt.ok).keepS).toBeLessThan(180);
  });
});

describe('the session expiry', () => {
  const dead = (start, end) => ({ start, end, need: end - start });
  const uncharged = (stretch, over = {}) =>
    withLadder({ stretches: [stretch], horizonS: 2000 }, { horizonS: 2000, ...over });

  it('a 200 s span starting now charges the first fetch after it when the last request is 340 s old', () => {
    const base = (age) => evaluateWith(uncharged(dead(0, 200), { lastRequestAgeS: age }), 360);
    near(base(339.9).points[0].pS - base(340).points[0].pS, REBANK_RESTART_S, 6);
    near(base(4).points[0].pS, base(339.9).points[0].pS, 6);
  });

  it('a fetch begun on live supply just before a span and landing after it: charged at 540 s from its send', () => {
    // The start's fragment is sent at 0 on live supply; the span runs from 0.1 s to e.
    const landing = (end) => evaluateWith(uncharged(dead(0.1, end)), 360).points[0].pS;
    near(landing(539.9) - landing(540), REBANK_RESTART_S + 0.1, 6);
    near(landing(520) - landing(520.1), 0.1, 6); // no charge below 540
  });

  it('an expiry charge is still made after p reached D', () => {
    const inputs = uncharged(dead(400, 1000));
    const withExpiry = landingsOf(inputs, 300).landings;
    const without = landingsOf(inputs, 300, { expiryS: Infinity }).landings;
    const first = (ls) => ls.find((l) => l.tS > 1000);
    near(first(withExpiry).tS - first(without).tS, REBANK_RESTART_S, 6);
    expect(withExpiry.find((l) => l.afterS >= 480 - 1e-9).tS).toBeLessThan(400); // D was reached first
  });

  it('a span right after a restart pause: charged when it ends 540 s after the restart fell due', () => {
    const due = landingsOf(exampleA(), 300).landings[44].tS; // the 45th landing: the restart falls due
    const after = (spanS) => {
      const inputs = uncharged(dead(due + 20, due + 20 + spanS));
      return landingsOf(inputs, 300).landings[45].tS;
    };
    near(after(520) - after(519.9), 0.1 + REBANK_RESTART_S, 6);
    near(after(519.9) - after(519.8), 0.1, 6); // under 540 s the span only moves the landing
  });

  it('charges nothing when the supply is never live again after the span', () => {
    const inputs = uncharged(dead(100, 1e6));
    expect(landingsOf(inputs, 300).landings.every((l) => l.tS < 100)).toBe(true);
  });
});
