import { describe, expect, it } from 'vitest';
import {
  KEEP_MAX_S,
  RATE_CAUTION,
  WAIT_CAUTION,
  createLinkSupply,
  gamma,
  windowReadings,
} from './linkSupply.js';

// 240p as the plan's example has it: 6 s fragments at 300 kbit/s x 1.08.
const RUNG = { deltaS: 6, rateKbps: 324 };

function setup({ inFlight = [] } = {}) {
  const state = { t: 0, generation: 0, inFlight };
  const supply = createLinkSupply({
    now: () => state.t,
    generation: () => state.generation,
    inFlight: () => state.inFlight,
  });
  // One attempt of `waitS` then `transferS` at `kbps`, ending `endMs` (default: now), of `cause`.
  const add = ({
    waitS = 1,
    transferS = 2,
    kbps = 3000,
    cause = 'completed',
    endMs,
    generation,
  } = {}) => {
    const end = endMs ?? state.t;
    supply.record({
      startMs: end - (waitS + transferS) * 1000,
      endMs: end,
      waitS,
      transferS,
      bytes: Math.round(((kbps * 1000) / 8) * transferS),
      cause,
      generation,
    });
  };
  // `n` attempts back to back, the clock moving to the end of each.
  const run = (n, options) => {
    for (let i = 0; i < n; i += 1) {
      state.t += ((options?.waitS ?? 1) + (options?.transferS ?? 2)) * 1000;
      add(options);
    }
  };
  return { supply, state, add, run };
}

const cautious = (waitS, kbps) =>
  gamma({ waitS: waitS * WAIT_CAUTION, kbps: kbps * RATE_CAUTION }, RUNG);

describe('film gain', () => {
  it('is 3.6 film seconds per second at 240p with 6 s fragments at 324 kbit/s, a 1 s first byte and 3 Mbit/s, not the 9.3 of a plain rate', () => {
    const g = gamma({ waitS: 1, kbps: 3000 }, RUNG);
    expect(g).toBeCloseTo(3.6, 1);
    expect(3000 / RUNG.rateKbps).toBeCloseTo(9.3, 1);
  });

  it('is 0 when the link gives nothing', () => {
    expect(gamma({ waitS: 1, kbps: 0 }, RUNG)).toBe(0);
    expect(gamma(null, RUNG)).toBe(0);
  });
});

