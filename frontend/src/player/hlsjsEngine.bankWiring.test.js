import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { chooseCurve } from './bufferCurve.js';
import { CURVE_EVERY_MS, FILL_MARGIN_S, RECONNECT_MS, startHlsJs } from './hlsjsEngine.js';
import { HEALTHY_MS } from './stepGate.js';
import { parseStep } from './curveStep.js';
import { networkGeneration } from './throughput.js';

// The real bank wired by the engine over a fake hls.js, server and inner loader; the modules are wrapped only to
// capture what the engine builds.
const made = vi.hoisted(() => ({
  fronts: [],
  requests: [],
  stores: [],
  links: [],
  gates: [],
  supplies: [],
  recording: (key, list) => async (original) => {
    const real = await original();
    return {
      ...real,
      [key]: (options) => {
        const built = real[key](options);
        list.push(built);
        return built;
      },
    };
  },
}));
vi.mock('./bankFront.js', made.recording('createBankFront', made.fronts));
vi.mock('./bankRequests.js', made.recording('createBankRequests', made.requests));
vi.mock('./segmentBank.js', made.recording('createSegmentBank', made.stores));
vi.mock('./stepGate.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createStepGate: (options) => {
      const built = real.createStepGate(options);
      for (const name of ['start', 'switched', 'tick', 'arrived']) vi.spyOn(built, name);
      made.gates.push(built);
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
// The link supply estimate: the real one, its `record` watched and the options the engine built it with kept.
vi.mock('./linkSupply.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createLinkSupply: (options) => {
      const built = real.createLinkSupply(options);
      vi.spyOn(built, 'record');
      made.supplies.push({ options, built });
      return built;
    },
  };
});
// The curve itself is tested in bufferCurve.test.js: here its answer is the test's to give (the default needs the
// bank, with no ceiling), and the real one runs only where a test says so.
vi.mock('./bufferCurve.js', async (original) => {
  const real = await original();
  return { ...real, chooseCurve: vi.fn() };
});
const { chooseCurve: realChooseCurve } = await vi.importActual('./bufferCurve.js');

const rung = (id, height, bitrate) => ({ id, height, bitrate, copy: false });
const rungs = [
  rung('240p', 240, 364_000),
  rung('360p', 360, 816_000),
  rung('480p', 480, 1_328_000),
  rung('720p', 720, 3_128_000),
];
const playlistUrl = (id) => `https://film.test/api/s/1/${id}/index.m3u8`;
const segUrl = (id, n) => `https://film.test/api/s/1/${id}/seg-${n}.ts`;
const levelsOf = (ladder = rungs) =>
  ladder.map(({ id, height, bitrate }) => ({ height, bitrate, uri: playlistUrl(id) }));
const playlistText = () =>
  `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n${Array.from(
    { length: 200 },
    (_, i) => `#EXTINF:4.000,\nseg-${i}.ts`,
  ).join('\n')}\n#EXT-X-ENDLIST\n`;

class InnerLoader {
  static loads = [];
  static order = [];
  static get last() {
    return InnerLoader.loads.at(-1);
  }
  constructor() {
    this.stats = {
      aborted: false,
      loaded: 0,
      total: 0,
      loading: { start: 0, first: 0, end: 0 },
    };
  }
  load(context, config, callbacks) {
    InnerLoader.order.push('inner.load');
    this.stats.loading.start = Date.now();
    this.context = context;
    this.callbacks = callbacks;
    InnerLoader.loads.push(this);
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
      const call = { url, aborted: false };
      const waiting = [];
      init.signal.addEventListener('abort', () => {
        call.aborted = true;
        const err = new DOMException('aborted', 'AbortError');
        reject(err);
        waiting.splice(0).forEach((w) => w.rej(err));
      });
      call.status = (status, retryAfter = null) =>
        resolve({
          status,
          headers: { get: (name) => (name === 'Retry-After' ? retryAfter : null) },
        });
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

// The step's reader (curveStep.js, which the replay rig uses too) accepts every step emitted, as JSON text, and keeps its numbers.
const readerAccepts = (env) => {
  const steps = env.handlers.onCurve.mock.calls.map(([step]) => step);
  expect(steps.length).toBeGreaterThan(0);
  for (const step of steps) expect(parseStep(JSON.parse(JSON.stringify(step)))).toEqual(step);
};

const flush = () => vi.advanceTimersByTimeAsync(0);
const answerPlaylist = async (call) => {
  call.respond(new TextEncoder().encode(playlistText()));
  await flush();
  call.end();
  await flush();
};
const answerSegment = async (call, size = 1000, bodyMs = 0) => {
  call.respond(new Uint8Array(size).fill(5));
  await vi.advanceTimersByTimeAsync(bodyMs);
  call.end();
  await flush();
};

const engines = [];
beforeEach(() => {
  FakeHls.reset();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  InnerLoader.loads = [];
  InnerLoader.order = [];
  made.fronts.length = 0;
  made.requests.length = 0;
  made.stores.length = 0;
  made.links.length = 0;
  made.gates.length = 0;
  made.supplies.length = 0;
  chooseCurve.mockReset();
  chooseCurve.mockReturnValue(NEEDED);
});
afterEach(() => {
  engines.splice(0).forEach((engine) => engine.destroy());
  vi.useRealTimers();
});

// The curve's default answer here: the bank is needed, with no ceiling (the front goes to the top banked rung).
const NEEDED = { ceiling: null, needed: true, frontNeed: 600, curve: [] };
const NOT_NEEDED = { ceiling: null, needed: false, frontNeed: 0, curve: [] };
const ARM = { need: 600, timeToStretch: 1500, stretchBegun: false }; // a stretch ahead: armed
const NEAR = { need: 600, timeToStretch: 900, stretchBegun: false }; // 15 minutes

// The stretch list for a one-stretch description `{ need, timeToStretch, stretchBegun }` (null: lapsed).
function feed(env, input) {
  env.engine.bankStretches(
    input === null
      ? null
      : [
          {
            start: Math.max(0, input.timeToStretch),
            end: Math.max(0, input.timeToStretch) + 100,
            need: input.need,
            duration: 100,
            begun: input.stretchBegun,
          },
        ],
  );
}

// A <video> whose playhead and buffered ranges the test sets, over a fake hls.js on level `fetched` (480p).
function world({
  auto = true,
  fetched = 2,
  fetching = true,
  ladder = rungs,
  extraLevels = [],
  fillMarginS,
  now,
  levelRule,
} = {}) {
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
  const names = [
    'onLevel',
    'onThroughput',
    'onReconnecting',
    'onSessionLost',
    'onStopped',
    'onFatal',
  ];
  const handlers = Object.fromEntries(
    [
      ...names,
      'onNetworkError',
      'onLookaheadHeld',
      'onBankRungChange',
      'onBankBypass',
      'onCurve',
    ].map((n) => [n, vi.fn()]),
  );
  // What each input handed the record, described at once as the record does.
  const seen = [];
  handlers.onLookaheadHeld = vi.fn((begun, describe) => seen.push({ begun, stretch: describe() }));
  const server = makeServer();
  const engine = startHlsJs({
    Hls: WiringHls,
    video,
    session: { masterUrl: '/m.m3u8', renditions: ladder },
    auto,
    startSeconds: 0,
    handlers,
    fetch: server.fetch,
    clock: () => Date.now(),
    ...(now ? { now } : {}), // the engine's own default otherwise
    fillMarginS, // undefined: the engine's default
    ...(levelRule ? { levelRule } : {}), // undefined: the engine's default
  });
  engines.push(engine);
  const hls = FakeHls.last;
  const levelAccessor = Object.getOwnPropertyDescriptor(FakeHls.prototype, 'loadLevel');
  Object.defineProperty(hls, 'loadLevel', {
    get: () => levelAccessor.get.call(hls),
    set: (v) => {
      InnerLoader.order.push(`loadLevel:${v}`);
      levelAccessor.set.call(hls, v);
    },
  });
  hls.manifest([...levelsOf(ladder), ...extraLevels], fetched);
  if (fetching) hls.fetchLevel(fetched);
  InnerLoader.order.length = 0;
  return {
    engine,
    seen,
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
    requests: () => made.requests.at(-1),
    levelWrites: () => InnerLoader.order.filter((o) => o.startsWith('loadLevel:')),
  };
}

const fragOf = (sn, level) => ({
  sn,
  level,
  start: sn * 4,
  duration: 4,
  end: sn * 4 + 4,
  type: 'main',
});

function request(env, sn, level = 2) {
  const frag = fragOf(sn, level);
  env.hls.fragLoading(frag);
  const loader = new env.hls.config.fLoader(env.hls.config);
  frag.stats = loader.stats;
  const callbacks = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() };
  const context = {
    url: segUrl(rungs[level].id, sn),
    type: 'media-fragment',
    frag,
    responseType: 'arraybuffer',
    resetIV: false,
  };
  loader.load(context, {}, callbacks);
  return { frag, loader, callbacks };
}

function land(env, { frag }) {
  env.hls.emit(FakeHls.Events.FRAG_LOADED, {
    frag,
    part: null,
    payload: new ArrayBuffer(0),
    networkDetails: null,
  });
  env.state.ranges = [[0, frag.end]];
  env.hls.fragBuffered(frag);
}

function loadThroughInner(env, count, level = 2) {
  for (let sn = 0; sn < count; sn += 1) {
    const handled = request(env, sn, level);
    InnerLoader.last.succeed();
    land(env, handled);
  }
}

async function answerPlaylists(env, count = 3) {
  for (let i = 0; i < count; i += 1) {
    await answerPlaylist(env.server.calls.at(-1));
    await flush();
  }
}

async function armed(env, { held = 10, input = ARM, time = 5, level = 2 } = {}) {
  chooseCurve.mockReturnValue(NOT_NEEDED); // armed, and the curve says the bank is not needed yet
  feed(env, input);
  await flush();
  await answerPlaylists(env);
  loadThroughInner(env, held, level);
  env.setTime(time);
}

// The curve's next step (CURVE_EVERY_MS on) says the bank is needed.
const needBank = async (answer = NEEDED) => {
  chooseCurve.mockReturnValue(answer);
  await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
};

async function turnedOn(env, { answer = NEEDED, ...options } = {}) {
  await armed(env, options);
  feed(env, NEAR);
  await needBank(answer);
  await flush();
}

const hold = (env, seq, size = 10, timings = { start: 0, first: 1, end: 2 }) =>
  env.store().putSegment({
    seq,
    rung: '480p',
    start: seq * 4,
    end: seq * 4 + 4,
    bytes: new ArrayBuffer(size),
    timings,
  });

const segmentCalls = (env) => env.server.calls.slice(3).map((c) => c.url);

describe('the bank is never armed', () => {
  it('leaves hls.js and the network alone with no stretch ahead: none, an empty list, or none again', async () => {
    const env = world();
    feed(env, null);
    env.engine.bankStretches([]);
    feed(env, null);
    env.setTime(5);
    const handled = request(env, 0);
    InnerLoader.last.succeed();
    land(env, handled);
    await flush();
    expect(env.server.calls).toHaveLength(0);
    expect(InnerLoader.loads).toHaveLength(1);
    expect(env.levelWrites()).toEqual([]); // no manual level
    expect(handled.frag.stats.bankAnswered).toBeUndefined();
    expect(env.handlers.onThroughput).toHaveBeenCalledTimes(1); // today's sample, untouched
    new env.hls.config.pLoader(env.hls.config).load(
      { type: 'level', level: 2, url: playlistUrl('480p') },
      {},
      { onSuccess: vi.fn() },
    );
    expect(InnerLoader.loads).toHaveLength(2);
    expect(made.fronts).toHaveLength(0);
  });

  it('does nothing with the rung pinned, whatever the look-ahead says', async () => {
    const env = world({ auto: false });
    feed(env, NEAR);
    env.setTime(5);
    await flush();
    expect(env.server.calls).toHaveLength(0);
    expect(made.fronts).toHaveLength(0);
    expect(made.stores).toHaveLength(0);
    expect(env.hls.config.pLoader).toBeUndefined(); // today's loaders alone
  });
});

describe('arming', () => {
  it('fetches the playlist of every rung up to 480p, one at a time, with a stretch ahead, however far', async () => {
    const env = world();
    feed(env, ARM);
    await flush();
    expect(env.server.calls.map((c) => c.url)).toEqual([playlistUrl('240p')]);
    await answerPlaylists(env);
    expect(env.server.calls.map((c) => c.url)).toEqual(
      ['240p', '360p', '480p'].map(playlistUrl), // none for 720p
    );
  });

  it('keeps copies of what hls.js loads, and drops them when the look-ahead lapses before the bank is on', async () => {
    const env = world();
    await armed(env);
    expect(env.store().hasSegment(9)).toBe(true);
    env.engine.bankStretches([]); // no stretch left closes it
    expect(env.front().isPaused()).toBe(false);
    feed(env, NEAR); // armed again, with the playlists kept: nothing to fetch, nothing covered
    await flush();
    expect(env.server.calls).toHaveLength(3);
    expect(made.fronts).toHaveLength(2);
    expect(env.levelWrites()).toEqual([]);
  });

  it('works the curve out at once from the first list, whatever the clock reads', async () => {
    vi.setSystemTime(0); // the clock has run for less than a step
    const env = world();
    feed(env, ARM); // armed
    await flush();
    expect(chooseCurve).not.toHaveBeenCalled();
    feed(env, ARM);
    expect(chooseCurve).toHaveBeenCalledTimes(1);
  });

  it('still hands hls.js a fragment that finishes after the bank has closed', async () => {
    const env = world();
    await armed(env);
    const loading = request(env, 10);
    env.engine.bankStretches([]); // no stretch left closes the episode while the fragment loads
    InnerLoader.last.succeed();
    expect(loading.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(env.store().hasSegment(10)).toBe(false);
  });
});

describe('turning on', () => {
  it('does not turn on under the gear without its need (G4b: R at r*; no usable estimate, none): armed, with every other condition met', async () => {
    const env = world({ levelRule: 'gear' });
    await turnedOn(env);

    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('armed');
    expect(segmentCalls(env)).toEqual([]);
    expect(env.levelWrites()).toEqual([]); // the bank's manual level (`loadLevel:2` in the test below) is never written
    expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
  });

  it('turns on with every condition met: the front fetches the first film not held at hls.js’s rung', async () => {
    const env = world();
    await turnedOn(env);
    expect(segmentCalls(env)).toEqual([segUrl('480p', 10)]);
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
  });

  it('starts the front at the curve’s rung: the ceiling, whatever rung hls.js is on', async () => {
    const low = world({ fetched: 0 });
    await turnedOn(low, { answer: { ...NEEDED, ceiling: '360p' } });
    expect(segmentCalls(low)).toEqual([segUrl('360p', 10)]);
  });

  it('clamps the ceiling to the banked rungs: 720p is 480p, and no ceiling is the top banked rung', async () => {
    const above = world();
    await turnedOn(above, { answer: { ...NEEDED, ceiling: '720p' } });
    expect(segmentCalls(above)).toEqual([segUrl('480p', 10)]);
  });

  it('starts at 480p with no ceiling when hls.js is above it', async () => {
    const env = world();
    await armed(env);
    env.hls.fetchLevel(3); // above the bank's rungs
    feed(env, NEAR);
    await needBank();
    await flush();
    expect(segmentCalls(env)).toEqual([segUrl('480p', 10)]);
  });

  it('starts at the lowest banked rung for a ceiling that is not on the ladder', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, ceiling: 'nope' } });
    expect(env.front().chosenRung()).toBe('240p');
  });

  it('keeps nothing of a fragment above 480p, so the bank never covers it', async () => {
    const env = world({ fetched: 3 });
    await armed(env, { held: 0 });
    loadThroughInner(env, 10, 3);
    feed(env, NEAR);
    await flush();
    expect(env.store().hasSegment(3)).toBe(false);
  });

  it('does not turn on before the bank covers the buffer', async () => {
    const env = world();
    const before = request(env, 0); // loaded before arming: never copied
    InnerLoader.last.succeed();
    land(env, before);
    feed(env, ARM);
    await flush();
    await answerPlaylists(env);
    env.setTime(5);
    feed(env, NEAR);
    await flush();
    expect(env.levelWrites()).toEqual([]);
    expect(env.server.calls).toHaveLength(3);
  });

  it('does not turn on while a playlist is missing', async () => {
    const env = world();
    feed(env, ARM);
    await flush();
    await answerPlaylists(env, 2); // the 480p playlist is asked for and not answered
    loadThroughInner(env, 10);
    env.setTime(5);
    feed(env, NEAR);
    await flush();
    expect(env.levelWrites()).toEqual([]);
    expect(env.server.calls).toHaveLength(3);
  });

  it('does not turn on while a fragment loads through the inner loader, and does once it lands', async () => {
    const env = world();
    await armed(env, { held: 9 });
    const loading = request(env, 9);
    feed(env, NEAR);
    await needBank();
    env.setTime(6);
    expect(env.levelWrites()).toEqual([]);
    InnerLoader.last.succeed();
    env.hls.emit(FakeHls.Events.FRAG_LOADED, { frag: loading.frag });
    expect(env.levelWrites()).toEqual([]); // loaded, not yet appended
    env.state.ranges = [[0, 40]];
    env.hls.fragBuffered(loading.frag);
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
    await flush();
    expect(segmentCalls(env)).toEqual([segUrl('480p', 10)]);
  });

  it('does not turn on while a fragment loads, and does once it has failed', async () => {
    const env = world();
    await armed(env, { held: 9 });
    const loading = request(env, 9);
    feed(env, NEAR);
    await needBank();
    expect(env.levelWrites()).toEqual([]);
    env.hls.error({
      fatal: false,
      type: 'networkError',
      details: 'fragLoadError',
      frag: loading.frag,
      response: { code: 500 },
    });
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
  });

  it('does not turn on while the curve says it is not needed, and does once it does', async () => {
    const env = world();
    await armed(env);
    feed(env, NEAR);
    await needBank(NOT_NEEDED);
    await needBank(NOT_NEEDED);
    expect(env.levelWrites()).toEqual([]);
    await needBank();
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
  });

  it('is armed only, never on, before the first usable link window; a usable one turns it on', async () => {
    const env = world();
    await armed(env);
    feed(env, NEAR);
    await needBank(null); // the link window is not usable: no answer yet
    await needBank(null);
    expect(env.levelWrites()).toEqual([]);
    expect(made.fronts).toHaveLength(1);
    await needBank();
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
  });

  it('works the curve out from the stretches, the film ahead, the link at the fetched rung and the lead', async () => {
    const env = world({ fetched: 3 });
    await armed(env, { held: 0 });
    loadThroughInner(env, 10, 3); // 720p: the bank keeps nothing of it
    env.setTime(5);
    feed(env, NEAR);
    await needBank(NOT_NEEDED);
    const call = chooseCurve.mock.calls.at(-1)[0];
    expect(call.stretches).toEqual([
      { start: 900, end: 1000, need: 600, duration: 100, begun: false },
    ]);
    expect(call.filmAhead).toBe(35); // hls.js's buffer: [0, 40] from the playhead at 5
    expect(call.bankOn).toBe(false);
    expect(call.leadS).toBe(65); // to the buffer's end (40) less the playhead, plus 30 s: none of it is held
    expect(call.rungs.map((r) => [r.id, r.rate, r.bankS === null])).toEqual([
      ['240p', 364, false],
      ['360p', 816, false],
      ['480p', 1328, false],
      ['720p', 3128, true],
    ]);
    expect(call.rungs.map((r) => Math.round(r.depthS))).toEqual([480, 480, 480, 256]);
    expect(call.rungs[2].bankS).toBeCloseTo((600 * 1024 * 1024 * 8) / 1_328_000, 5);
    expect(call.link).toBeNull(); // the real window holds 2 s of fetching: not usable
  });

  it('hands the curve the link window’s measure at the rung hls.js fetches, once it is usable', async () => {
    const env = world({ fetched: 1 });
    await armed(env);
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '360p', rate: 816, film: 4, w: 0.5, d: 1 });
    }
    feed(env, NEAR);
    await needBank(NOT_NEEDED);
    const { link } = chooseCurve.mock.calls.at(-1)[0];
    expect(link).not.toBeNull();
    expect(link).toEqual(made.links[0].measure('360p', 816));
    expect(link.rate).toBe(816);
  });

  it('with the bank on, hands the curve bankOn and the held run as the film ahead when it is longer than the buffer', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, frontNeed: 38 } });
    for (let seq = 10; seq <= 33; seq += 1) hold(env, seq); // held to 136 s, the buffer ends at 40
    await needBank();
    const call = chooseCurve.mock.calls.at(-1)[0];
    expect(call.bankOn).toBe(true);
    expect(call.filmAhead).toBe(131); // 136 less the playhead at 5, not the buffer's 35
  });
});

