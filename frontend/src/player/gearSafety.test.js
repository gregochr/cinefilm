import { describe, expect, it } from 'vitest';
import { simulate } from './gear.js';
import {
  abandonRemainingS,
  abandonTarget,
  forcedEntry,
  nowBranch,
  slowForAbandon,
  under45At,
} from './gearSafety.js';

// The safety net's pure rules (gearing-plan.md, decision 8): Now's branches, the lowest rung's crossing of 45 s, the
// forced mark and the abandon's remaining time.
describe("Now's branches", () => {
  // Levels 240p, 360p, 480p, 720p (the 360p level is index 1), Now's film gain at each.
  const choose = (gains, candidates = 4) => nowBranch({ gains, floorUpper: 1, candidates });

  it('takes the highest candidate Now fills at 1.5 times when 360p has that gain, 360p itself at exactly 1.5', () => {
    expect(choose([4, 1.5, 0.9, 0.4])).toBe(1);
    expect(choose([4, 2, 1.5, 0.9])).toBe(2);
    expect(choose([4, 3, 2.5, 1.5])).toBe(3);
    expect(choose([4, 3, 2.5, 1.49])).toBe(2);
    expect(choose([4, 1.5, 1.5, 0.9])).toBe(2); // exactly 1.5 counts, at 480p too
  });

  it.each([
    ['leaves out the rungs the train cap leaves out: 480p at most', [4, 3, 2.5, 1.7], 3, 2],
    [
      'takes 360p when Now fills it at all (a gain of 1) but not at 1.5 times',
      [4, 1.49, 0.9, 0.4],
      4,
      1,
    ],
    ['takes 360p at exactly a gain of 1', [4, 1, 0.5, 0.2], 4, 1],
    ['takes the lowest rung when Now does not fill 360p', [4, 0.99, 0.5, 0.2], 4, 0],
    ['takes the lowest rung on a dead link', [0, 0, 0, 0], 4, 0],
    ['takes the only rung of one candidate, whatever Now gives above it', [0.5, 4, 4, 4], 1, 0],
  ])('%s', (_name, gains, candidates, expected) => {
    expect(choose(gains, candidates)).toBe(expected);
  });
});

describe("the lowest rung's crossing of 45 s", () => {
  // A path that p(0) = 200 falls 1 s a second, with a landing of 4 s at t = 100 (p 100 before, 104 after) and none after.
  const sim = { landings: [{ tS: 100, afterS: 104 }], doneAtS: null };

  it('is now when the film in hand is already under 45', () => {
    expect(under45At({ sim, hS: 44.9, horizonS: 900 })).toBe(0);
    expect(under45At({ sim, hS: 45, horizonS: 900 })).toBe(0); // exactly 45: p is 45 now and falls under at once
  });

  it('is the film in hand over 45 when it is a little over: 45.5 s falls under in 0.5 s', () => {
    expect(under45At({ sim, hS: 45.5, horizonS: 900 })).toBeCloseTo(0.5, 9);
  });

  it('is read between landings: before the first when p falls under 45 first', () => {
    const late = { landings: [{ tS: 200, afterS: 204 }], doneAtS: null };
    expect(under45At({ sim: late, hS: 200, horizonS: 900 })).toBe(200 - 45);
  });

  it('is read after a landing from the film it left: 60 before, 64 after at t 40 falls under 45 at 40 + 64 − 45', () => {
    const lifted = { landings: [{ tS: 40, afterS: 64 }], doneAtS: null };
    expect(under45At({ sim: lifted, hS: 100, horizonS: 900 })).toBe(40 + 64 - 45);
  });

  it('is not reached at a landing that arrives at exactly 45: p is not under 45 there', () => {
    // p(t) = 145 − t is 45 at t = 100, where the landing adds its 4 s: 49, which falls under 45 at 104.
    const exact = { landings: [{ tS: 100, afterS: 49 }], doneAtS: null };
    expect(under45At({ sim: exact, hS: 145, horizonS: 900 })).toBe(100 + 49 - 45);
  });

  it('is after the last landing too, within the horizon, and null beyond it', () => {
    expect(under45At({ sim, hS: 200, horizonS: 900 })).toBe(100 + 104 - 45);
    expect(under45At({ sim, hS: 200, horizonS: 100 + 104 - 45 })).toBe(100 + 104 - 45);
    expect(under45At({ sim, hS: 200, horizonS: 100 + 104 - 45 - 1 })).toBeNull();
  });

  it('is null once all the film is fetched: the last 45 s of the film is not the net’s', () => {
    expect(under45At({ sim: { ...sim, doneAtS: 100 }, hS: 200, horizonS: 900 })).toBeNull();
  });

  it('is the crossing in a dead stretch that the simulation never lands in', () => {
    const real = simulate({
      rung: { deltaS: 4, rateKbps: 324 },
      depth: { at: () => 480, changeAfter: () => Infinity },
      supply: [
        { fromS: 0, toS: 30, waitS: 0, kbps: 972 },
        { fromS: 30, toS: 260, waitS: 0, kbps: 0 },
        { fromS: 260, toS: 900, waitS: 0, kbps: 972 },
      ],
      hS: 200,
      filmLeftS: 7000,
      horizonS: 900,
    });
    const t = under45At({ sim: real, hS: 200, horizonS: 900 });
    // 22 fragments of 4 s land by t 29.33 (3 s of film a second), then the link is dead: p is 200 + 88 − 29.33 there and
    // falls to 45 at 200 + 88 − 45, well before the first landing after the stretch (t 260).
    expect(real.landings[21].tS).toBeCloseTo(88 / 3, 6);
    expect(t).toBeCloseTo(200 + 88 - 45, 6);
  });
});

