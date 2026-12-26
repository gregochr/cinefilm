import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  SESSION_EXPIRED_EVENT,
  announceSessionExpired,
  announceSignedIn,
} from '../api/client.js';
import { sessionApi } from '../api/resources.js';
import { withTimeout } from '../api/timeout.js';
import { changeIdentity, readIdentity } from './identity.js';
import { holdNetworks } from './networks.js';
import { dropSearchIndex } from './searchIndex.js';

/** The pauses before asking again who is signed in when the question got no usable answer; the last one repeats. */
export const STATUS_RETRY_MS = [1000, 2000, 5000, 10000, 30000];
/** A question of who is signed in with no answer for this long counts as unanswered (a dead link hangs). */
export const STATUS_TIMEOUT_MS = 10000;

/** The server's first answer was that nobody is signed in: nothing of anybody's has been loaded. */
const NOBODY = Object.freeze({ nobody: true });

const samePerson = (before, now) => before?.name === now.name && before.role === now.role;

export const SIGN_IN_FAILED = "That name and password didn't work. Try again.";
export const TOO_MANY_TRIES = 'Too many tries. Wait a moment and try again.';

/**
 * Tracks whether the session has expired (any 401 from the API, or an explicit sign-out) and
 * signs in again. Nothing navigates: the route and playback position stay exactly where they
 * were, and resources reload once sign-in succeeds. `reason` is 'expired', 'signed-out', or 'nobody' when this
 * page load has never known a signed-in person (a first visit); the first one recorded wins until the next
 * successful sign-in.
 *
 * `name` and `role` say who is signed in (both null until the server has said, unless the caller already knows and
 * passes `initialIdentity`). When a sign-in is by a different
 * name or role than the one before, everything cached for that person is dropped and `person` goes up: the app
 * then unmounts their screens instead of refreshing them. Someone never learned counts as different.
 *
 * `askAgain()` asks at once if the question of who is signed in is still open (the link came back).
 */
export function useSession(initialIdentity = null) {
  const [expired, setExpired] = useState(false);
  const expiredRef = useRef(false);
  const [reason, setReason] = useState('expired');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [identity, setIdentity] = useState(initialIdentity);
  const [person, setPerson] = useState(0);
  // The last person known. It outlives an expiry, so the next sign-in can be compared with it. Null: never learned.
  const known = useRef(initialIdentity);
  // The question in progress: `{ stop, now }`.
  const question = useRef(null);

  useEffect(() => {
    const onExpired = (event) => {
      // Polling 401s after a sign-out must not flip the copy back to "expired".
      // Judged here, not by the status answer: a page's own 401 can come before it.
      if (!expiredRef.current) {
        const nobodyKnown = known.current === null || known.current === NOBODY;
        setReason(event.detail?.reason ?? (nobodyKnown ? 'nobody' : 'expired'));
      }
      expiredRef.current = true;
      setExpired(true);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  /** Somebody else has the session: the screens of the person before are unmounted, not told to refresh. */
  const leave = useCallback(() => {
    changeIdentity();
    setPerson((n) => n + 1);
  }, []);

  const signedIn = useCallback(() => {
    expiredRef.current = false;
    setExpired(false);
    setReason('expired');
  }, []);

  // Asks who is signed in until there is an answer.
  const ask = useCallback(() => {
    let attempt = null;
    let timer = null;
    let tries = 0;
    let missed = false;
    let done = false;

    const answered = (answer) => {
      done = true;
      if (answer.authenticated === false) {
        if (known.current === null && !missed) known.current = NOBODY;
        announceSessionExpired();
        return;
      }
      known.current = readIdentity(answer);
      holdNetworks(known.current);
      setIdentity(known.current);
    };

    const send = async () => {
      const mine = new AbortController();
      attempt = mine;
      let answer = null;
      try {
        answer = await withTimeout((late) => {
          late.addEventListener('abort', () => mine.abort());
          return sessionApi.status({ signal: mine.signal });
        }, STATUS_TIMEOUT_MS);
      } catch (failure) {
        // Signed out is a 401 (`{ authenticated: false }`); no answer at all is asked again.
        if (failure instanceof ApiError && failure.status === 401)
          answer = { authenticated: false };
      }
      if (done || attempt !== mine) return;
      if (typeof answer?.authenticated === 'boolean') {
        answered(answer);
        return;
      }
      missed = true;
      const pause = STATUS_RETRY_MS[Math.min(tries, STATUS_RETRY_MS.length - 1)];
      tries += 1;
      timer = setTimeout(send, pause);
    };

    question.current = {
      stop() {
        done = true;
        clearTimeout(timer);
        attempt.abort();
      },
      now() {
        if (done) return;
        missed = true;
        clearTimeout(timer);
        attempt.abort();
        void send();
      },
    };
    void send();
  }, []);

  useEffect(() => {
    ask();
    return () => question.current.stop();
  }, [ask]);

  const askAgain = useCallback(() => question.current?.now(), []);

  const signIn = useCallback(
    async (name, password) => {
      setSubmitting(true);
      setError(null);
      try {
        const answer = await sessionApi.signIn(name, password);
        question.current?.stop(); // this answer is the newer one
        const previous = known.current;
        const next = readIdentity(answer);
        known.current = next;
        const same = samePerson(previous, next);
        // The browse cache is already empty: a sign-in is a change like any other (`resourceCache.js`). The search index,
        // stored copy included, is kept only when it is known to be this person's.
        if (!same) dropSearchIndex();
        // Before anything of theirs mounts or hears of the sign-in: the network answers kept here may be another's.
        // After the drop above, which frees the room a full storage needs to record whose they are.
        holdNetworks(next);
        setIdentity(next);
        signedIn();
        if (previous !== NOBODY && !same) leave();
        else announceSignedIn();
        return true;
      } catch (failure) {
        const throttled = failure instanceof ApiError && failure.status === 429;
        setError(throttled ? TOO_MANY_TRIES : SIGN_IN_FAILED);
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [leave, signedIn],
  );

  return {
    expired,
    reason,
    error,
    submitting,
    signIn,
    askAgain,
    name: identity?.name ?? null,
    role: identity?.role ?? null,
    person,
  };
}
