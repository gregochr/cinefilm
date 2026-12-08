import { describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { HLS_CONFIG, LEVELS, LEVELS_720, RENDITIONS, RENDITIONS_720 } from '../test/gearRig.js';
import { GEAR_STEP_MS, createGearDriver } from './gearDriver.js';
import { createGearMemory } from './gearMemory.js';

// The safety net on the gear's driver (gearing-plan.md, decision 8; G4a2; bank off), over a fake hls.js with the real
// search, mix and link estimate. `feed` records fragments as the estimate sees them after its cautions (rate × 0.8,
// wait × 1.25 taken off), so `kbps` is what the gear plans on; `fly` puts a fragment in flight with its `stats`.
const TOP = 2; // the 480p level; 720p is 3 on the ladder that has it
const FRAGMENT_KBIT = 4 * 1220.4; // a 4 s fragment of 480p: r(480p) = 1,130 kbit/s × 1.08, in kbit

function world({
  levels = LEVELS,
  renditions = RENDITIONS,
  first = TOP,
  aheadS = 300,
  onTrain = false,
  stretches = [],
  duration = 7200,
  time = 600,
} = {}) {
  const clock = { ms: 1_000_000, generation: 0 };
  const hls = new FakeHls({ ...HLS_CONFIG });
  const video = { currentTime: time, duration };
  const state = { aheadS, stretches };
  const memory = createGearMemory({ now: () => clock.ms, generation: () => clock.generation });
  memory.onTrain = onTrain;
  const abandon = vi.fn();
  const driver = createGearDriver({
    hls,
    video,
    memory,
    clock: () => clock.ms,
    renditions,
    filmAheadS: () => state.aheadS,
    stretches: () => state.stretches,
    abandon,
  });
  hls.manifest(
    levels.map((level) => ({ ...level, details: {} })),
    first,
  );
  driver.onManifest(first);
  const feed = (kbps, { waitS = 0, activeS = 60 } = {}) => {
    const each = waitS / 1.25 + 3.2;
    for (let i = 0; i < Math.ceil(activeS / each); i += 1) {
      memory.supply.record({
        startMs: clock.ms - 4000,
        endMs: clock.ms,
        waitS: waitS / 1.25,
        transferS: 3.2,
        bytes: (kbps * 1000 * 4) / 8,
        cause: 'completed',
      });
      clock.ms += 4000;
    }
  };
  // One recorded attempt of exactly these cautious figures, ending now (`waitS` / 1.25 and the rate / 0.8 are put back).
  const attempt = ({ waitS = 0, kbps = 0, transferS = 4, cause = 'completed' }) => {
    memory.supply.record({
      startMs: clock.ms - (waitS / 1.25 + transferS) * 1000,
      endMs: clock.ms,
      waitS: waitS / 1.25,
      transferS,
      bytes: kbps === 0 ? 0 : (kbps * transferS * 1000) / 8 / 0.8,
      cause,
    });
  };
  // A fragment of `level` in flight for `ageS`, its first byte `firstAfterS` after the start (null: none yet), with
  // `loadedKbit` of data so far; the estimate's in-flight read agrees with it.
  const fly = (level, { ageS, firstAfterS = null, loadedKbit = 0, total = 0 }) => {
    const startMs = clock.ms - ageS * 1000;
    const first = firstAfterS === null ? 0 : startMs + firstAfterS * 1000;
    const loaded = (loadedKbit * 1000) / 8;
    const frag = {
      sn: 7,
      level,
      type: 'main',
      duration: 4,
      stats: { loaded, total, loading: { start: startMs, first, end: 0 } },
    };
    memory.inFlight = () => [
      { startMs, firstMs: first, bytes: loaded, generation: clock.generation },
    ];
    driver.onFragLoading(frag);
    return frag;
  };
  return {
    hls,
    video,
    memory,
    driver,
    state,
    feed,
    attempt,
    fly,
    abandon,
    clock,
    tick: (ms) => {
      clock.ms += ms;
    },
    // The next search: 5 s on, a step.
    nextStep: () => {
      clock.ms += GEAR_STEP_MS;
      driver.step();
    },
    safety: () => driver.snapshot().safety,
  };
}

// A look-ahead stretch the lowest rung cannot cross on its film in hand: dead for 400 s from the first second on.
const DEAD = [{ start: 1, end: 401, need: 0 }];

describe("Now's branches (the estimate unusable)", () => {
  // Now is the one fragment in flight, 10 s old with its first byte at once, at `kbps` as the estimate would see it
  // (rate × 0.8): with W = 0 its gain at a rung is B / r (324, 702, 1,220.4 and, at 720p, 3,024 kbit/s).
  const choose = (kbps, over = {}, held = TOP) => {
    const w = world({ aheadS: 30, ...over });
    w.fly(held, { ageS: 10, firstAfterS: 0, loadedKbit: (kbps / 0.8) * 10 });
    w.driver.onFragEnded(); // Now alone judges: nothing is in flight for the step
    w.driver.step();
    return w.hls.loadLevel;
  };
  const HOME = { levels: LEVELS_720, renditions: RENDITIONS_720 };

  it.each([
    ['480p when Now fills it at 1.5 times (γ 1.64)', 2000, {}, 2],
    ['360p when it has the 1.5 times gain (1.57) and 480p has not (0.90)', 1100, {}, 1],
    ['360p when Now fills it but not at 1.5 times (1.14)', 800, {}, 1],
    ['the lowest rung when Now does not fill 360p (0.85)', 600, {}, 0],
    [
      '480p on the train though Now fills 720p at 1.5 times (1.65)',
      5000,
      { ...HOME, onTrain: true },
      2,
    ],
    ['720p at home when Now fills it at 1.5 times (1.65)', 5000, { ...HOME }, 3],
  ])('takes %s', (_name, kbps, over, expected) => {
    expect(choose(kbps, over)).toBe(expected);
  });

  it('takes the lowest rung on a dead link: a fragment 10 s old with no byte', () => {
    const w = world({ aheadS: 30 });
    w.fly(TOP, { ageS: 10 });
    w.driver.onFragEnded();
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0);
  });

  it('says nothing when Now holds no reading: the rung stands', () => {
    const w = world({ aheadS: 30 });
    w.driver.step();
    expect(w.hls.levelWrites).toHaveLength(1); // the manifest's
    expect(w.safety()).toBe(true);
  });

  it('holds the first level while Now fills it and no net is in force, even short of film', () => {
    const w = world({ first: 1, aheadS: 100 });
    w.fly(1, { ageS: 10, firstAfterS: 0, loadedKbit: (800 / 0.8) * 10 }); // γ(360p) 1.14
    w.driver.onFragEnded();
    w.driver.step();
    expect(w.hls.levelWrites).toHaveLength(1);
    expect(w.safety()).toBe(false);
  });

  it('lets go of the first level when Now cannot fill it, out of the net (the first 20 s)', () => {
    // γ(480p) 0.82, γ(360p) 1.42 at 1,000 kbit/s.
    expect(choose(1000, { aheadS: 100 })).toBe(1);
  });
});

