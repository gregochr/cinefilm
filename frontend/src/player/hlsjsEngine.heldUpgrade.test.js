import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { CURVE_EVERY_MS, startHlsJs } from './hlsjsEngine.js';
import { createGearMemory } from './gearMemory.js';
import { BANK_LIMIT_BYTES } from './segmentBank.js';

// The held-film upgrade (held-upgrade-plan.md, U2a-1) driven through the engine with the real front, store and
// requests over a fake hls.js and server. The curve is the test's to give, as in the bank wiring tests.
const made = vi.hoisted(() => ({ fronts: [], stores: [], links: [], limit: 0 }));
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
      const built = real.createSegmentBank(made.limit > 0 ? { limitBytes: made.limit } : options);
      made.stores.push(built);
      return built;
    },
  };
});
vi.mock('./linkWindow.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createLinkWindow: (options) => {
      const built = real.createLinkWindow(options);
      vi.spyOn(built, 'add');
      made.links.push(built);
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
// Answers a segment call whole: the first byte now, the end `bodyMs` later. Returns the time of the first byte.
const answerSegment = async (call, size = 1000, bodyMs = 0) => {
  const firstAt = Date.now();
  call.respond(new Uint8Array(size).fill(5));
  await vi.advanceTimersByTimeAsync(bodyMs);
  call.end();
  await flush();
  return firstAt;
};

const engines = [];
beforeEach(() => {
  FakeHls.reset();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  made.fronts.length = 0;
  made.stores.length = 0;
  made.links.length = 0;
  made.limit = 0;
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

function world({ heldUpgrade, globalFetch = false, gearMemory, without = [] } = {}) {
  const video = document.createElement('video');
  const state = { time: 0, ranges: [] };
  Object.defineProperty(video, 'currentTime', { get: () => state.time });
  Object.defineProperty(video, 'paused', { get: () => false });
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
      'onHeldUpgradeStarted',
      'onHeldUpgraded',
    ]
      .filter((n) => !without.includes(n))
      .map((n) => [n, vi.fn()]),
  );
  const server = makeServer();
  const engine = startHlsJs({
    Hls: WiringHls,
    video,
    session: { masterUrl: '/m.m3u8', renditions: rungs },
    auto: true,
    startSeconds: 0,
    handlers,
    ...(globalFetch ? {} : { fetch: server.fetch }),
    clock: () => Date.now(),
    ...(heldUpgrade === undefined ? {} : { heldUpgrade }),
    ...(gearMemory === undefined ? {} : { gearMemory }),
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

// The held film after the first ten segments: 240p at 40-41, 360p at 39 and 42-43 (and 60-61), the rest 480p.
const PATCHES = (seq) => {
  if ([40, 41].includes(seq)) return '240p';
  if ([39, 42, 43, 60, 61].includes(seq)) return '360p';
  return '480p';
};

// The bank on, quiet: the first ten segments held, the rest (11 to 199) held at `rungAt`, and the front's one fetch
// (segment 10) done at `size` bytes over 2.5 s. Returns the time of the last request, the front's fetch's end.
async function ready(
  env,
  {
    answer = NEEDED,
    rungAt = PATCHES,
    boundary = true,
    fetchTen = true,
    size = 10_000_000,
    bufferedEnd = 30,
    bodyMs = 2500,
  } = {},
) {
  chooseCurve.mockReturnValue(NOT_NEEDED);
  feed(env, { need: 600, timeToStretch: 1500, stretchBegun: false });
  await flush();
  for (let i = 0; i < 3; i += 1) await answerPlaylist(env.server.calls.at(-1));
  loadFirstTen(env);
  env.state.ranges = [[0, bufferedEnd]]; // 30 s: the pass's lead (about 9 s) still leaves segment 40 past the guard
  env.setTime(5);
  for (let seq = fetchTen ? 11 : 10; seq < 200; seq += 1) hold(env, seq, rungAt(seq));
  if (boundary)
    env.store().putBoundary(41, '360p', new ArrayBuffer(10), { start: 0, first: 1, end: 2 });
  feed(env, NEAR);
  chooseCurve.mockReturnValue(answer);
  await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
  await flush();
  if (fetchTen) {
    expect(env.server.calls.at(-1).url).toBe(segUrl('480p', 10));
    await answerSegment(env.server.calls.at(-1), size, bodyMs);
  }
  return Date.now();
}

const advanceTo = (t) => vi.advanceTimersByTimeAsync(t - Date.now());
const seconds = (ms) => ms * 1000;

describe('the option is off', () => {
  it('makes no upgrade call through a whole quiet bank episode', async () => {
    const env = world({ heldUpgrade: false });
    const T = await ready(env);
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');
    const replaceHeld = vi.spyOn(env.store(), 'replaceHeld');
    const calls = env.server.calls.length;

    await advanceTo(T + seconds(600));

    expect(startUpgrade).not.toHaveBeenCalled();
    expect(replaceHeld).not.toHaveBeenCalled();
    expect(env.server.calls).toHaveLength(calls);
    expect(env.handlers.onHeldUpgradeStarted).not.toHaveBeenCalled();
    expect(env.handlers.onHeldUpgraded).not.toHaveBeenCalled();
  });
});

describe('the option is on by default', () => {
  it('starts a pass in a quiet bank episode when no option is passed', async () => {
    const env = world();
    const T = await ready(env);
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');

    await advanceTo(T + seconds(131));

    expect(startUpgrade).toHaveBeenCalled();
    expect(env.handlers.onHeldUpgradeStarted).toHaveBeenCalledTimes(1);
  });
});

describe('a pass over held film', () => {
  it('starts after 130 s with no request of any kind, not at 129, and goes over the film in order with a start cut', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const calls = env.server.calls.length;

    await advanceTo(T + seconds(129.5));
    expect(env.server.calls).toHaveLength(calls);
    await advanceTo(T + seconds(131));

    const first = env.server.calls[calls];
    expect(env.server.calls).toHaveLength(calls + 1);
    expect(first.at - T).toBeGreaterThanOrEqual(130_000);
    expect(first.at - T).toBeLessThan(131_000);
    // The start cut: segment 39 (held at 360p, before the film chosen) first, at the best banked rung.
    expect(first.url).toBe(segUrl('480p', 39));
    expect(env.handlers.onHeldUpgradeStarted).toHaveBeenCalledTimes(1);
  });

  it('swaps each segment from its own held rung and the current guard, and counts the film upgraded', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const replaceHeld = vi.spyOn(env.store(), 'replaceHeld');
    const calls = env.server.calls.length;
    const added = made.links[0].add.mock.calls.length;
    const throughput = env.handlers.onThroughput.mock.calls.length;
    await advanceTo(T + seconds(131));

    const firstAt = await answerSegment(env.server.calls[calls], 777); // the probe, held aside
    expect(replaceHeld).not.toHaveBeenCalled();
    expect(env.handlers.onHeldUpgraded).not.toHaveBeenCalled();
    const firstAts = [];
    for (const [i, seq] of [40, 41, 42, 43].entries()) {
      const call = env.server.calls[calls + 1 + i];
      expect(call.url).toBe(segUrl('480p', seq));
      firstAts.push(await answerSegment(call, 1000 + seq, 200));
    }

    expect(replaceHeld.mock.calls.map(([seq]) => seq)).toEqual([40, 41, 42, 43]);
    expect(replaceHeld.mock.calls.map(([, , o]) => o.fromRung)).toEqual([
      '240p',
      '240p',
      '360p',
      '360p',
    ]);
    expect(replaceHeld.mock.calls.map(([, , o]) => o.notBefore)).toEqual([150, 150, 150, 150]);
    const [, copy, options] = replaceHeld.mock.calls[0];
    expect(copy.rung).toBe('480p');
    expect(copy.bytes.byteLength).toBe(1040);
    expect(copy.timings).toEqual({
      start: env.server.calls[calls + 1].at,
      first: firstAts[0],
      end: firstAts[0] + 200,
    });
    expect(options.startCut.bytes.byteLength).toBe(777);
    expect(options.startCut.timings.first).toBe(firstAt);
    expect(replaceHeld.mock.calls.slice(1).map(([, , o]) => o.startCut)).toEqual([
      null,
      null,
      null,
    ]);
    expect([40, 41, 42, 43].map((s) => env.store().rungOf(s))).toEqual(Array(4).fill('480p'));
    expect(env.store().rungOf(39)).toBe('360p');
    expect(env.store().boundaryRungOf(39)).toBe('480p'); // the start cut, committed with segment 40
    expect(env.handlers.onHeldUpgraded.mock.calls).toEqual([[4000], [4000], [4000], [4000]]);
    expect(env.front().upgradeActive()).toBe(false);
    // The pass's requests are nobody's measurement of the link.
    expect(made.links[0].add.mock.calls).toHaveLength(added);
    expect(env.handlers.onThroughput.mock.calls).toHaveLength(throughput);
  });

  it.each([
    [
      'the segment before already has a copy at the best rung',
      {},
      40,
      (env) =>
        env.store().putBoundary(39, '480p', new ArrayBuffer(10), { start: 0, first: 1, end: 2 }),
    ],
    [
      'the film follows a segment already at the best rung',
      { rungAt: (seq) => (seq >= 60 && seq <= 61 ? '360p' : '480p') },
      60,
    ],
  ])('has no start cut when %s', async (_name, options, first, change = () => {}) => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env, options);
    change(env);
    const calls = env.server.calls.length;

    await advanceTo(T + seconds(131));

    expect(env.server.calls[calls].url).toBe(segUrl('480p', first));
  });

  it('keeps a request of the pass in the idle clock: the next pass starts 130 s after its last byte, not its request', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    await answerSegment(env.server.calls[calls]);
    for (const [i, bodyMs] of [0, 0, 0, 11_000].entries()) {
      await answerSegment(env.server.calls[calls + 1 + i], 1000, bodyMs);
    }
    const endedAt = Date.now();
    expect(env.front().upgradeActive()).toBe(false);
    const after = env.server.calls.length;

    await advanceTo(endedAt + seconds(129.5));
    expect(env.server.calls).toHaveLength(after);
    await advanceTo(endedAt + seconds(131));

    expect(env.server.calls).toHaveLength(after + 1);
    expect(env.server.calls[after].url).toBe(segUrl('480p', 60));
    expect(env.server.calls[after].at - endedAt).toBeGreaterThanOrEqual(130_000);
  });
});

