import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  SESSION_EXPIRED_EVENT,
  announceSessionExpired,
  announceSignedIn,
} from '../api/client.js';
import { sessionApi } from '../api/resources.js';
import { changeIdentity, readIdentity } from './identity.js';
import { dropSearchIndex } from './searchIndex.js';

/** The pauses before asking again who is signed in when the question got no usable answer; the last one repeats. */
export const STATUS_RETRY_MS = [1000, 2000, 5000, 10000, 30000];

export const SIGN_IN_FAILED = "That name and password didn't work. Try again.";
export const TOO_MANY_TRIES = 'Too many tries. Wait a moment and try again.';

/**
 * Tracks whether the session has expired (any 401 from the API, or an explicit sign-out) and
 * signs in again. Nothing navigates: the route and playback position stay exactly where they
 * were, and resources reload once sign-in succeeds. `reason` is 'expired' or 'signed-out'; the
 * first one recorded wins until the next successful sign-in.
 *
 * `name` and `role` say who is signed in (both null until the server has said, unless the caller already knows and
 * passes `initialIdentity`). When a sign-in is by a different
 * name or role than the one before, everything cached for that person is dropped and `person` goes up: the app
 * then unmounts their screens instead of refreshing them.
 */
export function useSession(initialIdentity = null) {
  const [expired, setExpired] = useState(false);
  const expiredRef = useRef(false);
  const [reason, setReason] = useState('expired');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [identity, setIdentity] = useState(initialIdentity);
  const [person, setPerson] = useState(0);
  // The last person known. It outlives an expiry, so the next sign-in can be compared with it.
  const known = useRef(initialIdentity);
  const signedInHere = useRef(false);

  useEffect(() => {
    const onExpired = (event) => {
      // Polling 401s after a sign-out must not flip the copy back to "expired".
      if (!expiredRef.current) setReason(event.detail?.reason ?? 'expired');
      expiredRef.current = true;
      setExpired(true);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  // Who is signed in, asked once when the app opens. After a sign-in here its own answer is the newer one.
  useEffect(() => {
    const controller = new AbortController();
    let timer = null;
    let tries = 0;
    const ask = async () => {
      let answer = null;
      try {
        answer = await sessionApi.status({ signal: controller.signal });
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 401)
          answer = { authenticated: false };
      }
      if (controller.signal.aborted || signedInHere.current) return;
      // Signed out is a 401 (`{ authenticated: false }`); no answer at all is asked again.
      if (answer?.authenticated === true) {
        known.current = readIdentity(answer);
        setIdentity(known.current);
      } else if (answer?.authenticated === false) {
        announceSessionExpired();
      } else {
        const pause = STATUS_RETRY_MS[Math.min(tries, STATUS_RETRY_MS.length - 1)];
        tries += 1;
        timer = setTimeout(ask, pause);
      }
    };
    void ask();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  const signIn = useCallback(async (name, password) => {
    setSubmitting(true);
    setError(null);
    try {
      const answer = await sessionApi.signIn(name, password);
      signedInHere.current = true;
      const previous = known.current;
      const next = readIdentity(answer);
      known.current = next;
      setIdentity(next);
      const same = previous?.name === next.name && previous?.role === next.role;
      // The browse cache is already empty: a sign-in is a change like any other (`resourceCache.js`). The search index,
      // stored copy included, is kept only when it is known to be this person's.
      if (!same) dropSearchIndex();
      expiredRef.current = false;
      setExpired(false);
      setReason('expired');
      if (previous && !same) {
        // Their screens are unmounted, not told to refresh: nothing of theirs is resumed or written.
        changeIdentity();
        setPerson((n) => n + 1);
      } else {
        announceSignedIn();
      }
      return true;
    } catch (failure) {
      const throttled = failure instanceof ApiError && failure.status === 429;
      setError(throttled ? TOO_MANY_TRIES : SIGN_IN_FAILED);
      return false;
    } finally {
      setSubmitting(false);
    }
  }, []);

  return {
    expired,
    reason,
    error,
    submitting,
    signIn,
    name: identity?.name ?? null,
    role: identity?.role ?? null,
    person,
  };
}
