import { describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { HLS_CONFIG, LEVELS, LEVELS_720, RENDITIONS, RENDITIONS_720 } from '../test/gearRig.js';
import {
  COST_MIN_FILM_S,
  DEFAULT_FRAGMENT_S,
  DEPTH_WRITE_BACK_MS,
  GEAR_STEP_MS,
  createGearDriver,
} from './gearDriver.js';
import { createGearMemory } from './gearMemory.js';

// The gear's driver on a fake hls.js, with the real search, mix and link estimate (gearing-plan.md, G4a1). The links
// are fed as the estimate sees them after its caution (see `feed`), so `kbps` below is what the gear plans on.
const TOP = 2; // the 480p level; 720p is 3 on the ladder that has it
const FIRST = { 240: 0, 360: 1, 480: 2 };

function world({
  levels = LEVELS,
  renditions = RENDITIONS,
  first = FIRST[240],
  aheadS = 300,
  onTrain = false,
  stretches = [],
  config = {},
  duration = 7200,
} = {}) {
  let nowMs = 1_000_000;
  const hls = new FakeHls({ ...HLS_CONFIG, ...config });
  const video = { currentTime: 600, duration };
  const state = { aheadS, stretches };
  const memory = createGearMemory({ now: () => nowMs, generation: () => 0 });
  memory.onTrain = onTrain;
  const driver = createGearDriver({
    hls,
    video,
    memory,
    clock: () => nowMs,
    renditions,
    filmAheadS: () => state.aheadS,
    stretches: () => state.stretches,
  });
  hls.manifest(levels, first);
  driver.onManifest(first);
  // `activeS` seconds of fragments at `kbps` (the estimate's, after its 0.8 and 1.25 cautions), ending now.
  const feed = (kbps, { waitS = 0, activeS = 60 } = {}) => {
    const each = waitS / 1.25 + 3.2;
    for (let i = 0; i < Math.ceil(activeS / each); i += 1) {
      memory.supply.record({
        startMs: nowMs - 4000,
        endMs: nowMs,
        waitS: waitS / 1.25,
        transferS: 3.2,
        bytes: (kbps * 1000 * 4) / 8,
        cause: 'completed',
      });
      nowMs += 4000;
    }
  };
  const loaded = (level, over = {}) =>
    driver.onFragLoaded({ level, duration: 4, stats: { loaded: 1000 }, ...over });
  return {
    hls,
    video,
    memory,
    driver,
    state,
    feed,
    loaded,
    tick: (ms) => {
      nowMs += ms;
    },
    now: () => nowMs,
  };
}

describe('the manifest', () => {
  it('writes the first level’s cap and then the level, once', () => {
    const w = world({ first: FIRST[360] });

    expect(w.hls.writes).toEqual([
      { kind: 'cap', value: 1 },
      { kind: 'level', value: 1 },
    ]);
    expect(w.hls.manualLevel).toBe(1);

    w.driver.onManifest(1); // a second manifest (a reload) with the level and cap already there
    expect(w.hls.writes).toHaveLength(2);
  });

  it('keeps the rung chosen so far across a reloaded manifest', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    expect(w.driver.snapshot().level).toBe(TOP);

    w.driver.onManifest(0);

    expect(w.driver.snapshot().level).toBe(TOP);
  });
});

describe('before the estimate is usable (the first 20 s)', () => {
  it('holds the first level: nothing is written at a step or a landing', () => {
    const w = world({ first: FIRST[360] });
    w.feed(20000, { activeS: 19 }); // 6 attempts of 3.2 s: 19.2 s of active time

    w.driver.step();
    w.loaded(1);

    expect(w.hls.levelWrites).toHaveLength(1); // the manifest's
    expect(w.driver.snapshot()).toMatchObject({ level: 1, f: null, a: null, b: null });
  });

  it('chooses from the first attempt that makes the active time 20 s, not before', () => {
    const w = world({ first: FIRST[360] });
    w.feed(20000, { activeS: 22 }); // 7 attempts: 22.4 s

    w.driver.step();

    expect(w.hls.loadLevel).toBe(TOP);
  });
});

