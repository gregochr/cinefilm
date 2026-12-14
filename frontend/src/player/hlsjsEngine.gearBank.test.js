import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { LEVELS, RENDITIONS } from '../test/gearRig.js';
import { createGearMemory } from './gearMemory.js';
import { CURVE_EVERY_MS, RISE_EVERY_MS, startHlsJs } from './hlsjsEngine.js';

// The bank on the gear (gearing-plan.md, decisions 7 and 8; G4b), over a fake hls.js, the real bank (front, decider,
// store) on a fake server, and the real driver, search and link estimate. The modules are wrapped only to capture what
// the engine builds. The gear's own numbers are in gearDriver.bank.test.js; here is what the engine does with them.
const made = vi.hoisted(() => ({
  fronts: [],
  requests: [],
  stores: [],
  drivers: [],
  driverOptions: [],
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
vi.mock('./gearDriver.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createGearDriver: (options) => {
      const built = real.createGearDriver(options);
      made.drivers.push(built);
      made.driverOptions.push(options);
      return built;
    },
  };
});

const playlistUrl = (id) => `https://film.test/api/s/1/${id}/index.m3u8`;
const segUrl = (id, n) => `https://film.test/api/s/1/${id}/seg-${n}.ts`;
const LEVELS_WITH_URI = LEVELS.map((level, i) => ({
  ...level,
  uri: playlistUrl(RENDITIONS[i].id),
  details: {},
}));
const playlistText = () =>
  `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n${Array.from(
    { length: 400 },
    (_, i) => `#EXTINF:${(4).toFixed(3)},\nseg-${i}.ts`,
  ).join('\n')}\n#EXT-X-ENDLIST\n`;

class InnerLoader {
  static loads = [];
  constructor() {
    this.stats = { aborted: false, loaded: 0, total: 0, loading: { start: 0, first: 0, end: 0 } };
  }
  load(context, config, callbacks) {
    this.stats.loading.start = Date.now();
    this.context = context;
    this.callbacks = callbacks;
    InnerLoader.loads.push(this);
  }
  abort() {}
  destroy() {}
}
class WiringHls extends FakeHls {
  static DefaultConfig = { loader: InnerLoader };
}

function makeServer() {
  const server = { calls: [] };
  server.fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const call = { url, aborted: false };
      init.signal.addEventListener('abort', () => {
        call.aborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      });
      call.respond = (bytes) => {
        call.responded = true;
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
const answer = async (call, bytes) => {
  call.respond(bytes);
  await flush();
  call.end();
  await flush();
};
const answerPlaylists = async (env) => {
  for (let i = 0; i < 3; i += 1) {
    await flush();
    await answer(env.server.calls.at(-1), new TextEncoder().encode(playlistText()));
  }
};

const engines = [];
beforeEach(() => {
  FakeHls.reset();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  InnerLoader.loads = [];
  made.fronts.length = 0;
  made.requests.length = 0;
  made.stores.length = 0;
  made.drivers.length = 0;
  made.driverOptions.length = 0;
});
afterEach(() => {
  engines.splice(0).forEach((engine) => engine.destroy());
  vi.useRealTimers();
});

// A stretch from 60 s to 400 s ahead the link does not cross: with 470 s of film in hand R at r* is about 520 s, over
// hls.js's depth of 480 s, so the bank is needed (a stretch of 350 s is not: R is 470 s).
const LONG = [{ start: 60, end: 400, need: 0, duration: 340, begun: false }];

function world({ fillMarginS, levelRule = 'gear', levels = LEVELS_WITH_URI, shortBuffer } = {}) {
  const video = document.createElement('video');
  const state = { time: 0, ranges: [] };
  Object.defineProperty(video, 'currentTime', { get: () => state.time });
  Object.defineProperty(video, 'duration', { get: () => 7200 });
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
    ].map((name) => [name, vi.fn()]),
  );
  const memory = createGearMemory({ now: () => Date.now(), generation: () => 0 });
  const server = makeServer();
  const engine = startHlsJs({
    Hls: WiringHls,
    video,
    session: { masterUrl: '/m.m3u8', renditions: RENDITIONS },
    auto: true,
    startSeconds: 0,
    handlers,
    fetch: server.fetch,
    clock: () => Date.now(),
    gearMemory: memory,
    levelRule,
    ...(shortBuffer === undefined ? {} : { shortBuffer }),
    ...(fillMarginS === undefined ? {} : { fillMarginS }),
  });
  engines.push(engine);
  const hls = FakeHls.last;
  hls.manifest(levels, 2);
  return {
    engine,
    video,
    hls,
    handlers,
    server,
    state,
    memory,
    store: () => made.stores[0],
    front: () => made.fronts.at(-1),
    requests: () => made.requests.at(-1),
    setTime: (s) => {
      state.time = s;
      video.dispatchEvent(new Event('timeupdate'));
    },
    // `activeS` seconds of fragments at `kbps` (the estimate's own, after its cautions), ending now.
    // `stay`: the evidence is backdated and the clock stays, so what is waiting keeps its age.
    feed: (kbps, activeS = 200, { stay = false } = {}) => {
      const count = Math.ceil(activeS / 4);
      for (let i = 0; i < count; i += 1) {
        const endMs = Date.now() - (stay ? 4000 * i : 0);
        memory.supply.record({
          startMs: endMs - 4000,
          endMs,
          waitS: 0,
          transferS: 3.2,
          bytes: (kbps * 1000 * 4) / 8,
          cause: 'completed',
        });
        if (!stay) vi.setSystemTime(Date.now() + 4000);
      }
    },
  };
}

