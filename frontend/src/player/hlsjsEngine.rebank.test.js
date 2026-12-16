import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHls } from '../test/fakeHls.js';
import { RECONNECT_MS, startHlsJs } from './hlsjsEngine.js';
import { HEALTHY_MS } from './stepGate.js';

// The curve itself is tested in bufferCurve.test.js: here a test gives its answer (null: no usable window).
// The re-bank's safety test (`rungSafe`) is tested there too: here it answers as the test says (safe by default).
vi.mock('./bufferCurve.js', async (original) => ({
  ...(await original()),
  chooseCurve: vi.fn(),
  rungSafe: vi.fn(),
}));
const { chooseCurve, rungSafe } = await import('./bufferCurve.js');
// The engine's link window, kept so a test can put fetches in it.
const windows = vi.hoisted(() => []);
vi.mock('./linkWindow.js', async (original) => {
  const real = await original();
  return {
    ...real,
    createLinkWindow: (options) => {
      const built = real.createLinkWindow(options);
      windows.push(built);
      return built;
    },
  };
});

beforeEach(() => {
  FakeHls.reset();
  windows.length = 0;
  vi.useFakeTimers();
  chooseCurve.mockReset();
  chooseCurve.mockReturnValue(null);
  rungSafe.mockReset();
  rungSafe.mockReturnValue(true);
});
afterEach(() => vi.useRealTimers());

// The re-bank (rebank.js) as the engine runs it, on a fake hls.js: a ladder of four rungs whose ids are labels,
// so the floor hold never applies (it needs a 240p bottom and a 360p rung), and a ladder with real ids for the
// tests that put the hold and the re-bank together.
const rung = (id, height, bitrate) => ({ id, height, bitrate, copy: false });
const plain = [rung('a', 200, 400_000), rung('b', 300, 1_000_000), rung('c', 400, 1_500_000)];
const plainWith720 = [...plain, rung('d', 720, 3_000_000)];
const held = [
  rung('240p', 240, 364_000),
  rung('360p', 360, 816_000),
  rung('480p', 480, 1_328_000),
  rung('720p', 720, 3_128_000),
];
const levelsOf = (rungs) => rungs.map(({ height, bitrate }) => ({ height, bitrate }));

// One fragment loaded at `kbps` from its first byte.
const stats = (kbps) => ({
  loaded: kbps * 125,
  retry: 0,
  loading: { start: 0, first: 0, end: 1000 },
});
const FAST = 20_000;
// The flush the re-bank asks for in these worlds (the first fragment 300 s ahead to the end), as it finishes.
const OWN_FLUSH = { start: 300, end: Infinity };

// A <video> whose playhead and buffered range the test sets.
function makeVideo() {
  const video = document.createElement('video');
  const state = { ahead: 0, time: 0, ranges: null };
  Object.defineProperty(video, 'currentTime', { get: () => state.time });
  Object.defineProperty(video, 'buffered', {
    get: () => {
      const ranges =
        state.ranges ?? (state.ahead > 0 ? [[state.time, state.time + state.ahead]] : []);
      return { length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] };
    },
  });
  return { video, state };
}

function world(rungs, { auto = true, levelRule } = {}) {
  const { video, state } = makeVideo();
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
    fetch: () => new Promise(() => {}), // the bank's front, once armed, waits for ever
    ...(levelRule ? { levelRule } : {}), // undefined: the engine's default
  });
  const hls = FakeHls.last;
  hls.manifest(levelsOf(rungs), 0);
  const tick = () => video.dispatchEvent(new Event('timeupdate'));
  const env = {
    engine,
    handlers,
    video,
    hls,
    tick,
    now: () => t,
    advance: (ms) => (t += ms),
    setAhead: (s) => (state.ahead = s),
    setTime: (s) => (state.time = s),
    setRanges: (r) => (state.ranges = r),
    // The flush is the last thing the engine asks of hls.js: the floor at that moment is kept.
    flushes: [],
  };
  hls.trigger.mockImplementation((event, data) => {
    env.flushes.push({ event, data, floor: hls.config.minAutoBitrate });
  });
  return env;
}

// Ten-second fragments from 0 to 480, banked at `level` one after the other, the buffer growing with them;
// it is left at 460 s ahead, and the caller sets it to what the test needs.
function bank(env, level) {
  for (let s = 0; s < 480; s += 10) {
    env.setAhead(Math.min(s + 10, 460)); // short of 470 s until the test says the bank is full
    env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level, type: 'main' });
  }
}

// Auto banked at `level` with the cap one above it and the link fast: the bank is full and quiet. hls.js has
// stepped up by itself and is fetching the new rung (LEVEL_SWITCHING), which is when a re-bank may start;
// `stepped: false` leaves it on the old rung.
function ready(env, level, { stepped = true } = {}) {
  env.hls.manifest(env.hls.levels, level);
  env.hls.fetchLevel(level);
  for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
  env.advance(HEALTHY_MS);
  env.hls.fragLoaded(stats(FAST)); // the step gate climbs one rung
  bank(env, level);
  env.setAhead(480);
  if (stepped) env.hls.fetchLevel(level + 1);
}

// Back to a state `ready` left, after an undo: fast rates, the cap climbed again, a full bank.
function recover(env) {
  env.setAhead(480);
  for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
  for (let i = 0; i < 2; i += 1) {
    env.advance(HEALTHY_MS);
    env.hls.fragLoaded(stats(FAST));
  }
}

// The look-ahead has a stretch (far ahead, unless given): the bank is armed and the curve steps; then `ready`.
function armedReady(
  rungs,
  stretch = { start: 5000, end: 5100, need: 300, duration: 100, begun: false },
) {
  const env = world(rungs);
  env.engine.bankStretches([stretch]);
  ready(env, 0);
  return env;
}

const trouble = (hls) =>
  hls.error({ fatal: false, type: 'networkError', details: 'fragLoadTimeOut' });

