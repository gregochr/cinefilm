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
  // Every playlist is held (`details`), as after hls.js has fetched it; a test that wants one missing deletes it.
  hls.manifest(
    levels.map((level) => ({ ...level, details: {} })),
    first,
  );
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

  it('searches again at once on a seek and writes a level whose playlist is held', () => {
    const w = world({ aheadS: 300 });
    w.feed(20000);
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });
    w.driver.step();
    expect(w.hls.loadLevel).toBe(0); // in flight: held

    w.tick(1000); // well inside the 5 s: only a seek searches now
    w.driver.onSeeking();

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('writes nothing on a seek for a level whose playlist hls.js has not loaded, and the landing does', () => {
    const w = world({ aheadS: 300 });
    w.feed(20000);
    delete w.hls.levels[TOP].details;
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });

    w.driver.onSeeking();
    expect(w.hls.loadLevel).toBe(0);
    expect(w.hls.levelWrites).toHaveLength(1);

    w.loaded(0); // the fragment hls.js kept in flight lands: now the level is written
    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('keeps the fragment in flight through a seek: a step after it still waits for the landing', () => {
    const w = world({ aheadS: 300 });
    w.feed(20000);
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });
    w.driver.onSeeking(); // writes 480p (held) and keeps `flying`
    w.hls.currentLevel = 0; // hls.js is still on the fragment it kept
    w.tick(GEAR_STEP_MS);

    w.driver.step();

    expect(w.hls.levelWrites).toHaveLength(2); // the manifest's and the seek's: a step with a fragment in flight writes none
    expect(w.hls.loadLevel).toBe(0);
    w.driver.onFragLoading({ level: TOP, sn: 2, type: 'main' }); // replaced by the next fragment, as hls.js does
    w.driver.onFragEnded();
    w.tick(GEAR_STEP_MS);
    w.driver.step();
    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('writes before a media-error recovery, on the plan it has, without searching', () => {
    const w = world();
    w.feed(20000);
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });
    w.driver.step(); // searches; a fragment is in flight, so nothing is written
    expect(w.hls.loadLevel).toBe(0);
    const read = vi.spyOn(w.memory.supply, 'read');

    w.driver.beforeRecover();

    expect(w.hls.loadLevel).toBe(TOP);
    expect(read).not.toHaveBeenCalled();
  });

  it('leaves a bounce to hls.js: its next idle tick puts the manual level back, and the gear writes nothing', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    w.loaded(TOP);
    const writes = w.hls.levelWrites.length;

    w.hls.fetchLevel(1); // the bounce: `level` moved, the manual level did not
    w.hls.tickIdle(); // hls.js's next idle tick restores the manual level, so the retry loads at the gear's rung
    expect(w.hls.loadLevel).toBe(TOP);
    w.loaded(TOP);

    expect(w.hls.levelWrites).toHaveLength(writes);
  });

  it('writes its level again if a landing finds hls.js between a bounce and its idle tick', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    w.loaded(TOP);
    const writes = w.hls.levelWrites.length;
    w.loaded(TOP);
    expect(w.hls.levelWrites).toHaveLength(writes); // already there: nothing to write

    w.hls.fetchLevel(1); // the bounce, and the landing comes before the idle tick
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

  it('holds a pair in force through the band: 720p alone is feasible but not 1.05 × r(720p) better', () => {
    // 480p with 720p on a link that cannot carry 720p alone; then a link that can. The search's rate is 720p's own,
    // under 1.05 × r(b), so the pair stays; without the band the plan would be 720p alone.
    const w = world({ levels: LEVELS_720, renditions: RENDITIONS_720 });
    w.feed(2000);
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: 2, b: 3 });
    expect(w.driver.snapshot().f).toBeLessThan(1);

    w.tick(GEAR_STEP_MS);
    w.feed(6000, { activeS: 700 });
    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ a: 2, b: 3, f: 1 });
  });
});

