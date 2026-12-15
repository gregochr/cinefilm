import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { CURVE_EVERY_MS, startHlsJs } from './hlsjsEngine.js';

// The short buffer (short-buffer-plan.md, S2) driven through the engine with the real front, store and requests over a
// fake hls.js and server. The curve is the test's to give, as in the held-upgrade tests.
const made = vi.hoisted(() => ({ fronts: [], stores: [], requests: [] }));
vi.mock('./bankRequests.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createBankRequests: (options) => {
      const built = real.createBankRequests(options);
      made.requests.push(built);
      return built;
    },
  };
});
vi.mock('./bankFront.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createBankFront: (options) => {
      const built = real.createBankFront(options);
      made.fronts.push(built);
      return built;
    },
  };
});
vi.mock('./segmentBank.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createSegmentBank: (options) => {
      const built = real.createSegmentBank(options);
      made.stores.push(built);
      return built;
    },
  };
});
vi.mock('./bufferCurve.js', async (original) => {
  const real = await original();
  return { ...real, chooseCurve: vi.fn() };
});
const { chooseCurve } = await import('./bufferCurve.js');

const rung = (id, height, bitrate) => ({ id, height, bitrate, copy: false });
const rungs = [
  rung('240p', 240, 364_000),
  rung('360p', 360, 816_000),
  rung('480p', 480, 1_328_000),
  rung('720p', 720, 3_128_000),
];
const playlistUrl = (id) => `https://film.test/api/s/1/${id}/index.m3u8`;
const segUrl = (id, n) => `https://film.test/api/s/1/${id}/seg-${n}.ts`;
const playlistText = () =>
  `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n${Array.from(
    { length: 200 },
    (_, i) => `#EXTINF:4.000,\nseg-${i}.ts`,
  ).join('\n')}\n#EXT-X-ENDLIST\n`;

class InnerLoader {
  constructor() {
    this.stats = { aborted: false, loaded: 0, total: 0, loading: { start: 0, first: 0, end: 0 } };
  }
  load(context, config, callbacks) {
    this.stats.loading.start = Date.now();
    this.context = context;
    this.callbacks = callbacks;
    InnerLoader.last = this;
  }
  abort() {}
  destroy() {}
  succeed(size = 1000) {
    const { stats } = this;
    stats.loading.first = stats.loading.start + 50;
    stats.loading.end = stats.loading.start + 200;
    stats.loaded = stats.total = size;
    this.callbacks.onSuccess(
      { url: this.context.url, data: new Uint8Array(size).fill(9).buffer },
      stats,
      this.context,
      null,
    );
  }
}
class WiringHls extends FakeHls {
  static DefaultConfig = { loader: InnerLoader };
}

function makeServer() {
  const server = { calls: [] };
  server.fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const call = { url, aborted: false, at: Date.now() };
      init.signal.addEventListener('abort', () => {
        call.aborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      });
      call.status = (status) => resolve({ status, headers: { get: () => null } });
      call.respond = (bytes) => {
        let sent = false;
        const reader = {
          read: () => {
            if (!sent) {
              sent = true;
              return Promise.resolve({ done: false, value: bytes });
            }
            return new Promise((done) => {
              call.end = () => done({ done: true });
            });
          },
        };
        resolve({ status: 200, headers: { get: () => null }, body: { getReader: () => reader } });
      };
      server.calls.push(call);
    });
  return server;
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const answerPlaylist = async (call) => {
  call.respond(new TextEncoder().encode(playlistText()));
  await flush();
  call.end();
  await flush();
};

const engines = [];
beforeEach(() => {
  FakeHls.reset();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  made.fronts.length = 0;
  made.stores.length = 0;
  made.requests.length = 0;
  chooseCurve.mockReset();
});
afterEach(() => {
  engines.splice(0).forEach((engine) => engine.destroy());
  vi.useRealTimers();
});

const NEEDED = { ceiling: null, needed: true, frontNeed: 100, curve: [] };
const NOT_NEEDED = { ceiling: null, needed: false, frontNeed: 0, curve: [] };
const NEAR = { need: 600, timeToStretch: 900, stretchBegun: false };

