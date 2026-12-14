import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import { AUTO } from './ladder.js';
import { measureThroughput } from './probe.js';
import { startStream } from './streamSource.js';
import { resetThroughputState } from './throughput.js';
import { useStream } from './useStream.js';

// The gear's playback-scoped memory (gearing-plan.md, decision 11) as `useStream` hands it to each engine: the engine,
// the probe and the sessions API's `fetch` are the fakes.
vi.mock('./streamSource.js', () => ({ startStream: vi.fn() }));
vi.mock('./probe.js', () => ({ measureThroughput: vi.fn() }));

const SESSION = fixtures.session;

beforeEach(() => {
  startStream.mockReset().mockImplementation(async () => ({ destroy: vi.fn(), kind: 'hlsjs' }));
  measureThroughput.mockReset().mockResolvedValue(null);
  sessionStorage.clear();
  resetThroughputState();
  installFetch((method, url) => {
    if (method === 'POST' && url === '/api/editions/11/sessions') return respond(SESSION, 201);
    if (method === 'DELETE' && url.startsWith('/api/sessions/')) return respond(null, 204);
    return null;
  });
});
afterEach(() => vi.unstubAllGlobals());

const health = () => ({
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
  lookaheadHeld: vi.fn(),
  bankRungChanged: vi.fn(),
  bankBypassed: vi.fn(),
  end: vi.fn(),
});

function mount(overrides = {}) {
  const props = {
    videoRef: { current: document.createElement('video') },
    edition: { id: 11, parts: 1, qualities: [], file: { height: 1080 } },
    quality: AUTO,
    audioStreamId: null,
    getPositionMs: () => 0,
    initialSeekMs: 0,
    onToast: vi.fn(),
    health: health(),
    ...overrides,
  };
  const hook = renderHook((p) => useStream(p), { initialProps: props });
  return { ...hook, props, change: (next) => hook.rerender({ ...props, ...next }) };
}

const started = (n) => vi.waitFor(() => expect(startStream).toHaveBeenCalledTimes(n));
const memoryOf = (n) => startStream.mock.calls[n][0].gearMemory;

describe('the gear’s memory', () => {
  it('is handed to the engine, which is never told the level rule', async () => {
    mount();
    await started(1);

    expect(memoryOf(0)).toMatchObject({ onTrain: false, train: { fromList: false } });
    expect(memoryOf(0).supply.keepS()).toBe(90);
    expect(startStream.mock.calls[0][0]).not.toHaveProperty('levelRule');
  });

  it('is the same object for an engine rebuilt after the session expired, with what it learned', async () => {
    mount();
    await started(1);
    memoryOf(0).train = { fromList: true };
    memoryOf(0).supply.setTrain(true);

    act(() => startStream.mock.calls[0][0].handlers.onSessionLost());
    await started(2);

    expect(memoryOf(1)).toBe(memoryOf(0));
    expect(memoryOf(1).train).toEqual({ fromList: true });
    expect(memoryOf(1).supply.keepS()).toBe(180); // the train's K survived the rebuild
  });

  it('is the same object for a restart, an audio change among them', async () => {
    const hook = mount();
    await started(1);
    memoryOf(0).train = { fromList: true };

    act(() => hook.result.current.restart());
    await started(2);

    expect(memoryOf(1)).toBe(memoryOf(0));
    expect(memoryOf(1).train.fromList).toBe(true);
  });

  it('is reset for another pinned quality, and again for Auto', async () => {
    const hook = mount();
    await started(1);
    memoryOf(0).train = { fromList: true };
    memoryOf(0).supply.setTrain(true);

    hook.change({ quality: '720p' });
    await started(2);
    expect(memoryOf(1).train).toEqual({ fromList: false });
    expect(memoryOf(1).supply.keepS()).toBe(90);

    memoryOf(1).train = { fromList: true };
    hook.change({ quality: AUTO });
    await started(3);
    expect(memoryOf(2).train).toEqual({ fromList: false });
  });

  it('is reset for another edition', async () => {
    const hook = mount();
    await started(1);
    memoryOf(0).train = { fromList: true };
    installFetch((method, url) => {
      if (method === 'POST' && url === '/api/editions/12/sessions') return respond(SESSION, 201);
      if (method === 'DELETE') return respond(null, 204);
      return null;
    });

    hook.change({ edition: { ...hook.props.edition, id: 12 } });
    await started(2);

    expect(memoryOf(1).train).toEqual({ fromList: false });
  });

  it('is reset by Play again', async () => {
    const hook = mount();
    await started(1);
    memoryOf(0).train = { fromList: true };

    await act(async () => hook.result.current.resume(30000));
    await started(2);

    expect(memoryOf(1)).toBe(memoryOf(0));
    expect(memoryOf(1).train).toEqual({ fromList: false });
  });

  it('is told the place answer train while it stands, and when it is gone', async () => {
    const hook = mount({ onTrain: true });
    await started(1);
    expect(memoryOf(0).onTrain).toBe(true);

    hook.change({ onTrain: false });
    expect(memoryOf(0).onTrain).toBe(false);

    hook.change({ onTrain: true });
    expect(memoryOf(0).onTrain).toBe(true);
    expect(startStream).toHaveBeenCalledTimes(1); // the answer never rebuilds the engine
  });

  it('is told false for anything but true', async () => {
    mount({ onTrain: 'train' });
    await started(1);

    expect(memoryOf(0).onTrain).toBe(false);
  });
});
