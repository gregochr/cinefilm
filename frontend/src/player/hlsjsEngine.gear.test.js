import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { HLS_CONFIG, LEVELS, LEVELS_720, RENDITIONS, RENDITIONS_720 } from '../test/gearRig.js';
import { DEPTH_WRITE_BACK_MS, GEAR_STEP_MS } from './gearDriver.js';
import { createGearMemory } from './gearMemory.js';
import { RECONNECT_MS, startHlsJs } from './hlsjsEngine.js';
import { HEALTHY_MS } from './stepGate.js';

// The gear's level rule in the engine (gearing-plan.md, G4a1; bank off) over a fake hls.js: where the level and the cap
// are written, what the old rules do not do under it, and what the playback's memory carries from one engine to the
// next. The gear's own numbers are in gearDriver.test.js and the settling tests.
beforeEach(() => {
  FakeHls.reset();
  vi.useFakeTimers();
});
const engines = [];
afterEach(() => {
  engines.splice(0).forEach((engine) => engine.destroy());
  vi.useRealTimers();
});

const TOP = 2;
const levelRule = (rule) => (rule === null ? {} : { levelRule: rule }); // null: the option left out

function world({
  rule = 'gear',
  auto = true,
  levels = LEVELS,
  renditions = RENDITIONS,
  first = 0,
  aheadS = 300,
  memory = null,
  clockMs = 1_000_000,
  Hls = FakeHls,
  prepare = null, // called with the playback's memory before the engine is built
} = {}) {
  const video = document.createElement('video');
  const state = { time: 600, aheadS, t: clockMs };
  Object.defineProperty(video, 'currentTime', { get: () => state.time });
  Object.defineProperty(video, 'duration', { get: () => 7200 });
  Object.defineProperty(video, 'buffered', {
    get: () => {
      const ranges = state.aheadS > 0 ? [[state.time, state.time + state.aheadS]] : [];
      return { length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] };
    },
  });
  const handlers = {
    onLevel: vi.fn(),
    onThroughput: vi.fn(),
    onReconnecting: vi.fn(),
    onSessionLost: vi.fn(),
    onFatal: vi.fn(),
    onFetching: vi.fn(),
    onCurve: vi.fn(),
    onGear: vi.fn(),
    onMarksForgotten: vi.fn(),
    onNetworkError: vi.fn(),
  };
  const gearMemory = memory ?? createGearMemory({ now: () => state.t, generation: () => 0 });
  prepare?.(gearMemory);
  const engine = startHlsJs({
    Hls,
    video,
    session: { masterUrl: '/m.m3u8', renditions },
    auto,
    startSeconds: 0,
    handlers,
    now: () => state.t,
    clock: () => state.t,
    fetch: () => new Promise(() => {}),
    gearMemory,
    ...levelRule(rule),
  });
  engines.push(engine);
  const hls = FakeHls.last;
  hls.config = { ...HLS_CONFIG, ...hls.config };
  // Every playlist is held (`details`), as after hls.js has fetched it.
  hls.manifest(
    levels.map((level) => ({ ...level, details: {} })),
    first,
  );
  // `activeS` seconds of fragments at `kbps` (the estimate's own, after its cautions), ending now.
  const feed = (kbps, activeS = 60) => {
    for (let i = 0; i < Math.ceil(activeS / 3.2); i += 1) {
      gearMemory.supply.record({
        startMs: state.t - 4000,
        endMs: state.t,
        waitS: 0,
        transferS: 3.2,
        bytes: (kbps * 1000 * 4) / 8,
        cause: 'completed',
      });
      state.t += 4000;
    }
  };
  const frag = (level, over = {}) => ({
    sn: 7,
    level,
    type: 'main',
    start: 604,
    duration: 4,
    stats: { loaded: 1000, retry: 0, loading: { start: 0, first: 0, end: 100 } },
    ...over,
  });
  return {
    engine,
    video,
    hls,
    handlers,
    state,
    feed,
    frag,
    memory: gearMemory,
    tick: (ms = 0) => {
      state.t += ms;
      video.dispatchEvent(new Event('timeupdate'));
    },
    seek: () => video.dispatchEvent(new Event('seeking')),
    loading: (f) => hls.fragLoading(f),
    loaded: (f) =>
      hls.emit(FakeHls.Events.FRAG_LOADED, {
        frag: f,
        part: null,
        payload: new ArrayBuffer(0),
        networkDetails: null,
      }),
  };
}

