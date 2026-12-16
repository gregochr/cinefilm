import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { RECONNECT_MS, startHlsJs } from './hlsjsEngine.js';
import { HEALTHY_MS } from './stepGate.js';

// The engine's optional `onHold` (holdTrace.js) on a fake hls.js: told whenever a tier's armed or engaged state
// changes and at a re-bank's start, undo and end, and nothing else. No rule reads it: the floor each test sees is
// the one hlsjsEngine.hold480.test.js already pins.
vi.mock('./bufferCurve.js', async (original) => ({
  ...(await original()),
  chooseCurve: vi.fn(),
  rungSafe: vi.fn(),
}));
const { chooseCurve, rungSafe } = await import('./bufferCurve.js');

beforeEach(() => {
  FakeHls.reset();
  vi.useFakeTimers();
  chooseCurve.mockReset();
  chooseCurve.mockReturnValue(null);
  rungSafe.mockReset();
  rungSafe.mockReturnValue(true);
});
afterEach(() => vi.useRealTimers());

const rung = (id, height, bitrate) => ({ id, height, bitrate, copy: false });
const held = [
  rung('240p', 240, 364_000),
  rung('360p', 360, 816_000),
  rung('480p', 480, 1_328_000),
  rung('720p', 720, 3_128_000),
];
const levelsOf = (rungs) => rungs.map(({ height, bitrate }) => ({ height, bitrate }));
const stats = (kbps) => ({
  loaded: kbps * 125,
  retry: 0,
  loading: { start: 0, first: 0, end: 1000 },
});
const FAST = 20_000;
const OWN_FLUSH = { start: 300, end: Infinity };

const engines = [];
afterEach(() => engines.splice(0).forEach((engine) => engine.destroy()));

function world({ withHandler = true } = {}) {
  const video = document.createElement('video');
  const state = { ahead: 0 };
  Object.defineProperty(video, 'currentTime', { get: () => 0 });
  Object.defineProperty(video, 'buffered', {
    get: () => {
      const ranges = state.ahead > 0 ? [[0, state.ahead]] : [];
      return { length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] };
    },
  });
  let t = 0;
  const onHold = vi.fn();
  const handlers = {
    onLevel: vi.fn(),
    onThroughput: vi.fn(),
    onReconnecting: vi.fn(),
    onSessionLost: vi.fn(),
    onFatal: vi.fn(),
    onRebank: vi.fn(),
    ...(withHandler ? { onHold } : {}),
  };
  const engine = startHlsJs({
    Hls: FakeHls,
    video,
    session: { masterUrl: '/m.m3u8', renditions: held },
    auto: true,
    startSeconds: 0,
    handlers,
    now: () => t,
    clock: () => t,
    fetch: () => new Promise(() => {}),
  });
  engines.push(engine);
  const hls = FakeHls.last;
  hls.trigger.mockImplementation(() => {});
  return {
    engine,
    hls,
    video,
    onHold,
    handlers,
    tick: () => video.dispatchEvent(new Event('timeupdate')),
    advance: (ms) => (t += ms),
    setAhead: (s) => (state.ahead = s),
  };
}

