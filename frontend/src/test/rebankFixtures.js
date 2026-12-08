// Fixtures for the re-bank decision's tests (gear-rebank-plan.md, "Worked examples"): 4 s fragments, W 0.5 s unless
// an example says otherwise. A ladder is ascending `{ rung, depth, supply, estimate }`, as the gear's step builds it.
import {
  depthPlan,
  evaluateRung,
  fragmentWallS,
  simulate,
  supplyAhead,
  trainKeepS,
} from '../player/gear.js';
import { restartSchedule } from '../player/gearRebank.js';

export const rung = (id, rateKbps, depthS = 480) => ({
  id,
  deltaS: 4,
  rateKbps,
  depthS,
  bankS: null,
});

/** The ladder of `rungs` on one estimate, every rung's supply from the same stretches. */
export function ladderOf({
  rungs,
  estimate,
  stretches = [],
  filmLeftS = 3000,
  horizonS = 900,
  kS = 180,
}) {
  return rungs.map((r) => ({
    rung: r,
    depth: depthPlan(r),
    estimate,
    supply: supplyAhead({
      estimate,
      now: null,
      nearTerm: null,
      slump: null,
      stretches,
      horizonS,
      filmLeftS,
      kS,
    }),
  }));
}

/** Banked fragments of 4 s: `[[from, to, level], ...]`. */
export const frags = (spans) =>
  spans.flatMap(([from, to, level]) => {
    const out = [];
    for (let start = from; start < to - 1e-9; start += 4)
      out.push({ start, end: start + 4, level });
    return out;
  });

/** The train ladder of examples A, B, D, E and F: 240p, 360p, 480p, and 720p above them (D 256). */
export const TRAIN_RUNGS = [
  rung('240p', 324),
  rung('360p', 700),
  rung('480p', 1220),
  rung('720p', 2840, 256),
];
export const TRAIN_ESTIMATE = { waitS: 0.5, kbps: 3000 };

/**
 * Every input of `rebankChoice` at example A: hls.js full at 480p on the train (h 480, the server's playhead at 476),
 * the gear's rung 480p, [260, 340) at 240p and [340, 400) at 360p. Override what a case changes.
 */
export function exampleA(overrides = {}) {
  const ladder = ladderOf({ rungs: TRAIN_RUNGS, estimate: TRAIN_ESTIMATE });
  return {
    auto: true,
    levelRule: 'gear',
    rebankRule: 'gear',
    ladder,
    cStar: 2,
    champagneIndex: 2,
    aboveBaseAllowed: false,
    banked: frags([
      [0, 260, 2],
      [260, 340, 0],
      [340, 400, 1],
      [400, 480, 2],
    ]),
    playheadS: 0,
    bufferedEndS: 480,
    bankedEndS: 480,
    lastStartS: 476,
    lastRequestAgeS: 4,
    inFlight: false,
    windowAgeS: 60,
    requests: [
      {
        ageS: 5,
        aheadS: 476,
        depthS: 480,
        deltaS: 4,
        wS: fragmentWallS(TRAIN_ESTIMATE, TRAIN_RUNGS[2]),
      },
    ],
    playlistReady: true,
    bankState: 'off',
    bankNeeded: false,
    safetyNet: false,
    settledForS: Infinity,
    estimateUsable: true,
    activeSeconds: 200,
    slump: false,
    nearTerm: false,
    depthCut: false,
    lastRebankEnd: null,
    rebankUnderWay: false,
    bRun: false,
    kS: 180,
    capped: true,
    filmLeftS: 3000,
    horizonS: 900,
    ...overrides,
  };
}

/** `exampleA` with a different ladder (rebuilt on the same inputs with `ladderOptions`). */
export function withLadder(ladderOptions, overrides = {}) {
  return exampleA({
    ladder: ladderOf({ rungs: TRAIN_RUNGS, estimate: TRAIN_ESTIMATE, ...ladderOptions }),
    ...overrides,
  });
}

/**
 * Example G: every rung W 1.0 s on 4,000 kbit/s, 240p at [360, 460) in a full 480p buffer, a 200 s stretch that
 * starts now (T 1,100), an uncharged cut at 360.
 */
export const G_ESTIMATE = { waitS: 1, kbps: 4000 };
export const exampleG = (overrides = {}) =>
  exampleA({
    ladder: ladderOf({
      rungs: TRAIN_RUNGS,
      estimate: G_ESTIMATE,
      stretches: [{ start: 0, end: 200, need: 200 }],
      horizonS: 1100,
    }),
    banked: frags([
      [0, 360, 2],
      [360, 460, 0],
      [460, 480, 2],
    ]),
    requests: [
      {
        ageS: 5,
        aheadS: 476,
        depthS: 480,
        deltaS: 4,
        wS: fragmentWallS(G_ESTIMATE, TRAIN_RUNGS[2]),
      },
    ],
    horizonS: 1100,
    ...overrides,
  });

/** The candidate's own simulation of a cut at `cutS` on the schedule `restartSchedule` gives, `over` overriding it. */
export function landingsOf(inputs, cutS, over = {}) {
  const entry = inputs.ladder[inputs.cStar];
  return simulate({
    rung: entry.rung,
    depth: entry.depth,
    supply: entry.supply,
    hS: cutS - inputs.playheadS,
    filmLeftS: inputs.filmLeftS,
    horizonS: inputs.horizonS,
    ...restartSchedule({ ...inputs, cutS }),
    startWallS: fragmentWallS(entry.estimate, entry.rung),
    ...over,
  });
}

/** `cutEvaluation` with the schedule's or the evaluation's options overridden (the mutants and the controls). */
export function evaluateWith(inputs, cutS, over = {}) {
  const entry = inputs.ladder[inputs.cStar];
  return evaluateRung({
    ...entry,
    lowest: inputs.ladder[0],
    hS: cutS - inputs.playheadS,
    keepFromHS: inputs.bufferedEndS - inputs.playheadS,
    ...restartSchedule({ ...inputs, cutS }),
    startWallS: fragmentWallS(entry.estimate, entry.rung),
    kS: trainKeepS(inputs.kS, inputs.capped),
    filmLeftS: inputs.filmLeftS,
    horizonS: inputs.horizonS,
    ...over,
  });
}

/** The least film in hand over an evaluation's test points. */
export const leastP = (evaluation) => Math.min(...evaluation.points.map((pt) => pt.pS));

/** Example C: a hotel (720p at 2,840 kbit/s, D 256, the pair (720p, 1080p) above 480p), K 90, a full 480p buffer. */
export const C_RUNGS = [
  rung('240p', 324),
  rung('480p', 1220),
  rung('720p', 2840, 256),
  rung('1080p', 5000, 130),
];
export const C_ESTIMATE = { waitS: 0.5, kbps: 4800 };
export const exampleC = (over = {}) =>
  exampleA({
    ladder: ladderOf({ rungs: C_RUNGS, estimate: C_ESTIMATE, kS: 90 }),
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
