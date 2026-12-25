import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TIMEOUT_MS } from '../api/timeout.js';
import { respond } from '../test/mockApi.jsx';
import { useSignIns } from './useSignIns.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const row = (n) => ({ at: `row ${n}`, outcome: 'REFUSED', address: null, userAgent: null });
const numbers = (rows) => rows.map((r) => Number(r.at.slice(4)));
const range = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => from - i);

/** A log whose newest row is number `newest`, served by position as the server does. */
function serve(newest) {
  const log = { newest, oldest: 1 };
  const spy = vi.fn(async (url) => {
    const query = new URL(url, 'http://test.local').searchParams;
    const [page, size] = [Number(query.get('page')), Number(query.get('size'))];
    const all = range(log.newest, log.oldest).map(row);
    return respond({ events: all.slice(page * size, (page + 1) * size), total: all.length });
  });
  vi.stubGlobal('fetch', spy);
  return { log, spy };
}

async function opened(id = 2) {
  const view = renderHook(() => useSignIns(id, 0));
  await waitFor(() => expect(view.result.current.rows).not.toBeNull());
  return view.result;
}
const more = async (result, length) => {
  act(() => result.current.more());
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.rows).toHaveLength(length);
};

describe('useSignIns', () => {
  it('reads the newest page, then every row after it, once each', async () => {
    const { spy } = serve(65);
    const result = await opened(7);
    expect(spy.mock.calls[0][0]).toBe('/api/admin/people/7/sign-ins?page=0&size=20');
    expect(result.current.hasMore).toBe(true);

    await more(result, 40);
    await more(result, 60);
    await more(result, 65);
    expect(numbers(result.current.rows)).toEqual(range(65, 1));
    expect(result.current.hasMore).toBe(false);
    expect(result.current.note).toBeNull();
  });

  it('neither repeats nor skips a row when new ones arrive between pages, and says so', async () => {
    const { log } = serve(100);
    const result = await opened();
    log.newest = 107;
    await more(result, 33);
    expect(result.current.note).toBe('newer');
    log.newest = 120;
    await more(result, 40);
    log.newest = 121;
    await more(result, 59);
    expect(numbers(result.current.rows)).toEqual(range(100, 42));
  });

  it('says newer entries arrived when the total is held at the cap, and goes on saying it', async () => {
    const { log } = serve(100);
    const result = await opened();
    log.newest = 105;
    log.oldest = 6;
    await more(result, 35);
    expect(result.current.note).toBe('newer');
    await more(result, 55);
    expect(result.current.note).toBe('newer');
  });

  it('starts again from the newest, and says so, when its place has gone', async () => {
    const { log } = serve(100);
    const result = await opened();
    log.newest = 150;
    await more(result, 20);
    expect(numbers(result.current.rows)).toEqual(range(150, 131));
    expect(result.current.note).toBe('restarted');
  });

  it('runs one read for two presses, and keeps the rows when it fails', async () => {
    const { spy } = serve(50);
    const result = await opened();
    spy.mockClear();
    spy.mockRejectedValue(new Error('offline'));
    act(() => {
      result.current.more();
      result.current.more();
    });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.current.rows).toHaveLength(20);
    expect(result.current.busy).toBe(false);
  });

  it('gives up on a read that stalls, so that asking again works', async () => {
    const { spy } = serve(50);
    const result = await opened();
    vi.useFakeTimers();
    // Both pages that "more" reads.
    spy.mockImplementationOnce(() => new Promise(() => {}));
    spy.mockImplementationOnce(() => new Promise(() => {}));
    act(() => result.current.more());
    await act(() => vi.advanceTimersByTimeAsync(ADMIN_TIMEOUT_MS));
    expect(result.current).toMatchObject({ busy: false, error: { name: 'RequestTimeout' } });
    expect(spy.mock.calls.at(-1)[1].signal.aborted).toBe(true);

    vi.useRealTimers();
    await more(result, 40);
    expect(result.current.error).toBeNull();
  });

  it('drops an answer that a newer read has overtaken, and aborts on leaving', async () => {
    const answers = [];
    const spy = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    vi.stubGlobal('fetch', spy);
    const answer = (index, n) =>
      act(async () => answers[index](respond({ events: [row(n)], total: 1 })));
    const { result, unmount } = renderHook(() => useSignIns(null, 0));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.refresh();
    });
    await answer(1, 2);
    await answer(0, 1);
    expect(spy.mock.calls[0][0]).toBe('/api/admin/people/sign-ins?page=0&size=20');
    expect(numbers(result.current.rows)).toEqual([2]);

    act(() => {
      result.current.refresh();
    });
    unmount();
    expect(spy.mock.calls[2][1].signal.aborted).toBe(true);
  });
});