describe('the estimate: means with zeros, cautious, active time only', () => {
  it('has nothing to read before any attempt', () => {
    const { supply } = setup();
    expect(supply.read(RUNG)).toEqual({
      usable: false,
      estimate: null,
      now: null,
      nearTerm: null,
      slump: null,
    });
  });

  it('takes the mean wait over every request, a failure with no byte counting its whole wait, and the rate over bytes and transfer time', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 1, transferS: 4, kbps: 3000 });
    add({ waitS: 0, transferS: 4, kbps: 1000 });
    add({ waitS: 10, transferS: 0, kbps: 0, cause: 'timeout' });
    const { estimate } = supply.read(RUNG);
    expect(estimate.waitS).toBeCloseTo(((1 + 0 + 10) / 3) * WAIT_CAUTION, 6);
    expect(estimate.kbps).toBeCloseTo(2000 * RATE_CAUTION, 6); // 2,000,000 bytes over 8 s
  });

  it('counts a request with no wait in the mean, so zeros pull the wait down', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 2, transferS: 2 });
    add({ waitS: 0, transferS: 2 });
    expect(supply.read(RUNG).estimate.waitS).toBeCloseTo(1 * WAIT_CAUTION, 6);
  });

  it('reads a window that moved no byte as a dead link', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 30, transferS: 0, kbps: 0, cause: 'failure' });
    expect(supply.read(RUNG).estimate).toMatchObject({ kbps: 0, gamma: 0 });
  });

  it('does not count idle time: attempts an hour apart read the same as back to back', () => {
    const together = setup();
    together.run(20);
    const apart = setup();
    for (let i = 0; i < 20; i += 1) {
      apart.state.t += 3600 * 1000;
      apart.add();
    }
    const a = together.supply.read(RUNG);
    const b = apart.supply.read(RUNG);
    expect(b.estimate.gamma).toBeCloseTo(a.estimate.gamma, 10);
    expect(b.usable).toBe(true);
    apart.state.t += 7200 * 1000; // two more idle hours change nothing
    expect(apart.supply.read(RUNG).estimate.gamma).toBeCloseTo(a.estimate.gamma, 10);
    expect(apart.supply.read(RUNG).slump).toBeNull();
  });

  it('splits a timeout into its wait and its transfer, both evidence', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 2, transferS: 18, kbps: 400, cause: 'timeout' });
    expect(supply.read(RUNG).estimate).toMatchObject({
      waitS: 2 * WAIT_CAUTION,
      kbps: 400 * RATE_CAUTION,
    });
  });

  it('counts an abandon as evidence', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 3, transferS: 5, kbps: 500, cause: 'abandoned' });
    expect(supply.read(RUNG).estimate.kbps).toBeCloseTo(500 * RATE_CAUTION, 6);
  });

  it.each(['aborted', 'held', 'retry-after', 'anything-else'])(
    'does not count a %s attempt',
    (cause) => {
      const { supply, state, add } = setup();
      state.t = 100000;
      add({ cause });
      expect(supply.read(RUNG).estimate).toBeNull();
    },
  );

  it('does not count an attempt that is not a number of seconds and bytes', () => {
    const { supply, state } = setup();
    supply.record({
      startMs: 0,
      endMs: 1,
      waitS: Number.NaN,
      transferS: 1,
      bytes: 1,
      cause: 'completed',
    });
    supply.record({ startMs: 0, endMs: 1, waitS: 1, transferS: -1, bytes: 1, cause: 'completed' });
    expect(state.t).toBe(0);
    expect(supply.read(RUNG).estimate).toBeNull();
  });

  it.each([
    [70000, false], // starts 60 s after the stretch ends: inside the minute after
    [71000, true], // 61 s: out of it
    [30000, false],
  ])(
    'an attempt of 30 s starting at %i ms, against a stretch ending at 10 s: counted is %s',
    (startMs, counted) => {
      const { supply, state, add } = setup();
      state.t = 500000;
      supply.setKnownStretches([{ startMs: 0, endMs: 10000 }]);
      add({ waitS: 0, transferS: 30, endMs: startMs + 30000 });
      expect(supply.read(RUNG).estimate !== null).toBe(counted);
    },
  );

  it('drops an attempt inside a known stretch, and one that begins before it and ends in it', () => {
    const { supply, state, add } = setup();
    state.t = 500000;
    supply.setKnownStretches([{ startMs: 100000, endMs: 200000 }]);
    add({ waitS: 0, transferS: 10, endMs: 150000 });
    add({ waitS: 0, transferS: 10, endMs: 105000 });
    expect(supply.read(RUNG).estimate).toBeNull();
  });
});

describe('Long, Mid and Now', () => {
  // 420 s of a good link then 180 s of a poor one: Long still has most of the good, Mid only the fall.
  it('takes the more cautious of Long and Mid: Mid in a 180 s fall', () => {
    const { supply, state, run } = setup();
    run(140, { kbps: 3000 }); // 420 s
    run(60, { kbps: 300 }); // 180 s
    state.t += 1000;
    const { estimate } = supply.read(RUNG);
    expect(estimate.source).toBe('mid');
    expect(estimate.gamma).toBeCloseTo(cautious(1, 300), 6);
  });

  it('takes Long when it is the more cautious: a poor stretch long ago is still in it', () => {
    const { supply, state, run } = setup();
    run(100, { kbps: 300 }); // 300 s
    run(60, { kbps: 3000 }); // 180 s
    state.t += 1000;
    const { estimate } = supply.read(RUNG);
    expect(estimate.source).toBe('long');
    expect(estimate.gamma).toBeLessThan(cautious(1, 3000));
  });

  it('forgets what is older than 600 s of active time', () => {
    const { supply, run } = setup();
    run(300, { kbps: 100 }); // 900 s of a poor link
    run(200, { kbps: 3000 }); // 600 s of a good one
    expect(supply.read(RUNG).estimate.gamma).toBeCloseTo(cautious(1, 3000), 6);
  });

  it("lets Now stand for the next 60 s where it is under the estimate's, and not otherwise", () => {
    const poorNow = setup();
    poorNow.run(100, { kbps: 3000 });
    poorNow.run(10, { kbps: 800 }); // the last 30 s
    expect(poorNow.supply.read(RUNG).nearTerm).toEqual({ forS: 60 });
    const steady = setup();
    steady.run(100, { kbps: 3000 });
    expect(steady.supply.read(RUNG).nearTerm).toBeNull();
    const faster = setup();
    faster.run(100, { kbps: 800 });
    faster.run(10, { kbps: 3000 });
    expect(faster.supply.read(RUNG).nearTerm).toBeNull();
  });

  it('is the last 30 s of active time for Now', () => {
    const { supply, run } = setup();
    run(50, { kbps: 300 });
    run(10, { kbps: 3000 }); // 30 s
    expect(supply.read(RUNG).now.gamma).toBeCloseTo(cautious(1, 3000), 6);
  });
});