describe('re-banking one rung up', () => {
  it('raises the floor, then flushes from the first fragment 300 s ahead to the end', () => {
    const env = world(plain);
    ready(env, 0);
    expect(env.hls.autoLevelCapping).toBe(1);
    env.tick();
    expect(env.flushes).toEqual([
      {
        event: FakeHls.Events.BUFFER_FLUSHING,
        data: { startOffset: 300, endOffset: Infinity, type: null },
        floor: 1_000_000, // the floor was already up when the flush was asked for
      },
    ]);
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
  });

  it('does not run under the gear (gearing-plan.md): the steps that flush under caps flush nothing', () => {
    // The `gear` guard in `rebankStep` is belt and braces: under the gear `applied` is never set (`applyCap` returns
    // at once), so `rebankDecision` declines in any case. The twin pins the outcome, not the guard.
    const steps = (levelRule) => {
      const env = world(plain, { levelRule });
      ready(env, 0);
      env.tick();
      env.tick();
      return env;
    };

    const caps = steps('caps');
    expect(caps.flushes).toHaveLength(1);
    expect(caps.handlers.onRebank).toHaveBeenCalledWith('started');

    const gear = steps('gear');
    expect(gear.handlers.onRebank).not.toHaveBeenCalled();
    expect(gear.flushes).toEqual([]);
    expect(gear.hls.config.minAutoBitrate).toBe(0);
  });

  it('starts the flush at a fragment start after the playhead plus 300 s, not mid-fragment', () => {
    const env = world(plain);
    ready(env, 0);
    env.setTime(5.5);
    env.tick();
    expect(env.flushes[0].data.startOffset).toBe(310);
  });

  it.each([
    [469, 0],
    [470, 1],
  ])('needs a bank of 470 s: %i s ahead flushes %i time(s)', (ahead, flushes) => {
    const env = world(plain);
    ready(env, 0);
    env.setAhead(ahead);
    env.tick();
    expect(env.flushes).toHaveLength(flushes);
  });

  it('asks again on every tick but flushes once: the floor is up until the bank is back', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.tick();
    expect(env.flushes).toHaveLength(1);
  });

  it('never goes above 480p: banked at the 480p level there is nothing to do', () => {
    const env = world(plainWith720);
    ready(env, 2); // hls.js is fetching level 3, the next rung: only the 480p limit can refuse
    for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
    env.tick();
    expect(env.hls.autoLevelCapping).toBeGreaterThanOrEqual(3);
    expect(env.flushes).toHaveLength(0);
  });

  it('does nothing while the cap is not above the banked rung', () => {
    const env = world(plain);
    env.hls.manifest(env.hls.levels, 0);
    env.hls.fetchLevel(0);
    for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST)); // no healthy minute yet: the cap is level 0
    bank(env, 0);
    env.setAhead(480);
    env.hls.fetchLevel(1); // hls.js is on the next rung (LEVEL_SWITCHING only ever lowers the cap, so it stays 0)
    expect(env.hls.autoLevelCapping).toBe(0);
    env.tick();
    expect(env.flushes).toHaveLength(0);
  });

  it('does nothing when the link has not shown 3 x the next rung', () => {
    const env = world(plain);
    env.hls.manifest(env.hls.levels, 0);
    env.hls.fetchLevel(0);
    for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(2999)); // 3 x 1,000 kbit/s is 3,000
    env.advance(HEALTHY_MS);
    env.hls.fragLoaded(stats(2999));
    bank(env, 0);
    env.setAhead(480);
    env.hls.fetchLevel(1); // hls.js has stepped up, the cap allows it: only the headroom can refuse
    expect(env.hls.autoLevelCapping).toBe(1);
    env.tick();
    expect(env.flushes).toHaveLength(0);
  });

  describe('2 x headroom when the long figure agrees', () => {
    // 2.5 x the next rung's 1,000 kbit/s peak; the long figure at that rung fetches in `d` s per 10 s of film.
    const world25 = ({ d, stretch = null, samples = 8 }) => {
      const env = world(plain);
      if (stretch) env.engine.bankStretches([stretch]);
      env.hls.manifest(env.hls.levels, 0);
      env.hls.fetchLevel(0);
      for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(2500));
      env.advance(HEALTHY_MS);
      env.hls.fragLoaded(stats(2500));
      bank(env, 0);
      env.setAhead(480);
      for (let i = 0; i < samples; i += 1)
        windows[0].add({ rung: 'b', rate: 1000, film: 10, w: 0, d });
      env.hls.fetchLevel(1);
      return env;
    };

    it('starts when the long figure carries the rung at 2 x real time or better', () => {
      const env = world25({ d: 4 }); // growth 1.5
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    it('does not start when the long figure is slower than that', () => {
      const env = world25({ d: 5.5 }); // growth 0.82
      env.tick();
      expect(env.flushes).toHaveLength(0);
    });

    it('does not start with no long figure, though the headroom is 2.5 x', () => {
      const env = world25({ d: 4, samples: 0 });
      env.tick();
      expect(env.flushes).toHaveLength(0);
    });

    it('does not start inside a known stretch, though the long figure agrees', () => {
      const env = world25({
        d: 4,
        stretch: { start: 0, end: 5000, need: 300, duration: 5000, begun: true },
      });
      env.tick();
      expect(env.flushes).toHaveLength(0);
    });
  });

  describe('the fragments', () => {
    it('says no when a fragment past the start is above the level hls.js fetches', () => {
      const env = world(plain);
      ready(env, 0); // hls.js fetches level 1
      env.hls.fragBuffered({ sn: 40, start: 400, duration: 10, level: 2, type: 'main' });
      env.tick();
      expect(env.flushes).toHaveLength(0);
    });

    it('says no when a fragment above the level hls.js fetches starts before the cut and ends after it', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragBuffered({ sn: 29, start: 295, duration: 10, level: 2, type: 'main' }); // 295 to 305; the cut is at 300
      env.tick();
      expect(env.flushes).toHaveLength(0);
    });

    it('goes on when a fragment past the start is already at the level hls.js fetches', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragBuffered({ sn: 40, start: 400, duration: 10, level: 1, type: 'main' });
      env.tick();
      expect(env.flushes).toHaveLength(1);
      expect(env.flushes[0].data.startOffset).toBe(300);
    });

    it('cuts at the first fragment below the level hls.js fetches, film at that level before it staying', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragBuffered({ sn: 30, start: 300, duration: 10, level: 1, type: 'main' });
      expect(env.flushes).toHaveLength(1); // each FRAG_BUFFERED decides
      expect(env.flushes[0].data.startOffset).toBe(310);
      expect(env.flushes[0].floor).toBe(1_000_000);
    });

    // A stray entry is at level 2, above T (level 1): were it kept, it would refuse the re-bank.
    it('ignores init segments and other tracks', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragBuffered({ sn: 'initSegment', start: 400, duration: 10, level: 2 });
      env.hls.fragBuffered({ sn: 41, start: 410, duration: 10, level: 2, type: 'audio' });
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    it('drops an entry that is no longer in the buffer before it decides', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragBuffered({ sn: 60, start: 600, duration: 10, level: 2, type: 'main' }); // not in 0-480
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    it('forgets the fragments a flush removed', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragBuffered({ sn: 40, start: 400, duration: 10, level: 2, type: 'main' });
      expect(env.flushes).toHaveLength(0); // the level-2 entry refuses
      env.setRanges([[0, 300]]);
      env.hls.bufferFlushed();
      env.setRanges(null);
      env.setAhead(480);
      // The film is fetched again at one rung, but never at 400 s: only the flush can have cleared that entry.
      for (let s = 300; s < 400; s += 10) {
        env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level: 0, type: 'main' });
      }
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    describe('which entries are still in the buffer', () => {
      it('keeps one whose middle is exactly where the buffered range ends', () => {
        const env = world(plain);
        ready(env, 0);
        env.hls.fragBuffered({ sn: 47, start: 470, duration: 10, level: 2, type: 'main' });
        env.setAhead(475); // the range ends at 475, the middle of 470 to 480
        env.tick();
        expect(env.flushes).toHaveLength(0);
      });

      it('keeps one whose middle is exactly where a buffered range starts', () => {
        const env = world(plain);
        ready(env, 0);
        // 300 to 320, above the level hls.js fetches: kept, it refuses the re-bank that would cut at 310.
        env.hls.fragBuffered({ sn: 30, start: 300, duration: 20, level: 2, type: 'main' });
        env.setRanges([
          [0, 100],
          [310, 480],
        ]); // the middle, 310, is where the second range starts
        env.tick(); // decides on what is in the buffer now
        env.setRanges(null); // the hole is filled
        env.setAhead(480);
        env.tick();
        expect(env.flushes).toHaveLength(0);
      });

      it('drops one that sits in a hole between buffered ranges', () => {
        const env = world(plain);
        ready(env, 0);
        env.hls.fragBuffered({ sn: 36, start: 360, duration: 10, level: 2, type: 'main' }); // the middle is 365
        env.setRanges([
          [0, 350],
          [400, 480],
        ]);
        env.tick();
        env.setRanges(null);
        env.setAhead(480);
        env.tick();
        expect(env.flushes).toHaveLength(1);
      });
    });

    it('replaces an entry buffered again at the same start', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragBuffered({ sn: 40, start: 400, duration: 10, level: 2, type: 'main' });
      env.hls.fragBuffered({ sn: 40, start: 400, duration: 10, level: 0, type: 'main' });
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });
  });

  describe('a fragment in flight', () => {
    const loading = { sn: 50, start: 500, duration: 10, level: 0, type: 'main', stats: {} };

    it('blocks the flush until it is buffered, and the next FRAG_BUFFERED decides', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragLoading(loading);
      env.tick();
      expect(env.flushes).toHaveLength(0);
      env.hls.fragBuffered(loading);
      expect(env.flushes).toHaveLength(1);
    });

    it('is not an init segment: that blocks nothing', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragLoading({ sn: 'initSegment', stats: {} });
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    it('is still blocking when the fragment is loaded but not yet buffered', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragLoading(loading);
      env.hls.fragLoaded(stats(FAST));
      env.tick();
      expect(env.flushes).toHaveLength(0);
    });

    it('stops blocking when hls.js abandons it for another level', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragLoading(loading);
      env.hls.fragAborted(loading);
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    it('keeps blocking when its append fails: hls.js loads it again', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragLoading(loading);
      env.hls.error({
        fatal: false,
        type: 'mediaError',
        details: 'bufferAppendError',
        frag: loading,
      });
      env.tick();
      expect(env.flushes).toHaveLength(0);
    });

    it('stops blocking when it fails with an HTTP answer (hls.js retries it)', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragLoading(loading);
      env.hls.error({
        fatal: false,
        type: 'networkError',
        details: 'fragLoadError',
        response: { code: 503 },
        frag: loading,
      });
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    describe('a newer fragment starts before the buffered one is seen (hls.js’s own handler ran first)', () => {
      const next = { sn: 51, start: 510, duration: 10, level: 0, type: 'main', stats: {} };
      const started = () => {
        const env = world(plain);
        ready(env, 0);
        env.hls.fragLoading(loading);
        env.hls.fragLoading(next); // hls.js asked for the next one inside its FRAG_BUFFERED handler
        return env;
      };

      it('keeps blocking when the first one is buffered, and lets the flush go when the next is', () => {
        const env = started();
        env.hls.fragBuffered(loading);
        env.tick();
        expect(env.flushes).toHaveLength(0);
        env.hls.fragBuffered(next);
        expect(env.flushes).toHaveLength(1);
      });

      it('keeps blocking when hls.js abandons the stale one', () => {
        const env = started();
        env.hls.fragAborted(loading);
        env.tick();
        expect(env.flushes).toHaveLength(0);
      });

      it('keeps blocking when the stale one fails', () => {
        const env = started();
        env.hls.error({
          fatal: false,
          type: 'networkError',
          details: 'fragLoadError',
          response: { code: 503 },
          frag: loading,
        });
        env.tick();
        expect(env.flushes).toHaveLength(0);
      });

      it('stops blocking when the newer one is abandoned, told apart by sn and level', () => {
        const env = started();
        env.hls.fragAborted({ ...next });
        env.tick();
        expect(env.flushes).toHaveLength(1);
      });

      it('does not mistake the same sn at another level for it', () => {
        const env = started();
        env.hls.fragAborted({ ...next, level: 1 });
        env.tick();
        expect(env.flushes).toHaveLength(0);
      });
    });

    it('stops blocking at a restart', () => {
      const env = world(plain);
      ready(env, 0);
      env.hls.fragLoading(loading);
      env.hls.error({ fatal: true, type: 'networkError', details: 'levelLoadError' });
      vi.advanceTimersByTime(RECONNECT_MS);
      env.advance(RECONNECT_MS);
      recover(env);
      env.advance(600_000);
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });
  });

  it('is not held back by hls.js naming the level it already fetches again', () => {
    const env = world(plain);
    ready(env, 0);
    env.hls.fetchLevel(1); // the level it fetches already: no step down
    env.tick();
    expect(env.flushes).toHaveLength(1);
  });

  describe('the quiet time after a step down', () => {
    function afterStepDown() {
      const env = world(plainWith720);
      ready(env, 0);
      env.hls.fragLoaded(stats(FAST));
      env.advance(HEALTHY_MS);
      env.hls.fragLoaded(stats(FAST)); // the cap is at level 2
      env.hls.fetchLevel(2);
      env.hls.fetchLevel(1); // a step down: the cap falls to level 1, still above the banked rung
      return env;
    }

    it.each([
      [119_999, 0],
      [120_000, 1],
    ])('is 120 s: %i ms after it', (ms, flushes) => {
      const env = afterStepDown();
      expect(env.hls.autoLevelCapping).toBe(1);
      env.advance(ms);
      env.tick();
      expect(env.flushes).toHaveLength(flushes);
    });
  });

  describe('hls.js falling to the buffer curve’s ceiling', () => {
    // The bank armed, the gate at level 2, the curve saying `ceiling` at the next tick; hls.js then falls to `fallTo`.
    function afterFall(ceiling, fallTo) {
      const env = armedReady(held);
      env.hls.fragLoaded(stats(FAST));
      env.advance(HEALTHY_MS);
      env.hls.fragLoaded(stats(FAST)); // the cap is at level 2
      env.hls.fetchLevel(2);
      chooseCurve.mockReturnValue({ ceiling, needed: false, frontNeed: 0, curve: [] });
      env.setAhead(400); // short of the 470 s a re-bank needs, so this tick (the curve's step) starts none
      env.tick(); // the curve's step: the ceiling is written
      env.setAhead(480);
      env.hls.fetchLevel(fallTo);
      return env;
    }

    it('is no step down: the quiet time is not started, so the re-bank may start at once', () => {
      const env = afterFall('360p', 1);
      expect(env.hls.autoLevelCapping).toBe(1);
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    it.each([
      [119_999, 0],
      [120_000, 1],
    ])('a fall below it is one: the quiet time is 120 s, %i ms after', (ms, flushes) => {
      const env = afterFall('480p', 1);
      env.advance(ms);
      env.tick();
      expect(env.flushes).toHaveLength(flushes);
    });
  });

  describe('the rung of the buffer curve’s ceiling, as the step names it', () => {
    // The original's bitrate is below 720p's, so the ladder by height is not the ladder by bitrate.
    const byHeight = [
      rung('240p', 240, 364_000),
      rung('480p', 480, 1_328_000),
      rung('720p', 720, 3_128_000),
      rung('original', 1080, 2_000_000),
    ];
    const lastStep = (env, ceiling) => {
      env.handlers.onCurve = vi.fn();
      chooseCurve.mockReturnValue({ ceiling, needed: false, frontNeed: 0, curve: [] });
      env.setAhead(400);
      env.tick();
      env.advance(5000);
      env.tick();
      return env.handlers.onCurve.mock.lastCall[0];
    };

    it('is the rung of the level, the levels running by height', () => {
      const step = lastStep(armedReady(byHeight), '720p');
      expect(step.ceiling).toBe(2);
      expect(step.ceilingId).toBe('720p');
    });

    it('is the rung still, once hls.js has dropped a level and the indexes have moved', () => {
      const env = armedReady(byHeight);
      env.hls.levels.splice(0, 1); // 240p gone: 480p is level 0
      const step = lastStep(env, '480p');
      expect(step.ceiling).toBe(0);
      expect(step.ceilingId).toBe('480p');
    });

    it('is null with no ceiling', () => {
      const step = lastStep(armedReady(byHeight), null);
      expect(step.ceiling).toBeNull();
      expect(step.ceilingId).toBeNull();
    });
  });

  describe('a fall of the buffer curve’s ceiling during a re-bank', () => {
    // No 360p rung, so the floor hold plays no part: only the curve can end this re-bank.
    const noHold = [held[0], held[2], held[3]];
    // The curve's next step, 5 s on, says `ceiling`.
    const curveStep = (env, ceiling) => {
      chooseCurve.mockReturnValue({ ceiling, needed: false, frontNeed: 0, curve: [] });
      env.advance(5000);
      env.tick();
    };
    it('undoes the re-bank when the ceiling falls below its rung, so hls.js is not held above the ceiling', () => {
      const env = armedReady(noHold);
      env.tick(); // the re-bank to 480p starts
      expect(env.flushes).toHaveLength(1);
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('started');
      expect(env.hls.config.minAutoBitrate).toBeGreaterThan(0);
      curveStep(env, '240p'); // the curve's next step
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('undone');
      expect(env.hls.config.minAutoBitrate).toBe(0);
      expect(env.hls.autoLevelCapping).toBe(0);
    });

    it('starts the cool-down when the ceiling falls below the re-bank’s rung', () => {
      const env = armedReady(noHold);
      env.tick(); // the re-bank to 480p starts
      curveStep(env, '240p'); // undone for cause
      const undoneAt = env.now();
      curveStep(env, null); // the ceiling is lifted
      recover(env);
      env.hls.fetchLevel(1);
      env.advance(130_000);
      env.tick();
      expect(env.flushes).toHaveLength(1); // the quiet time is over, the cool-down is not
      env.advance(undoneAt + 600_000 - env.now());
      env.tick();
      expect(env.flushes).toHaveLength(2);
    });

    it('starts no cool-down for a ceiling that falls after the re-bank is done: the next re-bank may start', () => {
      const env = armedReady(noHold);
      env.tick(); // the re-bank to 480p starts
      env.setAhead(300);
      env.hls.bufferFlushed(OWN_FLUSH);
      env.setAhead(480); // the refetch has covered the old end
      env.tick();
      expect(env.handlers.onRebank).toHaveBeenLastCalledWith('done');
      curveStep(env, '240p'); // the ceiling falls below the rung that was re-banked: nothing is under way to undo
      expect(env.hls.autoLevelCapping).toBe(0);
      expect(env.handlers.onRebank).not.toHaveBeenCalledWith('undone');
      env.hls.fetchLevel(0); // hls.js obeys: no step down, and it fetches the film again at 240p
      for (let sn = 30; sn < 48; sn += 1) {
        env.hls.fragBuffered({ sn, start: sn * 10, duration: 10, level: 0, type: 'main' });
      }
      curveStep(env, '720p'); // the ceiling lifts: the gate starts again one above hls.js
      env.hls.fetchLevel(1);
      for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
      env.setAhead(480);
      env.advance(130_000); // past the 120 s quiet time, far short of a 10 minute cool-down
      env.tick();
      expect(env.flushes).toHaveLength(2);
    });

    it('keeps the re-bank when the ceiling stays at its rung', () => {
      const env = armedReady(noHold);
      env.tick();
      curveStep(env, '480p');
      expect(env.handlers.onRebank).not.toHaveBeenCalledWith('undone');
      expect(env.hls.config.minAutoBitrate).toBeGreaterThan(0);
    });
  });

  describe('the buffer curve’s safety (decision 8)', () => {
    const STRETCH = { start: 30, end: 130, need: 800, duration: 100, begun: false };

    it('is asked about the new rung from the 300 s that stay, and refuses one the curve calls unsafe', () => {
      rungSafe.mockReturnValue(false);
      const env = armedReady(held, STRETCH);
      env.tick();
      expect(env.flushes).toHaveLength(0);
      expect(rungSafe).toHaveBeenCalledWith(
        expect.objectContaining({ stretches: [STRETCH], filmAhead: 300, index: 1, bankOn: false }),
      );
    });

    it('is given the link window’s measure at the rung hls.js fetches', () => {
      const env = world(held);
      ready(env, 0);
      for (let i = 0; i < 4; i += 1) {
        windows[0].add({ rung: '360p', rate: 816, film: 10, w: 0, d: 5 }); // 20 s of fetching: usable
      }
      env.tick();
      const { link } = rungSafe.mock.lastCall[0];
      expect(link).toEqual(windows[0].measure('360p', 816));
      expect(link).toMatchObject({ rate: 816, d: 0.5 });
    });

    it('is given the long figure for both when the short window is stale', () => {
      const env = world(held);
      ready(env, 0);
      for (let i = 0; i < 4; i += 1) {
        windows[0].add({ rung: '360p', rate: 816, film: 10, w: 0, d: 5 });
      }
      env.advance(130_000); // the short window goes stale; the long one does not
      env.tick();
      const { link, longLink } = rungSafe.mock.lastCall[0];
      expect(windows[0].measure('360p', 816)).toBeNull();
      expect(link).toEqual(windows[0].measureLong('360p', 816));
      expect(longLink).toEqual(link);
      expect(link).not.toBeNull();
    });

    it('starts when it is safe', () => {
      const env = armedReady(held, STRETCH);
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });

    it('is asked with no stretches when no look-ahead is running, where the curve has nothing to protect', () => {
      const env = world(held);
      ready(env, 0);
      env.tick();
      expect(rungSafe).toHaveBeenCalledWith(expect.objectContaining({ stretches: null }));
      expect(env.flushes).toHaveLength(1);
    });
  });

  describe('Manual', () => {
    it('never re-banks and never raises the floor', () => {
      const env = world(plain, { auto: false });
      ready(env, 0);
      env.hls.fragBuffered({ sn: 70, start: 480, duration: 10, level: 0, type: 'main' });
      env.tick();
      expect(env.flushes).toHaveLength(0);
      expect(env.hls.config.minAutoBitrate).toBe(0);
    });
  });
});