describe('the write moments', () => {
  it('writes at a step with nothing in flight, and searches again 5 s on, not 4,999 ms', () => {
    const w = world();
    const read = vi.spyOn(w.memory.supply, 'read');
    w.feed(20000);
    w.driver.step(); // the first search: the rung rises to 480p
    expect(w.hls.loadLevel).toBe(TOP);
    expect(read).toHaveBeenCalledTimes(1);

    w.tick(GEAR_STEP_MS - 1);
    w.driver.step();
    expect(read).toHaveBeenCalledTimes(1);

    w.tick(1);
    w.driver.step();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('falls to the lowest rung at the next search when the link collapses', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    w.feed(150, { activeS: 700 }); // the clock is far on, so the next step searches
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0);
  });

  it('writes nothing at a step while a fragment is in flight, and at its landing instead', () => {
    const w = world();
    w.feed(20000);
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });

    w.driver.step();
    expect(w.hls.loadLevel).toBe(0);
    expect(w.hls.levelWrites).toHaveLength(1);

    w.loaded(0);
    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('writes at a step once the fragment in flight failed or was aborted', () => {
    const w = world();
    w.feed(20000);
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0);

    w.driver.onFragEnded();
    w.tick(GEAR_STEP_MS);
    w.driver.step();

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('searches again at once on a seek, with the film in hand it has now, and writes', () => {
    const w = world({ aheadS: 300 });
    w.feed(20000);
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0); // in flight: held

    w.driver.onSeeking(); // the fragment was aborted by the seek: nothing is in flight

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('writes before a media-error recovery, on the plan it has, without searching', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    expect(w.hls.loadLevel).toBe(TOP);
    w.hls.fetchLevel(0); // a bounce took the level down; the manual level is still 480p
    expect(w.hls.loadLevel).toBe(0);
    const writes = w.hls.levelWrites.length;

    w.driver.beforeRecover();

    expect(w.hls.levelWrites).toHaveLength(writes + 1);
    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('writes the gear’s level again after a bounce, at the next landing, and not otherwise', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    w.loaded(TOP);
    const writes = w.hls.levelWrites.length;
    w.loaded(TOP);
    expect(w.hls.levelWrites).toHaveLength(writes); // already there: nothing to write

    w.hls.fetchLevel(1); // the bounce: `level` moved, the manual level did not
    w.loaded(1);

    expect(w.hls.levelWrites).toHaveLength(writes + 1);
    expect(w.hls.levelWrites.at(-1).level).toBe(TOP);
    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('writes the cap first, then the level, and only what differs', () => {
    const w = world({ first: FIRST[240] });
    w.feed(20000);
    w.hls.writes.length = 0;

    w.driver.step();

    expect(w.hls.writes).toEqual([
      { kind: 'cap', value: TOP },
      { kind: 'level', value: TOP },
    ]);
  });

  it('refuses a write inside one of its own (a write fires LEVEL_SWITCHING), and settles at the next step', () => {
    const w = world();
    w.feed(20000);
    // A listener of LEVEL_SWITCHING, once, that meets another write moment (a seek) with the level off the gear's
    // (a bounce): a nested write would have work to do.
    let met = false;
    w.hls.on(FakeHls.Events.LEVEL_SWITCHING, () => {
      if (met) return;
      met = true;
      w.hls.currentLevel = 0;
      w.driver.onSeeking();
    });

    w.driver.step();

    expect(w.hls.levelWrites).toHaveLength(2); // the manifest's and the one write: the nested one was refused
    expect(w.hls.loadLevel).toBe(0);
    w.driver.step(); // the refused write is tried again, outside any dispatch
    expect(w.hls.levelWrites).toHaveLength(3);
    expect(w.hls.levelWrites.every((write) => !write.switching)).toBe(true);
    expect(w.hls.loadLevel).toBe(TOP);
  });
});

describe('mechanism D: the climb', () => {
  it('goes back to 480p at the next feasible run: the landing, once the link has been good again', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    expect(w.hls.loadLevel).toBe(TOP);

    w.feed(150, { activeS: 700 });
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0); // the fall is at once

    w.feed(20000, { activeS: 700 });
    w.driver.onFragLoading({ level: 0, sn: 9, type: 'main' }); // a fragment is in flight: the rise waits for it
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0);
    w.loaded(0);

    expect(w.hls.loadLevel).toBe(TOP);
    expect(w.hls.levelWrites.map((write) => write.level)).toEqual([0, TOP, 0, TOP]);
  });
});

describe('a pair and a floor', () => {
  it('plays 480p alone on a link that carries it, and says no floor test was needed', () => {
    const w = world();
    w.feed(20000);

    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ level: TOP, a: TOP, floorTest: false });
  });

  it('takes the floor chain on a link 360p cannot keep the keep on, and marks it', () => {
    const w = world({ aheadS: 150 });
    w.feed(500); // 360p's 702 kbit/s is out of reach: γ 0.71

    w.driver.step();

    const snap = w.driver.snapshot();
    expect(snap.floorTest).toBe(true);
    expect(snap.level).toBeLessThanOrEqual(1);
  });

  it('hands the pair in force back to the search, so an unchanged link keeps its plan', () => {
    // (The band itself, 1.04 and 1.06 × r(b), is `gear.js`'s and tested there.)
    const w = world();
    w.feed(20000);
    w.driver.step();
    const pair = { a: w.driver.snapshot().a, b: w.driver.snapshot().b };

    w.tick(GEAR_STEP_MS);
    w.driver.step();

    expect({ a: w.driver.snapshot().a, b: w.driver.snapshot().b }).toEqual(pair);
  });
});

