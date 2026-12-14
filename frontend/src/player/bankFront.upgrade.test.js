import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRST_BYTE_MS, UPGRADE_RETRY_S, createBankFront } from './bankFront.js';
import { createSegmentBank } from './segmentBank.js';

// The front's upgrade path (held-upgrade-plan.md, decisions 2 and 5): its own state, cancelled first by every entry
// point that starts or changes an ordinary request.

const RUNGS = [
  { id: 'r240', height: 240, kbps: 400, playlistUrl: '/api/s/1/r240/index.m3u8' },
  { id: 'r360', height: 360, kbps: 900, playlistUrl: '/api/s/1/r360/index.m3u8' },
  { id: 'r480', height: 480, kbps: 1800, playlistUrl: '/api/s/1/r480/index.m3u8' },
];
const T0 = 1_000_000;

const segUrl = (rung, n) => new URL(`/api/s/1/${rung}/seg-${n}.ts`, globalThis.location.href).href;
const playlistText = (count = 40) =>
  `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n${Array.from(
    { length: count },
    (_, i) => `#EXTINF:4.000,\nseg-${i}.ts`,
  ).join('\n')}\n#EXT-X-ENDLIST\n`;

// A fake fetch: each call stays open until the test answers it.
function makeServer() {
  const server = { calls: [], open: 0, maxOpen: 0, ignoreAbort: false };
  server.fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const call = { url, init, settled: false, aborted: false };
      const waiting = [];
      server.open += 1;
      server.maxOpen = Math.max(server.maxOpen, server.open);
      const settle = () => {
        if (!call.settled) server.open -= 1;
        call.settled = true;
      };
      init.signal.addEventListener('abort', () => {
        call.aborted = true;
        settle();
        if (server.ignoreAbort) return;
        reject(new DOMException('aborted', 'AbortError'));
        waiting.splice(0).forEach((w) => w.rej(new DOMException('aborted', 'AbortError')));
      });
      call.status = (status, retryAfter = null) => {
        settle();
        resolve({ status, headers: { get: (n) => (n === 'Retry-After' ? retryAfter : null) } });
      };
      call.fail = () => {
        settle();
        reject(new TypeError('Failed to fetch'));
      };
      call.respond = () => {
        const queue = [];
        let ended = false;
        const reader = {
          read() {
            if (queue.length > 0) return Promise.resolve(queue.shift());
            if (ended) return Promise.resolve({ done: true });
            return new Promise((res, rej) => waiting.push({ res, rej }));
          },
        };
        resolve({ status: 200, headers: { get: () => null }, body: { getReader: () => reader } });
        return {
          send(bytes) {
            const item = { done: false, value: bytes };
            const w = waiting.shift();
            if (w) w.res(item);
            else queue.push(item);
          },
          end() {
            ended = true;
            settle();
            waiting.splice(0).forEach((w) => w.res({ done: true }));
          },
        };
      };
      server.calls.push(call);
    });
  return server;
}

const flush = () => vi.advanceTimersByTimeAsync(0);

async function complete(call, { size = 1000, firstMs = 0, bodyMs = 0 } = {}) {
  await vi.advanceTimersByTimeAsync(firstMs);
  const r = call.respond();
  r.send(new Uint8Array(size).fill(7));
  await vi.advanceTimersByTimeAsync(bodyMs);
  r.end();
  await flush();
}

async function answerPlaylist(call) {
  const r = call.respond();
  r.send(new TextEncoder().encode(playlistText()));
  r.end();
  await flush();
}

// Every front a test makes: stopped in afterEach, so no fetch, retry or pause timer outlives its test.
const fronts = [];

function setup(options = {}) {
  const server = makeServer();
  const bank = createSegmentBank();
  const seen = { kbps: [], attempts: [], stopped: 0, lost: 0 };
  const front = createBankFront({
    rungs: RUNGS,
    bank,
    fetch: server.fetch,
    onThroughput: (kbps) => seen.kbps.push(kbps),
    onAttempt: (report) => seen.attempts.push(report),
    onStopped: () => {
      seen.stopped += 1;
    },
    onSessionLost: () => {
      seen.lost += 1;
    },
    ...options,
  });
  fronts.push(front);
  return { server, bank, front, seen };
}

// Armed with the three playlists, started at seq 0 with all the film wanted already held: the front has nothing to
// fetch, so a pass may run.
async function idle(options) {
  const t = setup(options);
  t.front.arm();
  for (let i = 0; i < 3; i += 1) {
    await flush();
    await answerPlaylist(t.server.calls.at(-1));
  }
  t.front.update({ filmAhead: 1000, need: 1000 });
  t.front.start({ seq: 0, rung: 'r480' });
  await flush();
  return t;
}

// A pass over `seqs` at r480 that records what it is told.
function startPass(
  t,
  { seqs = [10, 11, 12], probe = false, stored = true, gate = true, hook = () => {} } = {},
) {
  const log = { landed: [], gates: [], ended: [], callsAtEnd: [] };
  const started = t.front.startUpgrade({
    segments: seqs.map((seq, i) => ({ seq, url: segUrl('r480', seq), probe: probe && i === 0 })),
    onLanded: (seq, bytes, timings) => {
      log.landed.push({ seq, size: bytes.byteLength, timings });
      return stored;
    },
    shouldContinue: (figures) => {
      log.gates.push(figures);
      return gate;
    },
    onEnded: (reason, figures) => {
      log.callsAtEnd.push(t.server.calls.length);
      hook(reason);
      log.ended.push({ reason, figures });
    },
  });
  return { log, started };
}