describe('the re-bank waits for hls.js to be fetching the new rung', () => {
  const oldLast = { sn: 48, start: 480, duration: 10, level: 0, type: 'main', stats: {} };
  const newFirst = { sn: 49, start: 490, duration: 10, level: 1, type: 'main', stats: {} };
  const fail503 = (hls, frag) =>
    hls.error({
      fatal: false,
      type: 'networkError',
      details: 'fragLoadError',
      response: { code: 503 },
      frag,
    });

  // `minAutoBitrate` writes are recorded: the floor must not be touched while hls.js is on the old rung.
  function recordWrites(env) {
    const writes = [];
    let value = env.hls.config.minAutoBitrate;
    Object.defineProperty(env.hls.config, 'minAutoBitrate', {
      get: () => value,
      set: (v) => {
        writes.push(v);
        value = v;
      },
    });
    return writes;
  }

  it('does nothing while hls.js is still on the old rung: no flush, the floor never written', () => {
    const env = world(plain);
    ready(env, 0, { stepped: false });
    const writes = recordWrites(env);
    env.tick();
    env.hls.fragBuffered(oldLast);
    env.tick();
    expect(env.flushes).toHaveLength(0);
    expect(writes).toEqual([]);
    expect(env.hls.config.minAutoBitrate).toBe(0);
  });

  it('starts on the old rung’s last fragment once LEVEL_SWITCHING named the new rung', () => {
    const env = world(plain);
    ready(env, 0, { stepped: false });
    env.hls.fetchLevel(1); // hls.js’s own handler runs first and names the new level
    env.hls.fragBuffered(oldLast);
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    expect(env.flushes).toHaveLength(1);
    expect(env.flushes[0].data).toEqual({ startOffset: 300, endOffset: Infinity, type: null });
    expect(env.flushes[0].floor).toBe(1_000_000);
  });

  it('does not start when a fragment at the new rung has already started loading', () => {
    const env = world(plain);
    ready(env, 0, { stepped: false });
    env.hls.fetchLevel(1);
    env.hls.fragLoading(newFirst); // the bank was under hls.js’s target: it loaded at once
    env.hls.fragBuffered(oldLast);
    env.tick();
    expect(env.flushes).toHaveLength(0);
    expect(env.hls.config.minAutoBitrate).toBe(0);
  });

  it('starts after a 503 on the first fragment of the new rung, hls.js still on the new rung', () => {
    const env = world(plain);
    ready(env, 0, { stepped: false });
    env.hls.fetchLevel(1);
    env.hls.fragLoading(newFirst);
    fail503(env.hls, newFirst);
    expect(env.flushes).toHaveLength(0);
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.flushes[0].floor).toBe(1_000_000);
  });

  it('does not start after that 503 when the headroom is short of 3 x the new rung’s peak', () => {
    const env = world(plain);
    env.hls.manifest(env.hls.levels, 0);
    env.hls.fetchLevel(0);
    for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(2999));
    env.advance(HEALTHY_MS);
    env.hls.fragLoaded(stats(2999));
    bank(env, 0);
    env.setAhead(480);
    env.hls.fetchLevel(1);
    env.hls.fragLoading(newFirst);
    fail503(env.hls, newFirst);
    env.tick();
    expect(env.flushes).toHaveLength(0);
  });
});

