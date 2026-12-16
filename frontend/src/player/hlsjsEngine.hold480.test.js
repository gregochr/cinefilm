import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { HOLD_CHECK_MS, startHlsJs } from './hlsjsEngine.js';
import { HEALTHY_MS } from './stepGate.js';

// The 480p tier of the floor hold (docs/engineering/hold-480p-plan.md) on a fake hls.js: the tier's own arm and
// release at the 480p level's peak, the floor it writes, how a re-bank needs and keeps the tier of its own level,
// and what resets both tiers. The 360p hold's own behaviour is in hlsjsEngine.test.js.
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

const PEAK_360 = 816_000;
const PEAK_480 = 1_328_000;
const rung = (id, height, bitrate, copy = false) => ({ id, height, bitrate, copy });
const held = [
  rung('240p', 240, 364_000),
  rung('360p', 360, PEAK_360),
  rung('480p', 480, PEAK_480),
  rung('720p', 720, 3_128_000),
];
const levelsOf = (rungs) => rungs.map(({ height, bitrate }) => ({ height, bitrate }));

// One fragment loaded at `kbps` timed from loading.start (what the hold reads).
const stats = (kbps) => ({
  loaded: kbps * 125,
  retry: 0,
  loading: { start: 0, first: 0, end: 1000 },
});
const FAST = 20_000;
// A fragment whose first byte came late: 4,800 kbit/s from the first byte (the re-bank's headroom), 48 kbit/s
// from loading.start (what arms the hold).
const lateFirstByte = { loaded: 6000, retry: 0, loading: { start: 0, first: 990, end: 1000 } };
const OWN_FLUSH = { start: 300, end: Infinity };
const curveSays = (ceiling) => ({ ceiling, needed: false, frontNeed: 0, curve: [] });
const stretch = { start: 5000, end: 5100, need: 300, duration: 100, begun: false };

function world(rungs, { auto = true } = {}) {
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
    auto,
    startSeconds: 0,
    handlers,
    now: () => t,
    clock: () => t,
    fetch: () => new Promise(() => {}),
  });
  engines.push(engine);
  const hls = FakeHls.last;
  const env = {
    engine,
    handlers,
    video,
    hls,
    flushes: [],
    tick: () => video.dispatchEvent(new Event('timeupdate')),
    advance: (ms) => (t += ms),
    setClock: (ms) => (t = ms),
    setAhead: (s) => (state.ahead = s),
    floor: () => hls.config.minAutoBitrate,
  };
  hls.trigger.mockImplementation((event, data) => env.flushes.push({ event, data }));
  return env;
}
const engines = [];
afterEach(() => engines.splice(0).forEach((engine) => engine.destroy()));

// Records every write of the floor from now on.
function watchFloor(env) {
  const writes = [];
  let value = env.floor();
  Object.defineProperty(env.hls.config, 'minAutoBitrate', {
    get: () => value,
    set: (v) => {
      value = v;
      writes.push(v);
    },
  });
  return writes;
}

