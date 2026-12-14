// The bank's front (outside-bank-plan.md, decisions 4, 7 and 8): the bank's own fetcher of film ahead. One request
// at a time, in film order, one segment each into the store. The server has one playhead per session and restarts
// its encoder for any request behind or far beyond it, so the front never asks out of order and never asks twice
// at once. No hls.js, no JSX: `fetch` and the clock are passed in.
import { NO_PROGRESS_MS } from './noProgressLoader.js';
import { RECONNECT_MS } from './reconnect.js';
import { fragmentKbps } from './throughput.js';

export const FRONT_MAX_HEIGHT = 480;
export const FIRST_BYTE_MS = 10000;
export const NETWORK_RETRY_MS = 2000;
export const RETRY_AFTER_CAP_MS = 5000;
export const WINDOW_S = 60;
// A held-film upgrade fetch (held-upgrade-plan.md, decision 2) waits out 503s with Retry-After for at most this long
// per segment, counted from the segment's first attempt.
export const UPGRADE_RETRY_S = 60;

const CANCELLED = { outcome: 'cancelled' };

// The cause an attempt's outcome is reported under (`onAttempt`).
function causeOf(res) {
  if (res.outcome === 'ok') return 'completed';
  if (res.outcome === 'timeout') return 'timeout';
  if (res.outcome !== 'status') return 'failure';
  if (res.status !== 503) return 'failure';
  return res.retryAfter > 0 ? 'retry-after' : 'pause';
}

// A throw from a caller's callback that must not unwind the front's own work: reported after it, as an uncaught error.
function surface(error) {
  queueMicrotask(() => {
    throw error;
  });
}

export function parsePlaylist(text, playlistUrl) {
  const base = new URL(playlistUrl, globalThis.location.href);
  const segments = new Map();
  let seq = 0;
  let start = 0;
  let duration = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      seq = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length));
    } else if (line.startsWith('#EXTINF:')) {
      duration = Number.parseFloat(line.slice('#EXTINF:'.length));
    } else if (line !== '' && !line.startsWith('#') && duration !== null) {
      segments.set(seq, { url: new URL(line, base).href, start, end: start + duration });
      seq += 1;
      start += duration;
      duration = null;
    }
  }
  return segments;
}

