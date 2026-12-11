import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { startHlsJs } from './hlsjsEngine.js';
import { HEALTHY_MS } from './stepGate.js';

// The end of the film (dip-plan.md, Phase 4) as the engine applies it: with the rest of the film buffered no rule of
// ours lowers the cap or the rung. The rules themselves are tested in their own files; here the curve answers as the
// test says, and the buffer, the duration and the link are the world's.
vi.mock('./bufferCurve.js', async (original) => ({
  ...(await original()),
  chooseCurve: vi.fn(),
  rungSafe: vi.fn(),
  limitFall: vi.fn((await original()).limitFall), // the real rule, watched
}));
const { chooseCurve, rungSafe, limitFall } = await import('./bufferCurve.js');

beforeEach(() => {
  FakeHls.reset();
  vi.useFakeTimers();
  chooseCurve.mockReset();
  chooseCurve.mockReturnValue(null);
  rungSafe.mockReset();
  rungSafe.mockReturnValue(true);
  limitFall.mockClear();
});
afterEach(() => vi.useRealTimers());

const PEAK_480 = 1_328_000;
const FRAGMENT_S = 10;
const LAST_S = 4; // the last fragment is often shorter than the target
const rung = (id, height, bitrate) => ({ id, height, bitrate, copy: false });
const held = [
  rung('240p', 240, 364_000),
  rung('360p', 360, 816_000),
  rung('480p', 480, PEAK_480),
  rung('720p', 720, 3_128_000),
];
const plain = [rung('a', 200, 400_000), rung('b', 300, 1_000_000), rung('c', 400, 1_500_000)];
const levelsOf = (rungs) => rungs.map(({ height, bitrate }) => ({ height, bitrate }));
const stats = (kbps) => ({
  loaded: kbps * 125,
  retry: 0,
  loading: { start: 0, first: 0, end: 1000 },
});
const FAST = 20_000;
const SLOW = 100;
const curveSays = (ceiling) => ({ ceiling, needed: false, frontNeed: 0, curve: [] });
const stretch = { start: 100, end: 160, need: 300, duration: 60, begun: false };

// A film of `duration` seconds (null: the media does not know it, as before its metadata), the playhead at 0 and
// `ahead` seconds buffered; the playlist says it is `duration` long too, in fragments of FRAGMENT_S.
function world(rungs, { duration = 480, playlistDuration = null, first = rungs.length - 1 } = {}) {
  const video = document.createElement('video');
  const state = { ahead: 0, time: 0, duration };
  Object.defineProperty(video, 'currentTime', { get: () => state.time });
  Object.defineProperty(video, 'duration', { get: () => state.duration });
  Object.defineProperty(video, 'buffered', {
    get: () => {
      const ranges = state.ahead > 0 ? [[state.time, state.time + state.ahead]] : [];
      return { length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] };
    },
  });
  let t = 0;
  const handlers = {
    onLevel: vi.fn(),
    onThroughput: vi.fn(),
    onReconnecting: vi.fn(),
    onSessionLost: vi.fn(),
    onFatal: vi.fn(),
    onRebank: vi.fn(),
  };
  const engine = startHlsJs({
    Hls: FakeHls,
    video,
    session: { masterUrl: '/m.m3u8', renditions: rungs },
    auto: true,
    startSeconds: 0,
    handlers,
    now: () => t,
    clock: () => t,
    fetch: () => new Promise(() => {}),
  });
  engines.push(engine);
  const hls = FakeHls.last;
  hls.manifest(levelsOf(rungs), first);
  // The playlist: `total` seconds, the last fragment LAST_S long (none when the total is unknown).
  const setPlaylist = (total) =>
    hls.levels.forEach((l) => {
      l.details = {
        targetduration: FRAGMENT_S,
        totalduration: total,
        fragments: Number.isFinite(total)
          ? [{ start: total - LAST_S, duration: LAST_S }]
          : undefined,
      };
    });
  setPlaylist(playlistDuration ?? duration);
  const env = {
    engine,
    handlers,
    video,
    hls,
    flushes: [],
    tick: () => video.dispatchEvent(new Event('timeupdate')),
    advance: (ms) => (t += ms),
    setAhead: (s) => (state.ahead = s),
    setTime: (s) => (state.time = s),
    setDuration: (s) => {
      state.duration = s;
      setPlaylist(s);
    },
    floor: () => hls.config.minAutoBitrate,
  };
  hls.trigger.mockImplementation((event, data) => env.flushes.push({ event, data }));
  return env;
}
const engines = [];
afterEach(() => engines.splice(0).forEach((engine) => engine.destroy()));

