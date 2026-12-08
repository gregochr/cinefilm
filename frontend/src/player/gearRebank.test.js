import { describe, expect, it } from 'vitest';
import { evaluateRung, fragmentWallS } from './gear.js';
import {
  REBANK_GAP_S,
  REBANK_MIN_GAIN_S,
  REBANK_SETTLE_S,
  cutOf,
  heldPlan,
  idleReason,
  lossCheck,
  rebankChoice,
  restartSchedule,
  cutEvaluation,
} from './gearRebank.js';
import {
  G_ESTIMATE,
  TRAIN_ESTIMATE,
  TRAIN_RUNGS,
  exampleA,
  exampleG,
  frags,
  ladderOf,
  landingsOf,
  leastP,
  rung,
  withLadder,
} from '../test/rebankFixtures.js';

const near = (actual, expected, digits = 6) => expect(actual).toBeCloseTo(expected, digits);
const w480 = fragmentWallS(TRAIN_ESTIMATE, TRAIN_RUNGS[2]); // 0.5 + 4 * 1,220 / 3,000

describe('worked example A: the train, the main case', () => {
  it('flushes at 300 with U 100 and F 180, the restart charged', () => {
    expect(rebankChoice(exampleA())).toEqual({
      cutS: 300,
      lowS: 100,
      flushS: 180,
      chargeS: 20,
      allFetched: false,
    });
  });

  it('its least test point is the first landing: 300 less the restart and two fragments, not under K', () => {
    const evaluation = cutEvaluation(exampleA(), 300);
    expect(evaluation.feasible).toBe(true);
    near(w480, 0.5 + (4 * 1220) / 3000);
    near(leastP(evaluation), 300 - (20 + 2 * w480)); // about 275.7
    expect(leastP(evaluation)).toBeGreaterThanOrEqual(180);
    expect(evaluation.points.at(-1)).toMatchObject({ final: true, pS: 480 }); // at T, p = D >= E 300
  });

  it('two restarts, the 45th landing at about 117.8 s, D at about 340 s and no third', () => {
    const inputs = exampleA();
    const { landings } = landingsOf(inputs, 300);
    const gaps = landings.map((l, i) => (i ? l.tS - landings[i - 1].tS : 0));
    expect(gaps.flatMap((g, i) => (g > 10 ? [i] : []))).toEqual([45, 90]);
    near(landings[44].tS, 20 + 46 * w480); // restart, the start's fragment, then 45 fragments
    near(landings[44].tS, 117.8, 1);
    near(landings.find((l) => l.afterS >= 480 - 1e-9).tS, 338.6, 1);
    // The 180 s are back about 117.8 s after the flush, h then about 362.
    near(landings[44].afterS, 362, 0);
  });
});

describe('worked example B: a known stretch ahead', () => {
  const stretched = () => withLadder({ stretches: [{ start: 120, end: 350, need: 230 }] });

  it('refuses with keep: p after the 230 s stretch is about 128, under K 180', () => {
    expect(rebankChoice(stretched())).toEqual({ no: 'keep' });
    const evaluation = cutEvaluation(stretched(), 300);
    expect(evaluation.feasible).toBe(false);
    const failing = evaluation.points.find((pt) => !pt.ok);
    expect(failing.tS).toBeGreaterThan(350);
    near(failing.pS, 128, -1);
    expect(failing.pS).toBeLessThan(failing.keepS);
    expect(failing.keepS).toBe(180);
  });

  it('without the flush the gear keeps 480p at the stretch', () => {
    const inputs = stretched();
    const entry = inputs.ladder[2];
    const alone = evaluateRung({
      ...entry,
      lowest: inputs.ladder[0],
      hS: 480,
      kS: 180,
      filmLeftS: 3000,
      horizonS: 900,
    });
    expect(alone.feasible).toBe(true);
  });
});