/**
 * `rungs` are `{ id, height, kbps, playlistUrl }`; the front uses those up to 480p. `bank` is a segment bank.
 * `onThroughput(kbps)` follows each completed fetch; `onStopped()` a 410, `onSessionLost()` a 404.
 * `onFetched({ rung, rate, film, w, d, bytes })`, optional, follows each completed in-order fetch with the window's own
 * entry (`rate` the rung's kbit/s) and the bytes fetched.
 * `onAttempt(report)`, optional, hears every network attempt at a segment (a boundary copy and an out-of-order fetch
 * included; a playlist is not film), once, as it ends, in the shape of `attemptLoader.js`
 * (gearing-plan.md, decision 2): `{ startMs, endMs, waitS, transferS, bytes, cause, generation }`, the wait to the
 * first byte (the whole attempt when none came) and the transfer split. `cause` is `completed`, `timeout`, `failure`
 * (a network error, or any answer but a 503), `retry-after` (a 503 with Retry-After: the encoder after a start or
 * seek), `pause` (a plain 503: the front pauses), `abandoned` (the gear gave a slow fetch up: `abandon()` then a start)
 * or `aborted` (a position change, a stop, a boundary copy giving
 * way). Only the first three, with `abandoned`, are evidence of the link (`linkSupply.js`); a retry wait or a pause
 * is idle time between attempts and is reported as no attempt at all. `generation()` is stamped on each attempt
 * (`networkGeneration`). This feeds nothing the link window `w` and `window()` read: they are as they were.
 * Calls: `arm()` fetches the playlists; `start({ seq, rung })` begins fetching at `seq`; `movePast(seq)` says
 * film up to and including `seq` is held or asked for elsewhere; `update({ filmAhead, need })` tells it the film
 * ahead of the playhead and the need F (call it again as the bank drops film, for the limit); `setRung(id)`
 * applies from the next fetch; `serverAnswered()` says a request elsewhere had a successful answer; `window()` is
 * decision 7's measurement; `stop()` ends everything.
 *
 * The upgrade path (held-upgrade-plan.md, decisions 2 and 5): the bank fetches film it already holds again, at a
 * better rung, in spare link time. It is separate from everything above: its own request and state, outside `current`,
 * `busy`, `flights`, `next`, `lockedRung`, `filmAhead`, `entries`, `answer()`, `window()`, `onAttempt` and
 * `onThroughput`, so `position()`, `window()`, `inFlight()` and `fetching()` never see it. Its collaborators are
 * passed in; this file imports no decision from the engine or the store.
 * - `startUpgrade({ segments, onLanded, shouldContinue, onEnded })` begins a pass and returns true; false (and
 *   nothing started) when a pass is already active (one at a time: a second is refused, not a replacement), the front
 *   is not armed, is stopped, finishing or paused (a pause is the front waiting out a problem, not spare link time), or has a fetch in flight or a retry pending (the ordinary path goes
 *   first). `segments` is `[{ seq, url, probe? }]`, fetched one at a time in that order (a `probe` is a start-cut
 *   copy: the caller holds it aside). `onLanded(seq, bytes, timings)` hears each segment whole, `timings` being
 *   `{ start, first, end, attempts, saw503, probe }` (`start` the first attempt's, kept across 503 retries; `first`
 *   and `end` the successful attempt's), and returns true if the caller stored it (false ends the pass).
 *   `shouldContinue(figures)` is the gate, run after each landed segment but the last (false ends the pass).
 *   `figures` is `{ landed, bytes, retried, startedAt, wallMs, timings: [timings] }`. `onEnded(reason, figures)` is
 *   called exactly once: reason `done`, `not-stored`, `gate`, `network`, `timeout`, `status`, `unavailable` (a plain
 *   503), `retry-limit` (UPGRADE_RETRY_S spent), `session-lost` (404), `stopped` (410), or the reason given to
 *   `cancelUpgrade`, or `error` when `onLanded` or `shouldContinue` threw (the error is `onEnded`'s third argument,
 *   not thrown). Nothing is called after it.
 * - `cancelUpgrade(reason)` ends the pass, aborting the fetch under way (only its bytes are lost); true if one was
 *   active. `upgradeActive()` says whether one is.
 * - Every entry point that starts or changes an ordinary request cancels it first, before doing anything else
 *   (`fetchSegment` and so `pump`, `forceFetch`/`fetchNow`, `start`, `movePast`; `fetchBoundary`; `stop`; `finish`;
 *   `pause`; `abandon`). `update`, `pump`, `serverAnswered` and `resume` cancel it only when the ordinary path
 *   starts a request (a playlist is missing, or `wants()` sends `pump` to a fetch), never merely for being called.
 *   The pass's time never reaches the front's stopwatch, which counts only the ordinary path (a test pins that
 *   `window()` is the same with and without a pass). No pass may start from the `onEnded` of a cancel: the entry
 *   point that cancelled is not done yet. A 404 or 410 stops the front (before `onEnded`) as any fetch's does.
 *
 * Hooks for the requests hls.js waits on (decisions 4 and 8), used by the bank loader:
 * - `pause()` is the pause of a plain 503 (a fatal network error from hls.js): the timer runs from the first
 *   pause and nothing restarts it; `isPaused()` says whether it is on. The time paused counts as waiting in the
 *   window's next entry.
 * - `position()` is `{ seq, rung }`, what the front will fetch next.
 * - `fetchNow()` fetches that position at once, whether or not the front is paused, wants film or is at its
 *   limit, with one server request; nothing new when a fetch is in flight or a retry is pending (that retry then
 *   goes ahead whatever the wants and the pause say, as do the retries of this fetch, and only those), or when it
 *   is not armed and started. A pause is left as it is (its timer untouched) unless the fetch succeeds, which
 *   resumes the front.
 * - `subscribe(seq, listener)` attaches to the front's fetch of `seq`, in flight now or the next one: the same
 *   server request serves both. The listener may have `onFirstByte()`, `onProgress(loadedBytes)`, `onDone(segment)`
 *   (a fresh `bank.getSegment(seq)`, after which the subscription ends), `onServerAnswer(status, headers)` for any
 *   answer other than 200 (the front goes on handling it itself; after a 404 or 410 it is the subscribers' last
 *   event, with no `onAbort`), `onError('network' | 'timeout')` and
 *   `onAbort()`, once, when `stop()`, `start()` or `movePast()` drops the position (the subscription ends). Nothing
 *   else is called for an aborted fetch, a first byte already past is not replayed, and a listener must not
 *   throw. A subscriber to a position that is in a Retry-After wait at that moment hears that 503 at once, before
 *   `subscribe` returns, then the retry's own events; a network-error or timeout wait and a pause's 503 are not
 *   replayed. A forced retry goes ahead only while the position has a subscriber. `start()` at the position of a
 *   fetch now with subscribers keeps them and carries the fetch on with one new request. If a listener's callback
 *   stops, starts or moves the front, the listeners after it hear only their `onAbort`. A listener that subscribes
 *   from inside `onDone` stays subscribed for the next fetch of that position (or its `onAbort`).
 *   Returns the function that unsubscribes.
 */
