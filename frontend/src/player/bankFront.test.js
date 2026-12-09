import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBankFront } from './bankFront.js';
import { NO_PROGRESS_MS } from './noProgressLoader.js';
import { RECONNECT_MS } from './reconnect.js';
import { createSegmentBank } from './segmentBank.js';

const RUNGS = [
  { id: 'r240', height: 240, kbps: 400, playlistUrl: '/api/s/1/r240/index.m3u8' },
  { id: 'r360', height: 360, kbps: 900, playlistUrl: '/api/s/1/r360/index.m3u8' },
  { id: 'r480', height: 480, kbps: 1800, playlistUrl: '/api/s/1/r480/index.m3u8' },
  { id: 'r720', height: 720, kbps: 4000, playlistUrl: '/api/s/1/r720/index.m3u8' },
];
const T0 = 1_000_000;

const segUrl = (rung, n) => new URL(`/api/s/1/${rung}/seg-${n}.ts`, globalThis.location.href).href;
const playlistText = (count = 40) =>
  `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n${Array.from(
    { length: count },
    (_, i) => `#EXTINF:4.000,\nseg-${i}.ts`,
  ).join('\n')}\n#EXT-X-ENDLIST\n`;

// A fake fetch: each call stays open until the test answers it, and counts how many are open at once.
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

// Answers one call with a body of `size` bytes: first byte after `firstMs`, the end `bodyMs` later.
async function complete(call, { size = 1000, firstMs = 0, bodyMs = 0 } = {}) {
  await vi.advanceTimersByTimeAsync(firstMs);
  const r = call.respond();
  r.send(new Uint8Array(size).fill(7));
  await vi.advanceTimersByTimeAsync(bodyMs);
  r.end();
  await flush();
}

async function answerPlaylist(call, text = playlistText()) {
  const r = call.respond();
  r.send(new TextEncoder().encode(text));
  r.end();
  await flush();
}

function setup({ limitBytes, ...options } = {}) {
  const server = makeServer();
  const bank = createSegmentBank(limitBytes === undefined ? {} : { limitBytes });
  const seen = { kbps: [], stopped: 0, lost: 0 };
  const front = createBankFront({
    rungs: RUNGS,
    bank,
    fetch: server.fetch,
    onThroughput: (kbps) => seen.kbps.push(kbps),
    onStopped: () => {
      seen.stopped += 1;
    },
    onSessionLost: () => {
      seen.lost += 1;
    },
    ...options,
  });
  return { server, bank, front, seen };
}

// Armed, the three playlists up to 480p answered, started at `seq` and `rung`, wanting film (need 1000 s).
async function running({
  seq = 0,
  rung = 'r480',
  filmAhead = 0,
  need = 1000,
  count = 40,
  text = playlistText(count),
  ...options
} = {}) {
  const t = setup(options);
  t.front.arm();
  for (let i = 0; i < 3; i += 1) {
    await flush();
    await answerPlaylist(t.server.calls.at(-1), text);
  }
  t.front.update({ filmAhead, need });
  t.front.start({ seq, rung });
  await flush();
  return t;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the bank front: playlists and positions', () => {
  it('fetches the media playlist of every rung up to 480p when armed, one at a time, into the store', async () => {
    const { server, bank, front } = setup();
    front.arm();
    await flush();
    expect(server.calls.map((c) => c.url)).toEqual([RUNGS[0].playlistUrl]);
    expect(server.calls[0].init.credentials).toBe('same-origin');
    expect(server.calls[0].init.cache).toBe('no-store');
    await answerPlaylist(server.calls[0], 'text-240');
    await answerPlaylist(server.calls[1], 'text-360');
    await answerPlaylist(server.calls[2], 'text-480');
    expect(server.calls.map((c) => c.url)).toEqual(RUNGS.slice(0, 3).map((r) => r.playlistUrl));
    expect(bank.getPlaylist('r240')).toBe('text-240');
    expect(bank.getPlaylist('r480')).toBe('text-480');
    expect(bank.getPlaylist('r720')).toBeNull();
    expect(server.maxOpen).toBe(1);
  });

  it('retries a playlist after a network error and makes no segment request before it start', async () => {
    const { server, front } = setup();
    front.arm();
    await flush();
    server.calls[0].fail();
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1].url).toBe(server.calls[0].url);
  });

  it('starts at the given position and rung and stores the segment with its film times and timings', async () => {
    const { server, bank } = await running({ seq: 5, rung: 'r360' });
    expect(server.calls.at(-1).url).toBe(segUrl('r360', 5));
    await complete(server.calls.at(-1), { size: 2000, firstMs: 300, bodyMs: 700 });
    const held = bank.getSegment(5);
    expect(held.rung).toBe('r360');
    expect(held.start).toBe(20);
    expect(held.end).toBe(24);
    expect(held.bytes.byteLength).toBe(2000);
    expect(held.timings).toEqual({ start: T0, first: T0 + 300, end: T0 + 1000 });
  });

  it('fetches the following positions in order, never more than one request at a time', async () => {
    const { server, bank } = await running({ seq: 2 });
    for (let i = 0; i < 4; i += 1) await complete(server.calls.at(-1), { bodyMs: 10 });
    expect(server.calls.slice(3).map((c) => c.url)).toEqual(
      [2, 3, 4, 5, 6].map((n) => segUrl('r480', n)),
    );
    expect([2, 3, 4, 5].every((n) => bank.hasSegment(n))).toBe(true);
    expect(server.maxOpen).toBe(1);
  });

  it('moves past a request beyond its position: the fetch in flight is aborted and the next is after it', async () => {
    const { server, bank, front } = await running({ seq: 5 });
    const stale = server.calls.at(-1);
    front.movePast(8);
    await flush();
    expect(stale.aborted).toBe(true);
    expect(server.calls.at(-1).url).toBe(segUrl('r480', 9));
    expect(bank.hasSegment(5)).toBe(false);
    expect(server.maxOpen).toBe(1);
  });

  it('keeps its position for a move past one it has already passed, and fetches after a held one when idle', async () => {
    const { server, front } = await running({ seq: 5 });
    front.movePast(3);
    await flush();
    expect(server.calls).toHaveLength(4);
    expect(server.calls[3].aborted).toBe(false);
    await complete(server.calls[3]);
    front.update({ filmAhead: 1000, need: 1000 });
    front.movePast(9);
    await flush();
    front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(server.calls.at(-1).url).toBe(segUrl('r480', 10));
  });

  it('makes no request after the end of the film', async () => {
    const { server } = await running({ seq: 39 });
    await complete(server.calls.at(-1));
    expect(server.calls).toHaveLength(4);
  });
});

describe('the bank front: when it wants film', () => {
  it('does not overshoot F: the segment that lands counts as film ahead until the next update', async () => {
    const { server } = await running({ filmAhead: 8, need: 12 });
    await complete(server.calls.at(-1));
    expect(server.calls).toHaveLength(4);
    const below = await running({ filmAhead: 7, need: 12 });
    await complete(below.server.calls.at(-1));
    expect(below.server.calls).toHaveLength(5);
    expect(below.server.calls[4].url).toBe(segUrl('r480', 1));
  });

  it('makes the next request once playback brings film ahead below F', async () => {
    const { server, front } = await running({ filmAhead: 8, need: 12 });
    await complete(server.calls.at(-1));
    front.update({ filmAhead: 12, need: 12 });
    await flush();
    expect(server.calls).toHaveLength(4);
    front.update({ filmAhead: 11.9, need: 12 });
    await flush();
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 1));
  });

  it('stops at the bank limit and goes on when film is dropped', async () => {
    const { server, bank, front } = await running({ limitBytes: 1500 });
    await complete(server.calls.at(-1), { size: 1000 });
    await complete(server.calls.at(-1), { size: 1000 });
    expect(bank.atLimit()).toBe(true);
    expect(server.calls).toHaveLength(5);
    front.update({ filmAhead: 8, need: 1000 });
    await flush();
    expect(server.calls).toHaveLength(5);
    bank.dropBehind(40);
    expect(bank.atLimit()).toBe(false);
    front.update({ filmAhead: 8, need: 1000 });
    await flush();
    expect(server.calls).toHaveLength(6);
    expect(server.calls[5].url).toBe(segUrl('r480', 2));
  });
});