describe('the train', () => {
  const ladder = { levels: LEVELS_720, renditions: RENDITIONS_720 };

  it('caps the rungs at 480p while the place answer train stands, and not otherwise', () => {
    const away = world({ ...ladder, onTrain: true });
    away.feed(30000);
    away.driver.step();
    expect(away.hls.loadLevel).toBe(TOP);

    const home = world({ ...ladder, onTrain: false });
    home.feed(30000);
    home.driver.step();
    expect(home.hls.loadLevel).toBe(3);
  });

  it('lifts the cap again when the place answer goes, at the next search', () => {
    const w = world({ ...ladder, onTrain: true });
    w.feed(30000);
    w.driver.step();
    expect(w.hls.loadLevel).toBe(TOP);

    w.memory.onTrain = false;
    w.tick(GEAR_STEP_MS);
    w.driver.step();

    expect(w.hls.loadLevel).toBe(3);
  });

  it('keeps the cap and K 180 for the playback once a stretch list has been handed in', () => {
    const w = world({
      ...ladder,
      stretches: [{ start: 300, end: 400, need: 200 }],
    });
    w.feed(30000);
    w.driver.step();
    expect(w.memory.train).toEqual({ fromList: true });
    expect(w.hls.loadLevel).toBe(TOP);
    expect(w.driver.snapshot().kS).toBe(180);

    w.state.stretches = []; // the list is empty again; the train is still the train
    w.tick(GEAR_STEP_MS);
    w.driver.step();

    expect(w.hls.loadLevel).toBe(TOP);
    expect(w.driver.snapshot().kS).toBe(180);
  });

  it('does not meet a rung that the cap took out of the ladder in the pair it had', () => {
    const w = world({ ...ladder, onTrain: false });
    w.feed(30000);
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: 3 }); // 720p, off the train

    w.memory.onTrain = true;
    w.tick(GEAR_STEP_MS);
    w.driver.step();

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('starts K at 180 on the train and no lower', () => {
    const w = world({ onTrain: true });
    w.feed(20000);

    w.driver.step();

    expect(w.driver.snapshot().kS).toBe(180);
  });
});