describe('answering hls.js', () => {
  it('answers held film from the bank with no request to the inner loader or the server', async () => {
    const env = world();
    await turnedOn(env);
    const loads = InnerLoader.loads.length;
    const calls = env.server.calls.length;
    const asked = request(env, 3);
    await flush();
    expect(asked.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(asked.frag.stats.bankAnswered).toBe(true);
    expect(InnerLoader.loads).toHaveLength(loads);
    expect(env.server.calls).toHaveLength(calls);
    const playlist = { onSuccess: vi.fn() };
    new env.hls.config.pLoader(env.hls.config).load(
      { type: 'level', level: 2, url: playlistUrl('480p') },
      {},
      playlist,
    );
    await flush();
    expect(playlist.onSuccess.mock.calls[0][0].data).toBe(playlistText());
  });

  it('puts hls.js on the held rung and fails a fragment held at another rung as bank-rung', async () => {
    const env = world();
    await armed(env, { held: 0 });
    loadThroughInner(env, 10, 1); // held at 360p
    feed(env, NEAR);
    await needBank();
    await flush();
    InnerLoader.order.length = 0;
    const asked = request(env, 3, 2); // asked at 480p
    await flush();
    expect(InnerLoader.order).toEqual(['loadLevel:1']);
    expect(asked.callbacks.onError.mock.calls[0][0]).toEqual({ code: 503, text: 'bank-rung' });
  });

  it('takes no sample from a fragment the bank answered, and reports the front’s fetches instead', async () => {
    const env = world();
    await turnedOn(env);
    expect(env.handlers.onThroughput).toHaveBeenCalledTimes(10); // the ten inner loads
    env.handlers.onThroughput.mockClear();
    const asked = request(env, 3);
    await flush();
    env.hls.emit(FakeHls.Events.FRAG_LOADED, { frag: asked.frag });
    expect(env.handlers.onThroughput).not.toHaveBeenCalled();
    const front = env.server.calls.at(-1);
    await answerSegment(front, 40_000, 1000);
    expect(env.handlers.onThroughput).toHaveBeenCalledWith(expect.any(Number));
  });
});

describe('the front’s answers from the server', () => {
  it.each([
    [410, 'onStopped', 'onSessionLost'],
    [404, 'onSessionLost', 'onStopped'],
  ])('reaches the handler for a %i, once', async (code, handler, other) => {
    const env = world();
    await turnedOn(env);
    env.server.calls.at(-1).status(code);
    await flush();
    env.hls.error({ type: 'networkError', details: 'fragLoadError', response: { code } });
    expect(env.handlers[handler]).toHaveBeenCalledTimes(1);
    expect(env.handlers[other]).not.toHaveBeenCalled();
  });
});

describe('pausing', () => {
  // These test the pause, not the fill: no fill margin, so the front still goes idle at a small need.
  const fatal = (env) =>
    env.hls.error({ fatal: true, type: 'networkError', details: 'fragLoadError' });
  async function idleFront(env) {
    await armed(env);
    feed(env, { ...NEAR, need: 38 });
    await needBank({ ...NEEDED, frontNeed: 38 });
    await flush();
    await answerSegment(env.server.calls.at(-1));
    expect(segmentCalls(env)).toHaveLength(1); // at F: nothing more
  }
  const wantMore = async (env) => {
    env.setTime(15); // the film plays on: 29 s ahead, below the need of 38
    await flush();
  };

  it('pauses on a fatal network error and resumes with exactly one request RECONNECT_MS after the first', async () => {
    const env = world({ fillMarginS: 0 });
    await idleFront(env);
    fatal(env);
    expect(env.front().isPaused()).toBe(true);
    await wantMore(env);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2);
    fatal(env); // a second one while paused keeps the first clock
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2 - 1);
    expect(segmentCalls(env)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(segmentCalls(env)).toHaveLength(2);
    expect(env.front().isPaused()).toBe(false);
  });

  it('resumes at once on a successful server answer to a request elsewhere, not on held film', async () => {
    const env = world({ fillMarginS: 0 });
    await idleFront(env);
    fatal(env);
    await wantMore(env);
    const held = request(env, 3);
    await flush();
    env.hls.emit(FakeHls.Events.FRAG_LOADED, { frag: held.frag });
    expect(env.front().isPaused()).toBe(true);
    expect(segmentCalls(env)).toHaveLength(1);
    env.hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag: { sn: 'initSegment', stats: { loaded: 10, loading: { start: 0, first: 1, end: 2 } } },
    });
    await flush();
    expect(env.front().isPaused()).toBe(false);
    expect(segmentCalls(env)).toHaveLength(2);
  });

  it('leaves the front running on a media error', async () => {
    const env = world({ fillMarginS: 0 });
    await turnedOn(env);
    vi.spyOn(env.front(), 'stop');
    vi.spyOn(env.front(), 'pause');
    env.hls.error({ fatal: true, type: 'mediaError', details: 'bufferAppendError' });
    expect(env.front().stop).not.toHaveBeenCalled();
    expect(env.front().pause).not.toHaveBeenCalled();
    expect(env.server.calls.at(-1).aborted).toBe(false);
  });
});

describe('the front’s rung', () => {
  it('falls at the next fetch to a lower ceiling, and is told to the record once', async () => {
    const env = world();
    await turnedOn(env);
    vi.spyOn(env.requests(), 'setRung');
    await needBank({ ...NEEDED, ceiling: '360p' });
    expect(env.requests().setRung).toHaveBeenCalledWith('360p');
    expect(env.handlers.onBankRungChange).toHaveBeenCalledTimes(1);
    expect(env.front().chosenRung()).toBe('360p');
    await needBank({ ...NEEDED, ceiling: '360p' }); // the same again: no change
    expect(env.handlers.onBankRungChange).toHaveBeenCalledTimes(1);
  });

  it('changes with no handler for it', async () => {
    const env = world();
    await turnedOn(env);
    delete env.handlers.onBankRungChange;
    await needBank({ ...NEEDED, ceiling: '360p' });
    expect(env.front().chosenRung()).toBe('360p');
  });

  it('rises at most once a minute, from the turn-on', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, ceiling: '240p' } }); // starts at 240p: a rise is allowed in a minute
    expect(env.front().chosenRung()).toBe('240p');
    for (let i = 0; i < 11; i += 1) await needBank({ ...NEEDED, ceiling: '480p' }); // 55 s since the turn-on
    expect(env.front().chosenRung()).toBe('240p');
    await needBank({ ...NEEDED, ceiling: '480p' }); // 60 s
    expect(env.front().chosenRung()).toBe('480p');
    expect(env.handlers.onBankRungChange).toHaveBeenCalledTimes(1);
  });

  it('a fall in between does not restart the minute, and a rise right after one waits for it', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, ceiling: '480p' } });
    await needBank({ ...NEEDED, ceiling: '240p' }); // a fall: at once
    expect(env.front().chosenRung()).toBe('240p');
    await needBank({ ...NEEDED, ceiling: '360p' }); // 10 s after the turn-on: a rise waits
    expect(env.front().chosenRung()).toBe('240p');
    for (let i = 0; i < 10; i += 1) await needBank({ ...NEEDED, ceiling: '360p' });
    expect(env.front().chosenRung()).toBe('360p'); // a minute after the turn-on
  });

  it('keeps no rung of its own while only armed', async () => {
    const env = world();
    await armed(env);
    feed(env, NEAR);
    await needBank({ ...NOT_NEEDED, ceiling: '360p' });
    expect(env.handlers.onBankRungChange).not.toHaveBeenCalled();
  });
});

describe('turning off', () => {
  it('finishes the front, still answers held film, and releases on the first request beyond it', async () => {
    const env = world();
    await turnedOn(env);
    const front = env.front();
    vi.spyOn(front, 'finish');
    vi.spyOn(front, 'stop');
    const calls = env.server.calls.length;
    feed(env, null);
    expect(front.finish).toHaveBeenCalledTimes(1);
    expect(front.stop).not.toHaveBeenCalled();
    expect(env.server.calls.at(-1).aborted).toBe(false); // the fetch in flight is not cut
    const held = request(env, 3); // held film is still answered, with no release
    await flush();
    expect(held.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
    InnerLoader.order.length = 0;
    const loads = InnerLoader.loads.length;
    const beyond = request(env, 30);
    expect(InnerLoader.loads).toHaveLength(loads + 1);
    expect(InnerLoader.order).toContain('loadLevel:-1');
    expect(InnerLoader.order.indexOf('loadLevel:-1')).toBeLessThan(
      InnerLoader.order.indexOf('inner.load'),
    ); // the release is written before the inner loader's load
    expect(env.server.calls).toHaveLength(calls); // none by the front
    expect(beyond.callbacks.onSuccess).not.toHaveBeenCalled();
    expect(env.store().heldBytes()).toBe(0); // cleared
  });

  it('stays on with a stretch list, and the lapse (null) turns it off through the turning-off state as ever', async () => {
    const env = world();
    await turnedOn(env);
    vi.spyOn(env.front(), 'finish');
    feed(env, { need: 600, timeToStretch: 0, stretchBegun: true });
    expect(env.front().finish).not.toHaveBeenCalled();
    feed(env, null);
    expect(env.front().finish).toHaveBeenCalledTimes(1);
    expect(env.requests().armed()).toBe(false); // turning off: nothing is copied
    await needBank(NOT_NEEDED);
    expect(env.front().finish).toHaveBeenCalledTimes(1);
  });

  it('takes the curve’s ceiling off when the look-ahead lapses, and works no curve while turning off', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, ceiling: '360p' } });
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    expect(env.handlers.onCurve.mock.lastCall[0].ceiling).toBe(1);
    feed(env, null); // turning off
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    expect(env.handlers.onCurve.mock.lastCall[0]).toMatchObject({
      bankState: 'turningOff',
      ceiling: null,
    });
    chooseCurve.mockClear();
    feed(env, NEAR); // a list again, while the held film plays out: the curve is not asked
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);
    expect(chooseCurve).not.toHaveBeenCalled();
  });

  it('releases on the first request when a seek back goes to before held film', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 });
    feed(env, null);
    env.seekTo(10);
    expect(env.levelWrites()).toEqual(['loadLevel:2', 'loadLevel:2']); // the seek held the level; no release yet
    const loads = InnerLoader.loads.length;
    const calls = env.server.calls.length;
    request(env, 2);
    expect(InnerLoader.loads).toHaveLength(loads + 1);
    expect(InnerLoader.order.at(-2)).toBe('loadLevel:-1');
    expect(env.server.calls).toHaveLength(calls);
  });

  it('answers a seek inside held film from the bank, with no release and no server request', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 });
    feed(env, null);
    const loads = InnerLoader.loads.length;
    const calls = env.server.calls.length;
    env.seekTo(40);
    const inside = request(env, 11);
    await flush();
    expect(inside.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(InnerLoader.loads).toHaveLength(loads);
    expect(env.server.calls).toHaveLength(calls);
    expect(InnerLoader.order).not.toContain('loadLevel:-1');
  });
});