describe('worked example C: a hotel, 720p, a pair (aboveBaseAllowed)', () => {
  const rungs = [
    rung('240p', 324),
    rung('480p', 1220),
    rung('720p', 2840, 256),
    rung('1080p', 5000, 130),
  ];
  const estimate = { waitS: 0.5, kbps: 4800 };
  const hotel = (over = {}) => {
    const ladder = ladderOf({ rungs, estimate, kS: 90 });
    return exampleA({
      ladder,
      cStar: 2,
      champagneIndex: 1,
      banked: [...frags([[0, 476, 1]]), { start: 476, end: 478, level: 1 }],
      bufferedEndS: 478,
      bankedEndS: 478,
      lastStartS: 474,
      requests: [],
      windowAgeS: 30,
      kS: 90,
      capped: false,
      aboveBaseAllowed: true,
      ...over,
    });
  };
  const w720 = fragmentWallS(estimate, rungs[2]); // 0.5 + 4 * 2,840 / 4,800 = 2.867

  it('flushes at 228 from 720p with U = F = 250 and a restart charged', () => {
    near(w720, 2.8667, 3);
    expect(rebankChoice(hotel())).toEqual({
      cutS: 228,
      lowS: 250,
      flushS: 250,
      chargeS: 20,
      allFetched: false,
    });
  });

  it('refuses it above480 with aboveBaseAllowed false (the default)', () => {
    expect(rebankChoice(hotel({ aboveBaseAllowed: false }))).toEqual({ no: 'above480' });
  });

  it('charges no further restart: p reaches D = 256 on the 45th landing, the very landing a restart falls due', () => {
    const inputs = hotel();
    const { landings } = landingsOf(inputs, 228);
    const gaps = landings.slice(1).map((l, i) => l.tS - landings[i].tS);
    expect(gaps.every((g) => g < 10)).toBe(true); // no 20 s pause after the first
    near(landings[44].tS, 20 + 46 * w720, 6);
    near(landings[44].tS, 152, 0); // about 151.9 s after the flush
    expect(landings[44].afterS).toBeGreaterThanOrEqual(256 - 1e-9);
    expect(landings[43].afterS).toBeLessThan(256);
    // The least point is about 202.3, not under K 90.
    near(leastP(cutEvaluation(hotel(), 228)), 228 - (20 + 2 * w720), 6);
    near(leastP(cutEvaluation(hotel(), 228)), 202.3, 0);
  });
});

describe('worked example D: not worth it', () => {
  it('a single 4 s 360p fragment at [320, 324) is under the 30 s gain', () => {
    const inputs = exampleA({
      banked: frags([
        [0, 320, 2],
        [320, 324, 1],
        [324, 480, 2],
      ]),
    });
    expect(cutOf(inputs)).toMatchObject({ cutS: 320, lowS: 4 });
    expect(rebankChoice(inputs)).toEqual({ no: 'small' });
  });
});

describe('worked example E: better film after the patch', () => {
  it('a 720p fragment span at [420, 440) in the flushed range refuses it', () => {
    const inputs = exampleA({
      banked: frags([
        [0, 260, 2],
        [260, 340, 0],
        [340, 400, 1],
        [400, 420, 2],
        [420, 440, 3],
        [440, 480, 2],
      ]),
    });
    expect(rebankChoice(inputs)).toEqual({ no: 'better' });
  });
});