// hls.js asks for `sn` at `level`: the fragment with `abortRequests` as hls.js's, its loader built by the engine's.
function request(env, sn, level) {
  const frag = env.hls.abortable({
    sn,
    level,
    type: 'main',
    start: sn * 4,
    end: sn * 4 + 4,
    duration: 4,
  });
  env.hls.fragLoading(frag);
  const loader = new env.hls.config.fLoader(env.hls.config);
  frag.stats = loader.stats;
  frag.loader = loader; // hls.js's `abortRequests` aborts it
  const callbacks = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() };
  loader.load(
    {
      url: segUrl(RENDITIONS[level].id, sn),
      type: 'media-fragment',
      frag,
      responseType: 'arraybuffer',
      resetIV: false,
    },
    {},
    callbacks,
  );
  return { frag, loader, callbacks };
}

// The store holds 480p film from 0 to `count` fragments, and hls.js has all of it buffered.
function holdFilm(env, count) {
  for (let seq = 0; seq < count; seq += 1) {
    env.store().putSegment({
      seq,
      rung: '480p',
      start: seq * 4,
      end: seq * 4 + 4,
      bytes: new ArrayBuffer(10),
      timings: { start: 0, first: 1, end: 2 },
    });
  }
  env.state.ranges = [[0, count * 4]];
}

// The bank is on under the gear: a stretch ahead that needs it, the link at `kbps`, 472 s of film held and buffered.
async function turnedOn(env, { kbps = 3000, count = 118, list = LONG, activeS = 200 } = {}) {
  env.feed(kbps, activeS);
  env.engine.bankStretches(list);
  await flush();
  await answerPlaylists(env);
  holdFilm(env, count);
  env.setTime(5);
  await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
  await flush();
}

const segmentCalls = (env) => env.server.calls.slice(3).map((c) => c.url);
const gearRung = (env) => RENDITIONS[env.engine.gearSnapshot().level].id;

describe('the bank turns on under the gear', () => {
  it('never turns on with no usable estimate: the need is the gear’s, and it knows nothing yet', async () => {
    const env = world();
    env.engine.bankStretches(LONG);
    await flush();
    await answerPlaylists(env);
    holdFilm(env, 118);
    env.setTime(5);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);

    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('armed');
    expect(segmentCalls(env)).toEqual([]);
  });

  it('turns on when R at r* rises above hls.js’s depth, the front fetching the first film not held', async () => {
    const env = world();
    await turnedOn(env);

    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('on');
    expect(env.handlers.onCurve.mock.lastCall[0].requiredS).toBeGreaterThan(480);
    expect(env.handlers.onCurve.mock.lastCall[0].ceiling).toBeNull(); // the gear's rung is the front's: no ceiling caps Auto
    expect(segmentCalls(env)).toEqual([segUrl(gearRung(env), 118)]);
  });

  it('leaves hls.js’s depth alone with the short buffer asked for: the gear plans with 480 s', async () => {
    const env = world({ shortBuffer: true });
    const writes = [];
    let depth = env.hls.config.maxMaxBufferLength;
    Object.defineProperty(env.hls.config, 'maxMaxBufferLength', {
      get: () => depth,
      set: (v) => {
        writes.push(v);
        depth = v;
      },
      configurable: true,
    });
    // 560 s held and buffered, a stretch the link does not cross: the bank is on, with a held run that would be short.
    await turnedOn(env, {
      count: 140,
      list: [{ start: 60, end: 700, need: 0, duration: 640, begun: false }],
    });
    await vi.advanceTimersByTimeAsync(5000);

    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('on');
    expect(writes).toEqual([]);
    expect(env.handlers.onCurve.mock.lastCall[0]).not.toHaveProperty('hlsDepthS');
  });

  it('stays armed when R stays under the depth: a short stretch', async () => {
    const env = world();
    await turnedOn(env, { list: [{ start: 60, end: 350, need: 0, duration: 290, begun: false }] });

    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('armed');
    expect(segmentCalls(env)).toEqual([]);
  });

  it('hands the front R at r* at the stretch’s start, and no fill margin on top', async () => {
    const env = world({ fillMarginS: 5000 }); // a margin that would show at once
    await turnedOn(env);
    const update = vi.spyOn(env.requests(), 'update');

    await vi.advanceTimersByTimeAsync(1000); // the engine's tick hands the front its need

    const { need } = update.mock.lastCall[0];
    const { requiredS } = env.handlers.onCurve.mock.lastCall[0];
    expect(need).toBeCloseTo(requiredS, 6); // R at 60 s is the largest R in view here: no margin on top
  });

  it.each([
    [324, '240p'],
    [3000, null],
  ])(
    'fetches at the gear’s rung: with the lowest rung’s growth at 0 (a link of %i kbit/s) the front’s rung is the gear’s',
    async (kbps, expected) => {
      const env = world();
      await turnedOn(env, { kbps });

      expect(env.front().chosenRung()).toBe(gearRung(env));
      if (expected !== null) expect(gearRung(env)).toBe(expected);
    },
  );
});