describe('the bank front: reports and the 60 s window', () => {
  it('reports the kbit/s of each completed fetch, first byte to end, and none for a failed one', async () => {
    const { server, seen } = await running();
    await complete(server.calls.at(-1), { size: 5000, firstMs: 100, bodyMs: 400 });
    expect(seen.kbps).toEqual([100]);
    server.calls.at(-1).fail();
    await flush();
    server.calls.at(-1).status(503, '1');
    await flush();
    expect(seen.kbps).toEqual([100]);
  });

  it('reports a completed fetch last: the segment is stored, the waiter answered and the position advanced', async () => {
    let seen = null;
    const { server, bank, front } = await running({
      onFetched: () => {
        seen = {
          held: bank.hasSegment(0),
          answered: done.mock.calls.length,
          position: front.position().seq,
          fetching: front.fetching(),
        };
      },
    });
    const done = vi.fn();
    front.subscribe(0, { onDone: done });

    await complete(server.calls.at(-1));

    expect(seen).toEqual({ held: true, answered: 1, position: 1, fetching: null });
  });

  it('reports each completed in-order fetch to onFetched with the window entry and the rung rate', async () => {
    const onFetched = vi.fn();
    const { server } = await running({ onFetched });
    await complete(server.calls.at(-1), { firstMs: 1000, bodyMs: 1000 });
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(1000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(onFetched).toHaveBeenCalledTimes(2);
    expect(onFetched.mock.calls[1][0]).toEqual({
      rung: 'r480',
      rate: 1800,
      film: 4,
      w: 1.5,
      d: 0.5,
      bytes: 1000,
    });
  });

  it('is empty before anything is fetched', async () => {
    const { front } = setup();
    expect(front.window()).toEqual({
      rung: null,
      rate: null,
      w: 0,
      d: 0,
      measuredS: 0,
      measuredWallS: 0,
    });
  });

  it('measures waiting and transfer per film second, a 503 wait counting as waiting', async () => {
    const { server, front } = await running();
    await complete(server.calls.at(-1), { firstMs: 1000, bodyMs: 1000 });
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(1000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toEqual({
      rung: 'r480',
      rate: 1800,
      w: 2.5 / 8,
      d: 1.5 / 8,
      measuredS: 8,
      measuredWallS: 4,
    });
  });

  it('holds more wall seconds than film seconds for a wait-heavy fetch', async () => {
    const { server, front } = await running();
    await complete(server.calls.at(-1), { firstMs: 5000, bodyMs: 2000 });
    const w = front.window();
    expect(w.measuredS).toBe(4);
    expect(w.measuredWallS).toBe(7);
    expect(w.w).toBe(1.25);
    expect(w.d).toBe(0.5);
  });

  it('keeps only the last 60 s of fetching', async () => {
    const { server, front } = await running();
    for (let i = 0; i < 10; i += 1) {
      await complete(server.calls.at(-1), { firstMs: 5000, bodyMs: 5000 });
    }
    expect(front.window()).toMatchObject({
      measuredS: 24,
      measuredWallS: 60,
      w: 1.25,
      d: 1.25,
    });
  });

  it('keeps it at the rung fetched: a change of rung starts a new measurement', async () => {
    const { server, front } = await running({ rung: 'r240' });
    await complete(server.calls.at(-1), { firstMs: 1000, bodyMs: 1000 });
    expect(front.window().rung).toBe('r240');
    front.setRung('r480');
    await complete(server.calls.at(-1), { bodyMs: 100 }); // already in flight at r240
    await complete(server.calls.at(-1), { bodyMs: 2000 });
    expect(front.window()).toEqual({
      rung: 'r480',
      rate: 1800,
      w: 0,
      d: 0.5,
      measuredS: 4,
      measuredWallS: 2,
    });
  });

  it('counts nothing while it does not want film', async () => {
    const { server, front } = await running();
    front.update({ filmAhead: 10, need: 10 });
    await complete(server.calls.at(-1), { firstMs: 1000, bodyMs: 1000 });
    await vi.advanceTimersByTimeAsync(100_000);
    front.update({ filmAhead: 0, need: 10 });
    await flush();
    await complete(server.calls.at(-1), { firstMs: 1000, bodyMs: 1000 });
    expect(front.window()).toMatchObject({ measuredS: 8, measuredWallS: 4, w: 0.25, d: 0.25 });
  });
});

describe('the bank front: the rung', () => {
  it('applies setRung from the next fetch only, a retry keeping its rung', async () => {
    const { server, bank, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    expect(bank.getSegment(0).rung).toBe('r240');
    expect(server.calls.at(-1).url).toBe(segUrl('r360', 1));
    server.calls.at(-1).fail();
    front.setRung('r480');
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls.at(-1).url).toBe(segUrl('r360', 1));
    await complete(server.calls.at(-1));
    expect(server.calls.at(-1).url).toBe(segUrl('r360', 0)); // the boundary copy of 0, before moving on
    await complete(server.calls.at(-1));
    expect(server.calls.at(-1).url).toBe(segUrl('r480', 2));
  });

  it('fetches a start above 480p at 480p, and an unknown rung at the highest it uses', async () => {
    const above = await running({ rung: 'r720' });
    expect(above.server.calls.at(-1).url).toBe(segUrl('r480', 0));
    above.front.setRung('r720');
    await complete(above.server.calls.at(-1));
    expect(above.server.calls.at(-1).url).toBe(segUrl('r480', 1));
    const unknown = await running({ rung: 'nope' });
    expect(unknown.server.calls.at(-1).url).toBe(segUrl('r480', 0));
  });
});

describe('the bank front: server answers', () => {
  it('waits and asks again for a 503 with Retry-After, backing off to 5 s, and starts over after a success', async () => {
    const { server } = await running();
    for (const wait of [1000, 2000, 4000, 5000]) {
      const before = server.calls.length;
      server.calls.at(-1).status(503, '1');
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(server.calls).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(server.calls).toHaveLength(before + 1);
      expect(server.calls.at(-1).url).toBe(segUrl('r480', 0));
    }
    await complete(server.calls.at(-1));
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(999);
    expect(server.calls.at(-1).url).toBe(segUrl('r480', 1));
    expect(server.open).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.open).toBe(1);
  });

  it('pauses on a 503 without Retry-After: no request until RECONNECT_MS from the pause, whatever happens meanwhile', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await flush();
    const before = server.calls.length;
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2);
    front.update({ filmAhead: 0, need: 1000 });
    front.arm();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2 - 1);
    expect(server.calls).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(before + 1);
    expect(server.calls.at(-1).url).toBe(segUrl('r480', 0));
  });

  it('resumes a pause at once on a successful server answer reported from outside, once only', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await flush();
    const before = server.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    front.serverAnswered();
    await flush();
    expect(server.calls).toHaveLength(before + 1);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(before + 1);
  });

  it('ignores a successful answer reported while it is not paused', async () => {
    const { server, front } = await running();
    front.serverAnswered();
    await flush();
    expect(server.calls).toHaveLength(4);
  });

  it('waits 2 s and asks again after a network error, and after a status it does not know', async () => {
    const { server } = await running();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 0));
    server.calls.at(-1).status(500);
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(6);
  });

  it('gives up on a response with no first byte after 10 s, then waits 2 s', async () => {
    const { server } = await running();
    const call = server.calls.at(-1);
    await vi.advanceTimersByTimeAsync(9999);
    expect(call.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(call.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(5);
  });

  it('gives up on a transfer with no progress for 12 s counted from the last bytes', async () => {
    const { server, bank } = await running();
    const call = server.calls.at(-1);
    await vi.advanceTimersByTimeAsync(9000);
    const r = call.respond();
    r.send(new Uint8Array(10));
    await vi.advanceTimersByTimeAsync(11_999);
    expect(call.aborted).toBe(false);
    r.send(new Uint8Array(10));
    await vi.advanceTimersByTimeAsync(11_999);
    expect(call.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(call.aborted).toBe(true);
    expect(bank.hasSegment(0)).toBe(false);
  });

  it('completes a 25 s transfer that keeps moving', async () => {
    const { server, bank } = await running();
    const call = server.calls.at(-1);
    const r = call.respond();
    for (let i = 0; i < 5; i += 1) {
      r.send(new Uint8Array(100));
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(call.aborted).toBe(false);
    r.end();
    await flush();
    expect(bank.getSegment(0).bytes.byteLength).toBe(500);
    expect(bank.getSegment(0).timings).toEqual({ start: T0, first: T0, end: T0 + 25_000 });
  });

  it('stops and calls onStopped on a 410, with no request after it', async () => {
    const { server, seen, front } = await running();
    server.calls.at(-1).status(410);
    await flush();
    expect(seen).toMatchObject({ stopped: 1, lost: 0 });
    front.update({ filmAhead: 0, need: 1000 });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(4);
  });

  it('stops and calls onSessionLost on a 404, with no request after it', async () => {
    const { server, seen } = await running();
    server.calls.at(-1).status(404);
    await flush();
    expect(seen).toMatchObject({ stopped: 0, lost: 1 });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(4);
  });
});

describe('the bank front: stopping', () => {
  it('aborts the fetch in flight and makes no request after stop', async () => {
    const { server, front } = await running();
    const call = server.calls.at(-1);
    front.stop();
    expect(call.aborted).toBe(true);
    front.update({ filmAhead: 0, need: 1000 });
    front.start({ seq: 3, rung: 'r480' });
    front.movePast(9);
    front.arm();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(4);
  });

  it('cancels a pending retry and a pause', async () => {
    const retrying = await running();
    retrying.server.calls.at(-1).fail();
    await flush();
    retrying.front.stop();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(retrying.server.calls).toHaveLength(4);
    const paused = await running();
    paused.server.calls.at(-1).status(503);
    await flush();
    paused.front.stop();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(paused.server.calls).toHaveLength(4);
  });

  it('neither stores nor reports an answer that arrives after an abort', async () => {
    const { server, bank, front, seen } = await running();
    server.ignoreAbort = true;
    const call = server.calls.at(-1);
    front.stop();
    await complete(call, { size: 500, firstMs: 10, bodyMs: 10 });
    expect(bank.hasSegment(0)).toBe(false);
    expect(seen.kbps).toEqual([]);
    expect(server.calls).toHaveLength(4);
  });

  it('does not store the answer of a fetch it moved past', async () => {
    const { server, bank, front, seen } = await running({ seq: 5 });
    server.ignoreAbort = true;
    const stale = server.calls.at(-1);
    front.movePast(8);
    await flush();
    await complete(stale, { size: 500, firstMs: 10, bodyMs: 10 });
    expect(bank.hasSegment(5)).toBe(false);
    expect(seen.kbps).toEqual([]);
    expect(server.calls.at(-1).url).toBe(segUrl('r480', 9));
  });
});

describe('the bank front: a new front over a bank that holds the playlists', () => {
  it('asks for no playlist and fetches the start position from the held ones', async () => {
    const server = makeServer();
    const bank = createSegmentBank();
    for (const r of RUNGS.slice(0, 3)) bank.putPlaylist(r.id, playlistText());
    const front = createBankFront({ rungs: RUNGS, bank, fetch: server.fetch });
    front.arm();
    front.update({ filmAhead: 0, need: 100 });
    front.start({ seq: 7, rung: 'r360' });
    await flush();
    expect(server.calls.map((c) => c.url)).toEqual([segUrl('r360', 7)]);
  });
});

describe('the bank front: pause, position and fetch now', () => {
  it('pauses on request from the first pause only, a second pause restarting nothing', async () => {
    const { server, front } = await running();
    front.pause();
    expect(front.isPaused()).toBe(true);
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2);
    front.pause();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2 - 1);
    expect(server.calls).toHaveLength(4);
    expect(front.isPaused()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(front.isPaused()).toBe(false);
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 0));
  });

  it('says what it will fetch next, a rung change showing once the fetch in flight is done', async () => {
    const { server, front } = await running({ seq: 5, rung: 'r360' });
    expect(front.position()).toEqual({ seq: 5, rung: 'r360' });
    front.setRung('r480');
    expect(front.position()).toEqual({ seq: 5, rung: 'r360' });
    await complete(server.calls.at(-1));
    expect(front.position()).toEqual({ seq: 6, rung: 'r480' });
  });

  it('fetches its next position at once while paused with one request, the pause timer untouched, a plain 503 leaving it paused', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2);
    front.fetchNow();
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 0));
    server.calls[4].status(503);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS / 2 - 1);
    expect(server.calls).toHaveLength(5);
    expect(front.isPaused()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(6);
    expect(server.maxOpen).toBe(1);
  });

  it('resumes the front on a successful fetch now, at the following position and with no second request from the old timer', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1));
    expect(front.isPaused()).toBe(false);
    expect(server.calls).toHaveLength(6);
    expect(server.calls[5].url).toBe(segUrl('r480', 1));
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(6);
  });

  it('fetches now at F with one request and nothing after it', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    expect(server.calls).toHaveLength(3);
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(4);
    await complete(server.calls.at(-1));
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(4);
  });

  it('does nothing for fetch now while a fetch is in flight, a retry is pending, before start or after stop', async () => {
    const { server, front } = await running();
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(4);
    server.calls.at(-1).fail();
    await flush();
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(4);
    front.stop();
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(4);
    const idle = setup();
    idle.front.fetchNow();
    idle.front.arm();
    idle.front.fetchNow();
    await flush();
    expect(idle.server.calls).toHaveLength(1);
    expect(idle.server.calls[0].url).toBe(RUNGS[0].playlistUrl);
  });

  it('does nothing for fetch now while the playlists are not all held', async () => {
    const t = setup();
    t.front.arm();
    await flush();
    await answerPlaylist(t.server.calls[0]);
    t.front.update({ filmAhead: 0, need: 100 });
    t.front.start({ seq: 0, rung: 'r480' });
    t.front.fetchNow();
    await flush();
    expect(t.server.calls).toHaveLength(2);
    expect(t.server.calls[1].url).toBe(RUNGS[1].playlistUrl);
  });
});

describe('the bank front: subscribers to a fetch', () => {
  function listener() {
    const log = [];
    return {
      log,
      onFirstByte: () => log.push(['firstByte']),
      onProgress: (n) => log.push(['progress', n]),
      onDone: (segment) => log.push(['done', segment]),
      onServerAnswer: (status, headers) => log.push(['answer', status, headers]),
      onError: (kind) => log.push(['error', kind]),
    };
  }

  it('shares the fetch in flight: first byte, progress and the done segment, with one server request', async () => {
    const { server, front } = await running();
    const l = listener();
    front.subscribe(0, l);
    const r = server.calls.at(-1).respond();
    r.send(new Uint8Array(100));
    await flush();
    r.send(new Uint8Array(150));
    await flush();
    r.end();
    await flush();
    expect(l.log.map((e) => e[0])).toEqual(['firstByte', 'progress', 'progress', 'done']);
    expect(l.log[1]).toEqual(['progress', 100]);
    expect(l.log[2]).toEqual(['progress', 250]);
    const segment = l.log[3][1];
    expect(segment.seq).toBe(0);
    expect(segment.bytes.byteLength).toBe(250);
    expect(server.calls).toHaveLength(5); // 3 playlists, seq 0, and the front's own seq 1
    expect(server.calls[3].url).toBe(segUrl('r480', 0));
    expect(server.maxOpen).toBe(1);
  });

  it('ends the subscription at done: a later fetch of the same position is not reported to it', async () => {
    const { server, front } = await running();
    const l = listener();
    front.subscribe(0, l);
    await complete(server.calls.at(-1));
    expect(l.log.map((e) => e[0])).toEqual(['firstByte', 'progress', 'done']);
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    await complete(server.calls.at(-1));
    expect(l.log.map((e) => e[0])).toEqual(['firstByte', 'progress', 'done']);
  });

  it('attaches to the next fetch when none is in flight', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    const l = listener();
    front.subscribe(0, l);
    front.update({ filmAhead: 0, need: 12 });
    await flush();
    await complete(server.calls.at(-1), { size: 40 });
    expect(l.log.at(-1)[0]).toBe('done');
    expect(l.log.at(-1)[1].bytes.byteLength).toBe(40);
  });

  it('hands a 503, and its Retry-After, over at once while the front waits and asks again', async () => {
    const { server, front } = await running();
    const l = listener();
    front.subscribe(0, l);
    server.calls.at(-1).status(503, '1');
    await flush();
    expect(l.log).toHaveLength(1);
    expect(l.log[0][1]).toBe(503);
    expect(l.log[0][2].get('Retry-After')).toBe('1');
    await vi.advanceTimersByTimeAsync(1000);
    await complete(server.calls.at(-1));
    expect(l.log.at(-1)[0]).toBe('done');
  });

  it("hands a 404 and a 410 over at once, as the subscribers' last event", async () => {
    const lost = await running();
    const a = [];
    lost.front.subscribe(0, {
      onServerAnswer: (s) => a.push([s]),
      onAbort: () => a.push(['abort']),
    });
    lost.server.calls.at(-1).status(404);
    await flush();
    expect(a).toEqual([[404]]);
    expect(lost.seen.lost).toBe(1);
    const gone = await running();
    const b = [];
    gone.front.subscribe(0, {
      onServerAnswer: (s) => b.push([s]),
      onAbort: () => b.push(['abort']),
    });
    gone.server.calls.at(-1).status(410);
    await flush();
    expect(b).toEqual([[410]]);
    expect(gone.seen.stopped).toBe(1);
  });

  it('hands over a network error and a first-byte timeout', async () => {
    const { server, front } = await running();
    const l = listener();
    front.subscribe(0, l);
    server.calls.at(-1).fail();
    await flush();
    expect(l.log).toEqual([['error', 'network']]);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(l.log).toEqual([
      ['error', 'network'],
      ['error', 'timeout'],
    ]);
  });

  it('stops reporting after unsubscribe, and reports nothing of an aborted fetch', async () => {
    const { server, front } = await running();
    const l = listener();
    const off = front.subscribe(0, l);
    off();
    off();
    const m = listener();
    front.subscribe(0, m);
    const stale = server.calls.at(-1);
    server.ignoreAbort = true;
    front.movePast(3);
    await flush();
    const r = stale.respond();
    r.send(new Uint8Array(10));
    await flush();
    r.end();
    await flush();
    expect(l.log).toEqual([]);
    expect(m.log).toEqual([]);
  });

  it('keeps a listener with no handler harmless, and stop drops every subscription', async () => {
    const { server, front } = await running();
    front.subscribe(0, {});
    const l = listener();
    front.subscribe(0, l);
    await complete(server.calls.at(-1));
    expect(l.log.map((e) => e[0])).toEqual(['firstByte', 'progress', 'done']);
    const after = listener();
    front.subscribe(1, after);
    front.stop();
    await flush();
    expect(after.log).toEqual([]);
  });
});

describe('the bank front: the time paused', () => {
  it('counts a pause that ends by its timer as waiting in the next entry', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({
      measuredS: 4,
      measuredWallS: 6,
      w: 5.5 / 4,
      d: 0.125,
    });
  });

  it('counts a pause ended by a successful answer from outside, once only', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.serverAnswered();
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredS: 8, measuredWallS: 3, w: 2 / 8, d: 0.125 });
  });

  it('counts a pause ended by a successful fetch now', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(2000);
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredS: 4, measuredWallS: 3, w: 2.5 / 4, d: 0.125 });
  });
});

describe('the bank front: a move while it waits', () => {
  it('makes no request during a pause on a move past or a start, then exactly one at the new position', async () => {
    const moved = await running();
    moved.server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(2000);
    moved.front.movePast(8);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 2000 - 1);
    expect(moved.server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(moved.server.calls).toHaveLength(5);
    expect(moved.server.calls[4].url).toBe(segUrl('r480', 9));
    const started = await running();
    started.server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(2000);
    started.front.start({ seq: 20, rung: 'r360' });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 2000 - 1);
    expect(started.server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(started.server.calls).toHaveLength(5);
    expect(started.server.calls[4].url).toBe(segUrl('r360', 20));
  });

  it('asks at once at the new position during a network-error wait, the old timer never firing a request of its own', async () => {
    const { server, front } = await running();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(1000);
    front.movePast(5);
    await flush();
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 6));
    server.calls[4].fail();
    await vi.advanceTimersByTimeAsync(1999); // the old timer's time is 1000 after the move
    expect(server.calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(6);
    expect(server.calls[5].url).toBe(segUrl('r480', 6));
    expect(server.maxOpen).toBe(1);
  });

  it('asks at once during a Retry-After wait and starts the backoff over', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(1000);
    server.calls.at(-1).status(503, '1'); // a second 503: the next wait would be 2 s, then 4 s
    await vi.advanceTimersByTimeAsync(500);
    front.start({ seq: 3, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(6);
    expect(server.calls[5].url).toBe(segUrl('r480', 3));
    server.calls[5].status(503, '1');
    await vi.advanceTimersByTimeAsync(999);
    expect(server.calls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(7);
  });

  it('makes no request after stop during a Retry-After wait', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(500);
    front.stop();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(4);
  });
});