describe('the pure per-rung view', () => {
  const at = (deltaS, rateKbps) => ({ deltaS, rateKbps });

  it('changes nothing: no slump begins at it, and none ends at it', () => {
    const { supply, state } = (() => {
      const s = setup();
      s.run(60);
      s.run(1, { waitS: 1, transferS: 39, kbps: 226 });
      return s;
    })();
    expect(supply.at(RUNG)).not.toHaveProperty('slump');
    state.t += 20000;
    expect(supply.read(RUNG).slump.ageS).toBe(0); // began at the read, not at the view
    state.t += 30000;
    state.inFlight = [{ startMs: state.t - 6000, firstMs: state.t - 5000, bytes: 1875000 }];
    supply.at(RUNG);
    state.inFlight = [];
    expect(supply.read(RUNG).slump.ageS).toBe(30); // the view did not end it
  });

  it('agrees with read at the same rung, apart from the slump', () => {
    const { supply, run } = setup();
    run(100);
    const { slump, ...stepped } = supply.read(RUNG);
    expect(slump).toBeNull();
    expect(supply.at(RUNG)).toEqual(stepped);
  });

  it('can take Long at one rung and Mid at another for the same data', () => {
    const { supply, run } = setup();
    run(140, { waitS: 0, transferS: 3, kbps: 2000 });
    run(60, { waitS: 1.5, transferS: 1.5, kbps: 8000 });
    expect(supply.at(at(4, 300)).estimate.source).toBe('mid');
    expect(supply.at(at(4, 6000)).estimate.source).toBe('long');
  });

  it('lets Now stand at 480p and not at 240p for the same data', () => {
    const { supply, run } = setup();
    run(100, { waitS: 1, transferS: 2, kbps: 3000 });
    run(10, { waitS: 0.2, transferS: 2.8, kbps: 1500 });
    expect(supply.at(at(4, 324)).nearTerm).toBeNull();
    expect(supply.at(at(4, 1300)).nearTerm).toEqual({ forS: 60 });
  });

  it('counts the windows of an older network generation as empty, without forgetting them', () => {
    const { supply, state, run } = setup();
    run(20);
    state.generation += 1;
    expect(supply.at(RUNG)).toMatchObject({ usable: false, estimate: null, now: null });
    state.generation -= 1; // not that it can: the view alone left the attempts held
    expect(supply.at(RUNG).usable).toBe(true);
  });
});

describe('usable', () => {
  it('is not usable at 19.9 s of active time and is at 20 s', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 0, transferS: 19.9 });
    expect(supply.read(RUNG).usable).toBe(false);
    add({ waitS: 0, transferS: 0.1 });
    expect(supply.read(RUNG).usable).toBe(true);
  });

  it('stands the in-flight reading for Now until it is', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 0, transferS: 10 }); // not usable
    state.inFlight = [{ startMs: 100000 - 5000, firstMs: 0, bytes: 0 }];
    const read = supply.read(RUNG);
    expect(read.usable).toBe(false);
    expect(read.now).toMatchObject({ waitS: 5 * WAIT_CAUTION, kbps: 0, gamma: 0 });
    expect(read.slump).toBeNull(); // no slump on an estimate that is not usable
  });
});

