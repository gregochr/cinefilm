import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EXPIRED_EVENT, SIGNED_IN_EVENT, announceSignedOut } from '../api/client.js';
import { installStorage } from '../test/storage.js';
import { identityEpoch } from './identity.js';
import { beginRequest, commit, lookup } from './resourceCache.js';
import { SEARCH_INDEX_STORAGE_KEY } from './searchIndex.js';
import { STATUS_RETRY_MS, useSession } from './useSession.js';

const OWNER = { authenticated: true, name: 'owner', role: 'OWNER' };
const FRIEND = { authenticated: true, name: 'friend', role: 'VIEWER' };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const nobody = () => json({ authenticated: false }, 401);

/** Stubs fetch: `status` answers each GET of the session, `post` each sign-in (both may return a promise). */
function serve({ status = () => json(OWNER), post = () => json(OWNER) } = {}) {
  const fetchMock = vi.fn(async (_url, init) => (init.method === 'POST' ? post() : status()));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const signIn = async (result, name = '', password = 'right') => {
  let ok;
  await act(async () => {
    ok = await result.current.signIn(name, password);
  });
  return ok;
};

describe('useSession: the card', () => {
  it('flips to expired on the session-expired event and stops listening on unmount', () => {
    serve();
    const remove = vi.spyOn(window, 'removeEventListener');
    const { result, unmount } = renderHook(() => useSession());
    expect(result.current.expired).toBe(false);
    act(() => window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT)));
    expect(result.current.expired).toBe(true);
    unmount();
    expect(remove).toHaveBeenCalledWith(SESSION_EXPIRED_EVENT, expect.any(Function));
    remove.mockRestore();
  });

  it('is submitting while the request is in flight and clears the old error as it starts', async () => {
    let reply;
    const post = vi
      .fn()
      .mockReturnValueOnce(new Response(null, { status: 401 }))
      .mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
    serve({ post });
    const { result } = renderHook(() => useSession());

    expect(await signIn(result, '', 'wrong')).toBe(false);
    expect(result.current.error).toBe("That name and password didn't work. Try again.");
    expect(result.current.submitting).toBe(false);

    let second;
    act(() => {
      second = result.current.signIn('', 'right');
    });
    await waitFor(() => expect(result.current.submitting).toBe(true));
    expect(result.current.error).toBeNull();

    await act(async () => {
      reply(json(OWNER));
      expect(await second).toBe(true);
    });
    expect(result.current.submitting).toBe(false);
    expect(result.current.expired).toBe(false);
  });

  it('sends the name and the password', async () => {
    const fetchMock = serve();
    const { result } = renderHook(() => useSession());
    await signIn(result, 'friend', 'five words');
    const [, init] = fetchMock.mock.calls.find(([, i]) => i.method === 'POST');
    expect(JSON.parse(init.body)).toEqual({ name: 'friend', password: 'five words' });
  });

  it.each([
    [
      '429',
      () => new Response(null, { status: 429 }),
      'Too many tries. Wait a moment and try again.',
    ],
    [
      '500',
      () => new Response(null, { status: 500 }),
      "That name and password didn't work. Try again.",
    ],
    [
      'no network',
      () => Promise.reject(new TypeError('offline')),
      "That name and password didn't work. Try again.",
    ],
  ])('words a sign-in refused by %s', async (_, post, message) => {
    serve({ post });
    const { result } = renderHook(() => useSession());
    expect(await signIn(result)).toBe(false);
    expect(result.current.error).toBe(message);
  });

  it('records the signed-out reason and keeps it when a plain expiry follows', () => {
    serve();
    const { result } = renderHook(() => useSession());
    expect(result.current.reason).toBe('expired');
    act(() => announceSignedOut());
    expect(result.current.expired).toBe(true);
    expect(result.current.reason).toBe('signed-out');
    act(() => window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT)));
    expect(result.current.reason).toBe('signed-out');
  });

  it('a successful sign-in clears expired and resets the reason', async () => {
    serve();
    const { result } = renderHook(() => useSession());
    act(() => announceSignedOut());
    expect(await signIn(result)).toBe(true);
    expect(result.current.expired).toBe(false);
    expect(result.current.reason).toBe('expired');
    act(() => window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT)));
    expect(result.current.reason).toBe('expired');
  });
});

