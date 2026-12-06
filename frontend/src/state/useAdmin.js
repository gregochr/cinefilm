import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, announceLibraryChanged } from '../api/client.js';
import { adminApi } from '../api/resources.js';
import { isBareScanLock, lockText } from './lockText.js';
import { creditsFinishedText } from './plexCreditsFormat.js';
import { useResource } from './useResource.js';

/** How often the Library scan panel asks for progress while a scan runs. */
export const SCAN_POLL_MS = 1500;

/** How often the Library scan panel looks again when nothing is running, to notice a job that starts. */
export const SCAN_IDLE_POLL_MS = 60000;

/** How often the Plex import panel looks again while Plex is not reachable. */
export const PLEX_RECHECK_MS = 30000;

/**
 * Announces `cinefilm:library-changed` when a run's last-finished time changes after one was already seen. Going by
 * that rather than by watching `running` flip means a scan or import that starts and ends between two polls is
 * still announced; the first status loaded announces nothing. `finishedAt` is undefined until a status has loaded.
 */
function useAnnounceWhenFinished(finishedAt) {
  const seen = useRef(undefined);
  useEffect(() => {
    // `finishedAt` is undefined only until the first status has loaded (a loaded resource keeps its data), and the
    // effect runs only when it changes, so `seen` is undefined exactly for that first status and never equals the new value.
    if (seen.current !== undefined) announceLibraryChanged();
    seen.current = finishedAt;
  }, [finishedAt]);
}

/**
 * The Library scan panel: status and counts, polled while a scan or a ratings refresh runs, plus "Scan now" and
 * "Refresh ratings". Starting either while one is already running (409) is not an error: the panel just shows it
 * running. It looks again every minute when nothing runs, so a job that starts in the background is noticed.
 * `visible` (the tab is shown; the UI layer knows) pauses the polling, and a change back to true reads once.
 */
export function useScan(visible = true) {
  const { data, error, loading, reload, refresh } = useResource('admin-scan', (options) =>
    adminApi.scan(options),
  );
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState(null);
  const [ratingsStarting, setRatingsStarting] = useState(false);
  const [ratingsNotice, setRatingsNotice] = useState(null);
  const running = Boolean(data?.running);
  const ratingsRunning = Boolean(data?.ratingsRunning);
  const subtitlesRunning =
    Boolean(data?.openSubtitlesRunning) || Boolean(data?.subtitleChecksRunning);
  useAnnounceWhenFinished(data ? (data.lastScan?.finishedAt ?? null) : undefined);

  const busy = running || ratingsRunning || subtitlesRunning;

  // The same status carries the ratings refresh and the subtitle jobs, so one poll follows whichever is running.
  // With none running it looks again every minute, so a job that starts in the background (the nightly scan, the
  // 06:00 subtitle search) is noticed. Each answer arms the next look, so requests never overlap; a hidden tab
  // does not poll.
  useEffect(() => {
    if (!visible) return undefined;
    const id = setTimeout(refresh, busy ? SCAN_POLL_MS : SCAN_IDLE_POLL_MS);
    return () => clearTimeout(id);
  }, [visible, busy, data, error, refresh]);

  // Coming back to a hidden tab reads the status once at once: it may be long out of date.
  const wasHidden = useRef(false);
  useEffect(() => {
    if (!visible) {
      wasHidden.current = true;
    } else if (wasHidden.current) {
      // Stryker disable next-line BooleanLiteral: the effect runs only when `visible` changes (refresh never does), and every run with it false sets the flag again before the next run with it true
      wasHidden.current = false;
      refresh();
    }
  }, [visible, refresh]);

  // One request at a time per button: a second press while one is in flight does nothing (the buttons stay focusable,
  // `aria-disabled`, so the guard here is what stops the request).
  const ratingsInFlight = useRef(false);
  const scanInFlight = useRef(false);

  const refreshRatings = useCallback(
    async () => {
      if (ratingsInFlight.current) return;
      ratingsInFlight.current = true;
      setRatingsStarting(true);
      setRatingsNotice(null);
      try {
        await adminApi.startRatingsRefresh();
      } catch (failure) {
        setRatingsNotice(
          failure instanceof ApiError && failure.status === 409
            ? 'A ratings refresh is already running.'
            : 'Could not start the ratings refresh.',
        );
      } finally {
        ratingsInFlight.current = false;
        setRatingsStarting(false);
        reload();
      }
    },
    // Stryker disable next-line ArrayDeclaration: reload is the resource's reload, a useCallback with no dependencies, so it never changes and an empty list makes the same callback
    [reload],
  );

  // Resolves true when a scan is running because of this press (started, or already running: a bare 409), false when it could
  // not be started, and undefined when a press was ignored because one is already in flight.
  const startScan = useCallback(
    async () => {
      if (scanInFlight.current) return undefined;
      scanInFlight.current = true;
      setStarting(true);
      setNotice(null);
      let running = true;
      try {
        await adminApi.startScan();
      } catch (failure) {
        const refused = failure instanceof ApiError && failure.status === 409;
        // A 409 is "a scan is already running" only when the server says no more than that; any other lock text (an
        // import, a subtitle change...) means this scan was refused, and says so.
        const already = refused && isBareScanLock(failure);
        running = already;
        if (already) setNotice('A scan is already running.');
        else
          setNotice(
            refused ? lockText(failure, 'Could not start the scan.') : 'Could not start the scan.',
          );
      } finally {
        scanInFlight.current = false;
        setStarting(false);
        reload();
      }
      return running;
    },
    // Stryker disable next-line ArrayDeclaration: reload is the resource's reload, a useCallback with no dependencies, so it never changes and an empty list makes the same callback
    [reload],
  );

  return {
    scan: data,
    error,
    loading,
    starting,
    notice,
    startScan,
    ratingsStarting,
    ratingsNotice,
    refreshRatings,
    reload,
  };
}

