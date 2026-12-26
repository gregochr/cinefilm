import { useCallback, useEffect, useState } from 'react';
import { viewersApi } from '../api/resources.js';
import { withTimeout } from '../api/timeout.js';

/**
 * What one viewer has watched: `{ films, total, error, retry }`, `films` null until the first answer. It is read when
 * first used, on `retry` and when `signedIn` changes. A read with no answer in time is aborted and counts as failed;
 * one still running when its user goes is aborted and not heard.
 */
export function useActivity(id, signedIn) {
  const [state, setState] = useState({ films: null, total: 0, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let wanted = true;
    setState((s) => ({ ...s, error: null }));
    withTimeout((late) => {
      late.addEventListener('abort', () => controller.abort());
      return viewersApi.activity(id, { signal: controller.signal });
    }).then(
      ({ films, total }) => {
        if (wanted) setState({ films, total, error: null });
      },
      (error) => {
        if (wanted) setState((s) => ({ ...s, error }));
      },
    );
    return () => {
      wanted = false;
      controller.abort();
    };
  }, [id, signedIn, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