describe('with the estimate usable, the plan chooses and Now’s branches do not', () => {
  it('writes the plan’s lowest rung in the net although Now fills 480p at 1.5 times', () => {
    const w = world({ aheadS: 30, stretches: DEAD });
    w.feed(20000);

    w.driver.step();

    expect(w.safety()).toBe(true);
    expect(w.driver.snapshot()).toMatchObject({ a: 0, level: 0 });
  });

  it('takes Now’s branches when the search found no rung at all (a cut depth with nothing usable)', () => {
    // At 100 s of depth E' = 70 is under K' = 90: no rung is usable, the safety net (decision 4, "Reduced depth").
    const w = world({ onTrain: true, first: TOP });
    w.hls.config.maxMaxBufferLength = 100;
    w.feed(800); // Now: γ(360p) 1.14, γ(480p) 0.66

    w.driver.step();

    expect(w.hls.loadLevel).toBe(1);
  });
});

describe('the net’s entry and exit', () => {
  const planned = (over = {}) => {
    const w = world(over);
    w.feed(20000);
    w.driver.step(); // the search: a plan
    w.driver.step(); // and the film in hand above 60 s with a plan standing: a planned state
    return w;
  };

  it('is entered under 45 s and not at 45', () => {
    const w = planned();

    w.state.aheadS = 45;
    w.driver.step();
    expect(w.safety()).toBe(false);

    w.state.aheadS = 44.99;
    w.driver.step();
    expect(w.safety()).toBe(true);
    expect(w.driver.snapshot().safetyDrops).toBe(1);
  });

  it('is left at 60 s with a feasible plan, not at 59.99', () => {
    const w = planned();
    w.state.aheadS = 30;
    w.driver.step();

    w.state.aheadS = 59.99;
    w.nextStep();
    expect(w.safety()).toBe(true);

    w.state.aheadS = 60;
    w.nextStep();
    expect(w.safety()).toBe(false);
  });

  it('is not left at 60 s while no plan is feasible', () => {
    const w = planned({ stretches: DEAD });
    w.state.aheadS = 30;
    w.nextStep();
    expect(w.safety()).toBe(true);

    w.state.aheadS = 60;
    w.nextStep();

    expect(w.safety()).toBe(true);
  });

  it('is counted again at the next entry, once left', () => {
    const w = planned();
    w.state.aheadS = 30;
    w.driver.step();
    w.state.aheadS = 100;
    w.nextStep();
    w.state.aheadS = 30;
    w.driver.step();

    expect(w.driver.snapshot().safetyDrops).toBe(2);
  });

  it('is not entered in the last 45 s of the film, and is left on reaching them', () => {
    const end = planned({ duration: 700 }); // 100 s of film left
    end.state.aheadS = 30;
    end.driver.step();
    expect(end.safety()).toBe(true);

    end.video.currentTime = 655; // 45 s left
    end.state.aheadS = 20;
    end.driver.step();
    expect(end.safety()).toBe(false);

    const before = planned({ duration: 646 }); // 46 s left: still outside them
    before.state.aheadS = 20;
    before.driver.step();
    expect(before.safety()).toBe(true);
  });

  it('is not counted after a start, a seek or a reconnect, until the film in hand has been back at 60 s', () => {
    const start = world({ aheadS: 10 }); // a start: nothing is in hand
    start.feed(20000);
    start.driver.step();
    expect(start.safety()).toBe(true);
    expect(start.driver.snapshot().safetyDrops).toBe(0);

    for (const interrupt of ['onSeeking', 'onRestart']) {
      const w = planned();
      w.driver[interrupt]();
      w.state.aheadS = 30;
      w.driver.step();
      expect(w.safety()).toBe(true);
      expect(w.driver.snapshot().safetyDrops).toBe(0);

      w.state.aheadS = 60; // back at 60 s: planned again
      w.nextStep();
      w.state.aheadS = 30;
      w.driver.step();
      expect(w.driver.snapshot().safetyDrops).toBe(1);
    }
  });

  it('is not counted in the last 45 s of the film', () => {
    const w = planned({ duration: 640 }); // 40 s left
    w.state.aheadS = 20;
    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ safety: false, safetyDrops: 0 });
  });

  it('is planned only with a plan standing at 60 s: the film in hand alone does not make it so', () => {
    const w = world({ aheadS: 100 });
    w.driver.step(); // no estimate yet: no plan, with 100 s in hand
    w.feed(20000);
    w.state.aheadS = 50; // never back at 60 s with a plan
    w.nextStep();

    w.state.aheadS = 30;
    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ safety: true, safetyDrops: 0 });
  });

  it('is not counted when the plan is gone at the entry (a new network generation): nothing predicted it', () => {
    const w = planned();
    w.clock.generation = 1; // the estimate empties: the next search has no plan
    w.nextStep();

    w.state.aheadS = 30;
    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ safety: true, safetyDrops: 0, under45AtS: null });
  });

  it('is noticed at a landing too, which then chooses by Now’s branches', () => {
    const w = world({ first: 0, aheadS: 100 });
    // Now: 1,000 kbit/s (γ(240p) 3, γ(360p) 1.42); the first level fills it, so it holds out of the net.
    w.fly(0, { ageS: 10, firstAfterS: 0, loadedKbit: (1000 / 0.8) * 10 });
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0);

    w.state.aheadS = 30;
    w.driver.onFragLoaded({ level: 0, duration: 4, stats: { loaded: 1000 } });

    expect(w.safety()).toBe(true);
    expect(w.hls.loadLevel).toBe(1);
  });
});