describe('a rung’s measured cost', () => {
  // 480p's stated r is 1,220 kbit/s; a link of 1,500 kbit/s carries it. Once 30 s of film have been fetched at it and
  // cost 3,000 kbit/s (600 s of film's worth a minute: 1,500,000 bytes for 4 s) it does not.
  const fetchedAt480 = (w, filmS) => {
    const fragments = Math.floor(filmS / 4);
    for (let i = 0; i < fragments; i += 1) w.loaded(TOP, { stats: { loaded: 1_500_000 } });
  };

  it('counts once 30 s of film are fetched: 28 s not, 32 s yes', () => {
    expect(COST_MIN_FILM_S).toBe(30);
    const early = world();
    early.feed(1500);
    early.driver.step();
    expect(early.hls.loadLevel).toBe(TOP);
    fetchedAt480(early, 28);
    early.tick(GEAR_STEP_MS);
    early.driver.step();
    expect(early.hls.loadLevel).toBe(TOP);

    const late = world();
    late.feed(1500);
    late.driver.step();
    fetchedAt480(late, 32);
    late.tick(GEAR_STEP_MS);
    late.driver.step();
    expect(late.hls.loadLevel).toBeLessThan(TOP);
  });

  it('counts at 30 s of film and not at 29.9', () => {
    const under = world();
    under.feed(1500);
    under.driver.step();
    under.loaded(TOP, { duration: 29.9, stats: { loaded: 11_250_000 } });
    under.tick(GEAR_STEP_MS);
    under.driver.step();
    expect(under.hls.loadLevel).toBe(TOP);

    const exact = world();
    exact.feed(1500);
    exact.driver.step();
    exact.loaded(TOP, { duration: 30, stats: { loaded: 11_250_000 } });
    exact.tick(GEAR_STEP_MS);
    exact.driver.step();
    expect(exact.hls.loadLevel).toBeLessThan(TOP);
  });

  it('is never below the stated rate: a cheap fragment changes nothing', () => {
    const w = world();
    w.feed(1500);
    w.driver.step();
    for (let i = 0; i < 10; i += 1) w.loaded(TOP, { stats: { loaded: 10 } });
    w.tick(GEAR_STEP_MS);
    w.driver.step();

    expect(w.hls.loadLevel).toBe(TOP);
  });
});

describe('a fragment’s length', () => {
  // With a first byte that takes 1.25 s, short fragments waste the link: 480p at 2,000 kbit/s gives γ 1.08 on 4 s
  // fragments and 0.54 on 1 s ones, which cannot keep the film in hand.
  const with480 = (details) => {
    const w = world();
    if (details) w.hls.levels[TOP].details = details;
    w.feed(2000, { waitS: 1.25 });
    w.driver.step();
    return w.driver.snapshot().a; // the plan's lower rung: a pair (360p, 480p) may still play a 480p run first
  };

  it('is the server’s 4 s until the playlist says', () => {
    expect(DEFAULT_FRAGMENT_S).toBe(4);
    expect(with480(null)).toBe(TOP);
  });

  it('is the playlist’s target duration', () => {
    expect(with480({ targetduration: 1 })).toBeLessThan(TOP);
  });

  it('is its average target duration before its target duration', () => {
    expect(with480({ averagetargetduration: 4, targetduration: 1 })).toBe(TOP);
  });
});