// The plan is (360p, 480p) and the front is on 360p, in a minute that is not up: the film in hand now takes the gear's
// b-run, so the gear says 480p, and the front, which rises at most once a minute, stays where it is.
async function gearAheadOfFront(env, { waiting = false, on = false } = {}) {
  if (!on) await turnedOn(env);
  expect(env.front().chosenRung()).toBe('360p');
  if (waiting) request(env, 140, env.hls.loadLevel); // hls.js waits on the bank: the gear steers the front all the same
  holdFilm(env, 140);
  env.setTime(10);
  await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS);
  expect(gearRung(env)).toBe('480p');
}

describe('while the bank is on', () => {
  it('the gear writes neither the level nor the cap, and hls.js asks at the bank’s level: no bank-rung 503', async () => {
    const env = world();
    await turnedOn(env);
    const caps = env.hls.capWrites.length;
    await gearAheadOfFront(env, { on: true });

    expect(env.hls.capWrites).toHaveLength(caps);
    expect(env.hls.loadLevel).toBe(1); // the front's rung, 360p: the bank's, not the gear's 480p
    const asked = request(env, 140, env.hls.loadLevel); // the film after what is buffered, at the bank's level
    await answer(env.server.calls.at(-1), new Uint8Array(100));
    expect(asked.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(asked.callbacks.onError).not.toHaveBeenCalled();
  });

  it('counts the front’s film for the mix: the b-run starts at the front’s landing', async () => {
    const env = world();
    await turnedOn(env);
    expect(env.engine.gearSnapshot().phase).toBe('a');
    holdFilm(env, 140);

    await answer(env.server.calls.at(-1), new Uint8Array(100)); // the front's fetch lands

    expect(env.engine.gearSnapshot().phase).toBe('b');
    expect(gearRung(env)).toBe('480p');
  });
});

describe('the front’s landings and the mix', () => {
  it('are handed to the gear with the film and the rung they were fetched at', async () => {
    const env = world();
    await turnedOn(env); // the front fetches 118 at 360p
    const landed = vi.spyOn(made.drivers[0], 'onBankFetched');

    await answer(
      env.server.calls.findLast((c) => !c.responded && !c.aborted),
      new Uint8Array(100),
    );

    expect(landed).toHaveBeenCalledWith(4, '360p', 100); // the film, the rung and the bytes
  });
});

describe('a sealed front', () => {
  it('lands late without counting for the new bank’s mix: only the active bank’s own front does', async () => {
    const env = world();
    await turnedOn(env); // the front's fetch of 118 at 360p is in flight
    const old = env.server.calls.findLast((c) => !c.responded && !c.aborted);
    env.engine.bankStretches(null);
    const asked = request(env, 400, 1); // the first request not held releases: the old front finishes its fetch
    await flush();
    env.hls.fragBuffered(asked.frag);
    // A new bank turns on before the old fetch lands.
    env.engine.bankStretches(LONG);
    await flush();
    for (let i = 0; i < 3; i += 1) {
      await flush();
      const playlist = env.server.calls.find((c) => c.url.endsWith('.m3u8') && !c.responded);
      if (playlist) await answer(playlist, new TextEncoder().encode(playlistText()));
    }
    holdFilm(env, 118);
    env.setTime(5);
    await vi.advanceTimersByTimeAsync(2000); // inside the old fetch's 10 s first-byte limit
    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('on');
    expect(made.requests).toHaveLength(2);
    const landed = vi.spyOn(made.drivers[0], 'onBankFetched');

    await answer(old, new Uint8Array(100)); // the old front's fetch lands

    expect(landed).not.toHaveBeenCalled();
  });
});

describe('the rise of the front’s rung', () => {
  it('is at most once a minute: the gear’s b-run waits for the minute since the bank turned on, and a fall does not', async () => {
    const env = world({ fillMarginS: 5000 }); // a margin that would show at once, on the top banked rung
    await gearAheadOfFront(env, { waiting: true });
    expect(env.front().chosenRung()).toBe('360p'); // the minute is not up
    const update = vi.spyOn(env.requests(), 'update');

    await vi.advanceTimersByTimeAsync(RISE_EVERY_MS);

    expect(env.front().chosenRung()).toBe('480p');
    const { need } = update.mock.lastCall[0];
    expect(need).toBeGreaterThan(0);
    expect(need).toBeLessThan(2000); // R at r*, and no fill margin on the front at the top banked rung
  });
});

const secondsOf = async (env, seconds) => {
  for (let s = 0; s < seconds; s += 1) {
    env.setTime(env.state.time + 1);
    await vi.advanceTimersByTimeAsync(1000);
  }
};

describe('the front’s need', () => {
  it('is R at the next stretch’s start, not the largest R in view: under it, and what the front is handed', async () => {
    const env = world();
    // A short stretch now and a long one later: the film needed at the first is under what the second needs.
    await turnedOn(env, {
      list: [
        { start: 60, end: 100, need: 0, duration: 40, begun: false },
        { start: 1500, end: 2000, need: 0, duration: 500, begun: false },
      ],
    });
    const update = vi.spyOn(env.requests(), 'update');

    await vi.advanceTimersByTimeAsync(1000);

    const { need } = update.mock.lastCall[0];
    const { requiredS } = env.handlers.onCurve.mock.lastCall[0];
    expect(requiredS).toBeCloseTo(680.432, 3); // the keep and the second stretch's 500 dead seconds, and a fragment
    expect(need).toBeCloseTo(220.432, 3); // R at 60 s: the keep, the first stretch's 40 dead seconds, and a fragment
  });
});

describe('the search’s depth', () => {
  it('is hls.js’s until the bank can cover its buffer: film the store does not hold keeps the plan on hls.js’s depth', async () => {
    const env = world();
    env.feed(3000);
    env.engine.bankStretches([{ start: 60, end: 560, need: 0, duration: 500, begun: false }]);
    await flush();
    await answerPlaylists(env);
    env.state.ranges = [[0, 470]]; // hls.js holds 470 s and the bank none of it: L is long
    env.setTime(0);
    for (let i = 0; i < 12; i += 1) {
      await vi.advanceTimersByTimeAsync(1000); // the playhead stays: the film in hand is 470 s
      env.setTime(0);
    }

    expect(gearRung(env)).toBe('240p');
  });
});

describe('a video that is paused or stalled', () => {
  it('has the bank turned on all the same: the curve step runs the gear’s step, and no timeupdate comes', async () => {
    const env = world();
    env.feed(3000);
    env.engine.bankStretches(LONG);
    await flush();
    await answerPlaylists(env);
    holdFilm(env, 118);

    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 3);

    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('on');
  });
});