const feed = (env, input) =>
  env.engine.bankStretches(
    input === null
      ? null
      : [
          {
            start: input.timeToStretch,
            end: input.timeToStretch + 100,
            need: input.need,
            duration: 100,
            begun: input.stretchBegun,
          },
        ],
  );

function world({ shortBuffer, duration = 2000, auto = true, without = [] } = {}) {
  const video = document.createElement('video');
  const state = { time: 0, ranges: [], paused: false };
  Object.defineProperty(video, 'currentTime', { get: () => state.time });
  Object.defineProperty(video, 'paused', { get: () => state.paused });
  Object.defineProperty(video, 'duration', { get: () => duration });
  Object.defineProperty(video, 'buffered', {
    get: () => ({
      length: state.ranges.length,
      start: (i) => state.ranges[i][0],
      end: (i) => state.ranges[i][1],
    }),
  });
  const handlers = Object.fromEntries(
    [
      'onLevel',
      'onThroughput',
      'onReconnecting',
      'onSessionLost',
      'onStopped',
      'onFatal',
      'onNetworkError',
      'onLookaheadHeld',
      'onBankRungChange',
      'onBankBypass',
      'onCurve',
      'onShortBufferPlayed',
      'onReleaseAhead',
      'onDepthReducedByHls',
    ]
      .filter((n) => !without.includes(n))
      .map((n) => [n, vi.fn()]),
  );
  const server = makeServer();
  const engine = startHlsJs({
    Hls: WiringHls,
    video,
    session: { masterUrl: '/m.m3u8', renditions: rungs },
    auto,
    startSeconds: 0,
    handlers,
    fetch: server.fetch,
    clock: () => Date.now(),
    heldUpgrade: false,
    ...(shortBuffer === undefined ? {} : { shortBuffer }),
  });
  engines.push(engine);
  const hls = FakeHls.last;
  hls.manifest(
    rungs.map(({ id, height, bitrate }) => ({ height, bitrate, uri: playlistUrl(id) })),
    2,
  );
  hls.fetchLevel(2);
  return {
    engine,
    video,
    hls,
    handlers,
    server,
    state,
    setTime: (s) => {
      state.time = s;
      video.dispatchEvent(new Event('timeupdate'));
    },
    seekTo: (s) => {
      state.time = s;
      video.dispatchEvent(new Event('seeking'));
    },
    store: () => made.stores[0],
    front: () => made.fronts.at(-1),
  };
}

// hls.js loads the first ten segments (4 s each, 480p) itself while the bank is armed: the bank keeps copies.
function requestFragment(env, sn) {
  const frag = { sn, level: 2, start: sn * 4, duration: 4, end: sn * 4 + 4, type: 'main' };
  env.hls.fragLoading(frag);
  const loader = new env.hls.config.fLoader(env.hls.config);
  frag.stats = loader.stats;
  const callbacks = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() };
  const context = {
    url: segUrl('480p', sn),
    type: 'media-fragment',
    frag,
    responseType: 'arraybuffer',
  };
  loader.load({ ...context, resetIV: false }, {}, callbacks);
  return { frag, callbacks };
}

function loadFirstTen(env) {
  for (let sn = 0; sn < 10; sn += 1) {
    const { frag } = requestFragment(env, sn);
    InnerLoader.last.succeed();
    env.hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag,
      part: null,
      payload: new ArrayBuffer(0),
      networkDetails: null,
    });
    env.state.ranges = [[0, frag.end]];
    env.hls.fragBuffered(frag);
  }
}

const hold = (env, seq, rungId) =>
  env.store().putSegment({
    seq,
    rung: rungId,
    start: seq * 4,
    end: seq * 4 + 4,
    bytes: new ArrayBuffer(10),
    timings: { start: 0, first: 1, end: 2 },
  });
// ---- the scene -------------------------------------------------------------------------------------------------
// Film second 5 is the playhead; segments 0 to 9 are hls.js's own, buffered to 40 s; the bank holds 10 to `heldTo`
// at 480p (4 s each), so it holds `(heldTo + 1) * 4 - 5` s ahead of the playhead.
const ALL_480 = () => '480p';