describe('seeks', () => {
  it('starts no fetch for a seek inside the copies while only armed', async () => {
    const env = world();
    await armed(env); // copies of 0 to 9, the front armed and not started
    vi.spyOn(env.front(), 'start');
    const calls = env.server.calls.length;
    env.seekTo(8);
    await flush();
    expect(env.front().start).not.toHaveBeenCalled();
    expect(env.server.calls).toHaveLength(calls);
  });

  it('releases at once on a seek forward beyond what is held, clears, and arms again with a stretch near', async () => {
    const env = world();
    await turnedOn(env);
    const first = env.front();
    vi.spyOn(first, 'finish');
    vi.spyOn(env.requests(), 'endGap');
    const endGap = env.requests().endGap;
    env.seekTo(500);
    expect(endGap).toHaveBeenCalledTimes(1);
    expect(first.finish).toHaveBeenCalledTimes(1);
    expect(InnerLoader.order).toContain('loadLevel:-1');
    expect(env.store().heldBytes()).toBe(0);
    expect(made.fronts).toHaveLength(2); // armed again for the stretch still near
    expect(env.server.calls).toHaveLength(4); // no new request: the playlists are held
  });

  it('clears the copies on a seek beyond them while only armed, and ignores a seek with no episode', async () => {
    const env = world();
    env.seekTo(500); // no episode yet
    env.setTime(5);
    await armed(env);
    expect(env.store().hasSegment(9)).toBe(true);
    env.seekTo(500);
    expect(env.store().heldBytes()).toBe(0);
    expect(made.fronts).toHaveLength(1); // still armed, not armed again
  });
});

describe('a request hls.js waits on the front’s fetch for', () => {
  const unhurt = (env, waiter) => {
    expect(waiter.callbacks.onTimeout).not.toHaveBeenCalled();
    expect(env.handlers.onNetworkError).not.toHaveBeenCalled();
    expect(env.hls.levels.map((l) => l.fragmentError)).toEqual([0, 0, 0, 0]);
    expect(InnerLoader.loads).toHaveLength(10); // no second request through the inner loader
  };

  it('is answered, not cut, when the bank turns off, and the front is finished after it', async () => {
    const env = world();
    await turnedOn(env);
    const waiter = request(env, 10);
    await flush();
    feed(env, null);
    await flush();
    expect(env.front().isFinished()).toBe(false);
    expect(env.server.calls.at(-1).aborted).toBe(false);
    await answerSegment(env.server.calls.at(-1), 700);
    expect(waiter.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    land(env, waiter);
    expect(env.front().isFinished()).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(segmentCalls(env)).toEqual([segUrl('480p', 10)]); // one request, and nothing new
    unhurt(env, waiter);
  });

  it('ends without a timeout when hls.js abandons it on a seek past held film', async () => {
    const env = world();
    await turnedOn(env);
    const waiter = request(env, 10);
    await flush();
    env.seekTo(500);
    waiter.loader.abort(); // hls.js aborts the fragment it is loading right after, in the same event
    await vi.advanceTimersByTimeAsync(10);
    expect(waiter.callbacks.onAbort).toHaveBeenCalledTimes(1);
    expect(env.server.calls.at(-1).aborted).toBe(false); // the front's fetch is finished, not cut
    await answerSegment(env.server.calls.at(-1));
    expect(waiter.callbacks.onSuccess).not.toHaveBeenCalled();
    expect(segmentCalls(env)).toEqual([segUrl('480p', 10)]);
    unhurt(env, waiter);
  });

  it('ends without a timeout when the engine is destroyed and hls.js destroys the loader', async () => {
    const env = world();
    await turnedOn(env);
    const waiter = request(env, 10);
    await flush();
    env.hls.destroy.mockImplementation(() => waiter.loader.destroy()); // hls.destroy() destroys its loaders
    env.engine.destroy();
    await vi.advanceTimersByTimeAsync(10);
    expect(env.server.calls.at(-1).aborted).toBe(true);
    expect(segmentCalls(env)).toEqual([segUrl('480p', 10)]);
    unhurt(env, waiter);
  });
});

describe('a request the front answers with an error at once', () => {
  it('is not waited on: a seek inside held film settles with nothing pending', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 });
    env.server.calls.at(-1).status(503, '5'); // the front's fetch of the first film not held: a Retry-After wait
    await flush();
    const asked = request(env, 20); // hls.js asks for it and hears that 503 at once
    expect(asked.callbacks.onError).toHaveBeenCalledTimes(1);
    vi.spyOn(env.requests(), 'endGap');
    env.seekTo(50); // inside held film
    expect(env.requests().endGap).toHaveBeenCalledTimes(1); // settled now, not left to the tick
  });
});

describe('a seek inside held film while hls.js waits on the bank', () => {
  it('lets the waiting request be answered, then moves the front past the held run', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 });
    const gap = request(env, 3); // a gap: its fetch at the front, which hls.js waits on
    await flush();
    const gapCall = env.server.calls.at(-1);
    vi.spyOn(env.requests(), 'endGap');
    env.seekTo(50); // forward, inside held film
    await flush();
    expect(gapCall.aborted).toBe(false); // the fetch hls.js waits on is not cut
    expect(env.requests().endGap).not.toHaveBeenCalled();
    await answerSegment(gapCall);
    expect(gap.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    const before = env.server.calls.length;
    await vi.advanceTimersByTimeAsync(1000); // the engine's tick settles the seek
    expect(env.requests().endGap).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000); // settled once: the later ticks leave it be
    expect(env.requests().endGap).toHaveBeenCalledTimes(1);
    expect(env.front().position().seq).toBeGreaterThanOrEqual(20);
    expect(env.server.calls.slice(before).map((c) => c.url)).toEqual([segUrl('480p', 20)]);
  });

  it('applies a lower ceiling before the settled seek restarts the front, so the first fetch is at the new rung', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 });
    const gap = request(env, 3);
    await flush();
    const gapCall = env.server.calls.at(-1);
    env.seekTo(50); // inside held film while hls.js waits: pending
    await needBank(); // a step runs, the seek stays pending
    chooseCurve.mockReturnValue({ ...NEEDED, ceiling: '240p' });
    await vi.advanceTimersByTimeAsync(4000); // no step yet
    await answerSegment(gapCall);
    expect(gap.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    const before = env.server.calls.length;
    await vi.advanceTimersByTimeAsync(1000); // the step that settles the seek lowers the ceiling
    expect(env.server.calls.slice(before).map((c) => c.url)).toEqual([segUrl('240p', 20)]);
  });

  it('leaves the front where it is when it already stands past the held run', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 }); // 7 to 19 held, the front at 20
    vi.spyOn(env.front(), 'start');
    vi.spyOn(env.requests(), 'endGap');
    env.seekTo(50); // inside held film, nothing waiting: settled at once
    expect(env.requests().endGap).toHaveBeenCalledTimes(1);
    expect(env.front().start).not.toHaveBeenCalled();
  });

  it('leaves the front where it is for a seek to film the bank does not hold', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 }); // 7 to 19 held (28 s on)
    vi.spyOn(env.front(), 'start');
    env.seekTo(10); // before the held run: no held film holds the playhead
    expect(env.front().start).not.toHaveBeenCalled();
  });

  it('settles nothing when no seek was made: the tick leaves the front alone', async () => {
    const env = world();
    await turnedOn(env);
    vi.spyOn(env.requests(), 'endGap');
    await vi.advanceTimersByTimeAsync(3000);
    expect(env.requests().endGap).not.toHaveBeenCalled();
  });

  it.each([
    ['abandoned', (gap) => gap.loader.abort(), 'onAbort'], // hls.js abandons it on the seek
    ['timed out', () => vi.advanceTimersByTimeAsync(10_000), 'onTimeout'], // hls.js's first-byte limit
    [
      'failed by the server',
      async (_gap, env) => {
        env.server.calls.at(-1).status(503);
        await flush();
      },
      'onError',
    ],
  ])('settles at once when the waiting request is %s', async (_how, end, told) => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 });
    const gap = request(env, 3);
    await flush();
    env.seekTo(50);
    await end(gap, env);
    expect(gap.callbacks[told]).toHaveBeenCalledTimes(1); // hls.js is told, once
    await vi.advanceTimersByTimeAsync(1000);
    expect(env.front().position().seq).toBeGreaterThanOrEqual(20);
  });
});

describe('the front never fetches film the store holds', () => {
  const asked = (env) => segmentCalls(env).map((url) => Number(/seg-(\d+)\.ts/.exec(url)[1]));

  it('does not walk through held film after a gap is filled and the playhead seeks inside it', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 }); // 7 to 19 held, the front at 20
    for (const sn of [3, 2]) {
      const gap = request(env, sn); // the gap behind held film, filled through the front
      await flush();
      await answerSegment(env.server.calls.at(-1));
      expect(gap.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    }
    const answered = new Set(env.server.calls);
    env.seekTo(10); // inside the film just filled: the front goes on from 4, through the gap, then must skip 7 to 19
    for (let i = 0; i < 12; i += 1) {
      await vi.advanceTimersByTimeAsync(1000);
      const call = env.server.calls.at(-1);
      if (answered.has(call)) break;
      answered.add(call);
      await answerSegment(call);
    }
    expect(asked(env)).toContain(6);
    for (const seq of asked(env)) expect(seq >= 7 && seq <= 19).toBe(false);
  });

  it('turns on past armed copies that lie beyond a gap', async () => {
    const env = world();
    await armed(env, { held: 10 });
    for (let seq = 12; seq < 15; seq += 1) hold(env, seq);
    feed(env, NEAR);
    await needBank();
    await flush();
    await answerSegment(env.server.calls.at(-1)); // 10
    await answerSegment(env.server.calls.at(-1)); // 11
    expect(asked(env)).toEqual([10, 11, 15]); // 12 to 14 are held
  });
});

describe('the link supply fed by the bank front (gearing G1b)', () => {
  const supplyOf = () => made.supplies.at(-1);

  it("hears the front's attempt, stamped with the network generation it began on", async () => {
    window.dispatchEvent(new Event('offline')); // a generation that is not the default 0
    const env = world();
    await turnedOn(env);
    expect(networkGeneration()).toBeGreaterThan(0);
    const before = supplyOf().built.record.mock.calls.length;
    await answerSegment(env.server.calls.at(-1), 2000, 300);
    const reports = supplyOf()
      .built.record.mock.calls.slice(before)
      .map((c) => c[0]);
    expect(reports[0]).toMatchObject({
      cause: 'completed',
      bytes: 2000,
      generation: networkGeneration(),
    });
  });

  it("reads the current front's fetch in flight", async () => {
    const env = world();
    await turnedOn(env);
    expect(env.front().inFlight()).toHaveLength(1);
    expect(supplyOf().options.inFlight()).toEqual(expect.arrayContaining(env.front().inFlight()));
  });

  it('reads the fetch of a front still finishing after its episode closed', async () => {
    const env = world();
    await turnedOn(env);
    const old = env.front();
    request(env, 10);
    await flush();
    env.seekTo(500); // released: the old front finishes the fetch in flight
    expect(old.inFlight()).toHaveLength(1);
    expect(supplyOf().options.inFlight()).toEqual(expect.arrayContaining(old.inFlight()));
    await answerSegment(env.server.calls.at(-1), 700, 40);
    expect(supplyOf().options.inFlight()).toEqual([]);
  });
});

describe('a closed episode’s finishing front', () => {
  it('answers its waiter but writes nothing into the store cleared by the release', async () => {
    const env = world();
    await turnedOn(env);
    const waiter = request(env, 10);
    await flush();
    env.seekTo(500); // beyond held film: released and cleared while the fetch of 10 is in flight
    await answerSegment(env.server.calls.at(-1), 700, 40);
    const [response, stats] = waiter.callbacks.onSuccess.mock.calls[0];
    expect(response.data.byteLength).toBe(700);
    expect(stats.loading.end - stats.loading.first).toBe(40); // the fetch's own timings, as the bank answers them
    expect(env.store().hasSegment(10)).toBe(false);
    expect(env.store().heldBytes()).toBe(0);
  });

  describe('a rung-boundary copy', () => {
    // The front has fetched 10 at 480p and 11 at 360p: the copy of 10 at 360p is due, and is fetched.
    const boundaryDue = async (env) => {
      await turnedOn(env);
      env.requests().setRung('360p');
      await answerSegment(env.server.calls.at(-1)); // 10 at 480p
      await answerSegment(env.server.calls.at(-1)); // 11 at 360p
      expect(env.front().boundaryFetching()).toEqual({ seq: 10, rung: '360p' });
    };

    it('is kept in the store while its episode runs', async () => {
      const env = world();
      await boundaryDue(env);
      await answerSegment(env.server.calls.at(-1), 300);
      expect(env.store().getBoundary(10, '360p').bytes.byteLength).toBe(300);
    });

    it('is not written into the store once its episode has closed, though the film is held there again', async () => {
      const env = world();
      await boundaryDue(env);
      const copy = env.server.calls.at(-1);
      env.seekTo(60); // beyond held film (to 48 s): the episode closes, the copy goes on; a new one arms
      const reloaded = request(env, 10); // hls.js loads 10 again: the new episode keeps a copy at 480p
      InnerLoader.last.succeed();
      land(env, reloaded);
      expect(env.store().hasSegment(10)).toBe(true);
      await answerSegment(copy, 300);
      expect(env.store().getBoundary(10, '360p')).toBeNull();
    });
  });

  it('is stopped by a destroy: no request, no timer left', async () => {
    const env = world();
    await turnedOn(env);
    env.seekTo(500);
    const inFlight = env.server.calls.at(-1);
    env.engine.destroy();
    expect(inFlight.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0); // its first-byte limit, retry and pause timers are gone
    const calls = env.server.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(env.server.calls).toHaveLength(calls);
  });
});

describe('the tick’s life', () => {
  it('arms with a stretch however far ahead, with no window', async () => {
    const env = world();
    env.engine.bankStretches([
      { start: 40_000, end: 40_100, need: 600, duration: 100, begun: false },
    ]);
    await flush();
    expect(env.server.calls).toHaveLength(1);
  });

  it('runs one tick per episode: closing clears it, and two episodes in a row never run two', async () => {
    const env = world();
    const base = vi.getTimerCount();
    for (let episode = 0; episode < 2; episode += 1) {
      feed(env, ARM);
      await flush();
      if (episode === 0) await answerPlaylists(env);
      expect(vi.getTimerCount()).toBe(base + 1);
      feed(env, null); // the look-ahead lapses: the armed episode closes
      expect(vi.getTimerCount()).toBe(base);
    }
  });
});