describe('a pass does not start', () => {
  const quiet = async (env, T) => {
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(400));
    expect(startUpgrade).not.toHaveBeenCalled();
    expect(env.server.calls).toHaveLength(calls);
    expect(env.handlers.onHeldUpgradeStarted).not.toHaveBeenCalled();
  };

  // Each case is `ready`'s options and what is changed after it; one thing differs from the pass that starts.
  it.each([
    ['while the bank is turning off', {}, (env) => feed(env, null)],
    ['with less film ahead than the need', { answer: { ...NEEDED, frontNeed: 2000 } }],
    [
      'when the curve may still ask for more film than the memory can hold',
      { answer: { ...NEEDED, curve: [{ t: 0, r: 1_000_000 }] } },
    ],
    ['when the last ordinary fetch was too slow for the opening gate', { size: 1000 }],
    ['when no ordinary fetch has measured the link yet', { fetchTen: false }],
    [
      'when the best rung has no playlist held any more',
      {},
      (env) => {
        const real = env.store().getPlaylist;
        vi.spyOn(env.store(), 'getPlaylist').mockImplementation((id) =>
          id === '480p' ? null : real(id),
        );
      },
    ],
    [
      'when hls.js no longer lists the best rung',
      {},
      (env) => {
        env.hls.levels = env.hls.levels.filter((level) => level.height !== 480);
      },
    ],
    ['when everything held is at the best rung already', { rungAt: () => '480p' }],
    [
      'when the film below the best rung is inside the guard from the buffered end',
      { rungAt: (seq) => (seq <= 39 ? '360p' : '480p') },
    ],
  ])('%s', async (_name, options, change = () => {}) => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env, options);
    change(env);
    await quiet(env, T);
  });

  it('with the bank at its limit', async () => {
    made.limit = 1_000_000;
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    expect(env.store().atLimit()).toBe(true);
    await quiet(env, T);
  });
});

