import { useCallback, useRef, useState } from 'react';
import { viewersApi } from '../api/resources.js';
import { withTimeout } from '../api/timeout.js';
import { useResource } from './useResource.js';
import { writeFailure } from './viewers.js';

/**
 * The viewers, by name. `people` is null until the first answer. It is read again when `written` (the count of writes
 * settled) changes; an older read's answer is then dropped. A read with no answer is given up, so it can be retried.
 */
export function useViewers(written = 0) {
  const { data, loading, error, reload } = useResource(`admin-people:${written}`, () =>
    withTimeout((signal) => viewersApi.list({ signal })),
  );
  return { people: data?.people ?? null, loading, error, reload };
}

/**
 * The People page's writes, one at a time. `run(id, action, name, send)` does nothing while another is in flight
 * (`{ ignored: true }`); else it resolves `{ ok: true, value }` or `{ ok: false, failure }`. A write with no answer in time
 * (a link can stall without failing) is aborted through `send(signal)`, counts as lost, and is not heard again.
 * `value` is handed to the caller and not kept here: it may hold a password. `failure` (with its `id` and `action`)
 * stays until the next write or `clearFailure`. `done` counts the writes that have settled, whatever came of them.
 */
export function useViewerWrites() {
  const [state, setState] = useState({ busy: null, failure: null, done: 0 });
  const inFlight = useRef(false);

  const run = useCallback(async (id, action, name, send) => {
    if (inFlight.current) return { ignored: true };
    inFlight.current = true;
    setState((s) => ({ ...s, busy: { id, action }, failure: null }));
    try {
      const value = await withTimeout(send);
      setState((s) => ({ busy: null, failure: null, done: s.done + 1 }));
      return { ok: true, value };
    } catch (error) {
      const failure = { id, action, ...writeFailure(error, action, name) };
      setState((s) => ({ busy: null, failure, done: s.done + 1 }));
      return { ok: false, failure };
    } finally {
      inFlight.current = false;
    }
  }, []);

  const clearFailure = useCallback(
    () => setState((s) => (s.failure ? { ...s, failure: null } : s)),
    [],
  );
  return { ...state, run, clearFailure };
}