describe('what is in flight', () => {
  const flight = (ageMs, extra = {}) => ({
    startMs: 50000 - ageMs,
    firstMs: 0,
    bytes: 0,
    ...extra,
  });

  it('counts at 4.0 s old and not at 3.9 s', () => {
    const { supply, state } = setup();
    state.t = 50000;
    state.inFlight = [flight(3900)];
    expect(supply.read(RUNG).now).toBeNull();
    state.inFlight = [flight(4000)];
    expect(supply.read(RUNG).now).toMatchObject({ waitS: 4 * WAIT_CAUTION, kbps: 0 });
  });

  it('counts its age as a wait with no byte, and the time since the first byte as transfer', () => {
    const { supply, state } = setup();
    state.t = 50000;
    state.inFlight = [flight(10000, { firstMs: 50000 - 4000, bytes: 500000 })]; // 6 s wait, 4 s at 1,000 kbit/s
    const { now } = supply.read(RUNG);
    expect(now.waitS).toBeCloseTo(6 * WAIT_CAUTION, 6);
    expect(now.kbps).toBeCloseTo(1000 * RATE_CAUTION, 6);
  });

  it('drops one that overlaps a known stretch', () => {
    const { supply, state } = setup();
    state.t = 50000;
    supply.setKnownStretches([{ startMs: 0, endMs: 49000 }]);
    state.inFlight = [flight(10000)];
    expect(supply.read(RUNG).now).toBeNull();
  });

  it('adds to the windows and so to usable', () => {
    const { supply, state, add } = setup();
    state.t = 100000;
    add({ waitS: 0, transferS: 15 });
    state.inFlight = [{ startMs: 100000 - 6000, firstMs: 100000 - 6000, bytes: 1000000 }];
    expect(supply.read(RUNG).usable).toBe(true);
  });
});