// Records every write to the two depth settings, with the time of each.
function watchDepth(env) {
  const log = { max: [], maxAt: [], min: [] };
  const watch = (key, onWrite) => {
    let value = env.hls.config[key];
    Object.defineProperty(env.hls.config, key, {
      get: () => value,
      set: (v) => {
        onWrite(v);
        value = v;
      },
      configurable: true,
      enumerable: true,
    });
  };
  watch('maxMaxBufferLength', (v) => {
    log.max.push(v);
    log.maxAt.push(Date.now());
  });
  watch('maxBufferLength', (v) => log.min.push(v));
  return log;
}

// What the depth was when the bank let go: on entering `engine.bankRelease` and when it wrote hls.js's level back to Auto.
function probeRelease(env) {
  const seen = { atCall: [], atLevel: [] };
  const original = env.engine.bankRelease;
  env.engine.bankRelease = (level) => {
    seen.atCall.push(env.hls.config.maxMaxBufferLength);
    return original(level);
  };
  const { get, set } = Object.getOwnPropertyDescriptor(FakeHls.prototype, 'loadLevel');
  Object.defineProperty(env.hls, 'loadLevel', {
    configurable: true,
    get() {
      return get.call(this);
    },
    set(level) {
      if (level === -1) seen.atLevel.push(this.config.maxMaxBufferLength);
      set.call(this, level);
    },
  });
  return seen;
}

async function bankedOn(
  env,
  { heldTo = 150, rungAt = ALL_480, bufferedEnd = 40, stretchAt = 900 } = {},
) {
  chooseCurve.mockReturnValue(NOT_NEEDED);
  feed(env, { need: 600, timeToStretch: stretchAt + 600, stretchBegun: false });
  await flush();
  for (let i = 0; i < 3; i += 1) await answerPlaylist(env.server.calls.at(-1));
  loadFirstTen(env);
  env.state.ranges = [[0, bufferedEnd]];
  env.setTime(5);
  for (let seq = 10; seq <= heldTo; seq += 1) hold(env, seq, rungAt(seq));
  feed(env, { ...NEAR, timeToStretch: stretchAt });
  chooseCurve.mockReturnValue(NEEDED);
  await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
  await flush();
  expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('on');
}

const depthOf = (env) => env.hls.config.maxMaxBufferLength;
const tick = (n = 1) => vi.advanceTimersByTimeAsync(n * 1000);
const holdMore = (env, from, to) => {
  for (let seq = from; seq <= to; seq += 1) hold(env, seq, '480p');
};

// The curve says the bank is not needed: runs one-second ticks until the bank decides to go (its need 0, mode
// 'releasing'), and stops on that tick.
async function untilOffDecided(_env) {
  chooseCurve.mockReturnValue(NOT_NEEDED);
  const requests = made.requests.at(-1);
  const real = requests.setMode;
  let decided = false;
  requests.setMode = (mode) => {
    if (mode === 'releasing') decided = true;
    real.call(requests, mode);
  };
  for (let s = 0; s < 120 && !decided; s += 1) await tick();
  expect(decided).toBe(true);
}

// hls.js asks for the film after its buffer: held or not, it goes to the decider.
const ask = (env, sn) => requestFragment(env, sn);

// The bank goes off by its own rule and lets go at the first request once the held run ends near the buffer.
async function leaveByPromptRelease(env) {
  await untilOffDecided(env);
  env.store().dropAfter(100);
  env.state.ranges = [[0, 100]];
  ask(env, 25);
  await flush();
}

describe('the option is off', () => {
  it('writes neither depth setting through a whole bank episode and calls no short-buffer handler', async () => {
    const env = world();
    const log = watchDepth(env);
    const seen = probeRelease(env);

    await bankedOn(env);
    await tick(10);
    await leaveByPromptRelease(env);

    expect(seen.atCall).toEqual([480]); // the bank did let go
    expect(log).toEqual({ max: [], maxAt: [], min: [] });
    expect(depthOf(env)).toBe(480);
    expect(env.handlers.onShortBufferPlayed).not.toHaveBeenCalled();
    expect(env.handlers.onReleaseAhead).not.toHaveBeenCalled();
    expect(env.handlers.onDepthReducedByHls).not.toHaveBeenCalled();
  });

  it('leaves the curve step without a depth', async () => {
    const env = world();
    await bankedOn(env);

    expect(env.handlers.onCurve.mock.lastCall[0]).not.toHaveProperty('hlsDepthS');
  });
});