describe('the floor pair’s exit', () => {
  // A link 360p cannot keep the keep on at 150 s in hand: the floor pair (240p, 360p) at its least 240p share, 240p
  // playing at first. At a landing, before the next search, 360p alone passing the floor test (live film in hand)
  // ends the pair at once.
  const floorWorld = () => {
    const w = world({ aheadS: 150 });
    w.feed(500);
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: 0, b: 1, floorTest: true });
    expect(w.hls.loadLevel).toBe(0);
    return w;
  };

  it('leaves the lower rung at the landing where 360p alone passes the floor test', () => {
    const w = floorWorld();
    w.state.aheadS = 600; // more film in hand than the search saw

    w.loaded(0);

    expect(w.hls.loadLevel).toBe(1);
  });

  it('stays on the pair while 360p alone still fails it', () => {
    const w = floorWorld();
    w.state.aheadS = 140;

    w.loaded(0);

    expect(w.hls.loadLevel).toBe(0);
  });
});

describe('the floor pair’s exit from an a-run', () => {
  // 500 kbit/s at 200 s in hand: the floor pair plays a 360p run of 240 s of film, then a 240p run. 360p alone passing
  // the floor test (more film in hand than the last search saw) ends that a-run at once.
  const inAnARun = () => {
    const w = world({ aheadS: 200 });
    w.feed(500);
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: 0, b: 1, floorTest: true });
    for (let i = 0; i < 60; i += 1) w.loaded(1); // the b-run's 240 s of film
    expect(w.hls.loadLevel).toBe(0);
    return w;
  };

  it('ends the a-run at the landing where 360p alone passes the floor test', () => {
    const w = inAnARun();
    w.state.aheadS = 600;

    w.loaded(0);

    expect(w.hls.loadLevel).toBe(1);
  });

  it('plays the a-run on while it does not', () => {
    const w = inAnARun();

    w.loaded(0);

    expect(w.hls.loadLevel).toBe(0);
  });
});

describe('what the driver hands the search', () => {
  it('plans every rung on the slump’s whole remainder, not the near term’s minute', () => {
    // A slump 120 s old (Now at 600 kbit/s since the good link ended): Now stands for its 120 s remainder at every rung,
    // so 480p and 360p cannot keep the film in hand, and 240p alone plays (a minute of Now would have left 360p).
    const w = world({ aheadS: 200, first: TOP });
    w.feed(20000, { activeS: 300 });
    w.driver.step();
    w.feed(600, { activeS: 30 });
    w.driver.step(); // the slump begins
    w.tick(120_000);

    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ a: 0, b: 1, floorTest: true });
    expect(w.driver.snapshot().f).toBeGreaterThan(0.9);
  });

  it('reads the film left from the duration and the playhead: near the end a rung that would fail E mid-film plays', () => {
    // 480p on 1,100 kbit/s loses film (γ 0.9): over 900 s it cannot end with E, so mid-film the plan is 360p with a share
    // of 480p; with 400 s left E is 0 and 480p plays alone.
    const mid = world({ duration: 7200 });
    mid.feed(1100);
    mid.driver.step();
    expect(mid.driver.snapshot()).toMatchObject({ a: 1, b: 2 });

    const end = world({ duration: 1000 }); // playhead 600: 400 s left
    end.feed(1100);
    end.driver.step();
    expect(end.driver.snapshot()).toMatchObject({ a: TOP, b: null });
  });

  it('takes the playhead off the duration: 400 s left of 4,000 s is the end, 3,400 s left is not', () => {
    const late = world({ duration: 4000 });
    late.video.currentTime = 3600;
    late.feed(1100);
    late.driver.step();
    expect(late.driver.snapshot()).toMatchObject({ a: TOP, b: null });

    const early = world({ duration: 4000 }); // playhead 600
    early.feed(1100);
    early.driver.step();
    expect(early.driver.snapshot()).toMatchObject({ a: 1, b: 2 });
  });

  it('reads the film left again at a landing: the playhead has moved on since the search', () => {
    const w = world({ duration: 4000, aheadS: 200 });
    w.feed(900);
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: 1, b: 2 });
    expect(w.hls.loadLevel).toBe(1); // a 480p run is not feasible with 3,400 s of film to keep E for

    w.video.currentTime = 3600; // 400 s left: no end target to keep
    w.loaded(1);

    expect(w.hls.loadLevel).toBe(2);
  });

  it('hands in the look-ahead’s stretches: a dead stretch 30 s ahead lowers the rung on the train', () => {
    const dead = { start: 30, end: 260, need: 250, duration: 230, begun: false };
    const clear = world({ aheadS: 200, onTrain: true });
    clear.feed(1830); // γ(480p) 1.5, γ(360p) 2.6, γ(240p) 5.6
    clear.driver.step();
    expect(clear.driver.snapshot().a).toBe(TOP);

    const blocked = world({ aheadS: 200, onTrain: true, stretches: [dead] });
    blocked.feed(1830);
    blocked.driver.step();

    expect(blocked.driver.snapshot()).toMatchObject({ a: 0, floorTest: true });
  });

  it('judges a slump at the gear’s rung: one at 480p and not at 240p lengthens K as it ages', () => {
    const w = world({ first: TOP });
    w.feed(20000, { activeS: 150 });
    w.driver.step(); // the gear is at 480p
    expect(w.driver.snapshot().kS).toBe(90);

    w.feed(900, { activeS: 30 }); // Now: γ(480p) 0.74 is under 1, γ(240p) 2.8 is not
    w.driver.step(); // the slump begins at 480p, the rung the gear is on
    w.tick(120_000);

    expect(w.driver.snapshot().kS).toBe(180); // 1.5 × the slump's 120 s
  });

  it('plans a landing on the film in hand it has then, not the search’s: more film starts a b-run the search could not', () => {
    const w = world({ onTrain: true, aheadS: 200 });
    w.feed(1000.7); // γ(480p) 0.82, γ(360p) 1.43
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: 1, b: 2 });
    expect(w.hls.loadLevel).toBe(1); // a 240 s b-run would take h under the keep: 360p first

    w.state.aheadS = 320; // a minute of it arrived since
    w.loaded(1);

    expect(w.hls.loadLevel).toBe(2);
  });
});

