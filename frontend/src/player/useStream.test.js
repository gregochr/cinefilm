import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import { createHealth } from './health.js';
import { AUTO, ORIGINAL } from './ladder.js';
import { measureThroughput } from './probe.js';
import { startStream } from './streamSource.js';
import { REMEMBER_MS, recallSpeed, rememberSpeed, resetThroughputState } from './throughput.js';
import { MAX_RECOVERIES, RECOVERY_WINDOW_MS, useStream } from './useStream.js';

// The collaborators that would reach hls.js and the network probe are replaced; the sessions API runs for real
// against a stubbed `fetch`, as in the screen tests.
vi.mock('./streamSource.js', () => ({ startStream: vi.fn() }));
vi.mock('./probe.js', () => ({ measureThroughput: vi.fn() }));

const SESSION = fixtures.session;
const NO_COPY = {
  ...SESSION,
  renditions: SESSION.renditions.map((r) => ({ ...r, copy: false })),
};
const STREAM_URL = '/api/editions/11/stream';

const makeHealth = () => ({
  rung: vi.fn(),
  fetching: vi.fn(),
  throughput: vi.fn(),
  reconnecting: vi.fn(),
  recovered: vi.fn(),
  engine: vi.fn(),
  fellBack: vi.fn(),
  networkError: vi.fn(),
  rebank: vi.fn(),
  marksForgotten: vi.fn(),
  heldUpgradeStarted: vi.fn(),
  heldUpgraded: vi.fn(),
  shortBufferPlayed: vi.fn(),
  releaseAhead: vi.fn(),
  depthReducedByHls: vi.fn(),
  lookaheadHeld: vi.fn(),
  bankRungChanged: vi.fn(),
  bankBypassed: vi.fn(),
  gear: vi.fn(),
  curve: vi.fn(),
  end: vi.fn(),
});

let engine;