describe('the fill margin (bank-fill-margin-plan.md)', () => {
  // The front's last update, exactly. The held film at the turn-on is segments 0–9: 40 s, the playhead at 5 s.
  const AHEAD = 35;
  const GAP_AHEAD = 20; // held to 80 s, the playhead at 60 s
  const lastUpdate = (env) => env.front().update.mock.lastCall[0];
  const turnedOnSpied = async (env, answer, level = 2) => {
    await turnedOn(env, { answer, level });
    vi.spyOn(env.front(), 'update');
  };

  it('is 150 s', () => {
    expect(FILL_MARGIN_S).toBe(150);
  });

  it('adds the margin to the front need at the top banked rung', async () => {
    const env = world();
    await turnedOnSpied(env, NEEDED); // no ceiling: 480p, the top banked rung
    await needBank(NEEDED);
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 600 + FILL_MARGIN_S });
  });

  it('adds no margin to the front need at the rung below the top banked rung', async () => {
    const env = world();
    await turnedOnSpied(env, { ...NEEDED, ceiling: '360p' });
    await needBank({ ...NEEDED, ceiling: '360p' });
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 600 });
  });

  it('uses the option when one is given', async () => {
    const env = world({ fillMarginS: 40 });
    await turnedOnSpied(env, NEEDED);
    await needBank(NEEDED);
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 640 });
  });

  // The turn-on's own first update, taken from the requests the engine built while armed.
  const firstUpdateAtTurnOn = async (answer) => {
    const env = world();
    await armed(env);
    vi.spyOn(env.requests(), 'update');
    feed(env, NEAR);
    await needBank(answer);
    return env.requests().update.mock.calls[0][0];
  };

  it('is in the turn-on’s first update when the front starts at the top banked rung', async () => {
    expect(await firstUpdateAtTurnOn(NEEDED)).toEqual({
      filmAhead: AHEAD,
      need: 600 + FILL_MARGIN_S,
    });
  });

  it('is not in the turn-on’s first update when the front starts at a lower rung', async () => {
    expect(await firstUpdateAtTurnOn({ ...NEEDED, ceiling: '360p' })).toEqual({
      filmAhead: AHEAD,
      need: 600,
    });
  });

  it('drops when the ceiling falls from the top banked rung to the one below', async () => {
    const env = world();
    await turnedOnSpied(env, NEEDED);
    await needBank(NEEDED);
    expect(lastUpdate(env).need).toBe(600 + FILL_MARGIN_S);
    await needBank({ ...NEEDED, ceiling: '360p' });
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 600 });
  });

  it('follows the rung the front fetches: held below the ceiling by the rise gate, no margin until it rises', async () => {
    const env = world();
    await turnedOnSpied(env, { ...NEEDED, ceiling: '360p' });
    for (let i = 0; i < 11; i += 1) await needBank(NEEDED); // the ceiling is back at 480p: 55 s since the turn-on
    expect(env.front().chosenRung()).toBe('360p');
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 600 });
    await needBank(NEEDED); // 60 s: the front moves up
    expect(env.front().chosenRung()).toBe('480p');
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 600 + FILL_MARGIN_S });
  });

  // A ladder with no 480p (240p, 360p, 720p): the top banked rung is 360p.
  const noFourEighty = () => world({ ladder: [rungs[0], rungs[1], rungs[3]], fetched: 1 });

  it('adds the margin at the highest banked rung on a ladder with no 480p', async () => {
    const env = noFourEighty();
    await turnedOnSpied(env, NEEDED, 1);
    await needBank(NEEDED);
    expect(env.front().chosenRung()).toBe('360p');
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 600 + FILL_MARGIN_S });
  });

  it('adds no margin below the highest banked rung on a ladder with no 480p', async () => {
    const env = noFourEighty();
    await turnedOnSpied(env, { ...NEEDED, ceiling: '240p' }, 1);
    await needBank({ ...NEEDED, ceiling: '240p' });
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 600 });
  });

  it('adds nothing to a front need of 0', async () => {
    const env = world();
    await turnedOnSpied(env, { ...NEEDED, frontNeed: 0 });
    await needBank({ ...NEEDED, frontNeed: 0 });
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 0 });
  });

  it('hands the front 0, not the margin, once the off decision is made', async () => {
    const env = world();
    await turnedOnSpied(env, NEEDED);
    for (let i = 0; i < 12; i += 1) await needBank({ ...NOT_NEEDED, frontNeed: 38 }); // a quiet minute
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 0 });
  });

  it('hands the front 0, not the margin, when the look-ahead lapses', async () => {
    const env = world();
    await turnedOnSpied(env, NEEDED);
    feed(env, null);
    await flush();
    expect(lastUpdate(env)).toEqual({ filmAhead: AHEAD, need: 0 });
  });

  it('hands the front 0, not the margin, while a gap is held', async () => {
    const env = world();
    await turnedOn(env, { held: 20, time: 60 });
    request(env, 3); // film not held: the decider holds a gap
    await flush();
    vi.spyOn(env.front(), 'update');
    await vi.advanceTimersByTimeAsync(1000);
    expect(lastUpdate(env)).toEqual({ filmAhead: GAP_AHEAD, need: 0 });
  });
});

describe('the engine’s tick', () => {
  it('hands the front the film ahead and the need every second while the bank is on', async () => {
    const env = world();
    await turnedOn(env);
    vi.spyOn(env.front(), 'update');
    env.state.time = 20; // the film plays: no event of the video is sent
    await vi.advanceTimersByTimeAsync(1000);
    expect(env.front().update).toHaveBeenCalledTimes(1);
    expect(env.front().update).toHaveBeenLastCalledWith({
      filmAhead: 20,
      need: 600 + FILL_MARGIN_S,
    });
    env.state.time = 25;
    await vi.advanceTimersByTimeAsync(2000);
    expect(env.front().update).toHaveBeenCalledTimes(3);
    expect(env.front().update).toHaveBeenLastCalledWith({
      filmAhead: 15,
      need: 600 + FILL_MARGIN_S,
    });
    env.engine.destroy(); // the tick stops with the episode
    await vi.advanceTimersByTimeAsync(5000);
    expect(env.front().update).toHaveBeenCalledTimes(3);
  });
});

describe('what answering from the bank leaves out', () => {
  it('takes no sample from answered fragments, so the floor after a release is not raised by them', async () => {
    const env = world();
    await turnedOn(env); // ten slow loads through the inner loader: the only real samples
    for (let sn = 11; sn <= 19; sn += 1) {
      hold(env, sn, 1_000_000, { start: 0, first: 50, end: 250 }); // 32,000 kbit/s replayed
      const answered = request(env, sn);
      await flush();
      env.hls.emit(FakeHls.Events.FRAG_LOADED, { frag: answered.frag });
    }
    env.state.ranges = [[0, 400]]; // a deep buffer: the hold would engage on fast samples
    feed(env, null);
    request(env, 60); // the release
    expect(env.hls.config.minAutoBitrate).toBe(0);
    expect(env.hls.autoLevelCapping).toBe(2);
  });
});

describe('the level the release falls back to', () => {
  it('is the rung of the front’s last completed fetch', async () => {
    const env = world();
    await turnedOn(env);
    env.requests().setRung('360p');
    await answerSegment(env.server.calls.at(-1)); // segment 10, at 480p
    await flush();
    expect(segmentCalls(env).at(-1)).toBe(segUrl('360p', 11));
    await answerSegment(env.server.calls.at(-1)); // segment 11, at 360p
    feed(env, null);
    request(env, 60);
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('is the rung the front will fetch at when it has completed none', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, ceiling: '360p' } });
    feed(env, null);
    request(env, 60);
    expect(env.hls.autoLevelCapping).toBe(1);
  });
});

describe('the level hls.js is held at while the bank is on', () => {
  it('is the rung the bank holds the next film at, and the front’s rung past what it holds', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, ceiling: '360p' } }); // held at 480p; the front fetches 360p
    InnerLoader.order.length = 0;
    env.state.ranges = [[0, 20]]; // buffered to film the bank holds at 480p
    env.seekTo(10);
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
    env.state.ranges = [[0, 60]]; // buffered past it: the next film is the front's
    env.seekTo(10);
    expect(env.levelWrites()).toEqual(['loadLevel:2', 'loadLevel:1']);
  });
});

describe('a ladder with no rung up to 480p', () => {
  it('never arms the bank', async () => {
    const ladder = [rungs[3], rung('1080p', 1080, 6_000_000)];
    const env = world({ ladder, fetched: 0 });
    feed(env, ARM);
    await flush();
    expect(env.server.calls).toHaveLength(0);
    expect(made.fronts).toHaveLength(0);
  });
});

describe('destroy', () => {
  it('stops the front and drops what is held, whatever phase the bank is in', async () => {
    const on = world();
    await turnedOn(on);
    on.engine.destroy();
    expect(on.server.calls.at(-1).aborted).toBe(true);
    expect(on.store().heldBytes()).toBe(0);
    feed(on, NEAR); // after destroy: nothing happens
  });
});

describe('the record of what the look-ahead and the bank did', () => {
  const BEGUN = { need: 600, timeToStretch: 0, stretchBegun: true };
  const measured = (over = {}) => ({
    rung: '480p',
    rate: 1328,
    w: 0,
    d: 1.25,
    measuredS: 40,
    measuredWallS: 40,
    ...over,
  });

  it('reports each input that is not null, and nothing for null or with the rung pinned', async () => {
    const env = world();
    feed(env, null);
    expect(env.handlers.onLookaheadHeld).not.toHaveBeenCalled();
    feed(env, ARM);
    feed(env, NEAR);
    feed(env, BEGUN);
    expect(env.handlers.onLookaheadHeld).toHaveBeenCalledTimes(3);
    const pinned = world({ auto: false });
    feed(pinned, BEGUN);
    expect(pinned.handlers.onLookaheadHeld).not.toHaveBeenCalled();
  });

  it('hands the record whether the stretch has begun, and a description of it with the need, the film ahead and the bank’s rung', async () => {
    const env = world();
    await turnedOn(env);
    env.seen.length = 0;
    feed(env, NEAR);
    feed(env, { ...BEGUN, timeToStretch: -0.4, need: 600.4 });
    expect(env.seen.map((x) => x.begun)).toEqual([false, true]);
    expect(env.seen[1].stretch).toEqual({ needS: 600, aheadS: 35, rung: '480p' });
    expect(Object.keys(env.seen[1].stretch).sort()).toEqual(['aheadS', 'needS', 'rung']);
  });

  it('describes the rung hls.js fetches when no bank episode runs, and null when it is not known', async () => {
    const env = world();
    feed(env, BEGUN);
    expect(env.seen[0].stretch).toEqual({ needS: 600, aheadS: 0, rung: '480p' });
    const unknown = world();
    unknown.hls.levels[2] = { height: 999, bitrate: 1 }; // a level that is no rung of the ladder
    feed(unknown, BEGUN);
    expect(unknown.seen[0].stretch.rung).toBeNull();
  });

  it('describes the bank front’s rung while an episode runs', async () => {
    const env = world();
    await turnedOn(env);
    vi.spyOn(env.front(), 'window').mockReturnValue({ ...measured(), rung: '360p' });
    feed(env, BEGUN);
    expect(env.seen.at(-1).stretch.rung).toBe('360p');
  });

  describe('a choice made while a boundary fetch holds the front on the asked rung', () => {
    // Held: sn 5 at 480p and sn 6 at 360p. hls.js, on 360p, asks again for sn 5: a boundary fetch at the asked 360p
    // holds the front there, and the rung the bank keeps for the return is 480p.
    const holdingGap = async (env) => {
      await turnedOn(env);
      env.store().putSegment({
        seq: 6,
        rung: '360p',
        start: 24,
        end: 28,
        bytes: new ArrayBuffer(10),
        timings: { start: 0, first: 1, end: 2 },
      });
      request(env, 5, 1);
      await flush();
      expect(env.server.calls.at(-1).url).toBe(segUrl('360p', 5));
      expect(env.front().chosenRung()).toBe('360p');
    };

    it('is not a change when the choice is the rung the bank is keeping', async () => {
      const env = world();
      await holdingGap(env);
      await needBank({ ...NEEDED, ceiling: '480p' });
      expect(env.handlers.onBankRungChange).not.toHaveBeenCalled();
    });

    it('is a change when the choice differs from the rung the bank is keeping, even if it is the asked one', async () => {
      const env = world();
      await holdingGap(env);
      await needBank({ ...NEEDED, ceiling: '360p' });
      expect(env.handlers.onBankRungChange).toHaveBeenCalledTimes(1);
    });
  });

  describe('a media request that reaches the server outside the bank', () => {
    const initRequest = (env) => {
      const frag = { ...fragOf(0, 2), sn: 'initSegment' };
      const loader = new env.hls.config.fLoader(env.hls.config);
      frag.stats = loader.stats;
      const context = { url: segUrl('480p', 0), type: 'media-fragment', frag };
      loader.load(context, {}, { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn() });
    };

    it('is counted for the first load of all, when held film has put the bank on before any went through', async () => {
      const env = world();
      feed(env, ARM);
      await flush();
      await answerPlaylists(env);
      for (let seq = 0; seq < 10; seq += 1) hold(env, seq);
      env.setTime(5);
      chooseCurve.mockReturnValue(NEEDED);
      feed(env, NEAR);
      await needBank();
      await flush();
      expect(env.levelWrites()).toEqual(['loadLevel:2']); // on, with nothing yet loaded through hls.js's loader
      initRequest(env);
      expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
    });

    it('is counted while the bank is on', async () => {
      const env = world();
      await turnedOn(env);
      initRequest(env);
      expect(InnerLoader.loads).toHaveLength(11);
      expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
    });

    it('is counted while the bank is turning off, but not the release', async () => {
      const env = world();
      await turnedOn(env);
      feed(env, null);
      initRequest(env);
      expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
      request(env, 30); // film not held: the bank releases, and the request is today's again
      expect(InnerLoader.loads).toHaveLength(12);
      expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
    });

    it('is not counted for what the bank answers, what its own fetcher fetches, or loads while it is off or armed', async () => {
      const env = world();
      loadThroughInner(env, 2); // no bank yet
      await armed(env); // copies through the inner loader while armed
      expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
      feed(env, NEAR);
      await needBank();
      await flush();
      const calls = env.server.calls.length;
      const held = request(env, 3); // answered from the bank
      request(env, 40); // not held: waits on the front's one fetch
      await flush();
      expect(held.callbacks.onSuccess).toHaveBeenCalledTimes(1);
      expect(env.server.calls.length).toBeGreaterThan(calls);
      expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
    });

    it('is counted when hls.js passes its own request after a seek beyond held film cut off a front fetch in flight', async () => {
      const env = world();
      await turnedOn(env);
      env.seekTo(400); // beyond what is held: the episode closes, its fetch in flight goes on
      expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
      request(env, 100);
      expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
    });

    it('is not counted when the episode closed while its front fetched only a playlist', async () => {
      const env = world();
      feed(env, ARM);
      await flush(); // armed: the first playlist fetch is in flight
      expect(env.server.calls).toHaveLength(1);
      feed(env, null); // the look-ahead lapses: the episode closes, that fetch goes on
      request(env, 0);
      expect(InnerLoader.loads).toHaveLength(1);
      expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
    });

    it('is counted while the closed episode’s front still fetches a boundary copy', async () => {
      const env = world();
      await turnedOn(env);
      env.requests().setRung('360p'); // the front's next fetch is at 360p
      await answerSegment(env.server.calls.at(-1)); // 10 at 480p
      await answerSegment(env.server.calls.at(-1)); // 11 at 360p: the boundary copy of 10 is due
      expect(env.front().boundaryFetching()).toEqual({ seq: 10, rung: '360p' });
      const calls = env.server.calls.length;
      const closed = env.front();
      env.seekTo(400); // beyond held film: the episode closes, the copy goes on
      expect(closed.fetching()).toBeNull();
      expect(closed.boundaryFetching()).not.toBeNull();
      request(env, 100);
      expect(env.server.calls).toHaveLength(calls);
      expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
    });

    it('is not counted after that front has finished', async () => {
      const env = world();
      await turnedOn(env);
      env.seekTo(400);
      await answerSegment(env.server.calls.at(-1));
      request(env, 100);
      expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
    });

    it('is not counted for a release, even with the front fetching another segment', async () => {
      const env = world();
      await turnedOn(env);
      feed(env, null);
      request(env, 30);
      expect(InnerLoader.loads).toHaveLength(11);
      expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
      request(env, 31); // the next request is idle, the front still finishing: that one is a bypass
      expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
    });

    it('is not counted when idle and no bank front ever ran', async () => {
      const env = world();
      loadThroughInner(env, 3);
      request(env, 50);
      expect(env.handlers.onBankBypass).not.toHaveBeenCalled();
    });

    it('is not counted when the engine has no handler for it', async () => {
      const env = world();
      await turnedOn(env);
      delete env.handlers.onBankBypass;
      expect(() => initRequest(env)).not.toThrow();
    });
  });
});