describe('the depth goes down and up with the held run', () => {
  it('lowers to 120 s once the held run is 540 s ahead, not at 539, and only maxMaxBufferLength is written', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);

    await bankedOn(env, { heldTo: 135 }); // held to 544: 539 s ahead
    await tick(5);
    expect(log.max).toEqual([]);

    holdMore(env, 136, 136); // held to 548: 543 s ahead
    await tick();

    expect(log.max).toEqual([120]);
    expect(log.min).toEqual([]); // maxBufferLength stays 120 s: the plan's decision 5
  });

  it('stays short while the held run is 483 s ahead and goes back to 480 at 479', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);
    await bankedOn(env, { heldTo: 150 });
    await tick();
    expect(log.max).toEqual([120]);

    env.store().dropAfter(488); // held to 488: 483 s ahead
    await tick(3);
    expect(log.max).toEqual([120]);

    env.store().dropAfter(484); // held to 484: 479 s ahead
    await tick();

    expect(log.max).toEqual([120, 480]);
    expect(depthOf(env)).toBe(480);
  });

  it('flushes nothing and stops no loading when it lowers', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env, { heldTo: 150 });
    const stops = env.hls.stopLoad.mock.calls.length;
    const starts = env.hls.startLoad.mock.calls.length;
    const ranges = structuredClone(env.state.ranges);

    await tick(3);

    expect(depthOf(env)).toBe(120);
    expect(env.hls.trigger).not.toHaveBeenCalledWith(
      FakeHls.Events.BUFFER_FLUSHING,
      expect.anything(),
    );
    expect(env.hls.stopLoad.mock.calls).toHaveLength(stops);
    expect(env.hls.startLoad.mock.calls).toHaveLength(starts);
    expect(env.state.ranges).toEqual(ranges);
  });

  it('keeps an hls.js reduction found at the lowering as the saved depth', async () => {
    const env = world({ shortBuffer: true });
    env.hls.config.maxMaxBufferLength = 300; // hls.js had already reduced it
    const log = watchDepth(env);
    await bankedOn(env);
    await tick(3);
    expect(depthOf(env)).toBe(120);

    env.engine.bankStretches(null); // the bank turns off: raised to what was saved

    expect(depthOf(env)).toBe(300);
    expect(log.max).toEqual([120, 300]);
  });

  it('counts an hls.js write that raised the depth once, writes the short depth again, and raises to its cap', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);
    await bankedOn(env);
    await tick(3);
    expect(log.max).toEqual([120]);

    // hls.js met a full buffer just after the lowering, with about 400 s still held: it wrote 388, above 120.
    env.hls.config.maxMaxBufferLength = 388;
    await tick();

    expect(depthOf(env)).toBe(120); // the short spell goes on
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(1);
    await tick(3);
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(1); // once per write

    env.engine.bankStretches(null);

    expect(depthOf(env)).toBe(388); // min(480, the cap): never above what hls.js allows
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(1);
  });

  it('keeps a cap below the short depth while short, raises scaled as hls.js alone would have, and saves that on', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);
    await bankedOn(env);
    await tick(3);

    env.hls.config.maxMaxBufferLength = 60; // hls.js halved our 120 s on a full buffer
    await tick(3);

    expect(depthOf(env)).toBe(60); // not written back up to 120
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(1);

    env.store().dropAfter(484); // the held run falls under 480 s: raised
    await tick();

    expect(depthOf(env)).toBe(240); // 480 * 60 / 120: what hls.js alone would have done
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(1);

    holdMore(env, 121, 150); // short again: it saves what it finds, 240
    await tick();
    env.engine.bankStretches(null);

    expect(log.max).toEqual([120, 60, 240, 120, 240]);
  });

  it('writes once at a raise that meets an hls.js write in the same call: no short depth in between', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);
    await bankedOn(env);
    await tick(3);
    env.hls.config.maxMaxBufferLength = 300;
    await tick(); // met: the short depth is written again
    env.hls.config.maxMaxBufferLength = 400; // not yet met

    env.engine.bankStretches(null); // raises, and meets 400 in the same call

    expect(log.max).toEqual([120, 300, 120, 400, 300]);
    expect(depthOf(env)).toBe(300);
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(2);
  });

  it('takes the least of the caps hls.js set in the episode', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    env.hls.config.maxMaxBufferLength = 300;
    await tick();
    env.hls.config.maxMaxBufferLength = 200;
    await tick();
    env.hls.config.maxMaxBufferLength = 400; // a later, larger write does not lift the cap

    env.engine.bankStretches(null);

    expect(depthOf(env)).toBe(200);
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(3);
  });

  it('does not count the playback of a tick in which hls.js had left the depth above the short one', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    env.handlers.onShortBufferPlayed.mockClear();

    await tick(2);
    env.hls.config.maxMaxBufferLength = 388; // written just after the tick
    await tick(); // this tick met it: its second is not counted
    await tick(2);

    const counted = env.handlers.onShortBufferPlayed.mock.calls.map(([ms]) => ms);
    expect(counted).toEqual([1000, 1000, 1000, 1000]); // five seconds passed, four counted
  });

  it('counts no reduction when hls.js did not reduce', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);

    env.engine.bankStretches(null);

    expect(depthOf(env)).toBe(480);
    expect(env.handlers.onDepthReducedByHls).not.toHaveBeenCalled();
  });

  it('stays at 480 s while a rung cut within reach has no boundary copy, and lowers once both are held', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);
    await bankedOn(env, { rungAt: (seq) => (seq === 60 || seq === 61 ? '360p' : '480p') });
    await tick(5);
    expect(log.max).toEqual([]);

    const timings = { start: 0, first: 1, end: 2 };
    env.store().putBoundary(59, '360p', new ArrayBuffer(10), timings);
    await tick(2);
    expect(log.max).toEqual([]); // the cut back to 480p at 61 is still not answerable

    env.store().putBoundary(61, '480p', new ArrayBuffer(10), timings);
    await tick();

    expect(log.max).toEqual([120]);
  });

  it.each([
    [585, []], // 580 s of film left from the playhead at 5: not more than 580
    [586, [120]],
  ])('with a film %i s long, writes %j', async (duration, expected) => {
    const env = world({ shortBuffer: true, duration });
    const log = watchDepth(env);

    await bankedOn(env, { stretchAt: 300 });
    await tick(5);

    expect(log.max).toEqual(expected);
  });

  it('writes nothing with the rung pinned: a pinned rung has no bank to turn on', async () => {
    const env = world({ shortBuffer: true, auto: false });
    const log = watchDepth(env);

    env.engine.bankStretches([{ start: 900, end: 1000, need: 600, duration: 100, begun: false }]);
    await tick(10);

    expect(log).toEqual({ max: [], maxAt: [], min: [] });
  });
});