describe('the bank front: uneven entries in the window', () => {
  it('keeps entries until they hold 60 s, so the window may exceed 60 s by one entry', async () => {
    const { server, front } = await running();
    for (let i = 0; i < 12; i += 1) {
      await complete(server.calls.at(-1), { firstMs: 3000, bodyMs: 4000 });
    }
    // 7 s each: eight hold 56 s, a ninth is taken to reach 63 and the tenth is not
    expect(front.window()).toMatchObject({
      measuredS: 36,
      measuredWallS: 63,
      w: 27 / 36,
      d: 36 / 36,
    });
  });
});

describe('the bank front: retries of a fetch now', () => {
  it('retries a failed fetch now at F, exactly once more', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 0));
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(5);
  });

  it('retries a failed fetch now while paused, before RECONNECT_MS, exactly once more', async () => {
    const { server, front } = await running();
    front.subscribe(0, {});
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(6);
    expect(server.calls[5].url).toBe(segUrl('r480', 0));
    expect(front.isPaused()).toBe(true);
  });

  it('retries a fetch now after a 503 with Retry-After at F, exactly once more', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(5);
  });

  it('lets a fetch now take over a retry already pending when the front no longer wants film', async () => {
    const { server, front } = await running();
    front.subscribe(0, {});
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(500);
    front.update({ filmAhead: 12, need: 12 });
    front.fetchNow();
    await vi.advanceTimersByTimeAsync(1500);
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 0));
  });
});

describe('the bank front: a subscriber to a position that already failed', () => {
  it('hears a Retry-After wait under way at once, and nothing once the retry has begun', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '1');
    await flush();
    const early = [];
    front.subscribe(0, {
      onServerAnswer: (status, headers) => early.push([status, headers.get('Retry-After')]),
    });
    expect(early).toEqual([[503, '1']]);
    await vi.advanceTimersByTimeAsync(1000);
    const late = [];
    front.subscribe(0, { onServerAnswer: (status) => late.push(status) });
    expect(late).toEqual([]);
  });

  it("does not replay a network-error wait, but a retry's own events reach the subscriber", async () => {
    const { server, front } = await running();
    server.calls.at(-1).fail();
    await flush();
    const log = [];
    front.subscribe(0, {
      onError: (kind) => log.push(['error', kind]),
      onDone: () => log.push(['done']),
    });
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    await complete(server.calls.at(-1));
    expect(log).toEqual([['done']]);
  });

  it('forgets a replay after a move', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '4');
    await flush();
    front.movePast(4);
    await flush();
    const log = [];
    front.subscribe(0, { onServerAnswer: () => log.push('stale') });
    expect(log).toEqual([]);
  });

  it('does not replay the 503 that paused the front: a subscriber and a fetch now hear only the new fetch', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await flush();
    const log = [];
    front.subscribe(0, {
      onServerAnswer: (status) => log.push(['answer', status]),
      onFirstByte: () => log.push(['firstByte']),
      onDone: () => log.push(['done']),
    });
    expect(log).toEqual([]);
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1));
    expect(log).toEqual([['firstByte'], ['done']]);
  });

  it('leaves nothing to replay once a retry timer has fired, though the front declined to fetch at F', async () => {
    const { server, front } = await running();
    server.calls.at(-1).fail();
    await flush();
    front.update({ filmAhead: 12, need: 12 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(4);
    const log = [];
    front.subscribe(0, { onError: (kind) => log.push(kind) });
    expect(log).toEqual([]);
  });
});

describe('the bank front: pause time counted once, and only while film is wanted', () => {
  it('counts the pause once when attempts fail inside it', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(2000);
    front.fetchNow();
    await vi.advanceTimersByTimeAsync(1000);
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 3000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredS: 4, measuredWallS: 6, w: 5.5 / 4, d: 0.125 });
  });

  it('counts a retry wait inside a pause as the pause only', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 3000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredS: 4, w: 5.5 / 4, measuredWallS: 6 });
  });

  it('counts nothing of a pause at F, whenever film is wanted again', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    front.pause();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    expect(front.isPaused()).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    front.update({ filmAhead: 0, need: 12 });
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredWallS: 1, w: 0.125, d: 0.125 });
  });

  it('stops the stopwatch while film is not wanted and goes on from what it held when it is wanted again', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.update({ filmAhead: 12, need: 12 });
    await vi.advanceTimersByTimeAsync(1000);
    front.update({ filmAhead: 0, need: 12 });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 2000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    // 0-1 s and 2-6 s counted, 1-2 s at F not
    expect(front.window()).toMatchObject({ measuredWallS: 5, w: 4.5 / 4, d: 0.125 });
  });

  it('drops the pause time of the old position on a start, and counts the pause on from the start', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(2000);
    front.start({ seq: 3, rung: 'r480' });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 2000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredWallS: 4, w: 3.5 / 4 });
  });
});

describe('the bank front: the stopwatch of wall time spent wanting film', () => {
  it('holds a plain fetch whole: waiting before the first byte, then the transfer', async () => {
    const { server, front } = await running();
    await complete(server.calls.at(-1), { firstMs: 1500, bodyMs: 500 });
    expect(front.window()).toMatchObject({
      measuredS: 4,
      measuredWallS: 2,
      w: 1.5 / 4,
      d: 0.5 / 4,
    });
  });

  it('holds a Retry-After backoff as waiting', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(1000);
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(2000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredWallS: 4, w: 3.5 / 4, d: 0.125 });
  });

  it('holds a network error and its 2 s retry as waiting', async () => {
    const { server, front } = await running();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredWallS: 3, w: 2.5 / 4, d: 0.125 });
  });

  it('counts a Retry-After wait overlapped by an outside pause once: 6 s of wall time, 6 s of waiting', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '4');
    await vi.advanceTimersByTimeAsync(1000);
    front.pause();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    await complete(server.calls.at(-1));
    expect(front.window()).toMatchObject({ measuredS: 4, measuredWallS: 6, w: 6 / 4, d: 0 });
  });

  it('keeps the time of an attempt that began before an outside pause and failed during it', async () => {
    const { server, front } = await running();
    await vi.advanceTimersByTimeAsync(3000);
    front.pause();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    await complete(server.calls.at(-1));
    expect(front.window()).toMatchObject({ measuredS: 4, measuredWallS: 8, w: 8 / 4, d: 0 });
  });

  it('counts nothing at the bank limit, and goes on once film is dropped', async () => {
    const { server, bank, front } = await running({ limitBytes: 1500 });
    await complete(server.calls.at(-1), { size: 1000, firstMs: 500, bodyMs: 500 });
    await complete(server.calls.at(-1), { size: 1000, firstMs: 500, bodyMs: 500 });
    expect(bank.atLimit()).toBe(true);
    await vi.advanceTimersByTimeAsync(100_000);
    bank.dropBehind(40);
    front.update({ filmAhead: 0, need: 1000 });
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({
      measuredS: 12,
      measuredWallS: 3,
      w: 1.5 / 12,
      d: 1.5 / 12,
    });
  });

  it('stops it when a fetch in flight fails after F was reached, and goes on when film is wanted again', async () => {
    const { server, front } = await running();
    front.update({ filmAhead: 12, need: 12 });
    await vi.advanceTimersByTimeAsync(1000);
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(server.calls).toHaveLength(4);
    front.update({ filmAhead: 0, need: 12 });
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({
      measuredS: 4,
      measuredWallS: 2,
      w: 1.5 / 4,
      d: 0.5 / 4,
    });
  });

  it('starts it over on a move to a new position', async () => {
    const { server, front } = await running();
    await vi.advanceTimersByTimeAsync(5000);
    front.movePast(8);
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({
      measuredS: 4,
      measuredWallS: 1,
      w: 0.5 / 4,
      d: 0.5 / 4,
    });
  });
});

describe('the bank front: a new position while a playlist is open', () => {
  it('neither aborts the playlist fetch nor asks for it twice, and fetches the segment after the last playlist', async () => {
    const { server, front } = setup();
    front.arm();
    await flush();
    front.update({ filmAhead: 0, need: 100 });
    front.start({ seq: 3, rung: 'r480' });
    front.movePast(8);
    await flush();
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0].aborted).toBe(false);
    for (let i = 0; i < 3; i += 1) {
      await answerPlaylist(server.calls.at(-1));
      await flush();
    }
    expect(server.calls.slice(0, 3).map((c) => c.url)).toEqual(
      RUNGS.slice(0, 3).map((r) => r.playlistUrl),
    );
    expect(server.calls).toHaveLength(4);
    expect(server.calls[3].url).toBe(segUrl('r480', 9));
    expect(server.maxOpen).toBe(1);
  });
});

describe('the bank front: the window keeps everything inside 60 s, whatever the count', () => {
  it('keeps 201 four-second entries on a fast link, the first wait included', async () => {
    const { server, front } = await running({ count: 260 });
    await complete(server.calls.at(-1), { firstMs: 9000, bodyMs: 100 });
    for (let i = 0; i < 200; i += 1) await complete(server.calls.at(-1), { bodyMs: 100 });
    const w = front.window();
    expect(w.measuredS).toBe(804);
    expect(w.measuredWallS).toBeCloseTo(29.1, 6);
    expect(w.w).toBeCloseTo(9 / 804, 9);
    expect(w.d).toBeCloseTo(20.1 / 804, 9);
  });

  it('holds the last 60 s of wall time whatever the count', async () => {
    const { server, front } = await running({ count: 700, need: 100_000 });
    for (let i = 0; i < 650; i += 1) await complete(server.calls.at(-1), { bodyMs: 100 });
    const w = front.window();
    // 0.1 s each: 600 entries hold 60 s (to float rounding, so possibly one more)
    expect(w.measuredWallS).toBeGreaterThan(59.99);
    expect(w.measuredWallS).toBeLessThan(60.2);
    expect(w.measuredS).toBeGreaterThanOrEqual(2400);
    expect(w.measuredS).toBeLessThanOrEqual(2404);
  });
});

describe('the bank front: any successful answer ends a pause, and the rungs may come best first', () => {
  it('ends a pause on a successful playlist answer and goes on at once', async () => {
    const { server, front } = setup();
    front.arm();
    await flush();
    front.pause();
    expect(front.isPaused()).toBe(true);
    await answerPlaylist(server.calls[0]);
    expect(front.isPaused()).toBe(false);
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1].url).toBe(RUNGS[1].playlistUrl);
  });

  it('starts above 480p and with an unknown rung at 480p when the rungs come best first', async () => {
    const bestFirst = [...RUNGS].reverse();
    const above = await running({ rungs: bestFirst, rung: 'r720' });
    expect(above.server.calls.at(-1).url).toBe(segUrl('r480', 0));
    above.front.setRung('r720');
    await complete(above.server.calls.at(-1));
    expect(above.server.calls.at(-1).url).toBe(segUrl('r480', 1));
    const unknown = await running({ rungs: bestFirst, rung: 'nope' });
    expect(unknown.server.calls.at(-1).url).toBe(segUrl('r480', 0));
  });
});

describe('the bank front: a forced flag that does not outlive its fetch now', () => {
  it("makes no request on an ordinary fetch's Retry-After retry during an outside pause, after a fetch now ended in a plain 503", async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    front.fetchNow();
    await flush();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    expect(server.calls).toHaveLength(4);
    front.update({ filmAhead: 0, need: 12 });
    await flush();
    expect(server.calls).toHaveLength(5);
    server.calls.at(-1).status(503, '1');
    await flush();
    front.pause();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 1);
    expect(server.calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(6);
  });

  it("keeps an ordinary fetch's retry from going ahead at F after a fetch now", async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1));
    front.update({ filmAhead: 0, need: 12 });
    await flush();
    server.calls.at(-1).status(503, '1');
    await flush();
    front.update({ filmAhead: 12, need: 12 });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    expect(server.calls).toHaveLength(5);
  });
});

describe('the bank front: a subscriber whose fetch is dropped', () => {
  it('hears onAbort once on stop, and is forgotten', async () => {
    const { front } = await running();
    const log = [];
    front.subscribe(0, { onAbort: () => log.push('abort'), onDone: () => log.push('done') });
    front.subscribe(7, { onAbort: () => log.push('abort7') });
    front.stop();
    front.stop();
    expect(log).toEqual(['abort', 'abort7']);
  });

  it('hears onAbort on a move past its position, but not a subscriber of a later one', async () => {
    const { front } = await running();
    const log = [];
    front.subscribe(0, { onAbort: () => log.push('abort0') });
    front.subscribe(3, { onAbort: () => log.push('abort3') });
    front.subscribe(9, { onAbort: () => log.push('abort9') });
    front.movePast(3);
    await flush();
    expect(log).toEqual(['abort0', 'abort3']);
  });

  it('hears onAbort on a start elsewhere, but not a subscriber of the new start position', async () => {
    const { front } = await running();
    const log = [];
    front.subscribe(0, { onAbort: () => log.push('abort0') });
    front.subscribe(5, { onAbort: () => log.push('abort5') });
    front.start({ seq: 5, rung: 'r480' });
    await flush();
    expect(log).toEqual(['abort0']);
  });

  it('does not stop a subscriber with no onAbort handler', async () => {
    const { front } = await running();
    front.subscribe(0, {});
    expect(() => front.stop()).not.toThrow();
  });
});