describe('an entry forced or avoidable', () => {
  // A plan at once, then the film in hand falls under 45 `sinceS` seconds after it: the entry.
  const entryAfter = (w, sinceS) => {
    w.tick(sinceS * 1000);
    w.state.aheadS = 44;
    w.driver.step();
    return w.driver.snapshot();
  };
  const planned = (w) => {
    w.driver.step(); // the search
    w.driver.step(); // planned
    return w.driver.snapshot();
  };
  // One rung, 480p, whose fragment takes `waitS` + 4 s on the link (the plan is its own lowest path).
  const decline = (waitS, kbps) => {
    const w = world({ levels: [LEVELS[2]], renditions: [RENDITIONS[2]], first: 0, aheadS: 140 });
    w.feed(kbps, { waitS });
    return w;
  };
  const TRAIN_STRETCH = [{ start: 30, end: 260, need: 0 }];

  it('marks forced an entry in the middle of a dead stretch, before the landing that sets M (the train case)', () => {
    // Link 972 kbit/s (γ(240p) 3), h 200, K 180, a 230 s dead stretch in 30 s: the lowest rung has 88 s more film when
    // the link dies at t 29.33 and falls under 45 at 200 + 88 − 45 = 243; M's test point is the first landing after the
    // stretch, at t 260 and later.
    const w = world({ aheadS: 200, onTrain: true, stretches: TRAIN_STRETCH });
    w.feed(972);
    expect(planned(w).under45AtS).toBeCloseTo(200 + 88 - 45, 6);

    expect(entryAfter(w, 245)).toMatchObject({ safetyDrops: 1, forcedSafety: 1 });
  });

  it('marks avoidable an entry long before the plan’s crossing, and one with no crossing predicted', () => {
    const early = world({ aheadS: 200, onTrain: true, stretches: TRAIN_STRETCH });
    early.feed(972);
    const { under45AtS, slackS } = planned(early);
    expect(entryAfter(early, under45AtS - slackS - 1)).toMatchObject({ forcedSafety: 0 });

    const steady = world({ aheadS: 300 });
    steady.feed(20000);
    expect(planned(steady).under45AtS).toBeNull();
    expect(entryAfter(steady, 500)).toMatchObject({ safetyDrops: 1, forcedSafety: 0 });
  });

  it('marks a higher rung that only just passes a dead stretch forced one second before the crossing', () => {
    // h 480 (full), link 3,000 kbit/s with a 2 s wait (cautious), a 450 s dead stretch from 60 s: every rung is at
    // about 30 s at its end, 480p a fragment under the lowest rung and still above its own keep (M less w).
    const w = world({ aheadS: 480, stretches: [{ start: 60, end: 510, need: 0 }] });
    w.feed(3000, { waitS: 2 });
    const plan = planned(w);
    expect(plan.b ?? plan.a).toBe(TOP); // 480p alone or the upper rung of a pair with 360p
    expect(plan.slackS).toBeCloseTo(2 + FRAGMENT_KBIT / 3000, 6); // w(480p) on the estimate

    expect(entryAfter(w, plan.under45AtS - 1)).toMatchObject({ forcedSafety: 1 });
  });

  it.each([
    ['a steady decline, 480p at γ 0.5 (w 8 s)', 0, 610.2, 8, 4, 10],
    ['w = 5 s on the estimate (γ 0.8)', 1, 1220.4, 5, 4, 6],
  ])(
    'marks %s by its slack: %i s before the crossing forced, later avoidable',
    (_n, waitS, kbps, slack, forcedBy, avoidableBy) => {
      const forced = decline(waitS, kbps);
      const { under45AtS, slackS } = planned(forced);
      expect(slackS).toBeCloseTo(slack, 6);
      expect(entryAfter(forced, under45AtS - forcedBy)).toMatchObject({ forcedSafety: 1 });

      const avoidable = decline(waitS, kbps);
      planned(avoidable);
      expect(entryAfter(avoidable, under45AtS - avoidableBy)).toMatchObject({
        safetyDrops: 1,
        forcedSafety: 0,
      });
    },
  );

  it('judges the entry on the plan of the last step before it, not the one the entry’s own step makes', () => {
    const w = world({ aheadS: 300 });
    w.feed(20000);
    planned(w); // no crossing predicted
    w.tick(GEAR_STEP_MS);
    w.state.aheadS = 44;
    w.state.stretches = DEAD; // the search at this very step would predict one at once

    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ safetyDrops: 1, forcedSafety: 0 });
  });
});