describe('the gear’s rung reaches the front at once', () => {
  it('on a fall at the gear’s step, with no curve step between: a seek makes the step with the clock where it is', async () => {
    const env = world();
    await turnedOn(env, { count: 140 }); // the front needs nothing more: no fetch of its own is in flight
    expect(env.front().chosenRung()).not.toBe('240p');
    env.state.ranges = [[0, 100]];
    env.store().dropAfter(100);
    env.feed(20, 120, { stay: true });

    env.video.dispatchEvent(new Event('seeking'));

    expect(env.front().chosenRung()).toBe('240p');
  });
});

describe('turning off', () => {
  it('is after twelve steps in a row that need less than a minute under the depth: a quiet minute, not two', async () => {
    const env = world();
    await turnedOn(env);
    const update = vi.spyOn(env.requests(), 'update');
    env.engine.bankStretches([{ start: 60, end: 200, need: 0, duration: 140, begun: false }]); // R falls to 325 s

    await secondsOf(env, 50);
    expect(update.mock.lastCall[0].need).toBeGreaterThan(0); // ten steps: still on

    await secondsOf(env, 25);
    expect(update.mock.lastCall[0].need).toBe(0); // fifteen: off, the front is told it needs nothing
  });
});

describe('a second episode', () => {
  it('starts with no need left over: R between 420 s and 480 s does not turn the bank on again', async () => {
    const env = world();
    await turnedOn(env); // needed: R is 522 s
    env.engine.bankStretches(null);
    const asked = request(env, 400, 1); // not held: the first request releases and closes the episode
    await flush();
    env.hls.fragBuffered(asked.frag); // and it lands, so nothing of hls.js's is in flight
    // A stretch whose R, 472 s, is under the depth but not a minute under: it keeps a bank that is on, never starts one.
    vi.setSystemTime(Date.now() + 5000); // the gear's step is due: the first curve step plans on this stretch
    env.engine.bankStretches([{ start: 60, end: 300, need: 0, duration: 240, begun: false }]);
    await flush();
    await answerPlaylists(env);
    holdFilm(env, 118);
    env.setTime(5);
    await vi.advanceTimersByTimeAsync(CURVE_EVERY_MS * 2);

    expect(made.requests).toHaveLength(2); // a new episode
    expect(env.handlers.onCurve.mock.lastCall[0].bankState).toBe('armed');
  });
});

describe('the bank turning off', () => {
  async function turningOff() {
    const env = world();
    await turnedOn(env);
    env.engine.bankStretches(null);
    env.handlers.onBankRungChange.mockClear();
    return env;
  }

  it('leaves the front’s rung alone: the gear’s fall is not steered into a front that is finishing', async () => {
    const env = await turningOff();

    await collapse(env, 30);
    await secondsOf(env, 6);

    expect(env.handlers.onBankRungChange).not.toHaveBeenCalled();
    expect(env.requests().chosenRung()).toBe('360p');
  });

  it('counts no landing of the closed episode’s front for the mix: a landing after the release writes nothing', async () => {
    const env = world();
    await turnedOn(env); // the front's fetch in flight is at 360p, the gear's rung
    env.engine.bankStretches(null);
    request(env, 400, 1); // the first request not held releases: the gear's level and cap are written
    await flush();
    expect(env.hls.manualLevel).toBe(1);
    const writes = env.hls.writes.length;
    env.state.ranges = [[0, 20]]; // the film in hand falls under 45 s, with no step to see it
    env.store().dropAfter(20);

    await answer(env.server.calls.at(-1), new Uint8Array(100)); // the finishing front's fetch lands

    expect(env.hls.writes).toHaveLength(writes);
    expect(env.engine.gearSnapshot().safety).toBe(false); // its landing is no business of the gear's
  });
});

