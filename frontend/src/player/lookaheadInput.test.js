import { describe, expect, it } from 'vitest';
import { BANK_ARM_WITHIN_S } from './hlsjsEngine.js';
import { matchFix } from './trackMatch.js';
import { ARM_WITHIN_S, LAPSE_MS, NEXT_WITHIN_S, createLookaheadInput } from './lookaheadInput.js';

// Made-up track due east along 0.5 N, a point every 10 s and 0.001 degrees (about 111 m) apart.
const points = Array.from({ length: 400 }, (_, k) => ({
  latitude: 0.5,
  longitude: -20 + k * 0.001,
  courseDeg: 90,
  t: k * 10,
}));
const track = (stretches) => ({ points, stretches });
const fixAt = (t, courseDeg = 90) => ({
  latitude: 0.5,
  longitude: -20 + (t / 10) * 0.001,
  courseDeg,
  speedMps: 11,
  ageS: 0,
});
const slowFix = (t, ageS = 0) => ({ ...fixAt(t), speedMps: 2, ageS });
const T0 = 1_000_000;
const sec = (s) => T0 + s * 1000;

/** Feeds one fix through the real matcher, as the player will, and notes the result. */
function feed(li, tracks, fix, nowMs, last = null) {
  const result = matchFix(tracks, fix, last);
  li.noteMatch(result, fix, tracks, nowMs);
  return result;
}

/** An input object that matched a fix at `along` seconds on the track at time T0. */
function matched(tracks, along, courseDeg = 90) {
  const li = createLookaheadInput();
  const result = feed(li, tracks, fixAt(along, courseDeg), T0);
  expect(result.fresh).toBe(true);
  return li;
}

const begun = (need, timeToStretch) => ({ need, timeToStretch, stretchBegun: true });
const ahead = (need, timeToStretch) => ({ need, timeToStretch, stretchBegun: false });

describe('constants', () => {
  it('pin the plan and the engine', () => {
    expect(LAPSE_MS).toBe(300_000);
    expect(ARM_WITHIN_S).toBe(BANK_ARM_WITHIN_S);
    expect(NEXT_WITHIN_S).toBe(1200);
  });
});

describe('lapse', () => {
  const tracks = [track([{ from: 1000, to: 1500, need: 600 }])];

  it('is null with no fresh match ever', () => {
    expect(createLookaheadInput().input(T0)).toBeNull();
  });

  it('is null when only a result with no match was noted', () => {
    const li = createLookaheadInput();
    li.noteMatch({ match: null, fresh: false }, fixAt(500), tracks, T0);
    li.noteMatch({ match: null, fresh: false }, slowFix(500), tracks, T0);
    expect(li.input(T0)).toBeNull();
  });

  it('holds at exactly 300 s and lapses just over', () => {
    const li = matched(tracks, 500);
    expect(li.input(sec(300))).toEqual(ahead(600, 200));
    expect(li.input(sec(300) + 1)).toBeNull();
  });

  it('is not refreshed by a result that is not fresh', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, fixAt(500, 0), sec(200)); // off the line's heading: no match
    expect(li.input(sec(300) + 1)).toBeNull();
  });

  it('is refreshed by a later fresh match', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, fixAt(600), sec(200));
    expect(li.input(sec(400))).toEqual(ahead(600, 200));
  });
});

describe('the held match keeps its own tracks', () => {
  it('ignores a swapped map on a result that is not fresh', () => {
    const tracks = [track([{ from: 1000, to: 1500, need: 600 }])];
    const li = matched(tracks, 500);
    const swapped = [];
    expect(() => feed(li, swapped, fixAt(500, 0), sec(10))).not.toThrow();
    expect(() =>
      li.noteMatch({ match: null, fresh: false }, fixAt(500), swapped, sec(10)),
    ).not.toThrow();
    expect(li.input(sec(10))).toEqual(ahead(600, 490));
  });

  it('takes the new map with a fresh match', () => {
    const li = matched([track([{ from: 1000, to: 1500, need: 600 }])], 500);
    const next = [track([{ from: 900, to: 950, need: 300 }])];
    feed(li, next, fixAt(500), sec(10));
    expect(li.input(sec(10))).toEqual(ahead(300, 400));
  });
});