describe('the abandon', () => {
  // The lowest rung plays (a dead stretch ahead), so 480p fragments are above the safety rung. `link` is what the
  // estimate has seen (kbit/s, and `linkWaitS`), `attempts` more of Now's, `flight` the fragment in flight. Returns the
  // world after one step with the fragment in flight.
  const run = ({ aheadS = 36, link = 300, linkWaitS = 0, attempts = [], flight, over = {} }) => {
    const w = world({ aheadS, stretches: DEAD, ...over });
    if (link) w.feed(link, { waitS: linkWaitS });
    attempts.forEach((a) => w.attempt(a));
    w.driver.step(); // the plan
    w.fly(flight.level ?? TOP, flight);
    w.driver.step();
    return w;
  };
  const threeOf = (attempt) => Array(3).fill(attempt);

  it('gives up a slow fragment: the level and cap written first, then the engine’s abandon, once', () => {
    const w = world({ aheadS: 36, stretches: DEAD });
    w.feed(300);
    w.driver.step(); // the plan writes the lowest rung
    const frag = w.fly(TOP, { ageS: 6 }); // no byte yet: 4,881.6 kbit at 300 kbit/s is 16.3 s, over 36 − 20
    let atAbandon = null;
    w.abandon.mockImplementation(() => {
      atAbandon = { level: w.hls.manualLevel, cap: w.hls.autoLevelCapping };
    });

    for (let i = 0; i < 4; i += 1) w.driver.step();

    expect(w.abandon).toHaveBeenCalledTimes(1);
    expect(w.abandon).toHaveBeenCalledWith(frag);
    expect(atAbandon).toEqual({ level: 0, cap: 0 });
  });

  it('writes the target before the abandon when the plan’s rung is not yet the level', () => {
    // hls.js holds 360p, whose 2,808 kbit take 9.4 s at 300 kbit/s: over 25 − 20; the plan says the lowest rung.
    const w = world({ first: 1, aheadS: 25, stretches: DEAD });
    w.feed(300);
    w.fly(1, { ageS: 6 });
    let level = null;
    w.abandon.mockImplementation(() => {
      level = w.hls.manualLevel;
    });

    w.driver.step();

    expect(level).toBe(0);
  });

  // Each scenario is abandoned just under one film in hand and not just over it: the remaining time against h − 20 s.
  const half = { ageS: 6, firstAfterS: 1, loadedKbit: FRAGMENT_KBIT / 2 };
  const timeouts = threeOf({ waitS: 12.5, transferS: 0, cause: 'timeout' });
  it.each([
    ['16.0 s to go (305.1 kbit/s, no byte)', { link: 305.1, flight: { ageS: 6 } }, 36.05, 35.95],
    [
      'half loaded, first byte in, Now wait 8: 8.0 s, no wait term',
      { link: 305.1, linkWaitS: 8, flight: half },
      28.05,
      27.95,
    ],
    [
      'a size from the response (4,000 kbit): 13.1 s',
      { link: 305.1, flight: { ageS: 6, total: 500_000 } },
      33.2,
      33,
    ],
    [
      'Ŵ_now 12.5 counted as 10: 4 s of wait, 0.24 s of transfer',
      { link: 20000, attempts: timeouts, flight: { ageS: 6 } },
      25,
      24,
    ],
  ])('judges %s by h − 20 s to a tenth of a second', (_name, scenario, safeAheadS, slowAheadS) => {
    expect(run({ ...scenario, aheadS: safeAheadS }).abandon).not.toHaveBeenCalled();
    expect(run({ ...scenario, aheadS: slowAheadS }).abandon).toHaveBeenCalledTimes(1);
  });

  it.each([
    [3.9, false],
    [4, true],
  ])('waits for 4 s of age: at %f s abandoned is %s', (ageS, expected) => {
    expect(run({ flight: { ageS } }).abandon).toHaveBeenCalledTimes(expected ? 1 : 0);
  });

  it.each([
    [7.5, true], // 0.5 s of wait left and 4 s of transfer: 4.5 s over 4.25
    [8.5, false], // no wait left: 4.0 s
  ])(
    'counts the wait left up to Now’s wait of 8 s: no byte at %f s abandoned is %s',
    (ageS, expected) => {
      const attempts = threeOf({ waitS: 8, kbps: 1220.4 });
      const w = run({ aheadS: 24.25, link: 0, attempts, flight: { ageS } });
      expect(w.abandon).toHaveBeenCalledTimes(expected ? 1 : 0);
    },
  );

  it('abandons nothing at h 300, and nothing at the safety rung however slow', () => {
    const attempts = threeOf({ waitS: 5, kbps: 1220.4 });
    expect(
      run({ aheadS: 300, link: 0, attempts, flight: { ageS: 12 } }).abandon,
    ).not.toHaveBeenCalled();
    // 240p's 1,296 kbit at 100 kbit/s take 13 s, over 25 − 20: slow, but at the safety rung.
    const at = run({ aheadS: 25, link: 100, over: { first: 0 }, flight: { level: 0, ageS: 30 } });
    expect(at.abandon).not.toHaveBeenCalled();
  });

  it('is the safety rung’s, in or out of the net: at h 50 a fragment 48.8 s from done is abandoned', () => {
    const w = run({ aheadS: 50, link: 100, flight: { ageS: 4.5 } });

    expect(w.safety()).toBe(false);
    expect(w.abandon).toHaveBeenCalledTimes(1);
  });

  describe('after a new network generation (Now holds nothing but the attempt judged)', () => {
    // Age 6 with no byte: the wait left is 4 s; a 4 s 480p fragment at the previous generation's 3,000 kbit/s adds 1.6 s.
    const afterChange = ({ aheadS, previous }) => {
      const w = world({ aheadS, stretches: DEAD });
      if (previous) w.feed(previous);
      w.clock.generation = 1;
      w.tick(1000);
      w.fly(TOP, { ageS: 6 });
      w.driver.step();
      return w.abandon;
    };

    it('abandons nothing at h 300, with the previous generation’s rate or with none', () => {
      expect(afterChange({ aheadS: 300, previous: 3000 })).not.toHaveBeenCalled();
      expect(afterChange({ aheadS: 300, previous: 0 })).not.toHaveBeenCalled();
    });

    it('abandons at h 25 with the previous generation’s rate (5.6 s over 5) and not with none (4 s)', () => {
      expect(4 + FRAGMENT_KBIT / 3000).toBeGreaterThan(5);
      expect(afterChange({ aheadS: 25, previous: 3000 })).toHaveBeenCalledTimes(1);
      expect(afterChange({ aheadS: 25, previous: 0 })).not.toHaveBeenCalled();
    });
  });

  it('leaves a fragment below the safety rung alone too', () => {
    // Now fills 360p (800 kbit/s): the safety rung is 360p; the fragment in flight is 240p's.
    const w = world({ aheadS: 20 });
    w.fly(0, { ageS: 8, firstAfterS: 0, loadedKbit: (800 / 0.8) * 4 });

    w.driver.step();

    expect(w.abandon).not.toHaveBeenCalled();
  });

  describe('its target, the highest rung at or below the safety rung with a playlist held', () => {
    // The estimate is unusable and Now (the fragment in flight, 800 kbit/s, 4 s old) fills 360p: the net's choice is 360p.
    const net = (without) => {
      const w = world({ aheadS: 20 });
      without.forEach((level) => delete w.hls.levels[level].details);
      w.fly(TOP, { ageS: 4, firstAfterS: 0, loadedKbit: (800 / 0.8) * 4 });
      w.driver.step();
      return w;
    };

    it.each([
      ['the safety rung itself when its playlist is held', [], 1],
      ['the rung below when the safety rung’s playlist is not held', [1], 0],
    ])('is %s', (_name, without, level) => {
      const w = net(without);
      expect(w.hls.loadLevel).toBe(level);
      expect(w.abandon).toHaveBeenCalledTimes(1);
    });

    it('is none when no playlist is held: only the level is written, to the safety rung, and nothing is aborted', () => {
      const w = net([0, 1]);
      expect(w.hls.manualLevel).toBe(1);
      expect(w.abandon).not.toHaveBeenCalled();
    });
  });

  it('is not repeated once made, and does nothing with no fragment in flight or one with no start', () => {
    const w = world({ aheadS: 36, stretches: DEAD });
    w.feed(300);
    w.driver.step();
    w.driver.step(); // nothing in flight
    expect(w.abandon).not.toHaveBeenCalled();

    const frag = w.fly(TOP, { ageS: 6 });
    frag.stats.loading.start = 0; // not begun
    w.driver.step();
    expect(w.abandon).not.toHaveBeenCalled();

    frag.stats.loading.start = w.clock.ms - 6000;
    for (let i = 0; i < 4; i += 1) w.driver.step();
    expect(w.abandon).toHaveBeenCalledTimes(1);
  });
});