describe('worked example F: the end of the film', () => {
  const ending = (over = {}) =>
    exampleA({
      ladder: ladderOf({
        rungs: TRAIN_RUNGS,
        estimate: TRAIN_ESTIMATE,
        filmLeftS: 380,
        horizonS: 380,
      }),
      banked: frags([
        [0, 312, 2],
        [312, 380, 1],
      ]),
      bufferedEndS: 380,
      bankedEndS: 380,
      lastStartS: 376,
      requests: [],
      windowAgeS: 0, // all fetched: the window does not matter
      inFlight: true,
      filmLeftS: 380,
      horizonS: 380,
      ...over,
    });
  const w240 = fragmentWallS(TRAIN_ESTIMATE, TRAIN_RUNGS[0]);

  it('flushes at 312, an end-of-film re-bank marked allFetched, uncharged', () => {
    expect(rebankChoice(ending())).toEqual({
      cutS: 312,
      lowS: 68,
      flushS: 68,
      chargeS: 0,
      allFetched: true,
    });
  });

  it('keeps min(K, film left): its least point is about 307.8, the start fragment included', () => {
    const evaluation = cutEvaluation(ending(), 312);
    expect(evaluation.feasible).toBe(true);
    near(leastP(evaluation), 312 - 2 * w480); // the start's fragment and the first one, no restart
    near(leastP(evaluation), 307.75, 2);
  });

  it('the server still holds the film (312 >= 376 + 4 - 120): the first further restart falls due after 64 s of film', () => {
    expect(restartSchedule({ ...ending(), cutS: 312 })).toMatchObject({
      chargeS: 0,
      firstRestartFilmS: 64,
    });
  });

  it('passes the loss check: M-prime is about 312 less the lowest rung own w twice', () => {
    const check = lossCheck(ending(), 312);
    expect(check.lost).toBe(false);
    near(check.mPrimeS, 312 - 2 * w240, 6);
    near(check.mPrimeS, 310.1, 1);
  });

  it('is idle when all is fetched even with a fragment in flight', () => {
    expect(idleReason(ending())).toBeNull();
  });
});

describe('worked example G: the keep stays the pre-flush keep', () => {
  const g = exampleG();
  const entry = g.ladder[2];
  const w240 = fragmentWallS(G_ESTIMATE, TRAIN_RUNGS[0]); // 1.324
  const w480g = fragmentWallS(G_ESTIMATE, TRAIN_RUNGS[2]); // 2.22

  it('is an uncharged cut at 360 with U 100 and its first further restart after 116 s of film', () => {
    expect(cutOf(g)).toMatchObject({ cutS: 360, lowS: 100 });
    expect(restartSchedule({ ...g, cutS: 360 })).toMatchObject({
      chargeS: 0,
      firstRestartFilmS: 116,
    });
  });

  it('refuses with keep: the failing point keeps 180 and p is about 155.6', () => {
    expect(rebankChoice(g)).toEqual({ no: 'keep' });
    const evaluation = cutEvaluation(g, 360);
    const failing = evaluation.points.find((pt) => !pt.ok);
    near(failing.pS, 360 - 200 - 2 * w480g, 6); // the stretch's end, the start's w, the first fragment
    near(failing.pS, 155.6, 1);
    expect(failing.keepS).toBe(180);
    near(180 - failing.pS, 24.4, 1);
  });

  it('five further restarts and p first at D at about 831 s', () => {
    const { landings } = landingsOf(g, 360);
    const gaps = landings.map((l, i) => (i ? l.tS - landings[i - 1].tS : 0));
    expect(gaps.filter((x) => x > 15)).toHaveLength(5);
    near(landings.find((l) => l.afterS >= 480 - 1e-9).tS, 831, 0);
    expect(cutEvaluation(g, 360).points.at(-1)).toMatchObject({ final: true, pS: 480 });
  });

  it('the mutant that ignores keepFromHS keeps about 156.5 and is refused by 0.9 s: the keep is what shows it', () => {
    const mutant = evaluateRung({
      ...entry,
      lowest: g.ladder[0],
      hS: 360, // no keepFromHS: the lowest path is simulated from h-prime, uncharged
      ...restartSchedule({ ...g, cutS: 360 }),
      startWallS: w480g,
      kS: 180,
      filmLeftS: 3000,
      horizonS: 1100,
    });
    const failing = mutant.points.find((pt) => !pt.ok);
    expect(mutant.feasible).toBe(false); // the verdict alone does not show the bug
    near(failing.keepS, Math.min(180, 360 - 200 - w240 - w480g), 6);
    near(failing.keepS, 156.5, 1);
    near(failing.keepS - failing.pS, 0.9, 1);
    const real = cutEvaluation(g, 360).points.find((pt) => !pt.ok);
    expect(real.keepS).toBe(180); // asserting the keep fails the mutant
    expect(failing.keepS).toBeLessThan(180);
  });

  it('lossCheck says loss: M-prime is about 157.4 under keep_h 180, and m-prime under min(K, m)', () => {
    const check = lossCheck(g, 360);
    expect(check).toMatchObject({ lost: true, why: 'path' });
    near(check.mPrimeS, 360 - 200 - 2 * w240, 6);
    near(check.mPrimeS, 157.4, 1);
    near(check.mS, 480 - 200 - w240, 6); // the path from h pays no start fragment
    expect(check.mPrimeS).toBeLessThan(Math.min(180, check.mS));
  });
});