describe('advancing between fixes', () => {
  const tracks = [track([{ from: 1000, to: 1500, need: 600 }])];

  it('reduces the time to the stretch by the seconds since the match', () => {
    const li = matched(tracks, 500);
    expect(li.input(T0)).toEqual(ahead(600, 500));
    expect(li.input(sec(30.5))).toEqual(ahead(600, 469.5));
  });

  it('sets stretchBegun the moment the time reaches 0', () => {
    const li = matched(tracks, 980);
    expect(li.input(sec(20) - 1)).toEqual(ahead(600, expect.closeTo(0.001, 6)));
    expect(li.input(sec(20))).toEqual(begun(600, 0));
    expect(li.input(sec(30))).toEqual(begun(600, -10));
  });

  it('keeps a stretch already begun at the match at 0 or below', () => {
    const li = matched(tracks, 1200);
    expect(li.input(T0)).toEqual(begun(600, 0));
    expect(li.input(sec(5))).toEqual(begun(600, -5));
  });
});

describe('a train stopped on the line', () => {
  const tracks = [track([{ from: 1000, to: 1500, need: 600 }])];

  it('stays inside a stretch for ten minutes, with no lapse', () => {
    const li = matched(tracks, 1100);
    for (let s = 30; s <= 600; s += 30) feed(li, tracks, slowFix(1100), sec(s));
    expect(li.input(sec(600))).toEqual(begun(600, -30));
  });

  it('is not passed when stopped just before the stretch end', () => {
    const li = matched(tracks, 1480);
    feed(li, tracks, slowFix(1480), sec(10));
    feed(li, tracks, slowFix(1480), sec(40));
    expect(li.input(sec(500))).toBeNull(); // 300 s since the last answer: lapsed
    expect(li.input(sec(340))).toEqual(begun(600, -10)); // still there, end 10 s ahead
  });

  it('freezes the time to a stretch still ahead', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(20));
    expect(li.input(sec(20))).toEqual(ahead(600, 480));
    expect(li.input(sec(200))).toEqual(ahead(600, 480));
  });

  it('advances again from the frozen value when moving again', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(20));
    feed(li, tracks, fixAt(500, 0), sec(200)); // moving, but off the line's heading
    expect(li.input(sec(200))).toEqual(ahead(600, 480));
    expect(li.input(sec(210))).toEqual(ahead(600, 470));
    expect(li.input(sec(320) + 1)).toBeNull(); // the move did not refresh the lapse (last answer at 20 s)
  });

  it('resumes from when a moving fix says the train moved', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(20));
    feed(li, tracks, { ...fixAt(500, 0), ageS: 50 }, sec(200)); // moving since 150 s
    expect(li.input(sec(210))).toEqual(ahead(600, 420));
  });

  it('never resumes from before the last time the train was seen stopped', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(100));
    feed(li, tracks, { ...fixAt(500, 0), ageS: 50 }, sec(120)); // 70 s: before the stop seen at 100 s
    expect(li.input(sec(130))).toEqual(ahead(600, 370));
  });

  it('survives a slow fix at exactly 300 s, frozen', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(300));
    expect(li.input(sec(400))).toEqual(ahead(600, 200));
  });

  it('does not survive a slow fix just past 300 s', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(300) + 1);
    expect(li.input(sec(400))).toBeNull();
  });

  it('never counts a moment twice when the freeze was clamped to the match', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500, 50), sec(30)); // stopped before the match: frozen at the match, 0 s
    feed(li, tracks, { ...fixAt(500, 0), ageS: 40 }, sec(35)); // moving since -5 s: before the freeze point
    expect(li.input(sec(35))).toEqual(ahead(600, 465)); // 35 s of wall time since the match, no more
  });

  it('keeps the latest stop seen across several slow fixes', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(20));
    feed(li, tracks, slowFix(500), sec(100));
    feed(li, tracks, { ...fixAt(500, 0), ageS: 60 }, sec(110)); // moving since 50 s, but stopped at 100 s
    expect(li.input(sec(110))).toEqual(ahead(600, 470));
  });

  it('does not lower the latest stop seen with an older slow fix', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(100));
    feed(li, tracks, slowFix(500, 60), sec(110)); // dates to 50 s: older than the stop seen at 100 s
    feed(li, tracks, { ...fixAt(500, 0), ageS: 60 }, sec(120)); // moving since 60 s, but stopped at 100 s
    expect(li.input(sec(120))).toEqual(ahead(600, 380));
  });

  it('resets on the next fresh match', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(20));
    feed(li, tracks, fixAt(520), sec(200));
    expect(li.input(sec(210))).toEqual(ahead(600, 470));
  });

  it('does not freeze, or refresh, on a fix too old', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500, 61), sec(20));
    expect(li.input(sec(100))).toEqual(ahead(600, 400));
    expect(li.input(sec(300) + 1)).toBeNull();
  });

  it('freezes only until its own last answer: a stale fix in the stop extends nothing', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(20));
    feed(li, tracks, slowFix(500, 61), sec(200));
    expect(li.input(sec(320))).toEqual(ahead(600, 480));
    expect(li.input(sec(320) + 1)).toBeNull();
  });

  it('counts a fix of exactly 60 s old as in date', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500, 60), sec(20));
    // The train stopped 60 s before the fix, i.e. before any advance: frozen at the match itself.
    expect(li.input(sec(100))).toEqual(ahead(600, 500));
    expect(li.input(sec(320))).toEqual(ahead(600, 500));
  });

  it('freezes at the time the train stopped, not when the fix arrived', () => {
    const near = [track([{ from: 1000, to: 1500, need: 600 }])];
    const li = matched(near, 1480); // the stretch ends in 20 s
    feed(li, near, slowFix(1480, 50), sec(30));
    expect(li.input(sec(30))).toEqual(begun(600, 0));
    expect(li.input(sec(200))).toEqual(begun(600, 0));
  });

  it('never freezes earlier than the advance already made', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, fixAt(500, 0), sec(10)); // moving, off the map: nothing changes
    feed(li, tracks, slowFix(500, 0), sec(40));
    feed(li, tracks, fixAt(500, 0), sec(60)); // resumes from 40 s
    feed(li, tracks, slowFix(500, 50), sec(70)); // stopped at 70 - 50 = 20 s: before the 40 s already reached
    expect(li.input(sec(70))).toEqual(ahead(600, 460));
  });

  it('is not brought back by a slow fix once lapsed', () => {
    const li = matched(tracks, 500);
    expect(li.input(sec(300) + 1)).toBeNull();
    feed(li, tracks, slowFix(500), sec(400));
    expect(li.input(sec(400))).toBeNull();
    expect(li.input(sec(500))).toBeNull();
    feed(li, tracks, fixAt(520), sec(500)); // a fresh match does
    expect(li.input(sec(500))).toEqual(ahead(600, 480));
  });

  describe('the speed threshold, with an off-map fix in date', () => {
    const offMap = (speedMps) => ({ ...fixAt(500, 0), speedMps });

    it('freezes and answers just under 5 m/s', () => {
      const li = matched(tracks, 500);
      feed(li, tracks, offMap(4.99), sec(100));
      expect(li.input(sec(200))).toEqual(ahead(600, 400));
      expect(li.input(sec(400))).toEqual(ahead(600, 400));
      expect(li.input(sec(400) + 1)).toBeNull();
    });

    it.each([5, 5.01])('neither freezes nor answers at %s m/s', (speed) => {
      const li = matched(tracks, 500);
      feed(li, tracks, offMap(speed), sec(100));
      expect(li.input(sec(200))).toEqual(ahead(600, 300));
      expect(li.input(sec(300) + 1)).toBeNull();
    });
  });
});