describe('a patch re-banked at the level hls.js is back on', () => {
  it('flushes from the patch’s first fragment, the floor up first, after the dip and the recovery', () => {
    const env = world(plain);
    env.hls.manifest(env.hls.levels, 1);
    env.hls.fetchLevel(1);
    for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
    // The film banked before the dip: level 1 up to 400 s.
    for (let s = 0; s < 400; s += 10) {
      env.setAhead(Math.min(s + 10, 460));
      env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level: 1, type: 'main' });
    }
    env.hls.fetchLevel(0); // LEVEL_SWITCHING down: the dip
    for (let s = 400; s < 430; s += 10) {
      env.setAhead(Math.min(s + 10, 460));
      env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level: 0, type: 'main' });
    }
    env.hls.fetchLevel(1); // LEVEL_SWITCHING up: the link is back
    for (let s = 430; s < 480; s += 10) {
      env.setAhead(Math.min(s + 10, 460));
      env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level: 1, type: 'main' });
    }
    env.setAhead(480);
    recover(env); // fast rates, the cap climbed again, the quiet time past
    env.tick();
    expect(env.flushes).toEqual([
      {
        event: FakeHls.Events.BUFFER_FLUSHING,
        data: { startOffset: 400, endOffset: Infinity, type: null },
        floor: 1_000_000, // T is level 1, the floor was up before the flush
      },
    ]);
  });
});