// hls.js on `fetched` with a fast link and `ahead` seconds in hand.
function engage(env, { fetched = 2, ahead = 480, ladder = held } = {}) {
  env.hls.manifest(levelsOf(ladder), 3);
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

// Banked at `level`, the cap one above, hls.js already fetching `fetched`: a re-bank may start at the next tick.
function ready(env, level, { fetched = level + 1, ladder = held, rates = stats(FAST) } = {}) {
  env.hls.manifest(levelsOf(ladder), level);
  env.hls.fetchLevel(level);
  for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(rates);
  env.advance(HEALTHY_MS);
  env.hls.fragLoaded(rates);
  bank(env, level);
  env.setAhead(480);
  env.hls.fetchLevel(fetched);
}

describe('the 480p tier engages', () => {
  it('writes the 480p level’s bitrate when hls.js fetches 480p with a deep bank on a fast link', () => {
    const env = world(held);
    engage(env, { fetched: 2 });
    expect(env.floor()).toBe(PEAK_480);
  });

  it('writes the 360p level’s while hls.js fetches 360p: the 480p tier needs its own level fetched', () => {
    const env = world(held);
    engage(env, { fetched: 1 });
    expect(env.floor()).toBe(PEAK_360);
  });

  it('engages with hls.js fetching 720p, above 480p', () => {
    const env = world(held);
    engage(env, { fetched: 3 });
    expect(env.floor()).toBe(PEAK_480);
  });

  it('writes 360p’s while the curve caps under 480p, and 480p’s again when it is lifted', () => {
    const env = world(held);
    env.engine.bankStretches([stretch]);
    engage(env, { fetched: 2 });
    expect(env.floor()).toBe(PEAK_480);
    chooseCurve.mockReturnValue(curveSays('360p'));
    env.advance(5000);
    env.tick();
    expect(env.hls.autoLevelCapping).toBe(1);
    expect(env.floor()).toBe(PEAK_360);
    chooseCurve.mockReturnValue(curveSays('480p'));
    env.advance(5000);
    env.tick();
    expect(env.floor()).toBe(PEAK_480);
  });

  it('writes 360p’s in the same call that lowers the cap below 480p', () => {
    const env = world(held);
    env.engine.bankStretches([stretch]);
    engage(env, { fetched: 2 });
    const writes = watchFloor(env);
    chooseCurve.mockReturnValue(curveSays('360p'));
    env.advance(5000);
    env.tick();
    expect(writes).toEqual([PEAK_360]);
  });
});

describe('the 480p tier arms at the 480p level’s peak', () => {
  // 480 s in hand: the bank lasts 900 s at 480p's peak (1,328 kbit/s) from 620 kbit/s up, and at 360p's peak
  // (816 kbit/s) from 381 kbit/s up.
  it.each([
    [620, PEAK_480],
    [619, PEAK_360],
    [500, PEAK_360],
  ])('with the link at %i kbit/s the floor is %i', (kbps, floor) => {
    const env = world(held);
    env.hls.manifest(levelsOf(held), 3);
    env.hls.fetchLevel(2);
    env.hls.fragLoaded(stats(kbps));
    env.setAhead(480);
    env.tick();
    expect(env.floor()).toBe(floor);
  });

  it.each([
    [240, PEAK_480],
    [239, 0],
  ])('with %i s in hand on a fast link the floor is %i', (ahead, floor) => {
    const env = world(held);
    engage(env, { fetched: 2, ahead });
    expect(env.floor()).toBe(floor);
  });
});

describe('the 480p tier releases at the 480p level’s peak', () => {
  // Armed at 300 s in hand on a fast link; then a slow fragment. The bank lasts 600 s at 480p's peak from
  // 664 kbit/s up, and at 360p's from 408 kbit/s up.
  it.each([
    [664, PEAK_480],
    [663, PEAK_360],
  ])('a fragment at %i kbit/s leaves the floor at %i', (kbps, floor) => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 300 });
    expect(env.floor()).toBe(PEAK_480);
    env.hls.fragLoaded(stats(kbps));
    expect(env.floor()).toBe(floor);
  });

  it('lets the 360p tier go too when the link is under what it needs', () => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 300 });
    env.hls.fragLoaded(stats(407));
    expect(env.floor()).toBe(0);
  });

  it('keeps both tiers at 180 s in hand and drops both at 179 s', () => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 400 });
    env.setAhead(180);
    env.tick();
    expect(env.floor()).toBe(PEAK_480);
    env.setAhead(179);
    env.tick();
    expect(env.floor()).toBe(0);
  });

  it('lets both tiers go when a fragment hangs 3 times its duration, and not a millisecond sooner', () => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 300 });
    env.hls.fragLoading({
      duration: 4,
      stats: { loaded: 0, aborted: false, loading: { start: 1_000, first: 0, end: 0 } },
    });
    env.setClock(12_999); // 3 x 4 s after its start, less 1 ms
    vi.advanceTimersByTime(HOLD_CHECK_MS);
    expect(env.floor()).toBe(PEAK_480);
    env.setClock(13_000);
    vi.advanceTimersByTime(HOLD_CHECK_MS);
    expect(env.floor()).toBe(0);
  });

  it('keeps both tiers when the fragment in flight is slow but not hung', () => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 300 });
    env.hls.fragLoading({
      duration: 4,
      stats: { loaded: 1_000, aborted: false, loading: { start: 0, first: 500, end: 0 } },
    });
    env.setClock(11_000); // 1 kbit/s over the 10.5 s so far: young for a 4 s fragment's 12 s
    vi.advanceTimersByTime(HOLD_CHECK_MS);
    expect(env.floor()).toBe(PEAK_480);
  });

  it('keeps the floor through one slow fragment among fast ones, 450 s in hand', () => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 450 });
    env.hls.fragLoaded(stats(FAST));
    env.hls.fragLoaded(stats(FAST));
    env.hls.fragLoaded(stats(100)); // read as the newest and the lowest, it used to let both tiers go
    expect(env.floor()).toBe(PEAK_480);
  });

  it('keeps the 480p tier at 500 kbit/s, between 600 and 900 s: it would not arm there but stays', () => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 480 });
    env.hls.fragLoaded(stats(500)); // 770 s at 480p's peak
    expect(env.floor()).toBe(PEAK_480);
  });

  it.each([
    [620, PEAK_480],
    [619, PEAK_360],
  ])('once released it arms again only at 900 s: samples at %i kbit/s give %i', (kbps, floor) => {
    const env = world(held);
    engage(env, { fetched: 2, ahead: 300 });
    env.hls.fragLoaded(stats(500)); // the 480p tier lets go (481 s), the 360p tier holds (775 s)
    expect(env.floor()).toBe(PEAK_360);
    env.setAhead(480);
    env.hls.fragLoaded(stats(kbps));
    env.hls.fragLoaded(stats(kbps));
    expect(env.floor()).toBe(floor);
  });
});

