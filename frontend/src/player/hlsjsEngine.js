// Adaptive playback through hls.js (Chrome, Firefox). hls.js owns the buffer and the level choice; this adds
// the resilience rules from the transcoding plan: retries instead of failures, "Reconnecting…" with one
// restart 5 s after each fatal network error (at once when the browser comes back online), a new session when the old one has expired, and Auto stepping up one level only after ~60 s. The step gate follows the level hls.js
// starts to FETCH (LEVEL_SWITCHING), so a step down caps Auto at once; LEVEL_SWITCHED, the level on screen,
// only reports what is playing. The cap rises only while hls.js is fetching at the cap, and a fragment that
// times out or gets no answer pulls it down to the level being fetched. While the buffer is deep (floorHold.js)
// Auto may not go below 360p on a ladder with a 352p or 240p bottom rung: `minAutoBitrate` is raised to the 360p level,
// but only once hls.js is fetching at 360p or above and not after fragment trouble (a floor, not a pull). The
// hold reads the engine's own fragment rates, timed from `loading.start`, and a zero reading for each span a fragment in flight hangs,
// re-read every HOLD_CHECK_MS (floor-hold-by-time-plan.md). Above 480p Auto climbs only on headroom
// (champagne.js, step-up-bank-plan.md): the cap is the lower of the step gate and that ceiling, worked out in
// one place (`applyCap`) whatever the ladder. When the bank is full Auto may throw away a low patch (the film from the first fragment
// below the level being fetched, at least 300 s ahead, to the end) and fetch it again at the level hls.js fetches
// now, up to 480p (rebank.js, patch-rebank-plan.md): `minAutoBitrate` is raised to that level, then the buffer is flushed from a fragment start. `writeFloor` is the only writer of that setting:
// the larger of the hold's floor and the re-bank's, and the re-bank starts only once hls.js is fetching the new
// level. hls.js does not choose a level again after one of its fragments failed until a fragment of that level
// loads, so in Auto a mark that has stood a minute without trouble on a level not being fetched is forgotten
// (rungMarks.js, stuck-rung-plan.md). While the film bank is on (outside-bank-plan.md, decision 3) hls.js plays
// on a manual level, the rung the bank holds its next fragment at, and every rule above is suspended: the engine's
// `bankOn`, `bankWrongRung` and `bankRelease` are how the bank drives that. `bankStretches` is the look-ahead's
// merged-stretch list (buffer-curve-plan.md): it arms the bank while a stretch is ahead, and a 5 s step of the buffer curve
// (`chooseCurve`, from the list, the film ahead and the link window) turns it on and off (a quiet minute, then a
// prompt release) and sets the front's rung. The curve's ceiling also caps Auto as its own term of `applyCap`, apart
// from the step gate (decision 5), and a re-bank starts only on a rung the curve calls safe (decision 8). Each step
// goes to the optional `onCurve` for the replay's chart. With the rung pinned, or while no stretch is ahead, none of
// it runs and the loaders pass everything through.
import { createAttemptLoader } from './attemptLoader.js';
import { FRONT_MAX_HEIGHT, createBankFront, parsePlaylist } from './bankFront.js';
import { createBankLoaders } from './bankLoader.js';
import { BANK_RUNG_TEXT, createBankRequests } from './bankRequests.js';
import { shortWanted, loweredDepth, releaseFull } from './bankDepth.js';
import { HOLE_S, bankedAhead } from './buffered.js';
import { chooseCurve, growth, limitFall, mergeStretches, rungSafe } from './bufferCurve.js';
import { champagneBase, champagneCeiling } from './champagne.js';
import { UNBOUNDED_S, clipStretches, restBuffered } from './filmEnd.js';
import { createLinkWindow } from './linkWindow.js';
import { TRUST_S, createTrust } from './trustLink.js';
import { createFloorHold } from './floorHold.js';
import { holdCause, holdEvent } from './holdTrace.js';
import { rungForLevel } from './ladder.js';
import { MAX_RETRY_DELAY_MS, RECONNECT_MS } from './reconnect.js';
import { createGearDriver } from './gearDriver.js';
import { createGearMemory } from './gearMemory.js';
import {
  INITIAL_BACKOFF,
  MOST_FETCHES_BEFORE_SWAP,
  UPGRADE_MIN_GROWTH,
  afterPass,
  chooseFilm,
  gateAllows,
  guardStart,
  guessTransferPerFilmS,
  mayStartPass,
  memoryAllows,
  passCountsAsFailed,
  passIsOvertaken,
  passLeadS,
  reserveBytes,
  restartCost,
  resumePaysRestart,
} from './heldUpgrade.js';
import { measurePass } from './heldUpgradePass.js';
import { STRETCH_AFTER_S } from './linkSupply.js';
import { createNoProgressLoader } from './noProgressLoader.js';
import { REBANK_UNDO_BELOW_S, rebankDecision } from './rebank.js';
import { createRungMarks } from './rungMarks.js';
import { BANK_LIMIT_BYTES, KEEP_BEHIND_S, createSegmentBank } from './segmentBank.js';
import { createStepGate } from './stepGate.js';
import {
  MAX_SAMPLES,
  addSample,
  fragmentKbps,
  lowerMiddle,
  networkGeneration,
} from './throughput.js';

export { RECONNECT_MS };
// Seconds of film the bank's front fetches beyond the curve's front need while it fetches at the highest banked
// rung (bank-fill-margin-plan.md): a dip in the link just before a stretch then cannot drop the ceiling to the
// lowest rung for want of film ahead.
export const FILL_MARGIN_S = 150;
// How often a fragment in flight is checked for hanging, for the floor hold, in ms.
export const HOLD_CHECK_MS = 2000;
// Fragments in a row that needed a retry before the rates for the rungs above 480p are forgotten.
export const RETRIED_CLEARS = 4;
// A fragment in flight longer than this many times its own duration (seconds of film) counts as one zero reading
// in the release's median, and one more for each further such span it hangs.
export const HUNG_FACTOR = 3;
// hls.js 1.7.4's `ErrorActionFlags.ResetMediaSource`: its error controller has already run `recoverMediaError` for
// an error carrying it (a const enum there, so no run-time export).
const RESET_MEDIA_SOURCE = 16;
// The buffer curve (buffer-curve-plan.md) is worked out once a step, in ms; the bank is off after this many steps
// in a row that do not need it (a quiet minute), and the front's rung rises at most once in RISE_EVERY_MS.
export const CURVE_EVERY_MS = 5000;
export const QUIET_STEPS = 12;
export const RISE_EVERY_MS = 60000;
// Off is a prompt release once the held run ends less than this many seconds past hls.js's buffered end.
export const RELEASE_WITHIN_S = 100;
// A stretch list with nothing in it needs nothing: the answer when no stretch is left.
// The chart's bank state for each phase of the engine's own.
const BANK_STATE_OF = { idle: 'off', armed: 'armed', on: 'on', turningOff: 'turningOff' };
const NO_STRETCH = { ceiling: null, needed: false, frontNeed: 0, curve: [] };
// While an episode runs the engine steps the bank this often, in ms, on the last `bankStretches`: the front has no
// timer of its own, so this tick hands it the film ahead and the need (`update`) as the film plays.
export const BANK_TICK_MS = 1000;

// kbit/s of one loaded fragment, timed from `loading.start` so the wait for the first byte counts; null with no
// start stamp. A fragment with no bytes, or no time between its start and end, gives 0, a negative rate, Infinity
// or NaN, which `addSample` (the only reader) drops.
function loadedKbps(stats) {
  const start = stats?.loading?.start;
  const ms = stats?.loading?.end - start;
  return Number.isFinite(start) ? Math.round((stats.loaded * 8) / ms) : null;
}

const retries = (max) => ({
  maxNumRetry: max,
  retryDelayMs: 1000,
  maxRetryDelayMs: MAX_RETRY_DELAY_MS,
  backoff: 'exponential',
});

/**
 * hls.js's `shouldRetry` hook: its own answer (`retry`), or a request that got no HTTP answer at all (status 0)
 * while retries remain, whatever `navigator.onLine` says: it is retried with backoff like a 5xx instead of
 * costing a rung. Timeouts and HTTP answers keep hls.js's decision.
 */
export function retryNoAnswer(retryConfig, retryCount, isTimeout, loaderResponse, retry) {
  return Boolean(
    retry || (!isTimeout && loaderResponse?.code === 0 && retryCount < retryConfig.maxNumRetry),
  );
}

// A 503 with Retry-After: 1 (the encoder catching up) is an error response, so errorRetry retries it.
const policy = (ttfbMs, loadMs, maxRetries) => ({
  default: {
    maxTimeToFirstByteMs: ttfbMs,
    maxLoadTimeMs: loadMs,
    timeoutRetry: retries(maxRetries),
    errorRetry: { ...retries(maxRetries), shouldRetry: retryNoAnswer },
  },
});

// The least film kept ahead on any level, in seconds (hls.js's `maxBufferLength`).
export const MIN_BUFFER_AHEAD_S = 120;
// The most film kept ahead on any level, in seconds (hls.js's `maxMaxBufferLength`).
export const MAX_BUFFER_AHEAD_S = 480;
// The byte budget between the two, in bytes (hls.js's `maxBufferSize`).
export const BUFFER_BUDGET_BYTES = 100 * 1000 * 1000;

/**
 * hls.js settings. The forward buffer is as deep as the byte budget allows at the level's peak bitrate, never
 * under MIN_BUFFER_AHEAD_S and never over MAX_BUFFER_AHEAD_S: eight minutes on the levels whose eight minutes
 * fit in 100 MB (240p, 360p, 480p), about 256 s at 720p, about 130 s at a 1080p transcode, and 120 s (the
 * original) on heavy originals. A deep buffer on the low levels banks film while the link is good. If the
 * browser's buffer fills, hls.js lowers its own ceiling and carries on.
 */
export function hlsConfig(startSeconds) {
  return {
    maxBufferLength: MIN_BUFFER_AHEAD_S,
    maxMaxBufferLength: MAX_BUFFER_AHEAD_S,
    maxBufferSize: BUFFER_BUDGET_BYTES,
    backBufferLength: 30,
    // Standard MediaSource only: iOS (ManagedMediaSource) plays natively instead.
    preferManagedMediaSource: false,
    // Only a manual level (`loadLevel`, set while the film bank is on) is kept through an error; in Auto, which
    // is every other case, hls.js's own rule leaves it as it was.
    preserveManualLevelOnError: true,
    startPosition: startSeconds > 0 ? startSeconds : -1,
    // A rung penalised by a fatal-looking blip may be chosen again after the minute the step gate asks for.
    errorPenaltyExpireMs: 60000,
    // A segment may take 120 s (hls.js's default); the no-progress loader ends one that has gone silent sooner.
    fragLoadPolicy: policy(10000, 120000, 8),
    playlistLoadPolicy: policy(10000, 20000, 6),
    manifestLoadPolicy: policy(10000, 20000, 4),
  };
}

/**
 * Starts `session` on `video`. `handlers`: onLevel(rung, { initial }), onThroughput(kbps),
 * onReconnecting(boolean), onSessionLost(), onFatal(), and the optional onStopped() (a 410: Admin stopped this
 * playback, so nothing is recovered), onNetworkError({ timeout }),
 * onFetching(rung) (the rung hls.js has started to fetch, ahead of the one being played),
 * onRebank('started' | 'done' | 'undone') (once for each, at the one place it happens; 'undone' only for a re-bank
 * that was under way and only while the record is still open: one under way when the playback ends is neither
 * done nor undone, so started may exceed done + undone by one), onMarksForgotten(n) (n hls.js fragment-error marks forgotten in one sweep),
 * the optional onCurve(step) (every 5 s, for the replay's chart: numbers only; curveStep.js has the shape),
 * the optional onHold(event) (for the replay's trace of the floor hold, numbers and words only: whenever a tier's armed or
 * engaged state changes, and at a re-bank's start, undo and end; holdTrace.js has the shape),
 * the optional onGear({ safetyDrops, forcedSafety, rateKbps }) (under the gear only, on the playhead and every fragment
 * event: the safety-net entries and forced ones since the last call, and r* in kbit/s or null with no plan; for the health
 * record),
 * and the look-ahead's record (train-lookahead-plan.md, 5b; no position is ever in it): onLookaheadHeld() (each
 * `bankStretches` list that holds a stretch, with whether one of them has begun and a function describing the stretch as
 * { needS, aheadS, rung } in whole seconds, `rung` the bank's rung id or null; the record calls it once per
 * stretch, at the first list saying it has begun after one that did not),
 * onBankRungChange() (the bank chose another rung while on) and onBankBypass() (a media request went to the
 * server through hls.js's own loader while the bank was on or turning off, or while a closed episode's front still
 * had a segment fetch in flight; the release and the bank's own fetcher are never counted). In Auto, on a ladder
 * with a 352p or 240p bottom and a 360p level, a deep buffer holds Auto at 360p or above while it is fetching there
 * and has had no fragment trouble; the cap never climbs above the level being fetched by more than one.
 * While the bank is on, the need handed to its front is the curve's front need plus `fillMarginS` (default
 * `FILL_MARGIN_S`) when the front fetches at the highest banked rung, and never when that need is 0.
 * `levelRule` is 'caps' (today's rules, the default) or 'gear' (gearing-plan.md, G4a1: in Auto the gear alone writes
 * hls.js's level and cap, and the step gate, the champagne ceiling, the floor hold and the re-bank are off; with the
 * film bank on the gear steers the front's rung and writes neither, G4b); no caller sets it before the flip. `gearMemory` is the playback's (`gearMemory.js`).
 * `heldUpgrade` (held-upgrade-plan.md, U2a-1; default true since F, false turns it off) lets the bank, once
 * the link has been idle for UPGRADE_IDLE_S, fetch film it holds at a lower rung again at its best banked rung and
 * swap each copy in whole (`heldUpgrade.js`); it calls `handlers.onHeldUpgradeStarted()` for each pass and
 * `handlers.onHeldUpgraded(filmMs)` for each segment swapped. Passed false, none of it runs.
 * `shortBuffer` (short-buffer-plan.md, S2; default false) keeps hls.js's own forward buffer short (`bankDepth.js`)
 * while the bank holds the film ahead, and raises it before the bank lets go. It is ignored under the gear and with
 * the rung pinned. It calls `handlers.onShortBufferPlayed(ms)`, `handlers.onReleaseAhead(s)` and
 * `handlers.onDepthReducedByHls()` for the record.
 * `fetch` is the film bank's (default: the browser's). Returns { destroy, bankStretches } and the bank's own
 * `bankOn`, `bankWrongRung` and `bankRelease`.
 */