// hls.js on `fetched` with a fast link and `ahead` seconds in hand.
function engage(env, { fetched = 2, ahead = 480 } = {}) {
  env.hls.fetchLevel(fetched);
  env.hls.fragLoaded(stats(FAST));
  env.setAhead(ahead);
  env.tick();
}

// Ten-second fragments from 0 to 480 banked at `level`, left at 460 s ahead.
function bank(env, level) {
  for (let s = 0; s < 480; s += 10) {
    env.setAhead(Math.min(s + 10, 460));
    env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level, type: 'main' });
  }
}

// Banked at `level`, the cap one above, hls.js fetching the next: a re-bank may start at the next tick.
function ready(env, level) {
  env.hls.fetchLevel(level);
  for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
  env.advance(HEALTHY_MS);
  env.hls.fragLoaded(stats(FAST));
  bank(env, level);
  env.setAhead(480);
  env.hls.fetchLevel(level + 1);
}

// The curve's next step: 5 s on, with the curve saying `ceiling`.
function curveStep(env, ceiling) {
  chooseCurve.mockReturnValue(curveSays(ceiling));
  env.advance(5000);
  env.tick();
}

describe('the rest of the film buffered: the curve', () => {
  it('does not cap Auto, though the curve says 360p with a stretch ahead', () => {
    const env = world(held); // 480 s of film, all of it in the buffer
    env.engine.bankStretches([stretch]);
    engage(env);
    const before = env.hls.autoLevelCapping;
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).toBe(before);
    expect(env.floor()).toBe(PEAK_480);
  });

  it('lifts a cap it had set once the rest is buffered', () => {
    const env = world(held, { duration: 1000 });
    env.engine.bankStretches([stretch]);
    engage(env, { ahead: 480 });
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).toBe(1);
    env.setDuration(480); // the film's end is reached by the buffer
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).toBeGreaterThan(1);
  });

  it('caps Auto as before with the film not fully buffered (control)', () => {
    const env = world(held, { duration: 1000 });
    env.engine.bankStretches([stretch]);
    engage(env);
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('caps Auto as before with the last fragment still missing (a short one: the target is no margin)', () => {
    const env = world(held, { duration: 480 + LAST_S });
    env.engine.bankStretches([stretch]);
    engage(env);
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('counts as rest-buffered once the buffer is past the middle of the last fragment', () => {
    const env = world(held, { duration: 480 + LAST_S / 2 });
    env.engine.bankStretches([stretch]);
    engage(env);
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).not.toBe(1);
  });

  it('reads the playlist when the media does not know its duration yet', () => {
    const env = world(held, { duration: NaN, playlistDuration: 480 });
    env.engine.bankStretches([stretch]);
    engage(env);
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).not.toBe(1);
  });

  it('never counts as rest-buffered with no fragment list', () => {
    const env = world(held, { duration: 480, playlistDuration: NaN });
    env.engine.bankStretches([stretch]);
    engage(env);
    curveStep(env, '360p');
    expect(env.hls.autoLevelCapping).toBe(1);
  });
});

