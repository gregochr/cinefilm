import { useCallback, useRef, useState } from 'react';
import { adminApi } from '../api/resources.js';
import { deleteFailure } from './playbackViewings.js';

/**
 * The playback delete write: `run(playbackId)` deletes one part of a viewing. One at a time on the whole list: a press
 * while one is in flight does nothing and resolves `{ ignored: true }`. A write is never aborted (the server may already
 * have made it); it resolves `{ ok: true }` or `{ ok: false, failure }` (`deleteFailure`, with the `id` it was for), and
 * the failure is kept until `clearFailure` or the next write.
 */
export function usePlaybackDelete() {
  const [state, setState] = useState({ busy: false, failure: null });
  const inFlight = useRef(false);

  const run = useCallback(async (playbackId) => {
    if (inFlight.current) return { ignored: true };
    inFlight.current = true;
    setState({ busy: true, failure: null });
    try {
      await adminApi.deletePlayback(playbackId);
      setState({ busy: false, failure: null });
      return { ok: true };
    } catch (error) {
      const failure = { id: playbackId, ...deleteFailure(error) };
      setState({ busy: false, failure });
      return { ok: false, failure };
    } finally {
      inFlight.current = false;
    }
  }, []);

  const clearFailure = useCallback(
    () => setState((s) => (s.failure ? { ...s, failure: null } : s)),
    [],
  );
  return { busy: state.busy, failure: state.failure, run, clearFailure };
}
