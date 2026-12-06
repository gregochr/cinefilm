import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import { SCAN_POLL_MS, usePlexCreditsImport } from './useAdmin.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const STATUS = '/api/admin/plex/credits';
const START = '/api/admin/plex/credits/import';
const FINISHED = fixtures.adminPlexCredits;

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('usePlexCreditsImport', () => {
  it('announces nothing for a first status that already holds a finished import', async () => {
    installFetch((m, url) => (url === STATUS ? respond(FINISHED) : null));
    vi.useFakeTimers();
    const { result } = renderHook(() => usePlexCreditsImport());
    await settle();
    expect(result.current.credits.lastImport.finishedAt).toBe('2026-11-13T14:20:00Z');

    await settle(SCAN_POLL_MS * 2);

    expect(result.current.announcement).toBe('');
  });

  it('says it is starting while the start request is in flight, and not after', async () => {
    let release;
    installFetch((m, url) => {
      if (url === STATUS) return respond(FINISHED);
      if (url === START) {
        return new Promise((resolve) => {
          release = () =>
            resolve(respond({ running: true, progress: null, lastImport: null }, 202));
        });
      }
      return null;
    });
    vi.useFakeTimers();
    const { result } = renderHook(() => usePlexCreditsImport());
    await settle();

    let pending;
    act(() => {
      pending = result.current.startImport();
    });
    expect(result.current.starting).toBe(true);
    await act(async () => {
      release();
      await pending;
    });

    expect(result.current.starting).toBe(false);
  });

  it('keeps showing the status it had when the start answers with no status of its own', async () => {
    let reads = 0;
    let releaseRead;
    installFetch((m, url) => {
      if (url === START) return respond(null, 204);
      if (url !== STATUS) return null;
      reads += 1;
      if (reads === 1) return respond(FINISHED);
      return new Promise((resolve) => {
        releaseRead = () => resolve(respond(FINISHED));
      });
    });
    vi.useFakeTimers();
    const { result } = renderHook(() => usePlexCreditsImport());
    await settle();

    await act(() => result.current.startImport());

    expect(result.current.credits.lastImport.finishedAt).toBe('2026-11-13T14:20:00Z');
    expect(result.current.notice).toBeNull();
    releaseRead();
    await settle();
  });

  it('never reports checking before Check again is pressed', async () => {
    installFetch((m, url) => (url === STATUS ? respond(FINISHED) : null));
    vi.useFakeTimers();
    const committed = [];
    renderHook(() => {
      const hook = usePlexCreditsImport();
      useLayoutEffect(() => {
        committed.push(hook.checking);
      });
      return hook;
    });
    await settle();

    expect(committed.length).toBeGreaterThan(0);
    expect(committed.every((checking) => checking === false)).toBe(true);
  });

  it('announces nothing, and raises no error, when the status that follows a finish has no import to read', async () => {
    const finished = (finishedAt) => ({
      running: false,
      progress: null,
      lastImport: { ...FINISHED.lastImport, finishedAt },
    });
    const script = [
      { running: true, progress: null, lastImport: { ...FINISHED.lastImport, finishedAt: 'X0' } },
      finished('X1'),
      { running: false, progress: null, lastImport: null },
    ];
    let reads = 0;
    installFetch((m, url) => (url === STATUS ? respond(script[Math.min(reads++, 2)]) : null));
    vi.useFakeTimers();
    const { result } = renderHook(() => usePlexCreditsImport());
    const flush = () => act(async () => {});
    await flush();

    // Each answer is delivered with no timer advanced, so the finish's 0 ms timer is still waiting when the next one lands.
    act(() => result.current.reload());
    await flush();
    act(() => result.current.reload());
    await flush();
    await expect(settle(10)).resolves.not.toThrow();

    expect(result.current.announcement).toBe('');
  });

  it('announces nothing for a status that is running, even with a newer finish, until that run ends', async () => {
    const last = (finishedAt) => ({ ...FINISHED.lastImport, finishedAt });
    const script = [
      FINISHED,
      { running: true, progress: null, lastImport: last('2026-11-13T15:20:00Z') },
      { running: false, progress: null, lastImport: last('2026-11-13T16:20:00Z') },
    ];
    let reads = 0;
    installFetch((m, url) => (url === STATUS ? respond(script[Math.min(reads++, 2)]) : null));
    vi.useFakeTimers();
    const { result } = renderHook(() => usePlexCreditsImport());
    await settle();

    act(() => result.current.reload());
    await settle();
    expect(result.current.credits.running).toBe(true);
    await settle(10);
    expect(result.current.announcement).toBe('');

    act(() => result.current.reload());
    await settle(10);
    await settle(10);
    expect(result.current.credits.running).toBe(false);
    expect(result.current.announcement).toBe('Credits import finished: 860 imported.');
  });

  it('announces nothing when a run starts after a finish was seen but before its announcement was written', async () => {
    const last = { ...FINISHED.lastImport, finishedAt: '2026-11-13T15:20:00Z' };
    const finished = { running: false, progress: null, lastImport: last };
    const runningStatus = { running: true, progress: null, lastImport: last };
    let reads = 0;
    installFetch((m, url) => {
      if (url === START) return respond(runningStatus, 202);
      if (url !== STATUS) return null;
      return respond(reads++ === 0 ? FINISHED : reads === 2 ? finished : runningStatus);
    });
    vi.useFakeTimers();
    const { result } = renderHook(() => usePlexCreditsImport());
    await settle();

    act(() => result.current.reload());
    // The finish is shown with its 0 ms timer armed and the clock not advanced.
    await act(async () => {});
    expect(result.current.credits.running).toBe(false);
    await act(() => result.current.startImport());
    await settle(10);

    expect(result.current.credits.running).toBe(true);
    expect(result.current.announcement).toBe('');
  });
});