describe('stretches beyond the film’s end', () => {
  it('are dropped: with only such a stretch the curve is not asked and caps nothing', () => {
    const env = world(held, { duration: 1000 });
    env.engine.bankStretches([{ start: 700, end: 760, need: 300, duration: 60, begun: false }]);
    env.setTime(400); // 600 s of film remain: the stretch starts at 700 s from now
    engage(env, { ahead: 200 });
    curveStep(env, '360p');
    expect(chooseCurve).not.toHaveBeenCalled();
    expect(env.hls.autoLevelCapping).not.toBe(1);
  });

  it('are clipped: the curve is given a stretch that ends at the film’s end', () => {
    const env = world(held, { duration: 1000 });
    env.engine.bankStretches([{ start: 560, end: 700, need: 400, duration: 140, begun: false }]);
    env.setTime(400); // 600 s of film remain
    engage(env, { ahead: 200 });
    curveStep(env, null);
    const given = chooseCurve.mock.lastCall[0].stretches;
    expect(given).toEqual([{ start: 560, end: 600, need: 300, duration: 40, begun: false }]);
  });

  it('keep their effect while inside the film (control)', () => {
    const env = world(held, { duration: 1000 });
    env.engine.bankStretches([stretch]);
    engage(env, { ahead: 200 });
    curveStep(env, '360p');
    expect(chooseCurve.mock.lastCall[0].stretches).toEqual([stretch]);
    expect(env.hls.autoLevelCapping).toBe(1);
  });
});

describe('the rest of the film buffered: the floor hold', () => {
  // The link falls to 100 kbit/s: 480 s in hand last under 600 s at 480p's peak, so the hold lets go.
  const slowLink = (env) => {
    for (let i = 0; i < 6; i += 1) env.hls.fragLoaded(stats(SLOW));
    env.tick();
  };

  it('does not release on a slow link', () => {
    const env = world(held); // all 480 s buffered
    engage(env);
    expect(env.floor()).toBe(PEAK_480);
    slowLink(env);
    expect(env.floor()).toBe(PEAK_480);
  });

  it('releases on the slow link with the film not fully buffered (control)', () => {
    const env = world(held, { duration: 1000 });
    engage(env);
    expect(env.floor()).toBe(PEAK_480);
    slowLink(env);
    expect(env.floor()).toBeLessThan(PEAK_480);
  });
});

describe('the rest of the film buffered: the step gate', () => {
  it('does not step the cap down when hls.js switches down', () => {
    const env = world(held);
    engage(env, { fetched: 3 });
    const before = env.hls.autoLevelCapping;
    env.hls.fetchLevel(0);
    expect(env.hls.autoLevelCapping).toBe(before);
  });

  it('steps the cap down to the level hls.js switched to with the film not fully buffered (control)', () => {
    const env = world(held, { duration: 1000 });
    engage(env, { fetched: 3 });
    env.hls.fetchLevel(0);
    expect(env.hls.autoLevelCapping).toBe(0);
  });
});

describe('the rest of the film buffered: the re-bank', () => {
  it('flushes nothing', () => {
    const env = world(plain, { first: 0 }); // 480 s of film, all buffered
    ready(env, 0);
    env.tick();
    expect(env.flushes).toEqual([]);
    expect(env.handlers.onRebank).not.toHaveBeenCalled();
    expect(env.floor()).toBe(0);
  });

  it('flushes as before with the film not fully buffered (control)', () => {
    const env = world(plain, { duration: 1000, first: 0 });
    ready(env, 0);
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.handlers.onRebank).toHaveBeenCalledWith('started');
  });

  it('is not undone when the bank runs short because the film does', () => {
    const env = world(plain, { duration: 1000, first: 0 });
    ready(env, 0);
    env.tick(); // the re-bank starts
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
    env.setTime(800);
    env.setAhead(200); // 200 s left, all in the buffer: under 270 s, but the rest of the film
    env.setDuration(1000);
    env.tick();
    expect(env.handlers.onRebank).not.toHaveBeenCalledWith('undone');
    expect(env.floor()).toBeGreaterThan(0);
  });

  it('is undone as before when the bank runs short with film still to fetch (control)', () => {
    const env = world(plain, { duration: 1000, first: 0 });
    ready(env, 0);
    env.tick();
    env.setAhead(200);
    env.tick();
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
  });
});