// From inside `onEnded`: tries to start another pass and notes what the front looks like at that moment.
const restartProbe = (t, seen) => () => {
  seen.push({
    again: t.front.startUpgrade({
      segments: [{ seq: 20, url: segUrl('r480', 20) }],
      onLanded: () => true,
      shouldContinue: () => true,
      onEnded: () => {},
    }),
    paused: t.front.isPaused(),
    finished: t.front.isFinished(),
    fetching: t.front.fetching(),
  });
};
const asked20 = (t) => t.server.calls.some((c) => c.url === segUrl('r480', 20));

const upgradeCalls = (t) => t.server.calls.slice(3);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  // stop() cancels a pass and clears the front's fetch, retry and pause timers; it runs before the clock is restored.
  for (const front of fronts.splice(0)) front.stop();
  vi.useRealTimers();
});

describe('the upgrade path: a pass', () => {
  it('fetches its segments one at a time, in order, and tells each landing and the end once', async () => {
    const t = await idle();
    const { log, started } = startPass(t, { probe: true });
    expect(started).toBe(true);
    expect(t.front.upgradeActive()).toBe(true);
    expect(upgradeCalls(t).map((c) => c.url)).toEqual([segUrl('r480', 10)]);
    expect(t.server.open).toBe(1);

    await complete(upgradeCalls(t)[0], { size: 500, firstMs: 50, bodyMs: 100 });
    expect(log.landed).toEqual([
      {
        seq: 10,
        size: 500,
        timings: {
          start: T0,
          first: T0 + 50,
          end: T0 + 150,
          attempts: 1,
          saw503: false,
          probe: true,
        },
      },
    ]);
    expect(log.gates.map((g) => g.landed)).toEqual([1]);
    expect(upgradeCalls(t).map((c) => c.url)).toEqual([segUrl('r480', 10), segUrl('r480', 11)]);

    await complete(upgradeCalls(t)[1], { size: 600 });
    await complete(upgradeCalls(t)[2], { size: 700 });
    expect(t.server.maxOpen).toBe(1);
    expect(log.landed.map((l) => [l.seq, l.timings.probe])).toEqual([
      [10, true],
      [11, false],
      [12, false],
    ]);
    // The gate runs after each landed segment but the last.
    expect(log.gates.map((g) => g.landed)).toEqual([1, 2]);
    expect(log.gates[1]).toEqual({
      landed: 2,
      bytes: 1100,
      retried: 0,
      startedAt: T0,
      wallMs: 150,
      timings: [log.landed[0].timings, log.landed[1].timings],
    });
    expect(log.ended).toHaveLength(1);
    expect(log.ended[0].reason).toBe('done');
    expect(log.ended[0].figures).toMatchObject({ landed: 3, bytes: 1800, retried: 0, wallMs: 150 });
    expect(t.front.upgradeActive()).toBe(false);
  });

  it('ends with the gate when shouldContinue says no, and fetches nothing more', async () => {
    const t = await idle();
    const { log } = startPass(t, { gate: false });
    await complete(upgradeCalls(t)[0]);
    expect(log.ended.map((e) => e.reason)).toEqual(['gate']);
    expect(log.ended[0].figures.landed).toBe(1);
    expect(upgradeCalls(t)).toHaveLength(1);
    expect(t.front.upgradeActive()).toBe(false);
  });

  it('ends when the caller did not store the segment', async () => {
    const t = await idle();
    const { log } = startPass(t, { stored: false });
    await complete(upgradeCalls(t)[0]);
    expect(log.ended.map((e) => e.reason)).toEqual(['not-stored']);
    expect(log.gates).toHaveLength(0);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('is over at once when onLanded cancels the pass itself, and the gate is not asked', async () => {
    const t = await idle();
    const ended = [];
    t.front.startUpgrade({
      segments: [
        { seq: 10, url: segUrl('r480', 10) },
        { seq: 11, url: segUrl('r480', 11) },
      ],
      onLanded: () => {
        t.front.cancelUpgrade('mine');
        return true;
      },
      shouldContinue: () => {
        throw new Error('the gate must not run');
      },
      onEnded: (reason) => ended.push(reason),
    });
    await complete(upgradeCalls(t)[0]);
    expect(ended).toEqual(['mine']);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('is over at once when the gate cancels the pass itself, and no more is fetched', async () => {
    const t = await idle();
    const ended = [];
    t.front.startUpgrade({
      segments: [
        { seq: 10, url: segUrl('r480', 10) },
        { seq: 11, url: segUrl('r480', 11) },
      ],
      onLanded: () => true,
      shouldContinue: () => {
        t.front.cancelUpgrade('mine');
        return true;
      },
      onEnded: (reason) => ended.push(reason),
    });
    await complete(upgradeCalls(t)[0]);
    expect(ended).toEqual(['mine']);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('refuses to start while another pass is active, leaving it as it was', async () => {
    const t = await idle();
    const first = startPass(t);
    const second = startPass(t, { seqs: [30] });
    expect(second.started).toBe(false);
    expect(second.log.ended).toEqual([]);
    expect(upgradeCalls(t)).toHaveLength(1);
    await complete(upgradeCalls(t)[0]);
    expect(first.log.landed.map((l) => l.seq)).toEqual([10]);
    expect(second.log.landed).toEqual([]);
  });

  it('refuses with nothing to fetch, before it is armed, once stopped or finishing, while paused, and over a fetch in flight', async () => {
    const empty = await idle();
    expect(empty.front.startUpgrade({ segments: [] })).toBe(false);

    const unarmed = setup();
    expect(startPass(unarmed).started).toBe(false);

    const stopped = await idle();
    stopped.front.stop();
    expect(startPass(stopped).started).toBe(false);

    const finishing = await idle();
    finishing.front.finish();
    expect(startPass(finishing).started).toBe(false);

    const paused = await idle();
    paused.front.pause();
    expect(startPass(paused).started).toBe(false);
    expect(paused.front.upgradeActive()).toBe(false);

    const busy = await idle();
    busy.front.update({ filmAhead: 0, need: 1000 }); // the ordinary fetch of seq 0 starts
    expect(startPass(busy).started).toBe(false);
    expect(busy.front.upgradeActive()).toBe(false);
  });

  it('refuses while an ordinary retry is pending', async () => {
    const t = await idle();
    t.front.update({ filmAhead: 0, need: 1000 });
    t.server.calls.at(-1).fail(); // a network error: a retry wait begins
    await flush();
    expect(startPass(t).started).toBe(false);
  });
});

describe('the upgrade path: untouched state', () => {
  it('leaves position, window, in-flight, fetching, throughput and attempts exactly as they were, and stores nothing', async () => {
    const t = await idle();
    // One ordinary fetch first, so the window holds an entry that a pass could disturb.
    t.front.update({ filmAhead: 0, need: 4 });
    await complete(t.server.calls.at(-1), { size: 800, firstMs: 100, bodyMs: 400 });
    await flush();
    const base = t.server.calls.length;
    const before = {
      position: t.front.position(),
      chosen: t.front.chosenRung(),
      window: t.front.window(),
      inFlight: t.front.inFlight(),
      fetching: t.front.fetching(),
      kbps: [...t.seen.kbps],
      attempts: [...t.seen.attempts],
      held: t.bank.hasSegment(10),
      paused: t.front.isPaused(),
    };
    expect(before.window.measuredS).toBe(4);

    const { log } = startPass(t);
    // During a transfer: nothing the ordinary readers see.
    const call = t.server.calls[base];
    const r = call.respond();
    r.send(new Uint8Array(100));
    await flush();
    expect(t.front.inFlight()).toEqual([]);
    expect(t.front.fetching()).toBeNull();
    expect(t.front.position()).toEqual(before.position);
    r.end();
    await flush();
    for (const i of [1, 2]) {
      await complete(t.server.calls[base + i], { size: 3000, firstMs: 900, bodyMs: 700 });
    }
    expect(log.ended.map((e) => e.reason)).toEqual(['done']);

    expect({
      position: t.front.position(),
      chosen: t.front.chosenRung(),
      window: t.front.window(),
      inFlight: t.front.inFlight(),
      fetching: t.front.fetching(),
      kbps: t.seen.kbps,
      attempts: t.seen.attempts,
      held: t.bank.hasSegment(10),
      paused: t.front.isPaused(),
    }).toEqual(before);
  });
});

describe('the upgrade path: failures', () => {
  it('waits out 503s with Retry-After with the front backoff, one stopwatch across the attempts', async () => {
    const t = await idle();
    const { log } = startPass(t, { seqs: [10] });
    upgradeCalls(t)[0].status(503, 1);
    await flush();
    expect(upgradeCalls(t)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(upgradeCalls(t)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); // 1 s: Retry-After x 2^0
    expect(upgradeCalls(t)).toHaveLength(2);
    upgradeCalls(t)[1].status(503, 1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(upgradeCalls(t)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // 2 s: x 2^1
    expect(upgradeCalls(t)).toHaveLength(3);
    await complete(upgradeCalls(t)[2], { size: 100, firstMs: 40, bodyMs: 60 });
    expect(log.landed[0].timings).toEqual({
      start: T0,
      first: T0 + 3000 + 40,
      end: T0 + 3000 + 100,
      attempts: 3,
      saw503: true,
      probe: false,
    });
    expect(log.ended[0].reason).toBe('done');
    expect(log.ended[0].figures.retried).toBe(1);
  });

  it('caps one wait at five seconds and gives up after UPGRADE_RETRY_S of wall time on one segment', async () => {
    expect(UPGRADE_RETRY_S).toBe(60);
    const t = await idle();
    const { log } = startPass(t, { seqs: [10, 11] });
    for (let i = 0; i < 12; i += 1) {
      upgradeCalls(t)[i].status(503, 5);
      await vi.advanceTimersByTimeAsync(5000);
    }
    // Attempts at 0, 5, ... 60 s: the thirteenth, at 60 s, is the last.
    expect(upgradeCalls(t)).toHaveLength(13);
    expect(log.ended).toEqual([]);
    upgradeCalls(t)[12].status(503, 5);
    await flush();
    expect(log.ended.map((e) => e.reason)).toEqual(['retry-limit']);
    expect(log.ended[0].figures.wallMs).toBe(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(upgradeCalls(t)).toHaveLength(13);
    expect(t.front.upgradeActive()).toBe(false);
  });

  it('starts the retry limit again for each segment', async () => {
    const t = await idle();
    const { log } = startPass(t, { seqs: [10, 11] });
    for (let i = 0; i < 11; i += 1) {
      upgradeCalls(t)[i].status(503, 5);
      await vi.advanceTimersByTimeAsync(5000);
    }
    await complete(upgradeCalls(t)[11]); // lands at 55 s
    upgradeCalls(t)[12].status(503, 5);
    await vi.advanceTimersByTimeAsync(5000); // 5 s into the second segment, 60 s into the pass
    expect(upgradeCalls(t)).toHaveLength(14);
    expect(log.ended).toEqual([]);
  });

  it('ends on a network error', async () => {
    const t = await idle();
    const { log } = startPass(t);
    upgradeCalls(t)[0].fail();
    await flush();
    expect(log.ended.map((e) => e.reason)).toEqual(['network']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('ends on a first byte that never comes', async () => {
    const t = await idle();
    const { log } = startPass(t);
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_MS);
    expect(log.ended.map((e) => e.reason)).toEqual(['timeout']);
    expect(upgradeCalls(t)[0].aborted).toBe(true);
  });

  it('ends on a plain 503 and on any other status, without pausing the front', async () => {
    const plain = await idle();
    const a = startPass(plain);
    upgradeCalls(plain)[0].status(503);
    await flush();
    expect(a.log.ended.map((e) => e.reason)).toEqual(['unavailable']);
    expect(plain.front.isPaused()).toBe(false);

    const other = await idle();
    const b = startPass(other);
    upgradeCalls(other)[0].status(500);
    await flush();
    expect(b.log.ended.map((e) => e.reason)).toEqual(['status']);
  });

  it('on a 404 mid-pass ends it, stops the front and tells the session is lost, once', async () => {
    const t = await idle();
    const seen = [];
    const { log } = startPass(t, { hook: restartProbe(t, seen) });
    await complete(upgradeCalls(t)[0]);
    upgradeCalls(t)[1].status(404);
    await flush();
    expect(log.landed.map((l) => l.seq)).toEqual([10]);
    expect(log.ended.map((e) => e.reason)).toEqual(['session-lost']);
    expect(seen.map((x) => x.again)).toEqual([false]); // the front was stopped before onEnded
    expect(t.seen).toMatchObject({ lost: 1, stopped: 0 });
    expect(t.front.upgradeActive()).toBe(false);
    t.front.update({ filmAhead: 0, need: 1000 });
    expect(upgradeCalls(t)).toHaveLength(2); // the front is stopped
  });

  it('on a 410 ends it, stops the front and tells it was stopped, once', async () => {
    const t = await idle();
    const seen = [];
    const { log } = startPass(t, { hook: restartProbe(t, seen) });
    upgradeCalls(t)[0].status(410);
    await flush();
    expect(log.ended.map((e) => e.reason)).toEqual(['stopped']);
    expect(seen.map((x) => x.again)).toEqual([false]);
    expect(asked20(t)).toBe(false);
    expect(t.seen).toMatchObject({ lost: 0, stopped: 1 });
  });
});

describe('the upgrade path: cancel', () => {
  it('aborts the fetch under way and tells the reason once; a second cancel does nothing', async () => {
    const t = await idle();
    const { log } = startPass(t);
    expect(t.front.cancelUpgrade('because')).toBe(true);
    expect(upgradeCalls(t)[0].aborted).toBe(true);
    expect(log.ended.map((e) => e.reason)).toEqual(['because']);
    expect(t.front.upgradeActive()).toBe(false);
    expect(t.front.cancelUpgrade('again')).toBe(false);
    await flush();
    expect(log.ended).toHaveLength(1);
    expect(log.landed).toEqual([]);
  });

  it('cancelling during a retry wait starts no new request and calls nothing after the end', async () => {
    const t = await idle();
    const { log } = startPass(t);
    upgradeCalls(t)[0].status(503, 1);
    await flush();
    t.front.cancelUpgrade('mid-wait');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(upgradeCalls(t)).toHaveLength(1);
    expect(log.ended.map((e) => e.reason)).toEqual(['mid-wait']);
    expect(log.landed).toEqual([]);
  });

  it('cancelling during a transfer loses only its bytes', async () => {
    const t = await idle();
    const { log } = startPass(t);
    const r = upgradeCalls(t)[0].respond();
    r.send(new Uint8Array(400));
    await flush();
    t.front.cancelUpgrade('mid-transfer');
    r.end();
    await flush();
    expect(log.landed).toEqual([]);
    expect(log.ended.map((e) => e.reason)).toEqual(['mid-transfer']);
    expect(log.ended[0].figures).toMatchObject({ landed: 0, bytes: 0 });
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('hears nothing from a response that arrives after the cancel', async () => {
    const t = await idle();
    t.server.ignoreAbort = true;
    const { log } = startPass(t);
    t.front.cancelUpgrade('early');
    await complete(upgradeCalls(t)[0], { size: 900 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log.landed).toEqual([]);
    expect(log.gates).toEqual([]);
    expect(log.ended.map((e) => e.reason)).toEqual(['early']);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('lets a pass that ended on its own start the next one from onEnded', async () => {
    const t = await idle();
    const seen = [];
    startPass(t, { seqs: [10], hook: restartProbe(t, seen) });
    await complete(upgradeCalls(t)[0]);
    expect(seen.map((x) => x.again)).toEqual([true]);
    expect(upgradeCalls(t).at(-1).url).toBe(segUrl('r480', 20));
  });

  it('refuses a pass started from the onEnded of a cancel by the caller', async () => {
    const t = await idle();
    const seen = [];
    startPass(t, { hook: restartProbe(t, seen) });
    t.front.cancelUpgrade('mine');
    expect(seen.map((x) => x.again)).toEqual([false]);
    expect(asked20(t)).toBe(false);
    expect(t.front.cancelUpgrade('mine')).toBe(false);
  });

  it('can start one after a cancel has finished', async () => {
    const t = await idle();
    startPass(t);
    t.front.cancelUpgrade('mine');
    expect(startPass(t, { seqs: [20] }).started).toBe(true);
  });
});

// Errors the front reports after its own work (queued as uncaught): collected instead of thrown.
function captureSurfaced() {
  const queued = [];
  vi.stubGlobal('queueMicrotask', (fn) => queued.push(fn));
  return () =>
    queued.map((fn) => {
      try {
        fn();
      } catch (error) {
        return error;
      }
      return null;
    });
}

describe('the upgrade path: a callback that throws', () => {
  it('ends the pass with the error when onLanded throws, and the front is free', async () => {
    const t = await idle();
    const boom = new Error('boom');
    const ended = [];
    t.front.startUpgrade({
      segments: [
        { seq: 10, url: segUrl('r480', 10) },
        { seq: 11, url: segUrl('r480', 11) },
      ],
      onLanded: () => {
        throw boom;
      },
      shouldContinue: () => true,
      onEnded: (reason, figures, error) => ended.push({ reason, figures, error }),
    });
    await complete(upgradeCalls(t)[0]);
    expect(ended).toHaveLength(1);
    expect(ended[0].reason).toBe('error');
    expect(ended[0].error).toBe(boom);
    expect(t.front.upgradeActive()).toBe(false);
    expect(upgradeCalls(t)).toHaveLength(1);
    expect(startPass(t, { seqs: [20] }).started).toBe(true);
  });

  it('ends the pass with the error when shouldContinue throws, and the front is free', async () => {
    const t = await idle();
    const boom = new Error('gate broke');
    const ended = [];
    t.front.startUpgrade({
      segments: [
        { seq: 10, url: segUrl('r480', 10) },
        { seq: 11, url: segUrl('r480', 11) },
      ],
      onLanded: () => true,
      shouldContinue: () => {
        throw boom;
      },
      onEnded: (reason, figures, error) => ended.push({ reason, figures, error }),
    });
    await complete(upgradeCalls(t)[0]);
    expect(ended.map((e) => [e.reason, e.error])).toEqual([['error', boom]]);
    expect(ended[0].figures.landed).toBe(1);
    expect(t.front.upgradeActive()).toBe(false);
    expect(upgradeCalls(t)).toHaveLength(1);
    expect(startPass(t, { seqs: [20] }).started).toBe(true);
  });
});

describe('the upgrade path: every entry point of the front', () => {
  // Each cancels a running pass first, before anything it does itself.
  const cancellers = {
    stop: (t) => t.front.stop(),
    finish: (t) => t.front.finish(),
    pause: (t) => t.front.pause(),
    abandon: (t) => t.front.abandon(),
    move: (t) => t.front.movePast(5),
    start: (t) => t.front.start({ seq: 3, rung: 'r480' }),
    forced: (t) => t.front.fetchNow(),
    fetch: (t) => t.front.update({ filmAhead: 0, need: 1000 }),
    caller: (t) => t.front.cancelUpgrade('caller'),
  };

  it.each(Object.entries(cancellers))('%s cancels the pass', async (reason, call) => {
    const t = await idle();
    const seen = [];
    const { log } = startPass(t, { hook: restartProbe(t, seen) });
    call(t);
    expect(log.ended.map((e) => e.reason)).toEqual([reason]);
    // From inside onEnded the entry point is not done: no new pass, no request, the front not yet changed.
    expect(seen).toEqual([{ again: false, paused: false, finished: false, fetching: null }]);
    expect(asked20(t)).toBe(false);
    expect(t.front.upgradeActive()).toBe(false);
    expect(upgradeCalls(t)[0].aborted).toBe(true);
    await flush();
    expect(log.ended).toHaveLength(1);
  });

  it('cancels first: a fetch now sees no pass left, and its own fetch is the next request', async () => {
    const t = await idle();
    const { log } = startPass(t);
    t.front.fetchNow();
    expect(log.ended.map((e) => e.reason)).toEqual(['forced']);
    expect(upgradeCalls(t).at(-1).url).toBe(segUrl('r480', 0));
  });

  it('update leaves the pass running when nothing is wanted, and cancels it when the front fetches', async () => {
    const t = await idle();
    const { log } = startPass(t);
    t.front.update({ filmAhead: 1000, need: 1000 });
    t.front.update({ filmAhead: 2000, need: 1000 });
    await flush();
    expect(log.ended).toEqual([]);
    expect(t.front.upgradeActive()).toBe(true);
    expect(upgradeCalls(t)).toHaveLength(1);

    t.front.update({ filmAhead: 0, need: 1000 });
    expect(log.ended.map((e) => e.reason)).toEqual(['fetch']);
    expect(log.callsAtEnd).toEqual([4]); // cancelled before the ordinary request was made
    expect(upgradeCalls(t)[0].aborted).toBe(true);
    expect(upgradeCalls(t).at(-1).url).toBe(segUrl('r480', 0));
  });

  it('leaves the pass running when film is wanted but nothing is fetchable (the end of the film)', async () => {
    const t = await idle();
    t.front.movePast(39); // the last segment of the 40: nothing lies beyond it
    const { log } = startPass(t);
    t.front.update({ filmAhead: 0, need: 1000 });
    t.front.arm();
    t.front.update({ filmAhead: 0, need: 2000 });
    await flush();
    expect(log.ended).toEqual([]);
    expect(t.front.upgradeActive()).toBe(true);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('leaves the pass running when a held run is skipped and nothing is fetchable beyond it', async () => {
    const t = await idle();
    for (let seq = 0; seq < 40; seq += 1) {
      t.bank.putSegment({
        seq,
        rung: 'r480',
        start: seq * 4,
        end: seq * 4 + 4,
        bytes: new ArrayBuffer(10),
        timings: { start: 0, first: 0, end: 0 },
      });
    }
    const { log } = startPass(t);
    t.front.update({ filmAhead: 0, need: 1000 }); // wanted: everything is held, so the front fetches nothing
    await flush();
    expect(log.ended).toEqual([]);
    expect(t.front.position().seq).toBe(40);
  });

  it('pump (arm again) leaves the pass running with nothing to start', async () => {
    const t = await idle();
    const { log } = startPass(t);
    t.front.arm();
    await flush();
    expect(log.ended).toEqual([]);
    expect(t.front.upgradeActive()).toBe(true);
  });

  it('pump fetches a missing playlist and cancels the pass before that request', async () => {
    const t = await idle();
    const seen = [];
    const { log } = startPass(t, { hook: restartProbe(t, seen) });
    const held = t.bank.getPlaylist;
    t.bank.getPlaylist = (id) => (id === 'r480' ? null : held(id)); // the bank lost a playlist
    const before = t.server.calls.length;
    t.front.update({ filmAhead: 1000, need: 1000 });
    expect(log.ended.map((e) => e.reason)).toEqual(['playlist']);
    expect(log.callsAtEnd).toEqual([before]);
    expect(seen.map((x) => x.again)).toEqual([false]);
    expect(asked20(t)).toBe(false);
    expect(t.server.calls.at(-1).url).toContain('r480/index.m3u8');
  });

  it('serverAnswered and resume leave the pass running when the front is not paused', async () => {
    const t = await idle();
    const { log } = startPass(t);
    t.front.serverAnswered();
    await flush();
    expect(log.ended).toEqual([]);
    expect(t.front.upgradeActive()).toBe(true);
  });

  it('a boundary copy due cancels the pass as the boundary fetch starts, not before', async () => {
    const t = await idle();
    // Seq 4 is held at another rung: fetching seq 5 at 480p leaves its boundary copy due.
    t.bank.putSegment({
      seq: 4,
      rung: 'r360',
      start: 16,
      end: 20,
      bytes: new ArrayBuffer(10),
      timings: { start: 0, first: 0, end: 0 },
    });
    t.front.start({ seq: 5, rung: 'r480' });
    t.front.update({ filmAhead: 0, need: 4 });
    await flush();
    await complete(t.server.calls.at(-1), { size: 10 });
    expect(t.front.position().seq).toBe(6);
    const seen = [];
    const { log } = startPass(t, { hook: restartProbe(t, seen) });
    t.front.update({ filmAhead: 4, need: 4 }); // not wanted: the copy waits
    expect(log.ended).toEqual([]);
    t.front.update({ filmAhead: 0, need: 1000 });
    expect(log.ended.map((e) => e.reason)).toEqual(['boundary']);
    expect(seen.map((x) => x.again)).toEqual([false]);
    expect(asked20(t)).toBe(false);
    expect(log.callsAtEnd).toEqual([t.server.calls.length - 1]); // before the copy's request
    expect(t.front.boundaryFetching()).toEqual({ seq: 4, rung: 'r480' });
  });
});

describe('the upgrade path: an onEnded that changes the front before the ordinary request', () => {
  const changes = {
    fetchNow: (t) => t.front.fetchNow(),
    stop: (t) => t.front.stop(),
    pause: (t) => t.front.pause(),
    finish: (t) => t.front.finish(),
  };
  const requestsFor = (t, url) => t.server.calls.filter((c) => c.url === url).length;

  it.each(Object.keys(changes))(
    'the fetch of a segment: onEnded calling %s leaves one request or none, never two',
    async (name) => {
      const t = await idle();
      startPass(t, { hook: () => changes[name](t) });
      t.front.update({ filmAhead: 0, need: 1000 });
      await flush();
      expect(requestsFor(t, segUrl('r480', 0))).toBe(name === 'fetchNow' ? 1 : 0);
      if (name === 'fetchNow') expect(t.server.open).toBe(1);
    },
  );

  it('the fetch of a segment: onEnded calling setRung starts no request at the old rung', async () => {
    const t = await idle();
    startPass(t, { hook: () => t.front.setRung('r360') });
    t.front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(requestsFor(t, segUrl('r480', 0))).toBe(0);
    expect(t.server.calls).toHaveLength(3 + 1); // the three playlists and the pass's own request
    expect(t.front.chosenRung()).toBe('r360');
  });

  it.each([
    ['movePast', (t) => t.front.movePast(5), 6],
    ['start', (t) => t.front.start({ seq: 7, rung: 'r480' }), 7],
  ])(
    'the fetch of a segment: onEnded calling %s leaves one request, for the new position only',
    async (name, move, seq) => {
      const t = await idle();
      startPass(t, { hook: () => move(t) });
      t.front.update({ filmAhead: 0, need: 1000 });
      await flush();
      expect(requestsFor(t, segUrl('r480', 0))).toBe(0);
      expect(t.server.calls.slice(4).map((c) => c.url)).toEqual([segUrl('r480', seq)]);
      expect(t.server.open).toBe(1);
    },
  );

  async function withBoundaryDue(hookName) {
    const t = await idle();
    t.bank.putSegment({
      seq: 4,
      rung: 'r360',
      start: 16,
      end: 20,
      bytes: new ArrayBuffer(10),
      timings: { start: 0, first: 0, end: 0 },
    });
    t.front.start({ seq: 5, rung: 'r480' });
    t.front.update({ filmAhead: 0, need: 4 });
    await flush();
    await complete(t.server.calls.at(-1), { size: 10 });
    startPass(t, { hook: () => changes[hookName](t) });
    const before = t.server.calls.length;
    t.front.update({ filmAhead: 0, need: 1000 });
    await flush();
    return { t, before };
  }

  it.each(['stop', 'pause', 'finish'])(
    'the boundary copy: onEnded calling %s starts no request',
    async (name) => {
      const { t, before } = await withBoundaryDue(name);
      expect(t.server.calls).toHaveLength(before);
    },
  );

  it('the boundary copy: onEnded calling fetchNow leaves the one request it started, for the next segment', async () => {
    const { t, before } = await withBoundaryDue('fetchNow');
    expect(t.server.calls).toHaveLength(before + 1);
    expect(t.server.calls.at(-1).url).toBe(segUrl('r480', 6));
    expect(t.server.open).toBe(1);
  });

  it.each(['stop', 'pause', 'finish'])(
    'the playlist: onEnded calling %s starts no request',
    async (name) => {
      const t = await idle();
      startPass(t, { hook: () => changes[name](t) });
      const held = t.bank.getPlaylist;
      t.bank.getPlaylist = (id) => (id === 'r480' ? null : held(id));
      const before = t.server.calls.length;
      t.front.update({ filmAhead: 1000, need: 1000 });
      await flush();
      expect(t.server.calls).toHaveLength(before);
    },
  );
});

describe('the upgrade path: errors are not lost and do not unwind the front', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a throw from onLanded after the callback ended the pass itself', async () => {
    const t = await idle();
    const surfaced = captureSurfaced();
    const boom = new Error('late throw');
    const ended = [];
    t.front.startUpgrade({
      segments: [{ seq: 10, url: segUrl('r480', 10) }],
      onLanded: () => {
        t.front.cancelUpgrade('x');
        throw boom;
      },
      shouldContinue: () => true,
      onEnded: (reason) => ended.push(reason),
    });
    await complete(upgradeCalls(t)[0]);
    expect(ended).toEqual(['x']);
    expect(surfaced()).toEqual([boom]);
  });

  it('reports a throw from shouldContinue after the callback ended the pass itself', async () => {
    const t = await idle();
    const surfaced = captureSurfaced();
    const boom = new Error('late gate throw');
    t.front.startUpgrade({
      segments: [
        { seq: 10, url: segUrl('r480', 10) },
        { seq: 11, url: segUrl('r480', 11) },
      ],
      onLanded: () => true,
      shouldContinue: () => {
        t.front.cancelUpgrade('x');
        throw boom;
      },
      onEnded: () => {},
    });
    await complete(upgradeCalls(t)[0]);
    expect(surfaced()).toEqual([boom]);
  });

  it('does not report a throw as well when the throw itself ended the pass', async () => {
    const t = await idle();
    const surfaced = captureSurfaced();
    t.front.startUpgrade({
      segments: [{ seq: 10, url: segUrl('r480', 10) }],
      onLanded: () => {
        throw new Error('once');
      },
      shouldContinue: () => true,
      onEnded: () => {},
    });
    await complete(upgradeCalls(t)[0]);
    expect(surfaced()).toEqual([]);
  });

  it('a throwing onEnded during stop() leaves the front stopped, and the error is reported', async () => {
    const t = await idle();
    const surfaced = captureSurfaced();
    const boom = new Error('ended broke');
    t.front.startUpgrade({
      segments: [{ seq: 10, url: segUrl('r480', 10) }],
      onLanded: () => true,
      shouldContinue: () => true,
      onEnded: () => {
        throw boom;
      },
    });
    expect(() => t.front.stop()).not.toThrow();
    expect(surfaced()).toEqual([boom]);
    expect(startPass(t).started).toBe(false); // stopped
    t.front.update({ filmAhead: 0, need: 1000 });
    expect(upgradeCalls(t)).toHaveLength(1); // nothing fetched by a stopped front
  });

  it.each([
    [410, 'stopped', 'stopped'],
    [404, 'lost', 'session-lost'],
  ])('a %s whose onEnded throws still stops the front and tells its owner', async (status, key) => {
    const t = await idle();
    const surfaced = captureSurfaced();
    const boom = new Error('ended broke');
    t.front.startUpgrade({
      segments: [{ seq: 10, url: segUrl('r480', 10) }],
      onLanded: () => true,
      shouldContinue: () => true,
      onEnded: () => {
        throw boom;
      },
    });
    upgradeCalls(t)[0].status(status);
    await flush();
    expect(t.seen[key]).toBe(1);
    expect(surfaced()).toEqual([boom]);
    expect(startPass(t).started).toBe(false);
  });
});

describe('the upgrade path: the stopwatch', () => {
  // An ordinary network error, its retry wait (stopwatch on), film no longer wanted (off, holding 1 s), the retry
  // doing nothing, then a pass (or not), then film wanted again and the fetch completing.
  async function windowAfter(withPass) {
    const t = await idle();
    t.front.update({ filmAhead: 0, need: 1000 });
    t.server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(1000);
    t.front.update({ filmAhead: 1000, need: 1000 });
    await vi.advanceTimersByTimeAsync(1000); // the retry fires and finds nothing wanted
    let log = null;
    if (withPass) {
      ({ log } = startPass(t));
      expect(t.front.upgradeActive()).toBe(true);
      await vi.advanceTimersByTimeAsync(3000);
    } else {
      await vi.advanceTimersByTimeAsync(3000);
    }
    t.front.update({ filmAhead: 0, need: 1000 });
    if (withPass) expect(log.ended.map((e) => e.reason)).toEqual(['fetch']);
    await complete(t.server.calls.at(-1), { size: 100, firstMs: 500, bodyMs: 500 });
    return t.front.window();
  }

  it('reads the same window with a pass in the middle as without one', async () => {
    const without = await windowAfter(false);
    const withPass = await windowAfter(true);
    // 4 s of film: 1 s held by the stopwatch plus the fetch's 1 s of wall time, 0.5 s of it transfer.
    expect(without).toMatchObject({ w: 0.375, d: 0.125, measuredS: 4 });
    expect(withPass).toEqual(without);
  });
});

describe('the upgrade path: timers and the end', () => {
  it('leaves no retry wait armed when a pass is cancelled in it', async () => {
    const t = await idle();
    const base = vi.getTimerCount();
    startPass(t, { seqs: [10] });
    upgradeCalls(t)[0].status(503, 1);
    await flush();
    expect(vi.getTimerCount()).toBe(base + 1); // the retry wait

    t.front.cancelUpgrade('mid-wait');

    expect(vi.getTimerCount()).toBe(base);
  });

  // A cancel that lands in the microtask between the request returning its answer and the segment's code resuming:
  // the front's clearTimer, called as the request returns, queues it.
  async function cancelledAsTheAnswerReturns() {
    let armed = false;
    const t = await idle({
      clearTimer: (id) => {
        clearTimeout(id);
        if (!armed) return;
        armed = false;
        queueMicrotask(() => t.front.cancelUpgrade('race'));
      },
    });
    const base = vi.getTimerCount();
    const { log } = startPass(t, { seqs: [10] });
    armed = true;
    return { t, base, log };
  }

  it('does not tell the front it was stopped when the pass is cancelled as a 410 comes back', async () => {
    const { t, log } = await cancelledAsTheAnswerReturns();
    upgradeCalls(t)[0].status(410);
    await flush();

    expect(log.ended.map((e) => e.reason)).toEqual(['race']);
    expect(t.seen.stopped).toBe(0);
    expect(t.seen.lost).toBe(0);
  });

  it('does not tell the session is lost when the pass is cancelled as a 404 comes back', async () => {
    const { t, log } = await cancelledAsTheAnswerReturns();
    upgradeCalls(t)[0].status(404);
    await flush();

    expect(log.ended.map((e) => e.reason)).toEqual(['race']);
    expect(t.seen.lost).toBe(0);
    expect(t.seen.stopped).toBe(0);
  });

  it('arms no retry wait when the pass is cancelled as a 503 comes back', async () => {
    const { t, base, log } = await cancelledAsTheAnswerReturns();
    upgradeCalls(t)[0].status(503, 1);
    await flush();

    expect(log.ended.map((e) => e.reason)).toEqual(['race']);
    expect(vi.getTimerCount()).toBe(base);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('leaves no timer behind when a pass is cancelled while the server ignores the abort', async () => {
    const t = await idle();
    const base = vi.getTimerCount();
    t.server.ignoreAbort = true;
    startPass(t);
    expect(vi.getTimerCount()).toBe(base + 1); // the first-byte limit

    t.front.cancelUpgrade('early');

    expect(vi.getTimerCount()).toBe(base);
  });

  it('holds one request limit at a time: the landed segment’s is cleared before the next one starts', async () => {
    const t = await idle();
    const base = vi.getTimerCount();
    startPass(t, { seqs: [10, 11] });
    await complete(upgradeCalls(t)[0], { size: 50 });

    expect(upgradeCalls(t)).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(base + 1); // only the second request's first-byte limit
  });

  it('ends on a status other than 503 even with a Retry-After, with one request', async () => {
    const t = await idle();
    const { log } = startPass(t, { seqs: [10] });
    upgradeCalls(t)[0].status(500, 3);
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(log.ended.map((e) => e.reason)).toEqual(['status']);
    expect(upgradeCalls(t)).toHaveLength(1);
  });

  it('lands nothing, and asks for no gate, when the pass is cancelled just as a segment lands', async () => {
    const t = await idle();
    const log = { landed: 0, gates: 0, ended: [] };
    t.front.startUpgrade({
      segments: [
        {
          seq: 10,
          url: segUrl('r480', 10),
          // Depends on bankFront reading `segment.probe` after the request has returned (in upgradeSegment's ok
          // branch): if that read moves, so must this cancel.
          // read when the landed segment is built: the cancel comes between the request and the landing
          get probe() {
            t.front.cancelUpgrade('race');
            return false;
          },
        },
        { seq: 11, url: segUrl('r480', 11) },
      ],
      onLanded: () => {
        log.landed += 1;
        return true;
      },
      shouldContinue: () => {
        log.gates += 1;
        return true;
      },
      onEnded: (reason) => log.ended.push(reason),
    });
    await complete(upgradeCalls(t)[0], { size: 50 });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(log).toEqual({ landed: 0, gates: 0, ended: ['race'] });
    expect(upgradeCalls(t)).toHaveLength(1);
  });
});