describe('a pass ends', () => {
  // Starts the pass and answers the probe (segment 39); returns what the tests need next.
  async function pass(env, options) {
    const T = await ready(env, options);
    const replaceHeld = vi.spyOn(env.store(), 'replaceHeld');
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    await answerSegment(env.server.calls[calls]);
    return { replaceHeld, calls };
  }

  it('before a segment whose guard has moved on, leaving the store as it was', async () => {
    const env = world({ heldUpgrade: true });
    const { replaceHeld, calls } = await pass(env);
    env.state.ranges = [[0, 60]]; // hls.js has buffered 20 s more: the guard is now 180 s

    await answerSegment(env.server.calls[calls + 1]);

    expect(replaceHeld.mock.calls[0][2].notBefore).toBe(180);
    expect(replaceHeld.mock.results[0].value).toEqual({ landed: false, reason: 'guard' });
    expect(env.store().rungOf(40)).toBe('240p');
    expect(env.store().boundaryRungOf(39)).toBeNull();
    expect(env.server.calls).toHaveLength(calls + 2);
    expect(env.handlers.onHeldUpgraded).not.toHaveBeenCalled();
    expect(env.front().upgradeActive()).toBe(false);
  });

  it('on the segment a fetch at an asked rung has overwritten, with the rest untouched', async () => {
    const env = world({ heldUpgrade: true });
    const { replaceHeld, calls } = await pass(env);
    await answerSegment(env.server.calls[calls + 1]);
    hold(env, 41, '480p');

    await answerSegment(env.server.calls[calls + 2]);

    expect(replaceHeld.mock.results[1].value).toEqual({ landed: false, reason: 'rung-changed' });
    expect(env.store().rungOf(42)).toBe('360p');
    expect(env.server.calls).toHaveLength(calls + 3);
    expect(env.handlers.onHeldUpgraded).toHaveBeenCalledTimes(1);
    expect(env.front().upgradeActive()).toBe(false);
  });

  it("fetches the end cut at the next segment's rung and commits it with the swap", async () => {
    const env = world({ heldUpgrade: true });
    const { replaceHeld, calls } = await pass(env, { boundary: false });
    await answerSegment(env.server.calls[calls + 1]); // segment 40 lands: segment 41 follows it at 240p too
    expect(env.server.calls[calls + 2].url).toBe(segUrl('360p', 41)); // 41's end cut: it is followed by 42 at 360p
    await answerSegment(env.server.calls[calls + 2], 555);
    expect(env.server.calls[calls + 3].url).toBe(segUrl('480p', 41));
    expect(replaceHeld).toHaveBeenCalledTimes(1); // the end cut is held aside, not swapped

    await answerSegment(env.server.calls[calls + 3], 1041);

    const [seq, , options] = replaceHeld.mock.calls[1];
    expect(seq).toBe(41);
    expect(options.endCut.rung).toBe('360p');
    expect(options.endCut.bytes.byteLength).toBe(555);
    expect(replaceHeld.mock.results[1].value).toEqual({ landed: true });
    expect(env.store().rungOf(41)).toBe('480p');
    expect(env.store().boundaryRungOf(41)).toBe('360p');
    expect(env.handlers.onHeldUpgraded).toHaveBeenCalledTimes(2);
  });

  it('ends before the segment when its end-cut fetch fails, leaving it as it was, and the next pass goes on past it', async () => {
    const env = world({ heldUpgrade: true });
    const { calls } = await pass(env, { boundary: false });
    await answerSegment(env.server.calls[calls + 1]);

    env.server.calls[calls + 2].status(500);
    await flush();

    expect(env.store().rungOf(40)).toBe('480p');
    expect(env.store().rungOf(41)).toBe('240p');
    expect(env.store().boundaryRungOf(41)).toBeNull();
    expect(env.server.calls).toHaveLength(calls + 3);
    expect(env.front().upgradeActive()).toBe(false);
    // Segment 40 landed, so the failure leaves no backoff: the next pass starts at 130 s and takes up from 41.
    const failedAt = Date.now();
    await advanceTo(failedAt + seconds(131));
    expect(env.server.calls).toHaveLength(calls + 4);
    expect(env.server.calls[calls + 3].url).toBe(segUrl('360p', 41));
    for (const [i, size] of [1, 2, 3, 4].entries()) {
      await answerSegment(env.server.calls[calls + 3 + i], size);
    }
    expect([41, 42, 43].map((s) => env.store().rungOf(s))).toEqual(['480p', '480p', '480p']);
    expect(env.server.calls.slice(calls + 3).map((c) => c.url)).toEqual([
      segUrl('360p', 41),
      segUrl('480p', 41),
      segUrl('480p', 42),
      segUrl('480p', 43),
    ]);
    expect(env.handlers.onHeldUpgraded).toHaveBeenCalledTimes(4);
  });

  // Starts the pass on a held film shaped by `rungAt`, after `prepare` has changed the store; returns the calls so far.
  async function begin(env, options, prepare = () => {}) {
    const T = await ready(env, options);
    prepare();
    const replaceHeld = vi.spyOn(env.store(), 'replaceHeld');
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    return { replaceHeld, calls };
  }
  const answerAll = async (env, from, sizes) => {
    for (const [i, size] of sizes.entries()) await answerSegment(env.server.calls[from + i], size);
  };

  it('keeps the start cut and the end cut of a first segment apart, each in its own boundary copy', async () => {
    const env = world({ heldUpgrade: true });
    const rungAt = (seq) => ({ 39: '360p', 40: '240p', 41: '360p', 42: '360p' })[seq] ?? '480p';
    const { calls } = await begin(env, { rungAt, boundary: false });
    expect(env.server.calls.slice(calls).map((c) => c.url)).toEqual([segUrl('480p', 39)]);

    await answerAll(env, calls, [111, 222, 1040]);

    expect(env.server.calls.slice(calls, calls + 3).map((c) => c.url)).toEqual([
      segUrl('480p', 39),
      segUrl('360p', 40),
      segUrl('480p', 40),
    ]);
    expect(env.store().getBoundary(39, '480p').bytes.byteLength).toBe(111);
    expect(env.store().getBoundary(40, '360p').bytes.byteLength).toBe(222);
    expect(env.store().rungOf(40)).toBe('480p');
  });

  it('offers an end cut to the swap it was fetched for only', async () => {
    const env = world({ heldUpgrade: true });
    const rungAt = (seq) =>
      ({ 40: '240p', 41: '360p', 42: '360p', 43: '240p', 44: '360p' })[seq] ?? '480p';
    const cutOf = (seq, rungId) => env.store().putBoundary(seq, rungId, new ArrayBuffer(10), {});
    const { replaceHeld, calls } = await begin(env, { rungAt, boundary: false }, () => {
      cutOf(42, '240p'); // 42 and 43 have their end cuts already: none is fetched for them
      cutOf(43, '360p');
    });
    // Only segment 40 needs an end cut (at 360p), fetched before it.
    expect(env.server.calls[calls].url).toBe(segUrl('360p', 40));
    await answerAll(env, calls, [1, 2, 3, 4]); // the cut, 40, 41, 42
    cutOf(43, '480p'); // the copy 43 had is gone by its swap: it now needs an end cut at 360p, which nothing fetched

    await answerSegment(env.server.calls[calls + 4]); // 43

    expect(replaceHeld.mock.calls.map(([seq]) => seq)).toEqual([40, 41, 42, 43]);
    expect(replaceHeld.mock.calls[3][2].endCut).toBeNull();
    expect(replaceHeld.mock.results[3].value).toEqual({ landed: false, reason: 'no-end-cut' });
    expect(env.store().rungOf(43)).toBe('240p');
    expect(env.server.calls).toHaveLength(calls + 5);
  });

  it('ends before a segment whose end-cut rung has no playlist, with the segments before it swapped', async () => {
    const env = world({ heldUpgrade: true });
    // 240p from 40 to 50, then 360p: segment 50 needs an end cut at 360p, and no 360p playlist is held.
    const rungAt = (seq) => {
      if (seq === 39 || (seq > 50 && seq < 53)) return '360p';
      return seq >= 40 && seq <= 50 ? '240p' : '480p';
    };
    const { calls } = await begin(env, { rungAt, boundary: false }, () => {
      const real = env.store().getPlaylist;
      vi.spyOn(env.store(), 'getPlaylist').mockImplementation((id) =>
        id === '360p' ? null : real(id),
      );
    });

    await answerAll(env, calls, Array(11).fill(1)); // the probe and segments 40 to 49

    expect(env.server.calls.slice(calls).map((c) => c.url)).toEqual([
      segUrl('480p', 39),
      ...Array.from({ length: 10 }, (_, i) => segUrl('480p', 40 + i)),
    ]);
    expect(env.store().rungOf(49)).toBe('480p');
    expect(env.store().rungOf(50)).toBe('240p');
    expect(env.front().upgradeActive()).toBe(false);
  });

  it('starts no pass when the first segment needs an end cut and its rung has no playlist', async () => {
    const env = world({ heldUpgrade: true });
    const rungAt = (seq) => {
      if (seq === 40) return '240p';
      return seq > 40 && seq <= 60 ? '360p' : '480p';
    };
    const T = await ready(env, { rungAt, boundary: false });
    const real = env.store().getPlaylist;
    vi.spyOn(env.store(), 'getPlaylist').mockImplementation((id) =>
      id === '360p' ? null : real(id),
    );
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');
    const calls = env.server.calls.length;

    await advanceTo(T + seconds(400));

    expect(startUpgrade).not.toHaveBeenCalled();
    expect(env.server.calls).toHaveLength(calls);
  });

  // The 360p playlist is gone from the store: an end cut at 360p cannot be fetched.
  const withoutPlaylist360 = (env) => {
    const real = env.store().getPlaylist;
    return vi
      .spyOn(env.store(), 'getPlaylist')
      .mockImplementation((id) => (id === '360p' ? null : real(id)));
  };

  it('judges the gate on the film the shortened list upgrades, not on the whole run chosen', async () => {
    const env = world({ heldUpgrade: true });
    // 40 to 43 is 16 s of film, enough for the opening gate (two restarts cost 10 s of the 24 s allowed); but segment 41
    // needs an end cut at 360p, so the list is 40 alone, 4 s, which the same restarts cost more than the 6 s allowed.
    const rungAt = (seq) => {
      if (seq === 40 || seq === 41) return '240p';
      return seq === 42 || seq === 43 ? '360p' : '480p';
    };
    const T = await ready(env, { rungAt, boundary: false });
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');
    const calls = env.server.calls.length;
    const playlist = withoutPlaylist360(env);

    await advanceTo(T + seconds(400));

    expect(startUpgrade).not.toHaveBeenCalled();
    expect(env.server.calls).toHaveLength(calls);
    // With the playlist held, the whole run goes ahead: the film, not the link, was what stopped it.
    playlist.mockRestore();
    await advanceTo(Date.now() + seconds(2));
    expect(env.server.calls).toHaveLength(calls + 1);
    expect(env.server.calls[calls].url).toBe(segUrl('480p', 40));
  });

  it('starts no pass when the list holds a start cut but no segment to swap, and leaves the backoff alone', async () => {
    const env = world({ heldUpgrade: true });
    const rungAt = (seq) => {
      if (seq === 39 || (seq > 40 && seq <= 60)) return '360p';
      return seq === 40 ? '240p' : '480p';
    };
    const T = await ready(env, { rungAt, boundary: false });
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');
    const calls = env.server.calls.length;
    const playlist = withoutPlaylist360(env);

    await advanceTo(T + seconds(400));

    expect(startUpgrade).not.toHaveBeenCalled();
    expect(env.server.calls).toHaveLength(calls);
    // No pass ended, so no backoff: with the playlist back, a pass starts within a tick, not after 120 s or more.
    playlist.mockRestore();
    await advanceTo(Date.now() + seconds(2));
    expect(env.server.calls).toHaveLength(calls + 1);
    expect(env.server.calls[calls].url).toBe(segUrl('480p', 39));
  });

  it('when the gate finds the pass too slow, after the segment that showed it', async () => {
    const env = world({ heldUpgrade: true });
    const { calls } = await pass(env);
    await answerSegment(env.server.calls[calls + 1]);

    await answerSegment(env.server.calls[calls + 2], 1000, 11_000);

    expect(env.store().rungOf(41)).toBe('480p');
    expect(env.store().rungOf(42)).toBe('360p');
    expect(env.server.calls).toHaveLength(calls + 3);
    expect(env.front().upgradeActive()).toBe(false);
  });

  it('when the memory test fails for the next fetch, after the segment that landed', async () => {
    const env = world({ heldUpgrade: true });
    const { calls } = await pass(env);
    chooseCurve.mockReturnValue({ ...NEEDED, curve: [{ t: 0, r: 1_000_000 }] });
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);

    await answerSegment(env.server.calls[calls + 1]);

    expect(env.store().rungOf(40)).toBe('480p');
    expect(env.server.calls).toHaveLength(calls + 2);
    expect(env.front().upgradeActive()).toBe(false);
  });
});