describe('the stretch passing', () => {
  const tracks = [
    track([
      { from: 1000, to: 1100, need: 600 },
      { from: 2000, to: 2200, need: 900 },
    ]),
  ];

  it('still holds when its end is reached, and is passed just below', () => {
    const li = matched(tracks, 1000);
    expect(li.input(sec(100))).toEqual(begun(900, -100));
    expect(li.input(sec(100) + 1)).toEqual(ahead(900, expect.closeTo(899.999, 6)));
  });

  it('is null when no later stretch exists', () => {
    const only = [track([{ from: 1000, to: 1100, need: 600 }])];
    const li = matched(only, 1000);
    expect(li.input(sec(100))).not.toBeNull();
    expect(li.input(sec(100) + 1)).toBeNull();
  });

  it('is null when there is no stretch ahead at all', () => {
    const none = [track([])];
    expect(matched(none, 500).input(T0)).toBeNull();
  });
});

describe('the need inside a stretch', () => {
  const two = (fromB) => [
    track([
      { from: 1000, to: 1100, need: 600 },
      { from: fromB, to: fromB + 100, need: 900 },
    ]),
  ];

  it('is the larger of the stretch and one starting at exactly 1200 s', () => {
    const tracks = two(2250);
    expect(matched(tracks, 1050).input(T0)).toEqual(begun(900, 0));
  });

  it('leaves out one starting at 1201 s', () => {
    const tracks = two(2251);
    expect(matched(tracks, 1050).input(T0)).toEqual(begun(600, 0));
  });

  it('counts the next stretch from now, as time passes', () => {
    const tracks = two(2260);
    const li = matched(tracks, 1050);
    expect(li.input(sec(10) - 1)).toEqual(begun(600, expect.closeTo(-9.999, 6)));
    expect(li.input(sec(10))).toEqual(begun(900, -10));
  });

  it('keeps the smaller need when the next stretch asks for less', () => {
    const tracks = [
      track([
        { from: 1000, to: 1100, need: 600 },
        { from: 1500, to: 1600, need: 300 },
      ]),
    ];
    expect(matched(tracks, 1050).input(T0)).toEqual(begun(600, 0));
  });

  it('is the stretch own need before it begins, whatever follows', () => {
    const tracks = two(1200);
    expect(matched(tracks, 500).input(T0)).toEqual(ahead(600, 500));
  });
});

