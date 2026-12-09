import { describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { HLS_CONFIG, LEVELS, RENDITIONS } from '../test/gearRig.js';
import { GEAR_STEP_MS, createGearDriver } from './gearDriver.js';
import { createGearMemory } from './gearMemory.js';
import { NEEDED_QUIET_STEPS } from './gear.js';

// The gear's driver with the bank on (gearing-plan.md, decisions 7 and 8; G4b), over a fake hls.js with the real search,
// mix and link estimate: what it writes (nothing), what it tells the front, the bank's answer and the abandon's
// branches. The engine's side (the front, hls.js's abort) is in hlsjsEngine.gearBank.test.js.
const TOP = 2;
const DEAD = [{ start: 1, end: 401, need: 0 }]; // a stretch the lowest rung cannot cross: the plan is the lowest rung

function world({
  aheadS = 36,
  stretches = [],
  onTrain = true,
  bankOn = true,
  bankS = null,
  leadS = 0,
  config = {},
} = {}) {
  const clock = { ms: 1_000_000 };
  const hls = new FakeHls({ ...HLS_CONFIG, ...config });
  const video = { currentTime: 600, duration: 7200 };
  const state = { aheadS, stretches, bankOn: false, flight: null }; // on after the manifest is written
  const memory = createGearMemory({ now: () => clock.ms, generation: () => 0 });
  memory.onTrain = onTrain;
  const bankRung = vi.fn();
  const bankAbandon = vi.fn();
  const abandon = vi.fn();
  const markAbandon = vi.fn();
  const driver = createGearDriver({
    hls,
    video,
    memory,
    clock: () => clock.ms,
    renditions: RENDITIONS,
    filmAheadS: () => state.aheadS,
    stretches: () => state.stretches,
    abandon,
    markAbandon,
    bankOn: () => state.bankOn,
    bankRung,
    bankFlight: () => state.flight,
    bankAbandon,
    bankSOf: () => bankS,
    leadS: () => leadS,
  });
  hls.manifest(
    LEVELS.map((level) => ({ ...level, details: {} })),
    TOP,
  );
  driver.onManifest(TOP);
  state.bankOn = bankOn;
  const feed = (kbps) => {
    for (let i = 0; i < 19; i += 1) {
      memory.supply.record({
        startMs: clock.ms - 4000,
        endMs: clock.ms,
        waitS: 0,
        transferS: 3.2,
        bytes: (kbps * 1000 * 4) / 8,
        cause: 'completed',
      });
      clock.ms += 4000;
    }
  };
  // A fragment of `level` in flight for `ageS`, no byte yet: the front's own fetch (`state.flight`) or hls.js's (`fly`).
  const fragOf = (level, ageS, sn = 7) => {
    const startMs = clock.ms - ageS * 1000;
    memory.inFlight = () => [{ startMs, firstMs: 0, bytes: 0, generation: 0 }];
    return {
      sn,
      level,
      type: 'main',
      duration: 4,
      stats: { loaded: 0, total: 0, aborted: false, loading: { start: startMs, first: 0, end: 0 } },
    };
  };
  return {
    hls,
    driver,
    state,
    memory,
    feed,
    clock,
    bankRung,
    bankAbandon,
    abandon,
    markAbandon,
    front: (level, ageS, sn) => {
      state.flight = fragOf(level, ageS, sn);
      return state.flight;
    },
    fly: (level, ageS, sn) => {
      const frag = fragOf(level, ageS, sn);
      driver.onFragLoading(frag);
      return frag;
    },
    // The next step is due: 5 s on. Make the fragments after it, so their ages are as given when the step judges them.
    later: () => {
      clock.ms += GEAR_STEP_MS;
    },
    nextStep: () => {
      clock.ms += GEAR_STEP_MS;
      driver.step();
    },
  };
}

describe('the gear with the bank on', () => {
  it('writes neither level nor cap: the rung it chooses goes to the front, and that is all', () => {
    const w = world({ aheadS: 200 });
    w.feed(1000.7); // the train: γ(480p) 0.82, γ(360p) 1.43, the plan (360p, 480p)
    const writes = w.hls.writes.length;

    w.driver.step();

    expect(w.hls.writes).toHaveLength(writes);
    expect(w.bankRung).toHaveBeenCalledWith(1); // 360p first: a 240 s b-run would take h under the keep
    expect(w.driver.level()).toBe(1);
  });

  it('counts the front’s film for the mix: a landing of the front’s with the film in hand for a b-run goes up to 480p', () => {
    const w = world({ aheadS: 200 });
    w.feed(1000.7);
    w.driver.step();
    expect(w.driver.snapshot().phase).toBe('a');

    w.state.aheadS = 320; // a minute of it arrived since
    w.driver.onBankFetched(4, '360p', 0);

    expect(w.driver.snapshot().phase).toBe('b');
    expect(w.bankRung).toHaveBeenLastCalledWith(TOP);
    expect(w.hls.levelWrites.filter((write) => write.level === TOP)).toHaveLength(1); // the manifest's, no other
  });

  it('counts the front’s film through the b-run: after 240 s of it the run ends and the front is back on 360p', () => {
    const w = world({ aheadS: 320 });
    w.feed(1000.7);
    w.driver.step();
    w.driver.onBankFetched(4, '360p', 0);
    expect(w.driver.snapshot().phase).toBe('b');

    w.driver.onBankFetched(240, '480p', 0); // the b-run's 240 s

    expect(w.driver.snapshot().phase).toBe('a');
    expect(w.bankRung).toHaveBeenLastCalledWith(1);
  });

  it('counts only film fetched at the rung the mix is on: the front held at 360p by the rise lock advances nothing', () => {
    const w = world({ aheadS: 320 });
    w.feed(1000.7);
    w.driver.step();
    w.driver.onBankFetched(4, '360p', 0); // the b-run starts: the gear says 480p

    w.driver.onBankFetched(240, '360p', 0); // the front is still at 360p, locked from rising
    expect(w.driver.snapshot().phase).toBe('b');

    w.driver.onBankFetched(240, '480p', 0); // after the rise
    expect(w.driver.snapshot().phase).toBe('a');
  });

  it('is told once for a rung the front already has: no change is the engine’s to ignore, and nothing is written', () => {
    const w = world({ aheadS: 200 });
    w.feed(1000.7);
    w.driver.step();
    w.driver.onBankFetched(4, '360p', 0);
    w.driver.onBankFetched(4, '360p', 0);

    expect(w.bankRung.mock.calls.every(([level]) => level === 1)).toBe(true);
    expect(w.hls.capWrites).toEqual([TOP]);
  });

  it('keeps a seek’s decision to the front, whatever playlist hls.js holds', () => {
    const w = world({ aheadS: 320 });
    w.feed(1000.7);
    delete w.hls.levels[TOP].details;

    w.driver.onSeeking();

    expect(w.bankRung).toHaveBeenCalled(); // the bank holds the playlists: no hls.js load to wait for
    expect(w.hls.capWrites).toEqual([TOP]);
  });

  it('writes the gear’s level and cap at the release, never -1', () => {
    const w = world({ aheadS: 200 });
    w.feed(1000.7);
    w.driver.step();
    w.hls.loadLevel = 2; // the bank's manual level, as `holdBankLevelAt` writes it
    w.state.bankOn = false;
    const before = w.hls.writes.length;

    w.driver.onBankRelease();

    expect(w.hls.writes.slice(before)).toEqual([
      { kind: 'cap', value: 1 },
      { kind: 'level', value: 1 },
    ]);
    expect(w.hls.levelWrites.some((write) => write.level === -1)).toBe(false);
  });

  it('does not write at the release a level whose playlist hls.js does not hold: the bank’s level stands, the next landing writes it', () => {
    const w = world({ aheadS: 200 });
    w.feed(1000.7);
    w.driver.step();
    w.hls.loadLevel = 2; // the bank's manual level
    delete w.hls.levels[1].details; // the pick, 360p, has never been loaded
    w.state.bankOn = false;
    const before = w.hls.writes.length;

    w.driver.onBankRelease();
    expect(w.hls.writes).toHaveLength(before);
    expect(w.hls.manualLevel).toBe(2);

    w.driver.onFragLoaded({ level: 2, duration: 4, stats: { loaded: 1 } });
    expect(w.hls.writes.slice(before)).toEqual([
      { kind: 'cap', value: 1 },
      { kind: 'level', value: 1 },
    ]);
  });

  it('writes the rung it last chose at the release when it has no plan (the estimate unusable)', () => {
    const w = world({ aheadS: 200 });
    w.driver.onBankFetched(4, '480p', 0); // nothing is known: no plan, no pick, the rung the manifest wrote stands
    w.hls.loadLevel = 0;
    w.state.bankOn = false;

    w.driver.onBankRelease();

    expect(w.hls.manualLevel).toBe(TOP);
    expect(w.hls.autoLevelCapping).toBe(TOP);
  });
});

describe('the bank’s answer', () => {
  // A stretch 60 s ahead that needs 900 s of film, dead for 720 s of it on the train's keep of 180.
  const LONG = [{ start: 60, end: 780, need: 900 }];
  const planned = (stretches) => {
    const w = world({ aheadS: 300, stretches });
    w.feed(1000.7);
    w.driver.step();
    return w;
  };

  it('is null while the estimate is unusable', () => {
    const w = world();
    w.driver.step();
    expect(w.driver.bankAnswer()).toBeNull();
  });

  it('needs the bank when R at r* rises above hls.js’s depth in view: a long dead stretch, not a short one', () => {
    const long = planned(LONG).driver.bankAnswer();
    const short = planned([{ start: 60, end: 120, need: 0 }]).driver.bankAnswer();

    expect(long.needed).toBe(true);
    expect(long.requiredS).toBeGreaterThan(480);
    expect(short.needed).toBe(false);
    expect(short.requiredS).toBeLessThan(480);
  });

  it('hands the front R at r* at the next stretch’s start, not the largest R in view', () => {
    const answer = planned(LONG).driver.bankAnswer();
    // At t = 60 the 720 s dead stretch is still all to come: the keep plus all of it is needed there.
    expect(answer.frontNeedS).toBeGreaterThan(900);
    expect(answer.frontNeedS).toBeLessThanOrEqual(answer.requiredS);
    const begun = planned([{ start: 0, end: 720, need: 900 }]).driver.bankAnswer();
    expect(begun.frontNeedS).toBe(begun.requiredS);
    expect(planned([]).driver.bankAnswer().frontNeedS).toBe(0);
  });

  it('is the rung the gear plays now, for the front', () => {
    const w = planned(LONG);
    expect(w.driver.bankAnswer().rungId).toBe(RENDITIONS[w.driver.level()].id);
  });

  it('is judged against hls.js’s depth now: a depth cut to 240 s needs the bank for an R that 480 s does not', () => {
    const w = planned([{ start: 60, end: 200, need: 0 }]);
    const open = w.driver.bankAnswer();
    expect(open.requiredS).toBeGreaterThan(240);
    expect(open.requiredS).toBeLessThan(480);
    expect(open.needed).toBe(false);

    const cut = world({ aheadS: 300, stretches: [{ start: 60, end: 200, need: 0 }] });
    cut.feed(1000.7);
    cut.hls.config.maxMaxBufferLength = 240;
    cut.driver.step();

    expect(cut.driver.bankAnswer().needed).toBe(true);
  });

  it('is off only after 12 steps in a row more than a minute under the depth, not one fewer', () => {
    const w = planned(LONG);
    expect(w.driver.bankAnswer().needed).toBe(true);
    w.state.stretches = []; // R falls to the keep and a fragment
    w.nextStep();

    for (let i = 1; i < NEEDED_QUIET_STEPS; i += 1) {
      expect(w.driver.bankAnswer().needed).toBe(true);
    }
    expect(w.driver.bankAnswer().needed).toBe(false);
  });

  it('starts clean at a new episode: a need left over from the last one does not hold the bank on', () => {
    const w = planned(LONG);
    expect(w.driver.bankAnswer().needed).toBe(true);
    w.state.stretches = [{ start: 60, end: 120, need: 0 }]; // R between 420 and 480 would keep it needed
    w.nextStep();
    w.driver.resetNeeded();

    expect(w.driver.bankAnswer().needed).toBe(false);
  });
});

describe('the abandon with the bank on', () => {
  // The lowest rung plays (a dead stretch ahead), so a 480p fragment is above the safety rung; h 36 against a link of
  // 300 kbit/s: 4,881.6 kbit take 16.3 s, over 36 - 20.
  const slow = (over = {}) => {
    const w = world({ aheadS: 36, stretches: DEAD, ...over });
    w.feed(300);
    w.driver.step(); // the plan: the lowest rung
    w.later(); // the fragments below are made at the next step's time, so their ages are as given
    return w;
  };

  it('judges the front’s own fetch: the front’s rung first, then the restart at the held rung, once', () => {
    const w = slow();
    const flying = w.fly(TOP, 6);
    const own = w.front(TOP, 6);
    w.bankRung.mockClear();
    const writes = w.hls.writes.length;

    w.driver.step();

    expect(w.bankAbandon).toHaveBeenCalledTimes(1);
    expect(w.bankAbandon).toHaveBeenCalledWith({ sn: own.sn, level: 0, flying });
    expect(w.bankRung).toHaveBeenCalledWith(0);
    expect(w.bankRung.mock.invocationCallOrder[0]).toBeLessThan(
      w.bankAbandon.mock.invocationCallOrder[0],
    );
    expect(w.hls.writes).toHaveLength(writes);
    expect(w.abandon).not.toHaveBeenCalled();
    expect(w.markAbandon).not.toHaveBeenCalled();
  });

  it('is told no fragment of hls.js’s when it has none in flight (answered from held film)', () => {
    const w = slow();
    w.front(TOP, 6, 9);

    w.driver.step();

    expect(w.bankAbandon).toHaveBeenCalledWith({ sn: 9, level: 0, flying: null });
  });

  it('judges the fragment hls.js waits on when the front has none under way (a boundary copy)', () => {
    const w = slow();
    const flying = w.fly(TOP, 6);

    w.driver.step();

    expect(w.bankAbandon).toHaveBeenCalledTimes(1);
    expect(w.bankAbandon).toHaveBeenCalledWith({ sn: flying.sn, level: 0, flying });
  });

  it('judges the front’s fetch, not hls.js’s, when both are there: a fresh fetch of the front’s is not slow', () => {
    const w = slow();
    w.fly(TOP, 20);
    w.front(TOP, 1);

    w.driver.step();

    expect(w.bankAbandon).not.toHaveBeenCalled();
  });

  it('leaves a fragment at or under the safety rung alone', () => {
    const w = slow();
    w.front(0, 30);

    w.driver.step();

    expect(w.bankAbandon).not.toHaveBeenCalled();
  });

  it('with no playlist held at or below the safety rung: no abandon, no markAbandon, only the front’s rung', () => {
    const w = slow();
    delete w.hls.levels[0].details;
    w.fly(TOP, 6);
    w.front(TOP, 6);
    w.bankRung.mockClear();
    const writes = w.hls.writes.length;

    w.driver.step();

    expect(w.bankAbandon).not.toHaveBeenCalled();
    expect(w.markAbandon).not.toHaveBeenCalled();
    expect(w.abandon).not.toHaveBeenCalled();
    expect(w.bankRung).toHaveBeenCalledWith(0);
    expect(w.hls.writes).toHaveLength(writes);
  });

  it('is the bank’s alone: with it off the front’s fetch is not looked at, and hls.js’s is abandoned as ever', () => {
    const w = slow({ bankOn: false });
    w.front(TOP, 6);
    w.driver.step();
    expect(w.bankAbandon).not.toHaveBeenCalled();
    expect(w.abandon).not.toHaveBeenCalled();

    w.later();
    const flying = w.fly(TOP, 6);
    w.driver.step();

    expect(w.abandon).toHaveBeenCalledWith(flying);
    expect(w.bankAbandon).not.toHaveBeenCalled();
  });
});

describe('the search’s depth with the bank', () => {
  // 470 s in hand, a stretch from 60 s to 560 s the link does not cross: hls.js's 480 s of depth cannot carry it, so the
  // plan is the lowest rung; with the bank's capacity the depth after L is the front need, and a higher rung is feasible.
  const STRETCH = [{ start: 60, end: 560, need: 0 }];
  const levelOf = (opts) => {
    const w = world({ aheadS: 470, stretches: STRETCH, ...opts });
    w.feed(3000);
    w.driver.step();
    w.driver.bankAnswer(); // the front need the next search plans on (R at r* at the stretch's start)
    w.nextStep();
    return w.driver.snapshot().level;
  };

  it('plans above the lowest rung where the bank’s depth makes it feasible, and on the lowest without it', () => {
    expect(levelOf({ bankS: null })).toBe(0);
    expect(levelOf({ bankS: 4000 })).toBe(1);
  });

  it('keeps hls.js’s depth until L: a bank that cannot yet cover the buffer plans as without it', () => {
    expect(levelOf({ bankS: 4000, leadS: 1e6 })).toBe(0);
  });

  it('is told the last step’s front need: the next search plans on it', () => {
    const w = world({ aheadS: 470, stretches: STRETCH, bankS: 4000 });
    w.feed(3000);
    w.driver.step();
    const need = w.driver.bankAnswer().frontNeedS;
    expect(need).toBeGreaterThan(0);
    w.nextStep();
    expect(w.driver.bankAnswer().frontNeedS).toBeGreaterThan(0);
  });
});

describe('the depth the need is judged against', () => {
  // A 50 MB byte budget: hls.js's depth is 480 s at 360p and 327 s at 480p. The plan is the pair (360p, 480p) and R at r*
  // is 343 s: over the pair's depth, the smaller of the two, and under the lower rung's.
  it('is the smaller depth of a pair: R of 343 s needs the bank over 327 s though not over 480 s', () => {
    const w = world({
      aheadS: 400,
      stretches: [{ start: 60, end: 100, need: 0 }],
      config: { maxBufferSize: 50_000_000 },
    });
    w.feed(1000.7);
    w.driver.step();

    const answer = w.driver.bankAnswer();

    expect(w.driver.snapshot()).toMatchObject({ a: 1, b: 2 });
    expect(answer.requiredS).toBeGreaterThan(327);
    expect(answer.requiredS).toBeLessThan(480);
    expect(answer.needed).toBe(true);
  });
});

describe('the gear’s step from the bank', () => {
  const STRETCH = [{ start: 60, end: 400, need: 0 }];

  it('is run by the bank’s curve step when it is due, so a video with no timeupdate has a plan', () => {
    const w = world({ aheadS: 470, stretches: STRETCH });
    w.feed(3000);
    expect(w.driver.bankAnswer()).toBeNull();

    w.driver.refresh();

    expect(w.driver.bankAnswer().requiredS).toBeGreaterThan(480);
  });

  it('is not run again inside 5 s: the plan of the last step stands until the next is due', () => {
    const w = world({ aheadS: 470, stretches: STRETCH });
    w.feed(3000);
    w.driver.refresh();
    const before = w.driver.bankAnswer().requiredS;
    w.state.stretches = [];

    w.driver.refresh();
    expect(w.driver.bankAnswer().requiredS).toBe(before);

    w.later();
    w.driver.refresh();
    expect(w.driver.bankAnswer().requiredS).toBeLessThan(before);
  });

  it('is run by a landing of the front’s when it is due, as by hls.js’s own: a plan, and the rung for the front', () => {
    const w = world({ aheadS: 200 });
    w.feed(1000.7);

    w.driver.onBankFetched(4, '360p', 0);

    expect(w.driver.bankAnswer()).not.toBeNull(); // a plan: the search ran
    expect(w.bankRung).toHaveBeenCalledWith(1);
  });
});

describe('the front need the search plans on', () => {
  // 470 s in hand, a stretch from 60 s to 560 s: the lowest rung on hls.js's depth, the plan above it on the bank's.
  const STRETCH = [{ start: 60, end: 560, need: 0 }];
  const planned = () => {
    const w = world({ aheadS: 470, stretches: STRETCH, bankS: 4000 });
    w.feed(3000);
    return w;
  };
  const levelAfterSearch = (w) => {
    w.nextStep();
    return w.driver.snapshot().level;
  };

  it('is the last step’s: the next search plans on it, and a new episode, with it zero, does not', () => {
    const kept = planned();
    kept.driver.step();
    kept.driver.bankAnswer();
    expect(levelAfterSearch(kept)).toBe(1);

    const reset = planned();
    reset.driver.step();
    reset.driver.bankAnswer();
    reset.driver.resetNeeded();
    expect(levelAfterSearch(reset)).toBe(0);
  });

  it('is forgotten while no stretch is in view: the first search after one comes back plans on hls.js’s depth', () => {
    const w = planned();
    w.driver.step();
    w.driver.bankAnswer(); // a front need of the stretch
    w.state.stretches = [];
    w.nextStep(); // none in view: the engine asks for no answer, and the need is cleared
    w.state.stretches = STRETCH;

    w.nextStep();

    expect(w.driver.snapshot()).toMatchObject({ f: 0, floorTest: false });
  });
});

describe('a landing of the front’s', () => {
  it('watches the safety net: the film in hand under 45 s at a landing, between steps, is an entry', () => {
    const w = world({ aheadS: 300 });
    w.feed(1000.7);
    w.driver.step();
    w.nextStep(); // a plan stands with the film in hand at 60 s or more: the state is planned
    w.state.aheadS = 30;

    w.driver.onBankFetched(4, '360p', 0); // no step is due: the landing alone sees it

    expect(w.driver.snapshot()).toMatchObject({ safety: true, safetyDrops: 1 });
  });
});

describe('the front’s need and R', () => {
  // A short stretch now and a long one a quarter of an hour on: the film needed at the first one's start is less than the
  // film needed at the long one's start, which the link has gained back in between.
  const STRETCHES = [
    { start: 60, end: 100, need: 0 },
    { start: 1500, end: 2000, need: 0 },
  ];

  it('is R at the next stretch’s start, under the largest R in view', () => {
    const w = world({ aheadS: 300, stretches: STRETCHES });
    w.feed(3000);
    w.driver.step();

    const answer = w.driver.bankAnswer();

    // By hand: the keep is 180 s, one 240p fragment takes 4 × 324 / 3,000 = 0.432 s. At t = 60 the 40 dead seconds of the
    // first stretch are still to come: 180 + 40 + 0.432. The second stretch is 500 dead seconds on the keep: 680.432.
    expect(answer.frontNeedS).toBeCloseTo(220.432, 3);
    expect(answer.requiredS).toBeCloseTo(680.432, 3);
  });
});

describe('the measured cost of a rung from the front’s landings', () => {
  // 480p advertises 1,220 kbit/s and a link of 3,000 kbit/s carries it; once 30 s of the front's film at it has cost
  // 5,000 kbit/s the search plans on that, which the link cannot.
  const planAfter = (bytesPerLanding) => {
    const w = world({ aheadS: 300, stretches: [] });
    w.feed(3000);
    w.driver.step();
    expect(w.driver.snapshot().level).toBe(2);
    for (let i = 0; i < 8; i += 1) w.driver.onBankFetched(4, '480p', bytesPerLanding); // 32 s of film
    w.nextStep();
    return w.driver.snapshot().level;
  };

  it('is the one the search uses once 30 s of film have been fetched at the rung', () => {
    expect(planAfter(2_500_000)).toBeLessThan(2); // 5,000 kbit/s measured
  });

  it('is what the front fetched, not what the rung advertises: landings that cost the advertised figure change nothing', () => {
    expect(planAfter(610_200)).toBe(2); // 1,220.4 kbit/s
  });
});

describe('the measured cost at the rung a landing came from', () => {
  // The train: the plan is (360p, 480p), the b-run is on and the gear wants 480p, but the front, locked from rising for a
  // minute, lands at the lower rung: 32 s of film at a cost per second `bytes` of each 4 s landing makes.
  const after = (rungId, bytes) => {
    const w = world({ aheadS: 200 });
    w.feed(1000.7);
    w.driver.step();
    w.state.aheadS = 320;
    w.driver.onBankFetched(4, '360p', 351_000); // the b-run starts: the gear wants 480p
    expect(w.driver.level()).toBe(2);
    for (let i = 0; i < 8; i += 1) w.driver.onBankFetched(4, rungId, bytes);
    w.nextStep();
    return w.driver.snapshot();
  };

  it('is the rung the front fetched at, not the one the gear wants: 360p at 6,000 kbit/s ends the plan on 360p', () => {
    expect(after('360p', 351_000)).toMatchObject({ a: 1, b: 2 }); // its advertised cost
    expect(after('360p', 3_000_000)).toMatchObject({ a: 0, b: 1 }); // 240p and 360p: 360p's 6,000 kbit/s on a link of 1,000
  });

  it('counts the lowest rung too: 240p at 6,000 kbit/s brings the lowest rung’s path under 45 s, which its advertised cost does not', () => {
    expect(after('240p', 162_000).under45AtS).toBeNull(); // 324 kbit/s
    expect(after('240p', 3_000_000).under45AtS).toBe(327); // 13 landings of 24 s each leave 60 s, under 45 after 15 s more: 13 × 24 + 15
  });
});