describe("the idle clock reads hls.js's own requests", () => {
  // A level playlist the bank does not keep (720p) goes to the server through hls.js's own loader.
  const requestPlaylist = (env) => {
    const callbacks = {
      onSuccess: vi.fn(),
      onError: vi.fn(),
      onTimeout: vi.fn(),
      onAbort: vi.fn(),
    };
    const loader = new env.hls.config.pLoader(env.hls.config);
    loader.load({ type: 'level', level: 3, url: playlistUrl('720p') }, {}, callbacks);
    return { loader, callbacks, inner: InnerLoader.last };
  };
  const startOf = async (env, from) => {
    const calls = env.server.calls.length;
    await advanceTo(from + seconds(131));
    return env.server.calls.length > calls ? env.server.calls[calls] : null;
  };

  it('is left alone by a request the bank answers from held film', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    await advanceTo(T + seconds(60));
    const { callbacks } = requestFragment(env, 20);
    await flush();
    expect(callbacks.onSuccess).toHaveBeenCalledTimes(1);

    const first = await startOf(env, T);

    expect(first.at - T).toBeGreaterThanOrEqual(130_000);
    expect(first.at - T).toBeLessThan(131_000);
  });

  it('is pushed back 130 s by a level playlist that goes through to the server', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    await advanceTo(T + seconds(60));
    const { inner, callbacks } = requestPlaylist(env);
    inner.succeed();
    expect(callbacks.onSuccess).toHaveBeenCalledTimes(1);
    const at = Date.now();

    expect(await startOf(env, T)).toBeNull(); // would have started by T + 131 s
    const first = await startOf(env, at);

    expect(first.at - at).toBeGreaterThanOrEqual(130_000);
    expect(first.at - at).toBeLessThan(131_000);
  });

  it('waits for a request in flight to end, then 130 s from its end', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    await advanceTo(T + seconds(60));
    const { inner } = requestPlaylist(env);

    expect(await startOf(env, T + seconds(100))).toBeNull(); // 130 s idle at T + 131 s, 231 s here
    await advanceTo(T + seconds(300));
    inner.succeed();
    const endedAt = Date.now();
    expect(await startOf(env, endedAt - seconds(100))).toBeNull(); // 31 s after its end
    const first = await startOf(env, endedAt);

    expect(first.at - endedAt).toBeGreaterThanOrEqual(130_000);
    expect(first.at - endedAt).toBeLessThan(131_000);
  });

  it.each([
    ['an error', (r) => r.inner.callbacks.onError({ code: 500, text: 'x' }, {}, null, {})],
    ['an abort', (r) => r.loader.abort()],
    ['a destroy', (r) => r.loader.destroy()],
  ])(
    'counts a request that ended in %s as closed once, whatever else is called after',
    async (_name, end) => {
      const env = world({ heldUpgrade: true });
      await ready(env);
      const first = requestPlaylist(env);
      end(first);
      // A real loader reports its end again after an abort or a destroy: that must not close it a second time.
      first.inner.callbacks.onAbort({}, {}, null);
      first.inner.callbacks.onError({ code: 0, text: 'x' }, {}, null, {});
      const second = requestPlaylist(env);

      expect(await startOf(env, Date.now())).toBeNull(); // the second is open: no pass beside it
      second.inner.succeed();
      const started = await startOf(env, Date.now());

      expect(started).not.toBeNull();
    },
  );
});