// hls.js on `fetched` with a fast link and `ahead` seconds in hand.
function engage(env, { fetched = 2, ahead = 480 } = {}) {
  env.hls.manifest(levelsOf(held), 3);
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

// Banked at 360p, the cap one above, hls.js already fetching 480p: a re-bank to 480p starts at the next tick.
function ready(env) {
  env.hls.manifest(levelsOf(held), 1);
  env.hls.fetchLevel(1);
  for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
  env.advance(HEALTHY_MS);
  env.hls.fragLoaded(stats(FAST));
  bank(env, 1);
  env.setAhead(480);
  env.hls.fetchLevel(2);
}

const calls = (env) => env.onHold.mock.calls.map(([event]) => event);

describe('the hold’s state changes', () => {
  it('tells each tier that arms and engages, 360p first, with the reading and the figures in force', () => {
    const env = world();
    engage(env);
    expect(calls(env)).toEqual([
      {
        at: 0,
        tier: '360p',
        armed: true,
        engaged: true,
        aheadS: 480,
        armKbps: 20_000,
        releaseKbps: 20_000,
        hungZeros: 0,
        rateKbps: 816,
        troubled: false,
        gateCap: 2,
        applied: 2,
        fetched: 2,
        rebank: null,
        cause: 'armed',
      },
      expect.objectContaining({ tier: '480p', armed: true, engaged: true, rateKbps: 1328 }),
    ]);
  });

  it('tells nothing while a tier’s state is as it was told', () => {
    const env = world();
    engage(env);
    env.onHold.mockClear();
    env.tick();
    env.hls.fragLoaded(stats(FAST));
    expect(env.onHold).not.toHaveBeenCalled();
  });

  it('stamps an event on the engine’s clock', () => {
    const env = world();
    env.advance(7500);
    engage(env);
    expect(calls(env)[0].at).toBe(7500);
  });

  it('tells a release by the link as rate: the 480p tier lets go at 407 kbit/s, 360p at 407 too', () => {
    const env = world();
    engage(env, { ahead: 300 });
    env.onHold.mockClear();
    env.hls.fragLoaded(stats(407));
    const [first, second] = calls(env);
    expect(calls(env)).toHaveLength(2);
    expect(first).toMatchObject({
      tier: '360p',
      armed: false,
      engaged: false,
      cause: 'rate',
      releaseKbps: 407,
    });
    expect(second).toMatchObject({ tier: '480p', armed: false, engaged: false, cause: 'rate' });
  });

  it('tells a release by a hung fragment as rate, with the zero readings it added', () => {
    const env = world();
    engage(env, { ahead: 300 });
    env.onHold.mockClear();
    env.hls.fragLoading({
      duration: 10,
      stats: { loaded: 0, aborted: false, loading: { start: 1_000, first: 0, end: 0 } },
    });
    env.advance(31_000);
    vi.advanceTimersByTime(2000);
    expect(
      calls(env).map(({ tier, cause, releaseKbps, hungZeros }) => [
        tier,
        cause,
        releaseKbps,
        hungZeros,
      ]),
    ).toEqual([
      ['360p', 'rate', 0, 1],
      ['480p', 'rate', 0, 1],
    ]);
  });

  it('tells a release under 180 s in hand as ahead', () => {
    const env = world();
    engage(env);
    env.onHold.mockClear();
    env.setAhead(179);
    env.tick();
    expect(calls(env).map(({ tier, cause, aheadS }) => [tier, cause, aheadS])).toEqual([
      ['360p', 'ahead', 179],
      ['480p', 'ahead', 179],
    ]);
  });

  it('tells fragment trouble as a reset of both tiers, once, and the arming after it as armed', () => {
    const env = world();
    engage(env);
    env.onHold.mockClear();
    env.hls.error({ fatal: false, type: 'networkError', details: 'fragLoadTimeOut' });
    expect(calls(env).map(({ tier, cause, armed }) => [tier, cause, armed])).toEqual([
      ['360p', 'reset', false],
      ['480p', 'reset', false],
    ]);
    env.onHold.mockClear();
    env.hls.fragLoaded(stats(FAST));
    expect(
      calls(env).map(({ tier, cause, armed, engaged }) => [tier, cause, armed, engaged]),
    ).toEqual([
      ['360p', 'armed', true, true],
      ['480p', 'armed', true, true],
    ]);
  });

  it('tells the end of the cap above a tier’s level as a change of level, the tier still armed', () => {
    const env = world();
    engage(env);
    env.onHold.mockClear();
    env.hls.fetchLevel(1); // hls.js falls back to 360p: the 480p tier is armed still, but not reached
    env.tick();
    expect(calls(env)).toEqual([
      expect.objectContaining({
        tier: '480p',
        armed: true,
        engaged: false,
        cause: 'level',
        fetched: 1,
      }),
    ]);
  });

  it('tells nothing, and breaks nothing, with no onHold', () => {
    const env = world({ withHandler: false });
    expect(() => {
      engage(env);
      env.hls.fragLoaded(stats(100));
    }).not.toThrow();
  });
});

describe('a re-bank’s steps', () => {
  it('tells its start on the tier of its own level, with no cause', () => {
    const env = world();
    ready(env);
    env.tick();
    expect(env.handlers.onRebank).toHaveBeenCalledWith('started');
    const started = calls(env).find((event) => event.rebank === 'start');
    expect(started).toMatchObject({ tier: '480p', armed: true, engaged: true, cause: null });
  });

  it('tells an undo with its cause: the tier letting go', () => {
    const env = world();
    ready(env);
    env.tick();
    env.onHold.mockClear();
    for (let i = 0; i < 4; i += 1) env.hls.fragLoaded(stats(200)); // the median goes slow: the 480p tier lets go
    const events = calls(env);
    expect(events.map(({ tier, rebank, cause }) => [tier, rebank, cause])).toEqual([
      ['480p', null, 'rate'],
      ['480p', 'undo', 'tier-lost'],
    ]);
  });

  it('tells an undo by a seek as seek', () => {
    const env = world();
    ready(env);
    env.tick();
    env.onHold.mockClear();
    env.video.dispatchEvent(new Event('seeking'));
    expect(calls(env)).toEqual([
      expect.objectContaining({ tier: '480p', rebank: 'undo', cause: 'seek' }),
    ]);
  });

  it('tells an undo by the bank running low (under 270 s, the tier still holding) as bank-low', () => {
    const env = world();
    ready(env);
    env.tick();
    env.onHold.mockClear();
    env.setAhead(269);
    env.tick();
    expect(calls(env).map((e) => [e.tier, e.rebank, e.cause])).toEqual([
      ['480p', 'undo', 'bank-low'],
    ]);
  });

  it('tells its end as done, on the tier of its level', () => {
    const env = world();
    ready(env);
    env.tick();
    env.setAhead(300);
    env.hls.bufferFlushed(OWN_FLUSH);
    env.onHold.mockClear();
    env.setAhead(460);
    env.tick();
    expect(calls(env)).toEqual([
      expect.objectContaining({
        tier: '480p',
        rebank: 'done',
        cause: null,
        aheadS: expect.any(Number),
      }),
    ]);
  });

  it('tells nothing of an undo when no re-bank was under way', () => {
    const env = world();
    engage(env);
    env.onHold.mockClear();
    env.video.dispatchEvent(new Event('seeking'));
    expect(calls(env).filter((event) => event.rebank)).toEqual([]);
  });
});

describe('every way a re-bank is undone is told with its own cause', () => {
  const stretch = { start: 5000, end: 5100, need: 300, duration: 100, begun: false };
  const curveFalls = (env) => {
    chooseCurve.mockReturnValue({ ceiling: '240p', needed: false, frontNeed: 0, curve: [] });
    env.advance(5000);
    env.tick();
  };
  const ways = {
    'a seek': ['seek', (env) => env.video.dispatchEvent(new Event('seeking'))],
    'the bank running low': [
      'bank-low',
      (env) => {
        env.setAhead(269);
        env.tick();
      },
    ],
    'a stall': ['stall', (env) => env.video.dispatchEvent(new Event('waiting'))],
    'fragment trouble': [
      'trouble',
      (env) => env.hls.error({ fatal: false, type: 'networkError', details: 'fragLoadTimeOut' }),
    ],
    'a restart': [
      'restart',
      (env) => {
        env.hls.error({ fatal: true, type: 'networkError', details: 'levelLoadError' });
        env.advance(RECONNECT_MS);
        vi.advanceTimersByTime(RECONNECT_MS);
      },
    ],
    'a new network': [
      'network',
      (env) => {
        window.dispatchEvent(new Event('offline'));
        env.tick();
      },
    ],
    'the film bank turning on': [
      'bank-on',
      (env) => env.engine.bankOn({ levelAt: () => 2, frontLevel: () => 2 }),
    ],
    'the engine being destroyed': ['destroy', (env) => env.engine.destroy()],
    'the curve’s ceiling falling under the re-bank’s rung': ['curve-cap', curveFalls],
  };

  it.each(Object.entries(ways))('%s', (_name, [cause, undo]) => {
    const env = world();
    env.engine.bankStretches([stretch]);
    ready(env);
    env.tick();
    expect(calls(env).filter((e) => e.rebank === 'start')).toHaveLength(1);
    env.onHold.mockClear();
    undo(env);
    const undone = calls(env).filter((e) => e.rebank === 'undo');
    expect(undone.map((e) => [e.tier, e.cause])).toEqual([['480p', cause]]);
  });
});

describe('a listener that throws', () => {
  it('breaks nothing: the seek still undoes the re-bank and takes the floor back to the hold’s', () => {
    const env = world();
    ready(env);
    const holdFloor = env.hls.config.minAutoBitrate;
    env.tick();
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
    env.onHold.mockImplementation(() => {
      throw new Error('the page is gone');
    });
    expect(() => env.video.dispatchEvent(new Event('seeking'))).not.toThrow();
    expect(env.onHold).toHaveBeenCalled();
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
    expect(env.hls.config.minAutoBitrate).toBe(holdFloor);
    // The re-bank is cleared: a further seek has nothing to undo, so nothing more is told.
    env.onHold.mockClear();
    env.video.dispatchEvent(new Event('seeking'));
    expect(env.onHold).not.toHaveBeenCalled();
  });
});
