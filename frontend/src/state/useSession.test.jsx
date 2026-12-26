import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EXPIRED_EVENT, SIGNED_IN_EVENT, announceSignedOut } from '../api/client.js';
import { installStorage } from '../test/storage.js';
import { identityEpoch } from './identity.js';
import { HOLDER_KEY, recallAnswer, rememberAnswer } from './networks.js';
import { beginRequest, commit, lookup } from './resourceCache.js';
import { SEARCH_INDEX_STORAGE_KEY } from './searchIndex.js';
import { STATUS_RETRY_MS, STATUS_TIMEOUT_MS, useSession } from './useSession.js';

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

describe('useSession: why the card is up', () => {
  const plain401 = () => act(() => window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT)));

  it('says nobody when the server first answers that nobody is signed in', async () => {
    serve({ status: nobody });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.expired).toBe(true));
    expect(result.current.reason).toBe('nobody');
  });

  it('says nobody for a 401 before the status answer, and still does once that arrives', async () => {
    let answer;
    serve({ status: () => new Promise((resolve) => (answer = resolve)) });
    const { result } = renderHook(() => useSession());
    plain401();
    expect(result.current.reason).toBe('nobody');
    await act(async () => answer(nobody()));
    expect(result.current.reason).toBe('nobody');
  });

  it('says expired when a known person meets a 401', async () => {
    serve();
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.role).toBe('OWNER'));
    plain401();
    expect(result.current.reason).toBe('expired');
  });

  it('says expired for a 401 after a first visit that signed in', async () => {
    serve({ status: nobody });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.reason).toBe('nobody'));
    await signIn(result);
    expect(result.current.expired).toBe(false);
    plain401();
    expect(result.current.expired).toBe(true);
    expect(result.current.reason).toBe('expired');
  });

  it('keeps an explicit signed-out reason with nobody known', () => {
    serve({ status: () => new Promise(() => {}) });
    const { result } = renderHook(() => useSession());
    act(() => announceSignedOut());
    expect(result.current.reason).toBe('signed-out');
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

  it('treats a sign-in as somebody else when who was there before was never learned', async () => {
    installStorage();
    serve({ status: () => new Response(null, { status: 502 }), post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    act(() => window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT)));
    const before = identityEpoch();
    await signIn(result, 'friend');
    expect(identityEpoch()).toBe(before + 1);
    expect(result.current.person).toBe(1);
  });

  it('counts a 401 that follows a failed question as never learned', async () => {
    vi.useFakeTimers();
    installStorage();
    const status = vi
      .fn()
      .mockReturnValueOnce(new Response(null, { status: 502 }))
      .mockImplementation(nobody);
    serve({ status, post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await act(() => vi.advanceTimersByTimeAsync(STATUS_RETRY_MS[0]));
    expect(result.current.expired).toBe(true);
    await signIn(result, 'friend');
    expect(result.current.person).toBe(1);
  });

  it('stays on the page asked for when the server first said nobody was signed in', async () => {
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

describe('useSession: whose network answers are kept', () => {
  // The owner's answer, from before viewers: stored with no holder.
  function withAnAnswer() {
    const storage = installStorage();
    rememberAnswer('AS1 A', 'train');
    return storage;
  }

  it('clears them when the status answer is a viewer', async () => {
    withAnAnswer();
    serve({ status: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.role).toBe('VIEWER'));
    expect(recallAnswer('AS1 A')).toBeNull();
  });

  it('clears them when another person signs in over the one before', async () => {
    withAnAnswer();
    serve({ post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.role).toBe('OWNER'));
    const before = identityEpoch();
    await signIn(result, 'friend');
    expect(identityEpoch()).toBe(before + 1);
    expect(recallAnswer('AS1 A')).toBeNull();
  });

  it('clears them on a sign-in that had nobody before it, before it is announced', async () => {
    withAnAnswer();
    serve({ status: nobody, post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.expired).toBe(true));
    const seen = [];
    const listener = () => seen.push(recallAnswer('AS1 A'));
    window.addEventListener(SIGNED_IN_EVENT, listener);
    await signIn(result, 'friend');
    window.removeEventListener(SIGNED_IN_EVENT, listener);
    expect(seen).toEqual([null]);
  });

  it('keeps them when the same person signs in after a cold start', async () => {
    const storage = withAnAnswer();
    storage.setItem(HOLDER_KEY, 'VIEWER:friend');
    serve({ status: nobody, post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.expired).toBe(true));
    await signIn(result, 'friend');
    expect(recallAnswer('AS1 A')).toBe('train');
  });
});

describe('useSession: a full storage', () => {
  // Storage that takes no holder while `full(storage)` says so; everything else works.
  function installFull(full) {
    const storage = installStorage();
    const { setItem } = storage;
    storage.setItem = (key, value) => {
      if (key === HOLDER_KEY && full(storage)) throw new Error('full');
      setItem(key, value);
    };
    return storage;
  }

  it('records whose the answers are once the search index has made room', async () => {
    const storage = installFull((s) => s.getItem(SEARCH_INDEX_STORAGE_KEY) !== null);
    serve({ post: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.role).toBe('OWNER'));
    storage.setItem(SEARCH_INDEX_STORAGE_KEY, '{}');
    await signIn(result, 'friend');
    expect(storage.getItem(HOLDER_KEY)).toBe('VIEWER:friend');
    expect(rememberAnswer('AS1 A', 'train')).toBe(true);
  });

  it('stores no answer of a friend whose sign-in could not be recorded, so the owner sees none', async () => {
    let full = false;
    installFull(() => full);
    let who = FRIEND;
    serve({ post: () => json(who) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.role).toBe('OWNER'));
    full = true;
    await signIn(result, 'friend');
    expect(rememberAnswer('AS1 A', 'train')).toBe(false);
    who = OWNER;
    await signIn(result, 'owner');
    expect(recallAnswer('AS1 A')).toBeNull();
  });

  it('stores no answer of a viewer the status answer named but storage could not record', async () => {
    installFull(() => true);
    serve({ status: () => json(FRIEND) });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.role).toBe('VIEWER'));
    expect(rememberAnswer('AS1 A', 'train')).toBe(false);
  });
});

describe('useSession: a dead link', () => {
  // Answers only by being aborted, as a fetch on a dead link does until something gives up.
  const hanging = (signals) => (_url, init) =>
    new Promise((_, reject) => {
      signals.push(init.signal);
      init.signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
    });

  it('gives up on a question that never answers and asks again', async () => {
    vi.useFakeTimers();
    const signals = [];
    vi.stubGlobal('fetch', vi.fn(hanging(signals)));
    const { result, unmount } = renderHook(() => useSession());
    await act(() => vi.advanceTimersByTimeAsync(STATUS_TIMEOUT_MS - 1));
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(signals[0].aborted).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(STATUS_RETRY_MS[0]));
    expect(signals).toHaveLength(2);
    expect(result.current.role).toBeNull();
    unmount();
    expect(signals[1].aborted).toBe(true);
  });

  it('asks at once when told the link is back, and not again once answered', async () => {
    const status = vi.fn(() => new Response(null, { status: 502 }));
    serve({ status });
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    status.mockImplementation(() => json(OWNER));
    await act(async () => result.current.askAgain());
    expect(status).toHaveBeenCalledTimes(2);
    expect(result.current.role).toBe('OWNER');
    await act(async () => result.current.askAgain());
    expect(status).toHaveBeenCalledTimes(2);
  });
});