describe('lossCheck', () => {
  it('passes A (M-prime about 278.1), C (about 206.5) and F (about 310.1)', () => {
    const a = lossCheck(exampleA(), 300);
    expect(a).toMatchObject({ lost: false, why: null, failS: null });
    near(a.mPrimeS, 278.1, 1);
    expect(a.mPrimeS).toBeGreaterThanOrEqual(180);
  });

  it('passes C with the hotel ladder', () => {
    const rungs = [rung('240p', 324), rung('480p', 1220), rung('720p', 2840, 256)];
    const estimate = { waitS: 0.5, kbps: 4800 };
    const inputs = exampleA({
      ladder: ladderOf({ rungs, estimate, kS: 90 }),
      cStar: 2,
      bufferedEndS: 478,
      lastStartS: 474,
      kS: 90,
      capped: false,
    });
    const check = lossCheck(inputs, 228);
    expect(check.lost).toBe(false);
    near(check.mPrimeS, 206.5, 0);
  });

  // The lowest rung's path from h' against the keep from the path from h, on a two-rung ladder: a stretch ahead
  // brings the film in hand down, and h' (the cut) brings it down further.
  const stretched = (start, len, over = {}) =>
    exampleA({
      ladder: ladderOf({
        rungs: [rung('240p', 324), rung('480p', 1220)],
        estimate: TRAIN_ESTIMATE,
        stretches: [{ start, end: start + len, need: len }],
        horizonS: 1800,
      }),
      cStar: 1,
      horizonS: 1800,
      ...over,
    });

  it('fails on the path alone: M-prime under keep_h at the first test point, m-prime not under min(K, m)', () => {
    const check = lossCheck(stretched(200, 360), 150);
    expect(check.lost).toBe(true);
    expect(check.why).toBe('path');
    expect(check.mPrimeS).toBeGreaterThanOrEqual(Math.min(180, check.mS)); // the second condition passes
    near(check.failS, 21.864, 3); // the first landing, 150 - 20 - 2 fragments of the lowest rung
  });

  it('fails on min alone: m-prime 179.1 under min(K, m) = 180 though never under the keep', () => {
    const check = lossCheck(stretched(150, 300), 250);
    expect(check).toMatchObject({ lost: true, why: 'min', failS: null });
    expect(check.mPrimeS).toBeLessThan(180);
    expect(check.mPrimeS).toBeGreaterThan(check.mS - 4); // within a fragment of the pre-flush minimum
    near(check.mPrimeS, 179.068, 3);
    near(check.mS, 181.068, 3);
  });

  it('the first point against the keep: 0.06 s under K is lost, at or over it is not', () => {
    // No stretch: the keep is K 180; the first point is the cut less 20 s and two fragments of the lowest rung.
    const first = (cutS) =>
      180 + (cutS - (180 + 20 + 2 * fragmentWallS(TRAIN_ESTIMATE, TRAIN_RUNGS[0])));
    expect(first(201.9)).toBeGreaterThan(180);
    expect(lossCheck(stretched(2000, 100), 201.8)).toMatchObject({ lost: true, why: 'path' });
    expect(lossCheck(stretched(2000, 100), 201.9)).toMatchObject({ lost: false });
  });

  it('passes when m-prime is at the pre-flush minimum', () => {
    expect(lossCheck(stretched(200, 300), 250)).toMatchObject({ lost: false });
  });

  it('is applied by rebankChoice after keep: a slower lowest rung refuses with loss though the candidate keeps', () => {
    const stretches = [{ start: 40, end: 140, need: 100 }];
    const [low] = ladderOf({
      rungs: [TRAIN_RUNGS[0]],
      estimate: { waitS: 0.5, kbps: 500 },
      stretches,
    });
    const rest = ladderOf({ rungs: TRAIN_RUNGS, estimate: TRAIN_ESTIMATE, stretches }).slice(1);
    const inputs = exampleA({ ladder: [low, ...rest] });
    expect(cutEvaluation(inputs, 300).feasible).toBe(true);
    expect(lossCheck(inputs, 300).lost).toBe(true);
    expect(rebankChoice(inputs)).toEqual({ no: 'loss' });
  });
});