/** Films needing attention. `version` changes when a scan finishes, so the list refreshes. */
export function useAttention(version) {
  return useResource(`admin-attention:${version}`, (options) => adminApi.attention(options));
}

/** What the last finished scan changed. `version` changes when a scan or import finishes, so the report refreshes. */
export function useGroupingReport(version) {
  return useResource(`admin-grouping:${version}`, (options) => adminApi.groupingReport(options));
}

/** What a refused Plex import says when the server names nothing (or only the bare scan line). */
const PLEX_BUSY = 'A scan or import is already running, or no scan has finished yet.';

/**
 * The Plex import panel: status, polled while an import runs, plus "Import from Plex". Starting while a scan or
 * import already runs (409) is not an error: the notice says why, and the panel shows whichever is running.
 */
export function usePlexImport() {
  const { data, error, loading, reload } = useResource('admin-plex', (options) =>
    adminApi.plex(options),
  );
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState(null);
  const running = Boolean(data?.running);
  useAnnounceWhenFinished(data ? (data.lastImport?.finishedAt ?? null) : undefined);

  // Poll quickly while an import runs, and slowly while Plex cannot be reached, so the panel recovers by itself.
  const unreachable = Boolean(data?.configured) && !running && !data.reachable;
  useEffect(() => {
    if (!running && !unreachable) return undefined;
    const id = setTimeout(reload, running ? SCAN_POLL_MS : PLEX_RECHECK_MS);
    return () => clearTimeout(id);
  }, [running, unreachable, data, error, reload]);

  const importInFlight = useRef(false);
  const startImport = useCallback(
    async () => {
      if (importInFlight.current) return;
      importInFlight.current = true;
      setStarting(true);
      setNotice(null);
      try {
        await adminApi.startPlexImport();
      } catch (failure) {
        setNotice(
          failure instanceof ApiError && failure.status === 409
            ? lockText(failure, PLEX_BUSY)
            : 'Could not start the import.',
        );
      } finally {
        importInFlight.current = false;
        setStarting(false);
        reload();
      }
    },
    // Stryker disable next-line ArrayDeclaration: reload is the resource's reload, a useCallback with no dependencies, so it never changes and an empty list makes the same callback
    [reload],
  );

  return { plex: data, error, loading, starting, notice, startImport, reload };
}

/** A status read that has not answered by now ends as an error, so a dead connection cannot freeze the block. */
export const CREDITS_READ_TIMEOUT_MS = 10000;

/** One status read, ended with an error after `CREDITS_READ_TIMEOUT_MS`; `outer` (the resource's signal) aborts it. */
function readCreditsStatus(outer) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    if (outer.aborted) controller.abort();
    else {
      // Stryker disable next-line ObjectLiteral,BooleanLiteral: an abort event fires once per signal, so listening once or for ever runs the listener the same once
      outer.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const timeout = setTimeout(() => {
      controller.abort();
      reject(new Error('The credits import status did not answer in time'));
    }, CREDITS_READ_TIMEOUT_MS);
    adminApi
      .plexCredits({ signal: controller.signal })
      .then(resolve, reject)
      .finally(() => clearTimeout(timeout));
  });
}