describe('the bank front: a fetch now at the bank limit', () => {
  it('makes one request, hands the segment over, stays at the limit and asks for no more', async () => {
    const { server, bank, front } = await running({ limitBytes: 500 });
    const done = [];
    front.subscribe(0, { onDone: (segment) => done.push(segment) });
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(4);
    await complete(server.calls.at(-1), { size: 1000 });
    expect(done).toHaveLength(1);
    expect(done[0]).not.toBeNull();
    expect(done[0].bytes.byteLength).toBe(1000);
    expect(bank.atLimit()).toBe(true);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(4);
  });

  it('retries a failed fetch now at the limit, exactly once more', async () => {
    const { server, front } = await running({ limitBytes: 1 });
    await complete(server.calls.at(-1), { size: 10 });
    front.subscribe(1, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(6);
    expect(server.calls[5].url).toBe(segUrl('r480', 1));
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(6);
  });
});

describe('the bank front: forced retries need someone waiting', () => {
  it('makes no forced retry at F once the subscriber has gone and the fetch fails again', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    const off = front.subscribe(0, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(5);
    off();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(5);
  });

  it('makes no forced retry when the subscriber goes while the retry is pending', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    const off = front.subscribe(0, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(500);
    off();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(4);
  });

  it('makes no forced request before RECONNECT_MS from the pause once the subscriber has gone', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    const off = front.subscribe(0, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(6);
    off();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 3000 - 1);
    expect(server.calls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(7);
  });
});

describe('the bank front: a start at the position a subscriber waits on', () => {
  it('serves the subscriber with exactly one new request at F', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    const done = [];
    front.subscribe(0, { onDone: (segment) => done.push(segment.seq) });
    front.fetchNow();
    await flush();
    const old = server.calls.at(-1);
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(old.aborted).toBe(true);
    expect(server.calls).toHaveLength(5);
    expect(server.maxOpen).toBe(1);
    await complete(server.calls.at(-1));
    expect(done).toEqual([0]);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 2);
    expect(server.calls).toHaveLength(5);
  });

  it('serves the subscriber with exactly one new request when film is wanted', async () => {
    const { server, front } = await running();
    const done = [];
    front.subscribe(0, { onDone: (segment) => done.push(segment.seq) });
    const old = server.calls.at(-1);
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(old.aborted).toBe(true);
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 0));
    expect(server.maxOpen).toBe(1);
    await complete(server.calls.at(-1));
    expect(done).toEqual([0]);
  });
});

describe('the bank front: unsubscribing, starting and callbacks that change the front', () => {
  it("keeps a live subscriber's forced retry when a stale unsubscribe is called", async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    const offA = front.subscribe(0, { onAbort: () => {} });
    front.start({ seq: 5, rung: 'r480' }); // drops A
    front.start({ seq: 0, rung: 'r480' });
    const done = [];
    front.subscribe(0, { onDone: (segment) => done.push(segment.seq) });
    front.fetchNow();
    await flush();
    offA();
    offA();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(5);
    await complete(server.calls.at(-1));
    expect(done).toEqual([0]);
  });

  it('keeps the live subscriber when an old unsubscribe is called after it subscribed', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    const offA = front.subscribe(0, {});
    front.start({ seq: 3, rung: 'r480' });
    front.start({ seq: 0, rung: 'r480' });
    const done = [];
    front.subscribe(0, { onDone: () => done.push('done') });
    offA();
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1));
    expect(done).toEqual(['done']);
  });

  it('asks for a playlist again at once when a start comes while its retry is pending', async () => {
    const { server, front } = setup();
    front.arm();
    await flush();
    server.calls[0].fail();
    await flush();
    front.update({ filmAhead: 0, need: 100 });
    front.subscribe(0, {});
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1].url).toBe(RUNGS[0].playlistUrl);
    expect(server.maxOpen).toBe(1);
  });

  it('makes no request on a start at the position of a subscriber while paused, until RECONNECT_MS from the pause', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.subscribe(0, {});
    front.start({ seq: 0, rung: 'r480' });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 1000 - 1);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(5);
  });

  it("gives a listener nothing but onAbort when another listener's onDone stops the front", async () => {
    const { server, front } = await running();
    const log = [];
    front.subscribe(0, { onDone: () => front.stop() });
    front.subscribe(0, { onDone: () => log.push('done'), onAbort: () => log.push('abort') });
    await complete(server.calls.at(-1));
    expect(log).toEqual(['abort']);
  });

  it("gives a listener nothing but onAbort when another listener's onServerAnswer starts elsewhere", async () => {
    const { server, front } = await running();
    const log = [];
    front.subscribe(0, { onServerAnswer: () => front.start({ seq: 9, rung: 'r480' }) });
    front.subscribe(0, {
      onServerAnswer: (status) => log.push(status),
      onAbort: () => log.push('abort'),
    });
    server.calls.at(-1).status(500);
    await flush();
    expect(log).toEqual(['abort']);
  });

  it('keeps a listener that subscribes from inside onDone, for the next fetch of the position', async () => {
    const { server, front } = await running();
    const log = [];
    front.subscribe(0, {
      onDone: () =>
        front.subscribe(0, { onDone: () => log.push('again'), onAbort: () => log.push('abort') }),
    });
    await complete(server.calls.at(-1));
    expect(log).toEqual([]);
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    await complete(server.calls.at(-1));
    expect(log).toEqual(['again']);
  });

  it('tells a listener that subscribed from inside onDone when the position is dropped', async () => {
    const { server, front } = await running();
    const log = [];
    front.subscribe(0, {
      onDone: () => front.subscribe(0, { onAbort: () => log.push('abort') }),
    });
    await complete(server.calls.at(-1));
    front.start({ seq: 5, rung: 'r480' });
    expect(log).toEqual(['abort']);
  });
});

describe('the bank front: what keeps forced retries and replays honest', () => {
  it('makes no retry after a subscriber unsubscribes during its fetch now and another subscribes without one', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    const off = front.subscribe(0, {});
    front.fetchNow();
    await flush();
    off();
    front.subscribe(0, {});
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(4);
  });

  it('makes no retry of a fetch now that nobody subscribed to', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS * 4);
    expect(server.calls).toHaveLength(4);
  });

  it("replays neither a 500 nor a 503 with Retry-After 0, and the retry's own events still arrive", async () => {
    const other = await running();
    other.server.calls.at(-1).status(500);
    await flush();
    const log = [];
    other.front.subscribe(0, {
      onServerAnswer: (s) => log.push(s),
      onDone: () => log.push('done'),
    });
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    await complete(other.server.calls.at(-1));
    expect(log).toEqual(['done']);
    const zero = await running();
    zero.server.calls.at(-1).status(503, '0');
    await flush();
    const late = [];
    zero.front.subscribe(0, { onServerAnswer: (s) => late.push(s) });
    expect(late).toEqual([]);
  });
});

describe('the bank front: round four of the hooks', () => {
  it("gives no onAbort to a listener that has had its onDone when a later one's onDone stops the front", async () => {
    const { server, front } = await running();
    const log = [];
    front.subscribe(0, { onDone: () => log.push('A done'), onAbort: () => log.push('A abort') });
    front.subscribe(0, { onDone: () => front.stop(), onAbort: () => log.push('B abort') });
    front.subscribe(0, { onDone: () => log.push('C done'), onAbort: () => log.push('C abort') });
    await complete(server.calls.at(-1));
    expect(log).toEqual(['A done', 'C abort']);
  });

  it("gives no onAbort to a listener that has had its onDone when a later one's onDone starts elsewhere", async () => {
    const { server, front } = await running();
    const log = [];
    front.subscribe(0, { onDone: () => log.push('A done'), onAbort: () => log.push('A abort') });
    front.subscribe(0, { onDone: () => front.start({ seq: 9, rung: 'r480' }) });
    await complete(server.calls.at(-1));
    expect(log).toEqual(['A done']);
  });

  it('clears forced when a retry timer finds nobody waiting, so a later start at a subscribed position obeys the pause', async () => {
    const { server, front } = await running({ filmAhead: 12, need: 12 });
    front.subscribe(5, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(4);
    front.pause();
    front.subscribe(0, {});
    front.start({ seq: 0, rung: 'r480' });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 1);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(4); // at F: the pause ending asks for nothing
  });

  it('keeps a start at another position from carrying a fetch now on, while paused', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(5);
    front.subscribe(5, {});
    front.start({ seq: 5, rung: 'r480' });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 1000 - 1);
    expect(server.calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(6);
    expect(server.calls[5].url).toBe(segUrl('r480', 5));
  });

  it("stops delivering an event to a listener that another listener's callback has unsubscribed", async () => {
    const { server, front } = await running();
    const log = [];
    let offB = () => {};
    front.subscribe(0, { onFirstByte: () => offB() });
    offB = front.subscribe(0, {
      onFirstByte: () => log.push('B firstByte'),
      onProgress: () => log.push('B progress'),
      onDone: () => log.push('B done'),
    });
    await complete(server.calls.at(-1));
    expect(log).toEqual([]);
  });
  it("hears no onDone in a listener that another's onDone unsubscribed", async () => {
    const { server, front } = await running();
    const log = [];
    let offB = () => {};
    front.subscribe(0, { onDone: () => offB() });
    offB = front.subscribe(0, { onDone: () => log.push('B done') });
    front.subscribe(0, { onDone: () => log.push('C done') });
    await complete(server.calls.at(-1));
    expect(log).toEqual(['C done']);
  });

  it('keeps a listener that subscribes inside onDone after the set has emptied', async () => {
    const { server, front } = await running();
    const log = [];
    let offB = () => {};
    front.subscribe(0, {
      onDone: () => {
        offB();
        front.subscribe(0, { onAbort: () => log.push('X abort') });
      },
    });
    offB = front.subscribe(0, {});
    await complete(server.calls.at(-1));
    front.stop();
    expect(log).toEqual(['X abort']);
  });
});

describe('the bank front: callbacks that call back in from onAbort', () => {
  it('fetches the new position, not the dropped one, when onAbort calls fetchNow after a start', async () => {
    const { server, front } = await running();
    front.subscribe(0, { onAbort: () => front.fetchNow() });
    front.start({ seq: 9, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 9));
    expect(server.maxOpen).toBe(1);
    await complete(server.calls.at(-1));
    expect(front.position().seq).toBe(10);
  });

  it('fetches the position after a move, not the dropped one, when onAbort calls fetchNow', async () => {
    const { server, front } = await running();
    front.subscribe(0, { onAbort: () => front.fetchNow() });
    front.movePast(8);
    await flush();
    expect(server.calls).toHaveLength(5);
    expect(server.calls[4].url).toBe(segUrl('r480', 9));
  });

  it('makes no request when onAbort calls fetchNow after a stop', async () => {
    const { server, front } = await running();
    front.subscribe(0, { onAbort: () => front.fetchNow() });
    front.stop();
    await flush();
    expect(server.calls).toHaveLength(4);
  });

  it('tells each listener once when one onAbort calls stop while a start drops several positions', async () => {
    const { front } = await running();
    const log = [];
    front.subscribe(0, {
      onAbort: () => {
        log.push(0);
        front.stop();
      },
    });
    front.subscribe(5, { onAbort: () => log.push(5) });
    front.start({ seq: 9, rung: 'r480' });
    expect(log).toEqual([0, 5]);
  });

  it('tells each listener once when one onAbort calls stop during a stop', async () => {
    const { front } = await running();
    const log = [];
    front.subscribe(0, {
      onAbort: () => {
        log.push(0);
        front.stop();
      },
    });
    front.subscribe(5, { onAbort: () => log.push(5) });
    front.stop();
    expect(log).toEqual([0, 5]);
  });

  it('does not tell a listener that an earlier onAbort unsubscribed', async () => {
    const { front } = await running();
    const log = [];
    let offB = () => {};
    front.subscribe(0, { onAbort: () => offB() });
    offB = front.subscribe(0, { onAbort: () => log.push('B abort') });
    front.stop();
    expect(log).toEqual([]);
  });
  it('makes no forced request while paused when an onAbort unsubscribes the kept listener', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    const off = front.subscribe(0, {});
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(5);
    front.subscribe(3, { onAbort: () => off() });
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(5);
  });

  it('makes no forced request while paused when an onAbort moves the front', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503);
    await vi.advanceTimersByTimeAsync(1000);
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(5);
    front.subscribe(3, { onAbort: () => front.movePast(4) });
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(5);
  });
});

describe('the bank front: boundary copies', () => {
  const lastUrl = (server) => server.calls.at(-1).url;

  it('fetches the segment before a new rung at that rung, once, before moving on', async () => {
    const { server, bank, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1)); // 0 at 240p
    expect(lastUrl(server)).toBe(segUrl('r360', 1));
    await complete(server.calls.at(-1)); // 1 at 360p
    expect(lastUrl(server)).toBe(segUrl('r360', 0));
    expect(front.position().seq).toBe(2);
    await complete(server.calls.at(-1), { size: 321 }); // the boundary copy of 0
    expect(bank.getSegment(0).rung).toBe('r240');
    expect(bank.getBoundary(0, 'r360').bytes.byteLength).toBe(321);
    expect(lastUrl(server)).toBe(segUrl('r360', 2));
    await complete(server.calls.at(-1));
    expect(lastUrl(server)).toBe(segUrl('r360', 3)); // never again for 1 or 2
    expect(server.calls.filter((c) => c.url === segUrl('r360', 0))).toHaveLength(1);
  });

  it('fetches none when the rung did not change, or when the segment before is not held', async () => {
    const same = await running({ rung: 'r360' });
    await complete(same.server.calls.at(-1));
    await complete(same.server.calls.at(-1));
    expect(lastUrl(same.server)).toBe(segUrl('r360', 2));
    const far = await running({ seq: 5, rung: 'r360' }); // 4 is not held
    await complete(far.server.calls.at(-1));
    expect(lastUrl(far.server)).toBe(segUrl('r360', 6));
  });

  it('skips it at the limit', async () => {
    const { server, bank, front } = await running({ rung: 'r240', limitBytes: 1500 });
    front.setRung('r360');
    await complete(server.calls.at(-1), { size: 1000 });
    const before = server.calls.length;
    await complete(server.calls.at(-1), { size: 1000 }); // over the limit
    expect(bank.atLimit()).toBe(true);
    expect(server.calls).toHaveLength(before);
  });

  it('gives way to a request waiting on the next position, and goes after it', async () => {
    const { server, bank, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1)); // 1 at 360p; the boundary copy of 0 is now in flight
    const boundary = server.calls.at(-1);
    expect(boundary.url).toBe(segUrl('r360', 0));
    const done = vi.fn();
    front.subscribe(2, { onDone: done });
    front.fetchNow();
    await flush();
    expect(boundary.aborted).toBe(true);
    expect(lastUrl(server)).toBe(segUrl('r360', 2));
    await complete(server.calls.at(-1));
    expect(done).toHaveBeenCalledTimes(1);
    expect(lastUrl(server)).toBe(segUrl('r360', 0)); // still due
    await complete(server.calls.at(-1));
    expect(bank.getBoundary(0, 'r360')).not.toBeNull();
  });

  it('tells no segment subscriber of the boundary fetch or its failure', async () => {
    const { server, bank, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    const events = [];
    front.subscribe(0, {
      onDone: () => events.push('done'),
      onFirstByte: () => events.push('byte'),
    });
    await complete(server.calls.at(-1));
    server.calls.at(-1).fail();
    await flush();
    expect(lastUrl(server)).toBe(segUrl('r360', 2));
    expect(events).toEqual([]);
    expect(bank.getBoundary(0, 'r360')).toBeNull();
  });
});