describe("'caps' is today's rules", () => {
  it('is the default: the gate caps at the first level, climbs a level after a healthy minute, and writes no level', () => {
    const w = world({ rule: null, first: 1 });
    expect(w.hls.capWrites).toEqual([1]);

    w.state.t += HEALTHY_MS;
    w.loaded(w.frag(1));

    expect(w.hls.capWrites).toEqual([1, 2]);
    expect(w.hls.levelWrites).toEqual([]);
    expect(w.hls.manualLevel).toBe(-1);
  });

  it("is what 'caps' says, the same", () => {
    const w = world({ rule: 'caps', first: 1 });
    w.feed(20000);
    w.tick(GEAR_STEP_MS);
    w.state.t += HEALTHY_MS;
    w.loaded(w.frag(1));
    w.seek();

    expect(w.hls.capWrites).toEqual([1, 2]);
    expect(w.hls.levelWrites).toEqual([]);
  });

  it('moves `fetched` on LEVEL_SWITCHING, as ever: a bounce is a fetch', () => {
    const w = world({ rule: 'caps' });
    w.hls.fetchLevel(2);
    w.hls.fetchLevel(0);

    expect(w.handlers.onFetching.mock.calls.map(([rung]) => rung)).toEqual(['480p', '240p']);
  });
});

describe('a pinned quality', () => {
  it('is untouched under the gear: no level, no cap', () => {
    const w = world({ auto: false });
    w.feed(20000);
    w.tick(GEAR_STEP_MS);
    w.loaded(w.frag(0));
    w.seek();
    w.state.t += HEALTHY_MS;
    w.tick();

    expect(w.hls.writes).toEqual([]);
    expect(w.hls.autoLevelCapping).toBe(-1);
    expect(w.hls.manualLevel).toBe(-1);
  });
});

describe('under the gear, the old rules are off', () => {
  it('writes the first level and its cap at the manifest, and the step gate never raises the cap', () => {
    const w = world({ first: 1 });
    expect(w.hls.writes).toEqual([
      { kind: 'cap', value: 1 },
      { kind: 'level', value: 1 },
    ]);

    w.state.t += HEALTHY_MS * 3; // three healthy minutes: the gate would have climbed two levels
    w.loaded(w.frag(1));
    w.loaded(w.frag(1));

    expect(w.hls.writes).toHaveLength(2);
  });

  it('is not pulled down by the gate: a timeout at a lower fetch leaves the cap where the gear put it', () => {
    // Under 'caps' the same timeout lowers the cap to the level being fetched; here only the gear writes the cap.
    const caps = world({ rule: 'caps', first: 1 });
    caps.hls.fetchLevel(0);
    caps.hls.error({
      type: 'networkError',
      details: 'fragLoadTimeOut',
      fatal: false,
      frag: caps.frag(0),
    });
    expect(caps.hls.capWrites).toEqual([1, 0]);

    const w = world({ first: 1 });
    w.loading(w.frag(0));
    w.hls.error({
      type: 'networkError',
      details: 'fragLoadTimeOut',
      fatal: false,
      frag: w.frag(0),
    });

    expect(w.hls.capWrites).toEqual([1]);
  });

  it('keeps forgetting the marks of rungs that are not fetched, as before', () => {
    const w = world({ first: 1 });
    w.hls.levels[0].fragmentError = 2;
    w.state.t += 60_001;
    w.hls.fragLoading(w.frag(1));
    w.hls.fragLoading(w.frag(1)); // the marks start their minute at the first sighting
    w.loaded(w.frag(1));
    w.state.t += 61_000;
    w.loaded(w.frag(1));

    expect(w.handlers.onMarksForgotten).toHaveBeenCalledWith(1);
    expect(w.hls.levels[0].fragmentError).toBe(0);
  });
});