describe('the release', () => {
  it('is the plan’s pick at that moment, not the rung last chosen, and the mix moves with it', async () => {
    const env = world();
    await turnedOn(env); // the a-run: the gear says 360p
    expect(env.engine.gearSnapshot()).toMatchObject({ level: 1, phase: 'a' });
    holdFilm(env, 140); // film in hand for the b-run, with no step between: the pick is 480p
    env.engine.bankStretches(null);

    request(env, 400, 1);
    await flush();

    expect(env.hls.manualLevel).toBe(2);
    expect(env.hls.autoLevelCapping).toBe(2);
    expect(env.engine.gearSnapshot()).toMatchObject({ level: 2, phase: 'b' });
  });

  it('writes nothing for a pick whose playlist hls.js does not hold, and the next landing writes it', async () => {
    const env = world();
    await turnedOn(env);
    holdFilm(env, 140); // the pick is 480p
    delete env.hls.levels[2].details; // hls.js never loaded 480p's playlist
    env.engine.bankStretches(null);
    const bankLevel = env.hls.manualLevel;
    const writes = env.hls.writes.length;

    request(env, 400, 1);
    await flush();

    expect(env.hls.writes).toHaveLength(writes);
    expect(env.hls.manualLevel).toBe(bankLevel);

    env.hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag: { sn: 400, level: 1, type: 'main', duration: 4, stats: { loaded: 1 } },
      part: null,
      payload: new ArrayBuffer(0),
      networkDetails: null,
    });
    expect(env.hls.writes.slice(writes)).toEqual([
      { kind: 'cap', value: 2 },
      { kind: 'level', value: 2 },
    ]);
  });

  it('writes the gear’s level and its cap, never -1', async () => {
    const env = world();
    await gearAheadOfFront(env); // the gear says 480p, the bank holds hls.js on 360p
    const before = env.hls.writes.length;

    env.engine.bankStretches(null); // the look-ahead lapses: turning off, held film is still answered
    request(env, 400, 1); // a fragment that is not held: the first request releases
    await flush();

    const written = env.hls.writes.slice(before);
    expect(written).toEqual([
      { kind: 'cap', value: 2 },
      { kind: 'level', value: 2 },
    ]);
    expect(env.hls.manualLevel).toBe(2);
  });
});

// The film in hand falls to 85 s (a seek's worth of the held film is gone) and the link to 20 kbit/s, over the last 36 s:
// a fragment of the front's at 360p has 2,808 kbit to come, over 85 - 20 s, and the lowest rung (the safety rung) is
// cheaper to fetch. The clock stays, so a fragment already waiting keeps its age.
// `fn` called first, then what the fake's `abortRequests` does (the loader's cancel included).
const callThrough = (mock, fn) => {
  const real = mock.getMockImplementation();
  mock.mockImplementation((...args) => {
    fn();
    return real(...args);
  });
};

async function collapse(env, keepS = 100, { slow = true } = {}) {
  env.state.ranges = [[0, Math.min(100, keepS)]];
  env.store().dropAfter(keepS);
  vi.setSystemTime(Date.now() + 5000); // the gear's next step is due: it plans on what has happened
  if (slow) env.feed(20, 120, { stay: true });
  env.setTime(10);
}