describe('the bank front: finish', () => {
  it('lets the fetch in flight run to its end for its subscriber, stores it, and makes no other request', async () => {
    const { server, bank, front } = await running();
    const done = vi.fn();
    front.subscribe(0, { onDone: done });
    expect(front.fetching()).toBe(0);
    front.finish();
    expect(front.isFinished()).toBe(false);
    await complete(server.calls.at(-1), { size: 42 });
    expect(done).toHaveBeenCalledTimes(1);
    expect(bank.getSegment(0).bytes.byteLength).toBe(42);
    expect(front.isFinished()).toBe(true);
    front.update({ filmAhead: 0, need: 1000 });
    front.start({ seq: 9, rung: 'r480' });
    front.fetchNow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.calls).toHaveLength(4); // three playlists and segment 0
  });

  it('makes no request at all with nothing in flight', async () => {
    const { server, front } = await running({ need: 0 });
    front.finish();
    expect(front.isFinished()).toBe(true);
    front.update({ filmAhead: 0, need: 1000 });
    front.fetchNow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.calls).toHaveLength(3);
  });

  it('adds no boundary copy after the fetch that was in flight', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    front.finish();
    await complete(server.calls.at(-1)); // 1 at 360p: a boundary copy of 0 would be due
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.calls).toHaveLength(5);
  });

  it('retries a 503 with Retry-After once while a subscriber waits, then stops', async () => {
    const { server, bank, front } = await running();
    const done = vi.fn();
    front.subscribe(0, { onDone: done });
    front.finish();
    server.calls.at(-1).status(503, '1');
    await flush();
    expect(front.isFinished()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.calls).toHaveLength(5);
    expect(server.calls.at(-1).url).toBe(segUrl('r480', 0));
    await complete(server.calls.at(-1));
    expect(done).toHaveBeenCalledTimes(1);
    expect(bank.hasSegment(0)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.calls).toHaveLength(5);
    expect(front.isFinished()).toBe(true);
  });

  it('makes no retry when the subscriber cancels, or when none waits', async () => {
    const waiting = await running();
    const off = waiting.front.subscribe(0, {});
    waiting.front.finish();
    waiting.server.calls.at(-1).status(503, '1');
    await flush();
    off();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(waiting.server.calls).toHaveLength(4);
    const nobody = await running();
    nobody.front.finish();
    nobody.server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(nobody.server.calls).toHaveLength(4);
    expect(nobody.front.isFinished()).toBe(true);
    const lost = await running();
    lost.front.subscribe(0, {});
    lost.front.finish();
    lost.server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(lost.server.calls).toHaveLength(5); // a network-error retry while someone waits
    const quiet = await running();
    quiet.front.finish();
    quiet.server.calls.at(-1).fail();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quiet.server.calls).toHaveLength(4);
  });

  it('is cut whole by stop', async () => {
    const { server, front } = await running();
    front.finish();
    front.stop();
    expect(server.calls.at(-1).aborted).toBe(true);
  });
});

describe('the bank front: boundary copies, round two', () => {
  const lastUrl = (server) => server.calls.at(-1).url;
  // Segment 1 fetched at 360p after 0 at 240p, with film no longer wanted: the copy of 0 is due, not started.
  async function due() {
    const t = await running({ rung: 'r240' });
    t.front.setRung('r360');
    await complete(t.server.calls.at(-1)); // 0 at 240p; 1 at 360p in flight
    t.front.update({ filmAhead: 0, need: 0 });
    await complete(t.server.calls.at(-1)); // 1 at 360p
    await flush();
    expect(t.server.calls).toHaveLength(5); // 3 playlists, 0 and 1: no copy yet
    return t;
  }

  it('forgets a due copy at a start or a move', async () => {
    const started = await due();
    started.front.start({ seq: 10, rung: 'r360' });
    started.front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(lastUrl(started.server)).toBe(segUrl('r360', 10));
    expect(started.server.calls.filter((c) => c.url === segUrl('r360', 0))).toHaveLength(0);
    const moved = await due();
    moved.front.movePast(10);
    moved.front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(lastUrl(moved.server)).toBe(segUrl('r360', 11));
    expect(moved.server.calls.filter((c) => c.url === segUrl('r360', 0))).toHaveLength(0);
  });

  it('keeps an out-of-order fetch out of the window and out of the copies, but reports its rate', async () => {
    const { server, front, bank, seen } = await running({ rung: 'r360' });
    await complete(server.calls.at(-1), { size: 100_000, firstMs: 10, bodyMs: 1000 });
    const before = front.window();
    expect(before.measuredS).toBe(4);
    const kbps = seen.kbps.length;
    front.update({ filmAhead: 0, need: 0 });
    front.start({ seq: 10, rung: 'r480', outOfOrder: true });
    front.subscribe(10, {});
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1), { size: 100_000, firstMs: 10, bodyMs: 1000 });
    expect(bank.getSegment(10).rung).toBe('r480');
    expect(front.window()).toEqual(before); // not reset by the other rung, nothing added
    expect(seen.kbps).toHaveLength(kbps + 1);
    front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(lastUrl(server)).toBe(segUrl('r480', 11)); // no copy of 9 (not held) or anything behind
  });

  const hold = (bank, seqs, rung = 'r480') => {
    const timings = { start: 0, first: 1, end: 2 };
    for (const seq of seqs) {
      bank.putSegment({ seq, rung, start: 0, end: 4, bytes: new ArrayBuffer(10), timings });
    }
  };

  it('never fetches film the store holds on the in-order path, but an out-of-order fetch of it still happens', async () => {
    const { server, front, bank } = await running({ seq: 4 });
    hold(bank, [5, 6, 7], 'r360');
    await complete(server.calls.at(-1)); // 4
    expect(lastUrl(server)).toBe(segUrl('r480', 8)); // 5 to 7 are held: gone past them
    expect(server.calls.filter((c) => /seg-[567]\.ts/.test(c.url))).toHaveLength(0);
    front.update({ filmAhead: 0, need: 0 });
    front.start({ seq: 6, rung: 'r480', outOfOrder: true }); // on demand, at the asked rung
    front.subscribe(6, {});
    front.fetchNow();
    await flush();
    expect(lastUrl(server)).toBe(segUrl('r480', 6));
  });

  it.each([
    ['stop', (front) => front.stop(), [1, 2], []],
    ['finish', (front) => front.finish(), [1, 2], []],
    ['start', (front) => front.start({ seq: 20, rung: 'r480' }), [1, 2], [20]],
    ['fetchNow with only 1 held', (front) => front.fetchNow(), [1], [2]],
    [
      'pause and start',
      (front) => {
        front.pause();
        front.start({ seq: 20, rung: 'r480' });
      },
      [1, 2],
      [],
    ],
  ])('stays in step when a listener of a skipped seq calls %s', async (_n, act, held, fetched) => {
    const { server, front, bank } = await running();
    hold(bank, held);
    front.subscribe(1, { onDone: () => act(front) });
    const before = server.calls.length;
    await complete(server.calls.at(-1)); // 0 lands, the front skips the held run: the listener acts
    expect(server.calls.slice(before).map((c) => c.url)).toEqual(
      fetched.map((n) => segUrl('r480', n)),
    );
    expect(server.maxOpen).toBe(1);
  });

  it('keeps a boundary copy out of the window', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1), { size: 100_000, firstMs: 10, bodyMs: 1000 }); // 1 at 360p
    const before = front.window();
    expect(lastUrl(server)).toBe(segUrl('r360', 0));
    await complete(server.calls.at(-1), { size: 100_000, firstMs: 10, bodyMs: 1000 }); // the copy of 0
    expect(front.window()).toEqual(before);
  });

  it('does not let a failed boundary copy raise the next position backoff', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1));
    server.calls.at(-1).status(503, '1'); // the copy: a 503 with Retry-After
    await flush();
    front.subscribe(2, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(1000); // the first backoff step: 1 s
    expect(server.calls.filter((c) => c.url === segUrl('r360', 2))).toHaveLength(2);
  });

  it('tells a boundary subscriber when the copy lands, and keeps the copy in flight for it', async () => {
    const { server, bank, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1));
    expect(front.boundaryFetching()).toEqual({ seq: 0, rung: 'r360' });
    const done = vi.fn();
    const off = front.subscribeBoundary(0, { onDone: done });
    front.subscribe(2, {});
    front.fetchNow(); // a waiter on the next position does not cut a copy hls.js waits on
    await flush();
    expect(server.calls.at(-1).aborted).toBe(false);
    await complete(server.calls.at(-1), { size: 31 });
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0].bytes.byteLength).toBe(31);
    expect(bank.getBoundary(0, 'r360')).not.toBeNull();
    expect(lastUrl(server)).toBe(segUrl('r360', 2)); // then the waiter's fetch goes
    expect(front.boundaryFetching()).toBeNull();
    off();
  });

  it('tells a boundary subscriber when the copy is cut', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1));
    const abort = vi.fn();
    front.subscribeBoundary(0, { onAbort: abort });
    front.start({ seq: 9, rung: 'r360' });
    expect(abort).toHaveBeenCalledTimes(1);
    const again = await running({ rung: 'r240' });
    again.front.setRung('r360');
    await complete(again.server.calls.at(-1));
    await complete(again.server.calls.at(-1));
    const stop = vi.fn();
    again.front.subscribeBoundary(0, { onAbort: stop });
    again.front.stop();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  // The copy of 0 at 360p in flight, a subscriber waiting on it.
  async function waitingOnCopy() {
    const t = await running({ rung: 'r240' });
    t.front.setRung('r360');
    await complete(t.server.calls.at(-1));
    await complete(t.server.calls.at(-1)); // 1 at 360p
    expect(t.server.calls.at(-1).url).toBe(segUrl('r360', 0));
    t.events = [];
    t.off = t.front.subscribeBoundary(0, {
      onDone: () => t.events.push('done'),
      onAbort: () => t.events.push('abort'),
    });
    return t;
  }

  it('cuts a waiter loose at once when the copy fails, with no timer of its own, and drops it when finishing', async () => {
    const t = await waitingOnCopy();
    t.server.calls.at(-1).fail();
    await flush();
    expect(t.events).toEqual(['abort']);
    expect(vi.getTimerCount()).toBe(1); // only the limit of the next segment's fetch: no retry timer
    const again = await waitingOnCopy();
    again.front.finish();
    again.server.calls.at(-1).status(503, '1'); // a 503 with Retry-After, too
    await flush();
    expect(again.events).toEqual(['abort']);
    expect(vi.getTimerCount()).toBe(1); // the first front's fetch limit only: nothing of the finishing one
    const calls = again.server.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(again.server.calls).toHaveLength(calls);
    expect(again.front.isFinished()).toBe(true);
  });

  it('drops a failed copy for good: the next request is the next segment and the front keeps advancing', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1)); // 1 at 360p; the copy of 0 in flight
    expect(lastUrl(server)).toBe(segUrl('r360', 0));
    server.calls.at(-1).fail(); // nobody waits on it
    await flush();
    expect(lastUrl(server)).toBe(segUrl('r360', 2)); // at once, no timer
    expect(front.boundaryFetching()).toBeNull();
    for (const n of [2, 3, 4]) {
      expect(lastUrl(server)).toBe(segUrl('r360', n));
      await complete(server.calls.at(-1));
      front.update({ filmAhead: 0, need: 1000 });
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.calls.filter((c) => c.url === segUrl('r360', 0))).toHaveLength(1);
  });

  it('drops a failed copy at a 503 with Retry-After too', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1));
    server.calls.at(-1).status(503, '1');
    await flush();
    expect(lastUrl(server)).toBe(segUrl('r360', 2));
    expect(front.boundaryFetching()).toBeNull();
  });

  it('fetches the next position at once when a copy fails while a request waits on it', async () => {
    const t = await waitingOnCopy();
    t.front.update({ filmAhead: 0, need: 0 }); // no film wanted
    t.front.subscribe(2, {});
    t.front.fetchNow(); // the copy hls.js waits on is not cut
    await flush();
    expect(lastUrl(t.server)).toBe(segUrl('r360', 0));
    t.server.calls.at(-1).fail();
    await flush();
    expect(t.events).toEqual(['abort']);
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
  });

  it('fetches the next position for a waiting request even when the copy gets a plain 503 and pauses the front', async () => {
    const t = await waitingOnCopy();
    t.front.subscribe(2, {});
    t.front.fetchNow(); // the copy hls.js waits on is not cut
    await flush();
    t.server.calls.at(-1).status(503);
    await flush();
    expect(t.front.isPaused()).toBe(true);
    expect(t.events).toEqual(['abort']);
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
  });

  it('keeps the time of a failed copy out of the next segment window entry', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1)); // 1 at 360p; the copy of 0 in flight
    await vi.advanceTimersByTimeAsync(5000);
    server.calls.at(-1).fail(); // five seconds spent on the copy
    await flush();
    await complete(server.calls.at(-1), { firstMs: 100, bodyMs: 100 }); // 2 at 360p
    const { w, d, measuredS } = front.window();
    expect(measuredS).toBe(8);
    expect((w + d) * measuredS).toBeLessThan(1); // only the segments' own time
  });

  it('keeps the time spent on a copy that gave way out of the forced segment window entry', async () => {
    const { server, front } = await running({ rung: 'r240' });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1)); // 1 at 360p; the copy of 0 in flight
    await vi.advanceTimersByTimeAsync(5000);
    front.subscribe(2, {});
    front.fetchNow(); // the copy gives way
    await flush();
    await complete(server.calls.at(-1), { firstMs: 100, bodyMs: 100 }); // 2 at 360p
    const { w, d, measuredS } = front.window();
    expect(measuredS).toBe(8);
    expect((w + d) * measuredS).toBeLessThan(1);
  });

  it('hands a waiter the downloaded copy even when its segment was evicted meanwhile', async () => {
    const t = await waitingOnCopy();
    t.off();
    const done = vi.fn();
    t.front.subscribeBoundary(0, { onDone: done });
    t.bank.dropBehind(40); // segment 0 is gone before its copy lands
    expect(t.bank.hasSegment(0)).toBe(false);
    await complete(t.server.calls.at(-1), { size: 31 });
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toMatchObject({ seq: 0, rung: 'r360', start: 0, end: 4 });
    expect(done.mock.calls[0][0].bytes.byteLength).toBe(31);
    expect(t.bank.getBoundary(0, 'r360')).toBeNull(); // the store kept nothing
  });

  it('hands each boundary waiter its own bytes and timings', async () => {
    const t = await waitingOnCopy();
    const first = vi.fn();
    const second = vi.fn();
    t.front.subscribeBoundary(0, { onDone: first });
    t.front.subscribeBoundary(0, { onDone: second });
    await complete(t.server.calls.at(-1), { size: 31 });
    const [a, b] = [first.mock.calls[0][0], second.mock.calls[0][0]];
    expect(a.bytes).not.toBe(b.bytes);
    expect(a.timings).not.toBe(b.timings);
    structuredClone(a.bytes, { transfer: [a.bytes] }); // hls.js's worker takes one away
    expect(a.bytes.byteLength).toBe(0);
    expect(b.bytes.byteLength).toBe(31);
    expect(new Uint8Array(b.bytes)[0]).toBe(7);
    a.timings.end = -1;
    expect(b.timings.end).not.toBe(-1);
  });

  it('cuts loose a waiter on a copy in flight at a start or a move', async () => {
    const started = await waitingOnCopy();
    started.front.start({ seq: 10, rung: 'r360' });
    expect(started.events).toEqual(['abort']);
    const moved = await waitingOnCopy();
    moved.front.movePast(10);
    expect(moved.events).toEqual(['abort']);
  });

  it('cuts the subscribers of a copy loose on a plain 503', async () => {
    const t = await waitingOnCopy();
    t.front.finish();
    t.server.calls.at(-1).status(503);
    await flush();
    expect(t.events).toEqual(['abort']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.events).toEqual(['abort']);
  });

  it('reports a fetch in flight or a retry pending as fetching, and nothing once it ended', async () => {
    const { server, front } = await running();
    const first = front.subscribe(0, {});
    expect(front.fetching()).toBe(0);
    server.calls.at(-1).fail();
    await flush();
    expect(front.fetching()).toBe(0); // the retry wait
    front.finish();
    first(); // nobody waits any more: the retry is not made
    await vi.advanceTimersByTimeAsync(2000);
    expect(front.fetching()).toBeNull();
  });
});