beforeEach(() => {
  engine = { destroy: vi.fn(), kind: 'hlsjs' };
  startStream.mockReset().mockResolvedValue(engine);
  measureThroughput.mockReset().mockResolvedValue(null);
  sessionStorage.clear();
  resetThroughputState();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Stubs fetch for the session routes and records what the hook posted and deleted. */
function serve({ create, remove } = {}) {
  const calls = { posted: [], deleted: [] };
  installFetch((method, url, init = {}) => {
    if (method === 'POST' && url === '/api/editions/11/sessions') {
      calls.posted.push(JSON.parse(init.body));
      return create ? create(calls.posted.length) : respond(SESSION, 201);
    }
    if (method === 'DELETE' && url.startsWith('/api/sessions/')) {
      calls.deleted.push({ id: url.split('/').pop(), keepalive: init.keepalive === true });
      return remove ? remove() : respond(null, 204);
    }
    return null;
  });
  return calls;
}

function mount(overrides = {}) {
  const video = document.createElement('video');
  const health = makeHealth();
  const onToast = vi.fn();
  const onStepDown = vi.fn();
  const props = {
    videoRef: { current: video },
    edition: { id: 11, parts: 1, qualities: [], file: { height: 1080 } },
    quality: '720p',
    audioStreamId: null,
    getPositionMs: () => 0,
    initialSeekMs: 0,
    onToast,
    onStepDown,
    health,
    ...overrides,
  };
  const hook = renderHook((p) => useStream(p), { initialProps: props });
  return { ...hook, video, health, onToast, onStepDown, props };
}

const hlsReady = (hook) => vi.waitFor(() => expect(hook.result.current.mode).toBe('hls'));
const engineStarted = () => vi.waitFor(() => expect(startStream).toHaveBeenCalled());
const handlersOf = (n = 0) => startStream.mock.calls[n][0].handlers;

describe('creating the session and attaching the stream', () => {
  it('asks for a session at the chosen quality and start, and attaches the engine to it', async () => {
    const calls = serve();
    const hook = mount({ initialSeekMs: 90000 });

    await hlsReady(hook);
    await vi.waitFor(() => expect(hook.health.engine).toHaveBeenCalledWith('hlsjs'));

    expect(calls.posted).toEqual([{ quality: '720p', startMs: 90000 }]);
    expect(hook.result.current.rung).toBe('original');
    expect(hook.result.current.renditions).toEqual(SESSION.renditions);
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(startStream.mock.calls[0][0]).toMatchObject({
      video: hook.video,
      session: SESSION,
      auto: false,
      startSeconds: 90,
    });
    expect(hook.health.rung).toHaveBeenCalledWith('original', 1080);
  });

  it('sends the chosen audio track and the viewing id', async () => {
    const calls = serve();
    const hook = mount({ audioStreamId: 3, health: { ...makeHealth(), id: 'viewing-1' } });

    await hlsReady(hook);

    expect(calls.posted[0]).toEqual({
      quality: '720p',
      startMs: 0,
      playbackId: 'viewing-1',
      audioStreamId: 3,
    });
  });

  it('leaves the audio track and viewing id out when there are none', async () => {
    const calls = serve();
    const hook = mount({ audioStreamId: undefined });

    await hlsReady(hook);

    expect(calls.posted[0]).toEqual({ quality: '720p', startMs: 0 });
  });

  it('measures the link first on Auto and starts on the rung the measurement allows', async () => {
    measureThroughput.mockResolvedValue(4000);
    const calls = serve();
    const hook = mount({ quality: AUTO });

    await hlsReady(hook);

    expect(measureThroughput).toHaveBeenCalledTimes(1);
    expect(calls.posted[0]).toEqual({ quality: AUTO, startMs: 0, probeKbps: 4000 });
    expect(startStream.mock.calls[0][0].auto).toBe(true);
    expect(hook.result.current.kbps).toBe(4000);
  });

  it('starts Auto on the lowest rung when the probe measured nothing', async () => {
    const calls = serve();
    const hook = mount({ quality: AUTO });

    await hlsReady(hook);

    expect(calls.posted[0].probeKbps).toBe(0);
  });

  it('does not probe a film split across files, and starts it on the lowest rung', async () => {
    const calls = serve();
    const hook = mount({
      quality: AUTO,
      edition: { id: 11, parts: 2, qualities: [], file: { height: 1080 } },
    });

    await hlsReady(hook);

    expect(measureThroughput).not.toHaveBeenCalled();
    expect(calls.posted[0].probeKbps).toBe(0);
  });

  it('a new quality drops the old session and asks for a new one', async () => {
    const calls = serve();
    const hook = mount();
    await hlsReady(hook);
    await vi.waitFor(() => expect(hook.health.engine).toHaveBeenCalledTimes(1));

    hook.rerender({ ...hook.props, quality: '480p' });

    await vi.waitFor(() => expect(calls.posted).toHaveLength(2));
    expect(calls.posted[1].quality).toBe('480p');
    expect(engine.destroy).toHaveBeenCalledTimes(1);
    expect(calls.deleted).toEqual([{ id: SESSION.sessionId, keepalive: true }]);
  });
});

describe('dropping the session', () => {
  it('removes it, with keepalive, and destroys the engine when the hook unmounts', async () => {
    const calls = serve();
    const hook = mount();
    await hlsReady(hook);
    await vi.waitFor(() => expect(hook.health.engine).toHaveBeenCalled());

    hook.unmount();

    await vi.waitFor(() =>
      expect(calls.deleted).toEqual([{ id: SESSION.sessionId, keepalive: true }]),
    );
    expect(engine.destroy).toHaveBeenCalledTimes(1);
  });

  it('removes it and direct-plays when no engine can play it', async () => {
    startStream.mockResolvedValue(null);
    const calls = serve();
    const hook = mount();

    await vi.waitFor(() => expect(hook.result.current.mode).toBe('direct'));

    expect(calls.deleted).toEqual([{ id: SESSION.sessionId, keepalive: false }]);
    expect(hook.video.src).toContain(STREAM_URL);
    expect(hook.health.fellBack).toHaveBeenCalledTimes(1);
    expect(hook.health.engine).toHaveBeenCalledWith('direct');
  });

  it('swallows a failed remove, on forget and on unmount, with no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      startStream.mockResolvedValueOnce(null);
      const calls = serve({
        remove: () => {
          throw new TypeError('Failed to fetch');
        },
      });
      const first = mount();
      await vi.waitFor(() => expect(first.result.current.mode).toBe('direct'));
      await vi.waitFor(() => expect(calls.deleted).toHaveLength(1));

      const second = mount();
      await hlsReady(second);
      await vi.waitFor(() => expect(second.health.engine).toHaveBeenCalledWith('hlsjs'));
      second.unmount();
      await vi.waitFor(() => expect(calls.deleted).toHaveLength(2));
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
      expect(first.result.current.mode).toBe('direct');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('drops a session that arrives after the hook moved on, and attaches nothing', async () => {
    let release;
    const arrives = new Promise((resolve) => {
      release = resolve;
    });
    const calls = serve({ create: () => arrives });
    const hook = mount();
    await vi.waitFor(() => expect(calls.posted).toHaveLength(1));

    hook.unmount();
    await act(async () => {
      release(respond(SESSION, 201));
      await arrives;
    });

    await vi.waitFor(() =>
      expect(calls.deleted).toEqual([{ id: SESSION.sessionId, keepalive: false }]),
    );
    expect(startStream).not.toHaveBeenCalled();
  });

  it('destroys an engine that finished loading after the hook moved on', async () => {
    let release;
    startStream.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const calls = serve();
    const hook = mount();
    await engineStarted();

    hook.unmount();
    await act(async () => release(engine));

    expect(engine.destroy).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(calls.deleted).toHaveLength(1));
  });

  it('tells the server when the tab is closed, and only while a session exists', async () => {
    let release;
    const arrives = new Promise((resolve) => {
      release = resolve;
    });
    const calls = serve({ create: () => arrives });
    const hook = mount();
    await vi.waitFor(() => expect(calls.posted).toHaveLength(1));

    window.dispatchEvent(new Event('pagehide'));
    expect(calls.deleted).toEqual([]);

    await act(async () => {
      release(respond(SESSION, 201));
      await arrives;
    });
    await hlsReady(hook);
    window.dispatchEvent(new Event('pagehide'));

    await vi.waitFor(() =>
      expect(calls.deleted).toEqual([{ id: SESSION.sessionId, keepalive: true }]),
    );
  });
});

describe('the Original quality', () => {
  it('drops the session and plays the file when the server has no copy rung', async () => {
    const calls = serve({ create: () => respond(NO_COPY, 201) });
    const hook = mount({ quality: ORIGINAL });

    await vi.waitFor(() => expect(hook.result.current.mode).toBe('direct'));

    expect(calls.deleted).toEqual([{ id: SESSION.sessionId, keepalive: false }]);
    expect(startStream).not.toHaveBeenCalled();
    expect(hook.video.src).toContain(STREAM_URL);
    expect(hook.health.fellBack).not.toHaveBeenCalled();
    expect(hook.health.rung).toHaveBeenCalledWith(ORIGINAL, 1080);
  });

  it('streams the copy rung when the server has one', async () => {
    const calls = serve();
    const hook = mount({ quality: ORIGINAL });

    await hlsReady(hook);

    expect(calls.deleted).toEqual([]);
    expect(startStream).toHaveBeenCalledTimes(1);
  });

  it('plays the file at once, without a session, while the worker is offline', async () => {
    const calls = serve();
    const hook = mount({
      quality: ORIGINAL,
      edition: {
        id: 11,
        parts: 1,
        qualities: [{ id: AUTO, available: false }],
        file: { height: 1080 },
      },
      getPositionMs: () => 61234.6,
    });

    await vi.waitFor(() => expect(hook.result.current.mode).toBe('direct'));

    expect(calls.posted).toEqual([]);
    expect(hook.video.src).toContain(STREAM_URL);
    expect(hook.result.current.pendingSeekRef.current).toBe(61235);
  });
});

describe('a session that cannot be had', () => {
  it('falls back to direct play when the server refuses, with nothing to remove', async () => {
    const calls = serve({ create: () => respond({ error: 'No encoder' }, 400) });
    const hook = mount();

    await vi.waitFor(() => expect(hook.result.current.mode).toBe('direct'));

    expect(hook.health.fellBack).toHaveBeenCalledTimes(1);
    expect(calls.deleted).toEqual([]);
  });

  it('reports a split film as unavailable, not direct-played', async () => {
    serve({ create: () => respond({ error: 'No encoder' }, 400) });
    const hook = mount({ edition: { id: 11, parts: 2, qualities: [], file: null } });

    await vi.waitFor(() => expect(hook.result.current.mode).toBe('unavailable'));

    expect(hook.video.getAttribute('src')).toBeNull();
    expect(hook.health.fellBack).not.toHaveBeenCalled();
  });

  it('stops at the position it was at when Admin stopped the playback, and plays again from a chosen one', async () => {
    const calls = serve({
      create: (n) => (n === 1 ? respond({ error: 'Stopped' }, 410) : respond(SESSION, 201)),
    });
    let positionMs = 5000.4;
    const hook = mount({ getPositionMs: () => positionMs });

    await vi.waitFor(() => expect(hook.result.current.mode).toBe('stopped'));

    expect(hook.result.current.stoppedAtRef.current).toBe(5000);
    expect(hook.health.end).toHaveBeenCalledTimes(1);
    expect(startStream).not.toHaveBeenCalled();
    expect(hook.video.getAttribute('src')).toBeNull();

    positionMs = 0; // The element was reset when the stop took the source away.
    await act(async () => hook.result.current.resume(30000));

    expect(hook.result.current.stoppedAtRef.current).toBeNull();
    await hlsReady(hook);
    expect(calls.posted[1].startMs).toBe(30000);
    expect(hook.result.current.pendingSeekRef.current).toBe(30000);
  });
});

describe('what the running engine reports', () => {
  async function running(overrides) {
    const calls = serve();
    const hook = mount(overrides);
    await hlsReady(hook);
    await engineStarted();
    await vi.waitFor(() => expect(hook.health.engine).toHaveBeenCalledWith('hlsjs'));
    return { calls, hook };
  }

  it('shows a level change and, on Auto, hands over a step down and says a step up', async () => {
    const { hook } = await running({ quality: AUTO });

    act(() => handlersOf().onLevel('720p', { initial: false }));
    expect(hook.result.current.rung).toBe('720p');
    expect(hook.result.current.rungQuality).toBe(AUTO);
    expect(hook.onStepDown.mock.calls).toEqual([[{ from: 'original', to: '720p' }]]);
    expect(hook.onToast).not.toHaveBeenCalled();
    expect(hook.health.rung).toHaveBeenLastCalledWith('720p', 720);

    act(() => handlersOf().onLevel('original', { initial: false }));
    expect(hook.onToast.mock.calls).toEqual([['Back to Original']]);
    expect(hook.onStepDown).toHaveBeenCalledTimes(1);
  });

  it('keeps quiet about the first level on Auto', async () => {
    const { hook } = await running({ quality: AUTO });

    act(() => handlersOf().onLevel('720p', { initial: true }));

    expect(hook.result.current.rung).toBe('720p');
    expect(hook.onToast).not.toHaveBeenCalled();
    expect(hook.onStepDown).not.toHaveBeenCalled();
  });

  it('keeps quiet about any level change on a fixed quality', async () => {
    const { hook } = await running({ quality: '720p' });

    act(() => handlersOf().onLevel('480p', { initial: false }));

    expect(hook.result.current.rung).toBe('480p');
    expect(hook.onStepDown).not.toHaveBeenCalled();
    expect(hook.onToast).not.toHaveBeenCalled();
  });

  it('passes on what is being fetched and the network errors', async () => {
    const { hook } = await running();
    const error = new Error('offline');

    handlersOf().onFetching('720p');
    handlersOf().onNetworkError(error);

    expect(hook.health.fetching).toHaveBeenCalledWith('720p');
    expect(hook.health.networkError).toHaveBeenCalledWith(error);
  });

  it('passes on what the re-bank and the stuck-rung rule did', async () => {
    const { hook } = await running();

    handlersOf().onRebank('started');
    handlersOf().onMarksForgotten(2);

    expect(hook.health.rebank).toHaveBeenCalledWith('started');
    expect(hook.health.marksForgotten).toHaveBeenCalledWith(2);
  });

  it('passes on the held-film upgrades the engine made', async () => {
    const { hook } = await running();

    handlersOf().onHeldUpgradeStarted();
    handlersOf().onHeldUpgraded(4000);

    expect(hook.health.heldUpgradeStarted).toHaveBeenCalledTimes(1);
    expect(hook.health.heldUpgraded).toHaveBeenCalledWith(4000);
  });

  it('passes on the short buffer’s figures the engine made', async () => {
    const { hook } = await running();

    handlersOf().onShortBufferPlayed(3000);
    handlersOf().onReleaseAhead(195);
    handlersOf().onDepthReducedByHls();

    expect(hook.health.shortBufferPlayed).toHaveBeenCalledWith(3000);
    expect(hook.health.releaseAhead).toHaveBeenCalledWith(195);
    expect(hook.health.depthReducedByHls).toHaveBeenCalledTimes(1);
  });

  it('passes on what the look-ahead and the bank did', async () => {
    const { hook } = await running();
    const stretch = { needS: 600, aheadS: 35, rung: '480p' };

    const describe = () => stretch;
    handlersOf().onLookaheadHeld(true, describe);
    handlersOf().onBankRungChange();
    handlersOf().onBankBypass();

    expect(hook.health.lookaheadHeld).toHaveBeenCalledWith(true, describe);
    expect(hook.health.bankRungChanged).toHaveBeenCalledTimes(1);
    expect(hook.health.bankBypassed).toHaveBeenCalledTimes(1);
  });

  it('passes on the gear’s record figures', async () => {
    const { hook } = await running();
    const figures = { safetyDrops: 1, forcedSafety: 0, rateKbps: 900 };

    handlersOf().onGear(figures);

    expect(hook.health.gear).toHaveBeenCalledWith(figures);
  });

  it('records each curve step’s ceiling rung, as the engine names it, and its bank state', async () => {
    const { hook } = await running();
    const step = { atMs: 5000, rung: 1, bankState: 'on', stretches: [] };

    handlersOf().onCurve({ ...step, ceiling: 2, ceilingId: '480p' });
    handlersOf().onCurve({ ...step, ceiling: null, ceilingId: null, bankState: 'armed' });
    handlersOf().onCurve(step); // a step without it

    expect(hook.health.curve.mock.calls).toEqual([
      ['480p', 'on'],
      [null, 'armed'],
      [null, 'on'],
    ]);
  });

  it('hands each curve step to the page’s binding only when it has one', async () => {
    await running();
    const step = { atMs: 5000, rung: 1, bankState: 'off', stretches: [] };
    expect(() => handlersOf().onCurve(step)).not.toThrow(); // no binding: nothing happens
    const binding = vi.fn();
    globalThis.__cinefilmCurve = binding;
    try {
      handlersOf().onCurve(step);
    } finally {
      delete globalThis.__cinefilmCurve;
    }
    expect(binding).toHaveBeenCalledExactlyOnceWith(JSON.stringify(step));
  });

  it('hands each hold event to the page’s hold binding, on the chart’s clock, and only when it has one', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const hold = vi.fn();
    try {
      await running();
      const event = { at: 700, tier: '480p', armed: true, engaged: false, rebank: null };
      expect(() => handlersOf().onHold(event)).not.toThrow(); // no binding: nothing happens
      globalThis.__cinefilmHold = hold;
      handlersOf().onHold(event);
    } finally {
      delete globalThis.__cinefilmHold;
      now.mockRestore();
    }
    expect(hold).toHaveBeenCalledOnce();
    expect(JSON.parse(hold.mock.calls[0][0])).toEqual({
      at: 700,
      tier: '480p',
      armed: true,
      engaged: false,
      rebank: null,
    });
  });

  it('keeps the hold trace on the first engine’s clock across a rebuilt engine: the offset is added to each event', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const hold = vi.fn();
    globalThis.__cinefilmHold = hold;
    try {
      const { hook } = await running();
      handlersOf(0).onHold({ at: 700, tier: '480p' });
      now.mockReturnValue(61_000); // the session expired a minute later: a new engine, counting from its own start
      act(() => handlersOf(0).onSessionLost());
      await vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
      expect(hook.health.recovered).toHaveBeenCalledTimes(1);
      handlersOf(1).onHold({ at: 0, tier: '480p' });
      handlersOf(1).onHold({ at: 1200, tier: '360p' });
    } finally {
      delete globalThis.__cinefilmHold;
      now.mockRestore();
    }
    expect(hold.mock.calls.map(([text]) => JSON.parse(text).at)).toEqual([700, 60_000, 61_200]);
  });

  it('keeps the chart’s time rising across a rebuilt engine: its steps carry on from the first engine’s origin', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const binding = vi.fn();
    globalThis.__cinefilmCurve = binding;
    try {
      const { hook } = await running();
      handlersOf(0).onCurve({ atMs: 5000 });
      now.mockReturnValue(61_000); // the session expired a minute later: a new engine, counting from its own start
      act(() => handlersOf(0).onSessionLost());
      await vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
      expect(hook.health.recovered).toHaveBeenCalledTimes(1);
      handlersOf(1).onCurve({ atMs: 0 });
      handlersOf(1).onCurve({ atMs: 5000 });
    } finally {
      delete globalThis.__cinefilmCurve;
      now.mockRestore();
    }
    expect(binding.mock.calls.map(([text]) => JSON.parse(text).atMs)).toEqual([
      5000, 60_000, 65_000,
    ]);
  });

  it('keeps the throughput it is told of, and forgets it when the network changes', async () => {
    const { hook } = await running();

    act(() => handlersOf().onThroughput(3000));
    expect(hook.result.current.kbps).toBe(3000);
    expect(hook.health.throughput).toHaveBeenCalledWith(3000);

    act(() => window.dispatchEvent(new Event('offline')));
    expect(hook.result.current.kbps).toBeNull();

    act(() => handlersOf().onThroughput(2500));
    expect(hook.result.current.kbps).toBe(2500);
    act(() => window.dispatchEvent(new Event('online')));
    expect(hook.result.current.kbps).toBeNull();
  });

  it('shows and clears the reconnecting notice, once per change', async () => {
    const { hook } = await running();
    hook.health.reconnecting.mockClear();

    act(() => handlersOf().onReconnecting(true));
    act(() => handlersOf().onReconnecting(true));
    expect(hook.result.current.reconnecting).toBe(true);
    expect(hook.health.reconnecting).toHaveBeenCalledTimes(1);

    act(() => handlersOf().onReconnecting(false));
    expect(hook.result.current.reconnecting).toBe(false);
    expect(hook.health.reconnecting).toHaveBeenLastCalledWith(false);
  });

  it('seeks to the reload position and keeps a paused film paused afterwards', async () => {
    const { hook } = await running();

    handlersOf().onReload(45000);

    expect(hook.result.current.pendingSeekRef.current).toBe(45000);
    expect(hook.result.current.takePlayAfterLoad()).toBe(false);
    expect(hook.result.current.takePlayAfterLoad()).toBe(true);
  });

  it('leaves the pending seek alone when the reload has no position', async () => {
    const { hook } = await running();
    hook.result.current.pendingSeekRef.current = 7000;

    handlersOf().onReload(0);

    expect(hook.result.current.pendingSeekRef.current).toBe(7000);
  });

  it('recovers an expired session at the current position, up to the limit, then gives up', async () => {
    const { calls, hook } = await running({ getPositionMs: () => 12000 });

    for (let n = 1; n <= MAX_RECOVERIES; n += 1) {
      act(() => handlersOf(n - 1).onSessionLost());
      await vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(n + 1));
      expect(hook.health.recovered).toHaveBeenCalledTimes(n);
    }
    expect(calls.posted).toHaveLength(MAX_RECOVERIES + 1);
    expect(calls.posted[1].startMs).toBe(12000);
    expect(hook.result.current.mode).toBe('hls');

    act(() => handlersOf(MAX_RECOVERIES).onSessionLost());

    await vi.waitFor(() => expect(hook.result.current.mode).toBe('direct'));
    expect(hook.health.recovered).toHaveBeenCalledTimes(MAX_RECOVERIES);
    expect(hook.health.fellBack).toHaveBeenCalledTimes(1);
    expect(calls.posted).toHaveLength(MAX_RECOVERIES + 1);
  });

  it('records one stretch, not two, when the engine is rebuilt inside it and handed the same input', async () => {
    const counter = createHealth({ now: () => 0, openedAt: 0, editionId: 11 });
    const { hook } = await running();
    hook.health.lookaheadHeld.mockImplementation(counter.lookaheadHeld);
    const describe = () => ({ needS: 600, aheadS: 35, rung: '480p' });

    handlersOf(0).onLookaheadHeld(false, describe);
    handlersOf(0).onLookaheadHeld(true, describe);
    act(() => handlersOf(0).onSessionLost());
    await vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
    handlersOf(1).onLookaheadHeld(true, describe); // the new engine, the same stretch

    expect(hook.result.current.mode).toBe('hls');
    expect(counter.snapshot().report.lookaheadStretches).toEqual([
      { needS: 600, aheadS: 35, rung: '480p' },
    ]);
  });

  it('gives up on HLS for the film on a fatal error: engine destroyed, session removed, file played', async () => {
    const { calls, hook } = await running();

    act(() => handlersOf().onFatal());

    expect(hook.result.current.mode).toBe('direct');
    expect(engine.destroy).toHaveBeenCalledTimes(1);
    expect(hook.video.src).toContain(STREAM_URL);
    await vi.waitFor(() =>
      expect(calls.deleted).toEqual([{ id: SESSION.sessionId, keepalive: false }]),
    );
  });

  it('stops without sending anything when the engine hears that Admin stopped the playback', async () => {
    const { calls, hook } = await running({ getPositionMs: () => 8000 });

    act(() => handlersOf().onStopped());

    expect(hook.result.current.mode).toBe('stopped');
    expect(hook.result.current.stoppedAtRef.current).toBe(8000);
    expect(engine.destroy).toHaveBeenCalledTimes(1);
    expect(hook.health.end).toHaveBeenCalledTimes(1);
    hook.unmount();
    expect(calls.deleted).toEqual([]);
  });

  it('restart asks for a new session', async () => {
    const { calls, hook } = await running();

    act(() => hook.result.current.restart());

    await vi.waitFor(() => expect(calls.posted).toHaveLength(2));
  });
});

