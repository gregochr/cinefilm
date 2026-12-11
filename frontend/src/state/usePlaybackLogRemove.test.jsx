import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import { usePlaybackLog } from './usePlaybackLog.js';

afterEach(() => vi.unstubAllGlobals());

const BASE = '/api/admin/playback-health';
const ALL_0 = `${BASE}?page=0&size=50`;
const ALL_1 = `${BASE}?page=1&size=50`;
const FILMS_0 = `${BASE}?minWatchedMs=180000&page=0&size=50`;

/** API-shaped rows with ids `${prefix}-n` for n from `from` up to (not including) `to`. */
function rows(prefix, from, to) {
  return Array.from({ length: to - from }, (_, n) => ({
    ...structuredClone(fixtures.adminPlaybackHealth.playbacks[0]),
    playbackId: `${prefix}-${from + n}`,
  }));
}
const ids = (result) => result.current.rows.map((row) => row.playbackId);

describe('usePlaybackLog remove', () => {
  it('takes the part out of the rows and lowers the total by one', async () => {
    installFetch((m, url) =>
      url === ALL_0 ? respond({ playbacks: rows('a', 0, 3), total: 3 }) : null,
    );
    const { result } = renderHook(() => usePlaybackLog());
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    act(() => result.current.remove('a-1'));
    expect(ids(result)).toEqual(['a-0', 'a-2']);
    expect(result.current.total).toBe(2);
  });

  it('leaves every row alone for a playback that is not shown', async () => {
    installFetch((m, url) =>
      url === ALL_0 ? respond({ playbacks: rows('a', 0, 2), total: 2 }) : null,
    );
    const { result } = renderHook(() => usePlaybackLog());
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    act(() => result.current.remove('elsewhere'));
    expect(ids(result)).toEqual(['a-0', 'a-1']);
    expect(result.current.total).toBe(2);
  });

  it('leaves no rows, and no more to show, when the last one goes', async () => {
    installFetch((m, url) =>
      url === ALL_0 ? respond({ playbacks: rows('a', 0, 1), total: 1 }) : null,
    );
    const { result } = renderHook(() => usePlaybackLog());
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.remove('a-0'));
    expect(result.current.rows).toEqual([]);
    expect(result.current.total).toBe(0);
    expect(result.current.hasMore).toBe(false);
  });

  it('does nothing before the first page has arrived', () => {
    installFetch(() => new Promise(() => {}));
    const { result } = renderHook(() => usePlaybackLog());
    act(() => result.current.remove('a-0'));
    expect(result.current.rows).toBeNull();
  });

  it('leaves a removed playback out of a later answer and corrects its total', async () => {
    let releaseFilms;
    const filmsGate = new Promise((resolve) => {
      releaseFilms = resolve;
    });
    installFetch((m, url) => {
      if (url === ALL_0) return respond({ playbacks: rows('a', 0, 3), total: 3 });
      if (url === FILMS_0) return filmsGate;
      return null;
    });
    const { result } = renderHook(() => usePlaybackLog());
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    act(() => result.current.setFilter('films'));
    act(() => result.current.remove('a-1'));
    await act(async () => {
      releaseFilms(respond({ playbacks: rows('a', 0, 3), total: 3 }));
      await filmsGate;
    });
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    expect(ids(result)).toEqual(['a-0', 'a-2']);
    expect(result.current.total).toBe(2);
  });

  it('asks again for the page that holds the next row after a delete, and skips none', async () => {
    const fetchMock = installFetch((m, url) => {
      if (url === ALL_0) {
        // First read: rows 0-49. Read again after the delete: the old row 50 has moved up to place 49.
        const reads = fetchMock.mock.calls.filter(([u]) => u === ALL_0).length;
        return respond(
          reads === 1
            ? { playbacks: rows('a', 0, 50), total: 60 }
            : { playbacks: [...rows('a', 1, 50), ...rows('a', 50, 51)], total: 59 },
        );
      }
      if (url === ALL_1) return respond({ playbacks: rows('a', 51, 60), total: 59 });
      return null;
    });
    const { result } = renderHook(() => usePlaybackLog());
    await waitFor(() => expect(result.current.rows).toHaveLength(50));

    act(() => result.current.remove('a-0'));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.more());
    // 49 plays are read, so the next row is at place 49, which page 0 holds: not page 1, which would skip it.
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    expect(fetchMock.mock.calls.map((c) => c[0]).at(-1)).toBe(ALL_0);
    expect(ids(result)).toContain('a-50');

    act(() => result.current.more());
    await waitFor(() => expect(result.current.rows).toHaveLength(59));
    expect(fetchMock.mock.calls.map((c) => c[0]).at(-1)).toBe(ALL_1);
    expect(ids(result)).toEqual(Array.from({ length: 59 }, (_, n) => `a-${n + 1}`));
    expect(result.current.hasMore).toBe(false);
  });

  it('appends a row whose start time cannot be read, as the oldest', async () => {
    const odd = { ...rows('o', 0, 1)[0], startedAt: 'nonsense' };
    installFetch((m, url) => {
      if (url === ALL_0) return respond({ playbacks: rows('a', 0, 50), total: 51 });
      if (url === ALL_1) return respond({ playbacks: [odd], total: 51 });
      return null;
    });
    const { result } = renderHook(() => usePlaybackLog());
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    act(() => result.current.more());
    await waitFor(() => expect(result.current.rows).toHaveLength(51));
    expect(ids(result).at(-1)).toBe('o-0');
  });

  it('does not put a play that started meanwhile under the older rows when the page is read again', async () => {
    const fresh = { ...rows('n', 0, 1)[0], startedAt: '2030-01-01T00:00:00Z' };
    const fetchMock = installFetch((m, url) => {
      if (url === ALL_0) {
        const reads = fetchMock.mock.calls.filter(([u]) => u === ALL_0).length;
        return respond(
          reads === 1
            ? { playbacks: rows('a', 0, 50), total: 60 }
            : { playbacks: [fresh, ...rows('a', 1, 50)], total: 60 },
        );
      }
      return null;
    });
    const { result } = renderHook(() => usePlaybackLog());
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    act(() => result.current.remove('a-0'));
    act(() => result.current.more());
    await waitFor(() => expect(result.current.loadingMore).toBe(false));
    // Page 0, size 50, was asked for; the new play is not appended, the order holds and the total is the server's.
    expect(fetchMock.mock.calls.map((c) => c[0]).at(-1)).toBe(ALL_0);
    expect(ids(result)).toEqual(Array.from({ length: 49 }, (_, n) => `a-${n + 1}`));
    expect(result.current.total).toBe(60);
    expect(result.current.hasMore).toBe(true);
  });
});