describe('the 30 minute window', () => {
  it('gives input at 1800 s away', () => {
    const tracks = [track([{ from: 2300, to: 2500, need: 600 }])];
    expect(matched(tracks, 500).input(T0)).toEqual(ahead(600, 1800));
  });

  it('gives none at 1801 s away', () => {
    const tracks = [track([{ from: 2301, to: 2500, need: 600 }])];
    expect(matched(tracks, 500).input(T0)).toBeNull();
  });
});

describe('several tracks and a reversed track', () => {
  it('takes the soonest of two tracks giving the same stretch at different times', () => {
    const tracks = [
      track([{ from: 1200, to: 1700, need: 700 }]),
      track([{ from: 1000, to: 1500, need: 600 }]),
    ];
    expect(matched(tracks, 500).input(T0)).toEqual(ahead(600, 500));
  });

  it('counts down the track for a train going against it', () => {
    const tracks = [track([{ from: 300, to: 400, need: 450 }])];
    const li = matched(tracks, 1000, 270);
    expect(li.input(T0)).toEqual(ahead(450, 600));
    expect(li.input(sec(100))).toEqual(ahead(450, 500));
  });
});

describe('the advance, over random fixes', () => {
  // Seeded, so every run is the same.
  const rng = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const far = [track([{ from: 4000, to: 4200, need: 600 }])];

  /** Runs 200 random fixes; returns the worst advance beyond wall time, and the worst drop in the advance. */
  function run(seed, maxAgeS) {
    const next = rng(seed);
    const li = createLookaheadInput();
    let nowMs = T0;
    let fresh = null; // when the last fresh match was made, and its time to the stretch
    let prev = null;
    let over = -Infinity;
    let drop = -Infinity;
    for (let i = 0; i < 200; i += 1) {
      nowMs += Math.round(next() * 40_000) + 1000;
      const kind = next();
      const base =
        kind < 0.4 ? fixAt(2000 + next() * 1000) : kind < 0.7 ? slowFix(2500) : fixAt(2500, 0);
      const fix = { ...base, ageS: Math.floor(next() * (maxAgeS + 1)) };
      const result = matchFix(far, fix);
      li.noteMatch(result, fix, far, nowMs);
      if (result.fresh) {
        fresh = { atMs: nowMs, to: 4000 - result.match.places[0].along };
        prev = null;
      }
      const out = fresh === null ? null : li.input(nowMs);
      if (out === null) {
        prev = null;
        continue;
      }
      const advance = fresh.to - out.timeToStretch;
      over = Math.max(over, advance - (nowMs - fresh.atMs) / 1000);
      if (prev !== null) drop = Math.max(drop, prev - advance);
      prev = advance;
    }
    return { over, drop };
  }

  it('never exceeds the wall time since the match, whatever the ages', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      expect(run(seed, 60).over).toBeLessThanOrEqual(1e-9);
    }
  });

  it('never decreases when no fix is dated before the previous read', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      expect(run(seed, 0).drop).toBeLessThanOrEqual(1e-9);
    }
  });
});