describe("hls.js's loader wrapper", () => {
  const playlistLoader = (env) => new env.hls.config.pLoader(env.hls.config);
  const load = (loader, callbacks) =>
    loader.load({ type: 'level', level: 3, url: playlistUrl('720p') }, {}, callbacks);

  it('passes on an end for which hls.js gave no callback, without failing', async () => {
    const env = world({ heldUpgrade: true });
    await ready(env);
    const loader = playlistLoader(env);
    load(loader, { onSuccess: vi.fn() });
    const { callbacks } = InnerLoader.last;

    expect(() => callbacks.onTimeout({}, {}, null)).not.toThrow();
    expect(() => callbacks.onAbort({}, {}, null)).not.toThrow();
  });

  it('aborts and destroys a loader that never loaded, without failing', async () => {
    const env = world({ heldUpgrade: true });
    await ready(env);
    const loader = playlistLoader(env);

    expect(() => loader.abort()).not.toThrow();
    expect(() => loader.destroy()).not.toThrow();
  });

  it('closes an open request when destroyed, destroys the inner loader once, and starts the idle clock from then', async () => {
    const env = world({ heldUpgrade: true });
    const destroyInner = vi.spyOn(InnerLoader.prototype, 'destroy');
    const T = await ready(env);
    await advanceTo(T + seconds(60));
    const loader = playlistLoader(env);
    load(loader, { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() });
    await advanceTo(T + seconds(300)); // open the whole time: no pass beside it
    const calls = env.server.calls.length;

    loader.destroy();
    const destroyedAt = Date.now();
    await advanceTo(destroyedAt + seconds(129.5));
    expect(env.server.calls).toHaveLength(calls);
    await advanceTo(destroyedAt + seconds(131));
    const innerDestroys = destroyInner.mock.calls.length;
    destroyInner.mockRestore();

    expect(innerDestroys).toBe(1);
    expect(env.server.calls).toHaveLength(calls + 1);
    expect(env.server.calls[calls].at - destroyedAt).toBeGreaterThanOrEqual(130_000);
  });
});

describe('the engine fetches for the front', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('through the global fetch when no fetch is given', async () => {
    const env = world({ heldUpgrade: true, globalFetch: true });
    vi.stubGlobal('fetch', env.server.fetch);
    chooseCurve.mockReturnValue(NOT_NEEDED);

    feed(env, { need: 600, timeToStretch: 1500, stretchBegun: false });
    await flush();

    expect(env.server.calls.length).toBeGreaterThan(0);
    expect(env.server.calls[0].url).toMatch(/\/index\.m3u8$/);
  });

  it('hands every attempt to the link supply when the option is off', async () => {
    const gearMemory = createGearMemory({ now: () => Date.now(), generation: () => 0 });
    const record = vi.spyOn(gearMemory.supply, 'record');
    const env = world({ heldUpgrade: false, gearMemory });

    await ready(env); // the front's fetch of segment 10

    expect(record.mock.calls.map(([attempt]) => attempt.bytes)).toContain(10_000_000);
  });
});

describe('the handlers of a pass are optional', () => {
  it('lands the swaps and starts the pass with neither handler given', async () => {
    const env = world({ heldUpgrade: true, without: ['onHeldUpgraded', 'onHeldUpgradeStarted'] });
    const T = await ready(env);
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    await answerSegment(env.server.calls[calls], 777);
    for (const [i, seq] of [40, 41, 42, 43].entries()) {
      await answerSegment(env.server.calls[calls + 1 + i], 1000 + seq, 200);
    }

    expect([40, 41, 42, 43].map((seq) => env.store().rungOf(seq))).toEqual(Array(4).fill('480p'));
  });

  it('does not announce a pass the front refused', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade').mockReturnValue(false);

    await advanceTo(T + seconds(131));

    expect(startUpgrade).toHaveBeenCalledTimes(1);
    expect(env.handlers.onHeldUpgradeStarted).not.toHaveBeenCalled();
  });
});

describe("the pass's film", () => {
  it('ends before a segment whose end-cut rung hls.js does not list, though a playlist is held for it', async () => {
    const env = world({ heldUpgrade: true });
    const rungAt = (seq) => {
      if (seq === 39 || (seq > 50 && seq < 53)) return 'other';
      return seq >= 40 && seq <= 50 ? '240p' : '480p';
    };
    const T = await ready(env, { rungAt, boundary: false });
    const real = env.store().getPlaylist;
    vi.spyOn(env.store(), 'getPlaylist').mockImplementation((id) =>
      id === 'other' ? real('480p') : real(id),
    );
    const calls = env.server.calls.length;

    await advanceTo(T + seconds(131));
    for (let i = 0; i < 11; i += 1) await answerSegment(env.server.calls[calls + i], 1000, 200);

    expect(env.server.calls.slice(calls).map((c) => c.url)).toEqual([
      segUrl('480p', 39),
      ...Array.from({ length: 10 }, (_, i) => segUrl('480p', 40 + i)),
    ]);
    expect(env.store().rungOf(49)).toBe('480p');
    expect(env.store().rungOf(50)).toBe('240p');
  });

  it('opens the next pass with the restart cost the last pass measured, not the first guess', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env, { rungAt: (seq) => (seq >= 36 && seq <= 90 ? '360p' : '480p') });
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    // The first pass's first fetch waits 6 s for its first byte (a restart: the guess is 5 s), then the viewer stalls.
    await vi.advanceTimersByTimeAsync(6000);
    env.server.calls[calls].respond(new Uint8Array(1000).fill(5));
    await vi.advanceTimersByTimeAsync(200);
    env.server.calls[calls].end();
    await flush();
    env.video.dispatchEvent(new Event('waiting'));
    env.video.dispatchEvent(new Event('playing'));
    expect(startUpgrade).toHaveBeenCalledTimes(1);

    await advanceTo(Date.now() + seconds(131));

    expect(startUpgrade).toHaveBeenCalledTimes(2);
    // The lead is 1 s longer than with the guess: segment 40 (160 s) is inside it, so the film starts at 41.
    const firstSwapped = (call) => call[0].segments.find((entry) => entry.upgrade).seq;
    expect(firstSwapped(startUpgrade.mock.calls[0])).toBe(40);
    expect(firstSwapped(startUpgrade.mock.calls[1])).toBe(41);
  });

  const firstUrls = async (env, T, count) => {
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    for (let i = 0; i < count && env.server.calls[calls + i] !== undefined; i += 1) {
      await answerSegment(env.server.calls[calls + i], 1000, 200);
    }
    return env.server.calls.slice(calls).map((c) => c.url);
  };

  it('starts no pass after a fetch that took no time: it says nothing of the link', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env, { bodyMs: 0 });
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');

    await advanceTo(T + seconds(400));

    expect(startUpgrade).not.toHaveBeenCalled();
  });

  it('upgrades the last segment of the held run, which has no held segment after it', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env, {
      rungAt: (seq) => (seq >= 40 ? '360p' : '480p'),
      answer: { ...NEEDED, frontNeed: 10 }, // the film ahead must still cover the need once the rest is dropped
    });
    env.store().dropAfter(180); // held to segment 44
    env.store().putBoundary(44, '240p', new ArrayBuffer(10), { start: 0, first: 1, end: 2 }); // a copy at another rung beside it

    await firstUrls(env, T, 6);

    expect(env.store().rungOf(44)).toBe('480p');
  });
});