describe('the driver’s own state', () => {
  it('does not move the mix on a seek that writes nothing: the film is not counted as a b-run', () => {
    const w = world({ onTrain: true, aheadS: 200 });
    w.feed(1000.7);
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: 1, b: 2, phase: 'a' });
    expect(w.hls.loadLevel).toBe(1);

    w.state.aheadS = 320; // enough film in hand for a b-run
    delete w.hls.levels[TOP].details; // but 480p's playlist is not held
    w.driver.onSeeking();

    expect(w.hls.loadLevel).toBe(1);
    expect(w.driver.snapshot().phase).toBe('a');

    w.loaded(1); // the landing starts the b-run, and writes it
    expect(w.hls.loadLevel).toBe(TOP);
    expect(w.driver.snapshot().phase).toBe('b');
  });

  it('drops its plan when the estimate is gone: a landing then writes nothing', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    expect(w.hls.loadLevel).toBe(TOP);
    w.hls.currentLevel = 0; // off the gear's level, so a stale plan would write
    const writes = w.hls.levelWrites.length;
    w.memory.supply.reset(); // a new edition: nothing is known
    w.tick(GEAR_STEP_MS);

    w.loaded(0);

    expect(w.hls.levelWrites).toHaveLength(writes);
    expect(w.driver.snapshot().f).toBeNull();
  });

  it('is not in flight after a landing: the next step writes with no FRAG_LOADING between', () => {
    const w = world();
    w.feed(20000);
    w.driver.onFragLoading({ level: 0, sn: 1, type: 'main' });
    w.loaded(0);
    expect(w.hls.loadLevel).toBe(TOP);

    w.feed(150, { activeS: 700 }); // the link falls
    w.driver.step();

    expect(w.hls.loadLevel).toBe(0);
  });

  it('counts a seek as a step: the next one is 5 s later, not before', () => {
    const w = world();
    const read = vi.spyOn(w.memory.supply, 'read');
    w.feed(20000);
    w.driver.onSeeking();
    expect(read).toHaveBeenCalledTimes(1);

    w.tick(GEAR_STEP_MS - 1);
    w.driver.step();
    expect(read).toHaveBeenCalledTimes(1);

    w.tick(1);
    w.driver.step();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('a landing with no timeupdate (the video is waiting)', () => {
  it('searches again at a landing 5 s after the last search: a link that has died lowers the rung', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    expect(w.hls.loadLevel).toBe(TOP);

    w.feed(150, { activeS: 700 }); // 30 s and more pass with no timeupdate
    w.loaded(TOP);

    expect(w.hls.loadLevel).toBe(0);
  });

  it('does not search at a landing inside the 5 s: 4,999 ms no, 5 s yes', () => {
    const w = world();
    const read = vi.spyOn(w.memory.supply, 'read');
    w.feed(20000);
    w.driver.step();
    expect(read).toHaveBeenCalledTimes(1);

    w.tick(GEAR_STEP_MS - 1);
    w.loaded(TOP);
    expect(read).toHaveBeenCalledTimes(1);

    w.tick(1);
    w.loaded(TOP);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('searches at the first landing when no step has run yet', () => {
    const w = world();
    const read = vi.spyOn(w.memory.supply, 'read');
    w.feed(20000);

    w.loaded(0);

    expect(read).toHaveBeenCalledTimes(1);
    expect(w.hls.loadLevel).toBe(TOP);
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

  it('puts a pair that reaches over the cap in order: (480p, 720p) at f under 1, then the train', () => {
    const w = world({ ...ladder });
    w.feed(2000);
    w.driver.step();
    expect(w.driver.snapshot()).toMatchObject({ a: TOP, b: 3 });
    expect(w.driver.snapshot().f).toBeLessThan(1);

    w.memory.onTrain = true;
    w.tick(GEAR_STEP_MS);
    w.driver.step();

    expect(w.driver.snapshot().a).toBeLessThanOrEqual(TOP);
    expect(w.hls.loadLevel).toBeLessThanOrEqual(TOP);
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

  it('is never below the stated rate: 40 s of cheap fragments leave the pair that 1,100 kbit/s allows', () => {
    // 480p alone does not keep the film on 1,100 kbit/s at its stated rate (γ 0.9): the pair (360p, 480p). The fragments
    // come first, so no pair is in force to hold the plan (the band).
    const w = world();
    for (let i = 0; i < 10; i += 1) w.loaded(TOP, { stats: { loaded: 10 } });
    w.feed(1100);

    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ a: 1, b: 2 });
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

    // At 100 s: E' = 70 under K' 90: nothing is usable, so Now's branches choose (G4a2): Now fills 480p at 1.5 times.
    const dry = world({ onTrain: true, first: TOP });
    cut(dry, 100);
    dry.feed(20000);
    dry.driver.step();
    expect(dry.hls.loadLevel).toBe(TOP);
    dry.loaded(TOP);
    expect(dry.hls.loadLevel).toBe(TOP);
    expect(dry.hls.levelWrites).toHaveLength(1); // the manifest's, and no other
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
      keepS: 90,
      rateKbps: null,
      phase: 'a',
      safety: false,
      safetyDrops: 0,
      forcedSafety: 0,
      under45AtS: null,
      slackS: null,
      depthCut: false,
    });

    w.feed(20000);
    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ level: TOP, a: TOP, b: null, f: 0, kS: 90 });
  });

  it('gives the keep now (at least 45 s, at most the film left) and r* as the plan’s rate, null with no plan', () => {
    const w = world();
    w.feed(20000);
    w.driver.step();
    const { rateKbps } = w.driver.snapshot();
    expect(rateKbps).toBeGreaterThan(0);

    const near = world({ duration: 630 }); // playhead 600
    expect(near.driver.snapshot().keepS).toBe(30); // film left under the keep
    expect(near.driver.snapshot().rateKbps).toBeNull();
  });

  it('gives K′ for the keep on a depth-cut plan, where it differs from K', () => {
    const w = world({ onTrain: true }); // K starts at 180 on the train
    w.feed(20000);
    w.hls.config.maxMaxBufferLength = 180; // a cut: K′ = max(90, min(180, 180 − 60)) = 120
    w.driver.step();

    expect(w.driver.snapshot()).toMatchObject({ kS: 180, keepS: 120, depthCut: true });
  });
});