describe('the depth hls.js lowers', () => {
  const cut = (w, to) => {
    w.hls.config.maxMaxBufferLength = to;
  };

  it('is written back 600 s after the last change seen: 599,999 ms no, 600,000 ms yes', () => {
    expect(DEPTH_WRITE_BACK_MS).toBe(600_000);
    const w = world();
    cut(w, 240); // hls.js's `BUFFER_FULL_ERROR` cut
    w.driver.step();
    expect(w.driver.snapshot().depthCut).toBe(true);

    w.tick(599_999);
    w.driver.step();
    expect(w.hls.config.maxMaxBufferLength).toBe(240);

    w.tick(1);
    w.driver.step();
    expect(w.hls.config.maxMaxBufferLength).toBe(HLS_CONFIG.maxMaxBufferLength);
    expect(w.driver.snapshot().depthCut).toBe(false);
  });

  it('counts from the last change seen, a tracker cut after the first included', () => {
    const w = world();
    cut(w, 240);
    w.driver.step();
    w.tick(300_000);
    cut(w, 120); // `clearTrackerIfNeeded` lowers it again
    w.driver.step();

    w.tick(599_999);
    w.driver.step();
    expect(w.hls.config.maxMaxBufferLength).toBe(120);

    w.tick(1);
    w.driver.step();
    expect(w.hls.config.maxMaxBufferLength).toBe(HLS_CONFIG.maxMaxBufferLength);
  });

  it('is watched at every call, between the 5 s searches', () => {
    const w = world();
    cut(w, 240);
    w.driver.step();
    w.tick(DEPTH_WRITE_BACK_MS - 2000);
    w.driver.step();

    w.tick(2000);
    w.driver.step(); // the clock moved 2 s since the last search: still the same 5 s step, and the write-back is on time

    expect(w.hls.config.maxMaxBufferLength).toBe(HLS_CONFIG.maxMaxBufferLength);
  });

  it('is never written when hls.js has not lowered it', () => {
    const w = world();
    w.driver.step();
    w.tick(DEPTH_WRITE_BACK_MS * 3);
    w.driver.step();

    expect(w.hls.config.maxMaxBufferLength).toBe(HLS_CONFIG.maxMaxBufferLength);
  });

  it('never raises it above what it was, whatever hls.js does to it later', () => {
    const w = world();
    w.hls.config.maxMaxBufferLength = 600; // above the original: not a cut
    w.driver.step();
    w.tick(DEPTH_WRITE_BACK_MS * 2);
    w.driver.step();

    expect(w.hls.config.maxMaxBufferLength).toBe(600);
    expect(w.driver.snapshot().depthCut).toBe(false);
  });

  it('is the search’s depth: a mild cut changes nothing, a cut to nothing usable holds the rung', () => {
    const mild = world({ config: {} });
    cut(mild, 300);
    mild.feed(20000);
    mild.driver.step();
    expect(mild.hls.loadLevel).toBe(TOP);
    expect(mild.driver.snapshot().depthCut).toBe(true);

    // On the train K starts at 180; a depth of 200 s leaves E at 170, under K: no rung is a candidate, K' = 140
    // and E' = 170 (usable), so the gear still plays its best rung.
    const train = world({ onTrain: true });
    cut(train, 200);
    train.feed(20000);
    train.driver.step();
    expect(train.hls.loadLevel).toBe(TOP);

    // At 100 s: E' = 70 under K' 90: nothing is usable. The safety net is G4a2's; the rung stands.
    const dry = world({ onTrain: true });
    cut(dry, 100);
    dry.feed(20000);
    dry.driver.step();
    expect(dry.hls.loadLevel).toBe(0);
    dry.loaded(0);
    expect(dry.hls.loadLevel).toBe(0);
  });
});

describe('the film’s own numbers', () => {
  it('reads an unknown duration as film without end, and does nothing before the manifest', () => {
    const w = world({ duration: Number.NaN });
    w.feed(20000);

    w.driver.step();

    expect(w.hls.loadLevel).toBe(TOP);

    const bare = new FakeHls({ ...HLS_CONFIG });
    const memory = createGearMemory({ now: () => 0, generation: () => 0 });
    const driver = createGearDriver({
      hls: bare,
      video: { currentTime: 0, duration: 100 },
      memory,
      clock: () => 0,
      renditions: RENDITIONS,
      filmAheadS: () => 0,
      stretches: () => [],
    });
    driver.step();
    driver.onSeeking();
    expect(bare.levelWrites).toEqual([]);
  });

  it('tells the chart’s numbers: level, pair, share and K, and the phase of the mix', () => {
    const w = world();
    expect(w.driver.snapshot()).toEqual({
      level: 0,
      a: null,
      b: null,
      f: null,
      floorTest: false,
      kS: 90,
      phase: 'a',
      depthCut: false,
    });

    w.feed(20000);
    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ level: TOP, a: TOP, b: null, f: 0, kS: 90 });
  });
});
