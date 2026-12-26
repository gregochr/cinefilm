import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client.js';
import { ADMIN_TIMEOUT_MS } from '../api/timeout.js';
import { respond } from '../test/mockApi.jsx';
import { useViewers, useViewerWrites } from './useViewers.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useViewers', () => {
  it('reads again after a write, and an older answer landing late is dropped', async () => {
    let late;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (late = resolve)))
      .mockImplementation(async () => respond({ people: [{ id: 2 }] }));
    vi.stubGlobal('fetch', fetchMock);
    const { result, rerender } = renderHook(({ written }) => useViewers(written), {
      initialProps: { written: 0 },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    rerender({ written: 1 });
    await waitFor(() => expect(result.current.people).toEqual([{ id: 2 }]));
    await act(async () => late(respond({ people: [] })));

    expect(result.current.people).toEqual([{ id: 2 }]);
  });

  it('gives the read up, so there is something to retry', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const { result } = renderHook(() => useViewers());
    await act(() => vi.advanceTimersByTimeAsync(ADMIN_TIMEOUT_MS));
    expect(result.current).toMatchObject({ loading: false, error: { name: 'RequestTimeout' } });
  });
});

describe('useViewerWrites', () => {
  it('gives up on a write that never settles, drops its late answer and writes again', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useViewerWrites());
    let first;
    let signal;
    let late;
    const stalled = (given) => new Promise((r) => ([signal, late] = [given, r]));
    act(() => void (first = result.current.run(3, 'password', 'A', stalled)));
    await act(() => vi.advanceTimersByTimeAsync(ADMIN_TIMEOUT_MS));
    await expect(first).resolves.toMatchObject({ ok: false, failure: { kind: 'lost' } });
    expect(signal.aborted).toBe(true);
    await act(async () => late({ password: 'made-up-for-test' }));
    expect(result.current).toMatchObject({ busy: null, failure: { kind: 'lost' }, done: 1 });
    await act(() => result.current.run(3, 'enable', 'A', () => Promise.resolve('done')));
    expect(result.current).toMatchObject({ busy: null, failure: null, done: 2 });
  });

  it.each([
    ['a clear that worked', 'clear', () => Promise.resolve(null), 1],
    ['a clear whose answer was lost', 'clear', () => Promise.reject(new ApiError(502, '')), 1],
    ['a clear that was refused', 'clear', () => Promise.reject(new ApiError(400, '')), 0],
    ['another write that worked', 'enable', () => Promise.resolve(null), 0],
  ])('says the tries may have changed after %s only if they may', async (_, action, send, rise) => {
    const { result } = renderHook(() => useViewerWrites());
    expect(result.current.triesChanged).toBe(0);
    await act(() => result.current.run('tries', action, '', send));
    expect(result.current.triesChanged).toBe(rise);
  });

  it('runs one write at a time and hands its answer back without keeping it', async () => {
    let answer;
    const { result } = renderHook(() => useViewerWrites());
    let first;
    act(() => {
      first = result.current.run(3, 'password', 'A', () => new Promise((r) => (answer = r)));
    });
    expect(result.current.busy).toEqual({ id: 3, action: 'password' });

    const second = vi.fn();
    await expect(result.current.run(4, 'disable', 'B', second)).resolves.toEqual({ ignored: true });
    expect(second).not.toHaveBeenCalled();

    await act(async () => answer({ password: 'made-up-for-test' }));
    await expect(first).resolves.toEqual({ ok: true, value: { password: 'made-up-for-test' } });
    expect(result.current.busy).toBeNull();
    expect(result.current.done).toBe(1);
    expect(JSON.stringify(result.current)).not.toContain('made-up-for-test');
  });

  it('keeps a failure until it is cleared, and then writes again', async () => {
    const { result } = renderHook(() => useViewerWrites());
    await act(() => result.current.run(3, 'disable', 'A', () => Promise.reject(new ApiError(404))));
    expect(result.current.failure).toMatchObject({ id: 3, action: 'disable', kind: 'gone' });

    act(() => result.current.clearFailure());
    expect(result.current.failure).toBeNull();
    act(() => result.current.clearFailure());

    await act(() => result.current.run(3, 'enable', 'A', () => Promise.resolve('done')));
    expect(result.current.failure).toBeNull();
  });
});