describe('the memory test counts the cuts held aside', () => {
  const SEGMENT = 664_000; // 4 s at the 480p bitrate: the estimate of each fetch
  // The curve's reserve is set so the bank has `free` bytes (to within one second of film, 166,000 bytes) left under its
  // limit beyond what it holds.
  async function leaveFree(env, free) {
    const held = env.store().heldBytes();
    const r = 795 + Math.floor((BANK_LIMIT_BYTES - held - free) / 166_000);
    chooseCurve.mockReturnValue({ ...NEEDED, curve: [{ t: 0, r }] });
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    return BANK_LIMIT_BYTES - held - (r - 795) * 166_000;
  }

  it('ends the pass before a fetch the probe held aside and that fetch together would not fit', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const free = await leaveFree(env, 1_000_000);
    expect(free).toBeGreaterThanOrEqual(1_000_000);
    expect(free).toBeLessThan(1_166_000); // one 664,000-byte fetch fits, the probe and a second do not
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));

    await answerSegment(env.server.calls[calls], SEGMENT); // the probe: held aside

    expect(env.server.calls).toHaveLength(calls + 1);
    expect(env.store().rungOf(40)).toBe('240p');
    expect(env.handlers.onHeldUpgraded).not.toHaveBeenCalled();
    expect(env.front().upgradeActive()).toBe(false);
  });

  it('stops counting the probe once its swap has committed it', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const free = await leaveFree(env, 1_500_000);
    expect(free).toBeGreaterThanOrEqual(1_500_000);
    expect(free).toBeLessThan(1_666_000);
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));

    await answerSegment(env.server.calls[calls], SEGMENT); // the probe: 664,000 aside, a fetch of 664,000 still fits
    await answerSegment(env.server.calls[calls + 1]); // segment 40: the probe is committed as 39's boundary copy
    // The 664,000 bytes now sit in the store: counted twice, the next fetch would not fit; counted once, it does.
    await answerSegment(env.server.calls[calls + 2]);
    await answerSegment(env.server.calls[calls + 3]);
    await answerSegment(env.server.calls[calls + 4]);

    expect(env.server.calls).toHaveLength(calls + 5);
    expect([40, 41, 42, 43].map((seq) => env.store().rungOf(seq))).toEqual(Array(4).fill('480p'));
    expect(env.store().getBoundary(39, '480p').bytes.byteLength).toBe(SEGMENT);
    expect(env.handlers.onHeldUpgraded).toHaveBeenCalledTimes(4);
  });

  it('counts an end cut held aside too', async () => {
    const env = world({ heldUpgrade: true });
    const rungAt = (seq) => {
      if (seq === 39) return '480p';
      return seq >= 40 && seq <= 41 ? '240p' : seq === 42 || seq === 43 ? '360p' : '480p';
    };
    const T = await ready(env, { rungAt, boundary: false });
    await leaveFree(env, 1_000_000);
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    await answerSegment(env.server.calls[calls], 1000); // segment 40, whole: lands
    expect(env.server.calls[calls + 1].url).toBe(segUrl('360p', 41)); // 41's end cut

    await answerSegment(env.server.calls[calls + 1], SEGMENT); // held aside: the swap's fetch no longer fits

    expect(env.server.calls).toHaveLength(calls + 2);
    expect(env.store().rungOf(41)).toBe('240p');
    expect(env.front().upgradeActive()).toBe(false);
  });
});

describe('a pass cannot outlive its bank episode', () => {
  it('is cut when the episode closes', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    const probe = env.server.calls[calls];
    expect(env.front().upgradeActive()).toBe(true);

    env.seekTo(1000); // beyond everything held: the episode closes

    expect(probe.aborted).toBe(true);
    expect(env.front().upgradeActive()).toBe(false);
    expect(env.handlers.onHeldUpgraded).not.toHaveBeenCalled();
  });

  it('is cut when the engine is destroyed', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    const probe = env.server.calls[calls];

    env.engine.destroy();

    expect(probe.aborted).toBe(true);
    expect(env.front().upgradeActive()).toBe(false);
  });
});

describe('after a pass that landed nothing', () => {
  it('waits twice as long after each, and starts again at 130 s once a pass has landed', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const failAt = async (index) => {
      const at = Date.now();
      env.server.calls[index].status(500);
      await flush();
      return at;
    };

    // The first pass fails: the next waits 120 s from it, the idle 130 s decides.
    await advanceTo(T + seconds(131));
    let index = env.server.calls.length - 1;
    expect(env.server.calls[index].url).toBe(segUrl('480p', 39));
    const t1 = await failAt(index);
    await advanceTo(t1 + seconds(129.5));
    expect(env.server.calls).toHaveLength(index + 1);
    await advanceTo(t1 + seconds(131));
    expect(env.server.calls).toHaveLength(index + 2);
    expect(env.server.calls[index + 1].at - t1).toBeGreaterThanOrEqual(130_000);

    // The second fails: now it waits 240 s.
    index += 1;
    const t2 = await failAt(index);
    await advanceTo(t2 + seconds(239));
    expect(env.server.calls).toHaveLength(index + 1);
    await advanceTo(t2 + seconds(241));
    expect(env.server.calls).toHaveLength(index + 2);
    expect(env.server.calls[index + 1].at - t2).toBeGreaterThanOrEqual(240_000);

    // The third lands the whole patch: the backoff is reset.
    index += 1;
    for (let i = 0; i < 5; i += 1) await answerSegment(env.server.calls[index + i]);
    index += 5;
    expect(env.front().upgradeActive()).toBe(false);

    // The next pass (the second patch) fails once: it starts again 130 s later, not after a longer wait.
    await advanceTo(Date.now() + seconds(131));
    expect(env.server.calls[index].url).toBe(segUrl('480p', 60));
    const t4 = await failAt(index);
    await advanceTo(t4 + seconds(131));
    expect(env.server.calls).toHaveLength(index + 2);
    expect(env.server.calls[index + 1].url).toBe(segUrl('480p', 60));
    expect(env.server.calls[index + 1].at - t4).toBeLessThan(131_000);
  });
});