describe('the depth is full before the bank lets go, on every path', () => {
  it('the tick that decides to go raises it (not a tick later)', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);
    expect(depthOf(env)).toBe(120);

    await untilOffDecided(env);

    expect(depthOf(env)).toBe(480);
    expect(seen.atCall).toEqual([]); // still on: the raise came first
  });

  it('entering turningOff raises it', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);

    env.engine.bankStretches(null);

    expect(depthOf(env)).toBe(480);
    expect(seen.atCall).toEqual([]);
    ask(env, 99999); // film not held: the turning-off bank lets go
    await flush();
    expect(seen.atCall).toEqual([480]);
    expect(seen.atLevel).toEqual([480]);
  });

  it('the prompt release finds it full', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);

    await leaveByPromptRelease(env);

    expect(seen.atCall).toEqual([480]);
    expect(seen.atLevel).toEqual([480]);
  });

  it('a seek beyond the held film raises it before the episode closes', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);
    expect(depthOf(env)).toBe(120);

    env.seekTo(5000);

    expect(seen.atCall).toEqual([480]);
    expect(depthOf(env)).toBe(480);
  });

  it.each([
    ['backward to film before everything held', 5, true],
    ['into a gap between held segments', 620, true],
    ['inside held film', 400, false],
  ])(
    'a seek %s raises it at once only when the target is not held',
    async (_name, target, raised) => {
      const env = world({ shortBuffer: true });
      await bankedOn(env, { heldTo: 150 });
      holdMore(env, 160, 170); // a gap from 604 to 640
      await tick(3);
      expect(depthOf(env)).toBe(120);
      env.store().dropBehind(300); // nothing held before about 270

      env.seekTo(target); // no bank step runs before the check

      expect(depthOf(env)).toBe(raised ? 480 : 120);
    },
  );

  it('a destroy raises it', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    expect(depthOf(env)).toBe(120);

    env.engine.destroy();

    expect(depthOf(env)).toBe(480);
  });

  it('bankRelease itself raises it first: the backstop for any other way', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);
    expect(depthOf(env)).toBe(120);

    env.engine.bankRelease(2);

    expect(seen.atCall).toEqual([120]); // it was still short when the call began
    expect(seen.atLevel).toEqual([480]); // and full when hls.js went back to Auto
  });

  it('holds the invariant over random sequences of phases: the depth is full whenever the bank is off', async () => {
    const mulberry32 = (seed) => () => {
      let t = (seed += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let lowered = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      FakeHls.reset();
      const env = world({ shortBuffer: true });
      const log = watchDepth(env);
      const seen = probeRelease(env);
      const random = mulberry32(seed);
      await bankedOn(env, { heldTo: 150 });
      let heldTo = 150;
      for (let step = 0; step < 40; step += 1) {
        const op = Math.floor(random() * 9);
        if (op === 0) await tick(1 + Math.floor(random() * 5));
        else if (op === 1) {
          holdMore(env, heldTo + 1, heldTo + 10);
          heldTo += 10;
        } else if (op === 2) {
          env.store().dropAfter(4 * (heldTo - Math.floor(random() * 40)));
        } else if (op === 3) env.seekTo(env.state.time + 20);
        else if (op === 4 && random() < 0.3) env.seekTo(9000);
        else if (op === 5) chooseCurve.mockReturnValue(NOT_NEEDED);
        else if (op === 6) chooseCurve.mockReturnValue(NEEDED);
        else if (op === 7) feed(env, random() < 0.5 ? null : NEAR);
        else ask(env, 30 + Math.floor(random() * 120));
        await tick();
        // hls.js is on Auto exactly when the bank is off: then the depth must be full.
        if (env.hls.manualLevel === -1) expect(depthOf(env)).toBe(480);
      }
      expect(seen.atCall.every((depth) => depth === 480)).toBe(true);
      expect(seen.atLevel.every((depth) => depth === 480)).toBe(true);
      // Written only on a change: lowerings and raises alternate.
      log.max.forEach((value, i) => {
        if (i % 2 === 0) expect(value).toBe(120);
        else expect(value).toBe(480);
      });
      lowered += log.max.filter((v) => v === 120).length;
      env.engine.destroy();
    }
    expect(lowered).toBeGreaterThan(0); // the sequences did lower the depth
  });
});