describe('a slump', () => {
  // A good link, then Now at `kbps` for 40 s: Now is that one attempt.
  const slumpAt = (kbps, { good = 3000, goodRuns = 60 } = {}) => {
    const s = setup();
    s.run(goodRuns, { kbps: good });
    s.run(1, { waitS: 1, transferS: 39, kbps });
    return s;
  };

  it("begins when Now's γ is under a quarter of the estimate's", () => {
    const { supply } = slumpAt(226);
    const read = supply.read(RUNG);
    expect(read.now.gamma).toBeLessThan(0.25 * read.estimate.gamma);
    expect(read.slump).toMatchObject({ ageS: 0 });
  });

  it("is not one when Now's γ is above that quarter (and under 1)", () => {
    const { supply } = slumpAt(500);
    const read = supply.read(RUNG);
    expect(read.now.gamma).toBeGreaterThan(0.25 * read.estimate.gamma);
    expect(read.now.gamma).toBeLessThan(1);
    expect(read.slump).toBeNull();
  });

  it('uses 1 where a quarter of the estimate is more: Now at 1.1 on a 100 Mbit/s link is not a slump', () => {
    const { supply } = slumpAt(580, { good: 100000, goodRuns: 80 });
    const read = supply.read(RUNG);
    expect(read.now.gamma).toBeGreaterThan(1);
    expect(read.now.gamma).toBeLessThan(0.25 * read.estimate.gamma);
    expect(read.slump).toBeNull();
  });

  it('uses 1 where a quarter of the estimate is more: Now at 0.9 on a 100 Mbit/s link is a slump', () => {
    const { supply } = slumpAt(240, { good: 100000, goodRuns: 80 });
    const read = supply.read(RUNG);
    expect(read.now.gamma).toBeLessThan(1);
    expect(read.slump).not.toBeNull();
  });

  it('is not a slump when 100 Mbit/s falls to 20 Mbit/s, a fifth but far over 1', () => {
    const { supply } = slumpAt(20000, { good: 100000, goodRuns: 80 });
    const read = supply.read(RUNG);
    expect(read.now.gamma).toBeGreaterThan(1); // a fall to a fifth of the rate, still far over 1
    expect(read.slump).toBeNull();
  });

  it('has γ 0 in Now when Now has no bytes, and is a slump', () => {
    const s = setup();
    s.run(60);
    s.state.t += 40000;
    s.add({ waitS: 40, transferS: 0, kbps: 0, cause: 'timeout' });
    const read = s.supply.read(RUNG);
    expect(read.now.gamma).toBe(0);
    expect(read.slump).not.toBeNull();
  });

  it.each([
    [20, 60],
    [150, 150],
    [400, 300],
  ])(
    'stands for its remainder, its age clamped to 60-300 s: age %i s gives %i s',
    (age, remainder) => {
      const { supply, state } = slumpAt(226);
      supply.read(RUNG); // begins now
      state.t += age * 1000;
      const { slump } = supply.read(RUNG);
      expect(slump.ageS).toBe(age);
      expect(slump.remainderS).toBe(remainder);
    },
  );

  it('ends at the first fragment at or above its threshold, and Now restarts from that fragment', () => {
    const { supply, state, add } = slumpAt(226);
    supply.read(RUNG);
    state.t += 100000;
    add({ waitS: 1, transferS: 2, kbps: 3000 });
    const read = supply.read(RUNG);
    expect(read.slump).toBeNull();
    expect(read.now.gamma).toBeCloseTo(cautious(1, 3000), 6); // the dead seconds are not in Now
    expect(supply.longestSlumpS()).toBeCloseTo(100, 6);
  });

  it('does not carry a slump through a known stretch: it ends where the stretch starts', () => {
    const { supply, state, add } = slumpAt(226);
    supply.read(RUNG);
    const begun = state.t;
    supply.setKnownStretches([{ startMs: begun + 30000, endMs: begun + 60000 }]);
    state.t = begun + 60000 + 61000;
    add({ waitS: 1, transferS: 2, kbps: 3000 });
    expect(supply.read(RUNG).slump).toBeNull();
    expect(supply.longestSlumpS()).toBe(30);
  });

  it('ends a slump that a stretch began before, with age 0', () => {
    const { supply, state } = slumpAt(226);
    supply.read(RUNG);
    supply.setKnownStretches([{ startMs: state.t - 5000, endMs: state.t + 20000 }]);
    state.t += 1000;
    expect(supply.read(RUNG).slump).toBeNull();
    expect(supply.longestSlumpS()).toBe(0);
  });

  it('is not ended by a stretch whose tail ended 61 s before it began, but is by one that ended 59 s before', () => {
    const over = slumpAt(226);
    over.supply.read(RUNG);
    const t0 = over.state.t;
    over.supply.setKnownStretches([{ startMs: t0 - 200000, endMs: t0 - 61000 - 60000 }]);
    over.state.t += 1000;
    expect(over.supply.read(RUNG).slump).not.toBeNull();
    const inTail = slumpAt(226);
    inTail.supply.read(RUNG);
    const t1 = inTail.state.t;
    inTail.supply.setKnownStretches([{ startMs: t1 - 200000, endMs: t1 - 59000 }]);
    expect(inTail.supply.read(RUNG).slump).toBeNull();
    expect(inTail.supply.longestSlumpS()).toBe(0);
  });

  it('runs on past a stretch not begun yet, then ends at its start', () => {
    const { supply, state } = slumpAt(226);
    supply.read(RUNG);
    const t0 = state.t;
    supply.setKnownStretches([{ startMs: t0 + 100000, endMs: t0 + 150000 }]);
    state.t = t0 + 10000;
    expect(supply.read(RUNG).slump.ageS).toBe(10);
    expect(supply.longestSlumpS()).toBe(10);
    state.t = t0 + 120000;
    expect(supply.read(RUNG).slump).toBeNull();
    expect(supply.longestSlumpS()).toBe(100);
  });

  it('ends a slump at the earliest matching stretch start, whatever the list order', () => {
    const { supply, state } = slumpAt(226);
    supply.read(RUNG);
    const t0 = state.t;
    supply.setKnownStretches([
      { startMs: t0 + 40000, endMs: t0 + 50000 },
      { startMs: t0 + 20000, endMs: t0 + 30000 },
      { startMs: t0 + 900000, endMs: t0 + 950000 }, // not begun yet
    ]);
    state.t = t0 + 60000;
    expect(supply.read(RUNG).slump).toBeNull();
    expect(supply.longestSlumpS()).toBe(20);
  });

  it('begins no slump inside a known stretch or the minute after it', () => {
    const { supply, state } = slumpAt(226);
    const t = state.t;
    supply.setKnownStretches([{ startMs: t - 100000, endMs: t - 50000 }]); // 50 s ago ended: in its minute
    expect(supply.read(RUNG).slump).toBeNull();
    state.t += 11000; // past the minute
    expect(supply.read(RUNG).slump).not.toBeNull();
  });

  it('stays while a fragment under the threshold arrives', () => {
    const { supply, state, add } = slumpAt(226);
    supply.read(RUNG);
    state.t += 10000;
    add({ waitS: 1, transferS: 9, kbps: 200 });
    expect(supply.read(RUNG).slump).not.toBeNull();
  });

  it('ends at an in-flight reading at or above its threshold', () => {
    const { supply, state } = slumpAt(226);
    supply.read(RUNG);
    state.t += 30000;
    state.inFlight = [{ startMs: state.t - 6000, firstMs: state.t - 5000, bytes: 1875000 }]; // 3,000 kbit/s
    const read = supply.read(RUNG);
    expect(read.slump).toBeNull();
    expect(read.now.gamma).toBeCloseTo(cautious(1, 3000), 1);
    expect(supply.longestSlumpS()).toBeCloseTo(30, 6);
  });

  it('stays while the in-flight reading is under the threshold', () => {
    const { supply, state } = slumpAt(226);
    supply.read(RUNG);
    state.t += 30000;
    state.inFlight = [{ startMs: state.t - 6000, firstMs: 0, bytes: 0 }];
    expect(supply.read(RUNG).slump).not.toBeNull();
  });
});