describe('a ladder with no 480p tier', () => {
  it('holds only 360p on a ladder with no 480p rung', () => {
    const ladder = [held[0], held[1], held[3]];
    const env = world(ladder);
    engage(env, { fetched: 2, ladder });
    expect(env.floor()).toBe(PEAK_360);
  });

  it('holds only 360p when the 480p rung sits below the 360p one by index', () => {
    const ladder = [held[0], held[2], held[1], held[3]];
    const env = world(ladder);
    engage(env, { fetched: 3, ladder });
    expect(env.floor()).toBe(PEAK_360);
  });

  it('holds nothing on a ladder with no 240p bottom', () => {
    const ladder = [held[1], held[2], held[3]];
    const env = world(ladder);
    engage(env, { fetched: 1, ladder });
    expect(env.floor()).toBe(0);
  });

  it('holds 360p on a ladder with a 352p bottom, as on one with a 240p bottom', () => {
    const ladder = [rung('352p', 352, 250_000), held[1], held[3]];
    const env = world(ladder);
    engage(env, { fetched: 1, ladder });
    expect(env.floor()).toBe(PEAK_360);
  });

  it('holds nothing on a ladder with a 352p bottom and no 360p rung', () => {
    const ladder = [rung('352p', 352, 250_000), held[2], held[3]];
    const env = world(ladder);
    engage(env, { fetched: 1, ladder });
    expect(env.floor()).toBe(0);
  });

  it('holds nothing when the bottom rung is not 240p, whatever sits above it', () => {
    const ladder = [rung('144p', 144, 200_000), held[1], held[2], held[3]];
    const env = world(ladder);
    engage(env, { fetched: 1, ladder });
    expect(env.floor()).toBe(0);
  });

  it('holds nothing on a ladder with a 240p bottom and no 360p rung, though it has 480p', () => {
    const ladder = [held[0], held[2], held[3]];
    const env = world(ladder);
    engage(env, { fetched: 1, ladder });
    expect(env.floor()).toBe(0);
  });

  it('holds nothing for a pinned quality', () => {
    const env = world(held, { auto: false });
    engage(env, { fetched: 2 });
    expect(env.floor()).toBe(0);
  });

  it('writes no floor from the hold while the look-ahead bank is on', () => {
    const env = world(held);
    engage(env, { fetched: 2 });
    env.engine.bankOn({ levelAt: () => 2, frontLevel: () => 2 });
    const writes = watchFloor(env);
    env.hls.fragLoaded(stats(FAST));
    env.tick();
    expect(writes).toEqual([]);
  });
});