describe('when the re-bank is done', () => {
  it('takes the floor off once the buffer is back to where it ended at the flush, with no cool-down', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick(); // the buffer ends at 480 s as the flush is asked for
    env.setAhead(300); // the flushed bank
    env.hls.bufferFlushed(OWN_FLUSH);
    env.setAhead(479.4); // 0.6 s short of the old end
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    env.setAhead(479.5); // within a fragment's rounding of it
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(0);
    // A new decision waits only for the quiet time: 120 s after the re-bank was done.
    // The flushed film came back one rung up: the next re-bank is the rung after, 120 s after this one.
    for (let s = 300; s < 480; s += 10) {
      env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level: 1, type: 'main' });
    }
    env.setAhead(480);
    env.hls.fetchLevel(1);
    env.advance(HEALTHY_MS);
    env.hls.fragLoaded(stats(FAST)); // the cap climbs to 480p
    env.hls.fetchLevel(2); // and hls.js steps up to it
    env.advance(119_999 - HEALTHY_MS);
    env.tick();
    expect(env.flushes).toHaveLength(1);
    env.advance(1);
    env.tick();
    expect(env.flushes).toHaveLength(2);
    expect(env.flushes[1].floor).toBe(1_500_000);
  });

  // Film at 360p (T) from 300 s to `end`, over what `ready` banked at 240p. Each banked fragment makes the engine
  // decide, so the bank is held under 470 s while this runs.
  const filmAtT = (env, end) => {
    env.setAhead(460);
    for (let s = 300; s < end; s += 10) {
      env.hls.fragBuffered({ sn: s / 10, start: s, duration: 10, level: 1, type: 'main' });
    }
  };

  it('refuses a patch in a later buffered range: nothing is flushed, no floor', () => {
    const env = world(plain);
    ready(env, 0);
    filmAtT(env, 480);
    env.setRanges([
      [0, 480],
      [481, 530],
    ]); // the run ahead ends at 480 s: each fragment buffered after this decides, with the patch beyond the gap
    for (const s of [481, 491, 501]) {
      const sn = 48 + (s - 481) / 10;
      env.hls.fragBuffered({ sn, start: s, duration: 10, level: 0, type: 'main' });
    }
    env.tick();
    expect(env.flushes).toHaveLength(0);
    expect(env.hls.config.minAutoBitrate).toBe(0);
    expect(env.handlers.onRebank).not.toHaveBeenCalled();
  });

  it('re-banks a patch 470 s ahead inside the unbroken run, and is done only when the refetch passes the old end', () => {
    const env = world(plain);
    ready(env, 0);
    filmAtT(env, 470);
    env.setAhead(480);
    // The fragment 470 to 480 s, at 240p, is the patch (the engine decides as it is buffered).
    env.hls.fragBuffered({ sn: 47, start: 470, duration: 10, level: 0, type: 'main' });
    expect(env.flushes).toHaveLength(1);
    expect(env.flushes[0].data).toEqual({ startOffset: 470, endOffset: Infinity, type: null });
    env.hls.bufferFlushed({ start: 470, end: Infinity });
    env.setAhead(470); // flushed: the buffer ends at 470 s
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    env.setAhead(479.4); // refetching, still short of 480 s
    env.tick();
    expect(env.handlers.onRebank).not.toHaveBeenCalledWith('done');
    env.setAhead(480);
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(0);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('done');
  });

  it('with the buffer held at 470 s ahead, is done exactly when the playhead brings its end to the old end less 0.5 s', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick(); // the old end is 480 s
    env.hls.bufferFlushed(OWN_FLUSH);
    env.setAhead(470); // the target rung's cap: the buffer never grows past 470 s ahead
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    env.setTime(9.4); // the buffer ends at 479.4 s
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    env.setTime(9.5); // 479.5 s: the old end less the 0.5 s tolerance
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(0);
    expect(env.handlers.onRebank).toHaveBeenLastCalledWith('done');
  });

  it('is not done by a bank that is full again (460 s) while the buffer ends short of the old end', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick(); // the buffer ended at 480 s when the flush was asked for
    env.hls.bufferFlushed(OWN_FLUSH);
    env.setAhead(470); // the old rule's bar (460 s) is passed: the buffer ends at 470 s, 10 s short of 480
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    expect(env.handlers.onRebank).not.toHaveBeenCalledWith('done');
  });

  it('measures the old end on the film, not the playhead: it is done when the end passes it, whatever the playhead did', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.hls.bufferFlushed(OWN_FLUSH);
    env.setTime(20); // the film played on while the refetch ran
    env.setAhead(459); // the buffer ends at 479 s
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    env.setAhead(461); // and now at 481 s, past the old end
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(0);
  });

  it('is not done while the flush has not happened: the old bank still reads full', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.setAhead(480);
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
  });

  it.each([
    ['hls.js’s own back-buffer flush', { start: 0, end: 20 }],
    ['a flush that ends elsewhere', { start: 300, end: 400 }],
    ['a flush from another start', { start: 310, end: Infinity }],
    ['a flush that failed (0 to 0)', { start: 0, end: 0 }],
    ['a flush starting 0.5 s after ours', { start: 300.5, end: Infinity }],
    ['a flush starting 0.5 s before ours', { start: 299.5, end: Infinity }],
  ])(
    'is not done by %s, which finishes first while the old bank still reads full',
    (_name, flush) => {
      const env = world(plain);
      ready(env, 0);
      env.tick();
      env.hls.bufferFlushed(flush);
      env.setAhead(480);
      env.tick();
      expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
      env.hls.bufferFlushed(OWN_FLUSH);
      env.setAhead(480);
      env.tick();
      expect(env.hls.config.minAutoBitrate).toBe(0);
    },
  );
});