describe('the cut', () => {
  const floorS = 300; // E at 480p: min(300, 480 - 30)
  const base = (banked, over = {}) => exampleA({ banked, ...over });

  it('skips a fragment starting at playhead + E - 0.1 and takes one at exactly + E', () => {
    const early = [
      { start: floorS - 0.1, end: floorS + 3.9, level: 0 },
      ...frags([[floorS + 3.9, 480, 2]]),
    ];
    expect(cutOf(base(early)).cutS).toBeNull();
    const exact = [{ start: floorS, end: floorS + 4, level: 0 }, ...frags([[floorS + 4, 480, 2]])];
    expect(cutOf(base(exact))).toMatchObject({ cutS: floorS, lowS: 4 });
  });

  it('measures the floor from the playhead', () => {
    const banked = [
      ...frags([[300, 380, 0]]),
      ...frags([[400, 420, 0]]),
      ...frags([[420, 480, 2]]),
    ];
    expect(cutOf(base(banked, { playheadS: 100 })).cutS).toBe(400); // 100 + 300: the 240p before it stays
  });

  it('takes U of 29.9 as too small and 30 as enough', () => {
    expect(REBANK_MIN_GAIN_S).toBe(30);
    const six = frags([[300, 324, 0]]); // 24 s of 240p
    const small = [
      ...six,
      { start: 324, end: 329.9, level: 0 },
      { start: 329.9, end: 480, level: 2 },
    ];
    expect(cutOf(base(small)).lowS).toBeCloseTo(29.9, 6);
    expect(rebankChoice(base(small))).toEqual({ no: 'small' });
    const enough = [...six, { start: 324, end: 330, level: 0 }, { start: 330, end: 480, level: 2 }];
    expect(cutOf(base(enough)).lowS).toBe(30);
    expect(rebankChoice(base(enough))).toMatchObject({ cutS: 300, lowS: 30 });
  });

  it('is independent of the order the fragments were banked in', () => {
    const ordered = exampleA();
    const shuffled = { ...ordered, banked: [...ordered.banked].reverse() };
    expect(cutOf(shuffled)).toEqual(cutOf(ordered));
    expect(rebankChoice(shuffled)).toEqual(rebankChoice(ordered));
  });

  it('counts only fragments in [cut, buffered end) and ignores film past the buffered end', () => {
    const inputs = exampleA({ banked: [...exampleA().banked, ...frags([[480, 520, 3]])] });
    expect(cutOf(inputs)).toMatchObject({ lowS: 100, better: false });
  });

  it('refuses a 240p and a 352p target by id, and a target above 480p unless allowed', () => {
    const ids = [rung('240p', 324), rung('360p', 700), rung('480p', 1220)];
    const make = (id, cStar) => {
      const rungs = [rung(id, 324), ...ids.slice(1)];
      return exampleA({ ladder: ladderOf({ rungs, estimate: TRAIN_ESTIMATE }), cStar });
    };
    expect(rebankChoice(make('240p', 0))).toEqual({ no: 'floor' });
    expect(rebankChoice(make('352p', 0))).toEqual({ no: 'floor' });
    // A non-floor rung at the same place is not refused by id (here: nothing low below it).
    expect(rebankChoice(make('300p', 0))).toEqual({ no: 'nolow' });
  });

  it('refuses when there is no low film at or after the floor', () => {
    expect(rebankChoice(exampleA({ banked: frags([[0, 480, 2]]) }))).toEqual({ no: 'nolow' });
  });
});