describe('useSession: who is signed in', () => {
  it('has no name or role until the server has said, then has both', async () => {
    serve({ status: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    expect(result.current.role).toBeNull();
    expect(result.current.name).toBeNull();
    await waitFor(() => expect(result.current.role).toBe('VIEWER'));
    expect(result.current.name).toBe('friend');
  });

  it.each([
    ['no role', { authenticated: true }],
    ['a role nobody knows', { authenticated: true, name: 'x', role: 'ADMIN' }],
  ])('counts an answer with %s as a viewer', async (_, answer) => {
    serve({ status: () => json(answer) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.role).toBe('VIEWER'));
  });

  it('shows the card when the server answers 401: nobody is signed in', async () => {
    serve({ status: nobody });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.expired).toBe(true));
    expect(result.current.role).toBeNull();
  });

  it('asks again after a growing pause while there is no answer, and stops when unmounted', async () => {
    vi.useFakeTimers();
    const status = vi.fn(() => new Response(null, { status: 502 }));
    serve({ status });
    const { result, unmount } = renderHook(() => useSession());
    await act(async () => {});
    expect(status).toHaveBeenCalledTimes(1);
    for (const [i, pause] of [...STATUS_RETRY_MS, STATUS_RETRY_MS.at(-1)].entries()) {
      await act(() => vi.advanceTimersByTimeAsync(pause - 1));
      expect(status).toHaveBeenCalledTimes(i + 1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(status).toHaveBeenCalledTimes(i + 2);
    }
    expect(result.current.expired).toBe(false);
    const asked = status.mock.calls.length;
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(STATUS_RETRY_MS.at(-1)));
    expect(status).toHaveBeenCalledTimes(asked);
  });

  it('ignores an answer to who is signed in that arrives after a sign-in here', async () => {
    let answer;
    serve({ status: () => new Promise((resolve) => (answer = resolve)), post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await signIn(result, 'friend');
    await act(async () => answer(nobody()));
    expect(result.current.expired).toBe(false);
    expect(result.current.role).toBe('VIEWER');
  });
});

describe('useSession: another person signing in', () => {
  const cacheSomething = () => commit('home', beginRequest(), { hero: 'theirs' });

  async function signedInAs(first, second) {
    const storage = installStorage();
    serve({ status: () => json(first), post: () => json(second) });
    const hook = renderHook(() => useSession());
    await waitFor(() => expect(hook.result.current.role).toBe(first.role));
    cacheSomething();
    storage.setItem(SEARCH_INDEX_STORAGE_KEY, '{}');
    const announced = vi.fn();
    window.addEventListener(SIGNED_IN_EVENT, announced);
    const before = identityEpoch();
    await signIn(hook.result);
    window.removeEventListener(SIGNED_IN_EVENT, announced);
    return { ...hook, storage, announced, before };
  }

  it.each([
    ['a different name', FRIEND, { ...FRIEND, name: 'other' }],
    ['a different role', OWNER, { ...OWNER, role: 'VIEWER' }],
  ])('drops what was cached on a sign-in by %s', async (_, first, second) => {
    const { result, storage, announced, before } = await signedInAs(first, second);
    expect(lookup('home')).toBeNull();
    expect(storage.getItem(SEARCH_INDEX_STORAGE_KEY)).toBeNull();
    expect(identityEpoch()).toBe(before + 1);
    expect(result.current.person).toBe(1);
    expect(announced).not.toHaveBeenCalled();
  });

  it('keeps the stored search index, and says signed in, when the same person signs in again', async () => {
    const { result, storage, announced, before } = await signedInAs(FRIEND, FRIEND);
    expect(storage.getItem(SEARCH_INDEX_STORAGE_KEY)).toBe('{}');
    expect(identityEpoch()).toBe(before);
    expect(result.current.person).toBe(0);
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('drops what was cached when who was there before was never learned, without leaving', async () => {
    const storage = installStorage();
    serve({ status: nobody, post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.expired).toBe(true));
    cacheSomething();
    storage.setItem(SEARCH_INDEX_STORAGE_KEY, '{}');
    await signIn(result, 'friend');
    expect(lookup('home')).toBeNull();
    expect(storage.getItem(SEARCH_INDEX_STORAGE_KEY)).toBeNull();
    expect(result.current.person).toBe(0);
  });
});