describe('each write moment', () => {
  const ready = () => {
    const w = world({ first: 0 });
    w.feed(20000); // a link that carries 480p: the plan is 480p
    return w;
  };

  it('a step with nothing in flight (timeupdate) writes the cap and the level', () => {
    const w = ready();
    w.hls.writes.length = 0;

    w.tick();

    expect(w.hls.writes).toEqual([
      { kind: 'cap', value: TOP },
      { kind: 'level', value: TOP },
    ]);
  });

  it('a step with a fragment in flight writes nothing, and its landing does', () => {
    const w = ready();
    const f = w.frag(0);
    w.loading(f);
    w.tick();
    expect(w.hls.loadLevel).toBe(0);

    w.loaded(f);

    expect(w.hls.loadLevel).toBe(TOP);
    expect(w.hls.capWrites.at(-1)).toBe(TOP);
  });

  it('a waiting video (no timeupdate comes) steps too', () => {
    const w = ready();
    w.hls.writes.length = 0;

    w.video.dispatchEvent(new Event('waiting'));

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('a seek writes at once, 5 s or not since the search', () => {
    const w = ready();
    w.tick(); // search and write (480p)
    w.hls.fetchLevel(0); // a bounce
    expect(w.hls.loadLevel).toBe(0);
    const f = w.frag(0);
    w.loading(f);

    w.seek();

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('a media-error recovery writes before hls.js reloads, on the plan it has', () => {
    const w = ready();
    w.loading(w.frag(0));
    w.tick(); // searches, writes nothing: a fragment is in flight
    expect(w.hls.loadLevel).toBe(0);
    let writesAtRecovery = null;
    const reload = w.hls.recoverMediaError.getMockImplementation();
    w.hls.recoverMediaError.mockImplementation(() => {
      writesAtRecovery = w.hls.levelWrites.length;
      reload();
    });

    w.hls.error({ type: 'mediaError', details: 'bufferAppendError', fatal: true });

    expect(w.hls.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(writesAtRecovery).toBe(2); // the manifest's and the recovery's
    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('a failed fragment frees the next step to write', () => {
    const w = ready();
    const f = w.frag(0);
    w.loading(f);
    w.tick();
    expect(w.hls.loadLevel).toBe(0);

    w.hls.error({ type: 'networkError', details: 'fragLoadError', frag: f, fatal: false });
    w.tick(GEAR_STEP_MS);

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('an aborted fragment frees it too', () => {
    const w = ready();
    const f = w.frag(0);
    w.loading(f);
    w.tick();
    expect(w.hls.loadLevel).toBe(0);

    w.hls.fragAborted(f);
    w.tick(GEAR_STEP_MS);

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('is never inside a LEVEL_SWITCHING dispatch', () => {
    const w = ready();
    // A listener of LEVEL_SWITCHING that meets other write moments while the write is still dispatching.
    let met = false;
    w.hls.on(FakeHls.Events.LEVEL_SWITCHING, () => {
      if (met) return;
      met = true;
      w.hls.currentLevel = 0; // and a bounce has taken the level off the gear's, so a nested write would have work
      w.seek();
      w.tick();
      w.loaded(w.frag(0));
    });

    w.tick();
    w.loaded(w.frag(TOP));

    expect(w.hls.levelWrites.length).toBeGreaterThanOrEqual(2);
    expect(w.hls.levelWrites.every((write) => !write.switching)).toBe(true);
  });
});

describe('a bounce', () => {
  it('moves `level` only: `fetched` stays on the fragment, and hls.js puts the manual level back itself', () => {
    const w = world();
    w.feed(20000);
    w.tick(); // the gear's level: 480p
    const f = w.frag(TOP);
    w.loading(f);
    expect(w.handlers.onFetching).toHaveBeenLastCalledWith('480p');
    const calls = w.handlers.onFetching.mock.calls.length;
    const writes = w.hls.levelWrites.length;

    w.hls.fetchLevel(0); // the bounce: LEVEL_SWITCHING at 240p, the retry still in flight
    w.hls.tickIdle(); // hls.js's next idle tick restores the manual level

    expect(w.handlers.onFetching).toHaveBeenCalledTimes(calls); // `fetched` is still 480p
    w.engine.bankStretches([]);
    w.state.t += GEAR_STEP_MS;
    w.engine.bankStretches([]);
    expect(w.handlers.onCurve.mock.lastCall[0].rung).toBe(TOP);
    expect(w.hls.loadLevel).toBe(TOP);
    expect(w.hls.levelWrites).toHaveLength(writes); // the gear wrote nothing for it
  });

  it('is followed by `fetched` when a fragment really loads at the lower rung', () => {
    const w = world();
    w.feed(20000);
    w.tick();
    w.loading(w.frag(TOP));
    w.hls.fetchLevel(0);

    w.loading(w.frag(0, { sn: 8 })); // a fragment that loads at the bounced rung

    expect(w.handlers.onFetching).toHaveBeenLastCalledWith('240p');
  });

  it('says nothing for a level that is no rendition of the session, and the next real rung is still told', () => {
    const odd = {
      height: 999,
      bitrate: 9_999_999,
      averageBitrate: 9_000_000,
      maxBitrate: 9_999_999,
    };
    const w = world({ levels: [...LEVELS, odd] });

    w.loading(w.frag(3));
    expect(w.handlers.onFetching).not.toHaveBeenCalled();

    w.loading(w.frag(1, { sn: 8 }));
    expect(w.handlers.onFetching.mock.calls).toEqual([['360p']]);
  });

  it('is not told twice for a rung that is the same', () => {
    const w = world();
    w.loading(w.frag(1));
    w.loading(w.frag(1, { sn: 8 }));

    expect(w.handlers.onFetching.mock.calls).toEqual([['360p']]);
  });

  it('keeps the fragment in flight through the landing of an init segment or another track', () => {
    const w = world();
    w.feed(20000);
    w.loading({ sn: 'initSegment', level: 2, type: 'main' });
    w.loading(w.frag(2, { type: 'audio' }));
    expect(w.handlers.onFetching).not.toHaveBeenCalled();
    w.loading(w.frag(0)); // a main fragment is in flight
    w.tick();
    expect(w.hls.loadLevel).toBe(0);

    w.loaded({ sn: 'initSegment', level: 0, type: 'main', stats: { loaded: 10 } });
    w.loaded(w.frag(0, { type: 'audio' }));
    w.tick(GEAR_STEP_MS);
    expect(w.hls.loadLevel).toBe(0); // still in flight: no write

    w.loaded(w.frag(0));
    expect(w.hls.loadLevel).toBe(TOP);
  });
});

describe('the depth hls.js lowers', () => {
  it('is written back 600 s after the last change, 599,999 ms not, at a timeupdate', () => {
    const w = world();
    w.hls.config.maxMaxBufferLength = 240;
    w.tick();

    w.tick(DEPTH_WRITE_BACK_MS - 1);
    expect(w.hls.config.maxMaxBufferLength).toBe(240);

    w.tick(1);
    expect(w.hls.config.maxMaxBufferLength).toBe(HLS_CONFIG.maxMaxBufferLength);
  });
});

describe('the stretches the look-ahead hands in', () => {
  // An attempt of 25 s of active time: usable by itself, so `usable` says whether the estimate counted it.
  const attempt = (startMs, endMs) => ({
    startMs,
    endMs,
    waitS: 5,
    transferS: 20,
    bytes: 1_000_000,
    cause: 'completed',
  });
  const counted = (w) => w.memory.supply.at({ deltaS: 4, rateKbps: 700 }).usable;
  const T0 = 1_000_000;

  it('keep their time out of the estimate: attempts that overlap a stretch are not evidence', () => {
    const open = world();
    open.feed(20000, 30);
    expect(counted(open)).toBe(true);

    const covered = world();
    // The stretch is now: 0 s to 200 s from here.
    covered.engine.bankStretches([{ start: 0, end: 200, need: 100, duration: 200, begun: true }]);
    covered.feed(20000, 30); // the 30 s of attempts are inside the stretch
    expect(counted(covered)).toBe(false);
  });

  it('are counted before a stretch 30 s ahead, not from 30 s to its minute after, and again past that', () => {
    const list = [{ start: 30, end: 60, need: 100, duration: 30, begun: false }];
    const before = world();
    before.engine.bankStretches(list);
    before.memory.supply.record(attempt(T0 + 4_999, T0 + 29_999));
    expect(counted(before)).toBe(true);

    const touching = world();
    touching.engine.bankStretches(list);
    touching.memory.supply.record(attempt(T0 + 5_000, T0 + 30_000));
    expect(counted(touching)).toBe(false);

    const tail = world();
    tail.engine.bankStretches(list);
    tail.memory.supply.record(attempt(T0 + 95_000, T0 + 120_000)); // starts inside the minute after (60 s + 60 s)
    expect(counted(tail)).toBe(false);

    const after = world();
    after.engine.bankStretches(list);
    after.memory.supply.record(attempt(T0 + 120_001, T0 + 145_000));
    expect(counted(after)).toBe(true);
  });

  it('are kept through the minute after, when the look-ahead no longer lists them', () => {
    const w = world();
    w.engine.bankStretches([{ start: 30, end: 60, need: 100, duration: 30, begun: false }]);
    w.state.t = T0 + 45_000;
    w.engine.bankStretches([{ start: 0, end: 15, need: 100, duration: 30, begun: true }]);
    w.state.t = T0 + 70_000; // the stretch is over (60 s) and gone from the list
    w.engine.bankStretches([]);

    w.memory.supply.record(attempt(T0 + 65_000, T0 + 90_000)); // in the minute after it (until 120 s)

    expect(counted(w)).toBe(false);
  });

  it('forgets a stretch once its minute after is over', () => {
    const w = world();
    w.engine.bankStretches([{ start: 30, end: 60, need: 100, duration: 30, begun: false }]);
    w.state.t = T0 + 45_000;
    w.engine.bankStretches([{ start: 0, end: 15, need: 100, duration: 30, begun: true }]);
    w.state.t = T0 + 121_000;
    w.engine.bankStretches([]);

    expect(w.memory.known).toEqual([]);
    w.memory.supply.record(attempt(T0 + 121_001, T0 + 140_000));
    expect(counted(w)).toBe(true);
  });

  it('keep the earliest start of a stretch that has begun, as the list is handed in again', () => {
    const w = world();
    w.engine.bankStretches([{ start: 0, end: 100, need: 100, duration: 100, begun: true }]);
    w.state.t = T0 + 40_000;
    w.engine.bankStretches([{ start: 0, end: 60, need: 100, duration: 100, begun: true }]); // its start reads "now" again

    w.memory.supply.record(attempt(T0 + 10_000, T0 + 35_000)); // inside the stretch's first 40 s

    expect(counted(w)).toBe(false);
    expect(w.memory.known).toEqual([{ startMs: T0, endMs: T0 + 100_000 }]);
  });

  it('keep a stretch for its minute after and not a millisecond more: 60,000 ms yes, 60,001 ms no', () => {
    const list = [{ start: 0, end: 60, need: 100, duration: 60, begun: true }];
    const at = world();
    at.engine.bankStretches(list);
    at.state.t = T0 + 120_000;
    at.engine.bankStretches([]);
    expect(at.memory.known).toEqual([{ startMs: T0, endMs: T0 + 60_000 }]);

    const past = world();
    past.engine.bankStretches(list);
    past.state.t = T0 + 120_001;
    past.engine.bankStretches([]);
    expect(past.memory.known).toEqual([]);
  });

  it('take the new estimate of a stretch that has not begun, not the old one', () => {
    const w = world();
    w.engine.bankStretches([{ start: 30, end: 60, need: 100, duration: 30, begun: false }]);
    w.state.t = T0 + 10_000;
    w.engine.bankStretches([{ start: 35, end: 65, need: 100, duration: 30, begun: false }]); // it moved later

    expect(w.memory.known).toEqual([{ startMs: T0 + 45_000, endMs: T0 + 75_000 }]);
  });

  it('keep the later end of a stretch handed in again with an earlier one', () => {
    const w = world();
    w.engine.bankStretches([{ start: 0, end: 100, need: 100, duration: 100, begun: true }]);
    w.state.t = T0 + 40_000;
    w.engine.bankStretches([{ start: 0, end: 30, need: 100, duration: 100, begun: true }]); // it now reads shorter

    expect(w.memory.known).toEqual([{ startMs: T0, endMs: T0 + 100_000 }]);
  });

  it('keep their tails through a lapse (a null list)', () => {
    const w = world();
    w.engine.bankStretches([{ start: 0, end: 100, need: 100, duration: 100, begun: true }]);
    w.state.t = T0 + 50_000;
    w.engine.bankStretches(null);

    w.memory.supply.record(attempt(T0 + 55_000, T0 + 80_000));

    expect(counted(w)).toBe(false);
  });

  it('are the playback’s: the next engine has them, and a reset does not', () => {
    const first = world();
    first.engine.bankStretches([{ start: 0, end: 100, need: 100, duration: 100, begun: true }]);
    first.engine.destroy();

    const second = world({ memory: first.memory, clockMs: T0 + 10_000 });
    second.engine.bankStretches([]); // the new engine's first list, with the old stretch still in its tail
    second.memory.supply.record(attempt(T0 + 20_000, T0 + 45_000));
    expect(counted(second)).toBe(false);

    second.memory.reset();
    expect(second.memory.known).toEqual([]);
  });

  it('are known to the estimate under the gear only', () => {
    const caps = world({ rule: 'caps' });
    caps.engine.bankStretches([{ start: 0, end: 200, need: 100, duration: 200, begun: true }]);
    caps.feed(20000, 30);

    expect(counted(caps)).toBe(true);
  });

  it('may be null (lapsed) under the gear with none known', () => {
    const w = world();
    w.engine.bankStretches(null);
    w.feed(20000, 30);

    expect(counted(w)).toBe(true);
  });
});

describe('a fragment in flight that hls.js ends without an event', () => {
  const inFlight = () => {
    const w = world();
    w.feed(20000);
    w.loading(w.frag(0));
    w.tick(); // searches; a fragment is in flight, so nothing is written
    expect(w.hls.loadLevel).toBe(0);
    return w;
  };

  it('is ended by a restart (the reload aborts it)', () => {
    const w = inFlight();

    w.hls.error({ type: 'networkError', details: 'manifestLoadError', fatal: true });
    vi.advanceTimersByTime(RECONNECT_MS);
    w.tick(GEAR_STEP_MS);

    expect(w.hls.startLoad).toHaveBeenCalled();
    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('is ended by a media-error recovery (it detaches the media)', () => {
    const w = inFlight();
    w.hls.error({ type: 'mediaError', details: 'bufferAppendError', fatal: true });
    w.hls.currentLevel = 0; // the recovery has left hls.js on the old level
    w.tick(GEAR_STEP_MS);

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('is ended when the playlist of another level arrives (hls.js aborts it)', () => {
    const w = inFlight();

    w.hls.emit(FakeHls.Events.LEVEL_LOADED, { level: TOP });
    w.tick(GEAR_STEP_MS);

    expect(w.hls.loadLevel).toBe(TOP);
  });

  it('is not ended by the playlist of its own level', () => {
    const w = inFlight();

    w.hls.emit(FakeHls.Events.LEVEL_LOADED, { level: 0 });
    w.tick(GEAR_STEP_MS);

    expect(w.hls.loadLevel).toBe(0);
  });

  it('is not the gear’s business with the gear off', () => {
    const w = world({ rule: 'caps' });
    w.loading(w.frag(0));

    expect(() => w.hls.emit(FakeHls.Events.LEVEL_LOADED, { level: TOP })).not.toThrow();
  });
});

describe("the playback's memory through an engine rebuild", () => {
  it('carries the estimate, K and the train flag to the next engine', () => {
    const first = world({ levels: LEVELS_720, renditions: RENDITIONS_720 });
    first.feed(30000);
    first.engine.bankStretches([{ start: 300, end: 400, need: 200, duration: 100, begun: false }]);
    first.tick(); // a search: the stretch list makes it the train
    expect(first.memory.train).toEqual({ fromList: true });
    expect(first.hls.loadLevel).toBe(TOP); // never 720p on the train
    first.engine.destroy();

    // The same playback, a new engine (the session expired): same memory, no stretch list, no attempts of its own.
    const second = world({
      levels: LEVELS_720,
      renditions: RENDITIONS_720,
      memory: first.memory,
      clockMs: first.state.t,
    });
    expect(second.hls.loadLevel).toBe(0);

    second.tick(GEAR_STEP_MS); // its first search, on the estimate it did not make

    expect(second.hls.loadLevel).toBe(TOP);
    expect(second.memory.supply.keepS()).toBe(180);
    expect(second.memory.train).toEqual({ fromList: true });
  });

  it('is empty for an engine whose memory is reset (another edition)', () => {
    const first = world();
    first.feed(30000);
    first.tick();
    first.memory.reset();
    first.engine.destroy();

    const second = world({ memory: first.memory, clockMs: first.state.t });
    second.tick(GEAR_STEP_MS);

    expect(second.hls.loadLevel).toBe(0); // no estimate: the first level holds
  });

  it('is made, empty, when no one hands one in', () => {
    const video = document.createElement('video');
    const engine = startHlsJs({
      Hls: FakeHls,
      video,
      session: { masterUrl: '/m.m3u8', renditions: RENDITIONS },
      auto: true,
      startSeconds: 0,
      handlers: { onLevel: vi.fn(), onThroughput: vi.fn(), onReconnecting: vi.fn() },
      levelRule: 'gear',
      fetch: () => new Promise(() => {}),
    });
    engines.push(engine);
    FakeHls.last.manifest(LEVELS, 0);

    video.dispatchEvent(new Event('timeupdate'));

    expect(FakeHls.last.writes).toEqual([
      { kind: 'cap', value: 0 },
      { kind: 'level', value: 0 },
    ]);
  });
});

// The loader under the engine's wrappers (`hls.config.fLoader` builds the real chain around it), as hls.js's XHR loader
// behaves for what the abandon relies on: `stats.loading.start` set at `load`, `abort()` setting `stats.aborted` and
// reporting `onAbort` at once (`xhr-loader.ts`), the attempt loader's `abandon` marking that abort as evidence.
class StubLoader {
  constructor() {
    this.stats = { aborted: false, loaded: 0, total: 0, loading: { start: 0, first: 0, end: 0 } };
  }
  load(context, config, callbacks) {
    this.context = context;
    this.callbacks = callbacks;
  }
  abort() {
    this.stats.aborted = true;
    this.callbacks.onAbort(this.stats, this.context, null);
  }
  destroy() {}
}
class LoaderHls extends FakeHls {
  static DefaultConfig = { loader: StubLoader };
}

// A main fragment of `level` in flight for `ageS` seconds with no byte: hls.js's FRAG_LOADING, then the loader's load.
function flight(w, level, ageS) {
  const loader = new w.hls.config.fLoader(w.hls.config);
  const frag = w.hls.abortable({
    sn: 7,
    level,
    type: 'main',
    start: 604,
    duration: 4,
    stats: loader.stats,
  });
  const abortRequests = frag.abortRequests;
  frag.abortRequests = vi.fn(() => {
    abortRequests();
    loader.abort(); // `fragment.ts:397`: the fragment's loader aborts
  });
  frag.loader = loader;
  w.hls.fragLoading(frag);
  loader.load(
    { type: 'media-fragment', url: '/s.ts', frag },
    {},
    { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() },
  );
  loader.stats.loading.start = w.state.t;
  w.state.t += ageS * 1000;
  return frag;
}

describe('the safety net’s abandon (bank off)', () => {
  const prepare = (m) => vi.spyOn(m.supply, 'record');
  // The gear is on 480p on a fast link; then the link falls to 300 kbit/s and 25 s are in hand (a fragment in flight, so
  // the step makes no write of its own: the abandon's is the only one).
  const fall = () => {
    const w = world({ Hls: LoaderHls, aheadS: 300, prepare });
    w.feed(20000);
    w.tick();
    w.tick();
    expect([w.hls.manualLevel, w.hls.autoLevelCapping]).toEqual([TOP, TOP]);
    w.feed(300, 700);
    w.state.aheadS = 25;
    return w;
  };
  const slow = (over = {}) => {
    // The link gives 300 kbit/s: the lowest rung plays, and a 480p fragment (4,881.6 kbit) is 16 s from done.
    const w = world({
      Hls: LoaderHls,
      aheadS: 25,
      prepare,
      ...over,
    });
    w.feed(300);
    w.tick(); // the search writes the plan's rung
    return w;
  };

  it('writes the level, aborts the fragment, tells hls.js as its own emergency switch does, and records the attempt', async () => {
    const w = fall();
    const frag = flight(w, TOP, 6);
    const levelAtAbort = [];
    const abortRequests = frag.abortRequests;
    frag.abortRequests = vi.fn(() => {
      levelAtAbort.push({ level: w.hls.manualLevel, cap: w.hls.autoLevelCapping });
      abortRequests();
    });
    w.memory.supply.record.mockClear();

    w.tick();

    expect(frag.abortRequests).toHaveBeenCalledTimes(1);
    expect(levelAtAbort).toEqual([{ level: 0, cap: 0 }]); // moved from 480p by the abandon's own write
    expect(w.hls.trigger).toHaveBeenCalledTimes(1);
    expect(w.hls.trigger).toHaveBeenCalledWith(FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED, {
      frag,
      part: null,
      stats: frag.stats,
    });
    expect(frag.abortRequests.mock.invocationCallOrder[0]).toBeLessThan(
      w.hls.trigger.mock.invocationCallOrder[0],
    );
    expect(w.hls.idleTicks).toBe(1); // IDLE and a tick: hls.js asks again, at the level written
    expect(w.memory.supply.record).toHaveBeenCalledTimes(1);
    expect(w.memory.supply.record).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'abandoned', bytes: 0, transferS: 0, waitS: 6 }),
    );
  });

  it('with no playlist held only writes the level, and marks the attempt so hls.js’s own abort is the abandon’s', () => {
    const w = fall();
    delete w.hls.levels[0].details; // the safety rung's playlist is not loaded
    const frag = flight(w, TOP, 6);
    w.memory.supply.record.mockClear();

    w.tick();

    expect(w.hls.manualLevel).toBe(0); // the level and cap moved to the safety rung
    expect(w.hls.autoLevelCapping).toBe(0);
    expect(frag.abortRequests).not.toHaveBeenCalled();
    expect(w.hls.trigger).not.toHaveBeenCalled();
    expect(w.memory.supply.record).not.toHaveBeenCalled();
    frag.loader.abort(); // the arrival of the playlist aborts the fragment (`stream-controller.ts:644-652`)
    expect(w.memory.supply.record).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'abandoned' }),
    );
  });

  it('leaves a fragment hls.js has already aborted itself (a seek out of the buffer) alone', () => {
    const w = fall();
    const frag = flight(w, TOP, 6);
    frag.loader.abort(); // hls.js's own abort: its only signal is the non-fatal `aborted` error
    const writes = w.hls.writes.length;
    w.state.aheadS = 0;

    w.video.dispatchEvent(new Event('waiting'));

    expect(w.hls.trigger).not.toHaveBeenCalled();
    expect(w.hls.writes).toHaveLength(writes);
    expect(frag.abortRequests).not.toHaveBeenCalled();
  });

  it('is no retry: the abort error counts nothing, no reconnect, no restart of the loading', async () => {
    const w = slow();
    const frag = flight(w, TOP, 6);
    w.tick();

    await Promise.resolve(); // the aborted fragment's rejection reaches hls.js's error handler

    expect(w.handlers.onNetworkError).not.toHaveBeenCalled();
    expect(w.handlers.onReconnecting).not.toHaveBeenCalled();
    expect(w.hls.levels[TOP].fragmentError).toBe(0);
    expect(w.hls.startLoad).not.toHaveBeenCalled();
    expect(w.hls.stopLoad).not.toHaveBeenCalled();
    expect(w.hls.recoverMediaError).not.toHaveBeenCalled();
    expect(frag.stats.aborted).toBe(true);
  });

  it('is followed by hls.js’s next fragment at the level written, with no further write or abandon', () => {
    const w = slow();
    const frag = flight(w, TOP, 6);
    w.tick();
    const writes = w.hls.writes.length;

    flight(w, 0, 0); // hls.js's next FRAG_LOADING, at the manual level
    w.tick(1000);

    expect(frag.abortRequests).toHaveBeenCalledTimes(1);
    expect(w.hls.writes).toHaveLength(writes);
    expect(w.handlers.onFetching).toHaveBeenLastCalledWith('240p');
  });

  it("is the gear's alone: under 'caps' nothing is aborted, triggered or written, however slow", () => {
    const w = slow({ rule: 'caps', first: 1 });
    const frag = flight(w, TOP, 60);
    w.tick();

    expect(frag.abortRequests).not.toHaveBeenCalled();
    expect(w.hls.trigger).not.toHaveBeenCalled();
    expect(w.hls.levelWrites).toEqual([]);
    expect(w.engine.gearSnapshot()).toBeNull();
  });

  it('is not made for a pinned quality: nothing aborted, triggered or written', () => {
    const w = slow({ auto: false });
    const frag = flight(w, TOP, 60);
    w.tick();

    expect(frag.abortRequests).not.toHaveBeenCalled();
    expect(w.hls.trigger).not.toHaveBeenCalled();
    expect(w.hls.levelWrites).toEqual([]);
    expect(w.engine.gearSnapshot()).toBeNull();
  });
});

describe('the net across a reconnect', () => {
  it('counts an entry from a planned state, as the engine reads the film in hand', () => {
    const w = world({ aheadS: 300 });
    w.feed(20000);
    w.tick();
    w.tick();

    w.state.aheadS = 30;
    w.tick();

    expect(w.engine.gearSnapshot()).toMatchObject({ safety: true, safetyDrops: 1 });
  });

  it('marks the loading restarted by a reconnect as unplanned: an entry after it is not counted', () => {
    const w = world({ aheadS: 300 });
    w.feed(20000);
    w.tick(); // the search
    w.tick(); // a plan stands with the film in hand above 60 s: planned
    w.hls.error({ type: FakeHls.ErrorTypes.NETWORK_ERROR, details: 'fragLoadError', fatal: true });
    w.tick(GEAR_STEP_MS); // the film in hand is still 300 s and a plan stands: planned, until the restart
    w.tick();
    vi.advanceTimersByTime(RECONNECT_MS); // the restart

    w.state.aheadS = 30;
    w.tick();

    expect(w.engine.gearSnapshot()).toMatchObject({ safety: true, safetyDrops: 0 });
  });
});

describe('the chart’s step and the record under the gear (G5b)', () => {
  const stepOf = (w) => {
    w.engine.bankStretches([]);
    w.state.t += GEAR_STEP_MS;
    w.engine.bankStretches([]);
    return w.handlers.onCurve.mock.lastCall[0];
  };

  it('carries the keep, the slack, when the lowest rung’s path falls under 45 s, the pair and whether the net is on', () => {
    const w = world();
    w.feed(20000);
    w.tick(); // the plan

    const step = stepOf(w);
    const snap = w.engine.gearSnapshot();
    expect(step).toMatchObject({
      keepS: snap.keepS,
      under45AtS: snap.under45AtS,
      slackS: snap.slackS,
      lower: snap.a,
      upper: snap.b,
      share: snap.f,
      safety: false,
    });
    expect(step.keepS).toBeGreaterThanOrEqual(45);
    expect(step.lower).toBe(TOP);
  });

  it('says the net is on in the step that follows its entry', () => {
    const w = world();
    w.feed(20000);
    w.tick();
    w.tick(); // a planned state

    w.state.aheadS = 30;
    w.tick();

    const step = stepOf(w);
    expect(step.safety).toBe(true);
    expect(step).toMatchObject({ safetyDrops: 1, forcedSafety: 0 });
  });

  it('has none of them under the old rules', () => {
    const w = world({ rule: 'caps' });

    const step = stepOf(w);

    for (const name of ['keepS', 'under45AtS', 'slackS', 'lower', 'upper', 'share', 'safety']) {
      expect(step).not.toHaveProperty(name);
    }
    expect(w.handlers.onGear).not.toHaveBeenCalled();
  });

  it('tells the record r*, and each safety-net entry once, as the count since the last call', () => {
    const w = world();
    w.feed(20000);
    w.tick();
    w.tick(); // a planned state
    expect(w.handlers.onGear.mock.lastCall[0]).toEqual({
      safetyDrops: 0,
      forcedSafety: 0,
      rateKbps: expect.any(Number),
    });

    w.state.aheadS = 30;
    w.tick(); // the entry
    w.tick();
    w.tick();

    const drops = w.handlers.onGear.mock.calls.reduce((sum, [g]) => sum + g.safetyDrops, 0);
    expect(drops).toBe(1);
    expect(w.engine.gearSnapshot().safetyDrops).toBe(1);
  });

  it('tells a forced entry once, in both counts: the entry comes after the last plan’s under-45 crossing less its slack', () => {
    // The train case of the driver's tests: link 972 kbit/s, 200 s in hand, a dead stretch from 30 s to 260 s: the
    // lowest rung falls under 45 s at about 243 s.
    const w = world({ aheadS: 200, prepare: (memory) => (memory.onTrain = true) });
    w.engine.bankStretches([{ start: 30, end: 260, need: 0, duration: 230, begun: false }]);
    w.feed(972);
    w.tick();
    w.tick();
    expect(w.engine.gearSnapshot().under45AtS).toBeGreaterThan(200);

    w.state.aheadS = 44;
    w.tick(245_000); // the entry, at 245 s after the plan
    w.tick();
    w.tick();
    w.tick();

    const calls = w.handlers.onGear.mock.calls.map(([g]) => g);
    expect(calls.reduce((sum, g) => sum + g.safetyDrops, 0)).toBe(1);
    expect(calls.reduce((sum, g) => sum + g.forcedSafety, 0)).toBe(1);
    expect(w.engine.gearSnapshot()).toMatchObject({ safetyDrops: 1, forcedSafety: 1 });
  });

  it('runs without an onGear handler', () => {
    const w = world();
    w.handlers.onGear = undefined; // the engine holds the object it was given
    w.feed(20000);
    expect(() => w.tick()).not.toThrow();
  });
});