describe('the rest of the film buffered: the champagne ceiling', () => {
  // The step up to 720p needs the bank to be full (450 s ahead at the 480p rung's depth), three fast rates and a
  // healthy minute for the step gate.
  const fast = (env) => {
    for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
    env.tick(); // the ceiling rises to 720p if the bank allows
    env.advance(HEALTHY_MS); // then a healthy minute: the step gate climbs to it
    env.hls.fragLoaded(stats(FAST));
  };

  it('may rise on a bank that is not full, because the rest of the film is in it', () => {
    const env = world(held, { duration: 400 });
    env.hls.fetchLevel(2);
    env.setAhead(400); // under the 450 s a full bank is, but it is the rest of the film
    fast(env);
    expect(env.hls.autoLevelCapping).toBe(3);
  });

  it('waits for a full bank as before with film still to fetch (control)', () => {
    const env = world(held, { duration: 1000 });
    env.hls.fetchLevel(2);
    env.setAhead(400);
    fast(env);
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  // The cap at 720p on a full bank, then hls.js fetching `fetched`.
  const risen = (duration, fetched = 3) => {
    const env = world(held, { duration });
    env.hls.fetchLevel(2);
    env.setAhead(480);
    fast(env);
    expect(env.hls.autoLevelCapping).toBe(3);
    if (fetched !== 3) env.hls.fetchLevel(fetched);
    return env;
  };
  const troubleOn = (env) =>
    env.hls.error({ fatal: false, type: 'networkError', details: 'fragLoadTimeOut' });
  const networkChange = (env) => {
    window.dispatchEvent(new Event('offline'));
    env.tick();
  };

  it('is not lowered by a change of network', () => {
    const env = risen(480);
    networkChange(env);
    expect(env.hls.autoLevelCapping).toBe(3);
  });

  it('is lowered by a change of network with film still to fetch (control)', () => {
    const env = risen(1000);
    networkChange(env);
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('is not lowered by fragment trouble, nor by the troubled state after it', () => {
    const env = risen(480);
    troubleOn(env);
    expect(env.hls.autoLevelCapping).toBe(3);
    env.tick();
    expect(env.hls.autoLevelCapping).toBe(3);
  });

  it('is lowered by fragment trouble with film still to fetch (control)', () => {
    const env = risen(1000);
    troubleOn(env);
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('is not stepped down to the level hls.js is fetching by fragment trouble', () => {
    const env = risen(480, 1);
    troubleOn(env);
    expect(env.hls.autoLevelCapping).toBe(3);
  });

  it('is stepped down to the level hls.js is fetching by fragment trouble with film still to fetch (control)', () => {
    const env = risen(1000, 1);
    troubleOn(env);
    expect(env.hls.autoLevelCapping).toBe(1);
  });
});

describe('stretches beyond the film’s end: the re-bank and the fall', () => {
  it('give the re-bank’s safety test the clipped list', () => {
    const env = world(plain, { duration: 1000, first: 0 });
    env.engine.bankStretches([
      { start: 900, end: 1100, need: 300, duration: 200, begun: false }, // crosses the end
      { start: 1200, end: 1300, need: 300, duration: 100, begun: false }, // past it
    ]);
    ready(env, 0);
    env.tick();
    expect(env.flushes).toHaveLength(1); // the re-bank asked: it is safe
    expect(rungSafe.mock.lastCall[0].stretches).toEqual([
      { start: 900, end: 1000, need: 200, duration: 100, begun: false },
    ]);
  });

  it('give the fall no stretch to be near when every stretch is past the end', () => {
    const env = world(held, { duration: 1000 });
    env.setTime(900); // 100 s of film remain, 100 s of them buffered
    engage(env, { ahead: 100 });
    env.engine.bankStretches([{ start: 110, end: 170, need: 300, duration: 60, begun: false }]);
    curveStep(env, '360p');
    expect(chooseCurve).not.toHaveBeenCalled();
    expect(limitFall.mock.lastCall[0].stretchInS).toBeNull();
  });

  it('give the fall the first stretch inside the film (control)', () => {
    const env = world(held, { duration: 1000 });
    env.setTime(900);
    engage(env, { ahead: 100 });
    env.engine.bankStretches([
      { start: 50, end: 70, need: 300, duration: 20, begun: false },
      { start: 110, end: 170, need: 300, duration: 60, begun: false },
    ]);
    curveStep(env, '360p');
    expect(limitFall.mock.lastCall[0].stretchInS).toBe(50);
  });
});