describe('off by the curve: a quiet minute, then a prompt release', () => {
  // These test the off decision and the release, not the fill: no fill margin (`world({ fillMarginS: 0 })`).
  const QUIET_ANSWER = { ...NOT_NEEDED, frontNeed: 38 };
  const LOW_NEED = { ...NEEDED, frontNeed: 38 }; // the front goes idle once the held run is long enough
  const QUIET = { ...NOT_NEEDED, frontNeed: 38 }; // not needed, though R at the next stretch is still 38
  const quiet = async (steps, answer = QUIET) => {
    for (let i = 0; i < steps; i += 1) await needBank(answer);
  };
  const holdRun = (env, from, to) => {
    for (let seq = from; seq <= to; seq += 1) hold(env, seq);
  };
  // On, with the held run lengthened to the end of segment `last` (each segment 4 s: 136 s at 33, 140 s at 34),
  // and the front idle at it. hls.js's buffer is [0, 40], its playhead 5.
  async function onWithRun(env, last) {
    await turnedOn(env, { answer: LOW_NEED });
    holdRun(env, 10, last);
    await answerSegment(env.server.calls.at(-1)); // the first fetch, segment 10
    await flush();
    vi.spyOn(env.front(), 'update');
  }
  const needOfLastUpdate = (env) => env.front().update.mock.lastCall[0].need;

  it('is off only after 12 steps (60 s) in a row that do not need the bank: 11 do not', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(11);
    expect(needOfLastUpdate(env)).toBe(38); // still on
    await quiet(1);
    expect(needOfLastUpdate(env)).toBe(0); // off: the front's need is 0
  });

  it('is not off by a first quiet step straight after the turn-on that a failed fragment let through', async () => {
    const env = world({ fillMarginS: 0 });
    await armed(env, { held: 9 });
    const loading = request(env, 9);
    feed(env, NEAR);
    await needBank(LOW_NEED); // +5 s: needed, but a fragment loads
    await vi.advanceTimersByTimeAsync(4500); // +9.5 s
    expect(env.levelWrites()).toEqual([]);
    env.hls.error({
      fatal: false,
      type: 'networkError',
      details: 'fragLoadError',
      frag: loading.frag,
      response: { code: 500 },
    }); // nothing is in flight now: the bank turns on
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
    vi.spyOn(env.front(), 'update');
    chooseCurve.mockReturnValue(QUIET);
    await vi.advanceTimersByTimeAsync(500); // +10 s: the first step that does not need it, of twelve
    expect(env.front().update).toHaveBeenCalled();
    expect(needOfLastUpdate(env)).toBe(38);
  });

  it('leaves the front’s rung alone once off is decided, though the ceiling falls', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(12);
    vi.spyOn(env.requests(), 'setRung');
    await needBank({ ...QUIET, ceiling: '240p' });
    expect(env.requests().setRung).not.toHaveBeenCalled();
    expect(env.handlers.onBankRungChange).not.toHaveBeenCalled();
  });

  it('is reported to the chart as on while releasing, and as turningOff once the look-ahead has lapsed', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(12); // off decided: the front's need is 0 until the prompt release
    expect(needOfLastUpdate(env)).toBe(0);
    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('on');
    readerAccepts(env); // the releasing step, reported as on
    feed(env, null); // the look-ahead lapses: held film plays out through the old turning-off state
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    env.setTime(6);
    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('turningOff');
    readerAccepts(env);
  });

  it('is not off by one step that needs it in between: the minute starts again', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(8);
    await needBank(LOW_NEED);
    await quiet(11);
    expect(needOfLastUpdate(env)).toBe(38);
    await quiet(1);
    expect(needOfLastUpdate(env)).toBe(0);
  });

  it('counts a step with no usable link window for nothing: it neither counts nor resets', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(6);
    await quiet(4, null); // unusable: the last answer stands
    await quiet(5);
    expect(needOfLastUpdate(env)).toBe(38); // 11 usable quiet steps
    await quiet(3, null);
    expect(needOfLastUpdate(env)).toBe(38);
    await quiet(1);
    expect(needOfLastUpdate(env)).toBe(0);
  });

  it('answers held film until the held run ends within 100 s of the buffer, then releases on the next request', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34); // the run ends at 140: exactly 100 s past the buffer's end (40)
    await quiet(12);
    InnerLoader.order.length = 0;
    const loads = InnerLoader.loads.length;
    const held = request(env, 3); // held film is answered, nothing is released
    await flush();
    expect(held.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(InnerLoader.loads).toHaveLength(loads);
    expect(InnerLoader.order).not.toContain('loadLevel:-1');
    env.state.ranges = [[0, 40.5]]; // hls.js has loaded on: the run ends 99.5 s past its buffer
    const next = request(env, 4); // held, and still the one that releases
    expect(InnerLoader.loads).toHaveLength(loads + 1);
    expect(InnerLoader.order).toContain('loadLevel:-1');
    expect(InnerLoader.order.indexOf('loadLevel:-1')).toBeLessThan(
      InnerLoader.order.indexOf('inner.load'),
    ); // the release is written before the inner loader's load
    expect(next.callbacks.onSuccess).not.toHaveBeenCalled(); // passed to the inner loader, not answered
    expect(env.handlers.onBankBypass).not.toHaveBeenCalled(); // a release is not a bypass
  });

  it('releases at once on the next request when the run ends just under 100 s past the buffer', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33); // the run ends at 136: 96 s past the buffer's end
    await quiet(12);
    const loads = InnerLoader.loads.length;
    request(env, 20);
    expect(InnerLoader.loads).toHaveLength(loads + 1);
    expect(env.levelWrites().at(-1)).toBe('loadLevel:-1');
  });

  it('drops only held film beyond the buffer, stays armed with the copies covering it, and turns on again at once', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(12);
    const first = env.front();
    request(env, 3);
    expect(env.store().hasSegment(9)).toBe(true); // up to the buffer's end (40): kept
    expect(env.store().hasSegment(10)).toBe(false); // beyond it: dropped
    expect(env.store().hasSegment(33)).toBe(false);
    expect(env.store().covers(5, 40)).toBe(true);
    expect(made.fronts).toHaveLength(2); // a new front, armed
    expect(env.front()).not.toBe(first);
    expect(env.requests().armed()).toBe(true); // copies of what hls.js loads again
    expect(first.isPaused()).toBe(false);
    // hls.js's own load that released lands (its copy is kept), so none is in flight
    const released = InnerLoader.last;
    released.succeed();
    env.hls.emit(FakeHls.Events.FRAG_LOADED, { frag: released.context.frag });
    env.hls.fragBuffered(released.context.frag);
    InnerLoader.order.length = 0;
    const calls = env.server.calls.length;
    await needBank(LOW_NEED); // needed again: on at once, with no wait for hls.js's buffer to play out
    expect(InnerLoader.order).toEqual(['loadLevel:2']);
    expect(made.fronts).toHaveLength(2); // the armed front is the one started
    expect(env.server.calls).toHaveLength(calls + 1); // and it fetches
    expect(segmentCalls(env).at(-1)).toBe(segUrl('480p', 10));
  });

  it('completes a fetch in flight through the old front, and keeps it out of the kept copies', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34);
    await quiet(12);
    const waiter = request(env, 35); // film not held: the front fetches it, and hls.js waits on that
    await flush();
    const inFlight = env.server.calls.at(-1);
    expect(inFlight.url).toBe(segUrl('480p', 35));
    env.state.ranges = [[0, 40.5]]; // the release point is reached
    request(env, 4); // released: the old front finishes what it has in flight
    expect(inFlight.aborted).toBe(false);
    expect(env.handlers.onBankBypass).not.toHaveBeenCalled(); // a release is not a bypass
    request(env, 5); // hls.js's next load goes to the server while that fetch is still in flight
    expect(env.handlers.onBankBypass).toHaveBeenCalledTimes(1);
    await answerSegment(inFlight, 700);
    expect(waiter.callbacks.onSuccess.mock.calls[0][0].data.byteLength).toBe(700); // its waiter is answered
    expect(env.store().hasSegment(35)).toBe(false); // sealed: never in the store again
  });

  it('stays on when the bank is needed again before the release, with the same front', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34); // the release point is not reached
    await quiet(12);
    expect(needOfLastUpdate(env)).toBe(0);
    await needBank(LOW_NEED);
    expect(needOfLastUpdate(env)).toBe(38);
    await quiet(11);
    expect(needOfLastUpdate(env)).toBe(38); // the minute starts again
    const loads = InnerLoader.loads.length;
    const held = request(env, 3);
    await flush();
    expect(held.callbacks.onSuccess).toHaveBeenCalledTimes(1); // still answered from the bank
    expect(InnerLoader.loads).toHaveLength(loads);
    expect(made.fronts).toHaveLength(1);
    env.state.ranges = [[0, 40.5]]; // the held run now ends where a release would be due
    const next = request(env, 4);
    await flush();
    expect(next.callbacks.onSuccess).toHaveBeenCalledTimes(1); // needed again: no release
    expect(InnerLoader.loads).toHaveLength(loads);
    expect(InnerLoader.order).not.toContain('loadLevel:-1');
  });

  // hls.js's own load lands and is buffered, with the buffer where the test left it.
  const loadThrough = (env, sn) => {
    const handled = request(env, sn);
    InnerLoader.last.succeed();
    env.hls.emit(FakeHls.Events.FRAG_LOADED, { frag: handled.frag });
    env.hls.fragBuffered(handled.frag);
  };

  it('keeps writing hls.js’s copies to the store after a release, so the bank turns on again for a later stretch', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(12);
    request(env, 3);
    const released = InnerLoader.last;
    released.succeed();
    env.hls.emit(FakeHls.Events.FRAG_LOADED, { frag: released.context.frag });
    env.hls.fragBuffered(released.context.frag);
    expect(env.store().hasSegment(10)).toBe(false);
    loadThrough(env, 10);
    loadThrough(env, 11);
    env.state.ranges = [[0, 48]]; // past the range kept at the release
    expect(env.store().hasSegment(10)).toBe(true);
    expect(env.store().hasSegment(11)).toBe(true);
    expect(env.store().hasSegment(3)).toBe(true); // the releasing request's own copy
    InnerLoader.order.length = 0;
    await needBank({ ...NEEDED, frontNeed: 38 });
    expect(InnerLoader.order).toEqual(['loadLevel:2']); // covered: on again
    expect(made.fronts).toHaveLength(2);
  });

  it('goes back to on in the middle of a long release: the last usable link stands in for the starved window', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34); // the release point is never reached
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 });
    }
    let current = QUIET;
    chooseCurve.mockImplementation(({ link }) => (link ? current : null));
    await quiet(12);
    const usable = chooseCurve.mock.calls.find((c) => c[0].link !== null)[0].link;
    await quiet(14); // 130 s in all with no fresh fragment: the window is stale
    expect(made.links[0].measure('480p', 1328)).toBeNull();
    expect(chooseCurve.mock.lastCall[0].link).toEqual(usable);
    expect(needOfLastUpdate(env)).toBe(0); // releasing
    current = LOW_NEED; // a stretch now makes the bank needed
    await needBank(LOW_NEED);
    expect(needOfLastUpdate(env)).toBe(38);
    expect(made.fronts).toHaveLength(1); // the same front
  });

  it('uses the long figure when the short window is stale, whatever the bank state, never the frozen last measure', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34);
    // A poor spell, then a good minute: the last short measure is the good one.
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 8 });
    }
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 });
    }
    chooseCurve.mockImplementation(({ link }) => (link ? QUIET_ANSWER : null));
    await needBank(QUIET_ANSWER);
    const fresh = chooseCurve.mock.lastCall[0];
    expect(fresh.link).toEqual(made.links[0].measure('480p', 1328));
    expect(fresh.longLink).toEqual(made.links[0].measureLong('480p', 1328));
    expect(fresh.longLink.d).toBeGreaterThan(fresh.link.d); // the long one still holds the poor spell
    await vi.advanceTimersByTimeAsync(130_000); // the short window goes stale; the long one does not
    expect(made.links[0].measure('480p', 1328)).toBeNull();
    const stale = chooseCurve.mock.lastCall[0];
    expect(stale.link).toEqual(made.links[0].measureLong('480p', 1328));
    expect(stale.link).not.toEqual(fresh.link);
    expect(stale.longLink).toEqual(stale.link);
  });

  it('uses the long figure in place of a stale short one while only armed, and keeps the last answer with neither', async () => {
    const env = world({ fillMarginS: 0 });
    await armed(env);
    feed(env, NEAR);
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 });
    }
    let current = NOT_NEEDED;
    chooseCurve.mockImplementation(({ link }) => (link ? current : null));
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    await vi.advanceTimersByTimeAsync(130_000); // the short window goes stale
    expect(chooseCurve.mock.lastCall[0].link).toEqual(made.links[0].measureLong('480p', 1328));
    await vi.advanceTimersByTimeAsync(480_000); // the long one too: 610 s with no fetch
    current = NEEDED;
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    expect(chooseCurve.mock.lastCall[0].link).toBeNull(); // armed: no stand-in
    expect(env.levelWrites()).toEqual([]); // the last answer (not needed) stands
  });

  it('with both figures unusable and the bank on, the last answer stands: no frozen measure, no new write', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34);
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 });
    }
    chooseCurve.mockImplementation(({ link }) => (link ? QUIET_ANSWER : null));
    await needBank(QUIET_ANSWER);
    const writes = env.levelWrites();
    const ceiling = env.hls.autoLevelCapping;
    await vi.advanceTimersByTimeAsync(610_000);
    expect(made.links[0].measureLong('480p', 1328)).toBeNull();
    expect(chooseCurve.mock.lastCall[0].link).toBeNull();
    expect(chooseCurve.mock.lastCall[0].longLink).toBeNull();
    expect(env.levelWrites()).toEqual(writes);
    expect(env.hls.autoLevelCapping).toBe(ceiling);
  });

  it('applies a lower ceiling before a raised need, so the fetch it starts is at the new rung', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33); // the real front, idle at 480p
    const calls = env.server.calls.length;
    await needBank({ ...NEEDED, ceiling: '240p', frontNeed: 600 });
    expect(env.server.calls.slice(calls).map((c) => c.url)).toEqual([segUrl('240p', 34)]);
  });

  it('does the same when it is needed again during a release', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34); // the release point is not reached
    await quiet(12);
    expect(needOfLastUpdate(env)).toBe(0);
    const calls = env.server.calls.length;
    await needBank({ ...NEEDED, ceiling: '240p', frontNeed: 600 });
    expect(env.server.calls.slice(calls).map((c) => c.url)).toEqual([segUrl('240p', 35)]);
  });

  it('never enters the turning-off state: the front is not finished while it can come back', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 34);
    vi.spyOn(env.front(), 'finish');
    await quiet(12);
    expect(env.front().finish).not.toHaveBeenCalled();
    expect(env.requests().armed()).toBe(true);
  });

  it('holds no cap after the prompt release re-arms: the curve ceiling then applies as it is (dip-plan.md, 2b)', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    await quiet(12, { ...QUIET, ceiling: '720p' }); // the cap held while on is 720p
    request(env, 3); // the prompt release: re-armed
    expect(made.fronts).toHaveLength(2);
    env.state.ranges = [[0, 485]]; // far over the 180 s escape
    await needBank({ ...NOT_NEEDED, ceiling: '240p' });
    expect(env.hls.autoLevelCapping).toBe(0); // not 480p, one rung from 720p
  });

  it('is not released while a stretch list says nothing is left, until the quiet minute: then the armed bank closes', async () => {
    const env = world({ fillMarginS: 0 });
    await onWithRun(env, 33);
    env.engine.bankStretches([]); // no stretch left: nothing is needed
    await quiet(12, null); // the empty list needs no link: each step is a quiet one
    expect(needOfLastUpdate(env)).toBe(0);
    request(env, 3); // released: armed
    env.engine.bankStretches([]);
    expect(made.fronts).toHaveLength(2);
    expect(env.requests().armed()).toBe(false); // closed: no stretch is left
  });
});