describe('the flush the re-bank asked for, as it finishes', () => {
  it.each([[300.49], [299.51]])('is ours when it starts at %f, within 0.5 s of from', (start) => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.hls.bufferFlushed({ start, end: Infinity });
    env.setAhead(480);
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(0);
  });
});

describe('undoing the re-bank', () => {
  // Each way out for a cause: the floor is off at once, and no re-bank starts for 10 minutes after.
  const causes = {
    'a bank under 270 s': (env) => {
      env.setAhead(269);
      env.tick();
    },
    'fragment trouble': (env) => trouble(env.hls),
    'a stall': (env) => env.video.dispatchEvent(new Event('waiting')),
    'a restart': (env) => {
      env.hls.error({ fatal: true, type: 'networkError', details: 'levelLoadError' });
      env.advance(RECONNECT_MS);
      vi.advanceTimersByTime(RECONNECT_MS);
    },
  };
  // Each way out that is no fault of the link: the floor is off at once, and a re-bank may start after the quiet.
  const noCauses = {
    'a seek': (env) => env.video.dispatchEvent(new Event('seeking')),
    'a new network': (env) => {
      window.dispatchEvent(new Event('offline'));
      env.tick(); // the network is read on the next tick
    },
    destroy: (env) => env.engine.destroy(),
  };

  describe.each(Object.entries({ ...causes, ...noCauses }))('%s', (name, undo) => {
    it('takes the floor off at once', () => {
      const env = world(plain);
      ready(env, 0);
      env.tick();
      expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
      undo(env);
      expect(env.hls.config.minAutoBitrate).toBe(0);
      expect(env.flushes).toHaveLength(1);
    });
  });

  describe.each(Object.entries(causes))('%s, a cause', (_name, undo) => {
    it('blocks another re-bank for 10 minutes', () => {
      const env = world(plain);
      ready(env, 0);
      env.tick();
      undo(env);
      const undoneAt = env.now();
      recover(env);
      env.advance(undoneAt + 599_999 - env.now());
      env.tick();
      expect(env.flushes).toHaveLength(1);
      env.advance(1);
      env.tick();
      expect(env.flushes).toHaveLength(2);
    });
  });

  // These happen with no re-bank under way too (the bank under 270 s is only read during one).
  describe.each(['fragment trouble', 'a stall', 'a restart'])('%s, with no re-bank', (name) => {
    it('starts no cool-down', () => {
      const env = world(plain);
      ready(env, 0, { stepped: false }); // hls.js still on the old rung: no re-bank starts
      env.tick();
      expect(env.flushes).toHaveLength(0);
      causes[name](env);
      recover(env);
      env.hls.fetchLevel(1);
      env.advance(130_000); // past the 2 minute quiet, far short of 10 minutes
      env.tick();
      expect(env.flushes).toHaveLength(1);
    });
  });

  describe.each(['a seek', 'a new network'])('%s, no cause', (name) => {
    it('starts no cool-down: a re-bank may start after the 2 minute quiet', () => {
      const env = world(plain);
      ready(env, 0);
      env.tick();
      noCauses[name](env);
      recover(env);
      env.hls.fetchLevel(1);
      env.advance(130_000);
      env.tick();
      expect(env.flushes).toHaveLength(2);
    });
  });

  it('spaces a second attempt by the quiet time after a start, though the first was only cleared', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick(); // a re-bank starts
    env.video.dispatchEvent(new Event('seeking')); // cleared, no cool-down
    env.tick(); // every condition still holds: only the quiet time after the start refuses
    expect(env.flushes).toHaveLength(1);
    env.advance(119_000);
    env.tick();
    expect(env.flushes).toHaveLength(1);
    env.advance(2_000);
    env.tick();
    expect(env.flushes).toHaveLength(2);
  });

  it('keeps the bank at 270 s: only a bank under 270 s is undone', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.setAhead(270);
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
  });

  it('does not start a cool-down for a bank that dips when no re-bank is under way', () => {
    const env = world(plain);
    ready(env, 0);
    env.setAhead(100);
    env.tick();
    bank(env, 0); // the entries past 100 s were forgotten with the buffer; the film comes back
    env.setAhead(480);
    env.tick();
    expect(env.flushes).toHaveLength(1);
  });
});