describe('the keep K', () => {
  it('is 90 s with no slump, 1.5 times the longest slump up to 240 s, and 240 at most', () => {
    const { supply, state, run, add } = setup();
    run(60);
    expect(supply.keepS()).toBe(90);
    run(1, { waitS: 1, transferS: 39, kbps: 226 });
    supply.read(RUNG);
    state.t += 120000; // a slump of 120 s so far: 180
    expect(supply.keepS()).toBe(180);
    state.t += 300000;
    expect(supply.keepS()).toBe(KEEP_MAX_S);
    add({ kbps: 3000 });
    supply.read(RUNG);
    expect(supply.keepS()).toBe(KEEP_MAX_S); // the ended slump is remembered
  });

  it('forgets a slump after 30 minutes', () => {
    const { supply, state, run, add } = setup();
    run(60);
    run(1, { waitS: 1, transferS: 39, kbps: 226 });
    supply.read(RUNG);
    state.t += 100000;
    add({ kbps: 3000 });
    supply.read(RUNG);
    expect(supply.keepS()).toBe(150);
    state.t += 1800 * 1000;
    expect(supply.keepS()).toBe(150);
    state.t += 1000;
    expect(supply.keepS()).toBe(90);
  });

  it('is at least 180 s on the train, and rises past it', () => {
    const { supply } = setup();
    supply.setTrain(true);
    expect(supply.keepS()).toBe(180);
    supply.setTrain(false);
    expect(supply.keepS()).toBe(90);
  });

  it('survives a new network generation, with the slump memory and the train flag, while the windows empty', () => {
    const { supply, state, run, add } = setup();
    supply.setTrain(true);
    run(60);
    run(1, { waitS: 1, transferS: 39, kbps: 226 });
    supply.read(RUNG);
    state.t += 140000;
    add({ kbps: 3000 });
    supply.read(RUNG);
    expect(supply.keepS()).toBe(210);
    state.generation += 1;
    const read = supply.read(RUNG);
    expect(read).toMatchObject({ usable: false, estimate: null, now: null });
    expect(supply.keepS()).toBe(210);
    expect(supply.longestSlumpS()).toBeCloseTo(140, 6);
  });

  it('ends a slump under way at a network change, and remembers it', () => {
    const { supply, state, run } = setup();
    run(60);
    run(1, { waitS: 1, transferS: 39, kbps: 226 });
    supply.read(RUNG);
    state.t += 50000;
    state.generation += 1;
    expect(supply.read(RUNG).slump).toBeNull();
    expect(supply.longestSlumpS()).toBe(50);
    expect(supply.keepS()).toBe(90);
    state.t += 100000;
    expect(supply.longestSlumpS()).toBe(50);
  });

  it('leaves out an in-flight attempt of the old generation, in read and in at, before any sync', () => {
    const { supply, state, run } = setup();
    run(60);
    state.inFlight = [
      { startMs: state.t - 25000, firstMs: state.t - 24000, bytes: 300000, generation: 0 }, // 100 kbit/s
    ];
    expect(supply.read(RUNG).usable).toBe(true);
    state.generation = 1;
    expect(supply.at(RUNG)).toMatchObject({ usable: false, estimate: null, now: null });
    expect(supply.read(RUNG)).toMatchObject({
      usable: false,
      estimate: null,
      now: null,
      slump: null,
    });
    state.inFlight.push({ startMs: state.t - 5000, firstMs: 0, bytes: 0, generation: 1 });
    expect(supply.read(RUNG).now).toMatchObject({ waitS: 5 * WAIT_CAUTION, kbps: 0 }); // the new flight only
  });

  it('lets an old-generation flight neither begin nor end a slump', () => {
    const { supply, state, run } = setup();
    state.generation = 1;
    run(60, { generation: 1 });
    const dead = { startMs: state.t - 40000, firstMs: 0, bytes: 0, generation: 0 };
    state.inFlight = [dead];
    expect(supply.read(RUNG).slump).toBeNull(); // a dead old flight begins nothing
    state.inFlight = [];
    run(1, { waitS: 1, transferS: 39, kbps: 226, generation: 1 });
    expect(supply.read(RUNG).slump).not.toBeNull();
    state.t += 10000;
    state.inFlight = [
      { startMs: state.t - 6000, firstMs: state.t - 5000, bytes: 1875000, generation: 0 }, // 3,000 kbit/s
    ];
    expect(supply.read(RUNG).slump).not.toBeNull(); // a good old flight ends nothing
    state.inFlight = [{ ...state.inFlight[0], generation: 1 }];
    expect(supply.read(RUNG).slump).toBeNull(); // the same flight on this link does
  });

  it('drops an attempt that began on the old network generation', () => {
    const { supply, state } = setup();
    state.t = 100000;
    state.generation += 1;
    supply.read(RUNG);
    supply.record({
      startMs: 70000,
      endMs: 100000,
      waitS: 30,
      transferS: 0,
      bytes: 0,
      cause: 'timeout',
      generation: 0,
    });
    const read = supply.read(RUNG);
    expect(read.usable).toBe(false);
    expect(read.estimate).toBeNull();
    supply.record({
      startMs: 70000,
      endMs: 100000,
      waitS: 0,
      transferS: 30,
      bytes: 1e6,
      cause: 'completed',
      generation: 1,
    });
    expect(supply.read(RUNG).usable).toBe(true);
  });
});