describe('a pass gives way to playback at once', () => {
  // A pass is running: its probe (segment 39) is in flight. Returns the env, that call and the calls before it.
  const running = async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    const probe = env.server.calls[calls];
    expect(env.front().upgradeActive()).toBe(true);
    expect(probe.url).toBe(segUrl('480p', 39));
    return { env, T, calls, probe };
  };
  const cancelSpy = (env) => vi.spyOn(env.front(), 'cancelUpgrade');

  it('cancels on a seek inside the held run before the store drops anything, and the fetch is aborted', async () => {
    const { env, probe } = await running();
    const seenActive = [];
    for (const method of ['seek', 'dropBehind', 'dropAfter']) {
      const real = env.store()[method].bind(env.store());
      vi.spyOn(env.store(), method).mockImplementation((...args) => {
        seenActive.push([method, env.front().upgradeActive()]);
        return real(...args);
      });
    }
    const cancel = cancelSpy(env);

    env.seekTo(20);

    expect(cancel.mock.calls[0]).toEqual(['seek']);
    expect(probe.aborted).toBe(true);
    expect(seenActive.length).toBeGreaterThan(0);
    expect(seenActive.filter(([, active]) => active)).toEqual([]);
    expect(env.handlers.onHeldUpgraded).not.toHaveBeenCalled();
  });

  it('cancels on a seek that releases the bank, with reason seek first', async () => {
    const { env, probe } = await running();
    const cancel = cancelSpy(env);

    env.seekTo(1000);

    expect(cancel.mock.calls[0]).toEqual(['seek']);
    expect(probe.aborted).toBe(true);
    expect(env.front().upgradeActive()).toBe(false);
  });

  it('cancels on a stall', async () => {
    const { env, probe } = await running();
    const cancel = cancelSpy(env);

    env.video.dispatchEvent(new Event('waiting'));

    expect(cancel.mock.calls).toEqual([['stall']]);
    expect(probe.aborted).toBe(true);
    expect(env.front().upgradeActive()).toBe(false);
  });

  it('cancels when the network comes back', async () => {
    const { env, probe } = await running();
    const cancel = cancelSpy(env);

    window.dispatchEvent(new Event('online'));

    expect(cancel.mock.calls).toEqual([['network-change']]);
    expect(probe.aborted).toBe(true);
  });

  it('cancels at a fatal network error, before the reconnect begins', async () => {
    const { env, probe } = await running();
    const cancel = cancelSpy(env);

    env.hls.error({ fatal: true, type: 'networkError', details: 'manifestLoadError' });

    expect(cancel.mock.calls[0]).toEqual(['reconnect']);
    expect(probe.aborted).toBe(true);
    expect(env.handlers.onReconnecting).toHaveBeenCalledWith(true);
  });

  it('cancels when Admin stops the playback', async () => {
    const { env, probe } = await running();
    const cancel = cancelSpy(env);

    env.hls.error({
      fatal: true,
      type: 'networkError',
      details: 'fragLoadError',
      response: { code: 410 },
    });

    expect(cancel.mock.calls[0]).toEqual(['admin-stop']);
    expect(probe.aborted).toBe(true);
    expect(env.handlers.onStopped).toHaveBeenCalledTimes(1);
  });

  it('cancels when the session is gone', async () => {
    const { env, probe } = await running();
    const cancel = cancelSpy(env);

    env.hls.error({
      fatal: true,
      type: 'networkError',
      details: 'fragLoadError',
      response: { code: 404 },
    });

    expect(cancel.mock.calls[0]).toEqual(['session-ended']);
    expect(probe.aborted).toBe(true);
    expect(env.handlers.onSessionLost).toHaveBeenCalledTimes(1);
  });

  it('cancels when the bank leaves the on phase because the look-ahead lapses', async () => {
    const { env, probe } = await running();
    const cancel = cancelSpy(env);

    feed(env, null);
    await advanceTo(Date.now() + 1000);

    expect(cancel.mock.calls[0]).toEqual(['phase-change']);
    expect(probe.aborted).toBe(true);
    expect(env.front().upgradeActive()).toBe(false);
  });

  it('cancels nothing when the option is off, and nothing is running to cancel', async () => {
    const env = world({ heldUpgrade: false });
    await ready(env);
    const cancel = cancelSpy(env);

    env.video.dispatchEvent(new Event('waiting'));
    window.dispatchEvent(new Event('online'));
    env.seekTo(20);

    expect(cancel).not.toHaveBeenCalled();
  });

  it.each([
    ['a seek', (env) => env.seekTo(20)],
    ['a stall', (env) => env.video.dispatchEvent(new Event('waiting'))],
    ['the network coming back', () => window.dispatchEvent(new Event('online'))],
  ])('starts no pass in the bank step of %s, even with nothing running', async (_name, fire) => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    await advanceTo(T + seconds(130.2)); // idle for 130 s, a tick not yet run: nothing started the pass
    const startUpgrade = vi.spyOn(env.front(), 'startUpgrade');
    env.state.time = 5;

    fire(env);
    env.video.dispatchEvent(new Event('timeupdate')); // the bank step that follows the event

    expect(startUpgrade).not.toHaveBeenCalled();
  });
});

describe('the backoff after a pass that landed nothing', () => {
  // Starts a pass, ends it with `end(env)`, lets the next one start 131 s on, ends it the same way and reports when
  // the third could start: 131 s on if no backoff, 241 s on if the second ending doubled it.
  const passesAfter = async (end) => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env);
    await advanceTo(T + seconds(131));
    const first = env.server.calls.length;
    expect(env.front().upgradeActive()).toBe(true);
    await end(env);
    const t1 = Date.now();
    await advanceTo(t1 + seconds(131));
    const second = env.server.calls.length;
    expect(second).toBeGreaterThan(first);
    expect(env.front().upgradeActive()).toBe(true);
    await end(env);
    const t2 = Date.now();
    return { env, t2, second };
  };
  const startedBy = async (env, t2, after) => {
    await advanceTo(t2 + seconds(131));
    const early = env.server.calls.length > after;
    await advanceTo(t2 + seconds(500));
    return { early, late: env.server.calls.length > after };
  };
  const failEnd = async (env) => {
    env.server.calls.at(-1).status(500);
    await flush();
  };
  it('is unchanged by a seek inside the held film: the next pass still starts 130 s after, twice over', async () => {
    const { env, t2, second } = await passesAfter(async (e) => {
      e.seekTo(20);
      await flush();
    });
    const { early } = await startedBy(env, t2, second);
    expect(early).toBe(true);
  });

  it.each([
    ['a stall', (env) => env.video.dispatchEvent(new Event('waiting'))],
    ['the network coming back', () => window.dispatchEvent(new Event('online'))],
  ])(
    'is doubled by %s, which the pass may have caused: 240 s after the second',
    async (_n, fire) => {
      const { env, t2, second } = await passesAfter(async (e) => {
        fire(e);
        await flush();
      });
      const { early, late } = await startedBy(env, t2, second);
      expect(early).toBe(false);
      expect(late).toBe(true);
    },
  );

  it('doubles after a pass the server answered with an error, to 240 s', async () => {
    const { env, t2, second } = await passesAfter(failEnd);
    const { early, late } = await startedBy(env, t2, second);
    expect(early).toBe(false);
    expect(late).toBe(true);
  });
});

describe('a pass is not overtaken by its own guard', () => {
  // While the bank is on, hls.js's buffer tops up from the bank and its end moves 1 s per wall second. The ticker
  // moves it from the moment the pass starts (the buffered end was 40 s then).
  const advancingBuffer = (env, from = 40) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      env.state.ranges = [[0, from + (Date.now() - startedAt) / 1000]];
    }, 100);
    return () => clearInterval(timer);
  };
  // A call answered `firstMs` after it is asked, its body taking `bodyMs`.
  const answerAfter = async (call, firstMs, bodyMs) => {
    await vi.advanceTimersByTimeAsync(firstMs);
    call.respond(new Uint8Array(1000).fill(5));
    await vi.advanceTimersByTimeAsync(bodyMs);
    call.end();
    await flush();
  };
  // 360p for 40 to 89 with 39 at 480p; 480p elsewhere.
  const LONG = (seq) => (seq >= 40 && seq <= 89 ? '360p' : '480p');
  // 360p for 43 to 49 only.
  const SHORT = (seq) => (seq >= 43 && seq <= 49 ? '360p' : '480p');

  it('lands the first segment, and a run of them, when the run restarts for 5 s before the first byte', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env, { rungAt: LONG, bufferedEnd: 40 });
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    const stop = advancingBuffer(env);
    try {
      // The lead puts the first segment at 172 s (43), not 160 s (40): segment 42 is held at 360p, so its start cut
      // is fetched first, and it is that fetch that waits the restart out.
      expect(env.server.calls[calls].url).toBe(segUrl('480p', 42));
      await answerAfter(env.server.calls[calls], 5000, 500);
      for (let i = 1; i < 60 && env.front().upgradeActive(); i += 1) {
        await answerAfter(env.server.calls[calls + i], 0, 500);
      }
    } finally {
      stop();
    }

    expect(env.server.calls[calls + 1].url).toBe(segUrl('480p', 43));
    expect(env.store().rungOf(43)).toBe('480p');
    expect(env.handlers.onHeldUpgraded.mock.calls.length).toBe(47);
    expect([43, 66, 89].map((seq) => env.store().rungOf(seq))).toEqual(['480p', '480p', '480p']);
  });

  it('ends overtaken before a segment it could not land, with what landed before kept', async () => {
    const env = world({ heldUpgrade: true });
    const T = await ready(env, { rungAt: SHORT, bufferedEnd: 40 });
    const calls = env.server.calls.length;
    const cancel = vi.spyOn(env.front(), 'cancelUpgrade');
    await advanceTo(T + seconds(131));
    const stop = advancingBuffer(env);
    try {
      expect(env.server.calls[calls].url).toBe(segUrl('480p', 43));
      // A link at 1.4 s per film second: 5.6 s for a 4 s segment, after the 5 s restart.
      await answerAfter(env.server.calls[calls], 5000, 5600);
    } finally {
      stop();
    }

    expect(env.store().rungOf(43)).toBe('480p');
    expect(env.handlers.onHeldUpgraded.mock.calls).toEqual([[4000]]);
    expect(cancel.mock.calls).toEqual([['overtaken']]);
    expect(env.server.calls).toHaveLength(calls + 1); // segment 44 was never fetched
    expect(env.store().rungOf(44)).toBe('360p');
    expect(env.front().upgradeActive()).toBe(false);
  });
  // 240p at 41, 360p at 42, 240p at 43, 360p at 44, 240p at 45, 360p at 46 to 70, 480p elsewhere.
  const THREE = (seq) => {
    if ([41, 43, 45].includes(seq)) return '240p';
    return seq === 42 || seq === 44 || (seq >= 46 && seq <= 70) ? '360p' : '480p';
  };

  it('lands the first swap when it needs a start cut and an end cut before it, three fetches', async () => {
    // The last ordinary fetch ran at about 0.5 wall s per film s, so the lead is 5 + 3 x 4 x 0.5 + 4 = 15 s, not 13.
    // From a buffered end of 38 s the first segment must then begin at 173 s: segment 44, not 43 (172 s).
    const env = world({ heldUpgrade: true });
    const T = await ready(env, { rungAt: THREE, bufferedEnd: 38, size: 830_000 });
    const calls = env.server.calls.length;
    await advanceTo(T + seconds(131));
    const stop = advancingBuffer(env, 38);
    try {
      // 2.4 s a segment (0.6 s per film s) after the 5 s restart on the first.
      await answerAfter(env.server.calls[calls], 5000, 2400);
      await answerAfter(env.server.calls[calls + 1], 0, 2400);
      await answerAfter(env.server.calls[calls + 2], 0, 2400);
    } finally {
      stop();
    }

    expect(env.server.calls.slice(calls, calls + 3).map((c) => c.url)).toEqual([
      segUrl('480p', 43), // the start cut
      segUrl('240p', 44), // the end cut: segment 45 is held at 240p
      segUrl('480p', 44), // the swap
    ]);
    expect(env.store().rungOf(44)).toBe('480p');
    expect(env.handlers.onHeldUpgraded.mock.calls[0]).toEqual([4000]);
  });
});