describe('forced or avoidable', () => {
  it('is forced from the plan’s crossing less the slack, to the second', () => {
    expect(forcedEntry({ sinceS: 240, under45AtS: 245, slackS: 5 })).toBe(true);
    expect(forcedEntry({ sinceS: 239.99, under45AtS: 245, slackS: 5 })).toBe(false);
    expect(forcedEntry({ sinceS: 300, under45AtS: 245, slackS: 5 })).toBe(true);
  });

  it('is avoidable when no crossing was predicted, whatever the slack', () => {
    expect(forcedEntry({ sinceS: 1000, under45AtS: null, slackS: Infinity })).toBe(false);
  });
});

describe('the abandon’s remaining time', () => {
  const reading = { nowWaitS: 8, nowKbps: 1000, kbps: 500, previousKbps: 250 };

  it('is the wait still to come, up to 10 s, plus the data left at the rate', () => {
    expect(abandonRemainingS({ ageS: 6, begun: false, reading, leftKbit: 4000 })).toBe(2 + 4);
    expect(abandonRemainingS({ ageS: 9, begun: false, reading, leftKbit: 4000 })).toBe(0 + 4);
  });

  it('bounds the wait at 10 s whatever Now’s wait: 12.5 counts as 10', () => {
    const slow = { ...reading, nowWaitS: 12.5 };
    expect(abandonRemainingS({ ageS: 6, begun: false, reading: slow, leftKbit: 4000 })).toBe(4 + 4);
  });

  it('counts the wait as 10 s when Now holds no other attempt', () => {
    const none = { ...reading, nowWaitS: null };
    expect(abandonRemainingS({ ageS: 6, begun: false, reading: none, leftKbit: 4000 })).toBe(4 + 4);
  });

  it('has no wait term once the first byte has come', () => {
    expect(abandonRemainingS({ ageS: 6, begun: true, reading, leftKbit: 4000 })).toBe(4);
  });

  it('takes the rate from Now, else the estimate, else the previous generation', () => {
    const at = (r) =>
      abandonRemainingS({ ageS: 20, begun: true, reading: { ...reading, ...r }, leftKbit: 1000 });
    expect(at({})).toBe(1);
    expect(at({ nowKbps: 0 })).toBe(2);
    expect(at({ nowKbps: 0, kbps: 0 })).toBe(4);
  });

  it('leaves the transfer out with no rate at all: the time to the first byte’s limit', () => {
    const none = { nowWaitS: null, nowKbps: 0, kbps: 0, previousKbps: 0 };
    expect(abandonRemainingS({ ageS: 6, begun: false, reading: none, leftKbit: 4000 })).toBe(4);
    expect(abandonRemainingS({ ageS: 12, begun: false, reading: none, leftKbit: 4000 })).toBe(0);
  });
});

describe('when a fragment is abandoned', () => {
  it('needs 4 s of age: 3.9 s never, 4 s yes', () => {
    expect(slowForAbandon({ ageS: 3.9, remainingS: 100, hS: 30 })).toBe(false);
    expect(slowForAbandon({ ageS: 4, remainingS: 100, hS: 30 })).toBe(true);
  });

  it('needs the remaining time over the film in hand less 20 s, strictly', () => {
    expect(slowForAbandon({ ageS: 5, remainingS: 10, hS: 30 })).toBe(false);
    expect(slowForAbandon({ ageS: 5, remainingS: 10.01, hS: 30 })).toBe(true);
    expect(slowForAbandon({ ageS: 5, remainingS: 0, hS: 19 })).toBe(true);
  });
});

describe('the abandon’s target', () => {
  it('is the highest level at or under the safety rung whose playlist is held', () => {
    expect(abandonTarget({ safety: 2, held: (i) => i <= 1 })).toBe(1);
    expect(abandonTarget({ safety: 2, held: () => true })).toBe(2);
    expect(abandonTarget({ safety: 2, held: (i) => i === 0 })).toBe(0);
  });

  it('is -1 when none is held', () => {
    expect(abandonTarget({ safety: 2, held: () => false })).toBe(-1);
  });
});