/**
 * The "Import credits from Plex" block: status, polled while an import runs, plus the start. Starting while one already
 * runs (409) is not an error: the notice says so and the block shows the running import. A second click while a start
 * is in flight is ignored.
 *
 * Every status read is stamped with its call number. The start's 202 carries the new status and is shown until the
 * answer to a read called after the start arrives (the one the start issues itself), so a failing read right after the
 * start still shows the import running, and a read called before the start can never replace it.
 *
 * The poll is the quiet `refresh`, which keeps an error on screen until a read answers. Its timer is armed only when
 * a status is running and no read is in flight (a read is in flight from the moment any is issued until it answers,
 * and while `loading`), and is cleared whenever a read is issued, so a read is never aborted by the next.
 *
 * A read that hangs (no timeout in the client) is ended with an error after `CREDITS_READ_TIMEOUT_MS`, which clears
 * its in-flight mark, shows the refresh error with "Check again", and lets the poll go on. `checking` is true from
 * "Check again" until a read answers (or fails).
 *
 * `announcement` is the sentence to put in a live region when a run finishes while the block is open (never for the
 * first status loaded). It is emptied first and written on the next tick, so a repeat of the same words is heard
 * again, and it is emptied while a run is going.
 */
export function usePlexCreditsImport() {
  const calls = useRef(0);
  const { data, error, loading, refresh } = useResource('admin-plex-credits', (options) => {
    calls.current += 1;
    const read = calls.current;
    return readCreditsStatus(options.signal)
      .then((status) => ({ ...status, read }))
      .finally(() => {
        // A read's settling (an answer, a failure, its timeout or its abort) ends the in-flight mark.
        readInFlight.current = false;
      });
  });
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState(null);
  const [started, setStarted] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [checking, setChecking] = useState(false);
  const startedRef = useRef(false);
  const seenFinished = useRef(undefined);
  const timer = useRef(null);
  // Stryker disable next-line BooleanLiteral: the first read settles (which sets it false) before a status exists that could arm the poll, and `loading` holds the poll back until then
  const readInFlight = useRef(false);
  const credits = started && !(data && data.read > started.afterRead) ? started.status : data;
  const lastImport = useRef(null);
  lastImport.current = credits?.lastImport;
  const running = Boolean(credits?.running);
  const runningRef = useRef(false);
  runningRef.current = running;
  const finishedAt = credits ? (credits.lastImport?.finishedAt ?? null) : undefined;
  useAnnounceWhenFinished(data ? (data.lastImport?.finishedAt ?? null) : undefined);

  useEffect(() => {
    // `finishedAt` is undefined only until the first status has loaded (a status, once shown, is never taken back), and
    // this effect runs only when it changes, so `before` is undefined exactly for that first status and never equals it.
    const before = seenFinished.current;
    seenFinished.current = finishedAt;
    if (before === undefined || finishedAt === null) return undefined;
    setAnnouncement('');
    // A status that is running (a start's answer carrying the last run's end, say) is not a finish to announce, and a
    // run that begins before the timer fires must not get the sentence beside "Importing credits…".
    if (runningRef.current) return undefined;
    const id = setTimeout(() => {
      if (!runningRef.current) setAnnouncement(creditsFinishedText(lastImport.current));
    }, 0);
    return () => clearTimeout(id);
  }, [finishedAt]);

  useEffect(() => {
    if (running) setAnnouncement('');
  }, [running]);

  const look = useCallback(
    (read) => {
      clearTimeout(timer.current);
      readInFlight.current = true;
      read();
    },
    // Stryker disable next-line ArrayDeclaration: a constant extra dependency changes nothing, the callback is still made once
    [],
  );

  useEffect(() => {
    if (!running || loading || readInFlight.current) return undefined;
    timer.current = setTimeout(() => look(refresh), SCAN_POLL_MS);
    return () => clearTimeout(timer.current);
  }, [running, data, error, loading, look, refresh]);

  // "Check again" looks quietly, so the button the user just pressed (and its alert) stay where they are.
  const checkAgain = useCallback(
    () => {
      setChecking(true);
      look(refresh);
    },
    // Stryker disable next-line ArrayDeclaration: look is a useCallback with no dependencies and refresh the resource's, so neither ever changes and an empty list makes the same callback
    [look, refresh],
  );
  useEffect(() => {
    setChecking(false);
  }, [data, error]);

  const startImport = useCallback(
    async () => {
      if (startedRef.current) return;
      startedRef.current = true;
      setStarting(true);
      setNotice(null);
      try {
        const status = await adminApi.startPlexCreditsImport();
        if (status) setStarted({ status, afterRead: calls.current });
      } catch (failure) {
        setNotice(
          failure instanceof ApiError && failure.status === 409
            ? failure.body?.error || 'A credits import is already running.'
            : 'Could not start the credits import.',
        );
      } finally {
        startedRef.current = false;
        setStarting(false);
        look(refresh);
      }
    },
    // Stryker disable next-line ArrayDeclaration: look is a useCallback with no dependencies and refresh the resource's, so neither ever changes and an empty list makes the same callback
    [look, refresh],
  );

  return {
    credits,
    error,
    loading,
    starting,
    notice,
    announcement,
    checking,
    startImport,
    reload: checkAgain,
  };
}