describe('the release waits for hls.js to be full again', () => {
  // hls.js has 123 s ahead (to 128), the bank holds to 208 (203 s ahead): held end - buffered end is 80 < 100.
  async function raisedWithShortBuffer(env) {
    await bankedOn(env);
    await tick(3);
    env.state.ranges = [[0, 128]];
    await untilOffDecided(env);
    expect(depthOf(env)).toBe(480);
    env.store().dropAfter(208);
  }

  it('does not release at 123 s ahead and releases once 195 s are buffered, with the film ahead recorded', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await raisedWithShortBuffer(env);

    const early = ask(env, 32); // held: answered, not released
    await flush();
    expect(seen.atCall).toEqual([]);
    expect(early.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(env.handlers.onReleaseAhead).not.toHaveBeenCalled();

    env.state.ranges = [[0, 200]]; // 195 s ahead: min(480, 203) - 8 = 195
    ask(env, 50);
    await flush();

    expect(seen.atCall).toEqual([480]);
    expect(env.handlers.onReleaseAhead).toHaveBeenCalledTimes(1);
    expect(env.handlers.onReleaseAhead).toHaveBeenCalledWith(195);
  });

  it('stays held at 194 s ahead', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await raisedWithShortBuffer(env);
    env.state.ranges = [[0, 199]];

    ask(env, 32);
    await flush();

    expect(seen.atCall).toEqual([]);
  });

  it('releases anyway 30 s after the raise when hls.js cannot fill, and not at 29', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await raisedWithShortBuffer(env);

    await tick(29);
    ask(env, 32);
    await flush();
    expect(seen.atCall).toEqual([]);

    await tick(1);
    ask(env, 50);
    await flush();

    expect(seen.atCall).toEqual([480]);
    expect(env.handlers.onReleaseAhead).toHaveBeenCalledWith(123);
  });

  it('does not take an earlier raise as the one in force after the depth was lowered again', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);
    env.store().dropAfter(484); // 479 s ahead: raised
    await tick();
    expect(log.max).toEqual([120, 480]);
    await tick(40); // that raise is now 40 s old
    holdMore(env, 121, 150);
    await tick();
    expect(log.max).toEqual([120, 480, 120]); // lowered again

    env.state.ranges = [[0, 128]];
    await untilOffDecided(env);
    env.store().dropAfter(208);
    ask(env, 32);
    await flush();

    expect(seen.atCall).toEqual([]); // 40 s from the first raise does not count
  });
});