describe('the 26 Nov case: the buffer already covers the need', () => {
  it('releases a bank that is on and pinned once the quiet minute passes, and stays armed', async () => {
    const env = world();
    await turnedOn(env, { answer: { ...NEEDED, frontNeed: 173 } }); // on, hls.js pinned at its rung
    expect(env.levelWrites()).toEqual(['loadLevel:2']);
    await answerSegment(env.server.calls.at(-1));
    chooseCurve.mockImplementation(realChooseCurve);
    env.state.ranges = [[0, 485]]; // about 480 s ahead of the playhead at 5
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 }); // a good link
    }
    env.engine.bankStretches([{ start: 300, end: 400, need: 173, duration: 100, begun: false }]);
    for (let i = 0; i < 11; i += 1) await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    expect(env.levelWrites()).toEqual(['loadLevel:2']); // still pinned: the minute is not over
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);
    expect(chooseCurve.mock.results.at(-1).value.needed).toBe(false);
    request(env, 3); // hls.js's next request
    expect(env.levelWrites().at(-1)).toBe('loadLevel:-1'); // back in Auto
    expect(made.fronts).toHaveLength(2);
    expect(env.requests().armed()).toBe(true); // armed, not closed
  });

  it('is armed with the first stretch, never turns on, and leaves hls.js in Auto', async () => {
    chooseCurve.mockImplementation(realChooseCurve);
    const env = world();
    env.state.ranges = [[0, 482]]; // 482 s of film ahead
    env.setTime(0);
    env.engine.bankStretches([{ start: 600, end: 700, need: 173, duration: 100, begun: false }]);
    await flush();
    await answerPlaylists(env);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 3); // no usable link window yet: armed only
    expect(env.levelWrites()).toEqual([]);
    for (let i = 0; i < 25; i += 1) {
      env.hls.fetchLevel(2);
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 }); // a good link: 4 s of film a second
    }
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 14); // more than a quiet minute
    expect(made.links[0].measure('480p', 1328)).not.toBeNull();
    expect(chooseCurve.mock.results.some((r) => r.value?.needed === false)).toBe(true);
    expect(chooseCurve.mock.results.some((r) => r.value?.needed === true)).toBe(false);
    expect(env.levelWrites()).toEqual([]); // no manual level: hls.js stays in Auto
    expect(made.fronts).toHaveLength(1);
    expect(env.server.calls).toHaveLength(3); // the three playlists, no film
  });
});

describe('a dip with a full buffer (dip-plan.md, Phase 2a)', () => {
  // 480 s of film ahead, the real curve, two stretches 120 s and 260 s away. Ten minutes of fetching: good, then a
  // dip of four minutes at about a fifth of the speed. The last minute alone is all dip.
  const STRETCHES = [
    { start: 120, end: 220, need: 400, duration: 100, begun: false },
    { start: 260, end: 360, need: 400, duration: 100, begun: false },
  ];
  const fetches = (good, dip) => {
    for (let i = 0; i < good; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 });
    }
    for (let i = 0; i < dip; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 20 });
    }
  };
  const inDip = async (good) => {
    chooseCurve.mockImplementation(realChooseCurve);
    const env = world();
    env.state.ranges = [[0, 485]];
    env.setTime(0);
    env.engine.bankStretches(STRETCHES);
    await flush();
    await answerPlaylists(env);
    env.hls.fetchLevel(2);
    fetches(good, 12);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);
    return env;
  };

  it('keeps the ceiling and hls.js capped at 480p while the long figure is healthy', async () => {
    const env = await inDip(360);
    const { link, longLink } = chooseCurve.mock.lastCall[0];
    expect(link.d).toBe(5); // the last minute is all dip: 20 s a fetch for 4 s of film
    expect(longLink.d).toBeLessThan(0.5);
    expect(chooseCurve.mock.results.at(-1).value.ceiling).toBe('720p');
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('still falls to the lowest rung when the whole of the long window is poor too', async () => {
    const env = await inDip(0);
    expect(chooseCurve.mock.results.at(-1).value).toMatchObject({ ceiling: '240p', needed: true });
    expect(env.hls.autoLevelCapping).toBe(0);
    fetches(350, 0); // the link is back: both windows are mostly good
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);
    expect(chooseCurve.mock.lastCall[0].link.d).toBeLessThan(0.5);
    expect(chooseCurve.mock.lastCall[0].longLink.d).toBeLessThan(0.5);
    expect(chooseCurve.mock.results.at(-1).value.ceiling).toBe('720p');
    expect(env.hls.autoLevelCapping).toBe(2); // the gate restarts at the fetched rung (480p) at once
  });
});