describe('what resets both tiers', () => {
  // A sample at 600 kbit/s: a tier armed before stays (875 s at 480p's peak, between 600 and 900), a tier reset
  // arms again only from 620 kbit/s at 480p's peak, so the 480p tier stays off and the 360p tier arms.
  const slowerSample = (env) => env.hls.fragLoaded(stats(600));

  it('keeps the 480p tier on that sample when nothing reset it (the control)', () => {
    const env = world(held);
    engage(env, { fetched: 2 });
    slowerSample(env);
    expect(env.floor()).toBe(PEAK_480);
  });

  it('is done by fragment trouble: the 480p tier is off, the 360p tier arms on the new sample', () => {
    const env = world(held);
    engage(env, { fetched: 2 });
    env.hls.error({ fatal: false, type: 'networkError', details: 'fragLoadTimeOut' });
    expect(env.floor()).toBe(0);
    slowerSample(env);
    expect(env.floor()).toBe(PEAK_360);
  });

  it('is done by a new network', () => {
    const env = world(held);
    engage(env, { fetched: 2 });
    window.dispatchEvent(new Event('offline'));
    env.tick();
    expect(env.floor()).toBe(0);
    slowerSample(env);
    expect(env.floor()).toBe(PEAK_360);
  });

  it('is done by the bank turning on, which also empties the samples', () => {
    const env = world(held);
    engage(env, { fetched: 2 });
    env.engine.bankOn({ levelAt: () => 2, frontLevel: () => 2 });
    env.engine.bankRelease(2);
    // The first evaluation after the release: no tier arms on the rates from before the bank.
    expect(env.floor()).toBe(0);
    env.tick();
    expect(env.floor()).toBe(0);
    slowerSample(env);
    expect(env.floor()).toBe(PEAK_360);
  });

  it('lets both tiers arm again after a bank episode on a fast new fragment', () => {
    const env = world(held);
    engage(env, { fetched: 2 });
    env.engine.bankOn({ levelAt: () => 2, frontLevel: () => 2 });
    env.engine.bankRelease(2);
    env.hls.fragLoaded(stats(FAST));
    expect(env.floor()).toBe(PEAK_480);
  });
});

// The link slows to `kbps`: four fragments at it, so the lower middle of the samples (the release reads the
// median, not the newest) is `kbps` after the four fast ones `ready` leaves.
const slowly = (env, kbps, count = 4) => {
  for (let i = 0; i < count; i += 1) env.hls.fragLoaded(stats(kbps));
};