describe('idleReason', () => {
  const w = fragmentWallS(TRAIN_ESTIMATE, TRAIN_RUNGS[2]);
  const request = (aheadS, over = {}) => ({
    ageS: 10,
    aheadS,
    depthS: 480,
    deltaS: 4,
    wS: w,
    ...over,
  });
  const idle = (over) => idleReason({ ...exampleA(), ...over });

  it('takes a window of top-ups begun at D - delta - w and refuses one begun 0.1 s under', () => {
    expect(idle({ requests: [request(480 - 4 - w)] })).toBeNull();
    expect(idle({ requests: [request(480 - 4 - w - 0.1)] })).toBe('busy');
    expect(idle({ requests: [request(480), request(480 - 4 - w - 0.1)] })).toBe('busy');
  });

  it('reads each request against its own level', () => {
    expect(idle({ requests: [request(252 - 4 - w, { depthS: 252 })] })).toBeNull();
    expect(idle({ requests: [request(252 - 4 - w - 0.1, { depthS: 252 })] })).toBe('busy');
  });

  it('ignores a request older than 30 s', () => {
    expect(idle({ requests: [request(100, { ageS: 30.1 })] })).toBeNull();
    expect(idle({ requests: [request(100, { ageS: 30 })] })).toBe('busy');
  });

  it('refuses a window younger than 30 s and takes one of exactly 30 s', () => {
    expect(idle({ windowAgeS: 29.9 })).toBe('busy');
    expect(idle({ windowAgeS: 30 })).toBeNull();
  });

  it('takes a window with no request at all', () => {
    expect(idle({ requests: [] })).toBeNull();
    expect(idle({ requests: undefined })).toBeNull();
  });

  it('refuses a fragment in flight', () => {
    expect(idle({ inFlight: true })).toBe('busy');
  });

  it('refuses when the banked end is outside the island tolerance and takes it inside', () => {
    expect(idle({ bankedEndS: 479.4, islandToleranceS: 0.5 })).toBe('island');
    expect(idle({ bankedEndS: 479.5, islandToleranceS: 0.5 })).toBeNull();
    expect(idle({ bankedEndS: 480.6 })).toBe('island'); // the default is the hole size, 0.5 s
    expect(idle({ bankedEndS: 480.5 })).toBeNull();
  });

  it('takes all fetched with h under D, and marks it (see example F)', () => {
    const fetched = {
      filmLeftS: 380,
      bufferedEndS: 380,
      bankedEndS: 380,
      inFlight: true,
      windowAgeS: 0,
    };
    expect(idle({ ...fetched, requests: [request(10)] })).toBeNull();
    expect(idle({ ...fetched, bufferedEndS: 379.4, bankedEndS: 379.4 })).toBe('busy');
    expect(idle({ ...fetched, bufferedEndS: 379.5, bankedEndS: 379.5 })).toBeNull();
  });

  it('refuses playlist when the target level is not loaded', () => {
    expect(idle({ playlistReady: false })).toBe('playlist');
    expect(idle({ playlistReady: false, inFlight: true })).toBe('busy');
  });

  it('reaches rebankChoice as busy, island and playlist', () => {
    expect(rebankChoice(exampleA({ inFlight: true }))).toEqual({ no: 'busy' });
    expect(rebankChoice(exampleA({ bankedEndS: 470 }))).toEqual({ no: 'island' });
    expect(rebankChoice(exampleA({ playlistReady: false }))).toEqual({ no: 'playlist' });
  });
});