describe('the record', () => {
  it('counts the playback with the depth lowered, whole, and not the paused time', async () => {
    const env = world({ shortBuffer: true });
    const log = watchDepth(env);
    await bankedOn(env);
    await tick(3);
    expect(log.max).toEqual([120]);

    await tick(4);
    env.state.paused = true;
    await tick(10);
    env.state.paused = false;
    await tick(6);
    env.engine.bankStretches(null); // raised
    expect(log.max).toEqual([120, 480]);

    const total = env.handlers.onShortBufferPlayed.mock.calls.reduce((sum, [ms]) => sum + ms, 0);
    expect(total).toBe(log.maxAt[1] - log.maxAt[0] - 10000);
  });

  it('does not count a stall: the time while the player waits is not playback', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    env.handlers.onShortBufferPlayed.mockClear();

    await tick(2);
    env.video.dispatchEvent(new Event('waiting'));
    await tick(10); // the element is not paused, but nothing plays
    env.video.dispatchEvent(new Event('playing'));
    await tick(2);

    const total = env.handlers.onShortBufferPlayed.mock.calls.reduce((sum, [ms]) => sum + ms, 0);
    expect(total).toBe(4000);
  });

  it('does not count the interval of a stall that begins after an hls.js write above the short depth', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    env.handlers.onShortBufferPlayed.mockClear();

    await tick(2);
    await vi.advanceTimersByTimeAsync(500);
    env.hls.config.maxMaxBufferLength = 388; // hls.js wrote it inside this half second
    env.video.dispatchEvent(new Event('waiting'));

    const total = env.handlers.onShortBufferPlayed.mock.calls.reduce((sum, [ms]) => sum + ms, 0);
    expect(total).toBe(2000); // the half second is not counted as short play
    expect(env.handlers.onDepthReducedByHls).toHaveBeenCalledTimes(1);
    expect(depthOf(env)).toBe(120);
  });

  it('puts the depth in force on the curve step', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(8);
    expect(env.handlers.onCurve.mock.lastCall[0].hlsDepthS).toBe(120);

    env.engine.bankStretches(null);
    await tick(5);

    expect(env.handlers.onCurve.mock.lastCall[0].hlsDepthS).toBe(480);
  });
});

describe('the record handlers are optional', () => {
  it('runs a whole episode, a hls.js write, a release and a raise with none of the three handlers given', async () => {
    const env = world({
      shortBuffer: true,
      without: ['onShortBufferPlayed', 'onDepthReducedByHls', 'onReleaseAhead'],
    });
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);
    env.hls.config.maxMaxBufferLength = 388;
    await tick(2); // counts the playback, meets hls.js's write

    await leaveByPromptRelease(env);

    expect(seen.atCall).toEqual([388]); // raised to the cap hls.js set before the bank let go
    expect(depthOf(env)).toBe(388);
  });

  it('records the release of a bank that is turning off, with the film hls.js had ahead', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    env.engine.bankStretches(null);

    ask(env, 99999); // film not held: the turning-off bank lets go
    await flush();

    expect(env.handlers.onReleaseAhead).toHaveBeenCalledTimes(1);
    expect(env.handlers.onReleaseAhead).toHaveBeenCalledWith(35); // buffered to 40 s, playhead at 5 s
  });
});