describe('the abandon with the bank on', () => {
  async function spied(env) {
    const calls = [];
    const requests = env.requests();
    const real = requests.restartAt;
    const restart = vi.spyOn(requests, 'restartAt').mockImplementation((...args) => {
      calls.push('restart');
      return real(...args);
    });
    const trigger = env.hls.trigger;
    env.hls.trigger = vi.fn((event, data) => {
      calls.push('event');
      return trigger(event, data);
    });
    return { calls, restart };
  }

  it('while hls.js waits on sn: one server request at the safety rung, and the abort and event come before it lands', async () => {
    const env = world();
    await turnedOn(env);
    env.state.ranges = [[0, 100]];
    env.store().dropAfter(100); // the film hls.js plays on to is gone: it asks for 25, and the front goes there at 360p
    const { calls, restart } = await spied(env);
    const asked = request(env, 25, 1);
    callThrough(asked.frag.abortRequests, () => calls.push('abort'));
    await flush();
    const before = env.server.calls.length;
    await collapse(env);

    await secondsOf(env, 6);

    expect(restart).toHaveBeenCalledTimes(1);
    expect(restart).toHaveBeenCalledWith(25, '240p');
    expect(calls).toEqual(['restart', 'abort', 'event']);
    expect(env.hls.trigger).toHaveBeenCalledWith(
      FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED,
      expect.objectContaining({ frag: asked.frag }),
    );
    expect(env.hls.loadLevel).toBe(0); // `holdBankLevelAt` names the safety rung
    const fresh = env.server.calls.slice(before).filter((c) => c.url === segUrl('240p', 25));
    expect(fresh).toHaveLength(1);
    expect(fresh[0].aborted).toBe(false); // still on its way: nothing has landed
    expect(asked.callbacks.onAbort).toHaveBeenCalledTimes(1); // the loader's own cancel: hls.js is aborted, not timed out
    expect(asked.callbacks.onTimeout).not.toHaveBeenCalled();

    // hls.js asks again at the safety level and waits on that fetch: no bank-rung 503.
    const again = request(env, 25, 0);
    await answer(fresh[0], new Uint8Array(100));
    expect(again.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(again.callbacks.onError).not.toHaveBeenCalled();
    expect(env.server.calls.filter((c) => c.url === segUrl('240p', 25))).toHaveLength(1);
  });

  it('while hls.js is answered from held film: the front is restarted and hls.js’s load is left untouched', async () => {
    const env = world();
    await turnedOn(env); // the front is fetching 118 at 360p, ahead of everything hls.js has
    const { restart } = await spied(env);
    await collapse(env);
    const levelWrites = env.hls.levelWrites.length;
    const held = request(env, 3, 2); // held film: answered from the bank, nothing waits
    await flush();

    await secondsOf(env, 6);

    expect(restart).toHaveBeenCalledTimes(1);
    expect(restart).toHaveBeenCalledWith(118, '240p');
    expect(held.frag.abortRequests).not.toHaveBeenCalled();
    expect(env.hls.trigger).not.toHaveBeenCalledWith(
      FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED,
      expect.anything(),
    );
    expect(env.hls.levelWrites).toHaveLength(levelWrites);
    expect(env.server.calls.filter((c) => c.url === segUrl('240p', 118))).toHaveLength(1);
  });

  it('while hls.js waits on a boundary copy: no restart and no timeout while it is in flight, its next fetch at the safety rung once it lands', async () => {
    const env = world();
    await turnedOn(env); // 0 to 117 held at 480p, the front fetching 118 at 360p
    await answer(env.server.calls.at(-1), new Uint8Array(100)); // it lands: 117's copy at 360p falls due
    await flush();
    const copy = env.server.calls.at(-1);
    expect(copy.url).toBe(segUrl('360p', 117));
    env.setTime(440); // 32 s in hand
    const { restart } = await spied(env);
    const asked = request(env, 117, 1); // hls.js at 360p asks for 117, held at 480p: it waits on the boundary copy
    vi.setSystemTime(Date.now() + 5000);
    env.feed(20, 120, { stay: true });

    await secondsOf(env, 4);

    expect(env.front().boundaryFetching()).toEqual({ seq: 117, rung: '360p' });
    expect(restart).not.toHaveBeenCalled();
    expect(asked.frag.abortRequests).not.toHaveBeenCalled();
    expect(asked.callbacks.onTimeout).not.toHaveBeenCalled();
    expect(asked.callbacks.onAbort).not.toHaveBeenCalled();

    await answer(copy, new Uint8Array(100)); // the copy is answered: hls.js's wait ends with it
    expect(asked.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    await secondsOf(env, 6);

    // The abandon was held back, not lost: the front's rung was set meanwhile, so its next fetch is already at the
    // safety rung and there is nothing to restart.
    expect(restart).not.toHaveBeenCalled();
    expect(env.server.calls.filter((c) => c.url === segUrl('240p', 119))).toHaveLength(1);
  });

  it('in a rung-boundary gap there is no abandon: the front’s rung is set for its next fetch and hls.js’s wait is left alone', async () => {
    const env = world();
    await turnedOn(env); // 0 to 117 held at 480p
    env.store().putSegment({
      seq: 25,
      rung: '360p',
      start: 100,
      end: 104,
      bytes: new ArrayBuffer(10),
      timings: { start: 0, first: 1, end: 2 },
    });
    const { restart } = await spied(env);
    const asked = request(env, 24, 1); // 24 is held at 480p and 25 at 360p: a gap of one, fetched at 360p
    await flush();
    expect(env.server.calls.filter((c) => c.url === segUrl('360p', 24))).toHaveLength(1);

    await collapse(env, 104);
    await secondsOf(env, 6);

    expect(restart).not.toHaveBeenCalled();
    expect(asked.frag.abortRequests).not.toHaveBeenCalled();
    expect(env.hls.trigger).not.toHaveBeenCalledWith(
      FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED,
      expect.anything(),
    );
    expect(asked.callbacks.onTimeout).not.toHaveBeenCalled();
    expect(asked.callbacks.onError).not.toHaveBeenCalled();
    expect(asked.callbacks.onAbort).not.toHaveBeenCalled();
    expect(env.requests().chosenRung()).toBe('240p'); // for its next fetch
  });

  describe('its guards, each on its own', () => {
    it('hls.js’s fragment is aborted only while it waits on the bank: with its wait gone the front is restarted and nothing is aborted', async () => {
      const env = world();
      await turnedOn(env);
      const { restart } = await spied(env);
      const asked = request(env, 118, env.hls.loadLevel); // the front's own fetch: same sn
      asked.loader.abort(); // hls.js's wait ends (no event: its fragment is still the one in flight)
      await collapse(env);

      await secondsOf(env, 6);

      expect(restart).toHaveBeenCalledTimes(1);
      expect(asked.frag.abortRequests).not.toHaveBeenCalled();
      expect(env.hls.trigger).not.toHaveBeenCalledWith(
        FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED,
        expect.anything(),
      );
    });

    it('hls.js’s fragment is aborted only when it is the fetch restarted: another sn is left alone', async () => {
      const env = world();
      await turnedOn(env);
      const { restart } = await spied(env);
      request(env, 118, env.hls.loadLevel); // hls.js waits on 118
      const other = env.hls.abortable({ sn: 119, level: 1, type: 'main', start: 476, duration: 4 });
      env.hls.fragLoading(other); // and its fragment in flight is another (a stale event)
      await collapse(env);

      await secondsOf(env, 6);

      expect(restart).toHaveBeenCalledTimes(1);
      expect(other.abortRequests).not.toHaveBeenCalled();
    });

    it('is not made with the bank releasing: hls.js waits, the bank is off by the gear’s rule, and no second request starts', async () => {
      const env = world();
      await turnedOn(env);
      const { restart } = await spied(env);
      const asked = request(env, 118, env.hls.loadLevel); // hls.js waits on the front's fetch
      env.engine.bankStretches([]); // no stretch left: the need is gone, and at the next curve step the bank is off
      vi.setSystemTime(Date.now() + 5000);
      env.setTime(10);
      const requests = env.server.calls.length;

      await collapse(env, 30);

      expect(restart).not.toHaveBeenCalled();
      expect(asked.frag.abortRequests).not.toHaveBeenCalled();
      expect(env.hls.trigger).not.toHaveBeenCalled();
      expect(env.server.calls).toHaveLength(requests);
    });

    it('is not made with the bank turning off, whatever hls.js waits on: no restart, no abort, no event', async () => {
      const env = world();
      await turnedOn(env);
      const { restart } = await spied(env);
      const asked = request(env, 118, env.hls.loadLevel); // hls.js waits on the front's fetch
      env.engine.bankStretches(null); // turning off
      await collapse(env, 30);

      await secondsOf(env, 6);

      expect(restart).not.toHaveBeenCalled();
      expect(asked.frag.abortRequests).not.toHaveBeenCalled();
      expect(env.hls.trigger).not.toHaveBeenCalledWith(
        FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED,
        expect.anything(),
      );
      expect(env.hls.trigger).not.toHaveBeenCalled();
    });

    it('is not made with the bank turning off: the front’s fetch is not judged', async () => {
      const env = world();
      await turnedOn(env);
      const { restart } = await spied(env);
      env.engine.bankStretches(null); // turning off
      await collapse(env, 30); // 25 s in hand and a dead link: the lowest rung is the safety rung

      await secondsOf(env, 6);

      expect(restart).not.toHaveBeenCalled();
    });
  });

  describe('the age of the front’s fetch', () => {
    // The film in hand falls to 100 s, the front's fetch of 118 lands and it starts 119 at 360p; the link then goes slow.
    async function slowAfter(ageS) {
      const env = world();
      await turnedOn(env);
      const { restart } = await spied(env);
      env.state.ranges = [[0, 100]];
      env.store().dropAfter(100);
      await vi.advanceTimersByTimeAsync(4500);
      await answer(
        env.server.calls.findLast((c) => !c.responded && !c.aborted),
        new Uint8Array(100),
      );
      await vi.advanceTimersByTimeAsync(ageS * 1000); // 119 is this old
      env.feed(20, 120, { stay: true });
      env.setTime(10);
      return restart;
    }

    it('is not abandoned under 4 s old, however slow the link', async () => {
      expect(await slowAfter(1)).not.toHaveBeenCalled();
    });

    it('is abandoned at 4 s or more', async () => {
      expect(await slowAfter(4.5)).toHaveBeenCalledTimes(1);
    });
  });

  describe('the front’s own progress', () => {
    // The front's fetch of 118 at 360p is 351,000 bytes (2,808 kbit) and 85 s of film are in hand: its bytes so far, and
    // the time since its first byte, tell a fetch that is nearly done from one that has stalled.
    async function fetchWith(bytes, { slow }) {
      const env = world();
      await turnedOn(env);
      const { restart } = await spied(env);
      env.server.calls.findLast((c) => !c.responded && !c.aborted).respond(new Uint8Array(bytes));
      await flush();
      await collapse(env, 100, { slow }); // 5 s on: the first byte is that old
      return { env, restart };
    }

    it('is not abandoned when it is well under way on a poor link: its bytes so far are most of it', async () => {
      const { restart } = await fetchWith(340_000, { slow: true });

      expect(restart).not.toHaveBeenCalled();
    });

    it('is abandoned when it has stalled after its first byte though the link is good: its own rate is a trickle', async () => {
      const { restart } = await fetchWith(1000, { slow: false });

      expect(restart).toHaveBeenCalledTimes(1);
    });
  });

  describe('the rung the front restarts at', () => {
    // A rise to 480p started a 480p fetch; the gear then fell to 240p and the front was steered down at once (a fall applies
    // to the next fetch). Inside the minute the gear names 360p for the slow 480p fetch: the rise gate refuses the rise,
    // so the front still wants 240p, and hls.js is asked again at 240p, the front's own. The driver reaches this state only
    // through a fall, a partial recovery and a slow 480p fetch together, which no engine setup here makes steadily: the
    // test calls the engine's `bankAbandon` with the state the rise gate leaves (the driver's side is in gearDriver.bank.test.js).
    async function namedAt360WithFrontAt240({ held240 }) {
      const env = world();
      await turnedOn(env);
      env.front().start({ seq: 119, rung: '480p' }); // a fetch at 480p, as after a rise
      await flush();
      expect(env.front().position()).toEqual({ seq: 119, rung: '480p' });
      const { restart } = await spied(env);
      const asked = request(env, 119, env.hls.loadLevel); // hls.js waits on the front's fetch
      env.requests().setRung('240p');
      expect(env.front().position().rung).toBe('480p'); // the fetch in flight stays at 480p
      if (!held240) delete env.hls.levels[0].details;
      made.driverOptions[0].bankAbandon({ sn: 119, level: 1, flying: asked.frag });
      return { env, restart, asked };
    }

    it('is checked for its playlist: 240p’s not held, so nothing is restarted, aborted or told', async () => {
      const { env, restart, asked } = await namedAt360WithFrontAt240({ held240: false });

      expect(restart).not.toHaveBeenCalled();
      expect(asked.frag.abortRequests).not.toHaveBeenCalled();
      expect(env.hls.trigger).not.toHaveBeenCalled();
      expect(asked.callbacks.onTimeout).not.toHaveBeenCalled();
    });

    it('is the front’s own when it is lower: with 240p’s playlist held the abandon goes to 240p', async () => {
      const { env, restart, asked } = await namedAt360WithFrontAt240({ held240: true });

      expect(restart).toHaveBeenCalledWith(119, '240p');
      expect(env.hls.loadLevel).toBe(0); // hls.js asks again at 240p
      expect(asked.frag.abortRequests).toHaveBeenCalledTimes(1);
      expect(env.hls.trigger).toHaveBeenCalledTimes(1);
    });
  });

  it('gives the slow fetch to the link estimate as abandoned evidence, not as an ordinary abort', async () => {
    const env = world();
    const record = vi.spyOn(env.memory.supply, 'record');
    await turnedOn(env);
    const { restart } = await spied(env);
    await collapse(env);

    await secondsOf(env, 6);

    expect(restart).toHaveBeenCalledTimes(1);
    const causes = record.mock.calls.map(([attempt]) => attempt.cause);
    expect(causes.filter((cause) => cause === 'abandoned')).toHaveLength(1);
    expect(causes).not.toContain('aborted');
  });

  it('a slow fetch that lands while hls.js waits on it, with a step due, is not restarted: the front is final before the gear steps', async () => {
    const env = world();
    await turnedOn(env); // the front fetches 118 at 360p
    const { restart } = await spied(env);
    const asked = request(env, 118, env.hls.loadLevel); // hls.js waits on it
    env.state.ranges = [[0, 30]];
    env.store().dropAfter(30); // 25 s in hand
    env.feed(20, 120, { stay: true });
    vi.setSystemTime(Date.now() + 5000); // the gear's step is due at the landing, with no timeupdate before it
    const fetch118 = env.server.calls.findLast((c) => !c.responded && !c.aborted);
    expect(fetch118.url).toBe(segUrl('360p', 118));

    await answer(fetch118, new Uint8Array(100));

    expect(asked.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(restart).not.toHaveBeenCalled();
    expect(env.server.calls.filter((c) => c.url.includes('seg-118'))).toHaveLength(1);
    // The front is at its next segment, and what is in flight is what it says is.
    expect(env.front().fetching()).toBe(119);
    const inFlight = env.server.calls.filter((c) => !c.responded && !c.aborted);
    expect(inFlight.map((c) => c.url.match(/seg-(\d+)/)[1])).toEqual(['119']);
  });

  it('with no playlist held at or below the safety rung: no abandon, no restart, the front’s rung set, no timeout to hls.js', async () => {
    const env = world();
    await turnedOn(env);
    env.state.ranges = [[0, 100]];
    env.store().dropAfter(100);
    delete env.hls.levels[0].details; // hls.js never loaded 240p's playlist
    const { restart } = await spied(env);
    const start = vi.spyOn(env.front(), 'start');
    const asked = request(env, 25, 1);
    await flush();
    await collapse(env);
    const startsBefore = start.mock.calls.length;

    await secondsOf(env, 8);

    expect(restart).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(startsBefore);
    expect(asked.frag.abortRequests).not.toHaveBeenCalled();
    expect(env.hls.trigger).not.toHaveBeenCalledWith(
      FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED,
      expect.anything(),
    );
    expect(asked.callbacks.onTimeout).not.toHaveBeenCalled();
    expect(env.requests().chosenRung()).toBe('240p'); // for its next fetch
  });
});