describe('the first render and the start position', () => {
  it('shows nothing yet on its first render: loading, no rung or renditions, not reconnecting, no speed', async () => {
    const calls = serve();
    const seen = [];
    const videoRef = { current: document.createElement('video') };
    const edition = { id: 11, parts: 1, qualities: [], file: { height: 1080 } };
    const health = makeHealth();
    const hook = renderHook(() => {
      const r = useStream({
        videoRef,
        edition,
        quality: '720p',
        audioStreamId: null,
        getPositionMs: () => 0,
        initialSeekMs: 0,
        onToast: vi.fn(),
        health,
      });
      seen.push({
        mode: r.mode,
        rung: r.rung,
        renditions: r.renditions,
        reconnecting: r.reconnecting,
        kbps: r.kbps,
      });
      return r;
    }, {});
    expect(seen[0]).toEqual({
      mode: 'loading',
      rung: null,
      renditions: [],
      reconnecting: false,
      kbps: null,
    });
    await vi.waitFor(() => expect(hook.result.current.mode).toBe('hls'));
    await vi.waitFor(() => expect(health.engine).toHaveBeenCalledWith('hlsjs'));
    expect(calls.posted).toHaveLength(1);
  });

  it('has no seek pending for a start at the beginning', async () => {
    serve();
    const hook = mount({ initialSeekMs: 0 });
    await hlsReady(hook);
    expect(hook.result.current.pendingSeekRef.current).toBeNull();
  });

  it('starts at the given position, not at wherever the element reads on the first start', async () => {
    const calls = serve();
    const hook = mount({ initialSeekMs: 90000, getPositionMs: () => 5000 });
    await hlsReady(hook);
    expect(calls.posted[0].startMs).toBe(90000);
  });

  it('keeps the pending seek when it falls back to the file with the element at 0', async () => {
    serve();
    const hook = mount({
      quality: ORIGINAL,
      edition: {
        id: 11,
        parts: 1,
        qualities: [{ id: AUTO, available: false }],
        file: { height: 1080 },
      },
      getPositionMs: () => 0,
      initialSeekMs: 30000,
    });
    await vi.waitFor(() => expect(hook.result.current.mode).toBe('direct'));
    expect(hook.result.current.pendingSeekRef.current).toBe(30000);
  });

  it('says no height for the file of a film with none when it falls back to direct play', async () => {
    serve({ create: () => respond({ error: 'No encoder' }, 400) });
    const hook = mount({ edition: { id: 11, parts: 1, qualities: [], file: null } });
    await vi.waitFor(() => expect(hook.result.current.mode).toBe('direct'));
    expect(hook.health.rung).toHaveBeenCalledWith(ORIGINAL, null);
  });

  it('streams a quality other than Original even when the worker is offline or the server has no copy rung', async () => {
    const offline = serve();
    const first = mount({
      edition: {
        id: 11,
        parts: 1,
        qualities: [{ id: AUTO, available: false }],
        file: { height: 1080 },
      },
    });
    await hlsReady(first);
    expect(offline.posted).toHaveLength(1);
    first.unmount();
    startStream.mockClear();

    serve({ create: () => respond(NO_COPY, 201) });
    const second = mount();
    await hlsReady(second);
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(second.video.getAttribute('src')).toBeNull();
  });

  it('does not fall back to the file for a refusal that reaches it after it moved on', async () => {
    let release;
    const refused = new Promise((resolve) => {
      release = resolve;
    });
    const calls = serve({ create: () => refused });
    const hook = mount();
    await vi.waitFor(() => expect(calls.posted).toHaveLength(1));
    hook.unmount();
    await act(async () => {
      release(respond({ error: 'No encoder' }, 400));
      await refused;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(hook.health.fellBack).not.toHaveBeenCalled();
    expect(hook.video.getAttribute('src')).toBeNull();
  });

  it('says no height for a level that is not one of the session’s renditions', async () => {
    const { hook } = await runningStream();
    act(() => handlersOf().onLevel('mystery', { initial: true }));
    expect(hook.health.rung).toHaveBeenLastCalledWith('mystery', null);
  });
});

async function runningStream(overrides) {
  const calls = serve();
  const hook = mount(overrides);
  await hlsReady(hook);
  await engineStarted();
  await vi.waitFor(() => expect(hook.health.engine).toHaveBeenCalledWith('hlsjs'));
  return { calls, hook };
}

describe('the reconnecting notice ends with the run it belongs to', () => {
  it('clears when a new session is asked for', async () => {
    const { hook } = await runningStream();
    act(() => handlersOf().onReconnecting(true));
    expect(hook.result.current.reconnecting).toBe(true);
    act(() => hook.result.current.restart());
    await vi.waitFor(() => expect(hook.result.current.reconnecting).toBe(false));
    expect(hook.health.reconnecting).toHaveBeenLastCalledWith(false);
  });

  it('clears when the film falls back to the file', async () => {
    const { hook } = await runningStream();
    act(() => handlersOf().onReconnecting(true));
    act(() => handlersOf().onFatal());
    expect(hook.result.current.mode).toBe('direct');
    expect(hook.result.current.reconnecting).toBe(false);
    expect(hook.health.reconnecting).toHaveBeenLastCalledWith(false);
  });

  it('clears when a split film becomes unavailable', async () => {
    const { hook } = await runningStream({
      edition: { id: 11, parts: 2, qualities: [], file: null },
    });
    act(() => handlersOf().onReconnecting(true));
    act(() => handlersOf().onFatal());
    expect(hook.result.current.mode).toBe('unavailable');
    expect(hook.result.current.rung).toBeNull();
    expect(hook.result.current.renditions).toEqual([]);
    expect(hook.result.current.reconnecting).toBe(false);
    expect(hook.health.reconnecting).toHaveBeenLastCalledWith(false);
  });

  it('clears when Admin stops the playback', async () => {
    const { hook } = await runningStream();
    act(() => handlersOf().onReconnecting(true));
    act(() => handlersOf().onStopped());
    expect(hook.result.current.mode).toBe('stopped');
    expect(hook.result.current.rung).toBeNull();
    expect(hook.result.current.renditions).toEqual([]);
    expect(hook.result.current.reconnecting).toBe(false);
    expect(hook.health.reconnecting).toHaveBeenLastCalledWith(false);
  });
});

describe('what the stop and the fatal error do around the engine', () => {
  it('empties the element when it stops, so nothing plays on behind the card', async () => {
    const { hook } = await runningStream();
    const load = vi.spyOn(hook.video, 'load').mockImplementation(() => {});
    act(() => handlersOf().onStopped());
    expect(load).toHaveBeenCalledTimes(1);
    expect(hook.video.getAttribute('src')).toBeNull();
  });

  it('keeps the play state it first saw when the source is swapped twice', async () => {
    const { hook } = await runningStream();
    let paused = true;
    Object.defineProperty(hook.video, 'paused', { get: () => paused, configurable: true });
    handlersOf().onReload(45000); // paused: stays paused
    paused = false; // the element plays again, then its source is swapped out again
    hook.rerender({ ...hook.props, quality: '480p' });
    expect(hook.result.current.takePlayAfterLoad()).toBe(false);
  });
});

describe('recoveries inside the window and new sessions started together', () => {
  it('does not count a recovery that is a whole window old', async () => {
    let at = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => at);
    try {
      const { hook } = await runningStream();
      for (let n = 1; n <= MAX_RECOVERIES; n += 1) {
        act(() => handlersOf(n - 1).onSessionLost());
        await vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(n + 1));
      }
      at += RECOVERY_WINDOW_MS;
      act(() => handlersOf(MAX_RECOVERIES).onSessionLost());
      await vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(MAX_RECOVERIES + 2));
      expect(hook.result.current.mode).toBe('hls');
      expect(hook.health.recovered).toHaveBeenCalledTimes(MAX_RECOVERIES + 1);
    } finally {
      clock.mockRestore();
    }
  });

  it('asks for a session each time restart is called, not only the first', async () => {
    const { calls, hook } = await runningStream();
    act(() => hook.result.current.restart());
    await vi.waitFor(() => expect(calls.posted).toHaveLength(2));
    act(() => hook.result.current.restart());
    await vi.waitFor(() => expect(calls.posted).toHaveLength(3));
  });

  it('asks for a new session when an expired session and a restart come together', async () => {
    const { calls, hook } = await runningStream();
    act(() => {
      handlersOf().onSessionLost();
      hook.result.current.restart();
    });
    await vi.waitFor(() => expect(calls.posted).toHaveLength(2));
  });

  it('asks for a new session when play-again and a restart come together', async () => {
    const { calls, hook } = await runningStream();
    act(() => {
      hook.result.current.resume(0);
      hook.result.current.restart();
    });
    await vi.waitFor(() => expect(calls.posted).toHaveLength(2));
  });

  it('plays again from the start as a fresh play, loading, with no seek pending', async () => {
    serve({
      create: (n) => (n === 1 ? respond({ error: 'Stopped' }, 410) : new Promise(() => {})),
    });
    const hook = mount();
    await vi.waitFor(() => expect(hook.result.current.mode).toBe('stopped'));
    await act(async () => hook.result.current.resume(0));
    expect(hook.result.current.pendingSeekRef.current).toBeNull();
    expect(hook.result.current.mode).toBe('loading');
    expect(hook.result.current.rung).toBeNull();
    expect(hook.result.current.renditions).toEqual([]);
    expect(hook.result.current.takePlayAfterLoad()).toBe(true);
  });
});

