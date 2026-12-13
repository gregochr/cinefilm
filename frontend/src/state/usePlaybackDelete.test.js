import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFetch, respond } from '../test/mockApi.jsx';
import { usePlaybackDelete } from './usePlaybackDelete.js';

afterEach(() => vi.unstubAllGlobals());

const ID = '3f6c1d2e-8a4b-4c7e-9b15-2d0e6f7a1c34';
const deletes = (fetchMock) => fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE');
const answering = (answer) => installFetch((method) => (method === 'DELETE' ? answer() : null));

describe('usePlaybackDelete', () => {
  it('deletes the playback by its id, with the CineFilm header, and resolves ok', async () => {
    const fetchMock = answering(() => respond(null, 204));
    const { result } = renderHook(() => usePlaybackDelete());
    let outcome;
    await act(async () => {
      outcome = await result.current.run(ID);
    });
    expect(outcome).toEqual({ ok: true });
    const [[url, init]] = deletes(fetchMock);
    expect(url).toBe(`/api/admin/playback-health/${ID}`);
    expect(new Headers(init.headers).get('X-CineFilm')).toBe('1');
    expect(result.current.busy).toBe(false);
    expect(result.current.failure).toBeNull();
  });

  it('sends one request for two presses while the first is in flight', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = answering(() => gate);
    const { result } = renderHook(() => usePlaybackDelete());
    let first;
    let second;
    await act(async () => {
      first = result.current.run(ID);
      second = await result.current.run('another');
    });
    expect(second).toEqual({ ignored: true });
    expect(result.current.busy).toBe(true);
    await act(async () => {
      release(respond(null, 204));
      await first;
    });
    expect(deletes(fetchMock)).toHaveLength(1);
    expect(result.current.busy).toBe(false);
  });

  it.each([
    [409, 'stillPlaying'],
    [404, 'gone'],
    [401, 'signin'],
    [500, 'failed'],
  ])('keeps a %s as a failure of kind %s with the id it was for', async (status, kind) => {
    answering(() => respond({ error: 'x' }, status));
    const { result } = renderHook(() => usePlaybackDelete());
    let outcome;
    await act(async () => {
      outcome = await result.current.run(ID);
    });
    expect(outcome).toEqual({ ok: false, failure: { id: ID, kind } });
    expect(result.current.failure).toEqual({ id: ID, kind });
    expect(result.current.busy).toBe(false);
  });

  it('forgets a failure on clearFailure, and a new write starts clean', async () => {
    let answer = respond(null, 500);
    answering(() => answer);
    const { result } = renderHook(() => usePlaybackDelete());
    await act(async () => {
      await result.current.run(ID);
    });
    expect(result.current.failure).not.toBeNull();
    act(() => result.current.clearFailure());
    expect(result.current.failure).toBeNull();
    // With nothing to clear it changes nothing.
    act(() => result.current.clearFailure());
    expect(result.current.failure).toBeNull();
    await act(async () => {
      await result.current.run(ID);
    });
    expect(result.current.failure).not.toBeNull();
    answer = respond(null, 204);
    await act(async () => {
      await result.current.run(ID);
    });
    expect(result.current.failure).toBeNull();
  });
});