describe('one rung at a fall (dip-plan.md, the amendment to 2b)', () => {
  const at = (ceiling, over = {}) => ({ ...NOT_NEEDED, ceiling, ...over });
  const seconds = (n) => vi.advanceTimersByTimeAsync(n * 1000);
  // 485 s of film ahead (over the 180 s escape), the first stretch 25 minutes away, the bank only armed, the first
  // answer's ceiling applied as it is.
  const settled = async (first, options = {}) => {
    const env = world();
    await armed(env, options);
    env.state.ranges = [[0, 485]];
    env.seekTo(5); // no cap is held yet: the first answer applies as it is
    await needBank(at(first));
    return env;
  };

  it('lowers the cap one level at a time, 60 s apart, when the curve falls three rungs at once', async () => {
    const env = await settled('720p');
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(2); // 480p
    await seconds(55);
    expect(env.hls.autoLevelCapping).toBe(2); // 59 s after the fall: held
    await seconds(5);
    expect(env.hls.autoLevelCapping).toBe(1); // 360p
    await seconds(55);
    expect(env.hls.autoLevelCapping).toBe(1);
    await seconds(5);
    expect(env.hls.autoLevelCapping).toBe(0); // 240p, the curve's own ceiling
    expect(env.levelWrites()).toEqual([]); // the cap only: no level is forced
  });

  it('drops at once to the curve ceiling with under 180 s of film ahead', async () => {
    const env = await settled('720p');
    env.state.ranges = [[0, 100]]; // 95 s ahead of the playhead at 5
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('drops at once when the film ahead is under what the curve needs now', async () => {
    const env = await settled('720p');
    await needBank(at('240p', { curve: [{ t: 0, r: 500 }] })); // 480 s ahead of the playhead
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('drops at once when the first stretch starts within 120 s', async () => {
    const env = await settled('720p');
    feed(env, { need: 600, timeToStretch: 120, stretchBegun: false });
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('holds back a fall when the first stretch is further than 120 s away', async () => {
    const env = await settled('720p');
    feed(env, { need: 600, timeToStretch: 130, stretchBegun: false });
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('applies the first answer of a fresh playback as it is, with no seek', async () => {
    const env = world();
    env.state.ranges = [[0, 485]];
    chooseCurve.mockReturnValue(at('240p'));
    feed(env, ARM);
    await flush();
    await answerPlaylists(env);
    loadThroughInner(env, 10);
    env.state.ranges = [[0, 485]];
    env.setTime(5);
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('applies the curve ceiling as it is after the episode closes (an empty list) and the list returns', async () => {
    const env = await settled('720p'); // the held cap is 720p
    env.engine.bankStretches([]); // the episode closes
    feed(env, ARM);
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('applies the curve ceiling as it is after a fall, a lapse of the list (null) and its return', async () => {
    const env = await settled('720p');
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(2); // the held cap fell one rung
    feed(env, null);
    feed(env, ARM);
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('applies the first answer as it is, and a rise at once', async () => {
    const env = await settled('240p');
    expect(env.hls.autoLevelCapping).toBe(0);
    await needBank(at('480p'));
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('resets the dwell on a rise: the first fall after it goes one rung at once', async () => {
    const env = await settled('480p');
    await needBank(at('360p')); // a fall of one rung
    expect(env.hls.autoLevelCapping).toBe(1);
    await needBank(at('480p')); // a rise
    await needBank(at('240p')); // 5 s after the fall: without the reset it would be held at 480p
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('clears the dwell and the held cap on a seek: the curve ceiling then applies as it is', async () => {
    const env = await settled('720p');
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(2);
    env.seekTo(10); // inside what is buffered
    await needBank(at('240p'));
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('keeps the hysteresis on the curve’s own ceiling, not the limited cap', async () => {
    await settled('720p');
    await needBank(at('240p'));
    expect(chooseCurve.mock.lastCall[0].lastCeiling).toBe('720p');
    await needBank(at('240p'));
    expect(chooseCurve.mock.lastCall[0].lastCeiling).toBe('240p');
  });

  it('does not limit the bank front: with the bank on it follows the curve’s ceiling at once', async () => {
    const env = world();
    await turnedOn(env);
    env.state.ranges = [[0, 485]];
    expect(env.requests().chosenRung()).toBe('480p');
    await needBank({ ...NEEDED, ceiling: '240p' });
    expect(env.requests().chosenRung()).toBe('240p'); // not 360p
  });
});

describe('the link window leaves known-stretch fetches out of the long figure (dip-plan.md, the amendment to 2b)', () => {
  const inStretchOfAdds = () => made.links[0].add.mock.calls.map((c) => c[0].inStretch);

  it('flags a fetch made while a known stretch is under the playhead, and one in its tail, not one after', async () => {
    const env = world();
    feed(env, { need: 600, timeToStretch: 0, stretchBegun: true }); // a stretch of 100 s, begun
    loadThroughInner(env, 1);
    expect(inStretchOfAdds()).toEqual([true]);
    await vi.advanceTimersByTimeAsync(159_000); // 59 s into the tail
    request(env, 1);
    InnerLoader.last.succeed();
    expect(inStretchOfAdds()).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(2_000); // past the tail
    request(env, 2);
    InnerLoader.last.succeed();
    expect(inStretchOfAdds()).toEqual([true, true, false]);
  });

  it('keeps the stretch through a lapse of the list (a null list), as the known-stretch memory does', async () => {
    const env = world();
    feed(env, { need: 600, timeToStretch: 0, stretchBegun: true });
    feed(env, null);
    loadThroughInner(env, 1);
    expect(inStretchOfAdds()).toEqual([true]);
  });

  it('flags nothing with no stretch list, and nothing for a stretch not yet begun', async () => {
    const env = world();
    loadThroughInner(env, 1);
    feed(env, NEAR); // 15 minutes ahead
    request(env, 1);
    InnerLoader.last.succeed();
    expect(inStretchOfAdds()).toEqual([false, false]);
  });

  it('flags the bank front’s own fetches too', async () => {
    const env = world();
    feed(env, { need: 600, timeToStretch: 0, stretchBegun: true });
    await turnedOn(env);
    const before = made.links[0].add.mock.calls.length;
    await answerSegment(env.server.calls.at(-1), 1000, 400);
    expect(made.links[0].add.mock.calls.slice(before).map((c) => c[0].inStretch)).toEqual([true]);
  });

  it('does not hold the ceiling at the lowest rung after a long stretch, once the short figure is good', async () => {
    // The replay's case. 485 s ahead, the real curve, two stretches 120 s and 260 s away. A long stretch has just
    // ended: its fetches were slow (flagged), then the link is back for a good minute and a half.
    chooseCurve.mockImplementation(realChooseCurve);
    const env = world();
    env.state.ranges = [[0, 485]];
    env.setTime(0);
    env.engine.bankStretches([
      { start: 120, end: 220, need: 400, duration: 100, begun: false },
      { start: 260, end: 360, need: 400, duration: 100, begun: false },
    ]);
    await flush();
    await answerPlaylists(env);
    env.hls.fetchLevel(2);
    for (let i = 0; i < 30; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 }); // before: a good link
    }
    for (let i = 0; i < 25; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 40, inStretch: true }); // the stretch
    }
    for (let i = 0; i < 70; i += 1) {
      made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1 }); // the link is back, for over a minute
    }
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);
    const { link, longLink } = chooseCurve.mock.lastCall[0];
    expect(link.d).toBe(0.25);
    expect(longLink.d).toBe(0.25); // the stretch's slow fetches are not in it
    expect(chooseCurve.mock.results.at(-1).value.ceiling).toBe('720p');
    expect(env.hls.autoLevelCapping).toBe(2);
  });
});

describe('the link window', () => {
  it('is one per engine, fed by hls.js’s own fragments and by the bank front’s', async () => {
    const env = world();
    expect(made.links).toHaveLength(1);
    const [link] = made.links;
    loadThroughInner(env, 1);
    expect(link.add).toHaveBeenCalledTimes(1);
    const fromHls = link.add.mock.calls[0][0];
    expect(fromHls).toMatchObject({ rung: '480p', rate: 1328, film: 4 });
    expect(fromHls.d).toBeCloseTo(0.15);
    expect(fromHls.w).toBeCloseTo(0.05);

    await turnedOn(env);
    const before = link.add.mock.calls.length;
    await answerSegment(env.server.calls.at(-1), 1000, 400);
    expect(made.links).toHaveLength(1);
    const added = link.add.mock.calls.slice(before).map((c) => c[0]);
    expect(added).toHaveLength(1); // the front's fetch
    expect(added[0]).toMatchObject({ rung: '480p', rate: 1328, film: 4 });
  });

  it('is read on the engine’s clock: a measure goes stale 120 s after its newest fetch', () => {
    let t = 0;
    world({ now: () => t });
    const [link] = made.links;
    link.add({ rung: '480p', rate: 1328, film: 20, w: 0, d: 25 }); // 25 s of fetching: usable
    t = 119_999;
    expect(link.measure('480p', 1328)).not.toBeNull();
    t = 120_000;
    expect(link.measure('480p', 1328)).toBeNull();
  });

  it('ignores a fragment of a level hls.js no longer has', () => {
    const env = world();
    const handled = request(env, 0, 2);
    handled.frag.level = 9;
    InnerLoader.last.succeed();
    expect(made.links[0].add).not.toHaveBeenCalled();
  });
});

describe('the curve’s ceiling on Auto (buffer-curve-plan.md, decision 5)', () => {
  // Levels 0 to 3 are 240p to 720p; hls.js starts at 480p (the gate and the cap at 2). `ceiling` is a rung id or null.
  const armedWorld = async (options) => {
    const env = world(options);
    await armed(env);
    return env;
  };
  const ceilingAt = async (ceiling) => {
    chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling });
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
  };
  const timeout = (env) =>
    env.hls.error({ fatal: false, type: 'networkError', details: 'fragLoadTimeOut' });

  it('writes a falling ceiling and a lifted one, and leaves hls.js’s cap as it was with none', async () => {
    const env = await armedWorld();
    expect(env.hls.autoLevelCapping).toBe(2);
    await ceilingAt('360p');
    expect(env.hls.autoLevelCapping).toBe(1);
    await ceilingAt('240p');
    expect(env.hls.autoLevelCapping).toBe(0);
    await ceilingAt('480p'); // a lift, with hls.js still fetching 480p: the gate starts again there
    expect(env.hls.autoLevelCapping).toBe(2);
    await ceilingAt(null);
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('obeys a fall at the next step, not before', async () => {
    const env = await armedWorld();
    chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling: '360p' });
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS - 1000);
    expect(env.hls.autoLevelCapping).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('gives each step the ceiling of the last usable answer, none before the first', async () => {
    await armedWorld();
    expect(chooseCurve.mock.calls.at(-1)[0].lastCeiling).toBeNull();
    await ceilingAt('360p');
    await ceilingAt('480p'); // this step was asked with 360p, the answer before it
    expect(chooseCurve.mock.calls.at(-1)[0].lastCeiling).toBe('360p');
    await ceilingAt('240p');
    expect(chooseCurve.mock.calls.at(-1)[0].lastCeiling).toBe('480p');
    chooseCurve.mockReturnValue(null); // an unusable step keeps the last answer
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);
    expect(chooseCurve.mock.calls.at(-1)[0].lastCeiling).toBe('240p');
  });

  it('sets no ceiling before the first usable window, and keeps the last one through an unusable step', async () => {
    const env = await armedWorld();
    chooseCurve.mockReturnValue(null); // no usable window yet
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 3);
    expect(env.hls.autoLevelCapping).toBe(2);
    await ceilingAt('360p');
    expect(env.hls.autoLevelCapping).toBe(1);
    chooseCurve.mockReturnValue(null);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 3);
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('takes the ceiling off when no stretch is left, and when the look-ahead lapses', async () => {
    const env = await armedWorld();
    await ceilingAt('360p');
    expect(env.hls.autoLevelCapping).toBe(1);
    env.engine.bankStretches([]);
    expect(env.hls.autoLevelCapping).toBe(2);
    feed(env, ARM);
    await flush();
    await ceilingAt('240p');
    expect(env.hls.autoLevelCapping).toBe(0);
    feed(env, null);
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('does not move the gate when hls.js falls to the ceiling, so a lift goes on from one level above', async () => {
    const env = await armedWorld();
    await ceilingAt('360p');
    env.hls.fetchLevel(1); // hls.js obeys: not a step down
    await ceilingAt(null);
    expect(env.hls.autoLevelCapping).toBe(2); // the gate was still at 480p: min(2, 1 + 1)
  });

  it('moves the gate when hls.js falls below the ceiling: a lift starts one above where it is', async () => {
    const env = await armedWorld();
    await ceilingAt('360p');
    env.hls.fetchLevel(0); // below the ceiling: a real step down
    expect(env.hls.autoLevelCapping).toBe(0);
    await ceilingAt(null);
    expect(env.hls.autoLevelCapping).toBe(0); // the gate fell to 0: min(0, 0 + 1)
  });

  it('starts the lift one level above what hls.js fetches, the gate climbing a level a minute from there', async () => {
    const env = await armedWorld();
    await ceilingAt('240p');
    env.hls.fetchLevel(0);
    expect(env.hls.autoLevelCapping).toBe(0);
    await ceilingAt(null); // the gate was at 480p: one level above hls.js, not all the way
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('leaves the gate alone on fragment trouble at the ceiling, and moves it on trouble below it', async () => {
    const at = await armedWorld();
    await ceilingAt('360p');
    at.hls.fetchLevel(1);
    timeout(at); // hls.js is fetching at the ceiling: no step down
    await ceilingAt(null);
    expect(at.hls.autoLevelCapping).toBe(2);

    const below = await armedWorld();
    await ceilingAt('480p');
    below.hls.fetchLevel(1); // below the ceiling: the gate follows at once
    timeout(below);
    await ceilingAt(null);
    expect(below.hls.autoLevelCapping).toBe(1); // the gate fell to 360p: min(1, 1 + 1)
  });

  const loaded = (env) =>
    env.hls.fragLoaded({ loaded: 125_000, retry: 0, loading: { start: 0, first: 0, end: 1000 } });
  // 65 s of the ceiling flapping between `a` and `b` restarts no gate (only the manifest's start); one healthy
  // fragment after that minute then climbs a level.
  const flapThenLoad = async (env, a, b) => {
    expect(made.gates[0].start).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 13; i += 1) await ceilingAt(i % 2 === 0 ? a : b);
    expect(made.gates[0].start).toHaveBeenCalledTimes(1);
    loaded(env);
    expect(env.hls.autoLevelCapping).toBe(2);
  };

  it('restarts the gate only when a cap that was holding it down lifts: a ceiling above it flapping does not', async () => {
    const env = await armedWorld({ fetched: 1 }); // the gate and the cap at 360p; the champagne ceiling at 480p
    await ceilingAt('480p'); // above the gate: nothing holds it down
    await flapThenLoad(env, '720p', '480p');
  });

  it('does not restart the gate for a rise from exactly its own level: 360p to 480p with the gate at 360p', async () => {
    const env = await armedWorld({ fetched: 1 });
    await ceilingAt('360p'); // a fall to the gate's own level
    await flapThenLoad(env, '480p', '360p');
  });

  it('clears the ceiling before a release starts the gate, so the cap is the gate’s own', async () => {
    const env = world();
    await turnedOn(env);
    await answerSegment(env.server.calls.at(-1)); // the front has fetched at 480p
    await needBank({ ...NEEDED, ceiling: '360p' }); // the front falls at its next fetch
    env.seekTo(500); // beyond held film: the episode closes and the bank releases at 480p
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('does not restart the gate while the same ceiling is written again: it is still at 480p when the lift comes', async () => {
    const env = await armedWorld();
    await ceilingAt('240p');
    env.hls.fetchLevel(0); // hls.js obeys the ceiling
    await ceilingAt('240p');
    await ceilingAt('240p');
    env.hls.fetchLevel(1); // hls.js has moved up since
    await ceilingAt(null); // the gate restarts one above what it fetches, never above where it stood
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('leaves the gate where it is when a ceiling lifts before hls.js has fetched anything', async () => {
    const env = await armedWorld({ fetching: false });
    await ceilingAt('360p');
    expect(env.hls.autoLevelCapping).toBe(1);
    await ceilingAt(null);
    expect(env.hls.autoLevelCapping).toBe(2); // the gate was at 480p: there is no fetch to start it above
    expect(made.gates[0].start).toHaveBeenCalledTimes(1);
  });

  it('restarts the gate at the lower of its level and one above hls.js when a cap below it lifts', async () => {
    const env = await armedWorld();
    await ceilingAt('360p');
    env.hls.fetchLevel(1);
    await ceilingAt(null);
    expect(made.gates[0].start).toHaveBeenLastCalledWith(2);
    expect(made.gates[0].start).toHaveBeenCalledTimes(2);
  });

  it('does not let the gate climb unseen under a lower ceiling', async () => {
    const env = await armedWorld({ fetched: 1 }); // gate at 360p, champagne ceiling above it
    const [gate] = made.gates;
    await ceilingAt('240p');
    env.hls.fetchLevel(0); // hls.js obeys: it is fetching at the ceiling, below the gate
    gate.tick.mockClear(); // what loading the armed copies did is not this test's
    await vi.advanceTimersByTimeAsync(HEALTHY_MS + 1000);
    loaded(env); // over a minute healthy
    expect(gate.tick).not.toHaveBeenCalled();
    expect(env.hls.autoLevelCapping).toBe(0);
  });

  it('leaves the gate alone when the champagne ceiling pulls it down but the curve already holds Auto lower', async () => {
    const env = await armedWorld();
    await ceilingAt('360p');
    made.gates[0].switched.mockClear();
    env.hls.manifest(env.hls.levels, 3); // a new manifest starts the gate at 720p, above the champagne ceiling
    expect(made.gates[0].switched).not.toHaveBeenCalledWith(2);
    expect(env.hls.autoLevelCapping).toBe(1);
  });

  it('leaves the gate alone when the champagne ceiling is the curve’s own: the cap returns to 720p once earned', async () => {
    const env = await armedWorld();
    await ceilingAt('480p'); // the curve holds Auto where the champagne ceiling does
    env.hls.manifest(env.hls.levels, 3); // the gate starts at 720p, above both
    expect(env.hls.autoLevelCapping).toBe(2);
    env.state.ranges = [[0, 480]]; // a full bank
    for (let i = 0; i < 9; i += 1) {
      env.hls.fragLoaded({
        loaded: 2_000_000,
        retry: 0,
        loading: { start: 0, first: 0, end: 1000 },
      });
    }
    await ceilingAt(null); // the curve lifts: the headroom is earned, and the gate never moved
    expect(env.hls.autoLevelCapping).toBe(3);
  });

  it('pulls the gate down to the champagne ceiling when that is the lower cap', async () => {
    const env = await armedWorld();
    made.gates[0].switched.mockClear();
    env.hls.manifest(env.hls.levels, 3);
    expect(made.gates[0].switched).toHaveBeenCalledWith(2);
    expect(env.hls.autoLevelCapping).toBe(2);
  });

  it('sets none for an answer with no ceiling, though a level on hls.js’s ladder is none of the session’s rungs', async () => {
    const env = world({
      extraLevels: [{ height: 1080, bitrate: 9_000_000, uri: playlistUrl('1080p') }],
    });
    await armed(env);
    chooseCurve.mockReturnValue(NOT_NEEDED);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    expect(env.handlers.onCurve.mock.lastCall[0].ceiling).toBeNull();
  });

  it('does nothing with the rung pinned', async () => {
    const env = world({ auto: false });
    feed(env, NEAR);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 3);
    expect(env.hls.autoLevelCapping).toBe(-1);
    expect(env.handlers.onCurve).not.toHaveBeenCalled();
  });
});

describe('onCurve: the replay chart’s step (curveStep.js)', () => {
  const notNeededWorld = () => {
    chooseCurve.mockReturnValue(NOT_NEEDED);
    return world();
  };
  const STRETCH = [{ start: 30, end: 130, need: 200, duration: 100, begun: false }];

  it('hands over numbers only, once a step, from the first list: armed, with no ceiling or growth yet', async () => {
    const env = notNeededWorld();
    env.engine.bankStretches(STRETCH);
    expect(env.handlers.onCurve).toHaveBeenCalledTimes(1);
    expect(env.handlers.onCurve).toHaveBeenLastCalledWith({
      atMs: 0,
      filmAheadS: 0,
      requiredS: 0,
      ceiling: null,
      ceilingId: null,
      rung: 2,
      bankState: 'armed',
      growth: null,
      trusted: false,
      stretches: [{ startS: 30, endS: 130 }],
    });
    env.engine.bankStretches(STRETCH); // the same step: no second call before 5 s
    expect(env.handlers.onCurve).toHaveBeenCalledTimes(1);
    readerAccepts(env); // a null ceiling and a null growth are accepted
  });

  it('carries the step’s own numbers: R now, the ceiling level, the net growth at the fetched rung', async () => {
    const env = notNeededWorld();
    env.engine.bankStretches(STRETCH);
    env.state.ranges = [[0, 40]]; // 35 s of film ahead of the playhead at 5
    env.setTime(5);
    // A window of 20 s of wall time at 480p: w 0.25 and d 0.25 per film second, so g = 1 / 0.5 - 1 = 1.
    made.links[0].add({ rung: '480p', rate: 1328, film: 40, w: 10, d: 10 });
    env.hls.switchTo(1); // the level on screen: 360p
    chooseCurve.mockReturnValue({
      ...NOT_NEEDED,
      ceiling: '360p',
      curve: [
        { t: 0, r: 20 },
        { t: 30, r: 200 },
      ],
    });
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    expect(env.handlers.onCurve).toHaveBeenLastCalledWith({
      atMs: 5000,
      filmAheadS: 35,
      requiredS: 20,
      ceiling: 1,
      ceilingId: '360p',
      rung: 1,
      bankState: 'armed',
      growth: 1,
      trusted: false,
      stretches: [{ startS: 30, endS: 130 }],
    });
    readerAccepts(env);
  });

  it('merges overlapping stretches and lists none once the look-ahead has lapsed', async () => {
    const env = notNeededWorld();
    env.engine.bankStretches([
      { start: 0, end: 100, need: 185, duration: 100, begun: true },
      { start: 90, end: 190, need: 185, duration: 100, begun: false },
    ]);
    expect(env.handlers.onCurve.mock.lastCall[0].stretches).toEqual([{ startS: 0, endS: 190 }]);
    env.engine.bankStretches(null);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    env.setTime(1); // the next step is made on the video's own time update
    expect(env.handlers.onCurve.mock.lastCall[0]).toMatchObject({
      bankState: 'off',
      stretches: [],
    });
  });

  it('reports the link’s growth with no stretch ahead, and null when the window is unusable', () => {
    const none = notNeededWorld();
    none.engine.bankStretches([]);
    expect(none.handlers.onCurve.mock.lastCall[0]).toMatchObject({
      growth: null,
      bankState: 'off',
    });
    const env = notNeededWorld();
    made.links.at(-1).add({ rung: '480p', rate: 1328, film: 40, w: 10, d: 10 }); // w = d = 0.25: g = 1
    env.engine.bankStretches([]);
    expect(env.handlers.onCurve.mock.lastCall[0]).toMatchObject({ growth: 1, bankState: 'off' });
  });

  it('is optional: an engine without the handler runs the same', async () => {
    const env = world();
    delete env.handlers.onCurve;
    chooseCurve.mockReturnValue(NOT_NEEDED);
    expect(() => env.engine.bankStretches(STRETCH)).not.toThrow();
  });
});

describe('the record of the stretch list (onLookaheadHeld)', () => {
  const entry = (start, need, begun) => ({ start, end: start + 100, need, duration: 100, begun });

  it('says no stretch has begun while all are ahead, and which need the first merged stretch has', () => {
    const env = world();
    env.engine.bankStretches([entry(30, 200, false), entry(500, 900, false)]);
    expect(env.seen).toEqual([{ begun: false, stretch: { needS: 200, aheadS: 0, rung: '480p' } }]);
  });

  it('says one has begun, with what is left of it as the need', () => {
    const env = world();
    env.engine.bankStretches([{ start: 0, end: 60, need: 200, duration: 100, begun: true }]);
    expect(env.seen[0].begun).toBe(true);
    expect(env.seen[0].stretch.needS).toBe(160); // 200 less the 40 s already played
  });

  it('says one has begun when only one of several has', () => {
    const env = world();
    env.engine.bankStretches([
      { start: 0, end: 60, need: 200, duration: 100, begun: true },
      entry(500, 900, false),
    ]);
    expect(env.seen[0].begun).toBe(true);
  });

  it('records nothing for a null or an empty list', () => {
    const env = world();
    env.engine.bankStretches(null);
    env.engine.bankStretches([]);
    expect(env.seen).toEqual([]);
  });
});

describe('trust in the link inside a begun stretch (trust-the-link-plan.md)', () => {
  // A begun member of 100 s: its time inside is duration - end. The look-ahead's list is fed 1 ms before each 5 s step.
  const begunAt = (insideS) => [
    { start: 0, end: 100 - insideS, need: 300, duration: 100, begun: true },
  ];
  const lastCall = () => chooseCurve.mock.lastCall[0];
  // A fetch in a stretch at 480p (rate 1328): d 1 per 4 s of film is a growth of 3.
  const fetched = (over = {}) =>
    made.links[0].add({ rung: '480p', rate: 1328, film: 4, w: 0, d: 1, inStretch: true, ...over });
  const tick = async (env, insideS, { fetch = true, list = begunAt(insideS) } = {}) => {
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS - 1);
    if (fetch) fetched();
    env.engine.bankStretches(list);
    await vi.advanceTimersByTimeAsync(1);
  };
  // The list arrives and the first step follows on the engine's own 1 s timer, so the steps after it are 5 s apart on 1 s marks.
  const begin = async (insideS, options = {}) => {
    chooseCurve.mockReturnValue(NOT_NEEDED);
    const env = world(options);
    env.engine.bankStretches(begunAt(insideS));
    await vi.advanceTimersByTimeAsync(1000);
    return env;
  };
  // Three steps, the last with 30 s inside.
  const trustedWorld = async () => {
    const env = await begin(20);
    await tick(env, 25);
    await tick(env, 30);
    return env;
  };

  it('hands the curve trustBegun true and puts trusted on the step once the stretch is 30 s old and the link carries 480p', async () => {
    const env = await trustedWorld();
    expect(lastCall().trustBegun).toBe(true);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    env.setTime(1); // a step is emitted on the video's own time update
    expect(env.handlers.onCurve.mock.lastCall[0].trusted).toBe(true);
    readerAccepts(env);
  });

  it('is not trusted before 30 s inside, counted from the map', async () => {
    const env = await begin(19.9);
    await tick(env, 24.9);
    await tick(env, 29.9);
    expect(lastCall().trustBegun).toBe(false);
    await tick(env, 34.9);
    expect(lastCall().trustBegun).toBe(true);
  });

  it('measures growth on entries at 480p or above only, whatever their stretch tag: a 360p entry is ignored', async () => {
    const env = await begin(25);
    await tick(env, 30, { fetch: false });
    fetched({ rung: '360p', rate: 816 }); // a fast fetch below 480p: no 480p measure
    await tick(env, 35, { fetch: false });
    expect(lastCall().trustBegun).toBe(false);
    fetched({ inStretch: false }); // at 480p, tagged as a gap: still counts
    await tick(env, 40, { fetch: false });
    expect(lastCall().trustBegun).toBe(true);
  });

  it('trusts on the first step after a list that arrives with the train already 35 s inside, from a 480p fetch made before it', async () => {
    chooseCurve.mockReturnValue(NOT_NEEDED);
    const env = world();
    await armed(env, { held: 0 });
    loadThroughInner(env, 3, 2); // 480p, fetched through the engine's own loader: no list yet, so tagged as a gap
    expect(made.links[0].add.mock.calls.map((c) => [c[0].rung, c[0].inStretch])).toEqual([
      ['480p', false],
      ['480p', false],
      ['480p', false],
    ]);
    chooseCurve.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    env.engine.bankStretches(begunAt(35));
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    expect(chooseCurve).toHaveBeenCalled();
    expect(chooseCurve.mock.calls[0][0].trustBegun).toBe(true);
  });

  it('reads the begun member with the larger time inside: trust comes at 30 s by the larger one, not before', async () => {
    const two = (a, b) => [
      { start: 0, end: 100 - a, need: 300, duration: 100, begun: true },
      { start: 0, end: 100 - b, need: 300, duration: 100, begun: true },
    ];
    const env = await begin(0);
    await tick(env, 0, { list: two(12, 20) });
    await tick(env, 0, { list: two(17, 25) });
    expect(lastCall().trustBegun).toBe(false);
    await tick(env, 0, { list: two(22, 29.9) }); // the larger is 29.9
    expect(lastCall().trustBegun).toBe(false);
    await tick(env, 0, { list: two(27, 35) }); // the smaller is 27
    expect(lastCall().trustBegun).toBe(true);
  });

  it('reads the larger time inside whichever place it has in the list', async () => {
    const two = (a, b) => [
      { start: 0, end: 100 - a, need: 300, duration: 100, begun: true },
      { start: 0, end: 100 - b, need: 300, duration: 100, begun: true },
    ];
    const env = await begin(0);
    await tick(env, 0, { list: two(20, 12) });
    await tick(env, 0, { list: two(25, 17) });
    await tick(env, 0, { list: two(29.9, 22) }); // the larger, first, is 29.9
    expect(lastCall().trustBegun).toBe(false);
    await tick(env, 0, { list: two(35, 27) }); // the smaller, last, is 27
    expect(lastCall().trustBegun).toBe(true);
  });

  it('keeps a stopped train untrusted through a backward correction of the same member until 30 s of movement', async () => {
    const env = await begin(25);
    await tick(env, 30);
    expect(lastCall().trustBegun).toBe(true);
    await tick(env, 30); // the list frozen: the train stopped
    expect(lastCall().trustBegun).toBe(false);
    await tick(env, 29.8); // the fresh match is 0.2 s behind
    expect(lastCall().trustBegun).toBe(false);
    await tick(env, 59.7); // 29.9 s of movement
    expect(lastCall().trustBegun).toBe(false);
    await tick(env, 60.4);
    expect(lastCall().trustBegun).toBe(true);
  });

  it('raises the step gate to the ceiling’s level when trust turns on, and not before (the replayed start: gate at 352p)', async () => {
    const env = await begin(15, { fetched: 0 }); // the gate starts at the lowest level, 240p here
    chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling: '480p' });
    await tick(env, 20);
    await tick(env, 25);
    expect(lastCall().trustBegun).toBe(false);
    expect(env.hls.autoLevelCapping).toBe(0); // the gate holds hls.js down: untrusted, nothing changes for it
    await tick(env, 30);
    expect(lastCall().trustBegun).toBe(true);
    expect(env.hls.autoLevelCapping).toBe(2); // the 480p level, on that step: hls.js may pick 480p
  });

  it('keeps trust on 360p fetches alone once gained, more than 30 s after the last 480p fetch', async () => {
    const env = await begin(25);
    await tick(env, 30); // 480p fetches gain it
    expect(lastCall().trustBegun).toBe(true);
    for (let insideS = 35; insideS <= 70; insideS += 5) {
      await tick(env, insideS, { fetch: false });
      fetched({ rung: '360p', rate: 816 }); // good at its own rung (growth 3)
    }
    await tick(env, 75, { fetch: false });
    fetched({ rung: '360p', rate: 816 });
    // 36 s after the last 480p fetch, which has left the window: only 360p fetches are in it
    expect(lastCall().trustBegun).toBe(true);
  });

  it('does not gain trust on 360p fetches alone, over the same steps', async () => {
    const env = await begin(25);
    for (let insideS = 30; insideS <= 75; insideS += 5) {
      fetched({ rung: '360p', rate: 816 });
      await tick(env, insideS, { fetch: false });
      expect(lastCall().trustBegun).toBe(false);
    }
  });

  describe('the step gate (decision 5)', () => {
    const trustedAtLowGate = async () => {
      const env = await begin(15, { fetched: 0 });
      chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling: '480p' });
      await tick(env, 20);
      await tick(env, 25);
      await tick(env, 30);
      expect(env.hls.autoLevelCapping).toBe(2);
      return env;
    };

    it('raises it once: a step down by hls.js to 360p is not undone on the next steps while trust holds', async () => {
      const env = await trustedAtLowGate();
      env.hls.fetchLevel(2);
      env.hls.fetchLevel(1); // hls.js steps down: the gate follows to 360p
      expect(env.hls.autoLevelCapping).toBe(1);
      await tick(env, 35);
      await tick(env, 40);
      expect(lastCall().trustBegun).toBe(true);
      expect(env.hls.autoLevelCapping).toBe(1);
    });

    it('counts a null curve answer on the turn-on step for nothing: the raise comes on the next step that answers', async () => {
      const env = await begin(15, { fetched: 0 });
      chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling: '480p' });
      await tick(env, 20);
      await tick(env, 25);
      expect(env.hls.autoLevelCapping).toBe(0);
      chooseCurve.mockReturnValueOnce(null); // the step where trust would turn on: no link reading
      await tick(env, 30);
      expect(env.hls.autoLevelCapping).toBe(0); // unchanged
      await tick(env, 35);
      expect(lastCall().trustBegun).toBe(true);
      expect(env.hls.autoLevelCapping).toBe(2);
    });

    it('does not carry trust through null steps: an answer after them, with only lower rungs fetched in the window, is untrusted and the gate stays down', async () => {
      const env = await begin(15, { fetched: 0 });
      chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling: '480p' });
      await tick(env, 20);
      await tick(env, 25);
      chooseCurve.mockReturnValue(null);
      await tick(env, 30); // the 480p growth qualifies here, but the step gives no answer
      for (const insideS of [35, 40, 45, 50, 55, 60]) {
        fetched({ rung: '360p', rate: 816 });
        await tick(env, insideS, { fetch: false });
      }
      chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling: '480p' });
      fetched({ rung: '360p', rate: 816 });
      await tick(env, 65, { fetch: false }); // the 480p fetch of the null step is 35 s old
      expect(lastCall().trustBegun).toBe(false);
      expect(env.hls.autoLevelCapping).toBe(0);
    });

    it('raises it again when trust returns inside the stretch after a null look-ahead list', async () => {
      const env = await trustedAtLowGate();
      env.hls.fetchLevel(2);
      env.hls.fetchLevel(1); // the gate follows hls.js down to 360p
      await tick(env, 35, { list: null });
      await tick(env, 40, { list: begunAt(40) }); // the list is back: the first look after the lapse is untrusted
      await tick(env, 45);
      await tick(env, 50);
      expect(lastCall().trustBegun).toBe(true);
      expect(env.hls.autoLevelCapping).toBe(2);
    });

    it('raises it again when trust returns after a step with no stretch', async () => {
      const env = await trustedAtLowGate();
      env.hls.fetchLevel(2);
      env.hls.fetchLevel(1);
      await tick(env, 35, { list: [] });
      expect(env.hls.autoLevelCapping).toBe(1);
      await tick(env, 40);
      await tick(env, 45);
      await tick(env, 50);
      expect(lastCall().trustBegun).toBe(true);
      expect(env.hls.autoLevelCapping).toBe(2);
    });

    it('does not raise it when trust turns on with the bank on, nor later in that spell after the bank goes off', async () => {
      const env = await begin(15, { fetched: 0 });
      chooseCurve.mockReturnValue({ ...NOT_NEEDED, ceiling: '480p' });
      env.engine.bankOn({ levelAt: () => null, frontLevel: () => 0 });
      await tick(env, 20);
      await tick(env, 25);
      await tick(env, 30);
      expect(lastCall().trustBegun).toBe(true);
      env.engine.bankRelease(0); // the gate starts again at the level the bank fetched
      expect(env.hls.autoLevelCapping).toBe(0);
      await tick(env, 35);
      await tick(env, 40);
      expect(lastCall().trustBegun).toBe(true);
      expect(env.hls.autoLevelCapping).toBe(0);
    });

    it('raises it again when trust lapses and turns on afresh', async () => {
      const env = await trustedAtLowGate();
      env.hls.fetchLevel(2);
      env.hls.fetchLevel(1);
      await tick(env, 35, { fetch: false }); // 5 s since the last fetch: still trusted
      await tick(env, 40, { fetch: false }); // 10 s: lapses
      await tick(env, 45, { fetch: false });
      expect(lastCall().trustBegun).toBe(false);
      expect(env.hls.autoLevelCapping).toBe(1);
      await tick(env, 50); // a fresh 480p fetch: gained again
      expect(lastCall().trustBegun).toBe(true);
      expect(env.hls.autoLevelCapping).toBe(2);
    });
  });

  it('clears trust when a fetch at a lower rung grows under 0.5 at its own rung (0.49)', async () => {
    const env = await begin(25);
    await tick(env, 30);
    expect(lastCall().trustBegun).toBe(true);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS - 1);
    fetched({ rung: '360p', rate: 816, d: 2.69 }); // 1 / (2.69 / 4) - 1 = 0.487
    env.engine.bankStretches(begunAt(35));
    await vi.advanceTimersByTimeAsync(1);
    expect(lastCall().trustBegun).toBe(false);
  });

  it('is not trusted when the in-stretch growth is under 0.5', async () => {
    const env = await begin(25);
    await tick(env, 30, { fetch: false });
    fetched({ d: 3 }); // 1 / 0.75 - 1 = 0.33
    await tick(env, 35, { fetch: false });
    expect(lastCall().trustBegun).toBe(false);
  });

  it('is not trusted when no fetch completed in the last 10 s', async () => {
    const env = await trustedWorld();
    await tick(env, 35, { fetch: false }); // 5.001 s since the last fetch
    expect(lastCall().trustBegun).toBe(true);
    await tick(env, 40, { fetch: false }); // 10.001 s (the exact 10 s is in trustLink.test.js)
    expect(lastCall().trustBegun).toBe(false);
  });

  it('is cleared by a failed attempt of hls.js’s loader and comes back 30 s later', async () => {
    const env = await trustedWorld();
    const asked = request(env, 0);
    InnerLoader.last.callbacks.onError(
      { code: 500, text: 'x' },
      asked.loader.context,
      null,
      InnerLoader.last.stats,
    );
    await tick(env, 35);
    expect(lastCall().trustBegun).toBe(false);
    for (const insideS of [40, 45, 50, 55]) await tick(env, insideS);
    expect(lastCall().trustBegun).toBe(false); // 25 s on
    await tick(env, 60);
    expect(lastCall().trustBegun).toBe(true);
  });

  it('is not cleared by a seek, and not by the episode closing', async () => {
    const env = await trustedWorld();
    env.seekTo(500);
    await tick(env, 35);
    expect(lastCall().trustBegun).toBe(true);
    env.engine.bankStretches([]); // no stretch left closes the episode
    await tick(env, 40);
    await tick(env, 45);
    expect(lastCall().trustBegun).toBe(true);
  });

  it('is cleared when the look-ahead lapses', async () => {
    const env = await trustedWorld();
    await tick(env, 35, { list: null });
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
    env.setTime(1); // the next step is emitted on the video's own time update
    expect(env.handlers.onCurve.mock.lastCall[0]).toMatchObject({
      bankState: 'off',
      trusted: false,
    });
  });

  it('is not trusted when no stretch has begun', async () => {
    const env = await begin(0);
    const ahead = (start) => [{ start, end: start + 100, need: 300, duration: 100, begun: false }];
    await tick(env, 0, { list: ahead(20) });
    await tick(env, 0, { list: ahead(15) });
    await tick(env, 0, { list: ahead(10) });
    expect(lastCall().trustBegun).toBe(false);
  });
});