export function startHlsJs({
  Hls,
  video,
  session,
  auto,
  startSeconds,
  handlers,
  now = () => Date.now(),
  clock = () => performance.now(), // the clock hls.js stamps `loading.start` with
  reconnectMs = RECONNECT_MS,
  fillMarginS = FILL_MARGIN_S,
  fetch: fetchFn,
  // The level rule (gearing-plan.md, "The seam and the flip"): 'caps' is today's rules, 'gear' the gear's. An internal
  // option: no caller, setting, URL or stored value sets it before the flip. `gearMemory` is the playback's
  // (`gearMemory.js`, held by `useStream`); an engine built without one has a memory of its own.
  levelRule = 'caps',
  heldUpgrade = true,
  shortBuffer = false,
  gearMemory = createGearMemory({ now: clock, generation: networkGeneration }),
}) {
  const gear = levelRule === 'gear' && auto; // a pinned quality is never the gear's
  const config = hlsConfig(startSeconds);
  // The film bank's loaders wrap today's, and ask `decider` about every request: with no bank episode it passes them
  // all, so nothing changes until a stretch is near. A pinned rung never has a bank: today's loader alone.
  const waiting = new Set(); // the requests hls.js waits on the bank for
  const finishing = new Set(); // fronts of closed episodes still finishing a fetch; a destroy stops them
  let episode = null; // while the bank is armed, on or turning off: { front, requests, rungIds }
  const decider = {
    // Stryker disable next-line BooleanLiteral: `?? false` applies only with no episode, when `decider.fragmentLoaded` (`episode?.…`) does nothing with the copy: the mutant only costs a byte copy.
    armed: () => episode?.requests.armed() ?? false,
    fragmentRequest(request, reply) {
      if (episode === null) return { action: 'pass' };
      // The requests hls.js is waiting on, until each is answered, failed, timed out or aborted.
      const token = {};
      let over = false;
      const ended = () => {
        over = true;
        waiting.delete(token);
      };
      const decision = episode.requests.fragmentRequest(request, {
        success: (...args) => {
          ended();
          reply.success(...args);
        },
        error: (...args) => {
          ended();
          reply.error(...args);
        },
        timeout: () => {
          ended();
          reply.timeout();
        },
      });
      if (decision.action !== 'wait') return decision;
      if (!over) waiting.add(token);
      return {
        ...decision,
        cancel: () => {
          ended();
          // Stryker disable next-line OptionalChaining: the one decision with no cancel (the wrong-rung answer) has replied already, so its loader is done and never calls cancel
          decision.cancel?.();
        },
      };
    },
    fragmentLoaded: (loaded) => episode?.requests.fragmentLoaded(loaded),
    playlistText: (context) => episode?.requests.playlistText(context) ?? null,
  };
  // The link window (buffer-curve-plan.md, decision 1), fed by hls.js's own fragment loads and by the bank front's.
  // Nothing reads it yet.
  const linkWindow = createLinkWindow({ now });
  // The link supply estimate (gearing-plan.md, G1a, G1b), fed by every network attempt hls.js's own loader makes and
  // by the bank front's (with the bank on). Only the gear reads it. It is the playback's, not the engine's: the
  // in-flight reading is this engine's.
  const supply = gearMemory.supply;
  // Trust in the link inside a mapped stretch (trust-the-link-plan.md): the engine's, so it survives a seek and the
  // curve's episode closes. A failed or no-progress attempt, of hls.js's loader or the front's, takes it away.
  const trust = createTrust({ now });
  let trusted = false; // the last curve step's answer
  const noteAttempt = (report) => {
    if (report.cause === 'timeout' || report.cause === 'failure') trust.failed();
  };
  // When any request last went to the session, the front's, a pass's or hls.js's own (clock ms): a pass may start only
  // after UPGRADE_IDLE_S of none, so the server's run has stopped. Watched only with the option on.
  let lastRequestAt = clock();
  const touchRequest = () => {
    lastRequestAt = clock();
  };
  const callFetch = fetchFn ?? ((...args) => globalThis.fetch(...args));
  const frontFetch = heldUpgrade
    ? (...args) => {
        touchRequest();
        return callFetch(...args);
      }
    : fetchFn;
  // The front's attempts end here (a segment's whole body counts); the lazy form keeps the off path as it was.
  const recordAttempt = heldUpgrade
    ? (report) => {
        touchRequest();
        noteAttempt(report);
        supply.record(report);
      }
    : (report) => {
        noteAttempt(report);
        supply.record(report);
      };
  // hls.js's own loaders, with the option on: a request that reaches the server counts as open until it ends, and its
  // end stamps the idle clock (a pass never starts beside one, and waits 130 s from its end). Requests the bank
  // answers never reach the inner loader, so they leave the clock alone.
  let openLoads = 0;
  const watchLoader = (Base) =>
    heldUpgrade
      ? class extends Base {
          load(context, config, callbacks) {
            openLoads += 1;
            let open = true;
            this.closeWatch = () => {
              if (!open) return;
              open = false;
              openLoads -= 1;
              touchRequest();
            };
            const ends =
              (name) =>
              (...args) => {
                this.closeWatch();
                return callbacks[name]?.(...args);
              };
            super.load(context, config, {
              ...callbacks,
              onSuccess: ends('onSuccess'),
              onError: ends('onError'),
              onTimeout: ends('onTimeout'),
              onAbort: ends('onAbort'),
            });
          }
          abort() {
            this.closeWatch?.();
            super.abort();
          }
          destroy() {
            this.closeWatch?.();
            super.destroy();
          }
        }
      : Base;
  gearMemory.inFlight = () => [
    ...attempts.inFlight(),
    ...(episode?.front.inFlight() ?? []),
    ...[...finishing].flatMap((front) => front.inFlight()), // a closed episode's front, still finishing a fetch
  ];
  const attempts = createAttemptLoader(createNoProgressLoader(Hls.DefaultConfig.loader), {
    now: clock,
    onAttempt: recordAttempt,
    generation: networkGeneration,
  });
  const innerF = watchLoader(attempts.Loader);
  const loaders = auto
    ? createBankLoaders({
        InnerF: innerF,
        InnerP: watchLoader(Hls.DefaultConfig.loader),
        bank: decider,
        now: clock,
        onFetched: ({ rung: level, film, w, d }) => {
          const l = hls.levels[level];
          if (l) {
            linkWindow.add({
              rung: rungForLevel(renditions, l),
              rate: l.bitrate / 1000,
              film,
              w,
              d,
              inStretch: inKnownStretch(),
            });
          }
        },
        onPass: () => {
          // A release is the bank handing hls.js back its own loading, not a bypass.
          if (releasing) {
            releasing = false;
            return;
          }
          if (phase === 'on' || phase === 'turningOff' || frontBusy()) handlers.onBankBypass?.();
        },
      })
    : null;
  const hls = new Hls({
    ...config,
    // `fLoader` is set here, not in `hlsConfig`, because only here is `Hls` at hand.
    fLoader: loaders ? loaders.fLoader : innerF,
    ...(loaders ? { pLoader: loaders.pLoader } : {}),
  });
  const gate = createStepGate({ now });
  const marks = createRungMarks({ now });
  const { Events, ErrorTypes, ErrorDetails } = Hls;
  let top = 0;
  let applied = null; // the cap on hls.js: the lower of the step gate's level and the champagne ceiling
  let gateCap = null; // the step gate's own level
  let ceiling = 0; // the champagne ceiling last worked out
  let curveCeiling = null; // the buffer curve's ceiling as a level index, null for none (its own term, never the champagne's)
  let shownLevel = null; // the level on screen (LEVEL_SWITCHED), for the chart
  const startedAt = clock();
  let initial = true;
  let lost = false;
  // Held-film upgrade, decision 2: every case where playback needs the link cancels the pass first and holds back
  // any new one until the bank step after it (`stepBank` clears the hold at its end), so a pass never starts in the
  // step of a seek, stall, network change, reconnect, stop or phase change. The front's own entry points cancel too,
  // with their own reasons, but later and not for every case.
  let passHeldBack = false;
  const givePassWay = (reason) => {
    if (!heldUpgrade) return;
    passHeldBack = true;
    episode?.front.cancelUpgrade(reason);
  };
  // Admin stopped this playback (410), or the session is gone (404): once, whichever of hls.js's requests or the
  // film bank's front hears it first.
  const endStopped = () => {
    if (lost) return;
    lost = true;
    givePassWay('admin-stop');
    handlers.onStopped?.();
  };
  const endLost = () => {
    if (lost) return;
    lost = true;
    givePassWay('session-ended');
    handlers.onSessionLost();
  };
  let reconnecting = false;
  let timer = null; // the one pending restart, if any
  const hold = createFloorHold(); // the 360p tier
  const hold480 = createFloorHold(); // the 480p tier (hold-480p-plan.md), read at the 480p level's peak
  let holdLevel = null; // the 360p level of a ladder with a 352p or 240p bottom (the only kind that is held)
  let hold480Level = null; // the 480p level above it, when the ladder has one (else no 480p tier)
  // Stryker disable next-line BooleanLiteral: set by the first reevaluateHold (at MANIFEST_PARSED) before a fragment can be buffered; a ladder with no hold never reads it
  let ok360 = false; // as of the last evaluation: the 360p tier armed, the cap and the fetch at or above its level
  // Stryker disable next-line BooleanLiteral: set by the first reevaluateHold (at MANIFEST_PARSED) before a fragment can be buffered; a ladder with no 480p tier never reads it
  let ok480 = false; // the same for the 480p tier (a re-bank to that level needs, and keeps, it)
  // Stryker disable next-line BooleanLiteral: read first as `wasEngaged360`, used only with a re-bank under way, which starts only after a reevaluateHold has set it.
  let engaged360 = false; // ok360 and no trouble: the tier writes its floor
  let floorSet = 0; // what `minAutoBitrate` was last set to
  let holdFloor = 0; // the floor hold's share of it (bit/s)
  let rebankFloor = 0; // the re-bank's share: the new rung's bitrate while a re-bank is under way
  let rebankLevel = null; // the level that re-bank fetches at
  // Stryker disable next-line BooleanLiteral: set false when a re-bank starts, the only time it is read
  let flushed = false; // BUFFER_FLUSHED has come for the re-bank's own flush
  let flushEnd = null; // where the buffer ended as the flush was asked for: done when the refetch has covered it
  let flushFrom = null; // where that flush starts: hls.js's own flushes (back buffer) are not it
  // Stryker disable next-line ArrayDeclaration: an entry with no start or end is kept by FRAG_BUFFERED's filter but dropped by `pruneBanked`, which runs before every reader of the list (`rebankDecision`).
  let banked = []; // the fragments in the buffer, { start, end, level }, from FRAG_BUFFERED
  let loadingFrag = null; // the newest media fragment asked for and not yet buffered (null: none in flight)
  let lastTroubleAt = null; // when fragment trouble or a stall was last seen (ms on `now`)
  let lastStepDownAt = null;
  let lastRebankAt = null;
  let lastUndoAt = null;
  let fetched = null; // the level hls.js is fetching (LEVEL_SWITCHING), null until the first
  // Stryker disable next-line BooleanLiteral: no sample or headroom rate exists until a loaded fragment, which clears it, so nothing that reads it can tell
  let troubled = false; // a fragment timed out or got no answer, and none has loaded since
  let samples = []; // the newest fragment rates (kbit/s) for the hold, under `samplesNetwork`
  let headroom = []; // the newest first-byte fragment rates (kbit/s), retried fragments left out
  let retriedRun = 0; // fragments in a row that needed a retry
  let samplesNetwork = networkGeneration();
  let inFlight = null; // the fragment hls.js is loading, whose hang the release reads
  let holdTimer = null; // the one check for a hung fragment, running while a fragment loads
  let bank = null; // while the film bank is on: { levelAt(seconds), frontLevel() } (hls.js level indices)
  let destroyed = false;
  const store = auto ? createSegmentBank() : null; // the film bank's segments and playlists
  let phase = 'idle'; // the bank's: idle, armed, on, turningOff
  let releasing = false; // the decider is releasing: the pass about to follow is not counted as a bypass
  // A front of a closed episode that is still finishing has a segment fetch in flight (its playlist fetches and
  // its retry waits for them are not: hls.js is not fetching against them). While an episode runs the phase
  // says so, and an armed front has fetched no segment.
  const frontBusy = () =>
    [...finishing].some((front) => front.fetching() !== null || front.boundaryFetching() !== null);
  let stretchList = null; // the last bankStretches: the merged-stretch list, null when lapsed or unknown
  let answer = null; // the last usable `chooseCurve` answer (an unusable step keeps it)
  // The Auto cap as limited to one rung at a fall (bufferCurve.js `limitFall`): a rung id, null for none (the top),
  // undefined while none is held (the start, a closed episode, a seek). `answer.ceiling` stays the curve's own.
  let heldCap;
  let lastFallAt = null; // when the cap last fell (clock ms): the next fall waits FALL_DWELL_S
  let lastCurveAt = null; // when the curve was last worked out (clock ms)
  let quietSteps = 0; // usable steps in a row that did not need the bank
  let lastRiseAt = null; // when the front's rung last rose (clock ms)
  let lastLink = null; // the last usable link measure: the bank's own held answers starve the window while on
  let lastEmitAt = null; // when `onCurve` was last called (clock ms)
  // Stryker disable next-line BooleanLiteral: read only in the on phase, which turnOn enters after setting it false
  let offDecided = false; // the bank is on but off by the curve's rule: need 0 until the prompt release
  // Where loading resumes: the playhead as last seen with media loaded (-1: from the start), else the start asked
  // for. hls.js reloads from `config.startPosition` when it reattaches the media on its own (after a reset), and the
  // playhead reads 0 by then, so that setting follows the playhead too and never takes the film back to where it began.
  let resumeAt = config.startPosition;
  const rememberPlayhead = () => {
    if (video.readyState === 0) return;
    resumeAt = video.currentTime > 0 ? video.currentTime : -1;
    hls.config.startPosition = resumeAt;
  };

  // The end of the film (dip-plan.md, Phase 4): the media's duration, else the playlist's total, and the
  // playlist's last fragment, which the buffer must reach the middle of. With the rest of the film buffered no rule of ours lowers the cap or the rung, and the
  // film ahead counts as unbounded for them.
  const filmDetails = () => hls.levels?.[fetched ?? 0]?.details;
  const filmDurationS = () => {
    const media = video.duration;
    return Number.isFinite(media) && media > 0 ? media : filmDetails()?.totalduration;
  };
  const restIsBuffered = () =>
    restBuffered({
      playheadS: video.currentTime,
      aheadS: bankedAhead(video),
      lastFragment: filmDetails()?.fragments?.at(-1),
    });
  // The film ahead the cap, hold and re-bank rules read from the buffer: unbounded once the rest is buffered.
  const ruleAheadS = () => (restIsBuffered() ? UNBOUNDED_S : bankedAhead(video));
  // The known stretches the curve and the re-bank test read: those past the film's end dropped, the one crossing it cut.
  const curveStretches = () => clipStretches(stretchList, filmDurationS() - video.currentTime);

  // The one writer of `minAutoBitrate`: the larger of the hold's floor and the re-bank's.
  const writeFloor = () => {
    const floor = Math.max(holdFloor, rebankFloor);
    if (floor === floorSet) return;
    floorSet = floor;
    hls.config.minAutoBitrate = floor;
  };

  // The short buffer (short-buffer-plan.md, decisions 3 to 5). `writeDepth` is the one writer of hls.js's
  // `maxMaxBufferLength` (`maxBufferLength` is never touched, nothing is flushed). The invariant: the depth is the saved
  // full value whenever `bank` is null, so every way the bank lets go raises first.
  let shortOption = shortBuffer === true && !gear;
  // Stryker disable next-line BooleanLiteral,ConditionalExpression: a pinned rung never reaches the bank's on branch, so shortOption is never read (BooleanLiteral: `false` to `true`; ConditionalExpression: `if (false)` is equivalent, and `if (true)` is killed by the short-buffer tests)
  if (!auto) shortOption = false;
  let shortOn = false; // the depth is lowered
  let depthSaved = null; // the value found at the lowering
  let depthShort = null; // the short depth written at the lowering
  let depthWritten = null; // the value in force that we wrote while short (the short depth, or a cap below it)
  let depthCap = Infinity; // the least value hls.js wrote while short: the most it allows
  let raisedAt = null; // when the raise now in force was made (clock ms); null until one, cleared by any lowering
  let loweredThisEpisode = false; // the depth was lowered since this episode began
  let shortCountAt = null; // when the playback with the depth lowered was last counted (clock ms)
  const setDepth = (value) => {
    if (hls.config.maxMaxBufferLength !== value) hls.config.maxMaxBufferLength = value;
  };
  // `skip`: the interval just ended had hls.js's own write above the short depth in it, so it is not counted.
  // The same signals health.js stops watched time on: the media element waiting, until it is playing again.
  let stalledNow = false;
  const countShort = (skip = false) => {
    const at = clock();
    if (shortCountAt !== null && !skip && !video.paused && !stalledNow) {
      handlers.onShortBufferPlayed?.(at - shortCountAt);
    }
    shortCountAt = shortOn ? at : null;
  };
  // hls.js writes `maxMaxBufferLength` too (a buffer-full error: base-stream-controller.ts `reduceMaxBufferLength`),
  // and may raise it above the short depth. A value other than the one we wrote while short is hls.js's: counted once,
  // remembered as the cap (the most it allows). Unless the same call raises, the short depth is written again, never
  // above the cap. Returns whether it left the depth above what we want while short.
  const meetHlsDepth = (raising) => {
    if (!shortOn) return false;
    const found = hls.config.maxMaxBufferLength;
    if (found === depthWritten) return false;
    handlers.onDepthReducedByHls?.();
    depthCap = Math.min(depthCap, found);
    depthWritten = Math.min(depthShort, depthCap);
    if (!raising) setDepth(depthWritten);
    return found > depthWritten;
  };
  // What a raise writes: the saved full value; a cap below the short depth scales it as hls.js alone would have
  // (saved x cap / short); a cap at or above the short depth is the most it allows. Never above the saved value.
  const raisedDepthS = () => {
    const full = Number.isFinite(depthSaved) && depthSaved > 0 ? depthSaved : MAX_BUFFER_AHEAD_S;
    // Stryker disable next-line EqualityOperator: the cap never equals the short depth: a write of exactly the short depth is only seen as hls.js's when what we wrote is already below it
    if (depthCap < depthShort) return (full * depthCap) / depthShort;
    return Math.min(full, depthCap);
  };
  const writeDepth = (short) => {
    countShort(meetHlsDepth(shortOn && !short));
    if (short === shortOn) return;
    if (short) {
      const found = hls.config.maxMaxBufferLength;
      depthSaved = found;
      depthCap = Infinity;
      depthShort = loweredDepth(found);
      depthWritten = depthShort;
      setDepth(depthShort);
      raisedAt = null;
      loweredThisEpisode = true;
      shortCountAt = clock();
    } else {
      setDepth(raisedDepthS());
      raisedAt = clock();
      shortCountAt = null;
    }
    shortOn = short;
  };
  // The bank is on and hls.js's depth should be short, by `shortWanted`, on this tick.
  const depthStep = () => {
    const t = video.currentTime;
    writeDepth(
      shortWanted({
        optionOn: shortOption,
        gear,
        pinned: !auto,
        phase,
        offDecided,
        heldAheadS: store.filmAheadHeld(t),
        cutsAnswered: store.cutsAnswered(bufferEnd(t, pending), t + MAX_BUFFER_AHEAD_S),
        filmLeftS: filmDurationS() - t,
        wasShort: shortOn,
      }),
    );
  };
  // The least film hls.js had ahead at a release, for the record (option on, bank on).
  const noteReleaseAhead = () => {
    if (!shortOption || bank === null) return;
    const t = video.currentTime;
    handlers.onReleaseAhead?.(bufferEnd(t, pending) - t);
  };
  // Today's release condition and, once the depth was lowered in this episode, that hls.js is full again.
  const releaseIsReady = () => {
    if (!heldRunEndsNearBuffer()) return false;
    if (!shortOption || !loweredThisEpisode) return true;
    writeDepth(false); // never release with the depth lowered
    const t = video.currentTime;
    return releaseFull({
      raised: !shortOn,
      heldEndS: t + store.filmAheadHeld(t),
      bufferEndS: bufferEnd(t, pending),
      t,
      depthS: hls.config.maxMaxBufferLength,
      sinceRaiseS: raisedAt === null ? null : (clock() - raisedAt) / 1000,
    });
  };

  // The hold's trace for the replay rig (`onHold`, holdTrace.js): each tier's state as last told, and the last
  // evaluation's reading. Nothing here is read by a rule.
  const holdSeen = {
    '360p': { armed: false, engaged: false },
    '480p': { armed: false, engaged: false },
  };
  let holdReading = null;
  // The one place `onHold` is called: a listener that throws breaks nothing here.
  const tellHold = (tier, state, { rebank = null, cause = null } = {}) => {
    try {
      handlers.onHold?.(
        holdEvent({
          at: Math.round(clock() - startedAt),
          tier,
          state,
          reading: holdReading,
          troubled,
          gateCap,
          applied,
          fetched,
          rebank,
          cause,
        }),
      );
    } catch {
      // The rig's business: nothing here may break playback.
    }
  };
  // Tells when a tier's armed or engaged state has changed since it was last told; `reset` says a reset did it.
  const noteHold = (tier, next, { aheadS, reset = false }) => {
    if (!handlers.onHold) return;
    const seen = holdSeen[tier];
    if (seen.armed === next.armed && seen.engaged === next.engaged) return;
    holdSeen[tier] = next;
    tellHold(tier, next, { cause: reset ? 'reset' : holdCause(seen, next, { aheadS, troubled }) });
  };
  // A re-bank's step, told on the tier of its own level (a level with no tier of its own keeps the 360p tier's rule).
  const tellRebank = (rebank, cause = null) => {
    if (!handlers.onHold) return;
    const tier = rebankLevel === hold480Level ? '480p' : '360p';
    tellHold(tier, holdSeen[tier], { rebank, cause });
  };

  // Ends a re-bank: the floor comes off. Two ways, by whether the link is to blame (dip-plan.md, Phase 3).
  // `undoRebank` is for a fault, and starts the ten minutes of cool-down, but only when a re-bank is under way: a
  // fault with none running has nothing to cool down from (trouble and stalls are spaced by the quiet time on
  // `lastTroubleAt`). `clearRebank` is the same clean-up with no cool-down. Every caller names its `cause` for the
  // hold's trace (`onHold`): the word the event carries when it ends a re-bank.
  //   fault (`undoRebank`): `bank-low`, the bank under REBANK_UNDO_BELOW_S (rebankStep); `trouble`, a lost or failed
  //     fragment (the fragment-trouble branch of the error handler); `curve-cap`, the curve's cap under the re-bank's
  //     level (setCurveCeiling); `stall` (onWaiting); `tier-lost`, the floor tier letting go (reevaluateHold's `lost`);
  //     `restart`, after a fatal network error or `online` (restart).
  //   no fault (`clearRebank`): `seek` (onSeeking); `network`, a new network (currentSamples); `bank-on`, the film
  //     bank turning on (undoIfRebanking); `destroy`.
  const clearRebank = (cause) => {
    // Only a re-bank under way is counted: most callers run whether or not there is one.
    if (rebankFloor > 0) {
      handlers.onRebank?.('undone');
      tellRebank('undo', cause);
    }
    rebankFloor = 0;
    rebankLevel = null;
    writeFloor();
  };
  const undoRebank = (cause) => {
    if (rebankFloor > 0) lastUndoAt = now();
    clearRebank(cause);
  };
  const undoIfRebanking = () => {
    if (rebankFloor > 0) clearRebank('bank-on');
  };

  // Both tiers let go at once, as fragment trouble, a new network and the bank turning on do.
  const resetHolds = () => {
    hold.reset();
    hold480.reset();
    noteHold('360p', { armed: false, engaged: false }, { aheadS: null, reset: true });
    noteHold('480p', { armed: false, engaged: false }, { aheadS: null, reset: true });
    // Stryker disable next-line BooleanLiteral: read again only after the next reevaluateHold has set it (every caller but bankOn goes on to applyCap; bankOn's bank suspends the tiers until the release evaluates)
    ok360 = false;
    // Stryker disable next-line BooleanLiteral: read again only after the next reevaluateHold has set it (every caller but bankOn goes on to applyCap; bankOn's bank suspends the tiers until the release evaluates)
    ok480 = false;
    // Stryker disable next-line BooleanLiteral: read again only after the next reevaluateHold has set it, and `lost` uses it only with a re-bank under way, which every caller has undone first
    engaged360 = false;
  };

  // The samples, emptied first when the network has changed since they were taken.
  const currentSamples = () => {
    if (samplesNetwork !== networkGeneration()) {
      clearRebank('network');
      samples = [];
      headroom = [];
      retriedRun = 0;
      samplesNetwork = networkGeneration();
      // With the rest of the film buffered nothing is left to fetch, so nothing is taken back (dip-plan.md, Phase 4).
      if (!restIsBuffered()) {
        ceiling = champagneBase(hls.levels); // nothing measured on this link has earned a rung above 480p
        resetHolds(); // the link it was armed on is gone
      }
    }
    return samples;
  };

  // How many zero readings the fragment in flight adds to the release's median: one for each HUNG_FACTOR times its
  // duration it has been loading (counted from its request), so a dead spell outweighs the fast samples before it.
  // 0 when none is loading, or when its duration or start is not known.
  const hungZeros = () => {
    const stats = inFlight?.stats;
    if (!stats || stats.aborted || stats.loading.end > 0) return 0;
    // hls.js starts `start` at 0 until the request is made, so a 0 means unknown: fall back to the first byte, and
    // with neither stamp count nothing (counting from 0 would read the whole page's lifetime as one hang).
    const { start, first } = stats.loading;
    const started = start > 0 ? start : first;
    if (!(started > 0)) return 0;
    const spanMs = HUNG_FACTOR * inFlight.duration * 1000;
    if (!(spanMs > 0)) return 0;
    const zeros = Math.floor((clock() - started) / spanMs);
    // No more than the samples kept: that many zeros already make the median zero.
    return zeros > 0 ? Math.min(zeros, MAX_SAMPLES) : 0;
  };

  const stopHoldTimer = () => {
    clearInterval(holdTimer);
    holdTimer = null;
    inFlight = null;
  };

  // Raises hls.js's minimum bitrate to the 480p level, or the 360p one, while the buffer is deep, the cap allows
  // it, hls.js is already fetching at or above it and no fragment is in trouble. Two tiers, each its own hold read
  // at its level's peak; the higher engaged tier writes the floor (hold-480p-plan.md).
  const reevaluateHold = () => {
    if (bank || holdLevel === null) return;
    const recent = currentSamples();
    // The arming and the release read the same robust figure, the lower middle of the recent samples: one slow
    // fragment among fast ones cannot let go of the floor, a slow link does. The release adds a zero for each
    // span a fragment hangs (`hungZeros`), so a dead spell still lets go.
    const zeros = hungZeros();
    const reading = {
      aheadS: ruleAheadS(),
      armKbps: lowerMiddle(recent),
      releaseKbps: lowerMiddle([...recent, ...Array(zeros).fill(0)]),
      hungZeros: zeros,
    };
    const bitrate = hls.levels[holdLevel]?.bitrate ?? 0; // bit/s, the variant's peak
    // With no 480p tier (`hold480Level` null) there is no such level: 0, and that tier is never armed.
    const bitrate480 = hls.levels[hold480Level]?.bitrate ?? 0;
    // A cap or a fetch not yet known (null) reads as 0, under every level a tier holds (index 1 or more).
    const reached = (level) => applied >= level && fetched >= level;
    const wasEngaged360 = engaged360;
    const armed360 = hold.update({ ...reading, rateKbps: bitrate / 1000 });
    const armed480 = hold480.update({ ...reading, rateKbps: bitrate480 / 1000 });
    ok360 = armed360 && reached(holdLevel);
    ok480 = armed480 && reached(hold480Level);
    engaged360 = ok360 && !troubled;
    const engaged480 = ok480 && !troubled;
    if (handlers.onHold)
      holdReading = { ...reading, rate360: bitrate / 1000, rate480: bitrate480 / 1000 };
    noteHold('360p', { armed: armed360, engaged: engaged360 }, reading);
    noteHold('480p', { armed: armed480, engaged: engaged480 }, reading);
    holdFloor = engaged480 ? bitrate480 : engaged360 ? bitrate : 0;
    // A re-bank needs its own level's tier: undone when that tier lets go (`troubled` undoes on its own). The 360p
    // level and a level with no tier of its own keep the 360p tier's rule: the hold let go, the bank is no longer
    // deep and safe (a re-bank to 360p started with that tier engaged, so that is `!ok360` as well).
    if (rebankFloor > 0) {
      let lost = wasEngaged360 && !engaged360;
      if (rebankLevel === hold480Level) lost = !ok480;
      if (lost) undoRebank('tier-lost');
    }
    writeFloor();
  };

  // Banked fragments still in the buffer: an entry stays while its middle is inside a buffered range.
  const pruneBanked = () => {
    const { buffered } = video;
    banked = banked.filter((f) => {
      const mid = (f.start + f.end) / 2;
      for (let i = 0; i < buffered.length; i += 1) {
        if (buffered.start(i) <= mid && mid <= buffered.end(i)) return true;
      }
      return false;
    });
  };

  // Re-bank, once per tick: undo it when the bank runs low, call it done when the buffer reaches the end it had at the flush, and otherwise ask
  // `rebankDecision`. The floor is raised BEFORE the flush, so hls.js refetches at the new rung and not the old.
  // Auto only; a pinned quality never re-banks.
  const rebankStep = () => {
    if (!auto || bank || gear) return; // the re-bank does not run under the gear (gearing-plan.md)
    const restDone = restIsBuffered();
    const aheadS = restDone ? Infinity : bankedAhead(video);
    if (rebankFloor > 0) {
      if (aheadS < REBANK_UNDO_BELOW_S) {
        undoRebank('bank-low');
      } else if (flushed && video.currentTime + aheadS >= flushEnd - HOLE_S) {
        handlers.onRebank?.('done');
        tellRebank('done');
        rebankFloor = 0;
        rebankLevel = null; // no cool-down: the next rung can come after the quiet time
        lastRebankAt = now();
        writeFloor();
      }
      return;
    }
    if (restDone) return; // nothing is left to fetch: a flush would throw away film that cannot come back
    pruneBanked();
    const decision = rebankDecision({
      levels: hls.levels,
      applied,
      fetched,
      banked,
      playhead: video.currentTime,
      aheadS,
      headroom,
      inFlight: loadingFrag !== null,
      troubled,
      now: now(),
      lastTroubleAt,
      lastStepDownAt,
      lastRebankAt,
      lastUndoAt,
      inStretch: inKnownStretch(),
      longGrowth: (level) => {
        const long = currentLongLink();
        // `rebankDecision` refuses a level that is not there before it asks.
        return long === null ? null : growth(long, { rate: hls.levels[level].bitrate / 1000 });
      },
      // A level with a tier starts only when that tier is engaged; one with none has no such condition.
      tierEngaged: (level) => (level === hold480Level ? ok480 : level === holdLevel ? ok360 : true),
      curveSafe: (level, filmAheadS) =>
        rungSafe({
          stretches: curveStretches(),
          filmAhead: filmAheadS,
          link: currentLink() ?? currentLongLink() ?? lastLink,
          longLink: currentLongLink(),
          rungs: curveRungs(),
          index: level,
          bankOn: false,
          leadS: leadS(),
        }),
    });
    if (!decision) return;
    handlers.onRebank?.('started');
    rebankFloor = hls.levels[decision.level].bitrate;
    rebankLevel = decision.level;
    tellRebank('start');
    flushed = false;
    lastRebankAt = now(); // every attempt is spaced by the quiet time: no flush, clear, refill loop
    flushFrom = decision.from;
    flushEnd = video.currentTime + aheadS;
    writeFloor();
    hls.trigger(Events.BUFFER_FLUSHING, {
      startOffset: decision.from,
      endOffset: Infinity,
      type: null,
    });
  };

  // The buffer curve's cap as a number: no ceiling is no cap.
  const curveCap = () => curveCeiling ?? Infinity;

  // The one place the cap is worked out: the step gate's level, never above the champagne ceiling or the curve's.
  // A gate level above the champagne ceiling is pulled down to it, so a ceiling that comes back climbs a rung at a
  // time. The curve's ceiling is its own term, kept apart from the gate.
  const applyCap = () => {
    if (bank || gear) return; // the bank's manual level, or the gear, is in charge
    if (auto && gateCap !== null) {
      currentSamples();
      const raised = champagneCeiling({
        levels: hls.levels,
        applied: applied ?? 0,
        count: headroom.length,
        aheadS: ruleAheadS(),
        kbps: lowerMiddle(headroom),
        troubled,
        bank: {
          budgetBytes: BUFFER_BUDGET_BYTES,
          minS: MIN_BUFFER_AHEAD_S,
          maxS: MAX_BUFFER_AHEAD_S,
        },
      });
      // While the last fragments needed a retry (until a clean one loads) the ceiling never rises.
      // With the rest of the film buffered the ceiling never falls and the gate is not stepped down (Phase 4).
      const restDone = restIsBuffered();
      if (restDone) ceiling = Math.max(ceiling, raised);
      else ceiling = retriedRun > 0 ? Math.min(raised, ceiling) : raised;
      // A pull down to the champagne ceiling is a step down for the gate only below the curve's cap (`switched`
      // leaves a gate already at or below the ceiling alone).
      if (!restDone && ceiling < curveCap()) gateCap = gate.switched(ceiling);
      const level = Math.min(gateCap, ceiling, curveCap());
      if (level !== applied) {
        applied = level;
        hls.autoLevelCapping = level;
      }
    }
    reevaluateHold();
  };

  // The step gate moved to `level` (or is asked again): the cap follows.
  const cap = (level) => {
    gateCap = level;
    applyCap();
  };

  // The step gate's cap goes up to `level` at once (trust-the-link-plan.md, decision 5); the gate never lowers it here.
  const raiseGate = (level) => cap(gate.raiseTo(level));

  // The curve's ceiling (a level index, or null) is written and the cap follows. A fall is obeyed at once (it is
  // only set at a step); a lift starts the gate again one level above what hls.js fetches. While the bank is on the
  // cap is not in play: the release starts the gate itself.
  const setCurveCeiling = (level) => {
    const before = curveCap();
    curveCeiling = level;
    // With no gate (a pinned quality, or before the manifest) there is nothing for the cap to follow: `applyCap`
    // leaves it alone. A re-bank holds `minAutoBitrate` at its rung, so hls.js would keep fetching it: undo it under
    // a lower ceiling (`rebankLevel` is null with none under way, and no cap is under 0).
    if (curveCap() < rebankLevel) undoRebank('curve-cap');
    // The gate restarts only when a cap that was holding it down is lifted (train-lookahead-plan.md, decision 10).
    if (curveCap() > before && before < gateCap && !bank && fetched !== null)
      cap(gate.start(Math.min(gateCap, fetched + 1)));
    else applyCap();
  };

  // The hole hls.js plays across when it picks its next fragment (`getFwdBufferInfo`): `maxBufferHole`, none
  // while paused or just after a backward seek (the playhead is behind where the last time update left it).
  let lastTime = 0;
  let lastHole = 0; // the hole used for the last level written
  let pending = null; // the fragment loaded and not yet appended, { sn, level, start, end }
  const holeS = () =>
    video.paused || lastTime > video.currentTime ? 0 : (hls.config.maxBufferHole ?? 0);

  // The first film second hls.js has not got from `t` on, by its own rule (`buffer-helper.ts`): the end of the
  // buffered range holding `t`, ranges less than a hole apart (or touching) counting as one; `t` itself when
  // none holds it (a range starts within a hole of `t` counts as holding it, as in hls.js's `bufferedInfo`).
  // `extra` is a range about to be appended (a loaded fragment), added to the buffered ones.
  const bufferEnd = (t, extra = null) => {
    const { buffered } = video;
    // Stryker disable next-line ArrayDeclaration: a string in place of a first range has no start or end: it compares equal to every range in the sort, never merges with one and never matches findLast
    const ranges = [];
    for (let i = 0; i < buffered.length; i += 1) {
      ranges.push({ start: buffered.start(i), end: buffered.end(i) });
    }
    if (extra) ranges.push(extra);
    ranges.sort((x, y) => x.start - y.start);
    const hole = holeS();
    // Stryker disable next-line ArrayDeclaration: a string in place of a first range has no start or end: it never merges with a range and never matches findLast
    const merged = [];
    for (const r of ranges) {
      const last = merged.at(-1);
      if (last && (r.start <= last.end || r.start - last.end < hole))
        last.end = Math.max(last.end, r.end);
      else merged.push({ ...r });
    }
    return merged.findLast((r) => r.start <= t + hole && t < r.end)?.end ?? t;
  };

  // hls.js's next fragment is the one at `position`: it is loaded at the rung the bank holds there, or, past
  // what is held, at the rung the bank's front fetches. Written in every case, never only on a change.
  const holdBankLevelAt = (position) => {
    lastHole = holeS();
    hls.loadLevel = bank.levelAt(position) ?? bank.frontLevel();
  };
  // The same for the film after the buffered range at the playhead.
  // A fragment loaded but not appended yet counts as buffered, so a flush that comes first cannot hide it.
  const holdBankLevelAtPlayhead = () => holdBankLevelAt(bufferEnd(video.currentTime, pending));
  // The pending fragment itself (a main one with its sequence number and level), not another track's.
  const isPending = (frag) =>
    pending !== null &&
    Boolean(frag) &&
    (!frag.type || frag.type === 'main') &&
    pending.sn === frag.sn &&
    pending.level === frag.level;
  // hls.js has thrown away the fragment loaded but not appended (no event says so): the level follows the
  // buffer as it is, not the film after the dropped fragment.
  const dropPending = () => {
    pending = null;
    if (bank) holdBankLevelAtPlayhead();
  };
  // The same after hls.js reset the media itself (`recoverMediaError`, run by its error controller before this
  // engine hears of the error): the playhead reads 0 and nothing is buffered, so the level is for hls.js's reload
  // position as best known. When loading restarted at once (`loadingEnabled`) that is `hls.startPosition`, the
  // time `startLoad(time)` was given; otherwise hls.js reloads later, on MEDIA_ATTACHED, from its configured start
  // position when there is one, else from where it last saw the playhead (the last time update here). A miss
  // costs one request: the bank answers a request at the wrong rung with a bank-rung 503 after `bankWrongRung`.
  const dropPendingAfterReset = () => {
    pending = null;
    if (!bank) return;
    const configured = hls.config.startPosition;
    holdBankLevelAt(
      hls.loadingEnabled ? hls.startPosition : configured > 0 ? configured : lastTime,
    );
  };
  // The hole changes with pause, play and the end of a backward seek, with no event of hls.js's: the level follows.
  const followHole = () => {
    if (bank && holeS() !== lastHole) holdBankLevelAtPlayhead();
  };

  const stopReconnecting = () => {
    clearTimeout(timer);
    timer = null;
    if (!reconnecting) return;
    reconnecting = false;
    handlers.onReconnecting(false);
  };

  // At the playhead once the video has metadata; before that it reads 0, so a resumed film restarts where it
  // was last seen, or asked to start (-1 loads from the beginning).
  const restart = () => {
    clearTimeout(timer);
    timer = null;
    stopHoldTimer(); // the fragment in flight is aborted by the reload
    loadingFrag = null;
    driver?.onFragEnded();
    driver?.onRestart();
    dropPending(); // `stopLoad` throws away a fragment loaded but not appended
    undoRebank('restart');
    // What was earned before the break is earned again: the rates are forgotten and the cap falls at once.
    // Stryker disable next-line ArrayDeclaration: champagneBase takes a string for a level with no height above 480p and answers 0, as it does for an empty list
    ceiling = champagneBase(hls.levels ?? []);
    headroom = [];
    retriedRun = 0;
    applyCap();
    if (hls.levels?.length) {
      hls.startLoad(video.readyState > 0 ? video.currentTime : resumeAt);
    } else {
      hls.loadSource(session.masterUrl);
    }
  };

  // One restart per fatal network error, `reconnectMs` later, replacing one already pending. Both `startLoad`
  // and `loadSource` abort the request the one before made, so nothing is scheduled again until the next
  // fatal error: hls.js's own backoff does the retrying in between.
  const beginReconnecting = () => {
    clearTimeout(timer);
    if (!reconnecting) {
      reconnecting = true;
      handlers.onReconnecting(true);
    }
    timer = setTimeout(restart, reconnectMs);
  };

  // The connection is back: a pending restart need not wait out its 5 s.
  const onOnline = () => {
    givePassWay('network-change'); // the link just changed: playback may need it whole
    if (timer !== null) restart();
  };
  window.addEventListener('online', onOnline);

  const onWaiting = () => {
    countShort(meetHlsDepth(false)); // the time up to the stall counts (unless hls.js wrote the depth in it), the stall does not
    stalledNow = true;
    givePassWay('stall');
    gate.trouble();
    marks.trouble();
    lastTroubleAt = now();
    undoRebank('stall');
    reevaluateHold();
    driver?.step(); // no timeupdate comes while the video waits: the gear's step does
  };
  // The bank is full, so hls.js is mostly idle and sends no fragment events: the re-bank is read on timeupdate.
  const onTimeUpdate = () => {
    lastTime = video.currentTime;
    rememberPlayhead();
    followHole();
    applyCap();
    driver?.step();
    rebankStep();
    bankStep();
  };
  const onSeeking = () => {
    givePassWay('seek'); // before the store's drops and the front's move: no landing may race them
    heldCap = undefined; // a seek starts the cap afresh: the curve's ceiling applies as it is
    lastFallAt = null;
    rememberPlayhead();
    clearRebank('seek');
    bankSeek();
    if (bank) holdBankLevelAtPlayhead();
    else applyCap();
    driver?.onSeeking();
  };
  const onPlaying = () => {
    stalledNow = false;
    if (shortOn) shortCountAt = clock();
  };
  video.addEventListener('waiting', onWaiting);
  video.addEventListener('playing', onPlaying);
  video.addEventListener('timeupdate', onTimeUpdate);
  video.addEventListener('seeking', onSeeking);
  video.addEventListener('play', followHole);
  video.addEventListener('pause', followHole);

  hls.on(Events.MANIFEST_PARSED, (_event, data) => {
    // Stryker disable next-line ArithmeticOperator: read only by gate.tick, which FRAG_LOADED calls while gateCap < ceiling, and the ceiling is at most the top level, so gateCap is under top either way
    top = data.levels.length - 1;
    const index = data.levels.findIndex((l) => rungForLevel(session.renditions, l) === '360p');
    const bottom = rungForLevel(session.renditions, data.levels[0]);
    const qualifies = auto && index !== -1 && (bottom === '352p' || bottom === '240p');
    holdLevel = qualifies ? index : null;
    // The 480p tier: the level whose rung is 480p, above the held 360p level, on a ladder that has the hold.
    const index480 = qualifies
      ? data.levels.findIndex((l) => rungForLevel(session.renditions, l) === '480p')
      : -1;
    hold480Level = index480 > index ? index480 : null;
    if (auto) {
      // The playlist lists the session's start rung first, and a remembered fast speed could start at 720p or
      // above with an empty bank: `applyCap` clamps the start to the ceiling, which starts at the 480p level.
      ceiling = champagneBase(data.levels);
      cap(gate.start(data.firstLevel));
    }
    driver?.onManifest(data.firstLevel);
  });

  // hls.js aborts the fragment in flight when the playlist of another level arrives (`stream-controller.ts:644-652`),
  // with no event of its own: the gear's flight record ends with it.
  hls.on(Events.LEVEL_LOADED, (_event, data) => {
    if (driver && loadingFrag && loadingFrag.level !== data.level) driver.onFragEnded();
  });

  hls.on(Events.LEVEL_SWITCHED, (_event, data) => {
    const rung = rungForLevel(session.renditions, hls.levels[data.level]);
    shownLevel = data.level;
    if (!rung) return;
    handlers.onLevel(rung, { initial });
    initial = false;
  });

  // The level hls.js now fetches: the gate follows it, so a step down lowers the cap at once.
  hls.on(Events.LEVEL_SWITCHING, (_event, data) => {
    // Under the gear this fires for its own writes (and for a bounce, which moves only `level`): `fetched` follows
    // FRAG_LOADING, and nothing here may write (the gear refuses a write inside one of its own).
    if (gear) return;
    // hls.js has come up from a lower level to the cap: the healthy minute starts now.
    // The gate's own level, not the curve's lower cap: reaching that is not arriving.
    const arrived = auto && fetched !== null && fetched < data.level && data.level === gateCap;
    // A switch down to the curve's cap (or above it) is hls.js obeying the ceiling, not a step down.
    const below = data.level < curveCap();
    if (data.level < fetched && below) lastStepDownAt = now(); // (a null `fetched` reads as 0: no level is under it)
    fetched = data.level;
    const rung = rungForLevel(session.renditions, hls.levels[data.level]);
    if (!rung) return;
    handlers.onFetching?.(rung);
    if (arrived) gate.arrived();
    if (auto) {
      // With the rest of the film buffered the gate does not step down (hls.js's own choice is untouched).
      if (below && !restIsBuffered()) cap(gate.switched(data.level));
      else applyCap();
    }
    // Stryker disable next-line CallExpression: cap and applyCap, which both branches above end in, already end in reevaluateHold (a pinned quality holds nothing)
    reevaluateHold();
  });

  // `frag` is no longer in flight. A newer fragment that has started since stays: it is told apart by sequence
  // number and level (the same fragment object has both).
  const endLoading = (frag) => {
    const same =
      frag && loadingFrag && frag.sn === loadingFrag.sn && frag.level === loadingFrag.level;
    if (same) loadingFrag = null;
  };

  // A fragment starts to load (in Auto): the hold and the ceiling are re-read every HOLD_CHECK_MS until it ends, the
  // hold with the zero readings a hung fragment adds. An init segment is a
  // few bytes behind a round trip, so it says nothing about the link.
  hls.on(Events.FRAG_LOADING, (_event, data) => {
    // Stryker disable next-line OptionalChaining: hls.js 1.7.4 emits FRAG_LOADING with its fragment
    if (!auto || data.frag?.sn === 'initSegment') return;
    loadingFrag = data.frag;
    inFlight = data.frag;
    if (gear) {
      // The level hls.js really fetches at: a bounce (`getLevelSwitchAction`) moves `level` only, and its fragment
      // loads at the rung it was given.
      if (!data.frag.type || data.frag.type === 'main') {
        if (fetched !== data.frag.level) {
          fetched = data.frag.level;
          const rung = rungForLevel(session.renditions, hls.levels[fetched]);
          if (rung) handlers.onFetching?.(rung);
        }
        driver.onFragLoading(data.frag);
      }
      return;
    }
    holdTimer ??= setInterval(applyCap, HOLD_CHECK_MS);
  });

  // hls.js gave up on the fragment for a faster level: nothing is in flight any more.
  hls.on(Events.FRAG_LOAD_EMERGENCY_ABORTED, (_event, data) => {
    // Stryker disable next-line OptionalChaining: hls.js 1.7.4 emits FRAG_LOAD_EMERGENCY_ABORTED with its data
    endLoading(data?.frag);
    driver?.onFragEnded();
    stopHoldTimer();
  });

  // A fragment is in the buffer: it joins the list the re-bank reads. `loadingFrag` is cleared here, not on
  // FRAG_LOADED, because a fragment loaded but not yet appended would land after a flush as an island at the old
  // rung. hls.js's own FRAG_BUFFERED handler runs first and may start the next fragment (FRAG_LOADING) before this
  // one runs, so only the fragment named is cleared (`endLoading`). If an event is missed and `loadingFrag` sticks,
  // the only cost is that no re-bank starts (safe); the next fragment's FRAG_LOADING and FRAG_BUFFERED put it right.
  hls.on(Events.FRAG_BUFFERED, (_event, data) => {
    endLoading(data.frag);
    const frag = data.frag;
    if (isPending(frag)) pending = null;
    bankStep(); // nothing is in flight now: the bank may turn on
    if (!frag || frag.sn === 'initSegment' || (frag.type && frag.type !== 'main')) return;
    const entry = { start: frag.start, end: frag.start + frag.duration, level: frag.level };
    banked = [...banked.filter((f) => f.start !== entry.start), entry];
    rebankStep();
  });

  // hls.js sends { type, start, end } of the flush that finished; its error path sends 0 and 0.
  hls.on(Events.BUFFER_FLUSHED, (_event, data) => {
    pruneBanked();
    // A flush that reaches the film ahead moves the buffered end the next fragment follows.
    // Stryker disable next-line OptionalChaining: hls.js 1.7.4 emits BUFFER_FLUSHED with its data (0 and 0 on its error path)
    if (bank && data?.end > video.currentTime) holdBankLevelAtPlayhead();
    // `flushed` is read only while a re-bank is under way, and one starting sets it false first.
    // Stryker disable next-line OptionalChaining: hls.js 1.7.4 emits BUFFER_FLUSHED with its data (0 and 0 on its error path)
    if (data?.end === Infinity && Math.abs(data.start - flushFrom) < 0.5) {
      flushed = true;
    }
  });

  hls.on(Events.FRAG_LOADED, (_event, data) => {
    const frag = data.frag;
    if (
      bank &&
      frag &&
      frag.sn !== 'initSegment' &&
      (!frag.type || frag.type === 'main') &&
      // Stryker disable next-line ArithmeticOperator: start - duration is finite exactly when start + duration is: a NaN or infinite operand makes both non-finite
      Number.isFinite(frag.start + frag.duration)
    ) {
      // Before hls.js chooses its next fragment: it is not appended yet, so the film after it is read from what
      // is buffered around its end (a range that starts there joins it when it lands).
      pending = {
        sn: frag.sn,
        level: frag.level,
        start: frag.start,
        end: frag.start + frag.duration,
      };
      holdBankLevelAt(bufferEnd(frag.start, pending));
    }
    stopReconnecting();
    troubled = false;
    stopHoldTimer();
    // A fragment the bank answered says nothing about the link (decision 6): the front's own fetches report.
    const answered = data.frag?.stats?.bankAnswered === true;
    if (!answered) episode?.front.serverAnswered(); // a successful server answer ends the front's pause
    const kbps = answered ? null : fragmentKbps(data.frag?.stats);
    if (kbps) handlers.onThroughput(kbps);
    if (data.frag?.sn !== 'initSegment' && !answered) {
      currentSamples();
      samples = addSample(samples, loadedKbps(data.frag?.stats));
      if (data.frag?.stats?.retry > 0) {
        // A fragment that needed a retry says nothing good about the link: it is no sample, the ceiling may not
        // rise on it, and a run of RETRIED_CLEARS of them forgets the rates, so a link that is degrading
        // fragment by fragment loses its rungs above 480p. Fewer would punish an encoder that is still
        // catching up (503s) on the first fragments of a new rung.
        retriedRun += 1;
        if (retriedRun >= RETRIED_CLEARS) headroom = [];
      } else {
        retriedRun = 0;
        headroom = addSample(headroom, kbps);
      }
    }
    if (bank) return; // under the gear the front's landings count for the mix (`onFetched`), hls.js's answers do not
    if (auto) {
      const forgotten = marks.sweep(hls.levels, fetched).length;
      if (forgotten > 0) handlers.onMarksForgotten?.(forgotten);
    }
    if (gear) {
      // Before hls.js chooses the next fragment: the rung is the gear's, not the gate's.
      if (frag && frag.sn !== 'initSegment' && (!frag.type || frag.type === 'main')) {
        driver.onFragLoaded(frag);
      }
      return;
    }
    applyCap();
    // The cap rises only while hls.js is fetching at it, so it is never more than a level above the fetch, and
    // the step gate never runs ahead of the ceiling.
    if (auto && (fetched === null || fetched >= gateCap) && gateCap < ceiling) cap(gate.tick(top));
  });

  hls.on(Events.ERROR, (_event, data) => {
    if (data.type === ErrorTypes.NETWORK_ERROR && !data.response?.code) {
      // A load that got no HTTP answer and failed or ran out of time, for the health record. A load aborted on
      // purpose, and a playlist that arrived but could not be read, are not counted.
      const details = String(data.details ?? '');
      if (details.endsWith('LoadTimeOut')) handlers.onNetworkError?.({ timeout: true });
      else if (details.endsWith('LoadError')) handlers.onNetworkError?.({ timeout: false });
    }
    if (
      data.details === ErrorDetails.FRAG_LOAD_ERROR &&
      data.response?.code === 503 &&
      // Stryker disable next-line OptionalChaining: reached only after `data.response?.code === 503`, so the response exists
      data.response?.text === BANK_RUNG_TEXT
    ) {
      // The bank's own answer, not the server's: hls.js has counted it against the rung's `fragmentError`, which
      // sets every later retry's delay and budget, so the count is taken back.
      const level = hls.levels?.[data.frag?.level];
      if (level?.fragmentError > 0) level.fragmentError -= 1;
    }
    // Fragment trouble: a timeout, or an error with no HTTP answer (a 503 while the encoder catches up is not).
    if (
      data.details === ErrorDetails.FRAG_LOAD_TIMEOUT ||
      (data.details === ErrorDetails.FRAG_LOAD_ERROR && !data.response?.code)
    ) {
      gate.trouble();
      marks.trouble();
      lastTroubleAt = now();
      undoRebank('trouble');
      if (auto && fetched !== null && fetched < curveCap() && !restIsBuffered())
        gateCap = gate.switched(fetched);
      // Stryker disable next-line BooleanLiteral: the samples and the headroom are emptied here and only a loaded fragment, which clears `troubled`, fills them again, so nothing that reads it can tell
      troubled = true;
      samples = []; // what was measured before the trouble says nothing about the link now
      headroom = [];
      retriedRun = 0;
      resetHolds();
      stopHoldTimer();
      applyCap();
    }
    if (isPending(data.frag)) pending = null; // its append failed: hls.js loads it again
    if (String(data.details ?? '').startsWith('frag')) {
      endLoading(data.frag); // a failed fragment is not loading
      driver?.onFragEnded();
    }
    if (data.response?.code === 410) {
      // Admin stopped this playback on purpose: no new session, no retry (owner 2026-11-15).
      endStopped();
      return;
    }
    if (data.response?.code === 404) {
      // The session expired (or was replaced): the caller makes a new one at the current position.
      endLost();
      return;
    }
    if (
      !data.fatal &&
      // Stryker disable next-line ConditionalExpression: hls.js reports MEDIA_SOURCE_REQUIRES_RESET only as a media error
      data.type === ErrorTypes.MEDIA_ERROR &&
      data.details === ErrorDetails.MEDIA_SOURCE_REQUIRES_RESET
    ) {
      // A non-fatal reset is recovered by hls.js itself, before this handler runs, and the recovery drops the
      // fragment loaded but not appended. (A fatal one that carries the reset flag is recovered the same way; one that does not is recovered below.)
      dropPendingAfterReset();
    }
    bankStep(); // a failed fragment is not in flight any more
    if (!data.fatal) return;
    if (data.type === ErrorTypes.NETWORK_ERROR) {
      dropPending(); // hls.js stops loading here: the fragment loaded but not appended is gone
      givePassWay('reconnect');
      if (phase === 'on') episode.front.pause(); // decision 8: the clock runs from the first pause only
      beginReconnecting();
    } else if (data.type === ErrorTypes.MEDIA_ERROR) {
      // hls.js's error controller runs before this handler: for a reset it has recovered already, and for every
      // fatal error it has then stopped loading (`started` false), so a recovery of ours would reset the media a
      // second time, from a playhead that reads 0, and `recoverMediaError` would not start loading again.
      pending = null; // the recovery detaches the media: a fragment loaded but not appended is thrown away
      const resumeFrom = video.readyState > 0 ? video.currentTime : resumeAt;
      if (((data.errorAction?.flags ?? 0) & RESET_MEDIA_SOURCE) !== 0) {
        dropPendingAfterReset();
      } else {
        // The recovery loads from the playhead: at the rung the bank holds there.
        if (bank) holdBankLevelAt(video.currentTime);
        driver?.beforeRecover();
        hls.recoverMediaError();
        driver?.onFragEnded(); // the recovery detaches the media: the fragment in flight is gone with no event
      }
      if (!hls.loadingEnabled) hls.startLoad(resumeFrom);
    } else handlers.onFatal();
  });

  // ---- The film bank's wiring (outside-bank-plan.md, decisions 2, 6, 7 and 8) ----
  // One episode per stretch: armed (the front fetches the playlists, the loaders keep copies of what hls.js loads),
  // on, turning off (held film is still answered), then none. The store outlives it, as do its playlists.
  const { renditions } = session;
  const rungOfLevelIndex = (level) => rungForLevel(renditions, hls.levels[level]);
  // The rung hls.js level `level` is, as far as the bank keeps it (480p and below), else null.
  const bankRungOfLevel = (level) => {
    const id = rungOfLevelIndex(level);
    return renditions.find((r) => r.id === id)?.height <= FRONT_MAX_HEIGHT ? id : null;
  };
  const bankLevelOfRung = (id) => hls.levels.findIndex((l) => rungForLevel(renditions, l) === id);
  const bankRungs = () =>
    hls.levels.flatMap((level) => {
      const rendition = renditions.find((r) => r.id === rungForLevel(renditions, level));
      return rendition?.height <= FRONT_MAX_HEIGHT
        ? [
            {
              id: rendition.id,
              height: rendition.height,
              kbps: level.bitrate / 1000,
              playlistUrl: level.uri,
            },
          ]
        : [];
    });
  const filmAheadNow = () => Math.max(bankedAhead(video), store.filmAheadHeld(video.currentTime));

  // The gear (gearing-plan.md, G4a1): under `levelRule: 'gear'` in Auto it alone writes hls.js's level and cap, and the
  // step gate, the champagne ceiling, the floor hold and the re-bank are off (`applyCap` and `rebankStep` return at
  // once, LEVEL_SWITCHING no longer moves `fetched`). The bank (G4b, decisions 7 and 8) is the gear's too: the gear's need
  // (R at r* against hls.js's depth) turns it on and off, its rung is the front's, `holdBankLevelAt` alone writes the level
  // while it is on, and the release writes the gear's level and cap.
  const driver = gear
    ? createGearDriver({
        hls,
        video,
        memory: gearMemory,
        clock,
        renditions,
        filmAheadS: filmAheadNow,
        stretches: () => mergeStretches(stretchList ?? []),
        // The safety net's abandon (decision 8), bank off: mark the attempt (its abort is evidence), abort the request and
        // tell hls.js as its own emergency switch does (`abr-controller.ts:469`: IDLE and a tick, no retry, no backoff).
        markAbandon: (frag) => attempts.abandon(frag),
        abandon: (frag) => {
          attempts.abandon(frag);
          frag.abortRequests();
          hls.trigger(Events.FRAG_LOAD_EMERGENCY_ABORTED, { frag, part: null, stats: frag.stats });
        },
        // With the bank on (decision 7) the gear writes neither level nor cap: it steers the front, and the abandon
        // restarts the front (decision 8).
        bankOn: () => bank !== null,
        bankRung: () => steerFront(),
        bankFlight: () => bankFlight(),
        bankSOf: (index) => curveRungs()[index].bankS, // 480p and below; null above, which the bank keeps nothing of
        leadS: () => leadS(),
        bankAbandon: (abandoned) => abandonBank(abandoned),
      })
    : null;

  // The bank's rung id: the front's while an episode runs, else the rung hls.js is fetching; null when unknown.
  const bankRungNow = () => {
    if (episode !== null)
      return episode.front.window().rung ?? episode.front.position().rung ?? null;
    return fetched === null ? null : (rungOfLevelIndex(fetched) ?? null);
  };

  // The stretches the estimate keeps its evidence out of (decision 2): each list is merged with the earlier stretches
  // that have begun and whose minute-long tail has not ended, so a stretch is kept through its tail (and a lapse, a null
  // list, keeps the tails), and one that has begun keeps its earliest start. They live in the playback's memory, which
  // only a reset empties.
  const noteKnownStretches = (list) => {
    const at = clock();
    const earlier = gearMemory.known.filter(
      (k) => k.startMs <= at && k.endMs + STRETCH_AFTER_S * 1000 >= at,
    );
    const fresh = mergeStretches(list ?? []).map((s) => ({
      startMs: at + s.start * 1000,
      endMs: at + s.end * 1000,
    }));
    const merged = [];
    for (const k of [...earlier, ...fresh].sort((x, y) => x.startMs - y.startMs)) {
      const last = merged.at(-1);
      if (last && k.startMs <= last.endMs) last.endMs = Math.max(last.endMs, k.endMs);
      else merged.push({ ...k });
    }
    gearMemory.known = merged;
    if (gear) supply.setKnownStretches(merged);
  };

  // Whether the clock is in a known stretch or its STRETCH_AFTER_S tail, by the playback's memory of them (it holds a
  // begun stretch through a lapse of the list): the link window leaves such fetches out of its long figure.
  const inKnownStretch = () => {
    const at = clock();
    return gearMemory.known.some((k) => k.startMs <= at && at <= k.endMs + STRETCH_AFTER_S * 1000);
  };

  // The look-ahead's record of one stretch list: whether a stretch has begun (the record keeps that across engines) and
  // a description taken only when one is reached. Nothing positional is described.
  const recordStretches = (list) => {
    if (list === null || list.length === 0) return;
    handlers.onLookaheadHeld?.(
      list.some((entry) => entry.begun === true),
      () => ({
        needS: Math.round(Math.max(0, mergeStretches(list)[0].need)),
        aheadS: Math.round(filmAheadNow()),
        rung: bankRungNow(),
      }),
    );
  };

  // The rung the bank last fetched at, as the level hls.js falls back to on a release.
  const fetchedBankLevel = () => {
    const { front } = episode;
    return bankLevelOfRung(front.window().rung ?? front.position().rung);
  };

  // Ends the episode: the front finishes (its fetch in flight answers whoever waits on it, nothing new starts),
  // hls.js is released from the manual level (a no-op if never on) and what is held is dropped; playlists stay.
  const closeEpisode = () => {
    const done = episode;
    const level = fetchedBankLevel();
    writeDepth(false); // before the bank lets go
    loweredThisEpisode = false;
    episode = null;
    phase = 'idle';
    // Stryker disable next-line BooleanLiteral: read only in the on phase, which turnOn enters after setting it false
    offDecided = false;
    answer = null;
    heldCap = undefined;
    lastFallAt = null;
    lastLink = null;
    quietSteps = 0;
    lastCurveAt = null;
    pendingSeek = false;
    waiting.clear();
    clearInterval(done.tick);
    done.seal(); // what its fetch in flight lands is for its waiters only, never the store
    done.front.finish();
    if (!done.front.isFinished()) finishing.add(done.front);
    done.requests.setMode('off');
    setCurveCeiling(null); // before the release, which starts the gate (the answer is gone, so is the cap)
    engine.bankRelease(level);
    store.clear();
  };

  // One front with its own view of the store: once sealed (its episode closed or released) a finishing front's puts
  // are kept for its subscribers (`getSegment`) and dropped from the store, so they never reach the kept copies.
  const makeFront = (rungs) => {
    let sealed = false;
    const shadow = new Map();
    const view = {
      ...store,
      putSegment(segment) {
        if (sealed) shadow.set(segment.seq, segment);
        else store.putSegment(segment);
      },
      putBoundary(...args) {
        if (!sealed) store.putBoundary(...args);
      },
      getSegment(seq) {
        const own = shadow.get(seq);
        if (own === undefined) return store.getSegment(seq);
        // Stryker disable next-line MethodExpression: every consumer (the loaders' deliverAnswer) copies the bytes again before handing them to hls.js
        return { ...own, bytes: own.bytes.slice(0), timings: { ...own.timings } };
      },
    };
    const front = createBankFront({
      rungs,
      bank: view,
      fetch: frontFetch,
      now: clock,
      reconnectMs,
      onThroughput: (kbps) => handlers.onThroughput(kbps),
      onFetched: (entry) => {
        linkWindow.add({ ...entry, inStretch: inKnownStretch() });
        if (entry.d > 0) lastFrontBytesPerS = entry.bytes / entry.d; // a pass's opening guess of the link
        // Under the gear the mix counts the film of the active bank's own front: not a sealed one finishing a fetch
        // (`closeEpisode`, `promptRelease`), whose landing a new bank must not take as its own.
        if (bank !== null && driver && episode?.front === front) {
          driver.onBankFetched(entry.film, entry.rung, entry.bytes);
        }
      },
      onAttempt: recordAttempt,
      generation: networkGeneration,
      onStopped: endStopped,
      onSessionLost: endLost,
    });
    return {
      front,
      seal: () => {
        sealed = true;
      },
    };
  };

  const startEpisode = () => {
    const rungs = bankRungs();
    if (rungs.length === 0) return;
    const policy = config.fragLoadPolicy.default;
    const first = makeFront(rungs);
    const requests = createBankRequests({
      bank: store, // never sealed: armed copies go to the store whatever front is finishing
      front: first.front,
      levelOfRung: bankLevelOfRung,
      rungOfLevel: bankRungOfLevel,
      wrongRung: (level) => engine.bankWrongRung(level),
      onRelease: () => {
        noteReleaseAhead();
        releasing = true; // the pass that follows is the release, not a bypass
        closeEpisode();
      }, // before the inner loader's `load`: the decider calls it first
      releaseReady: releaseIsReady,
      onPromptRelease: () => promptRelease(rungs),
      firstByteMs: policy.maxTimeToFirstByteMs,
      loadMs: policy.maxLoadTimeMs,
    });
    driver?.resetNeeded();
    episode = {
      front: first.front,
      requests,
      tick: setInterval(bankStep, BANK_TICK_MS),
      seal: first.seal,
      rungIds: rungs.map((r) => r.id),
    };
    requests.setMode('armed');
    first.front.arm();
    phase = 'armed';
  };

  // Decision 6's prompt release, called by the decider on the first request once the held run ends near the
  // buffer: hls.js is back on Auto, only held film beyond its buffered end is dropped, the old front finishes what
  // it has in flight (sealed: its landing never reaches the kept copies), and a new armed front takes its place.
  const promptRelease = (rungs) => {
    const old = episode;
    const level = fetchedBankLevel();
    noteReleaseAhead();
    writeDepth(false); // before the bank lets go
    loweredThisEpisode = false;
    releasing = true; // the pass that follows is the release, not a bypass
    pendingSeek = false;
    // Stryker disable next-line BooleanLiteral: read only in the on phase, which turnOn enters after setting it false
    offDecided = false;
    waiting.clear();
    old.seal();
    old.front.finish();
    if (!old.front.isFinished()) finishing.add(old.front);
    engine.bankRelease(level);
    store.dropAfter(bufferEnd(video.currentTime, pending));
    const next = makeFront(rungs);
    episode.front = next.front;
    episode.seal = next.seal;
    phase = 'armed';
    heldCap = undefined; // re-armed: no cap is held, so the curve's next ceiling applies as it is
    lastFallAt = null;
    next.front.arm();
    return next.front;
  };

  // The held run ends less than RELEASE_WITHIN_S past hls.js's buffered end: nothing hls.js asks for can be far
  // behind the server's playhead once it loads for itself.
  const heldRunEndsNearBuffer = () => {
    const t = video.currentTime;
    return t + store.filmAheadHeld(t) - bufferEnd(t, pending) < RELEASE_WITHIN_S;
  };

  // Decision 6's L: seconds before the bank can cover hls.js's buffer, from the end of the last buffered film the
  // store does not hold, plus the 30 s behind the playhead.
  const leadS = () => {
    const t = video.currentTime;
    return store.unheldEnd(t, bufferEnd(t, pending)) - t + KEEP_BEHIND_S;
  };

  // The ladder as the curve takes it, ascending: hls.js's depth at each rung and the bank's (null above 480p).
  const curveRungs = () =>
    hls.levels.map((level, index) => ({
      id: rungForLevel(renditions, level),
      rate: level.bitrate / 1000,
      depthS: Math.min(
        MAX_BUFFER_AHEAD_S,
        Math.max(MIN_BUFFER_AHEAD_S, (BUFFER_BUDGET_BYTES * 8) / level.bitrate),
      ),
      bankS: bankRungOfLevel(index) === null ? null : (BANK_LIMIT_BYTES * 8) / level.bitrate,
    }));

  // The link window measured at the rung hls.js fetches, null when it is unusable (or nothing is fetched yet).
  const currentLink = () => {
    const level = hls.levels[fetched]; // (a null `fetched` has none)
    return level ? linkWindow.measure(rungForLevel(renditions, level), level.bitrate / 1000) : null;
  };

  // The long figure (dip-plan.md, Phase 2a): the same at the rung hls.js fetches, over the last 600 s of fetching.
  const currentLongLink = () => {
    const level = hls.levels[fetched];
    return level
      ? linkWindow.measureLong(rungForLevel(renditions, level), level.bitrate / 1000)
      : null;
  };

  // Whether the link is trusted now (trust-the-link-plan.md, decision 1). The time inside is the most any begun member
  // has played of its stretch, from the map; the growth is the highest banked rung's, over the fetches made at that rung or above in
  // the last TRUST_S, whatever their stretch tag, and null when there are none.
  const trustNow = (stretches) => {
    const begun = stretches.filter((s) => s.start <= 0);
    const top = curveRungs().findLast((r) => r.bankS !== null);
    const measured = top && linkWindow.measureRecent(top.id, top.rate, top.rate, TRUST_S);
    const kept = linkWindow.measureByRung(TRUST_S);
    return trust.update({
      insideS: begun.length === 0 ? null : Math.max(...begun.map((s) => s.duration - s.end)),
      growth: measured ? growth(measured, top) : null,
      // Keeping trust: every rung fetched in the window judged at its own rung, the least growth (null for none).
      keptGrowth: kept.length === 0 ? null : Math.min(...kept.map((m) => growth(m, m))),
      lastFetchAt: linkWindow.lastAt(),
    });
  };

  // One step of the curve (decisions 1 and 6): the stretches, the film ahead, the link at the rung hls.js fetches.
  // An unusable link answers null: the last answer stands and the step counts for nothing.
  const curveStep = () => {
    lastCurveAt = clock();
    let result = NO_STRETCH;
    let turnedOn = false; // trust turned on at this step
    let nextTrusted = trusted; // saved only on a step that gives an answer: a null result counts for nothing
    let trustBefore = null; // trust's own state before this step, put back on a null result
    let link = currentLink();
    const longLink = currentLongLink();
    // A starved or stale short window (a dip, or the bank's held answers) is replaced by the long figure, never by
    // the dip's frozen `lastLink`. With neither, the link stays null and the last answer stands, in every bank state.
    if (link !== null) lastLink = link;
    else if (longLink !== null) link = longLink;
    const stretches = curveStretches();
    if (stretchList.length > 0 && gear) {
      // The gear's answer: R at r* against hls.js's depth, the front's need R at the next stretch's start, and the
      // gear's own rung for the front (decision 7).
      driver.refresh();
      const g = driver.bankAnswer();
      result = g && {
        ceiling: g.rungId,
        needed: g.needed,
        frontNeed: g.frontNeedS,
        curve: [{ r: g.requiredS }],
      };
    } else if (stretches.length > 0) {
      trustBefore = trust.save();
      nextTrusted = trustNow(stretches);
      result = chooseCurve({
        stretches,
        filmAhead: filmAheadNow(),
        link,
        longLink,
        rungs: curveRungs(),
        bankOn: phase === 'on',
        leadS: leadS(),
        lastCeiling: answer?.ceiling ?? null,
        trustBegun: nextTrusted,
      });
    } else {
      trust.reset();
      nextTrusted = false;
    }
    // The rest of the film is buffered: the film ahead is unbounded, so the curve asks for nothing and caps nothing
    // (and needs no link to say so).
    if (!gear && restIsBuffered()) result = NO_STRETCH;
    if (result === null) {
      if (trustBefore !== null) trust.restore(trustBefore);
      return;
    }
    // The edge: the gate is raised on the step where trust goes from false to true, or not in this spell.
    turnedOn = nextTrusted && !trusted;
    trusted = nextTrusted;
    answer = result;
    // The gear's need has its own hysteresis (12 quiet steps): not needed means off now.
    quietSteps = result.needed ? 0 : gear ? QUIET_STEPS : quietSteps + 1;
    if (gear) return; // the gear's rung is the front's; no ceiling caps Auto
    // The ceiling caps Auto from this step on (a fall is obeyed now, a lift starts the gate again).
    // One rung at a time (dip-plan.md, the amendment to 2b), on the Auto cap only: `answer.ceiling`, which the bank's
    // front follows, stays the curve's own. While the bank is on the cap is not in play (the release starts the gate).
    const limited = limitFall({
      previous: heldCap,
      next: result.ceiling,
      rungs: curveRungs(),
      lastFallAt,
      nowMs: clock(),
      filmAhead: filmAheadNow(),
      requiredS: result.curve[0]?.r ?? 0,
      stretchInS: mergeStretches(stretches)[0]?.start ?? null,
    });
    const cap = limited.ceiling;
    lastFallAt = limited.fellAt;
    heldCap = cap;
    const index = cap === null ? -1 : bankLevelOfRung(cap);
    setCurveCeiling(index < 0 ? null : index);
    // Trust lifts the ceiling: on the step where it turns on the step gate (one level up per 60 s) is raised to the
    // ceiling (480p or below) at once (trust-the-link-plan.md, decision 5). With the gate not in play on that step (the
    // bank on, a pinned quality) or no ceiling level there is no raise in this spell, and never a later one; a later step
    // down or stall is the gate's own. `applyCap` still takes the least of the gate, the champagne ceiling and the curve's.
    const target = result.ceiling === null ? -1 : Math.min(index, bankLevelOfRung(result.ceiling));
    if (turnedOn && target >= 0 && gateCap !== null && !bank) raiseGate(target);
  };

  // The chart's step (curveStep.js): numbers only, every CURVE_EVERY_MS, whatever the bank does.
  const emitCurve = () => {
    if (!handlers.onCurve || (lastEmitAt !== null && clock() - lastEmitAt < CURVE_EVERY_MS)) return;
    lastEmitAt = clock();
    const link = currentLink(); // read here, so a run with no look-ahead reports it too
    const g = driver?.snapshot();
    handlers.onCurve({
      atMs: Math.round(clock() - startedAt),
      filmAheadS: filmAheadNow(),
      requiredS: answer?.curve[0]?.r ?? 0,
      ceiling: curveCeiling,
      // The ceiling as a rung (the record's code is made from it): a level index moves when hls.js drops a level.
      ceilingId: hls.levels[curveCeiling] ? rungOfLevelIndex(curveCeiling) : null,
      rung: shownLevel ?? fetched ?? 0,
      bankState: BANK_STATE_OF[phase],
      ...(shortOption && { hlsDepthS: hls.config.maxMaxBufferLength }),
      growth: link === null ? null : growth(link, { rate: hls.levels[fetched].bitrate / 1000 }),
      trusted,
      stretches: mergeStretches(stretchList ?? []).map(({ start, end }) => ({
        startS: start,
        endS: end,
      })),
      // Under the gear, what the chart and the record need from its last step (curveStep.js).
      ...(g && {
        keepS: g.keepS,
        under45AtS: g.under45AtS,
        slackS: g.slackS,
        lower: g.a,
        upper: g.b,
        share: g.f,
        safety: g.safety,
        safetyDrops: g.safetyDrops,
        forcedSafety: g.forcedSafety,
      }),
    });
  };

  // The record's gear figures (health.js `gear`): the safety-net entries since the last call, and r* now. Under the gear only.
  let reportedDrops = 0;
  let reportedForced = 0;
  const recordGear = () => {
    if (!driver || !handlers.onGear) return;
    const g = driver.snapshot();
    handlers.onGear({
      safetyDrops: g.safetyDrops - reportedDrops,
      forcedSafety: g.forcedSafety - reportedForced,
      rateKbps: g.rateKbps,
    });
    reportedDrops = g.safetyDrops;
    reportedForced = g.forcedSafety;
  };

  // The rung id the front fetches at by the curve: the ceiling, clamped to the banked rungs (null: no cap, the top).
  const frontRungOf = (ceilingId) => {
    const all = curveRungs();
    // Stryker disable next-line ArithmeticOperator: slice(0, at + 1) takes the whole list for either end
    const at = ceilingId === null ? all.length - 1 : all.findIndex((r) => r.id === ceilingId);
    const kept = new Set(episode.rungIds);
    return all.slice(0, at + 1).findLast((r) => kept.has(r.id))?.id ?? episode.rungIds[0];
  };

  // The need handed to the front: the front need, plus the fill margin when the front fetches at the highest
  // banked rung of the episode; 0 stays 0 (the off decision, a gap, a lapsed look-ahead).
  // The fill margin is retired under the gear (decision 7).
  const frontNeedFor = (rung, need) =>
    need > 0 && !gear && rung === episode.rungIds.at(-1) ? need + fillMarginS : need;

  // Decision 7: a fall applies at the next fetch, a rise at most once a minute (each change costs a boundary copy).
  const steerFront = () => {
    if (episode === null || phase !== 'on') return;
    const { requests, rungIds } = episode;
    // Stryker disable next-line OptionalChaining: steerFront runs only in the on phase, which turnOn enters with an answer and which closing the episode (the only thing that clears it) ends
    const target = frontRungOf(gear ? rungOfLevelIndex(driver.level()) : (answer?.ceiling ?? null));
    const current = requests.chosenRung();
    if (target === current) return;
    if (rungIds.indexOf(target) > rungIds.indexOf(current)) {
      if (lastRiseAt !== null && clock() - lastRiseAt < RISE_EVERY_MS) return;
      lastRiseAt = clock();
    }
    handlers.onBankRungChange?.();
    requests.setRung(target);
  };

  // The front's own segment fetch in flight, judged before hls.js's own (a held answer lands in a microtask, so only the
  // front's fetch can be slow) (not a boundary copy, not a retry wait), as a fragment for the gear's abandon
  // judgement (decision 8): what hls.js waits on, or what the front fetches ahead of it. Null with none.
  const bankFlight = () => {
    const { front } = episode;
    const sn = front.fetching();
    const [attempt] = front.inFlight();
    if (sn === null || attempt === undefined) return null;
    return {
      sn,
      type: 'main',
      level: bankLevelOfRung(front.position().rung),
      duration: 0, // the gear reads the rung's own fragment length
      stats: {
        aborted: false,
        loaded: attempt.bytes,
        total: 0,
        loading: { start: attempt.startMs, first: attempt.firstMs, end: 0 },
      },
    };
  };

  // The abandon with the bank on (decision 8): the front fetches `sn` again at `level` (one server request).
  // `flying` is hls.js's own fragment in flight: if it waits on that fetch, `holdBankLevelAt` names the safety rung
  // and the same abort and event as the bank-off abandon follow in this task, before the new fetch can land, so hls.js
  // asks again at that level and waits on it (no `bank-rung` 503). A fragment hls.js was answered from held film is
  // left alone, and a wait on a boundary copy is left to run: `front.start` would drop the copy and time it out.
  const abandonBank = ({ sn, level, flying }) => {
    // Only with the bank on and wanted: turning off or releasing, the front starts nothing, and a restart would be a second
    // request beside the one hls.js's own loader makes at the release.
    if (phase !== 'on' || offDecided) return;
    const { requests } = episode;
    const waitsOnBank = flying !== null && waiting.size > 0;
    // In a rung-boundary gap (`sn` held at another rung) there is no abandon, as with no playlist held: restarting the
    // front would end hls.js's wait with a timeout, and an abort would send it on to the next segment at the held level.
    // The front's rung is set for its next fetch by the gear's write (`bankRung`). A boundary copy is a copy of a held
    // segment, so a wait on one is left to run the same way: `front.start` would drop it.
    if (store.hasSegment(sn)) return;
    // The rung the front restarts at may be lower than the one the gear named, and hls.js asks again at it: with its
    // playlist not held there is no abandon, as when none is held at the target.
    const rung = requests.restartRung(rungOfLevelIndex(level));
    if (!hls.levels[bankLevelOfRung(rung)]?.details) return;
    episode.front.abandon(); // the slow fetch is evidence of the link, not an ordinary abort
    requests.restartAt(sn, rung);
    if (!waitsOnBank || flying.sn !== sn) return;
    holdBankLevelAtPlayhead();
    flying.abortRequests();
    hls.trigger(Events.FRAG_LOAD_EMERGENCY_ABORTED, {
      frag: flying,
      part: null,
      stats: flying.stats,
    });
  };

  // Every condition of decision 2 but the need: the playlists are held, hls.js has no media request in flight,
  // and the bank covers playhead − 30 s to the end of the buffered range.
  const readyToTurnOn = () =>
    store.allPlaylistsHeld(episode.rungIds) &&
    loadingFrag === null &&
    store.covers(video.currentTime, bufferEnd(video.currentTime, pending));

  // The armed episode's own front is the one this turn-on starts (a released one is replaced, never restarted):
  // at the curve's rung.
  const turnOn = () => {
    const { front, requests } = episode;
    const rung = frontRungOf(answer.ceiling);
    requests.update({ filmAhead: filmAheadNow(), need: frontNeedFor(rung, answer.frontNeed) });
    front.start({
      seq: store.nextAfterRun(Math.max(0, video.currentTime - KEEP_BEHIND_S)),
      rung,
    });
    engine.bankOn({
      levelAt: (seconds) => {
        const id = store.rungAt(seconds);
        return id === null ? null : bankLevelOfRung(id);
      },
      frontLevel: () => bankLevelOfRung(front.position().rung),
    });
    requests.setMode('on');
    phase = 'on';
    offDecided = false;
    lastRiseAt = clock();
  };

  // A seek inside held film moves the front past the run holding the target, so a gap it was filling is left. The
  // move cuts the fetch under way, which hls.js may be waiting on, so it waits until no request of hls.js waits on
  // the bank; the need stays 0 inside a gap meanwhile, and `endGap` then restores it.
  let pendingSeek = false;
  const settleSeek = () => {
    pendingSeek = false;
    const { front, requests } = episode;
    const next = store.nextAfterRun(video.currentTime);
    if (next !== null && next !== front.position().seq) {
      front.start({ seq: next, rung: front.chosenRung() });
    }
    requests.endGap();
  };

  // ---- Held-film upgrade (held-upgrade-plan.md, U2a-1) ----
  // The backoff and the figures kept from pass to pass: the failed-pass wait, the last restart's cost, the encoder's
  // last measured speed and the last ordinary fetch's rate (the guess a pass opens with, before it has timed itself).
  let upgradeBackoff = INITIAL_BACKOFF;
  let failedPassAt = null; // when the last pass that landed nothing ended (clock ms); null when the last landed
  let lastRestartS = null;
  let lastVE = null;
  let lastFrontBytesPerS = null;

  // Decision 4's reserve now: the film the curve may still ask for beyond what is held, at the front's rung.
  const upgradeReserve = (rungs, filmAhead) =>
    reserveBytes({
      curve: answer?.curve ?? [],
      filmAhead,
      bitrateBps: rungs.find((r) => r.id === episode.requests.chosenRung()).kbps * 1000,
    });

  // Decisions 1, 3 and 4: starts a pass when every condition holds. `filmAhead` and `need` are what the front was just
  // handed. A refusal at any point starts nothing and changes nothing.
  const maybeStartUpgrade = (filmAhead, need) => {
    if (passHeldBack) return; // a cancel case fired in this bank step
    if (openLoads > 0) return; // an hls.js request is in flight to the server: the link is not idle
    const t = clock();
    const sinceFetchS = (t - lastRequestAt) / 1000;
    if (
      !mayStartPass({
        optionOn: heldUpgrade,
        phase,
        finishing: false, // a finishing front refuses `startUpgrade` itself; `phase` is 'on' only before `finish`
        filmAhead,
        need,
        atLimit: store.atLimit(),
        sinceFetchS,
        backoff: upgradeBackoff,
        sinceFailedPassS: failedPassAt === null ? null : (t - failedPassAt) / 1000,
      })
    )
      return;
    const { front, rungIds } = episode;
    const target = rungIds.at(-1);
    const rungs = bankRungs();
    const targetRung = rungs.find((r) => r.id === target);
    const text = store.getPlaylist(target);
    if (targetRung === undefined || text === null) return;
    const segmentsOfRung = (id) => {
      const other = rungs.find((r) => r.id === id);
      const body = store.getPlaylist(id);
      return other === undefined || body === null
        ? undefined
        : parsePlaylist(body, other.playlistUrl);
    };
    // The same URLs the front's ordinary fetches use: its own parse of the target rung's playlist.
    const playlist = parsePlaylist(text, targetRung.playlistUrl);
    const held = [];
    for (const [seq, s] of playlist) {
      const rung = store.rungOf(seq);
      if (rung !== null) held.push({ seq, start: s.start, duration: s.end - s.start, rung });
    }
    // The choice leads the guard: hls.js's buffer keeps filling from the bank while the pass restarts the run and
    // fetches, so the first landing is checked against a guard that has moved on (`passLeadS`).
    const guessD = guessTransferPerFilmS(lastFrontBytesPerS, targetRung.kbps * 1000);
    const firstEntry = playlist.values().next().value;
    const segmentS = firstEntry.end - firstEntry.start;
    const choice = chooseFilm({
      held,
      rungOrder: rungIds,
      target,
      bufferedEnd: bufferEnd(video.currentTime, pending),
      leadS: passLeadS({
        restartS: restartCost(lastRestartS),
        segmentS,
        transferPerFilmS: guessD,
        // The film is chosen before its fetches are known, so the lead allows the most there can be.
        fetchesBeforeSwap: MOST_FETCHES_BEFORE_SWAP,
      }),
    });
    if (choice === null) return;
    // The start cut: the segment before the first one, held at another rung with no copy at the target, is fetched
    // first and held aside until the first swap commits it.
    const segments = [];
    const before = choice.firstSeq - 1;
    const beforeRung = store.rungOf(before);
    if (beforeRung !== null && beforeRung !== target && store.boundaryRungOf(before) !== target) {
      segments.push({ seq: before, url: playlist.get(before).url, probe: true });
    }
    // The end cut: where the next segment is held at another rung and this one has no copy at it, this one is fetched
    // at that rung first, held aside, and committed with its swap (`replaceHeld`'s `endCut`).
    for (const { seq, rung } of choice.seqs) {
      const nextRung = store.rungOf(seq + 1);
      if (
        nextRung !== null &&
        nextRung !== target &&
        nextRung !== rung &&
        store.boundaryRungOf(seq) !== nextRung
      ) {
        const cut = segmentsOfRung(nextRung)?.get(seq);
        if (cut === undefined) break; // no playlist for that rung: the pass ends before this segment
        segments.push({ seq, url: cut.url, probe: true, cut: 'end', rung: nextRung });
      }
      segments.push({ seq, url: playlist.get(seq).url, upgrade: true });
    }
    const upgrades = segments.filter((entry) => entry.upgrade);
    if (upgrades.length === 0) return; // not even the first segment can be swapped
    const filmOf = (seq) => playlist.get(seq).end - playlist.get(seq).start;
    const upgradeFilmS = upgrades.reduce((sum, { seq }) => sum + filmOf(seq), 0);
    const films = segments.map(({ seq }) => filmOf(seq));
    const bytesOf = (seq) => (targetRung.kbps * 1000 * filmOf(seq)) / 8;
    // The cuts fetched and held aside until their swap are memory too: not in the store yet, and gone from here the
    // moment they are committed (or the pass ends).
    let startCut = null;
    let endCut = null;
    const asideBytes = () => (startCut?.bytes.byteLength ?? 0) + (endCut?.bytes.byteLength ?? 0);
    const memoryOk = (seq, ahead) =>
      memoryAllows({
        heldBytes: store.heldBytes() + asideBytes(),
        inFlightBytes: bytesOf(seq),
        reserve: upgradeReserve(rungs, ahead),
      });
    if (!memoryOk(segments[0].seq, filmAhead)) return;
    const opening = {
      filmS: upgradeFilmS,
      d: guessD,
      w: 0,
      restartS: restartCost(lastRestartS),
      vE: lastVE,
      resumeRestart: resumePaysRestart(sinceFetchS),
    };
    if (!gateAllows(opening)) return;
    const fromRungs = new Map(choice.seqs.map((s) => [s.seq, s.rung]));
    let landedEntries = 0;
    let upgraded = 0;
    const started = front.startUpgrade({
      segments,
      onLanded: (seq, bytes, timings) => {
        touchRequest();
        const stamp = { start: timings.start, first: timings.first, end: timings.end };
        // The pass's entries land in order, so this one is `segments[landedEntries]`: told apart by its own flag, not
        // by seq (an end cut shares its seq with the swap that follows it).
        const entry = segments[landedEntries];
        landedEntries += 1;
        if (timings.probe) {
          if (entry.cut === 'end') endCut = { rung: entry.rung, bytes, timings: stamp };
          else startCut = { bytes, timings: stamp };
          return true;
        }
        const result = store.replaceHeld(
          seq,
          { rung: target, bytes, timings: stamp },
          {
            fromRung: fromRungs.get(seq),
            notBefore: guardStart(bufferEnd(video.currentTime, pending)),
            startCut: seq === choice.firstSeq ? startCut : null,
            endCut,
          },
        );
        startCut = null;
        endCut = null;
        if (!result.landed) return false;
        upgraded += 1;
        handlers.onHeldUpgraded?.(filmOf(seq) * 1000);
        return true;
      },
      // The gate again, on the pass's own figures only (never the link window), and the memory test for the next fetch.
      shouldContinue: (figures) => {
        const m = measurePass({ timings: figures.timings, films });
        const rest = segments.slice(figures.timings.length);
        const next = rest[0].seq;
        // Never fetch bytes that cannot land: the segment the pass fetches next that will be swapped (after any cut
        // fetches before it) must still begin past the guard as it will stand once they are in.
        const landing = rest.findIndex((entry) => entry.upgrade);
        const perFilmS = Number.isFinite(m.d) ? m.d : 1 / UPGRADE_MIN_GROWTH;
        if (
          passIsOvertaken({
            nextStartS: playlist.get(rest[landing].seq).start,
            bufferedEnd: bufferEnd(video.currentTime, pending),
            expectedWallS: (landing + 1) * segmentS * perFilmS,
            segmentS,
          })
        ) {
          front.cancelUpgrade('overtaken');
          return false;
        }
        return (
          memoryOk(next, filmAheadNow()) &&
          gateAllows({
            filmS: upgradeFilmS,
            d: m.d,
            w: m.w,
            restartS: restartCost(m.restartS ?? lastRestartS),
            vE: m.vE ?? lastVE,
            resumeRestart: resumePaysRestart(sinceFetchS),
          })
        );
      },
      onEnded: (reason, figures) => {
        const m = measurePass({ timings: figures.timings, films });
        lastRestartS = m.restartS ?? lastRestartS;
        lastVE = m.vE ?? lastVE;
        touchRequest();
        startCut = null;
        endCut = null;
        // A pass that landed nothing doubles the backoff, except one ended by the viewer or the session's
        // lifecycle (`passCountsAsFailed`): that says nothing about the pass and leaves the backoff as it was.
        if (upgraded > 0) {
          upgradeBackoff = afterPass(upgradeBackoff, true);
          failedPassAt = null;
        } else if (passCountsAsFailed(reason)) {
          upgradeBackoff = afterPass(upgradeBackoff, false);
          failedPassAt = clock();
        }
      },
    });
    if (started) handlers.onHeldUpgradeStarted?.();
  };

  // Moves the bank along its phases; run on the look-ahead's input, the playhead, and every fragment event.
  const bankStep = () => {
    stepBank();
    passHeldBack = false;
    if (destroyed || store === null) return;
    recordGear();
    emitCurve();
  };
  const stepBank = () => {
    if (destroyed || store === null) return;
    const ahead = stretchList !== null && stretchList.length > 0;
    if (!ahead) {
      trust.reset(); // no stretch left, or the look-ahead has lapsed: trust is over, and the next spell raises the gate again
      trusted = false;
    }
    if (
      !ahead &&
      // Stryker disable next-line ConditionalExpression: setCurveCeiling(null) with no ceiling set only runs applyCap, which the next event runs anyway
      curveCeiling !== null
    )
      setCurveCeiling(null); // no stretch left, or the look-ahead has lapsed: no cap
    // Stryker disable next-line CallExpression: a finished front kept in `finishing` costs memory only: frontBusy reads what is in flight and a destroy's stop() on it does nothing
    for (const front of finishing) if (front.isFinished()) finishing.delete(front);
    if (phase === 'idle') {
      if (ahead) startEpisode(); // armed whenever a stretch is ahead, with no window
      return;
    }
    store.dropBehind(video.currentTime); // keeps playhead − 30 s, so a refused append fetched again is answered
    if (
      stretchList !== null &&
      (phase === 'armed' || phase === 'on') &&
      (lastCurveAt === null || clock() - lastCurveAt >= CURVE_EVERY_MS)
    ) {
      curveStep();
    }
    if (phase === 'armed') {
      if (!ahead)
        closeEpisode(); // no stretch left, or the look-ahead has lapsed
      else if (answer?.needed && readyToTurnOn()) turnOn();
    } else if (phase === 'on') {
      if (stretchList === null) {
        // The look-ahead lapses: the front finishes the fetch in flight (answering whoever waits on it) and starts
        // nothing new, held film is still answered, and the first request for film not held releases (the decider).
        givePassWay('phase-change');
        episode.requests.update({ filmAhead: filmAheadNow(), need: 0 });
        episode.front.finish();
        episode.requests.setMode('turningOff');
        // Stryker disable next-line BooleanLiteral: read only in the on phase, which a turning-off episode never returns to: it closes at the release
        offDecided = false;
        writeDepth(false); // before the bank can let go
        phase = 'turningOff';
        return;
      }
      if (offDecided && answer.needed) {
        // Needed again before the release: it simply stays on (the front was never finished).
        offDecided = false;
        episode.requests.setMode('on');
      } else if (!offDecided && quietSteps >= QUIET_STEPS) {
        // Off: need 0 shrinks the held run towards hls.js's buffered end, and the first request once it ends near
        // that releases (the decider).
        // A running pass carries on: the held film is still answered until the release, which cancels it (the front's
        // `finish`, in `promptRelease` and `closeEpisode`, before the bank is released or the store cleared).
        offDecided = true;
        episode.requests.setMode('releasing');
      }
      depthStep(); // after the decisions above: an offDecided tick raises the depth
      // The rung first: an update that raises the need can start a fetch at once, and it must lock the new rung.
      if (!offDecided) steerFront();
      // A settled seek restarts the front and pumps at once: after the steer, so it fetches at the new rung.
      if (pendingSeek && waiting.size === 0) settleSeek();
      const filmAhead = filmAheadNow();
      const need = offDecided ? 0 : frontNeedFor(episode.requests.chosenRung(), answer.frontNeed);
      episode.requests.update({ filmAhead, need });
      if (heldUpgrade) maybeStartUpgrade(filmAhead, need);
    }
  };

  // A seek: a forward one beyond what is held releases at once and clears (and the bank is armed again with a
  // stretch near); inside held film nothing is released, and while turning off a seek back to before held film
  // releases on its first request, as any request for film not held does.
  const bankSeek = () => {
    if (episode === null) return;
    const target = video.currentTime;
    const verdict = store.seek(target);
    // `seek` calls any target under the last held end 'inside', gaps and film before all of it too: raise unless held.
    if (!store.isHeld(target)) writeDepth(false);
    if (verdict === 'inside' && phase === 'on') {
      if (waiting.size === 0) settleSeek();
      else pendingSeek = true;
      return;
    }
    episode.requests.endGap();
    if (verdict !== 'beyond') return;
    if (phase === 'armed') {
      store.clear();
    } else {
      closeEpisode();
      bankStep();
    }
  };

  hls.loadSource(session.masterUrl);
  hls.attachMedia(video);

  const engine = {
    /** What the gear last chose (`gearDriver.js` `snapshot`), for the chart's step (G5b) and the tests; null under 'caps'. */
    gearSnapshot: () => driver?.snapshot() ?? null,
    /**
     * The look-ahead's merged-stretch list (buffer-curve-plan.md; `lookaheadInput.stretches`):
     * `{ start, end, need, duration, begun }` in seconds from now, `null` when there is no answer or the rule has
     * lapsed. Call it whenever it changes and about once a second. The bank is armed whenever the list holds a
     * stretch (disarmed when it holds none, or on null); every 5 s (`CURVE_EVERY_MS`) the curve is worked out from
     * it, the film ahead and the link window, and the bank is turned on when the curve needs it and decision 2's
     * other conditions hold (every playlist up to 480p held, the bank covers the buffer, no hls.js media request
     * in flight). After `QUIET_STEPS` usable steps in a row that do not need it, it is off: the front's need is 0 and
     * the first hls.js request once the held run ends less than `RELEASE_WITHIN_S` past the buffer's end releases
     * (the bank stays armed, with the copies that cover the buffer); needed again before that, it stays on. A
     * step with no usable link window keeps the last answer and counts for nothing, and before the first usable
     * window the bank is armed but never on. A null list turns a bank that is on off through the old turning-off
     * state (held film plays out, the first request for film not held releases). Does nothing with the rung pinned.
     */
    bankStretches(list) {
      if (!destroyed && store !== null) recordStretches(list);
      stretchList = list;
      noteKnownStretches(list);
      bankStep();
    },
    /**
     * The film bank turns on (outside-bank-plan.md, decision 3). `lookup` is `{ levelAt(seconds), frontLevel() }`,
     * both answering an hls.js level index: `levelAt` the level of the held fragment that covers a film second
     * (null when none is held), `frontLevel` the level the bank's front fetches at. A re-bank under way is undone,
     * then hls.js is put on the manual level for the film after the buffered range at the playhead. Until
     * `bankRelease` the step gate, floor hold, champagne ceiling, re-bank and every gate lowering are suspended.
     * Calling it while on only replaces the lookup.
     */
    bankOn(lookup) {
      if (destroyed) return;
      const wasOn = bank !== null;
      bank = lookup;
      if (wasOn) return;
      pending = null;
      undoIfRebanking(); // the floor is written before the manual level
      // What was measured before the bad stretch must not arm the tiers again in `bankRelease`'s first evaluation:
      // the bank's own fragments are not samples, so they arm again only on new fragments.
      resetHolds();
      samples = [];
      holdBankLevelAtPlayhead();
    },
    /**
     * The bank failed a request as `bank-rung` (a fragment held at another rung): hls.js is put on `level`, the
     * rung held, before the error is raised, so the retry loads it there. The error's `fragmentError` is taken
     * back by the ERROR handler. Does nothing while the bank is off.
     */
    bankWrongRung(level) {
      if (!destroyed && bank) hls.loadLevel = level;
    },
    /**
     * The bank turns off: hls.js is back on Auto, the floor and the cap are written again, and the step gate
     * starts at `fetchedLevel`, the level the bank last fetched (the champagne ceiling still clamps it), so the
     * climb from there is one level a minute. `fetchedLevel` is required and is the bank's own: the level hls.js is
     * on is only the last one this engine wrote, so B5b must pass it. Throws on anything but a level index.
     * Does nothing while the bank is off.
     */
    bankRelease(fetchedLevel) {
      if (!Number.isInteger(fetchedLevel)) {
        throw new Error(`bankRelease needs the level the bank last fetched, got ${fetchedLevel}`);
      }
      if (destroyed || !bank) return;
      writeDepth(false); // the backstop: whatever way the bank lets go, the depth is full first
      bank = null;
      pending = null;
      if (gear) {
        driver.onBankRelease(); // the gear's level and cap, never -1
        return;
      }
      hls.loadLevel = -1;
      floorSet = null; // written again whatever it was
      applied = null;
      writeFloor();
      cap(gate.start(fetchedLevel));
    },
    destroy() {
      writeDepth(false);
      destroyed = true;
      bank = null;
      clearTimeout(timer);
      timer = null;
      stopHoldTimer();
      clearRebank('destroy');
      window.removeEventListener('online', onOnline);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('seeking', onSeeking);
      video.removeEventListener('play', followHole);
      video.removeEventListener('pause', followHole);
      hls.destroy(); // destroys the loaders first: a request waiting on the front ends with no timeout
      if (episode !== null) {
        clearInterval(episode.tick);
        episode.front.stop(); // a destroy is the full cut
        episode = null;
      }
      for (const front of finishing) front.stop();
      store?.clear();
    },
  };
  return engine;
}