describe('the floor hold and the re-bank share one floor', () => {
  const PEAK_480 = 1_328_000;

  // 360p banked with the hold engaged at 360p, then the re-bank to 480p on top of it.
  function holdAndRebank() {
    const env = world(held);
    env.hls.manifest(env.hls.levels, 1);
    env.hls.fetchLevel(1);
    for (let i = 0; i < 3; i += 1) env.hls.fragLoaded(stats(FAST));
    env.advance(HEALTHY_MS);
    env.hls.fragLoaded(stats(FAST));
    bank(env, 1);
    env.setAhead(480);
    env.hls.fetchLevel(2); // hls.js has stepped up to 480p
    return env;
  }

  it('writes the larger of the two', () => {
    const env = holdAndRebank();
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.flushes[0].floor).toBe(PEAK_480);
    expect(env.hls.config.minAutoBitrate).toBe(PEAK_480);
  });

  it('leaves the 480p tier’s floor when the re-bank is undone', () => {
    const env = holdAndRebank();
    env.tick();
    env.video.dispatchEvent(new Event('seeking'));
    expect(env.hls.config.minAutoBitrate).toBe(PEAK_480); // hls.js fetches 480p: the 480p tier holds it
  });

  it('leaves the 480p tier’s floor when the re-bank is done', () => {
    const env = holdAndRebank();
    env.tick();
    env.hls.bufferFlushed(OWN_FLUSH);
    env.tick(); // the bank is back to 480 s
    expect(env.hls.config.minAutoBitrate).toBe(PEAK_480); // hls.js fetches 480p: the 480p tier holds it
  });

  // Four slow fragments after the four fast ones: the lower middle of the samples (what the release reads) is slow.
  const slowLink = (env) => {
    for (let i = 0; i < 4; i += 1) env.hls.fragLoaded(stats(100));
  };

  it('undoes the re-bank when the hold lets go, whatever else is true of the bank', () => {
    const env = holdAndRebank();
    env.tick();
    slowLink(env); // the bank would not last 600 s at 360p
    expect(env.hls.config.minAutoBitrate).toBe(0);
    expect(env.flushes).toHaveLength(1);
  });

  it('starts the cool-down when the hold lets go during a re-bank', () => {
    const env = holdAndRebank();
    env.tick();
    slowLink(env); // the hold lets go: the re-bank is undone for cause
    const undoneAt = env.now();
    recover(env);
    env.hls.fetchLevel(2);
    env.advance(130_000);
    env.tick();
    expect(env.flushes).toHaveLength(1); // the quiet time is over, the cool-down is not
    env.advance(undoneAt + 600_000 - env.now());
    env.tick();
    expect(env.flushes).toHaveLength(2);
  });

  it('raises the floor with no hold at all on a ladder with no 360p', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
  });
});