describe('the count and the saved depth', () => {
  it('counts the second in which hls.js wrote a depth below the short one', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    env.handlers.onShortBufferPlayed.mockClear();

    await tick(2);
    env.hls.config.maxMaxBufferLength = 60; // below the short depth: nothing left above it
    await tick();

    const counted = env.handlers.onShortBufferPlayed.mock.calls.map(([ms]) => ms);
    expect(counted).toEqual([1000, 1000, 1000]);
  });

  it.each([
    ['not a finite number', Infinity],
    ['zero', 0],
  ])('raises to 480 when the depth found at the lowering was %s', async (_name, found) => {
    const env = world({ shortBuffer: true });
    env.hls.config.maxMaxBufferLength = found;
    await bankedOn(env);
    await tick(3);
    expect(depthOf(env)).toBe(120);

    env.engine.bankStretches(null);

    expect(depthOf(env)).toBe(480);
  });

  it('counts from the moment the video plays again, not from the last tick, after a stall', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env);
    await tick(3);
    env.video.dispatchEvent(new Event('waiting'));
    await tick(5);
    await vi.advanceTimersByTimeAsync(500);
    env.video.dispatchEvent(new Event('playing'));
    env.handlers.onShortBufferPlayed.mockClear();

    await vi.advanceTimersByTimeAsync(500); // the next tick

    expect(env.handlers.onShortBufferPlayed.mock.calls).toEqual([[500]]);
  });

  it('counts nothing when the video plays and the depth was never lowered', async () => {
    const env = world({ shortBuffer: true });
    await bankedOn(env, { heldTo: 100 });
    await tick(3);
    expect(depthOf(env)).toBe(480);

    env.video.dispatchEvent(new Event('playing'));
    await tick(3);

    expect(env.handlers.onShortBufferPlayed).not.toHaveBeenCalled();
  });
});

describe('a depth that was never lowered does not hold the release back', () => {
  it.each([
    ['a prompt release', async (env) => leaveByPromptRelease(env)],
    [
      'a release as the bank turns off',
      async (env) => {
        env.engine.bankStretches(null);
        ask(env, 99999);
        await flush();
      },
    ],
  ])('releases at once in the episode after %s that lowered the depth', async (_name, leave) => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await bankedOn(env);
    await tick(3);
    expect(depthOf(env)).toBe(120);
    await leave(env);
    expect(seen.atCall).toEqual([480]);
    // The next episode: the bank on again, its depth never lowered.
    chooseCurve.mockReturnValue(NOT_NEEDED);
    feed(env, { need: 600, timeToStretch: 1500, stretchBegun: false });
    await flush();
    const unanswered = env.server.calls.filter((call) => !call.end && !call.aborted);
    for (const call of unanswered) await answerPlaylist(call);
    loadFirstTen(env);
    env.state.ranges = [[0, 40]];
    for (let seq = 10; seq <= 25; seq += 1) hold(env, seq, '480p');
    feed(env, { ...NEAR, timeToStretch: 900 });
    chooseCurve.mockReturnValue(NEEDED);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    await flush();
    await tick(2);
    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('on');
    await tick(3);
    await untilOffDecided(env);
    // The first episode's raise is over 30 s old by now, and its fallback would release anyway: the wall clock goes
    // back so that the raise is 20 s old, and only a depth never lowered can let the bank go.
    vi.setSystemTime(Date.now() - 43_000);
    env.store().dropAfter(110); // the held run ends 70 s past hls.js's buffered end (40 s)

    ask(env, 25);
    await flush();

    expect(seen.atCall).toEqual([480, 480]);
  });

  it('releases at once when the held run ends near the buffer and hls.js is not full', async () => {
    const env = world({ shortBuffer: true });
    const seen = probeRelease(env);
    await bankedOn(env, { heldTo: 100 });
    await tick(3);
    await untilOffDecided(env);
    env.store().dropAfter(110); // the held run ends 70 s past hls.js's buffered end (40 s)

    ask(env, 25);
    await flush();

    expect(seen.atCall).toEqual([480]);
  });
});