// Behaviour the mutation run found unpinned (stryker-survivors-plan.md, T1).
const lastUrl = (server) => server.calls.at(-1).url;
const TIMINGS = { start: 0, first: 1, end: 2 };
const heldAt = (bank, seq, rung) =>
  bank.putSegment({ seq, rung, start: 0, end: 4, bytes: new ArrayBuffer(10), timings: TIMINGS });
const playlistFrom = (first, count) =>
  `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:${first}\n${Array.from(
    { length: count },
    (_, i) => `#EXTINF:4.000,\nseg-${first + i}.ts`,
  ).join('\n')}\n#EXT-X-ENDLIST\n`;

// Armed, the playlists of the three rungs up to 480p answered, nothing started.
async function armedWithPlaylists(options) {
  const t = setup(options);
  t.front.arm();
  for (let i = 0; i < 3; i += 1) {
    await flush();
    await answerPlaylist(t.server.calls.at(-1));
  }
  return t;
}

// Segment 0 at 240p and 1 at 360p fetched: the copy of 0 at 360p is in flight.
async function copyInFlight(options) {
  const t = await running({ rung: 'r240', ...options });
  t.front.setRung('r360');
  await complete(t.server.calls.at(-1));
  await complete(t.server.calls.at(-1));
  expect(lastUrl(t.server)).toBe(segUrl('r360', 0));
  return t;
}

// The same, with the film no longer wanted, the copy not started: 0 held at 240p, 1 at 360p.
async function copyDue() {
  const t = await running({ rung: 'r240' });
  t.front.setRung('r360');
  await complete(t.server.calls.at(-1));
  t.front.update({ filmAhead: 0, need: 0 });
  await complete(t.server.calls.at(-1));
  await flush();
  expect(t.server.calls).toHaveLength(5);
  return t;
}

describe('the bank front: reading a playlist', () => {
  it('reads the media sequence and the durations through whitespace, blank lines, other tags and a stray line', async () => {
    const text = [
      '#EXTM3U',
      '  #EXT-X-MEDIA-SEQUENCE:100  ',
      'stray.ts',
      ' #EXTINF:4.000, ',
      '',
      '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00Z',
      'seg-100.ts',
      '#EXTINF:2.500,',
      'seg-101.ts',
      '#EXT-X-ENDLIST',
    ].join('\r\n');
    const { server, bank } = await running({ seq: 100, text });
    expect(lastUrl(server)).toBe(segUrl('r480', 100));
    await complete(server.calls.at(-1));
    expect(lastUrl(server)).toBe(segUrl('r480', 101));
    await complete(server.calls.at(-1));
    expect(bank.getSegment(100)).toMatchObject({ start: 0, end: 4 });
    expect(bank.getSegment(101)).toMatchObject({ start: 4, end: 6.5 });
    expect(server.calls).toHaveLength(5); // nothing after the last segment
  });
});

describe('the bank front: what it is given and starts with', () => {
  it('fetches through the global fetch when none is passed', async () => {
    const globalFetch = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('fetch', globalFetch);
    const front = createBankFront({ rungs: RUNGS, bank: createSegmentBank() });
    front.arm();
    await flush();
    expect(globalFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch.mock.calls[0][0]).toBe(RUNGS[0].playlistUrl);
    front.stop();
  });

  it('makes no request until it is armed, though started', async () => {
    const { server, front } = setup();
    front.update({ filmAhead: 0, need: 1000 });
    front.start({ seq: 0, rung: 'r480' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.calls).toHaveLength(0);
  });

  it('retries a playlist for a subscriber at the first position like any other playlist', async () => {
    const { server, front } = setup();
    front.arm();
    await flush();
    server.calls[0].fail();
    await flush();
    front.subscribe(0, {});
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls.map((c) => c.url)).toEqual([RUNGS[0].playlistUrl, RUNGS[0].playlistUrl]);
  });

  it('leaves nothing of a fetch now before start for a later start at a subscribed position', async () => {
    const { server, front } = await armedWithPlaylists();
    front.update({ filmAhead: 0, need: 0 });
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(3);
  });

  it('makes no request and throws nothing when finished before start with a playlist retry pending', async () => {
    const { server, front } = setup();
    front.arm();
    await flush();
    server.calls[0].fail();
    await flush();
    front.subscribe(0, {});
    front.finish();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(1);
  });

  it('fetches no segment after finish for a playlist whose retry was pending, even with a subscriber waiting', async () => {
    const onFetched = vi.fn();
    const { server, front } = setup({ onFetched });
    front.arm();
    await flush();
    await answerPlaylist(server.calls[0]); // r240
    await flush();
    server.calls[1].fail(); // r360: a network error, its retry pending
    await flush();
    front.setRung('r240');
    front.subscribe(0, {});
    front.finish();
    expect(front.isFinished()).toBe(true); // the retry of a playlist is dropped at once
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(2);
    expect(onFetched).not.toHaveBeenCalled();
    expect(front.isFinished()).toBe(true);
  });

  it('fetches no segment after finish for a playlist that fails with a server error while finishing', async () => {
    const onFetched = vi.fn();
    const { server, front } = setup({ onFetched });
    front.arm();
    await flush();
    await answerPlaylist(server.calls[0]); // r240
    await flush(); // r360 in flight
    front.setRung('r240');
    front.subscribe(0, {});
    front.finish();
    server.calls[1].status(500);
    await vi.advanceTimersByTimeAsync(3000);
    expect(server.calls).toHaveLength(2);
    expect(onFetched).not.toHaveBeenCalled();
  });

  it('takes the first of two rungs of the best height for a rung it does not use', async () => {
    const rungs = [
      { id: 'a', height: 480, kbps: 1000, playlistUrl: '/api/s/1/a/index.m3u8' },
      { id: 'b', height: 480, kbps: 1100, playlistUrl: '/api/s/1/b/index.m3u8' },
    ];
    const { server, front } = setup({ rungs });
    front.arm();
    for (let i = 0; i < 2; i += 1) {
      await flush();
      await answerPlaylist(server.calls.at(-1));
    }
    front.update({ filmAhead: 0, need: 1000 });
    front.start({ seq: 0, rung: 'none' });
    await flush();
    expect(lastUrl(server)).toBe(segUrl('a', 0));
  });

  it('starts without a rung to use when every rung is above 480p, and requests nothing', async () => {
    const { server, front } = setup({ rungs: [RUNGS[3]] });
    front.arm();
    front.update({ filmAhead: 0, need: 1000 });
    expect(() => front.start({ seq: 0, rung: 'r720' })).not.toThrow();
    await flush();
    expect(front.position().rung).toBeUndefined();
    expect(server.calls).toHaveLength(0);
  });
});

describe('the bank front: what the stopwatch counts', () => {
  it('counts nothing of a playlist fetch while film is not wanted', async () => {
    const { server, front } = setup();
    front.update({ filmAhead: 0, need: 0 });
    front.arm();
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    await vi.advanceTimersByTimeAsync(9000);
    for (let i = 0; i < 3; i += 1) {
      await answerPlaylist(server.calls.at(-1));
      await flush();
    }
    front.update({ filmAhead: 0, need: 1000 });
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ w: 0.125, d: 0.125 });
  });

  it('counts a fetch now whole when film is not wanted', async () => {
    const { server, front } = await running({ need: 0 });
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredS: 4, w: 0.125, d: 0.125 });
  });

  it('counts the next fetch whole when a listener of the one that landed asks for it at once', async () => {
    const { server, front } = await running();
    front.subscribe(0, { onDone: () => front.fetchNow() });
    await complete(server.calls.at(-1));
    expect(lastUrl(server)).toBe(segUrl('r480', 1));
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(front.window()).toMatchObject({ measuredS: 8, w: 0.5 / 8, d: 0.5 / 8 });
  });

  it('counts a pause before a start as waiting from the start', async () => {
    const { server, front } = await armedWithPlaylists();
    front.update({ filmAhead: 0, need: 1000 });
    front.pause();
    front.start({ seq: 0, rung: 'r480' });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    expect(server.calls).toHaveLength(4);
    await complete(server.calls.at(-1));
    expect(front.window().w).toBe(RECONNECT_MS / 1000 / 4);
  });

  it('keeps the time of a boundary copy that landed out of the next segment entry', async () => {
    const onFetched = vi.fn();
    const t = await copyInFlight({ onFetched });
    await complete(t.server.calls.at(-1), { firstMs: 1000, bodyMs: 2000 });
    await complete(t.server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    expect(onFetched.mock.calls.at(-1)[0]).toMatchObject({ w: 0.5, d: 0.5 });
  });
});

describe('the bank front: answers it reads', () => {
  it('pauses on a 503 whose response has no headers, or no way to read them', async () => {
    for (const headers of [undefined, {}]) {
      const front = createBankFront({
        rungs: RUNGS,
        bank: createSegmentBank(),
        fetch: () => Promise.resolve({ status: 503, headers }),
      });
      front.arm();
      await flush();
      expect(front.isPaused()).toBe(true);
      front.stop();
    }
  });

  it('asks again after 2 s, not after its Retry-After, for a status it does not know', async () => {
    const { server } = await running();
    server.calls.at(-1).status(500, '3');
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(5);
  });

  it('stops for good on a 404: a later update fetches nothing', async () => {
    const { server, front, seen } = await running();
    server.calls.at(-1).status(404);
    await flush();
    expect(seen.lost).toBe(1);
    front.update({ filmAhead: 0, need: 1000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.calls).toHaveLength(4);
  });

  it('reports no throughput for a fetch that took no time', async () => {
    const { server, seen } = await running();
    await complete(server.calls.at(-1), { size: 1000, firstMs: 0, bodyMs: 0 });
    expect(seen.kbps).toEqual([]);
  });

  it('hands a subscriber without an onServerAnswer handler no error during a Retry-After wait', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '1');
    await flush();
    expect(() => front.subscribe(0, {})).not.toThrow();
  });
});