describe('a re-bank and its own level’s tier', () => {
  const lose = (env) => slowly(env, 200); // the 480p tier lets go (565 s), the 360p tier holds (636 s)

  it('starts to 480p with the 480p tier engaged, the 480p floor up at the flush', () => {
    const env = world(held);
    ready(env, 1);
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
    expect(env.floor()).toBe(PEAK_480);
  });

  // 480 s in hand, first-byte rates fast (headroom passes). From loading.start the bank lasts 1,240 s at 360p's peak
  // and 770 s at 480p's peak at 500 kbit/s (the 360p tier arms, the 480p one does not), 900 s at 620 kbit/s.
  const lateByte = (kbps) => ({
    loaded: kbps * 125,
    retry: 0,
    loading: { start: 0, first: 900, end: 1000 },
  });
  it('does not start a re-bank to 480p when only the 360p tier is armed (500 kbit/s)', () => {
    const env = world(held);
    ready(env, 1, { rates: lateByte(500) });
    env.tick();
    expect(env.floor()).toBe(PEAK_360);
    expect(env.flushes).toHaveLength(0);
    expect(env.handlers.onRebank).not.toHaveBeenCalled();
  });

  it('starts a re-bank to 480p once the 480p tier arms (620 kbit/s)', () => {
    const env = world(held);
    ready(env, 1, { rates: lateByte(620) });
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
  });

  it('does not start a re-bank to 360p while the 360p tier is not armed', () => {
    const env = world(held);
    ready(env, 0, { rates: lateFirstByte });
    env.tick();
    expect(env.flushes).toHaveLength(0);
    expect(env.handlers.onRebank).not.toHaveBeenCalled();
  });

  it('starts a re-bank to 360p when the 360p tier is armed', () => {
    const env = world(held);
    ready(env, 0);
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
  });

  it('does not start, nor flush, when the headroom passes but the 480p tier is not armed', () => {
    const env = world(held);
    ready(env, 1, { rates: lateFirstByte });
    env.tick();
    expect(env.floor()).toBe(0);
    expect(env.flushes).toHaveLength(0);
    expect(env.handlers.onRebank).not.toHaveBeenCalled();
    // New fragments arm the tier: now it starts.
    for (let i = 0; i < 9; i += 1) env.hls.fragLoaded(stats(FAST));
    env.tick();
    expect(env.flushes).toHaveLength(1);
  });

  // 480 s in hand: the bank lasts 600 s at 480p's peak from 266 kbit/s up.
  it('to 480p is kept while the 480p tier is engaged: 266 kbit/s', () => {
    const env = world(held);
    ready(env, 1);
    env.tick();
    slowly(env, 266);
    expect(env.handlers.onRebank).not.toHaveBeenCalledWith('undone');
    expect(env.floor()).toBe(PEAK_480);
  });

  it('to 480p is undone one kbit/s lower, when the 480p tier lets go: 265 kbit/s', () => {
    const env = world(held);
    ready(env, 1);
    env.tick();
    slowly(env, 265);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
  });

  it('to 480p is undone when only the 480p tier lets go, though the 360p tier holds', () => {
    const env = world(held);
    ready(env, 1);
    env.tick();
    lose(env);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
    expect(env.floor()).toBe(PEAK_360);
  });

  it('to 480p is undone when hls.js falls back to 360p, the tier armed still', () => {
    const env = world(held);
    ready(env, 1);
    env.tick();
    env.hls.fetchLevel(1);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
    expect(env.floor()).toBe(PEAK_360);
  });

  it('to 480p is undone when the link falls so far that neither tier holds', () => {
    const env = world(held);
    ready(env, 1);
    env.tick();
    slowly(env, 100);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
    expect(env.floor()).toBe(0);
  });

  describe('from a 240p bank with hls.js on 480p', () => {
    it('starts at 480p, straight over 360p', () => {
      const env = world(held);
      ready(env, 0, { fetched: 2 });
      env.advance(HEALTHY_MS);
      env.hls.fragLoaded(stats(FAST)); // the cap is at 480p too
      env.tick();
      expect(env.flushes).toHaveLength(1);
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
      expect(env.floor()).toBe(PEAK_480);
    });

    it('is undone when the 480p tier lets go though the 360p tier holds', () => {
      const env = world(held);
      ready(env, 0, { fetched: 2 });
      env.advance(HEALTHY_MS);
      env.hls.fragLoaded(stats(FAST));
      env.tick();
      slowly(env, 200, 5); // five fast samples here: the slow ones must be the majority
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
      expect(env.floor()).toBe(PEAK_360);
    });
  });

  describe('to 360p', () => {
    // Banked at 240p, hls.js fetching 360p (T is 360p), the re-bank to 360p.
    const rebankTo360 = () => {
      const env = world(held);
      ready(env, 0, { fetched: 1 });
      env.tick();
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
      expect(env.floor()).toBe(PEAK_360);
      return env;
    };

    it('is kept while the 360p tier holds, though the 480p tier lets go', () => {
      const env = rebankTo360();
      lose(env);
      expect(env.handlers.onRebank).not.toHaveBeenCalledWith('undone');
      expect(env.floor()).toBe(PEAK_360);
    });

    it('is undone when the 360p tier lets go', () => {
      const env = rebankTo360();
      slowly(env, 100);
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
      expect(env.floor()).toBe(0);
    });

    it('is undone when hls.js is forced down to 240p with the 360p tier still armed', () => {
      const env = rebankTo360();
      env.hls.fetchLevel(0);
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
    });
  });

  describe('to a level with no tier of its own', () => {
    // 240p, 360p and a copy original of 400 lines (the champagne base, so there is no 480p rung).
    const copyLadder = [held[0], held[1], rung('original', 400, 1_500_000, true)];

    it('starts with no tier condition, though no tier is armed', () => {
      const env = world(copyLadder);
      ready(env, 1, { ladder: copyLadder, rates: lateFirstByte });
      env.tick();
      expect(env.flushes).toHaveLength(1);
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
    });

    it('is kept with no tier armed: only the hold letting go undoes it', () => {
      const env = world(copyLadder);
      ready(env, 1, { ladder: copyLadder, rates: lateFirstByte });
      env.tick();
      env.hls.fragLoaded(lateFirstByte);
      expect(env.handlers.onRebank).not.toHaveBeenCalledWith('undone');
      expect(env.floor()).toBe(1_500_000);
    });

    it('is undone when the 360p tier stops being engaged, as before', () => {
      const env = world(copyLadder);
      ready(env, 1, { ladder: copyLadder });
      env.tick();
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
      slowly(env, 100);
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
    });

    it('is kept while the 360p tier holds', () => {
      const env = world(copyLadder);
      ready(env, 1, { ladder: copyLadder });
      env.tick();
      slowly(env, 170);
      expect(env.handlers.onRebank).not.toHaveBeenCalledWith('undone');
    });
  });

  it('on a ladder with no 240p bottom starts and is done with no tier at all', () => {
    const ladder = [held[1], held[2], held[3]];
    const env = world(ladder);
    ready(env, 0, { ladder });
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.floor()).toBe(PEAK_480);
    env.hls.bufferFlushed(OWN_FLUSH);
    env.tick();
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('done');
  });
});
