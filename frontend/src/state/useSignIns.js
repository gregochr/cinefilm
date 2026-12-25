import { useCallback, useEffect, useRef, useState } from 'react';
import { viewersApi } from '../api/resources.js';
import { withTimeout } from '../api/timeout.js';

export const SIGN_IN_PAGE = 20;

// The log's rows carry no id: one is told from another by all it says.
const keyOf = (row) => JSON.stringify([row.at, row.outcome, row.address, row.userAgent]);

const EMPTY = { rows: null, end: 0, total: 0, busy: true, error: null, note: null };

/**
 * One log of sign-ins, newest first: a viewer's (`id`), or the tries that are no viewer's (no `id`). Use one instance
 * for one `id` (key the component by it), so rows are never shown under another name.
 *
 * The server pages by position, and rows that arrive meanwhile push the others down. So "more" reads the page the last
 * shown row was on again, with the next one, and carries on from that row: nothing is repeated or skipped. When the row
 * is not there any more (20 or more new ones, or it has been trimmed) the list starts again from the newest and says
 * so (`note` is `restarted`); `newer` says rows have arrived above the ones shown. `refresh` reads from the top; a
 * changed `signedIn` count does too. A read with no answer in time (a link can stall without failing) is aborted and
 * counts as failed, so that it can be asked again.
 */
export function useSignIns(id, signedIn) {
  const [state, setState] = useState(EMPTY);
  const request = useRef(null);
  // What the next "more" starts from: the rows, the last one's position plus one, and the first total.
  const read = useRef(EMPTY);

  const run = useCallback(async (work) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState((s) => ({ ...s, busy: true, error: null }));
    try {
      const next = await withTimeout((late) => {
        late.addEventListener('abort', () => controller.abort());
        return work(controller.signal);
      });
      if (controller.signal.aborted) return;
      read.current = next;
      setState(next);
    } catch (error) {
      // The newest read's failure only: one given up for time is aborted too, and must still be told.
      if (request.current === controller) setState((s) => ({ ...s, busy: false, error }));
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, []);

  const page = useCallback(
    (number, signal) => viewersApi.signIns(id, { page: number, size: SIGN_IN_PAGE }, { signal }),
    [id],
  );

  const top = useCallback(
    async (signal, note) => {
      const { events, total } = await page(0, signal);
      return {
        rows: events,
        end: events.length,
        first: total,
        total,
        busy: false,
        error: null,
        note,
      };
    },
    [page],
  );

  const refresh = useCallback(() => run((signal) => top(signal, null)), [run, top]);

  const more = useCallback(() => {
    // One read at a time: a second press while it runs does nothing.
    if (request.current) return;
    run(async (signal) => {
      const { rows, end, first } = read.current;
      const from = Math.max(1, Math.floor(end / SIGN_IN_PAGE));
      const [a, b] = await Promise.all([page(from - 1, signal), page(from, signal)]);
      const window = [...a.events, ...b.events];
      const last = keyOf(rows[rows.length - 1]);
      const at = window.findIndex((row) => keyOf(row) === last);
      if (at < 0) return top(signal, 'restarted');
      const seen = new Set(rows.map(keyOf));
      // The two pages are two reads: a row pushed from one to the other between them is in both.
      const older = window.slice(at + 1).filter((row) => {
        const key = keyOf(row);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      // Rows above the last one shown push it down. The total alone misses them once the server's cap holds it still.
      const moved = (from - 1) * SIGN_IN_PAGE + at > end - 1;
      const newer = moved || b.total > first || read.current.note === 'newer';
      return {
        rows: [...rows, ...older],
        end: (from - 1) * SIGN_IN_PAGE + window.length,
        first,
        total: b.total,
        busy: false,
        error: null,
        note: newer ? 'newer' : null,
      };
    });
  }, [run, page, top]);

  useEffect(() => {
    refresh();
    return () => request.current?.abort();
  }, [refresh, signedIn]);

  const { rows, end, total, busy, error, note } = state;
  return { rows, total, busy, error, note, hasMore: rows !== null && end < total, more, refresh };
}
