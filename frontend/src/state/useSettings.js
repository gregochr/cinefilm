import { useCallback, useEffect, useRef, useState } from 'react';
import { settingsApi } from '../api/resources.js';
import { settingsPage } from './adminCopy.js';
import { useResource } from './useResource.js';

export const MIN_MINUTES = 0;
export const MAX_MINUTES = 30;
export const RANGE_ERROR = `Enter a whole number of minutes from ${MIN_MINUTES} to ${MAX_MINUTES}.`;

/** The minutes a typed value stands for, or null when it is not a whole number from 0 to 30. */
export function parseMinutes(text) {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  // The digits-only pattern leaves no value below MIN_MINUTES (0), so only the upper bound needs checking.
  const minutes = Number(text);
  return minutes <= MAX_MINUTES ? minutes : null;
}

/** What a failed save says: the server's own `error` text when it sent one, else the generic line. */
export function saveMessage(failure) {
  const text = failure?.body?.error;
  return typeof text === 'string' && text.trim() ? text : settingsPage.saveError;
}

/** "1 film currently in progress", "12 films currently in progress". */
export function describeInProgress(count) {
  return `${count} film${count === 1 ? '' : 's'} currently in progress`;
}

/**
 * The Continue watching setting on Admin: the minimum watch time in minutes and how many films are in progress at
 * it. `commit(text)` (call it on blur or Enter) saves a changed, valid value and sends nothing otherwise. Only the
 * newest save may change what is shown: an older response arriving later is ignored. When the newest save fails
 * the input goes back to the last saved value, and the settings are read again in case an older save did land.
 */
export function useSettings() {
  const {
    data,
    error: loadError,
    loading,
    reload,
  } = useResource('admin-settings', (options) => settingsApi.get(options));
  const [saved, setSaved] = useState(null); // the newest PUT response, over the loaded settings
  const [draft, setDraft] = useState(null); // what is typed, or null to show the saved value
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);
  const latest = useRef(0); // the number of the newest save
  const draftRev = useRef(0); // advanced by every edit, so a save only clears the draft it was made from
  const inFlight = useRef(0);
  const chain = useRef(Promise.resolve()); // saves run one after another, so the server ends on the last one sent
  const intended = useRef(null); // the minutes the server will have once the saves in flight land

  const view = saved ?? data;
  // Settings read from the server are the truth, unless a save is still on its way.
  useEffect(() => {
    if (!data || inFlight.current > 0) return;
    intended.current = data.continueWatchingMinMinutes;
    setSaved(null);
  }, [data]);
  // Stryker disable next-line CallExpression: without the effect (the cleanup below) a save landing after unmount only calls state setters of a component that is gone, which React ignores; nothing a caller can see changes
  useEffect(
    // Stryker disable next-line ArrowFunction,BlockStatement: removing the cleanup only lets a save landing after unmount call state setters of a component that is gone, which React ignores; nothing a caller can see changes
    () => () => {
      // Stryker disable next-line AssignmentOperator: counting down can make `latest` equal an older save's number, but everything that save then does (its state setters and `reload()`) lands on an unmounted component, which React ignores
      latest.current += 1; // nothing that is still in flight may set state after unmount
    },
    // Stryker disable next-line ArrayDeclaration: a constant extra dependency changes nothing, the effect still runs once per mount
    [],
  );

  const edit = useCallback(
    (text) => {
      // Stryker disable next-line AssignmentOperator: the revision is only compared for equality, and counting down changes on every edit just as counting up does
      draftRev.current += 1;
      setDraft(text);
      setError(null);
      setStatus(null);
    },
    // Stryker disable next-line ArrayDeclaration: a constant extra dependency changes nothing, the callback is still made once
    [],
  );

  const commit = useCallback(
    async (text) => {
      if (text === null || !view) return;
      const minutes = parseMinutes(text);
      if (minutes === null) {
        setError(RANGE_ERROR);
        setStatus(null);
        return;
      }
      setError(null);
      if (minutes === intended.current) {
        setDraft(null);
        return;
      }
      const lastSaved = view.continueWatchingMinMinutes;
      intended.current = minutes;
      // Stryker disable next-line AssignmentOperator: the number is only compared for equality with the newest one, and counting down gives each save a different number just as counting up does
      latest.current += 1;
      inFlight.current += 1;
      const mine = latest.current;
      const rev = draftRev.current;
      setStatus(null);
      try {
        const request = chain.current.then(() => settingsApi.update(minutes));
        chain.current = request.catch(() => {});
        const response = await request;
        if (mine !== latest.current) return;
        intended.current = response.continueWatchingMinMinutes;
        setSaved(response);
        if (draftRev.current === rev) setDraft(null); // typing since then stays
        setStatus(settingsPage.saved);
      } catch (failure) {
        if (mine !== latest.current) return;
        intended.current = lastSaved;
        if (draftRev.current === rev) setDraft(null);
        setError(saveMessage(failure));
        reload();
      } finally {
        inFlight.current -= 1;
      }
    },
    [view, reload],
  );

  return { settings: view, loadError, loading, reload, draft, edit, commit, error, status };
}