describe('stretches', () => {
  const tracks = [
    track([
      { from: 1000, to: 1500, need: 600 },
      { from: 3000, to: 3200, need: 900 },
    ]),
  ];
  const entry = (start, end, need, duration, isBegun = false) => ({
    start,
    end,
    need,
    duration,
    begun: isBegun,
  });

  it('is null with no answer ever, and with only a result with no match', () => {
    const li = createLookaheadInput();
    expect(li.stretches(T0)).toBeNull();
    li.noteMatch({ match: null, fresh: false }, fixAt(500), tracks, T0);
    expect(li.stretches(T0)).toBeNull();
  });

  it('lists every stretch ahead, including ones far beyond 30 minutes, falling with time', () => {
    const li = matched(tracks, 500);
    expect(li.stretches(T0)).toEqual([entry(500, 1000, 600, 500), entry(2500, 2700, 900, 200)]);
    expect(li.stretches(sec(100))).toEqual([
      entry(400, 900, 600, 500),
      entry(2400, 2600, 900, 200),
    ]);
  });

  it('marks a stretch begun with start 0, and drops it once passed', () => {
    const near = [
      track([
        { from: 1000, to: 1100, need: 600 },
        { from: 1500, to: 1600, need: 900 },
      ]),
    ];
    const li = matched(near, 900);
    expect(li.stretches(sec(150))[0]).toEqual(entry(0, 50, 600, 100, true));
    expect(li.stretches(sec(250)).map((s) => s.need)).toEqual([900]);
  });

  describe('at the edges', () => {
    const li = () => matched([track([{ from: 1000, to: 1100, need: 600 }])], 900); // start 100 s, end 200 s

    it('is not begun just before the start, begun at it and just after', () => {
      const before = li().stretches(sec(99.999))[0];
      expect(before.begun).toBe(false);
      expect(before.start).toBeCloseTo(0.001, 6);
      expect(li().stretches(sec(100))).toEqual([entry(0, 100, 600, 100, true)]);
      expect(li().stretches(sec(100.001))[0]).toMatchObject({ start: 0, begun: true });
    });

    it('keeps a stretch just before and at its end, and drops it just after', () => {
      expect(li().stretches(sec(199.999))).toHaveLength(1);
      expect(li().stretches(sec(200))).toEqual([entry(0, 0, 600, 100, true)]);
      expect(li().stretches(sec(200.001))).toEqual([]);
    });
  });

  it('is empty when answering with none ahead', () => {
    const li = matched([track([{ from: 100, to: 200, need: 1 }])], 500);
    expect(li.stretches(T0)).toEqual([]);
  });

  it('freezes while the train is stopped and moves on again', () => {
    const li = matched(tracks, 500);
    feed(li, tracks, slowFix(500), sec(20));
    expect(li.stretches(sec(200))[0]).toEqual(entry(480, 980, 600, 500));
    feed(li, tracks, fixAt(500, 0), sec(200));
    expect(li.stretches(sec(210))[0]).toEqual(entry(470, 970, 600, 500));
  });

  it('lapses just after LAPSE_MS and not at it', () => {
    const li = matched(tracks, 500);
    expect(li.stretches(T0 + LAPSE_MS)).not.toBeNull();
    expect(li.stretches(T0 + LAPSE_MS + 1)).toBeNull();
  });

  it('lists the entries of two tracks, sorted by start', () => {
    const two = [
      track([{ from: 2000, to: 2100, need: 300 }]),
      track([{ from: 1000, to: 1100, need: 400 }]),
    ];
    const li = matched(two, 500);
    expect(li.stretches(T0)).toEqual([entry(500, 600, 400, 100), entry(1500, 1600, 300, 100)]);
  });

  it('leaves input() as it was', () => {
    const li = matched(tracks, 500);
    li.stretches(T0);
    expect(li.input(T0)).toEqual(ahead(600, 500));
  });
});