describe('a pass while the bank winds down towards its release', () => {
  // Needs the bank for the first stretch, then none: after QUIET_STEPS the bank is off by the curve's rule and its
  // requests are 'releasing' (the front is told need 0), yet the held film is still answered until the release.
  const windingDown = async (heldUpgrade) => {
    const env = world({ heldUpgrade });
    const T = await ready(env);
    vi.spyOn(env.front(), 'update');
    chooseCurve.mockReturnValue(NOT_NEEDED);
    return { env, T, calls: env.server.calls.length };
  };
  // hls.js asks for segment `sn` at 480p, as the decider sees it.
  const request = (env, sn) => {
    const frag = { sn, level: 2, start: sn * 4, duration: 4, end: sn * 4 + 4, type: 'main' };
    env.hls.fragLoading(frag);
    const loader = new env.hls.config.fLoader(env.hls.config);
    frag.stats = loader.stats;
    loader.load(
      {
        url: segUrl('480p', sn),
        type: 'media-fragment',
        frag,
        responseType: 'arraybuffer',
        resetIV: false,
      },
      {},
      { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() },
    );
  };
  const releaseLevelWrites = (env) =>
    env.hls.writes.filter((w) => w.kind === 'level' && w.value === -1).length;
  // The buffered end reaches the end of the held run (segment 199 ends at 800 s): the next request releases.
  const nearTheEnd = (env) => {
    env.state.ranges = [[0, 762]];
  };

  it('starts a pass once the bank is off by the curve, and lands the upgraded film', async () => {
    const { env, T, calls } = await windingDown(true);

    await advanceTo(T + seconds(131));

    expect(env.front().update.mock.lastCall[0].need).toBe(0); // 'releasing': the front is asked for nothing
    expect(env.server.calls).toHaveLength(calls + 1);
    expect(env.server.calls[calls].url).toBe(segUrl('480p', 39));
    expect(env.handlers.onHeldUpgradeStarted).toHaveBeenCalledTimes(1);
    await answerSegment(env.server.calls[calls], 777);
    for (const [i, seq] of [40, 41, 42, 43].entries()) {
      await answerSegment(env.server.calls[calls + 1 + i], 1000 + seq, 200);
    }
    expect([40, 41, 42, 43].map((s) => env.store().rungOf(s))).toEqual(Array(4).fill('480p'));
    expect(env.handlers.onHeldUpgraded.mock.calls).toEqual([[4000], [4000], [4000], [4000]]);
    expect(made.fronts).toHaveLength(1); // nothing released: it only winds down
  });

  it('is cancelled by the release before the bank is released, and nothing lands after', async () => {
    const { env, T, calls } = await windingDown(true);
    await advanceTo(T + seconds(131));
    await answerSegment(env.server.calls[calls], 777); // the start cut (segment 39) lands aside
    const inFlight = env.server.calls[calls + 1]; // segment 40, a real swap, now in flight
    expect(inFlight.url).toBe(segUrl('480p', 40));
    const old = env.front();
    expect(old.upgradeActive()).toBe(true);
    const activeAtRelease = [];
    const push = env.hls.writes.push.bind(env.hls.writes);
    vi.spyOn(env.hls.writes, 'push').mockImplementation((w) => {
      if (w.kind === 'level' && w.value === -1) activeAtRelease.push(old.upgradeActive());
      return push(w);
    });
    const replaceHeld = vi.spyOn(env.store(), 'replaceHeld');
    nearTheEnd(env);

    request(env, 190);

    expect(activeAtRelease).toEqual([false]);
    expect(inFlight.aborted).toBe(true);
    expect(old.upgradeActive()).toBe(false);
    expect(made.fronts).toHaveLength(2);
    // The bytes arrive after the release: they must land nowhere. An aborted call has no reader left to end.
    inFlight.respond(new Uint8Array(1040).fill(5));
    await vi.advanceTimersByTimeAsync(200);
    inFlight.end?.();
    await flush();
    await advanceTo(Date.now() + seconds(300));
    expect(replaceHeld).not.toHaveBeenCalled();
    expect(env.handlers.onHeldUpgraded).not.toHaveBeenCalled();
    expect(env.store().rungOf(40)).toBe('240p');
  });

  it('does not delay the release: the same request releases with and without the pass', async () => {
    const released = async (heldUpgrade) => {
      const { env, T } = await windingDown(heldUpgrade);
      await advanceTo(T + seconds(131));
      nearTheEnd(env);
      request(env, 190);
      return {
        fronts: made.fronts.length,
        releases: releaseLevelWrites(env),
        loadedSn: InnerLoader.last.context.frag.sn,
      };
    };

    const without = await released(false);
    engines.splice(0).forEach((e) => e.destroy());
    FakeHls.reset();
    made.fronts.length = 0;
    made.stores.length = 0;
    made.links.length = 0;
    const withPass = await released(true);

    expect(without).toEqual({ fronts: 2, releases: 1, loadedSn: 190 });
    expect(withPass).toEqual(without);
  });
});