describe('counting what the re-bank did (onRebank)', () => {
  const kinds = (env) => env.handlers.onRebank.mock.calls.map(([kind]) => kind);

  it('counts a re-bank started once, however many ticks follow', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.tick();
    env.tick();
    expect(kinds(env)).toEqual(['started']);
  });

  it('counts nothing when no re-bank starts', () => {
    const env = world(plain);
    ready(env, 0, { stepped: false });
    env.tick();
    expect(kinds(env)).toEqual([]);
  });

  it('counts done once, when the buffer is back to its old end, and never undone after it', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.setAhead(300);
    env.hls.bufferFlushed(OWN_FLUSH);
    env.setAhead(479.4);
    env.tick();
    expect(kinds(env)).toEqual(['started']);
    env.setAhead(480);
    env.tick();
    env.tick();
    expect(kinds(env)).toEqual(['started', 'done']);
    env.video.dispatchEvent(new Event('seeking')); // no re-bank is under way: nothing to undo
    expect(kinds(env)).toEqual(['started', 'done']);
  });

  it.each([
    ['a bank under 270 s', (env) => (env.setAhead(269), env.tick())],
    ['fragment trouble', (env) => trouble(env.hls)],
    ['a seek', (env) => env.video.dispatchEvent(new Event('seeking'))],
    ['a stall', (env) => env.video.dispatchEvent(new Event('waiting'))],
    ['destroy', (env) => env.engine.destroy()],
  ])('counts a re-bank undone once on %s, and not again by the events after it', (_name, undo) => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    undo(env);
    env.video.dispatchEvent(new Event('seeking'));
    env.video.dispatchEvent(new Event('waiting'));
    trouble(env.hls);
    expect(kinds(env)).toEqual(['started', 'undone']);
  });

  it('counts an undo with no re-bank under way as nothing, and starts no cool-down', () => {
    const env = world(plain);
    ready(env, 0);
    env.setAhead(100);
    env.tick();
    env.video.dispatchEvent(new Event('seeking'));
    expect(kinds(env)).toEqual([]);
  });

  it('counts a re-bank undone and then started again as two started and one undone', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    env.setAhead(269);
    env.tick();
    const undoneAt = env.now();
    recover(env);
    env.advance(undoneAt + 600_000 - env.now());
    env.tick();
    expect(kinds(env)).toEqual(['started', 'undone', 'started']);
  });

  it('works with no onRebank handler (the native player has none)', () => {
    const env = world(plain);
    delete env.handlers.onRebank;
    ready(env, 0);
    expect(() => env.tick()).not.toThrow();
    env.setAhead(300);
    env.hls.bufferFlushed(OWN_FLUSH);
    env.setAhead(480);
    expect(() => env.tick()).not.toThrow();
    expect(env.hls.config.minAutoBitrate).toBe(0); // done: the floor is off
  });
});

describe('the film bank turning on', () => {
  // The bank holds hls.js on the rung it is fetching: the re-bank's own conditions stay as they were.
  const onRung1 = { levelAt: () => 1, frontLevel: () => 1 };

  it('undoes a re-bank under way: the floor comes off at once and it is counted', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick();
    expect(env.hls.config.minAutoBitrate).toBe(1_000_000);
    env.engine.bankOn(onRung1);
    expect(env.hls.config.minAutoBitrate).toBe(0);
    expect(env.handlers.onRebank.mock.calls).toEqual([['started'], ['undone']]);
  });

  it('starts no cool-down when no re-bank is under way: the first one after the release may start', () => {
    const env = world(plain);
    ready(env, 0);
    env.engine.bankOn(onRung1);
    env.engine.bankRelease(1);
    env.tick();
    expect(env.flushes).toHaveLength(1);
    expect(env.handlers.onRebank.mock.calls).toEqual([['started']]);
  });

  it('undoes a re-bank under way and starts no cool-down', () => {
    const env = world(plain);
    ready(env, 0);
    env.tick(); // a re-bank starts
    env.engine.bankOn(onRung1);
    env.engine.bankRelease(1);
    recover(env);
    env.hls.fetchLevel(1);
    env.advance(130_000);
    env.tick();
    expect(env.flushes).toHaveLength(2);
  });

  it('starts no re-bank while it is on, though every condition of one holds', () => {
    const env = world(plain);
    ready(env, 0);
    env.engine.bankOn(onRung1);
    env.tick();
    expect(env.flushes).toEqual([]);
    expect(env.hls.config.minAutoBitrate).toBe(0);
    expect(env.handlers.onRebank).not.toHaveBeenCalled();
  });
});