describe('reset', () => {
  it('forgets the windows, the slumps and the train flag', () => {
    const { supply, state, run } = setup();
    supply.setTrain(true);
    supply.setKnownStretches([{ startMs: 0, endMs: 10000 }]);
    run(60);
    run(1, { waitS: 1, transferS: 39, kbps: 226 });
    supply.read(RUNG);
    state.t += 200000;
    supply.reset();
    expect(supply.read(RUNG)).toMatchObject({ estimate: null, slump: null });
    expect(supply.longestSlumpS()).toBe(0);
    expect(supply.keepS()).toBe(90);
    // the known stretches are gone too: an attempt in the old one counts
    state.t += 1000;
    supply.record({
      startMs: 0,
      endMs: 5000,
      waitS: 0,
      transferS: 5,
      bytes: 1e6,
      cause: 'completed',
    });
    expect(supply.read(RUNG).estimate).not.toBeNull();
  });

  it('keeps the network generation it saw, so a later change still empties', () => {
    const { supply, state, run } = setup();
    state.generation = 3;
    supply.reset();
    run(20);
    state.generation = 4;
    expect(supply.read(RUNG).estimate).toBeNull();
  });
});

describe("the abandon's reading", () => {
  it("is Now's cautious wait and rate and the estimate's rate", () => {
    const { supply, run } = setup();
    run(10, { waitS: 2, transferS: 2, kbps: 3000 });

    const reading = supply.abandonReading();

    expect(reading.nowWaitS).toBeCloseTo(2 * WAIT_CAUTION, 6);
    expect(reading.nowKbps).toBeCloseTo(3000 * RATE_CAUTION, 0);
    expect(reading.kbps).toBeCloseTo(3000 * RATE_CAUTION, 0);
    expect(reading.previousKbps).toBe(0);
  });

  it('leaves out the attempts in flight, which the estimate counts once they are 4 s old', () => {
    const { supply, state, run } = setup();
    run(10, { waitS: 2, transferS: 2, kbps: 3000 });
    const before = supply.abandonReading();
    // A silent attempt 20 s old: in `at` it is Now's, in the abandon's reading it is the attempt judged.
    state.inFlight = [{ startMs: state.t - 20000, firstMs: 0, bytes: 0, generation: 0 }];

    expect(supply.at(RUNG).now.waitS).toBeGreaterThan(before.nowWaitS);
    expect(supply.abandonReading()).toEqual(before);
  });

  it('reads Now from the last 30 s of active time and the estimate from the more cautious of Long and Mid', () => {
    const { supply, run } = setup();
    run(20, { waitS: 0, transferS: 5, kbps: 3000 }); // 100 s at 3,000
    run(40, { waitS: 0, transferS: 5, kbps: 600 }); // 200 s at 600: Mid (180 s) is all of it

    const reading = supply.abandonReading();

    expect(reading.nowKbps).toBeCloseTo(600 * RATE_CAUTION, 0);
    expect(reading.kbps).toBeCloseTo(600 * RATE_CAUTION, 0); // Mid, under Long's mixed mean
  });

  it("restarts Now at the fragment that ends a slump: the dead seconds are not Now's", () => {
    const { supply, run, add } = setup();
    run(10, { waitS: 1, transferS: 2, kbps: 3000 });
    for (let i = 0; i < 3; i += 1) add({ waitS: 10, transferS: 0, kbps: 0, cause: 'timeout' });
    expect(supply.read(RUNG).slump).not.toBeNull(); // Now is the dead 30 s
    expect(supply.abandonReading().nowWaitS).toBeCloseTo(10 * WAIT_CAUTION, 6);

    add({ waitS: 1, transferS: 2, kbps: 3000 }); // a fragment at the threshold or above ends it

    expect(supply.abandonReading().nowWaitS).toBeCloseTo(1 * WAIT_CAUTION, 6);
  });

  it("keeps the previous network generation's rate, and empties Now and the estimate", () => {
    const { supply, state, run } = setup();
    run(10, { waitS: 2, transferS: 2, kbps: 3000 });

    state.generation = 1;
    const reading = supply.abandonReading();

    expect(reading.previousKbps).toBeCloseTo(3000 * RATE_CAUTION, 0);
    expect(reading).toMatchObject({ nowWaitS: null, nowKbps: 0, kbps: 0 });
  });

  it("is replaced by the next generation's, kept through one with no attempts, and forgotten by a reset", () => {
    const { supply, state, run } = setup();
    run(10, { kbps: 3000 });
    state.generation = 1;
    supply.abandonReading();

    state.generation = 2; // no attempt on generation 1
    expect(supply.abandonReading().previousKbps).toBeCloseTo(3000 * RATE_CAUTION, 0);

    run(10, { kbps: 1000 });
    state.generation = 3;
    expect(supply.abandonReading().previousKbps).toBeCloseTo(1000 * RATE_CAUTION, 0);

    supply.reset();
    expect(supply.abandonReading().previousKbps).toBe(0);
  });
});