describe('the bank front: pause timers and stopping', () => {
  it('keeps a later pause for its own time when an earlier one ended early, a second pause restarting nothing', async () => {
    const { front } = await running({ need: 0 });
    front.pause(); // at 0: due at RECONNECT_MS
    await vi.advanceTimersByTimeAsync(1000);
    front.pause(); // during it: nothing restarts
    await vi.advanceTimersByTimeAsync(1000);
    front.serverAnswered(); // at 2 s: the pause ends early
    expect(front.isPaused()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    front.pause(); // at 3 s: due at 3 s + RECONNECT_MS
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 3000 + 1); // just past the first pause's due time
    expect(front.isPaused()).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(front.isPaused()).toBe(false);
  });

  it('keeps the rung chosen, not the one a fetch was locked to, once stopped', async () => {
    const { front } = await running();
    front.setRung('r360');
    front.stop();
    expect(front.position().rung).toBe('r360');
  });

  it('keeps a subscription made after a drop when the stale unsubscribe of the dropped one is called', async () => {
    const { front } = await running();
    const abort = vi.fn();
    const listener = { onAbort: abort };
    const stale = front.subscribe(5, listener);
    front.start({ seq: 9, rung: 'r480' }); // drops the subscription: it hears onAbort
    front.subscribe(5, listener);
    stale();
    front.stop();
    expect(abort).toHaveBeenCalledTimes(2);
  });

  it('keeps a subscription made after its position was passed when the stale unsubscribe is called', async () => {
    const { front, bank } = await running();
    heldAt(bank, 5, 'r480');
    const done = vi.fn();
    const abort = vi.fn();
    const listener = { onDone: done, onAbort: abort };
    const stale = front.subscribe(5, listener);
    front.start({ seq: 5, rung: 'r480' }); // 5 is held: the listener hears onDone
    expect(done).toHaveBeenCalledTimes(1);
    front.subscribe(5, listener);
    stale();
    front.stop();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('keeps a second subscription when the first one is unsubscribed twice', async () => {
    const { front } = await running();
    const abort = vi.fn();
    const listener = { onAbort: abort };
    const first = front.subscribe(5, listener);
    first();
    front.subscribe(5, listener);
    first();
    front.stop();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('is finished after a stop that follows finish', async () => {
    const { front } = await running();
    front.finish();
    front.stop();
    expect(front.isFinished()).toBe(true);
  });

  it('cuts a boundary subscriber that an onAbort adds while it stops', async () => {
    const t = await copyInFlight();
    const abort = vi.fn();
    t.front.subscribe(5, {
      onAbort: () => t.front.subscribeBoundary(0, { onAbort: abort }),
    });
    t.front.stop();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('does not start, move or finish again once stopped, or start or move once finishing', async () => {
    const stopped = await running();
    stopped.front.stop();
    stopped.front.start({ seq: 9, rung: 'r360' });
    stopped.front.movePast(20);
    stopped.front.finish();
    expect(stopped.front.position().seq).toBe(0);
    expect(stopped.front.isFinished()).toBe(false);
    const finishing = await running();
    finishing.front.finish();
    finishing.front.start({ seq: 9, rung: 'r360' });
    expect(finishing.front.position().seq).toBe(0);
    finishing.front.movePast(20);
    expect(finishing.front.position().seq).toBe(0);
  });

  it('moves past the position it is at', async () => {
    const { front } = await running({ seq: 3 });
    front.movePast(3);
    expect(front.position().seq).toBe(4);
  });

  it('settles at once when finished with nobody waiting on a retry that is pending', async () => {
    const { server, front } = await running();
    server.calls.at(-1).status(503, '1');
    await flush();
    front.finish();
    expect(front.isFinished()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.calls).toHaveLength(4);
  });

  it('keeps the retry pending when finished with a subscriber waiting on it, and goes ahead with it', async () => {
    const { server, front } = await running();
    front.subscribe(0, {});
    server.calls.at(-1).status(503, '1');
    await flush();
    front.finish();
    expect(front.isFinished()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.calls).toHaveLength(5);
    expect(lastUrl(server)).toBe(segUrl('r480', 0));
  });

  it('is finished at once when a fetch fails after finish with nobody waiting', async () => {
    const network = await running();
    network.front.finish();
    network.server.calls.at(-1).fail();
    await flush();
    expect(network.front.isFinished()).toBe(true);
    const throttled = await running();
    throttled.front.finish();
    throttled.server.calls.at(-1).status(503, '1');
    await flush();
    expect(throttled.front.isFinished()).toBe(true);
  });
});

describe('the bank front: forced fetches that do not outlive their cause', () => {
  it('keeps a start at the position of a fetch now that nobody waits on to the wants', async () => {
    const { server, front } = await running({ need: 0 });
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(4);
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(4);
    expect(server.calls.at(-1).aborted).toBe(true);
  });

  it('keeps a start at a subscribed position to the wants after a fetch now elsewhere was cut', async () => {
    const { server, front } = await running({ need: 0 });
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    front.start({ seq: 7, rung: 'r480' });
    front.subscribe(7, {});
    front.start({ seq: 7, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(4);
  });

  it('keeps a start at the next position to the wants after a fetch now landed', async () => {
    const { server, front } = await running({ need: 0 });
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1));
    front.subscribe(1, {});
    front.start({ seq: 1, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(4);
  });

  it('keeps a subscriber at another position from ending the retries of a fetch now', async () => {
    const { server, front } = await running({ need: 0 });
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    server.calls.at(-1).fail();
    await flush();
    front.subscribe(9, {})();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(5);
  });

  it('lets a later ordinary fetch obey the wants after a fetch now was left for a copy', async () => {
    const t = await copyInFlight();
    t.front.subscribeBoundary(0, {});
    t.front.fetchNow(); // forced, with nobody waiting on the next position
    await complete(t.server.calls.at(-1)); // the copy lands: the front goes on with 2
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
    t.front.subscribe(2, {});
    t.server.calls.at(-1).status(503, '1');
    await flush();
    t.front.update({ filmAhead: 0, need: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.server.calls).toHaveLength(7);
  });
});

describe('the bank front: a fetch now needs every playlist', () => {
  it('requests no segment while a playlist is missing and the front is paused', async () => {
    const { server, front } = setup();
    front.arm();
    for (let i = 0; i < 2; i += 1) {
      await flush();
      await answerPlaylist(server.calls.at(-1));
    }
    await flush();
    server.calls.at(-1).status(503); // the third playlist: a plain 503 pauses
    await flush();
    expect(front.isPaused()).toBe(true);
    front.update({ filmAhead: 0, need: 1000 });
    front.start({ seq: 0, rung: 'r240' });
    front.subscribe(0, {});
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(3);
  });

  it('is not fetching a position while a playlist waits for its retry', async () => {
    const { server, front } = setup();
    front.arm();
    await flush();
    server.calls.at(-1).fail();
    await flush();
    expect(front.fetching()).toBeNull();
  });
});

describe('the bank front: boundary copies, what a subscriber hears', () => {
  it('hears the first byte, each progress and the end of the copy', async () => {
    const t = await copyInFlight();
    const events = [];
    t.front.subscribeBoundary(0, {
      onFirstByte: () => events.push('byte'),
      onProgress: (n) => events.push(`progress ${n}`),
      onDone: () => events.push('done'),
    });
    const r = t.server.calls.at(-1).respond();
    r.send(new Uint8Array(7));
    await flush();
    r.send(new Uint8Array(5));
    await flush();
    r.end();
    await flush();
    expect(events).toEqual(['byte', 'progress 7', 'progress 12', 'done']);
  });

  it('hears a server answer and an error, then that the copy was dropped', async () => {
    const answered = await copyInFlight();
    const events = [];
    const listener = {
      onServerAnswer: (status) => events.push(`answer ${status}`),
      onError: (kind) => events.push(`error ${kind}`),
      onAbort: () => events.push('abort'),
    };
    answered.front.subscribeBoundary(0, listener);
    answered.server.calls.at(-1).status(500);
    await flush();
    expect(events).toEqual(['answer 500', 'abort']);
    events.length = 0;
    const failed = await copyInFlight();
    failed.front.subscribeBoundary(0, listener);
    failed.server.calls.at(-1).fail();
    await flush();
    expect(events).toEqual(['error network', 'abort']);
  });

  it('gives an event to no listener that another one unsubscribed meanwhile', async () => {
    const t = await copyInFlight();
    const second = vi.fn();
    let offSecond = () => {};
    t.front.subscribeBoundary(0, { onProgress: () => offSecond() });
    offSecond = t.front.subscribeBoundary(0, { onProgress: second });
    const r = t.server.calls.at(-1).respond();
    r.send(new Uint8Array(7));
    await flush();
    expect(second).not.toHaveBeenCalled();
  });

  it('hands over the copy without an onDone handler, and to none that another onDone unsubscribed', async () => {
    const t = await copyInFlight();
    const third = vi.fn();
    let offThird = () => {};
    t.front.subscribeBoundary(0, {});
    t.front.subscribeBoundary(0, { onDone: () => offThird() });
    offThird = t.front.subscribeBoundary(0, { onDone: third });
    t.front.subscribeBoundary(0, {});
    await complete(t.server.calls.at(-1));
    expect(third).not.toHaveBeenCalled();
  });

  it('stores the copy with its timings, reports its rate and ends a pause', async () => {
    const t = await copyInFlight();
    const done = vi.fn();
    t.front.subscribeBoundary(0, { onDone: done });
    t.front.pause();
    const before = t.seen.kbps.length;
    await complete(t.server.calls.at(-1), { size: 5000, firstMs: 100, bodyMs: 400 });
    const timings = { start: T0, first: T0 + 100, end: T0 + 500 };
    expect(t.bank.getBoundary(0, 'r360').timings).toEqual(timings);
    expect(done.mock.calls[0][0].timings).toEqual(timings);
    expect(t.seen.kbps.slice(before)).toEqual([100]);
    expect(t.front.isPaused()).toBe(false);
  });

  it.each([
    [404, 'lost'],
    [410, 'stopped'],
  ])('is told a %i at once, with no onAbort, and the front stops', async (status, key) => {
    const t = await copyInFlight();
    const events = [];
    t.front.subscribeBoundary(0, {
      onServerAnswer: (s) => events.push(`answer ${s}`),
      onAbort: () => events.push('abort'),
    });
    t.server.calls.at(-1).status(status);
    await flush();
    expect(events).toEqual([`answer ${status}`]);
    expect(t.seen[key]).toBe(1);
    const calls = t.server.calls.length;
    t.front.update({ filmAhead: 0, need: 1000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.server.calls).toHaveLength(calls);
  });

  it('drops a copy that gets a status it does not know, and goes on at once with no retry wait', async () => {
    const t = await copyInFlight();
    t.server.calls.at(-1).status(500);
    await flush();
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
  });

  it('goes on with the next position at once even when film is not wanted, for a request waiting on it', async () => {
    const t = await copyInFlight();
    t.front.update({ filmAhead: 0, need: 0 });
    t.front.subscribe(2, {});
    t.front.subscribeBoundary(0, {});
    t.front.fetchNow(); // forced, the copy hls.js waits on is not cut
    await complete(t.server.calls.at(-1));
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
  });

  it('makes no request after a copy landed when film is not wanted and nothing was forced', async () => {
    const t = await copyInFlight();
    t.front.update({ filmAhead: 0, need: 0 });
    t.front.subscribe(2, {});
    const calls = t.server.calls.length;
    await complete(t.server.calls.at(-1));
    expect(t.server.calls).toHaveLength(calls);
  });

  it('makes no request after a copy landed behind a fetch now nobody waits on, when film is not wanted', async () => {
    const t = await copyInFlight();
    t.front.update({ filmAhead: 0, need: 0 });
    t.front.subscribeBoundary(0, {});
    t.front.fetchNow();
    const calls = t.server.calls.length;
    await complete(t.server.calls.at(-1));
    expect(t.server.calls).toHaveLength(calls);
  });

  it.each([['lands'], ['fails'], ['is unsubscribed']])(
    'lets a request waiting on the next position cut a later copy once the subscriber of an earlier one %s',
    async (how) => {
      const t = await copyInFlight();
      t.front.setRung('r480');
      const off = t.front.subscribeBoundary(0, {});
      if (how === 'is unsubscribed') {
        off();
        t.front.subscribe(2, {});
        t.front.fetchNow();
        await flush();
        expect(t.server.calls.at(-2).aborted).toBe(true);
        return;
      }
      if (how === 'lands') await complete(t.server.calls.at(-1));
      else t.server.calls.at(-1).fail();
      await flush();
      await complete(t.server.calls.at(-1)); // 2 at 480p
      expect(lastUrl(t.server)).toBe(segUrl('r480', 1)); // the copy of 1 at 480p
      t.front.subscribe(3, {});
      t.front.fetchNow();
      await flush();
      expect(t.server.calls.at(-2).aborted).toBe(true);
    },
  );

  it('reports to a boundary subscriber that stayed, not to one that unsubscribed, and keeps the copy for the one left', async () => {
    const t = await copyInFlight();
    const kept = vi.fn();
    const gone = vi.fn();
    t.front.subscribeBoundary(0, { onProgress: kept });
    const off = t.front.subscribeBoundary(0, { onProgress: gone });
    off();
    off();
    const r = t.server.calls.at(-1).respond();
    r.send(new Uint8Array(3));
    await flush();
    expect(kept).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
    t.front.subscribe(2, {});
    t.front.fetchNow(); // one subscriber is left: the copy is not cut
    await flush();
    expect(t.server.calls.at(-1).aborted).toBe(false);
  });
});

describe('the bank front: which boundary copies are fetched', () => {
  const copyIsFetched = async (t) => {
    t.front.update({ filmAhead: 0, need: 1000 });
    await flush();
    return lastUrl(t.server) === segUrl('r360', 0);
  };

  it('fetches the copy when film is wanted again', async () => {
    const t = await copyDue();
    expect(await copyIsFetched(t)).toBe(true);
  });

  it('fetches it while the front is within three segments of it, and drops it beyond', async () => {
    const near = await copyDue();
    near.front.fetchNow();
    await flush();
    await complete(near.server.calls.at(-1)); // 2
    expect(await copyIsFetched(near)).toBe(true);
    const far = await copyDue();
    for (let i = 0; i < 2; i += 1) {
      far.front.fetchNow();
      await flush();
      await complete(far.server.calls.at(-1));
    }
    expect(await copyIsFetched(far)).toBe(false);
    expect(lastUrl(far.server)).toBe(segUrl('r360', 4));
  });

  it('drops it when its segment is no longer held', async () => {
    const t = await copyDue();
    t.bank.dropBehind(10_000);
    expect(await copyIsFetched(t)).toBe(false);
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
  });

  it('drops it when its segment is held at the new rung already', async () => {
    const t = await copyDue();
    heldAt(t.bank, 0, 'r360');
    expect(await copyIsFetched(t)).toBe(false);
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
  });

  it('drops it when the store holds that copy already', async () => {
    const t = await copyDue();
    t.bank.putBoundary(0, 'r360', new ArrayBuffer(10), TIMINGS);
    expect(await copyIsFetched(t)).toBe(false);
    expect(lastUrl(t.server)).toBe(segUrl('r360', 2));
  });

  it('reports no copy being fetched while it is only due, or while a request waits for the next position', async () => {
    const t = await copyDue();
    expect(t.front.boundaryFetching()).toBeNull();
    const gives = await copyInFlight();
    gives.front.subscribe(2, {});
    gives.front.fetchNow();
    await flush();
    expect(lastUrl(gives.server)).toBe(segUrl('r360', 2));
    expect(gives.front.boundaryFetching()).toBeNull();
  });

  it('adds no copy for a fetch that was out of turn', async () => {
    const { server, front, bank } = await running({ need: 0 });
    heldAt(bank, 4, 'r240');
    front.start({ seq: 5, rung: 'r360', outOfOrder: true });
    front.subscribe(5, {});
    front.fetchNow();
    await flush();
    await complete(server.calls.at(-1));
    front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(lastUrl(server)).toBe(segUrl('r360', 6));
  });

  it('goes on with the next segment when the other rung has no such segment to copy', async () => {
    const { server, front } = setup();
    front.arm();
    for (const text of [playlistText(), playlistFrom(1, 39), playlistText()]) {
      await flush();
      await answerPlaylist(server.calls.at(-1), text);
    }
    front.update({ filmAhead: 0, need: 1000 });
    front.start({ seq: 0, rung: 'r240' });
    front.setRung('r360');
    await flush();
    await complete(server.calls.at(-1)); // 0 at 240p
    await complete(server.calls.at(-1)); // 1 at 360p: its rung has no 0 to copy
    front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(lastUrl(server)).toBe(segUrl('r360', 2));
    expect(server.calls.filter((c) => c.url === segUrl('r360', 0))).toHaveLength(0);
  });
});

describe('the bank front: one report per network attempt (gearing G1b)', () => {
  const reports = () => {
    const onAttempt = vi.fn();
    return { onAttempt, seen: () => onAttempt.mock.calls.map((c) => c[0]) };
  };
  const attemptOf = (over) => ({
    startMs: T0,
    endMs: T0,
    waitS: 0,
    transferS: 0,
    bytes: 0,
    cause: 'completed',
    generation: 0,
    ...over,
  });

  it('reports a completed attempt with its wait and transfer split, bytes and cause', async () => {
    const { onAttempt, seen } = reports();
    const { server } = await running({ onAttempt });
    expect(onAttempt).not.toHaveBeenCalled(); // the three playlists are not film
    await complete(server.calls.at(-1), { size: 5000, firstMs: 300, bodyMs: 700 });
    expect(seen()).toEqual([
      attemptOf({ endMs: T0 + 1000, waitS: 0.3, transferS: 0.7, bytes: 5000, cause: 'completed' }),
    ]);
  });

  it('reports a timeout with no first byte as all wait', async () => {
    const quiet = reports();
    const a = await running({ onAttempt: quiet.onAttempt });
    await vi.advanceTimersByTimeAsync(10000);
    expect(quiet.seen()).toEqual([attemptOf({ endMs: T0 + 10000, waitS: 10, cause: 'timeout' })]);
    expect(a.server.calls.at(-1).aborted).toBe(true);
  });

  it('reports a timeout mid-transfer with the wait, the transfer and what had come', async () => {
    const slow = reports();
    const b = await running({ onAttempt: slow.onAttempt });
    await vi.advanceTimersByTimeAsync(2000);
    b.server.calls.at(-1).respond().send(new Uint8Array(500));
    await vi.advanceTimersByTimeAsync(NO_PROGRESS_MS);
    expect(slow.seen()).toEqual([
      attemptOf({
        endMs: T0 + 2000 + NO_PROGRESS_MS,
        waitS: 2,
        transferS: NO_PROGRESS_MS / 1000,
        bytes: 500,
        cause: 'timeout',
      }),
    ]);
  });

  it('reports a network error as a failure, and each retry as an attempt of its own', async () => {
    const { onAttempt, seen } = reports();
    const { server } = await running({ onAttempt });
    await vi.advanceTimersByTimeAsync(300);
    server.calls.at(-1).fail();
    await flush();
    expect(seen()).toEqual([attemptOf({ endMs: T0 + 300, waitS: 0.3, cause: 'failure' })]);
    await vi.advanceTimersByTimeAsync(2000);
    await complete(server.calls.at(-1), { size: 1000, bodyMs: 500 });
    expect(seen().map((r) => r.cause)).toEqual(['failure', 'completed']);
    expect(seen()[1].startMs).toBe(T0 + 2300);
  });

  it('reports an answer other than a 503 as a failure with no bytes', async () => {
    const { onAttempt, seen } = reports();
    const { server } = await running({ onAttempt });
    await vi.advanceTimersByTimeAsync(150);
    server.calls.at(-1).status(500);
    await flush();
    expect(seen()).toEqual([attemptOf({ endMs: T0 + 150, waitS: 0.15, cause: 'failure' })]);
  });

  it('reports a 503 with Retry-After as retry-after, and only the request, not its wait', async () => {
    const { onAttempt, seen } = reports();
    const { server } = await running({ onAttempt });
    await vi.advanceTimersByTimeAsync(250);
    server.calls.at(-1).status(503, '1');
    await flush();
    expect(seen()).toEqual([attemptOf({ endMs: T0 + 250, waitS: 0.25, cause: 'retry-after' })]);
    await vi.advanceTimersByTimeAsync(900); // the wait before the retry: no attempt
    expect(onAttempt).toHaveBeenCalledTimes(1);
  });

  it('reports a plain 503 as a pause, a Retry-After of 0 too, and none while paused', async () => {
    const { onAttempt, seen } = reports();
    const { server, front } = await running({ onAttempt });
    await vi.advanceTimersByTimeAsync(100);
    server.calls.at(-1).status(503);
    await flush();
    expect(front.isPaused()).toBe(true);
    expect(seen()).toEqual([attemptOf({ endMs: T0 + 100, waitS: 0.1, cause: 'pause' })]);
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 1);
    expect(onAttempt).toHaveBeenCalledTimes(1); // the pause itself is idle time, not an attempt

    const zero = reports();
    const other = await running({ onAttempt: zero.onAttempt });
    other.server.calls.at(-1).status(503, '0');
    await flush();
    expect(zero.seen().map((r) => r.cause)).toEqual(['pause']);
  });

  it.each([
    ['a move past it', (front) => front.movePast(0)],
    ['a start elsewhere', (front) => front.start({ seq: 9, rung: 'r480' })],
    ['a stop', (front) => front.stop()],
  ])('reports an attempt cut by %s as aborted, once, with what had come', async (_name, cut) => {
    const { onAttempt, seen } = reports();
    const { server, front } = await running({ onAttempt });
    await vi.advanceTimersByTimeAsync(400);
    server.calls.at(-1).respond().send(new Uint8Array(300));
    await vi.advanceTimersByTimeAsync(600);
    cut(front);
    await flush();
    await vi.advanceTimersByTimeAsync(20000);
    expect(seen().filter((r) => r.cause === 'aborted')).toEqual([
      attemptOf({ endMs: T0 + 1000, waitS: 0.4, transferS: 0.6, bytes: 300, cause: 'aborted' }),
    ]);
  });

  it('reports a fetch given up with abandon() and cut by the start that follows as abandoned, not aborted, with what had come', async () => {
    const { onAttempt, seen } = reports();
    const { server, front } = await running({ onAttempt });
    await vi.advanceTimersByTimeAsync(400);
    server.calls.at(-1).respond().send(new Uint8Array(300));
    await vi.advanceTimersByTimeAsync(600);

    front.abandon();
    front.start({ seq: 9, rung: 'r240' });
    await flush();

    expect(seen().map((r) => r.cause)).toEqual(['abandoned']);
    expect(seen()[0]).toEqual(
      attemptOf({ endMs: T0 + 1000, waitS: 0.4, transferS: 0.6, bytes: 300, cause: 'abandoned' }),
    );
    // Only that fetch: the next one, cut by another start, is an ordinary abort.
    await vi.advanceTimersByTimeAsync(100);
    front.start({ seq: 10, rung: 'r240' });
    await flush();
    expect(seen().map((r) => r.cause)).toEqual(['abandoned', 'aborted']);
  });

  it('abandon() leaves a boundary copy in flight an ordinary abort: the copy is not a fetch the gear judged', async () => {
    const onAttempt = vi.fn();
    const { server, front } = await running({ rung: 'r240', onAttempt });
    front.setRung('r360');
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1));
    expect(front.boundaryFetching()).toEqual({ seq: 0, rung: 'r360' });
    onAttempt.mockClear();

    front.abandon();
    front.start({ seq: 9, rung: 'r360' });
    await flush();

    expect(onAttempt.mock.calls.map(([report]) => report.cause)).toEqual(['aborted']);
  });

  it('abandon() with no segment fetch in flight changes nothing', async () => {
    const { onAttempt, seen } = reports();
    const { front } = await running({ onAttempt });
    front.stop();
    front.abandon();
    await flush();
    expect(seen().map((r) => r.cause)).toEqual(['aborted']);
  });

  it('reports an out-of-order fetch, and the attempt it cut, although only in-order ones are measured', async () => {
    const onFetched = vi.fn();
    const { onAttempt, seen } = reports();
    const { server, front } = await running({ onAttempt, onFetched });
    front.start({ seq: 7, rung: 'r360', outOfOrder: true });
    await flush();
    expect(server.calls.at(-1).url).toBe(segUrl('r360', 7));
    await complete(server.calls.at(-1), { size: 800, firstMs: 200, bodyMs: 300 });
    expect(seen().map((r) => r.cause)).toEqual(['aborted', 'completed']);
    expect(seen()[1]).toEqual(
      attemptOf({ endMs: T0 + 500, waitS: 0.2, transferS: 0.3, bytes: 800, cause: 'completed' }),
    );
    expect(onFetched).not.toHaveBeenCalled(); // out of turn: not in the window
  });

  it('reports a boundary copy, completed or given way', async () => {
    const { seen, onAttempt } = reports();
    const { server, front } = await running({ rung: 'r240', onAttempt });
    front.setRung('r360');
    await complete(server.calls.at(-1)); // 0 at 240p
    await complete(server.calls.at(-1)); // 1 at 360p: the copy of 0 is now in flight
    expect(server.calls.at(-1).url).toBe(segUrl('r360', 0));
    expect(seen().map((r) => r.cause)).toEqual(['completed', 'completed']);
    front.subscribe(2, {});
    front.fetchNow(); // the copy gives way to a request waiting on the next position
    await flush();
    expect(seen().map((r) => r.cause)).toEqual(['completed', 'completed', 'aborted']);
    await complete(server.calls.at(-1)); // 2
    await complete(server.calls.at(-1)); // the copy, again
    expect(seen().map((r) => r.cause)).toEqual([
      'completed',
      'completed',
      'aborted',
      'completed',
      'completed',
    ]);
  });

  it('reports no playlist fetch, answered or failed', async () => {
    const { onAttempt } = reports();
    const { server, front } = setup({ onAttempt });
    front.arm();
    await flush();
    server.calls[0].fail();
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    server.calls[1].status(503, '1');
    await flush();
    expect(onAttempt).not.toHaveBeenCalled();
    expect(front.inFlight()).toEqual([]);
  });

  it('stamps each attempt with the network generation it began on', async () => {
    let g = 3;
    const { onAttempt, seen } = reports();
    const { server } = await running({ onAttempt, generation: () => g });
    g = 4; // the link changed mid-attempt
    await complete(server.calls.at(-1));
    await complete(server.calls.at(-1));
    expect(seen().map((r) => r.generation)).toEqual([3, 4]);
  });
});

describe('the bank front: the in-flight reading (gearing G1b)', () => {
  it('gives the segment attempt under way: its start, first byte and bytes so far, with its generation', async () => {
    const { server, front } = await running({ generation: () => 2 });
    front.update({ filmAhead: 0, need: 0 }); // nothing more wanted once this one lands
    expect(front.inFlight()).toEqual([{ startMs: T0, firstMs: 0, bytes: 0, generation: 2 }]);
    await vi.advanceTimersByTimeAsync(400);
    const r = server.calls.at(-1).respond();
    r.send(new Uint8Array(300));
    await vi.advanceTimersByTimeAsync(100);
    r.send(new Uint8Array(200));
    await flush();
    expect(front.inFlight()).toEqual([
      { startMs: T0, firstMs: T0 + 400, bytes: 500, generation: 2 },
    ]);
    r.end();
    await flush();
    expect(front.inFlight()).toEqual([]);
  });

  it('gives nothing once an attempt is cut, answered with a status or timed out', async () => {
    const cut = await running();
    cut.front.stop();
    expect(cut.front.inFlight()).toEqual([]);
    const answered = await running();
    answered.server.calls.at(-1).status(503, '1');
    await flush();
    expect(answered.front.inFlight()).toEqual([]);
    const timedOut = await running();
    await vi.advanceTimersByTimeAsync(10000);
    expect(timedOut.front.inFlight()).toEqual([]);
  });

  it('reads an out-of-order fetch too', async () => {
    const t = await running({ rung: 'r240' });
    t.front.start({ seq: 7, rung: 'r360', outOfOrder: true });
    await flush();
    expect(t.front.inFlight()).toHaveLength(1);
    expect(t.front.inFlight()[0].startMs).toBe(T0);
  });
});

describe('the bank front: the link window is as it was (gearing G1b)', () => {
  // The same script with and without a listener: a retry-after, a failure, a pause, a cut and two completions.
  async function script(options) {
    const onFetched = vi.fn();
    const { server, front } = await running({ onFetched, ...options });
    await complete(server.calls.at(-1), { firstMs: 1000, bodyMs: 1000 });
    server.calls.at(-1).status(503, '1');
    await vi.advanceTimersByTimeAsync(1000);
    server.calls.at(-1).fail();
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    server.calls.at(-1).status(503);
    await flush();
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    front.start({ seq: 2, rung: 'r480' }); // cuts the attempt under way
    await flush();
    await complete(server.calls.at(-1), { firstMs: 500, bodyMs: 500 });
    return { window: front.window(), fetched: onFetched.mock.calls.map((c) => c[0]) };
  }

  it('keeps w, d and the entries exactly as they are with no listener, failed and cut attempts included', async () => {
    const withListener = await script({ onAttempt: vi.fn() });
    const without = await script({});
    expect(withListener).toEqual(without);
    expect(without.fetched).toHaveLength(2);
    expect(without.window.measuredS).toBe(8);
  });

  it('measures w and d as before, whatever is reported', async () => {
    const { window } = await script({ onAttempt: vi.fn() });
    expect(window.w).toBe(0.1875);
    expect(window.d).toBe(0.1875);
  });
});

describe('the bank front: what an old fetch and an old wait no longer cause', () => {
  it('tells a subscriber nothing of the error of a fetch that a start at its position cut', async () => {
    const { server, front } = await running();
    const onError = vi.fn();
    front.subscribe(0, { onError });
    front.start({ seq: 0, rung: 'r480' }); // the same position again: the subscriber stays
    await flush();
    expect(server.calls.at(-2).aborted).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });

  it('makes no second request when asked to go on during a retry wait', async () => {
    const { server, front } = await running();
    server.calls.at(-1).fail();
    await flush();
    front.update({ filmAhead: 0, need: 1000 });
    await flush();
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.calls).toHaveLength(5);
  });

  it('keeps a boundary subscriber that subscribes from inside its onDone, for a later cut', async () => {
    const t = await copyInFlight();
    const abort = vi.fn();
    t.front.subscribeBoundary(0, {
      onDone: () => t.front.subscribeBoundary(0, { onAbort: abort }),
    });
    await complete(t.server.calls.at(-1));
    t.front.stop();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('does not carry a fetch now on when an onAbort moved the front and subscribed again at the old position', async () => {
    const { server, front } = await running({ need: 0 });
    front.subscribe(0, {});
    front.subscribe(5, {
      onAbort: () => {
        front.movePast(0);
        front.subscribe(0, {});
      },
    });
    front.fetchNow();
    await flush();
    expect(server.calls).toHaveLength(4);
    front.start({ seq: 0, rung: 'r480' });
    await flush();
    expect(server.calls).toHaveLength(4);
  });
});