describe('each gate of decision 5 refuses on its own', () => {
  const cases = [
    ['notAuto', { auto: false }],
    ['levelRule', { levelRule: 'caps' }],
    ['levelRule', { levelRule: 'floor' }],
    ['rebankRule', { rebankRule: 'off' }],
    ['bank', { bankState: 'on' }],
    ['bank', { bankState: 'turningOff' }],
    ['bank', { bankState: 'releasing' }],
    ['needed', { bankNeeded: true }],
    ['net', { safetyNet: true }],
    ['estimate', { estimateUsable: false }],
    ['slump', { slump: true }],
    ['nearTerm', { nearTerm: true }],
    ['depthCut', { depthCut: true }],
    ['underway', { rebankUnderWay: true }],
    ['brun', { bRun: true }],
  ];
  it.each(cases)('%s', (reason, over) => {
    expect(rebankChoice(exampleA(over))).toEqual({ no: reason });
    expect(rebankChoice(exampleA())).toMatchObject({ cutS: 300 });
  });

  it('refuses on evidence at 179.9 s of active time and passes at 180', () => {
    expect(rebankChoice(exampleA({ activeSeconds: 179.9 }))).toEqual({ no: 'evidence' });
    expect(rebankChoice(exampleA({ activeSeconds: 180 }))).toMatchObject({ cutS: 300 });
  });

  it('refuses within 60 s of the net, a start, a seek, a reconnect or a rebuild: 59.9 and 60', () => {
    expect(REBANK_SETTLE_S).toBe(60);
    expect(rebankChoice(exampleA({ settledForS: 59.9 }))).toEqual({ no: 'settle' });
    expect(rebankChoice(exampleA({ settledForS: 60 }))).toMatchObject({ cutS: 300 });
    expect(rebankChoice(exampleA({ settledForS: 0 }))).toEqual({ no: 'settle' });
  });

  describe('the gap', () => {
    it.each(['done', 'cut', 'reconnect', 'rebuild', 'net'])(
      'after a %s end: 299.9 and 300',
      (how) => {
        expect(REBANK_GAP_S).toBe(300);
        expect(rebankChoice(exampleA({ lastRebankEnd: { agoS: 299.9, how } }))).toEqual({
          no: 'gap',
        });
        expect(rebankChoice(exampleA({ lastRebankEnd: { agoS: 300, how } }))).toMatchObject({
          cutS: 300,
        });
      },
    );

    it('leaves none after a seek', () => {
      expect(rebankChoice(exampleA({ lastRebankEnd: { agoS: 0, how: 'seek' } }))).toMatchObject({
        cutS: 300,
      });
    });
  });

  it('refuses a floor rung by id and a target above 480p unless allowed', () => {
    const rungs = [...TRAIN_RUNGS];
    const hotel = exampleA({
      ladder: ladderOf({ rungs, estimate: TRAIN_ESTIMATE }),
      cStar: 3,
      champagneIndex: 2,
    });
    expect(rebankChoice(hotel)).toEqual({ no: 'above480' });
    expect(rebankChoice({ ...hotel, aboveBaseAllowed: true }).no).not.toBe('above480');
  });

  it('uses the train K of 180, not the estimate K: capped raises 90 to 180', () => {
    const stretches = [{ start: 80, end: 230, need: 150 }];
    const inputs = withLadder({ stretches, kS: 90 }, { kS: 90, capped: false });
    expect(rebankChoice(inputs)).toMatchObject({ cutS: 300 }); // against K 90 it holds
    expect(rebankChoice({ ...inputs, capped: true })).toEqual({ no: 'keep' }); // against the train's 180 it does not
    const failing = cutEvaluation({ ...inputs, capped: true }, 300).points.find((pt) => !pt.ok);
    expect(failing.keepS).toBe(180);
  });

  it('passes a train K of 180 over an estimate K above it', () => {
    const failing = cutEvaluation(
      withLadder({ stretches: [{ start: 80, end: 230, need: 150 }] }, { kS: 200, capped: true }),
      300,
    ).points.find((pt) => !pt.ok);
    expect(failing.keepS).toBe(200);
  });
});