export function createBankFront({
  rungs,
  bank,
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  reconnectMs = RECONNECT_MS,
  onThroughput = () => {},
  onStopped = () => {},
  onSessionLost = () => {},
  onFetched,
  onAttempt = () => {},
  generation = () => 0,
}) {
  const eligible = rungs.filter((r) => r.height <= FRONT_MAX_HEIGHT);
  const byId = new Map(eligible.map((r) => [r.id, r]));
  const parsed = new Map();
  const listeners = new Map();
  // Stryker disable next-line ArrayDeclaration: a first entry that is not a window entry is dropped by record()'s rung check and skipped by window()'s rung scan
  const entries = [];
  let armed = false;
  let running = false;
  let stopped = false;
  let busy = false;
  let upgrade = null; // the held-film upgrade pass (`startUpgrade`): its own state, never `current` or `busy`
  let paused = false;
  let current = null;
  let retryTimer = null;
  let pauseTimer = null;
  // The stopwatch of decision 7: wall seconds since the last completed entry (or the last new position) in which
  // the front wanted film or had a segment fetch in flight, whether it was waiting, retrying, paused or fetching.
  let watch = 0;
  let watchMark = null; // when the running stretch began; null while it is stopped
  let next = 0;
  let wantedRung = null;
  let lockedRung = null;
  let backoffs = 0;
  let forced = false; // a fetch now is under way: its retries bypass the wants and pause checks
  let lastAnswer = null; // the answer or error that started the retry wait now pending: { seq, name, args }
  let filmAhead = 0;
  let need = 0;
  // A segment the front has just fetched at a new rung leaves the one before it to fetch at that rung (a boundary
  // copy, `segmentBank.js`): { seq, rung }, or null.
  let boundaryDue = null;
  let finishing = false; // `finish()` was called: nothing new is fetched
  // The next fetch is out of order (`start({ outOfOrder })`: a request hls.js waits on at a rung it asked for):
  // it is not measured and leaves no boundary copy due.
  let outOfOrder = false;
  const flights = new Set(); // the segment attempts under way: { startedAt, trace, generation }
  const boundaryListeners = new Map(); // seq -> listeners of a boundary fetch of it (`subscribeBoundary`)

  // The rungs come in the server's order (best first); the front's best is the greatest height up to 480p.
  const best = eligible.reduce(
    (a, r) => (a === undefined || r.height > a.height ? r : a),
    undefined,
  );
  const clamp = (id) => (byId.has(id) ? id : best?.id);
  const wants = () => filmAhead < need && !bank.atLimit();

  function syncWatch() {
    const on = !stopped && running && (wants() || (busy && current?.segment === true));
    if (on && watchMark === null) {
      watchMark = now();
    } else if (!on && watchMark !== null) {
      watch += (now() - watchMark) / 1000;
      watchMark = null;
    }
  }

  // A listener hears an event only while it is still subscribed: one that a callback of another listener has
  // dropped (a stop, a start or a move inside it) has heard its `onAbort` and nothing after it.
  function emit(seq, name, ...args) {
    const set = listeners.get(seq);
    if (set === undefined) return;
    for (const l of [...set]) {
      if (listeners.get(seq) === set && set.has(l)) l[name]?.(...args);
    }
  }

  // Forgets the subscribers of every position `dropped` names and returns their sets. They are told with
  // abortSubscribers once the front's new state is set, so a callback that calls back in (a fetch now from its
  // onAbort, a stop) sees the new position, and no set is reached twice.
  function detachSubscribers(dropped) {
    const detached = [];
    for (const [seq, set] of [...listeners]) {
      if (!dropped(seq)) continue;
      listeners.delete(seq);
      detached.push(set);
    }
    return detached;
  }

  function abortSubscribers(detached) {
    for (const set of detached) {
      for (const l of [...set]) {
        if (set.delete(l)) l.onAbort?.();
      }
    }
  }

  const elapsed = () => watch + (watchMark === null ? 0 : (now() - watchMark) / 1000);

  function resetWatch() {
    watch = 0;
    watchMark = null;
    syncWatch();
  }

  // The parsed segments of a rung: from its playlist as fetched now, or as the bank already holds it (a new front
  // over a bank that kept its playlists). Undefined only when the playlist is not held.
  function segmentsOf(id) {
    if (!parsed.has(id)) {
      const text = bank.getPlaylist(id);
      if (text === null) return undefined;
      parsed.set(id, parsePlaylist(text, byId.get(id).playlistUrl));
    }
    return parsed.get(id);
  }

  function emitBoundary(seq, name, ...args) {
    const set = boundaryListeners.get(seq);
    if (set === undefined) return;
    for (const l of [...set]) {
      if (boundaryListeners.get(seq) === set && set.has(l)) l[name]?.(...args);
    }
  }

  // The boundary fetch under way is cut: its subscribers hear `onAbort`.
  function abortBoundary() {
    const sets = [...boundaryListeners.values()];
    boundaryListeners.clear();
    abortSubscribers(sets);
  }

  // A new position drops the segment fetch in flight; a playlist fetch is not about a position and goes on.
  function resetPosition() {
    abortBoundary(); // the copy due is forgotten below, in flight or not: whoever waits on it is cut loose
    if (current?.segment) {
      current.cancel();
      current = null;
      busy = false;
    }
    boundaryDue = null;
    outOfOrder = false;
    if (retryTimer !== null) clearTimer(retryTimer);
    retryTimer = null;
    lockedRung = null;
    backoffs = 0;
    forced = false;
    lastAnswer = null;
    resetWatch();
  }

  // A request's timeout: a first-byte limit, then a no-progress one, each restarted by `limit`.
  function timeouts(controller) {
    let timer = null;
    let timedOut = false;
    const stopTimer = () => {
      if (timer !== null) clearTimer(timer);
      timer = null;
    };
    const limit = (ms) => {
      stopTimer();
      timer = setTimer(() => {
        timedOut = true;
        controller.abort();
      }, ms);
    };
    return { stopTimer, limit, timedOut: () => timedOut };
  }

  async function attempt(url, { ctx, controller, limit, notify, trace }) {
    const startedAt = now();
    limit(FIRST_BYTE_MS);
    const response = await fetchFn(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (response.status !== 200) {
      const header = Number(response.headers?.get?.('Retry-After'));
      notify('onServerAnswer', response.status, response.headers);
      const { status, headers } = response;
      return { outcome: 'status', status, headers, retryAfter: header, startedAt };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let firstAt = null;
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || ctx.aborted) break;
      if (firstAt === null) {
        firstAt = now();
        trace.firstAt = firstAt;
        notify('onFirstByte');
      }
      chunks.push(value);
      loaded += value.byteLength;
      trace.loaded = loaded;
      notify('onProgress', loaded);
      limit(NO_PROGRESS_MS);
    }
    const endAt = now();
    const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.byteLength;
    }
    return { outcome: 'ok', bytes: bytes.buffer, startedAt, firstAt: firstAt ?? endAt, endAt };
  }

  // One request. Whatever its answer, an aborted one is reported as cancelled and nothing of it is used.
  async function request(url, seq, boundary) {
    const controller = new AbortController();
    const ctx = { aborted: false, segment: seq !== null, boundary };
    const { stopTimer, limit, timedOut } = timeouts(controller);
    const notify = (name, ...args) => {
      if (seq === null || ctx.aborted) return;
      if (boundary) emitBoundary(seq, name, ...args);
      else emit(seq, name, ...args);
    };
    current = ctx;
    const startedAt = now();
    // The attempt's own record (a playlist is not film: no report): what the in-flight reading and the report read.
    const trace = { firstAt: null, loaded: 0 };
    const flight = seq === null ? null : { startedAt, trace, generation: generation() };
    if (flight !== null) flights.add(flight);
    // Once per attempt: the first ending wins, so a cancel's report is not repeated when the fetch settles.
    const finish = (cause) => {
      if (flight === null || !flights.delete(flight)) return;
      const endMs = now();
      const first = trace.firstAt;
      onAttempt({
        startMs: startedAt,
        endMs,
        waitS: Math.max(0, (first ?? endMs) - startedAt) / 1000,
        transferS: first === null ? 0 : Math.max(0, endMs - first) / 1000,
        bytes: first === null ? 0 : trace.loaded,
        cause,
        generation: flight.generation,
      });
    };
    ctx.cancel = () => {
      ctx.aborted = true;
      stopTimer();
      controller.abort();
      finish(ctx.cause ?? 'aborted');
    };
    let result;
    try {
      result = await attempt(url, { ctx, controller, limit, notify, trace });
    } catch {
      result = { outcome: timedOut() ? 'timeout' : 'network', startedAt };
      notify('onError', result.outcome);
    }
    stopTimer();
    finish(causeOf(result));
    return ctx.aborted ? CANCELLED : result;
  }

  const upgradeFigures = (pass) => ({
    landed: pass.timings.length,
    bytes: pass.bytes,
    retried: pass.timings.filter((t) => t.saw503).length,
    startedAt: pass.startedAt,
    wallMs: now() - pass.startedAt,
    timings: pass.timings.map((t) => ({ ...t })),
  });

  // Ends the pass, once: the fetch under way is aborted, a retry wait cleared, `before` run, then `onEnded` hears the
  // reason (and the `error` a callback threw, if any). After it, nothing of the pass is called. The stopwatch is not
  // touched: the pass's time never reaches it (`syncWatch` counts only the ordinary path's wants and fetches).
  function endUpgrade(pass, reason, { before, error } = {}) {
    if (pass.ended) return false;
    pass.ended = true;
    // Stryker disable next-line ConditionalExpression: a pass that has not ended is always the front's `upgrade`: it is set at the start and cleared only here, once
    if (upgrade === pass) upgrade = null;
    if (pass.retryTimer !== null) clearTimer(pass.retryTimer);
    pass.retryTimer = null;
    // Stryker disable next-line OptionalChaining: `ctx` is set synchronously by the pass's first request, inside startUpgrade, before any entry point can cancel
    pass.ctx?.cancel();
    pass.wake?.();
    before?.();
    try {
      pass.onEnded(reason, upgradeFigures(pass), error);
    } catch (thrown) {
      surface(thrown); // the entry point that cancelled goes on with its own work
    }
    return true;
  }

  // The front's own state that a request about to start depends on.
  const frontState = () => [
    stopped,
    finishing,
    paused,
    busy,
    next,
    retryTimer,
    current,
    boundaryDue,
    outOfOrder,
    wantedRung,
    lockedRung,
  ];

  // The pass gives way to an ordinary request about to start. Its `onEnded` runs first and may change the front (a
  // fetch now, a stop, a pause, a move): true only when the front is as it was, so the request still goes ahead;
  // otherwise whatever it started or stopped stands and the caller starts nothing.
  function giveWay(reason) {
    // Stryker disable next-line ConditionalExpression: with no pass `cancelUpgrade` does nothing and the state is as it was, so the answer is true either way
    if (upgrade === null) return true;
    const before = frontState();
    cancelUpgrade(reason);
    const after = frontState();
    return before.every((v, i) => v === after[i]);
  }

  // Cancels the pass, if any, first thing in an entry point. While it runs (so while `onEnded` hears it, before the
  // entry point has done its own work) no pass may start: `cancelling`.
  let cancelling = false;
  function cancelUpgrade(reason) {
    if (upgrade === null) return false;
    const was = cancelling;
    cancelling = true;
    try {
      return endUpgrade(upgrade, reason);
    } finally {
      cancelling = was;
    }
  }

  // One request of a pass: the same transport as `request`, with none of its state.
  async function upgradeRequest(pass, url) {
    const controller = new AbortController();
    const { stopTimer, limit, timedOut } = timeouts(controller);
    // Stryker disable next-line ObjectLiteral: `aborted` is only read as a truth value, and undefined is as falsy as false
    const ctx = { aborted: false };
    ctx.cancel = () => {
      // Stryker disable next-line BooleanLiteral: `pass.ended` is set before `cancel` runs and every reader of the request's answer checks it first, so the aborted flag only shortens work that is dropped
      ctx.aborted = true;
      stopTimer();
      controller.abort();
    };
    pass.ctx = ctx;
    let result;
    try {
      result = await attempt(url, {
        ctx,
        controller,
        limit,
        notify: () => {},
        // Stryker disable next-line ObjectLiteral: the attempt only writes its trace; the pass reads its own timings
        trace: { firstAt: null, loaded: 0 },
      });
    } catch {
      result = { outcome: timedOut() ? 'timeout' : 'network' };
    }
    stopTimer();
    return ctx.aborted ? CANCELLED : result;
  }

  // One segment of a pass, with its own stopwatch from the first attempt across 503 retries. Null when the pass has
  // ended (it has been told why); else the landed segment's timings and bytes.
  async function upgradeSegment(pass, segment) {
    const start = now();
    let attempts = 0;
    let backoff = 0;
    let saw503 = false;
    for (;;) {
      attempts += 1;
      const res = await upgradeRequest(pass, segment.url);
      // Stryker disable next-line ConditionalExpression: a cancelled request answers CANCELLED, which falls to endUpgrade's no-op on the ended pass and returns null all the same
      if (pass.ended) return null;
      if (res.outcome === 'ok') {
        const timings = {
          start,
          first: res.firstAt,
          end: res.endAt,
          attempts,
          saw503,
          probe: segment.probe === true,
        };
        return { timings, bytes: res.bytes };
      }
      if (res.outcome !== 'status') {
        endUpgrade(pass, res.outcome);
      } else if (res.status === 410 || res.status === 404) {
        // The front is stopped before `onEnded` hears it.
        endUpgrade(pass, res.status === 410 ? 'stopped' : 'session-lost', { before: stop });
        if (res.status === 410) onStopped();
        else onSessionLost();
      } else if (res.status === 503 && res.retryAfter > 0) {
        saw503 = true;
        const delay = Math.min(res.retryAfter * 1000 * 2 ** backoff, RETRY_AFTER_CAP_MS);
        backoff += 1;
        if (now() - start + delay > UPGRADE_RETRY_S * 1000) {
          endUpgrade(pass, 'retry-limit');
        } else {
          await new Promise((resolve) => {
            pass.wake = resolve;
            pass.retryTimer = setTimer(resolve, delay);
          });
          pass.wake = null;
          pass.retryTimer = null;
          if (pass.ended) return null;
          continue;
        }
      } else {
        endUpgrade(pass, res.status === 503 ? 'unavailable' : 'status');
      }
      return null;
    }
  }

  async function runUpgrade(pass) {
    // Stryker disable next-line EqualityOperator: the loop leaves at the last segment (`break` below) and `endUpgrade` follows, so the index never reaches the length
    for (let i = 0; i < pass.segments.length; i += 1) {
      const seg = pass.segments[i];
      const landed = await upgradeSegment(pass, seg);
      if (landed === null || pass.ended) return;
      pass.timings.push(landed.timings);
      pass.bytes += landed.bytes.byteLength;
      let stored;
      try {
        stored = pass.onLanded(seg.seq, landed.bytes, { ...landed.timings });
      } catch (error) {
        // A callback that ended the pass itself and then threw: nobody else would hear the error.
        if (!endUpgrade(pass, 'error', { error })) surface(error);
        return;
      }
      if (!stored) {
        endUpgrade(pass, 'not-stored');
        return;
      }
      if (pass.ended) return; // onLanded cancelled it
      if (i === pass.segments.length - 1) break;
      let go;
      try {
        go = pass.shouldContinue(upgradeFigures(pass));
      } catch (error) {
        // A callback that ended the pass itself and then threw: nobody else would hear the error.
        if (!endUpgrade(pass, 'error', { error })) surface(error);
        return;
      }
      if (!go) {
        endUpgrade(pass, 'gate');
        return;
      }
      if (pass.ended) return;
    }
    endUpgrade(pass, 'done');
  }

  function startUpgrade({ segments, onLanded, shouldContinue, onEnded }) {
    if (
      upgrade !== null ||
      cancelling ||
      !armed ||
      stopped ||
      finishing ||
      busy ||
      paused ||
      retryTimer !== null
    )
      return false;
    if (segments.length === 0) return false;
    const pass = {
      segments,
      onLanded,
      shouldContinue,
      onEnded,
      ended: false,
      ctx: null,
      retryTimer: null,
      wake: null,
      timings: [],
      bytes: 0,
      startedAt: now(),
    };
    upgrade = pass;
    // Not awaited: it settles every failure of its fetches as an outcome; a throw would be a caller's callback's.
    void runUpgrade(pass);
    return true;
  }

  function endPause() {
    if (pauseTimer !== null) clearTimer(pauseTimer);
    pauseTimer = null;
    if (!paused) return;
    paused = false;
  }

  function resume() {
    const wasPaused = paused;
    endPause();
    if (wasPaused) pump();
  }

  function pause() {
    cancelUpgrade('pause');
    if (paused) return; // the timer runs from the first pause: nothing during it restarts it
    paused = true;
    pauseTimer = setTimer(resume, reconnectMs);
  }

  // `answer` is `{ seq, name, args }` for a wait a new subscriber is told of; null for any other.
  function later(ms, answer = null) {
    lastAnswer = answer;
    retryTimer = setTimer(() => {
      retryTimer = null;
      lastAnswer = null;
      // A forced retry goes ahead only while someone is waiting on the position; so does a retry of a segment
      // fetch while finishing (a playlist's retry is not one: its fetch leaves no `lockedRung`).
      if ((forced || (finishing && lockedRung !== null)) && listeners.get(next)?.size > 0) {
        fetchSegment();
      } else {
        forced = false; // nobody waits any more
        pump();
      }
    }, ms);
  }

  function failed(res, seq) {
    if (finishing && res.outcome !== 'status') {
      if (listeners.get(seq)?.size > 0) later(NETWORK_RETRY_MS);
    } else if (res.outcome !== 'status') {
      later(NETWORK_RETRY_MS);
    } else if (res.status === 410) {
      listeners.delete(seq); // the answer was the subscribers' last event
      stop();
      onStopped();
    } else if (res.status === 404) {
      listeners.delete(seq);
      stop();
      onSessionLost();
    } else if (res.status === 503 && res.retryAfter > 0) {
      if (finishing && !(listeners.get(seq)?.size > 0)) return; // nobody waits: stop at once
      later(Math.min(res.retryAfter * 1000 * 2 ** backoffs, RETRY_AFTER_CAP_MS), {
        seq,
        name: 'onServerAnswer',
        args: [res.status, res.headers],
      });
      backoffs += 1;
    } else if (res.status === 503) {
      forced = false; // only retries of a fetch now bypass the pause
      pause();
    } else {
      later(NETWORK_RETRY_MS);
    }
  }

  // A boundary copy that fails is dropped, never retried: a 404 or 410 stops the front and a plain 503 pauses it, as
  // any fetch's; whoever waits on the copy is cut loose at once (`onAbort`: hls.js asks again, and the decider
  // fetches the segment on demand, or releases while turning off). The front then goes on, a request waiting on the
  // next position first, so a copy that keeps failing can never hold it up.
  function failedBoundary(res, seq) {
    if (res.outcome === 'status' && [404, 410].includes(res.status)) {
      boundaryListeners.delete(seq);
      failed(res, seq);
      return;
    }
    const plain503 = res.outcome === 'status' && res.status === 503 && !(res.retryAfter > 0);
    const wasForced = forced; // `failed()` drops it with the pause; a request waiting on the next position keeps it
    if (plain503) failed(res, seq);
    forced = wasForced;
    abortBoundary();
    boundaryDue = null;
    resetWatch(); // as a landed copy: its time is not the next segment's waiting
    afterBoundary(); // a plain 503 has paused the front: a request waiting on the next position goes anyway
  }

  // The front goes on after a boundary fetch: a request waiting on the next position was held up by it and goes
  // first, whatever the wants say.
  function afterBoundary() {
    if (forced && !busy && !finishing && listeners.get(next)?.size > 0) fetchSegment();
    else pump();
  }

  async function run(url, seq, done, boundary = false) {
    busy = true;
    const pending = request(url, seq, boundary);
    syncWatch(); // a segment fetch in flight counts even when film is no longer wanted
    const res = await pending;
    if (res === CANCELLED) return;
    busy = false;
    if (res.outcome === 'ok') {
      backoffs = 0;
      done(res);
      pump();
    } else {
      if (boundary) failedBoundary(res, seq);
      else failed(res, seq);
      syncWatch();
    }
  }

  // The window's entry for a completed fetch (decision 7) and its throughput for the health record.
  function record(rung, segment, res) {
    // The transfer is first byte to end; everything else the stopwatch holds is waiting. A fetch in flight when
    // film stopped being wanted still counts whole.
    const d = (res.endAt - res.firstAt) / 1000;
    const wall = Math.max(elapsed(), d);
    // A new rung starts a new measurement. Dropping old entries is memory upkeep only: window() itself stops
    // at WINDOW_S of wall time, so nothing here changes a measurement. Entries go only once the newer ones hold
    // WINDOW_S (no count cap: a fast link can fit many entries in the window).
    if (entries.at(-1)?.rung !== rung) entries.length = 0;
    const film = segment.end - segment.start;
    entries.push({ rung, film, w: wall - d, d });
    const fetched = {
      rung,
      rate: byId.get(rung)?.kbps,
      film,
      w: wall - d,
      d,
      bytes: res.bytes.byteLength,
    };
    let held = 0;
    let oldest = entries.length;
    while (oldest > 0 && held < WINDOW_S) {
      oldest -= 1;
      held += entries[oldest].w + entries[oldest].d;
    }
    entries.splice(0, oldest);
    return fetched;
  }

  function report(timings, res) {
    const kbps = fragmentKbps({ loading: timings, loaded: res.bytes.byteLength });
    if (kbps !== null) onThroughput(kbps);
  }

  // Tells the subscribers of `seq` it is held: one at a time, each leaving the set before it is called, so a stop,
  // start or move inside one aborts only those not yet called; one that subscribes from inside onDone stays.
  function answer(seq) {
    const set = listeners.get(seq);
    for (const l of [...(set ?? [])]) {
      if (listeners.get(seq) !== set || !set.delete(l)) continue;
      l.onDone?.(bank.getSegment(seq));
    }
    if (set?.size === 0 && listeners.get(seq) === set) listeners.delete(seq);
  }

  function fetchSegment() {
    const rung = lockedRung ?? wantedRung;
    const segments = segmentsOf(rung);
    if (segments === undefined) return;
    // The in-order path never fetches film the store holds, at any rung: it goes on after the held run, answering
    // those who wait on a seq it passes. An out-of-order fetch is asked for at a rung.
    while (!outOfOrder && bank.hasSegment(next)) {
      const at = next;
      next += 1;
      answer(at);
      // A listener may have stopped, finished, started or moved the front, or begun a fetch: that is the new state.
      if (stopped || finishing || busy || next !== at + 1) return;
    }
    const segment = segments.get(next);
    if (segment === undefined) return; // the end of the film: nothing more to fetch
    if (!giveWay('fetch')) return; // a request is about to start: the pass gives way first
    lockedRung = rung;
    const seq = next;
    // Deliberately not awaited: request() settles every failure of the fetch as an outcome, so a rejection here
    // could only be a throw from the caller's onThroughput, which should surface, not be swallowed.
    void run(segment.url, seq, (res) => {
      endPause(); // a successful answer ends a pause
      const timings = { start: res.startedAt, first: res.firstAt, end: res.endAt };
      const outOfTurn = outOfOrder; // not measured, and no boundary copy: it is behind or beside the run
      outOfOrder = false;
      const fetched = outOfTurn ? null : record(rung, segment, res);
      const { start, end } = segment;
      bank.putSegment({ seq, rung, start, end, bytes: res.bytes, timings });
      report(timings, res);
      lockedRung = null;
      forced = false;
      next = seq + 1;
      const before = bank.rungOf(seq - 1);
      if (!outOfTurn && before !== null && before !== rung) {
        boundaryDue = { seq: seq - 1, rung };
      }
      filmAhead += segment.end - segment.start; // until the next update(): no overshoot of F
      answer(seq);
      resetWatch();
      // Last: the segment is stored, whoever waited on it is answered and the position is final, so what `onFetched`
      // starts (the gear's step, an abandon) meets a consistent front.
      if (fetched !== null) onFetched?.(fetched);
    });
  }

  // True while a boundary copy is still due: its segment is held at another rung and has no copy at this one.
  function boundaryNeeded() {
    if (boundaryDue === null) return false;
    const { seq, rung } = boundaryDue;
    const held = bank.rungOf(seq);
    // Still right behind the front: hls.js asks for it again only just after a change of level.
    const behind = next - seq <= 3;
    if (!behind || held === null || held === rung || bank.boundaryRungOf(seq) === rung)
      boundaryDue = null;
    return boundaryDue !== null;
  }

  // The segment before one just fetched at a new rung, at that rung, through the same one fetcher: hls.js asks for
  // it again after a change of level. A copy that has not landed by the time the front is three segments past it
  // (`boundaryNeeded`) is dropped: fetching it then would send the server's playhead backwards, and the decider's
  // on-demand fetch covers a later re-ask. Its failure is `failedBoundary`'s.
  function fetchBoundary() {
    const { seq, rung } = boundaryDue;
    // Stryker disable next-line OptionalChaining: the rung's playlist is held: it was fetched at that rung and boundaryNeeded runs only once every playlist is held
    const segment = segmentsOf(rung)?.get(seq);
    if (segment === undefined) {
      boundaryDue = null;
      return;
    }
    if (!giveWay('boundary')) return; // a request is about to start: the pass gives way first
    void run(
      segment.url,
      seq,
      (res) => {
        endPause();
        const timings = { start: res.startedAt, first: res.firstAt, end: res.endAt };
        bank.putBoundary(seq, rung, res.bytes, timings);
        report(timings, res);
        boundaryDue = null;
        // One listener at a time, each leaving the set before it is called.
        const set = boundaryListeners.get(seq);
        for (const l of [...(set ?? [])]) {
          if (boundaryListeners.get(seq) !== set || !set.delete(l)) continue;
          // The copy as downloaded, whether or not the store kept it (its segment may have been evicted meanwhile).
          l.onDone?.({
            seq,
            rung,
            start: segment.start,
            end: segment.end,
            bytes: res.bytes.slice(0),
            timings: { ...timings },
          });
        }
        if (set?.size === 0 && boundaryListeners.get(seq) === set) boundaryListeners.delete(seq);
        resetWatch();
        afterBoundary();
      },
      true,
    );
  }

  function forceFetch() {
    cancelUpgrade('forced');
    if (stopped || finishing || !armed || !running) return;
    if (!eligible.every((r) => bank.getPlaylist(r.id) !== null)) return;
    forced = true; // a retry of this position goes ahead whatever the wants and the pause say
    // Stryker disable next-line OptionalChaining: busy is true only while current is set
    if (busy && current?.boundary && boundaryListeners.size === 0) {
      // A request waits on the position: the boundary copy gives way (it stays due), unless hls.js waits on it.
      current.cancel();
      current = null;
      busy = false;
      resetWatch(); // the copy's time in flight is not the next segment's waiting
    }
    if (!busy && retryTimer === null) fetchSegment();
  }

  function pump() {
    if (stopped || finishing || busy || paused || retryTimer !== null || !armed) return;
    const missing = eligible.find((r) => bank.getPlaylist(r.id) === null);
    if (missing !== undefined) {
      if (!giveWay('playlist')) return;
      // run() never rejects, as above.
      void run(missing.playlistUrl, null, (res) => {
        endPause(); // a successful answer to any request ends a pause
        const text = new TextDecoder().decode(res.bytes);
        bank.putPlaylist(missing.id, text);
      });
    } else if (running && wants() && boundaryNeeded()) {
      fetchBoundary();
    } else if (running && wants()) {
      forced = false; // an ordinary fetch: its retries obey the wants and the pause
      fetchSegment();
    }
  }

  function stop() {
    cancelUpgrade('stop');
    stopped = true;
    boundaryDue = null;
    current?.cancel();
    current = null;
    busy = false;
    resetPosition();
    if (pauseTimer !== null) clearTimer(pauseTimer);
    pauseTimer = null;
    abortSubscribers(detachSubscribers(() => true));
    abortBoundary();
  }

  return {
    arm() {
      armed = true;
      pump();
    },
    start({ seq, rung, outOfOrder: offTurn = false }) {
      cancelUpgrade('start');
      if (stopped || finishing) return;
      // A fetch now for subscribers at this very position carries on, with one new request.
      const keep = forced && seq === next && listeners.get(seq)?.size > 0;
      resetPosition();
      const dropped = detachSubscribers((q) => q !== seq);
      next = seq;
      outOfOrder = offTurn;
      wantedRung = clamp(rung);
      running = true;
      syncWatch();
      abortSubscribers(dropped);
      // An onAbort may have unsubscribed the kept listener or moved the front: check again.
      if (keep && next === seq && listeners.get(seq)?.size > 0) forceFetch();
      pump();
    },
    movePast(seq) {
      cancelUpgrade('move');
      if (stopped || finishing || seq < next) return;
      resetPosition();
      const dropped = detachSubscribers((q) => q <= seq);
      next = seq + 1;
      abortSubscribers(dropped);
      pump();
    },
    update(input) {
      filmAhead = input.filmAhead;
      need = input.need;
      syncWatch();
      pump();
    },
    setRung(id) {
      wantedRung = clamp(id);
    },
    /**
     * Ends the front without cutting what is under way: no new fetch is started (no pump, no boundary copy, no
     * retry for a position nobody waits on), a fetch in flight runs to its end (its subscribers hear it as
     * ever and a success is stored), and a retry of that same segment fetch (a 503 with Retry-After, a network
     * error) goes ahead only while a subscriber still waits. A retry of anything else (a playlist) is dropped.
     * `stop()` is the cut; only a destroy uses it.
     */
    finish() {
      cancelUpgrade('finish');
      if (stopped || finishing) return;
      finishing = true;
      if (retryTimer !== null && (lockedRung === null || !(listeners.get(next)?.size > 0))) {
        clearTimer(retryTimer);
        retryTimer = null;
        lastAnswer = null;
        lockedRung = null;
      }
    },
    /** True once `finish()` was called and nothing is left under way: no fetch in flight, no retry pending. */
    isFinished: () => finishing && !busy && retryTimer === null,
    /** The sequence number of the segment fetch under way now (a retry wait included), or null. */
    fetching: () =>
      lockedRung !== null &&
      // Stryker disable next-line OptionalChaining: busy is true only while current is set
      ((busy && current?.segment && !current.boundary) || retryTimer !== null)
        ? next
        : null,
    /** `{ seq, rung }` of the boundary copy being fetched now, or null. */
    boundaryFetching: () =>
      busy && current?.boundary && boundaryDue !== null
        ? { seq: boundaryDue.seq, rung: boundaryDue.rung }
        : null,
    /**
     * Like `subscribe`, for the boundary copy being fetched (`boundaryFetching`): `onFirstByte`, `onProgress`,
     * `onServerAnswer`, `onError`, `onDone(copy)` (the copy as downloaded, its own bytes and timings for each listener, handed over
     * whether or not the store kept it) and `onAbort` (the fetch cut by a start, a move or a stop). Returns the function that unsubscribes.
     */
    subscribeBoundary(seq, listener) {
      const set = boundaryListeners.get(seq) ?? new Set();
      set.add(listener);
      boundaryListeners.set(seq, set);
      return () => {
        if (!set.delete(listener) || set.size > 0 || boundaryListeners.get(seq) !== set) return;
        boundaryListeners.delete(seq);
      };
    },
    /**
     * The segment attempts under way now, `[{ startMs, firstMs, bytes, generation }]` (`firstMs` 0 before the first
     * byte), as `attemptLoader.inFlight()` gives them: for `linkSupply`'s in-flight reading.
     */
    inFlight: () =>
      [...flights].map((f) => ({
        startMs: f.startedAt,
        firstMs: f.trace.firstAt ?? 0,
        bytes: f.trace.loaded,
        generation: f.generation,
      })),
    serverAnswered: resume,
    pause,
    /**
     * The segment fetch under way is given up as too slow (the gear's abandon): its cancel, by the `start` that follows,
     * reports `abandoned`, a cause that is evidence of the link, not `aborted`, which is none.
     */
    abandon() {
      cancelUpgrade('abandon');
      if (current?.segment && !current.boundary) current.cause = 'abandoned';
    },
    startUpgrade,
    cancelUpgrade: (reason) => cancelUpgrade(reason),
    upgradeActive: () => upgrade !== null,
    isPaused: () => paused,
    position: () => ({ seq: next, rung: lockedRung ?? wantedRung }),
    /** The rung the front has chosen (`start`, `setRung`), not the one a fetch in flight is locked to. */
    chosenRung: () => wantedRung,
    fetchNow: forceFetch,
    subscribe(seq, listener) {
      const set = listeners.get(seq) ?? new Set();
      set.add(listener);
      listeners.set(seq, set);
      if (retryTimer !== null && lastAnswer?.seq === seq)
        listener[lastAnswer.name]?.(...lastAnswer.args);
      return () => {
        // A stale call (after onAbort, or a second one) changes nothing: the position may have new subscribers.
        if (!set.delete(listener) || set.size > 0 || listeners.get(seq) !== set) return;
        listeners.delete(seq);
        if (seq === next) forced = false; // nobody waits: no more retries bypass the checks
      };
    },
    /** `{ rung, rate, w, d, measuredS, measuredWallS }`: per film second, over the last 60 s of fetching. */
    window() {
      const rung = entries.at(-1)?.rung ?? null;
      let wall = 0;
      let from = entries.length;
      while (from > 0 && entries[from - 1].rung === rung && wall < WINDOW_S) {
        from -= 1;
        wall += entries[from].w + entries[from].d;
      }
      // Stryker disable next-line MethodExpression: window() has scanned back no further than the entries record() keeps, so from is 0 whenever it matters
      const held = entries.slice(from);
      const film = held.reduce((n, e) => n + e.film, 0);
      const sum = (key) => held.reduce((n, e) => n + e[key], 0);
      return {
        rung,
        rate: byId.get(rung)?.kbps ?? null,
        w: film > 0 ? sum('w') / film : 0,
        d: film > 0 ? sum('d') / film : 0,
        measuredS: film,
        measuredWallS: wall,
      };
    },
    stop,
  };
}
