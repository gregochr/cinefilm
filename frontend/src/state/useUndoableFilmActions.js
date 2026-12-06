import { useCallback, useEffect, useRef, useState } from 'react';
import { editionsApi } from '../api/resources.js';

/** How long the Undo pill stays up; the action is already committed by then. */
export const UNDO_MS = 8000;

/**
 * The optimistic core shared by every list that offers Remove from Continue watching and Mark as watched: it knows
 * nothing about the list. `begin(kind, film, change, restore)` calls `change()` (the caller's local change), starts the
 * request and makes it the single undoable action (the latest) for `UNDO_MS`. `restore()` puts the local change back;
 * it runs when the request fails (unless something newer has happened to that film) and on Undo. Callers keep
 * `restore` independent of what else changed since, for example by using functional state updates.
 *
 * Requests for one edition are serialised (each starts after the previous one settled), so a quick Remove, Undo,
 * Remove reaches the server in that order. `reload` is called if an Undo cannot be sent, to resynchronise with the
 * server. `onRollback(film)` is called after a failed request has been restored. `begin` returns false (and
 * changes nothing) when the film has no edition to act on. `undo()` resolves to 'done' once the server has reversed
 * the action, 'failed' when the reversal could not be sent (the list is then read again) and 'none' when there was
 * nothing to undo. `meta` (optional) is spread onto the `action` entry; `meta.onCommitted()` is called when the request succeeded and nothing newer has happened to the film.
 */
export function useUndoableFilmActions(reload, onRollback) {
  const [action, setAction] = useState(null);
  const current = useRef(null);
  const timer = useRef(null);
  const chains = useRef(new Map());
  const rolledBack = useRef(onRollback);
  const resyncing = useRef(new Set()); // editions waiting to reload
  const versions = useRef(new Map()); // film id -> bumped by every action and Undo on it

  useEffect(() => {
    rolledBack.current = onRollback;
  });
  useEffect(
    () => () => clearTimeout(timer.current),
    // Stryker disable next-line ArrayDeclaration: a constant extra dependency changes nothing, the effect still runs once per mount
    [],
  );

  const enqueue = useCallback(
    (editionId, run) => {
      const tail = chains.current.get(editionId) ?? Promise.resolve();
      const result = tail.then(run);
      chains.current.set(
        editionId,
        result.catch(() => {}),
      );
      return result;
    },
    // Stryker disable next-line ArrayDeclaration: a constant extra dependency changes nothing, the callback is still made once
    [],
  );

  const bump = useCallback(
    (filmId) => {
      // Stryker disable next-line ArithmeticOperator: a version is only compared for equality with the film's newest one, and counting down gives every bump a number no earlier one had, as counting up does
      const next = (versions.current.get(filmId) ?? 0) + 1;
      versions.current.set(filmId, next);
      return next;
    },
    // Stryker disable next-line ArrayDeclaration: a constant extra dependency changes nothing, the callback is still made once
    [],
  );

  const clearAction = useCallback(
    (entry) => {
      if (current.current !== entry) return;
      current.current = null;
      // Stryker disable next-line CallExpression: the timer's own callback is clearAction(entry), which returns at once for an entry that is no longer the current one, so a timer left running changes nothing
      clearTimeout(timer.current);
      setAction(null);
    },
    // Stryker disable next-line ArrayDeclaration: a constant extra dependency changes nothing, the callback is still made once
    [],
  );

  // Reads the list again after everything queued for the edition has settled, so the answer includes the newer
  // requests. Several failures on one edition wait for one reload.
  const resync = useCallback(
    (editionId) => {
      if (resyncing.current.has(editionId)) return;
      resyncing.current.add(editionId);
      const drain = () => {
        const tail = chains.current.get(editionId);
        tail.then(() => {
          if (chains.current.get(editionId) !== tail) {
            drain(); // more was queued meanwhile
            return;
          }
          resyncing.current.delete(editionId);
          reload();
        });
      };
      drain();
    },
    [reload],
  );

  const begin = useCallback(
    (kind, film, change, restore, meta) => {
      const editionId = film.progress?.editionId;
      if (!editionId) return false;
      const entry = { ...meta, kind, film, editionId, restore, version: bump(film.id) };
      change();
      const call =
        kind === 'remove'
          ? () => editionsApi.setHiddenFromContinueWatching(editionId, true)
          : () => editionsApi.setWatched(editionId, true);
      entry.call = enqueue(editionId, call);
      entry.call.then(
        () => {
          // Committed, and nothing newer has happened to this film since.
          if (versions.current.get(film.id) === entry.version) entry.onCommitted?.();
        },
        () => {}, // the failure is handled below
      );
      entry.call.catch(() => {
        clearAction(entry);
        // Only roll back if nothing newer has happened to this film since (Undo, another action). Otherwise
        // the local state no longer matches the server for this film, so read it again once its queue is empty.
        if (versions.current.get(film.id) !== entry.version) {
          resync(editionId);
          return;
        }
        restore();
        rolledBack.current?.(film);
      });
      current.current = entry;
      setAction(entry);
      // Stryker disable next-line CallExpression: the timer of the action this one replaces only calls clearAction(entry) for that older entry, which returns at once as it is no longer the current one
      clearTimeout(timer.current);
      timer.current = setTimeout(() => clearAction(entry), UNDO_MS);
      return true;
    },
    [clearAction, enqueue, bump, resync],
  );

  const undo = useCallback(async () => {
    const entry = current.current;
    if (!entry) return 'none';
    clearAction(entry);
    bump(entry.film.id);
    entry.restore();
    try {
      await enqueue(entry.editionId, async () => {
        let result;
        try {
          result = await entry.call;
        } catch {
          return; // the original failed and has already been rolled back
        }
        if (entry.kind === 'remove') {
          await editionsApi.setHiddenFromContinueWatching(entry.editionId, false);
        } else {
          await editionsApi.restoreState(entry.editionId, result.previous);
        }
      });
      return 'done';
    } catch {
      reload();
      return 'failed';
    }
  }, [clearAction, reload, enqueue, bump]);

  return { action, begin, undo };
}