describe('windowReadings', () => {
  const attempt = (waitS, kbps) => ({ waitS, transferS: 10, bytes: (kbps * 1000 * 10) / 8 });

  it('reads nothing from no attempt', () => {
    expect(windowReadings([])).toEqual({ long: null, mid: null });
  });

  it('reads Mid from the newest 180 s of active time and Long from the newest 600 s, each with the cautions on', () => {
    // 60 old attempts of 11 s active at 1,000 kbit/s, then 17 recent ones at 4,000 (187 s): Mid holds only the recent.
    const items = [
      ...Array.from({ length: 60 }, () => attempt(1, 1000)),
      ...Array.from({ length: 17 }, () => attempt(1, 4000)),
    ];
    const { long, mid } = windowReadings(items);
    expect(mid.kbps).toBeCloseTo(4000 * RATE_CAUTION, 6);
    expect(mid.waitS).toBeCloseTo(1 * WAIT_CAUTION, 6);
    // Long is the newest 55 attempts (605 s of active time reaches 600): the 17 recent and 38 of the old, every
    // transfer 10 s, so its rate is their mean of 4,000 and 1,000 kbit/s.
    expect(long.kbps).toBeCloseTo(((17 * 4000 + 38 * 1000) / 55) * RATE_CAUTION, 6);
    expect(long.waitS).toBeCloseTo(1 * WAIT_CAUTION, 6);
  });
});