describe('the order of the reasons', () => {
  const pairs = [
    ['notAuto', { auto: false }, 'levelRule', { levelRule: 'caps' }],
    ['levelRule', { levelRule: 'caps' }, 'rebankRule', { rebankRule: 'off' }],
    ['rebankRule', { rebankRule: 'off' }, 'busy', { inFlight: true }],
    ['busy', { inFlight: true }, 'island', { bankedEndS: 470 }],
    ['island', { bankedEndS: 470 }, 'playlist', { playlistReady: false }],
    ['playlist', { playlistReady: false }, 'bank', { bankState: 'on' }],
    ['bank', { bankState: 'on' }, 'needed', { bankNeeded: true }],
    ['needed', { bankNeeded: true }, 'net', { safetyNet: true }],
    ['net', { safetyNet: true }, 'settle', { settledForS: 0 }],
    ['settle', { settledForS: 0 }, 'estimate', { estimateUsable: false }],
    ['estimate', { estimateUsable: false }, 'evidence', { activeSeconds: 0 }],
    ['evidence', { activeSeconds: 0 }, 'slump', { slump: true }],
    ['slump', { slump: true }, 'nearTerm', { nearTerm: true }],
    ['nearTerm', { nearTerm: true }, 'depthCut', { depthCut: true }],
    ['depthCut', { depthCut: true }, 'gap', { lastRebankEnd: { agoS: 1, how: 'done' } }],
    ['gap', { lastRebankEnd: { agoS: 1, how: 'done' } }, 'underway', { rebankUnderWay: true }],
    ['underway', { rebankUnderWay: true }, 'brun', { bRun: true }],
  ];
  it.each(pairs)('%s comes before %s', (first, firstOver, second, secondOver) => {
    expect(rebankChoice(exampleA({ ...firstOver, ...secondOver }))).toEqual({ no: first });
    expect(rebankChoice(exampleA({ ...firstOver, ...secondOver }))).not.toEqual({ no: second });
  });

  it('brun comes before floor, floor before nolow, above480 before nolow', () => {
    const floorLadder = ladderOf({
      rungs: [rung('240p', 324), ...TRAIN_RUNGS.slice(1)],
      estimate: TRAIN_ESTIMATE,
    });
    expect(rebankChoice(exampleA({ ladder: floorLadder, cStar: 0, bRun: true }))).toEqual({
      no: 'brun',
    });
    expect(rebankChoice(exampleA({ ladder: floorLadder, cStar: 0 }))).toEqual({ no: 'floor' });
    const hotel = exampleA({ cStar: 3, champagneIndex: 2, banked: frags([[0, 480, 3]]) });
    expect(rebankChoice(hotel)).toEqual({ no: 'above480' });
  });

  it('nolow before better, better before small, small before keep, keep before loss', () => {
    // better and small together: a 4 s low fragment and a 720p one.
    const both = exampleA({
      banked: frags([
        [0, 320, 2],
        [320, 324, 1],
        [324, 400, 3],
        [400, 480, 2],
      ]),
    });
    expect(rebankChoice(both)).toEqual({ no: 'better' });
    // small and keep together: G's stretch with 12 s of low film.
    const g = exampleG({
      banked: frags([
        [0, 360, 2],
        [360, 372, 0],
        [372, 480, 2],
      ]),
    });
    expect(rebankChoice(g)).toEqual({ no: 'small' });
    // keep and loss together: G itself fails both.
    expect(rebankChoice(exampleG())).toEqual({ no: 'keep' });
    expect(lossCheck(exampleG(), 360).lost).toBe(true);
  });
});

describe('heldPlan', () => {
  const hold = { index: 2, rateKbps: 1220 };

  it('writes c* for a single-rung plan rising above it while held', () => {
    expect(heldPlan({ a: 3, b: null, f: 0, rateKbps: 2840 }, hold)).toEqual({
      a: 2,
      b: null,
      f: 0,
      rateKbps: 1220,
    });
  });

  it('writes c* for a pair rising while held', () => {
    expect(heldPlan({ a: 3, b: 4, f: 0.4, rateKbps: 3500, floor: false }, hold)).toEqual({
      a: 2,
      b: null,
      f: 0,
      rateKbps: 1220,
      floor: false,
    });
  });

  it('leaves a pair whose a is c* to holdA', () => {
    const pair = { a: 2, b: 3, f: 0.3, rateKbps: 1800 };
    expect(heldPlan(pair, hold)).toBe(pair);
  });

  it('lets a fall pass through', () => {
    const fall = { a: 1, b: 2, f: 0.2, rateKbps: 900 };
    expect(heldPlan(fall, hold)).toBe(fall);
  });

  it('leaves the plan unchanged when nothing is held', () => {
    const plan = { a: 3, b: null, f: 0, rateKbps: 2840 };
    expect(heldPlan(plan, null)).toBe(plan);
    expect(heldPlan(plan, undefined)).toBe(plan);
  });
});