describe('a new run keeps or drops what the last one showed', () => {
  it('keeps the streaming state while a new session is asked for', async () => {
    serve({
      create: (n) => (n === 1 ? respond(SESSION, 201) : new Promise(() => {})),
    });
    const hook = mount();
    await hlsReady(hook);
    act(() => hook.result.current.restart());
    await vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
    expect(hook.result.current.mode).toBe('hls');
    expect(hook.result.current.rung).toBe('original');
  });

  it('goes back to loading from unavailable when a new session is asked for', async () => {
    serve({
      create: (n) => (n === 1 ? respond({ error: 'No encoder' }, 400) : new Promise(() => {})),
    });
    const hook = mount({ edition: { id: 11, parts: 2, qualities: [], file: null } });
    await vi.waitFor(() => expect(hook.result.current.mode).toBe('unavailable'));
    act(() => hook.result.current.restart());
    await vi.waitFor(() => expect(hook.result.current.mode).toBe('loading'));
    expect(hook.result.current.rung).toBeNull();
    expect(hook.result.current.renditions).toEqual([]);
  });
});

describe('the speeds it keeps', () => {
  it('keeps every sample it is told of, so the shown speed is their median', async () => {
    const { hook } = await runningStream();
    for (const kbps of [1000, 3000, 5000]) act(() => handlersOf().onThroughput(kbps));
    expect(hook.result.current.kbps).toBe(3000);
  });

  it('does not renew the age of a remembered speed for a sample it throws away', async () => {
    let at = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => at);
    try {
      await runningStream();
      act(() => handlersOf().onThroughput(3000));
      expect(recallSpeed()).toBe(3000);
      at += REMEMBER_MS - 1000;
      act(() => handlersOf().onThroughput(0));
      at += 2000;
      expect(recallSpeed()).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it('shows a remembered speed until the network changes', async () => {
    rememberSpeed(3000);
    serve();
    const hook = mount({ quality: AUTO });
    await hlsReady(hook);
    expect(hook.result.current.kbps).toBe(3000);
    act(() => window.dispatchEvent(new Event('offline')));
    expect(hook.result.current.kbps).toBeNull();
  });

  it('reuses its own recent measurement for a new session without probing again', async () => {
    measureThroughput.mockResolvedValue(4000);
    const calls = serve();
    const hook = mount({ quality: AUTO });
    await hlsReady(hook);
    act(() => hook.result.current.restart());
    await vi.waitFor(() => expect(calls.posted).toHaveLength(2));
    expect(measureThroughput).toHaveBeenCalledTimes(1);
    expect(calls.posted[1].probeKbps).toBe(4000);
    expect(hook.result.current.kbps).toBe(4000);
  });

  it('forgets samples that are too old, shows no speed for them, and goes on to ask again', async () => {
    let at = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => at);
    try {
      measureThroughput.mockResolvedValueOnce(4000);
      const calls = serve();
      const hook = mount({ quality: AUTO });
      await hlsReady(hook);
      expect(hook.result.current.kbps).toBe(4000);
      at += REMEMBER_MS + 1;
      act(() => hook.result.current.restart());
      await vi.waitFor(() => expect(calls.posted).toHaveLength(2));
      expect(measureThroughput).toHaveBeenCalledTimes(2);
      expect(hook.result.current.kbps).toBeNull();
      act(() => hook.result.current.restart());
      await vi.waitFor(() => expect(calls.posted).toHaveLength(3));
    } finally {
      clock.mockRestore();
    }
  });
});
