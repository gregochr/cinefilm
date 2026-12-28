import { useCallback, useEffect, useRef, useState } from 'react';
import { editionsApi, sessionApi, sessionsApi } from '../api/resources.js';
import { AUTO, ORIGINAL, isStepDown, levelToast, workerOffline } from './ladder.js';
import { REACH_TIMEOUT_MS, createSession } from './createSession.js';
import { measureThroughput } from './probe.js';
import { leaveNativeFullscreen } from './fullscreen.js';
import { createWaiter, reachable } from './retry.js';
import { reportCurve, reportHold } from './curveBinding.js';
import { createGearMemory } from './gearMemory.js';
import { startStream } from './streamSource.js';
import {
  addSample,
  lowerMiddle,
  median,
  networkGeneration,
  REMEMBER_MS,
  recallSpeed,
  rememberSpeed,
} from './throughput.js';

// What `useStream` calls when no health recorder is given: every other caller and test is unaffected.
const noop = () => {};
const NO_HEALTH = {
  rung: noop,
  fetching: noop,
  throughput: noop,
  reconnecting: noop,
  recovered: noop,
  engine: noop,
  fellBack: noop,
  networkError: noop,
  rebank: noop,
  marksForgotten: noop,
  heldUpgradeStarted: noop,
  heldUpgraded: noop,
  shortBufferPlayed: noop,
  releaseAhead: noop,
  depthReducedByHls: noop,
  lookaheadHeld: noop,
  bankRungChanged: noop,
  bankBypassed: noop,
  curve: noop,
  end: noop,
};

const heightOf = (renditions, id) => renditions.find((r) => r.id === id)?.height ?? null;

/** More than this many expired-session recoveries inside the window means the server is not keeping sessions. */
export const MAX_RECOVERIES = 3;
export const RECOVERY_WINDOW_MS = 60000;

/**
 * Owns how the edition reaches the `<video>`: creates the HLS session for the chosen quality (Auto probes the
 * link first), attaches hls.js or Safari's native player, recovers an expired session at the current
 * position, and falls back to direct play when there is no encoder, no index or no HLS in the browser. A film
 * split across several files (`edition.parts` above 1) has no single file to direct-play: where a film in one
 * piece would fall back, it reports `mode: 'unavailable'` instead, and a session the server is still preparing
 * (503) is asked for again.
 *
 * A 410 (Admin stopped this playback, from a playlist, a segment or the session request) is not a failure: nothing
 * is recovered, retried or direct-played. The engine is destroyed, the video pauses and `mode` becomes `'stopped'`
 * (owner 2026-11-15). Every other failure keeps its own path: a 404 recovers, no answer and 5xx retry, and so on.
 *
 * `pendingSeekRef` holds the film position (ms) to seek to once the new source has loaded metadata; the
 * caller applies it and clears it. Returns the active rung, its renditions, the reconnecting flag, the median
 * measured throughput and `restart()` (a new session at the current position, e.g. after an audio change).
 * `rungQuality` is the quality the returned rung's session (or direct play) was started for: it lags the `quality`
 * asked for while a new session is being made. It is for display only.
 * On Auto, a change of rung that is not the engine's first is told: up through `onToast`, down as `onStepDown({ from, to })`.
 *
 * `onTrain` is the place answer `train` while it stands (`useEnvironment`); the gear caps quality at 480p on it
 * (gearing-plan.md, decision 4). The gear's memory (the link estimate, K and the train flag) is the playback's: every
 * engine this hook builds gets the same one, and it is reset on another edition or pinned quality and on Play again.
 */
export function useStream({
  videoRef,
  edition,
  quality,
  audioStreamId,
  getPositionMs,
  initialSeekMs,
  onToast,
  onStepDown = noop,
  health = NO_HEALTH,
  lookahead = null,
  onTrain = false,
}) {
  const [stream, setStream] = useState({ mode: 'loading', rung: null, renditions: [] });
  const [reconnecting, setReconnecting] = useState(false);
  // The samples live in a ref (read by the effect's run, never inside a state updater) and are mirrored to state
  // for the render; `network` is the network counter they were taken under.
  const [samples, setSamples] = useState([]);
  const [reusedKbps, setReusedKbps] = useState(null);
  const samplesRef = useRef({ list: [], network: networkGeneration(), at: 0 });
  const [generation, setGeneration] = useState(0);
  const pendingSeekRef = useRef(initialSeekMs > 0 ? initialSeekMs : null);
  const startedRef = useRef(false);
  // Stryker disable next-line ArrayDeclaration: the only read filters by `now - at < RECOVERY_WINDOW_MS` first, and a non-number gives NaN, which fails it, so a stand-in entry is dropped before anything counts it
  const recoveriesRef = useRef([]);
  const sessionRef = useRef(null);
  // The audio the run's latest session request asked for (null: none named), or undefined where there is none: before
  // the request, and once the run has ended without a session (direct play, unavailable, stopped).
  const askedAudioRef = useRef(undefined);
  // The film position (ms) a stop caught, or null: set before the engine is destroyed (which resets the element to 0),
  // so "Play again" and the scrubber keep it.
  const stoppedAtRef = useRef(null);
  const curveOriginRef = useRef(null); // when this playback's first engine was built: the chart's time origin
  // The gear's memory (gearing-plan.md, decision 11): one for the playback, handed to each engine it builds.
  const gearMemoryRef = useRef(null);
  gearMemoryRef.current ??= createGearMemory({
    now: () => performance.now(),
    generation: networkGeneration,
  });
  const memoryKeyRef = useRef(null); // the edition and quality the memory belongs to; null: reset before the next engine
  // Whether the new source should start playing once it has metadata: true for the first load (autoplay), and
  // after a restart or reload whatever the viewer had at that moment (a paused film stays paused).
  const resumeRef = useRef({ play: true, held: false });
  // Stryker disable next-line ObjectLiteral: the effect below assigns it from this render's props before any effect or handler reads it, and render never reads it
  const latest = useRef({
    edition,
    audioStreamId,
    getPositionMs,
    onToast,
    onStepDown,
    health,
    lookahead,
  });
  useEffect(() => {
    latest.current = {
      edition,
      audioStreamId,
      getPositionMs,
      onToast,
      onStepDown,
      health,
      lookahead,
    };
  });
  // The place answer reaches the gear at its next step: it can come after the engine is built.
  useEffect(() => {
    gearMemoryRef.current.onTrain = onTrain === true;
  }, [onTrain]);

  const editionId = edition.id;
  useEffect(() => {
    const video = videoRef.current;
    let cancelled = false;
    let engine = null;
    let session = null;
    let rung = null;
    // One switch per run for "Reconnecting…", acting only on a change: the probe's "unreachable", the session
    // request's retries and the engine's own are one episode. A cancelled run changes nothing.
    // Stryker disable next-line BooleanLiteral: `clearReconnecting()` sets it false at the start of the run, before anything reads it
    let noticeOn = false;
    const setNotice = (on) => {
      if (cancelled || on === noticeOn) return;
      noticeOn = on;
      setReconnecting(on);
      latest.current.health.reconnecting(on);
    };
    // The notice ends (or never began): the counter hears about it wherever the flag is reset.
    const clearReconnecting = () => {
      noticeOn = false;
      setReconnecting(false);
      latest.current.health.reconnecting(false);
    };
    clearReconnecting();
    stoppedAtRef.current = null;
    askedAudioRef.current = undefined;
    // A rebuild (an expired session, an audio change) keeps what the gear learned; another edition or quality does not.
    const memoryKey = `${editionId}|${quality}`;
    if (memoryKeyRef.current !== memoryKey) {
      gearMemoryRef.current.reset();
      memoryKeyRef.current = memoryKey;
    }

    const holdPlayState = () => {
      // Only the first change counts: a source swapped out before its metadata arrived reads paused, wrongly.
      if (resumeRef.current.held) return;
      resumeRef.current = { play: !video.paused, held: true };
    };
    const currentPosition = () => Math.round(latest.current.getPositionMs());
    const dropSession = (id) => {
      sessionsApi.remove(id).catch(() => {});
    };
    const forget = () => {
      if (session) dropSession(session.sessionId);
      session = null;
      sessionRef.current = null;
    };

    const split = (latest.current.edition.parts ?? 1) > 1;
    const toDirect = () => {
      askedAudioRef.current = undefined;
      if (split) {
        // The card that says so must not sit under Safari's native fullscreen player.
        leaveNativeFullscreen(video);
        setStream({ mode: 'unavailable', rung: null, renditions: [] });
        clearReconnecting();
        return;
      }
      const position = currentPosition();
      if (position > 0) pendingSeekRef.current = position;
      setStream({ mode: 'direct', rung: ORIGINAL, renditions: [], quality });
      clearReconnecting();
      video.src = editionsApi.streamUrl(editionId);
      latest.current.health.engine('direct');
      latest.current.health.rung(ORIGINAL, latest.current.edition.file?.height ?? null);
    };

    // Streaming failed and the film direct-plays instead (a split film has no file to play, so nothing falls back).
    const failToDirect = () => {
      toDirect();
      if (!split) latest.current.health.fellBack();
    };

    // Give up on HLS for this film: stop the engine, drop the session and direct-play from here.
    const abandon = () => {
      latest.current.lookahead?.detach(engine);
      // Stryker disable next-line OptionalChaining: onFatal comes only from hls.js events, which fire after `engine` is assigned and stop with `hls.destroy()`, so `engine` is never null in `abandon`
      engine?.destroy();
      forget();
      failToDirect();
    };

    // Admin stopped this playback: no new session. The session is already ended on the server, so nothing is sent.
    const stopped = () => {
      if (cancelled) return;
      askedAudioRef.current = undefined;
      // Before anything resets the element: destroying the engine detaches the source, which sets the time to 0.
      stoppedAtRef.current = currentPosition();
      // The stopped card must not sit under Safari's native fullscreen player (iPhone): leave it first.
      leaveNativeFullscreen(video);
      latest.current.lookahead?.detach(engine);
      engine?.destroy();
      engine = null;
      session = null;
      sessionRef.current = null;
      // This viewing is over: its last report goes out and no more (an idle stopped card is not "playing now").
      latest.current.health.end();
      video.pause();
      // Nothing may play on behind the card (a native player keeps its source attached otherwise).
      video.removeAttribute('src');
      video.load();
      clearReconnecting();
      setStream({ mode: 'stopped', rung: null, renditions: [] });
    };

    const recover = () => {
      const now = Date.now();
      recoveriesRef.current = [...recoveriesRef.current, now].filter(
        (at) => now - at < RECOVERY_WINDOW_MS,
      );
      if (recoveriesRef.current.length > MAX_RECOVERIES) abandon();
      else {
        setGeneration((g) => g + 1);
        // Counted when the rebuild begins: the expired session is the event, whether or not a new one can then be made.
        latest.current.health.recovered();
      }
    };

    // This run's waits end at once when the effect is cleaned up (`dispose` lets a pending wait go); the waiter
    // hears `online` and sign-ins meanwhile.
    const waiter = createWaiter();
    const { wait, untilSignedIn } = waiter;
    const serverAnswers = () =>
      reachable((signal) => sessionApi.status({ signal }), { timeoutMs: REACH_TIMEOUT_MS });

    // A measurement from the probe or a segment: kept under the current network, and remembered for the next start.
    const addMeasured = (kbps) => {
      const kept = samplesRef.current;
      const network = networkGeneration();
      const base = kept.network === network ? kept.list : [];
      const list = addSample(base, kbps);
      samplesRef.current = { list, network, at: Date.now() };
      setSamples(list);
      if (list !== base) rememberSpeed(lowerMiddle(list));
    };
    // The start rung's speed: this player's own measurements under this network, else the one remembered.
    // They have an age: ten minutes after the last measurement (or a network change) they are discarded.
    const knownSpeed = () => {
      const kept = samplesRef.current;
      const usable = kept.network === networkGeneration() && Date.now() - kept.at < REMEMBER_MS;
      if (!usable && kept.list.length > 0) {
        samplesRef.current = { list: [], network: networkGeneration(), at: 0 };
        setSamples([]);
      }
      const own = usable ? lowerMiddle(kept.list) : null;
      return own === null ? { kbps: recallSpeed(), own: false } : { kbps: own, own: true };
    };

    const go = async () => {
      const position = currentPosition();
      if (startedRef.current && position > 0) pendingSeekRef.current = position;
      startedRef.current = true;
      const startMs = pendingSeekRef.current ?? 0;

      if (quality === ORIGINAL && workerOffline(latest.current.edition.qualities)) {
        toDirect();
        return;
      }
      // Auto's start rung: a speed measured lately is reused; else a film in one piece probes, and anything
      // still unmeasured starts on the lowest rung (probeKbps 0).
      let probeKbps = null;
      let reused = null;
      if (quality === AUTO) {
        const known = knownSpeed();
        if (known.kbps) {
          probeKbps = Math.round(known.kbps);
          if (!known.own) reused = probeKbps;
        } else if (split) {
          probeKbps = 0;
        } else {
          const measured = await measureThroughput(editionsApi.streamUrl(editionId), {
            checkReachable: serverAnswers,
            onUnreachable: () => setNotice(true),
          });
          if (cancelled) return;
          if (measured) addMeasured(measured);
          probeKbps = measured ? Math.round(lowerMiddle(samplesRef.current.list)) : 0;
        }
      }
      setReusedKbps(reused);
      const chosenOn = networkGeneration();
      setStream((s) =>
        s.mode === 'unavailable' ? { mode: 'loading', rung: null, renditions: [] } : s,
      );
      // The body is built on each attempt, so an audio track chosen while the request retries is the one asked for.
      const buildBody = () => {
        const next = { quality, startMs };
        // Which viewing this session serves: Admin's Stop ends it by this id (absent when no recorder is running).
        if (latest.current.health.id) next.playbackId = latest.current.health.id;
        const audio = latest.current.audioStreamId;
        if (audio !== null && audio !== undefined) next.audioStreamId = audio;
        askedAudioRef.current = audio ?? null;
        // A speed chosen on another network says nothing about this one: start low, Auto steps up.
        if (probeKbps !== null) {
          next.probeKbps = networkGeneration() === chosenOn ? probeKbps : 0;
        }
        return next;
      };
      let gone = false;
      const created = await createSession(
        (signal) => sessionsApi.create(editionId, buildBody(), { signal }),
        {
          retryWhenPreparing: split,
          isCancelled: () => cancelled,
          wait,
          untilSignedIn,
          reachable: serverAnswers,
          onRetrying: setNotice,
          onNoAnswer: (error) => {
            if (!cancelled) latest.current.health.networkError(error);
          },
          onStopped: () => {
            gone = true;
          },
        },
      );
      setNotice(false);
      if (!created) {
        if (gone) stopped();
        else if (!cancelled) failToDirect(); // No encoder, no keyframe index yet, or the request failed.
        return;
      }
      if (cancelled) {
        dropSession(created.sessionId);
        return;
      }
      if (quality === ORIGINAL && !created.renditions.some((r) => r.copy)) {
        dropSession(created.sessionId);
        toDirect(); // No copy rung for this file: the untouched file is the original.
        return;
      }
      session = created;
      sessionRef.current = created;
      rung = created.startRung;
      setStream({ mode: 'hls', rung, renditions: created.renditions, quality });
      latest.current.health.rung(rung, heightOf(created.renditions, rung));
      // Each engine counts its own time from its start: the chart's is the playback's, so a rebuilt engine's steps
      // carry on from the first one's.
      const builtAt = performance.now();
      curveOriginRef.current ??= builtAt;
      const curveOffsetMs = builtAt - curveOriginRef.current;
      engine = await startStream({
        video,
        session: created,
        auto: quality === AUTO,
        startSeconds: startMs / 1000,
        gearMemory: gearMemoryRef.current,
        isCancelled: () => cancelled,
        reachable: serverAnswers,
        onRetrying: setNotice,
        wait,
        handlers: {
          onLevel(next, { initial }) {
            const previous = rung;
            rung = next;
            setStream((s) => ({ ...s, rung: next }));
            if (!initial && quality === AUTO) {
              if (isStepDown(created.renditions, previous, next)) {
                latest.current.onStepDown({ from: previous, to: next });
              } else {
                const text = levelToast(created.renditions, previous, next);
                if (text) latest.current.onToast(text);
              }
            }
            latest.current.health.rung(next, heightOf(created.renditions, next));
          },
          onFetching(next) {
            latest.current.health.fetching(next);
          },
          onThroughput(kbps) {
            addMeasured(kbps);
            latest.current.health.throughput(kbps);
          },
          onReconnecting: setNotice,
          onReload(ms) {
            holdPlayState();
            if (ms > 0) pendingSeekRef.current = ms;
          },
          onSessionLost: recover,
          onStopped: stopped,
          onFatal: abandon,
          onNetworkError: (error) => latest.current.health.networkError(error),
          onRebank: (kind) => latest.current.health.rebank(kind),
          onMarksForgotten: (n) => latest.current.health.marksForgotten(n),
          onHeldUpgradeStarted: () => latest.current.health.heldUpgradeStarted(),
          onHeldUpgraded: (ms) => latest.current.health.heldUpgraded(ms),
          onShortBufferPlayed: (ms) => latest.current.health.shortBufferPlayed(ms),
          onReleaseAhead: (s) => latest.current.health.releaseAhead(s),
          onDepthReducedByHls: () => latest.current.health.depthReducedByHls(),
          onLookaheadHeld: (begun, describe) =>
            latest.current.health.lookaheadHeld(begun, describe),
          onBankRungChange: () => latest.current.health.bankRungChanged(),
          onBankBypass: () => latest.current.health.bankBypassed(),
          onGear: (figures) => latest.current.health.gear(figures),
          onHold(event) {
            reportHold({ ...event, at: event.at + curveOffsetMs });
          },
          onCurve(step) {
            reportCurve({ ...step, atMs: step.atMs + curveOffsetMs });
            // The record keeps the ceiling as a rung; the engine names it (a level index moves with hls.js's levels).
            latest.current.health.curve(step.ceilingId ?? null, step.bankState);
          },
        },
      });
      if (cancelled) {
        engine?.destroy();
        return;
      }
      if (engine) {
        latest.current.health.engine(engine.kind);
        // The look-ahead hands this engine its stretch list at once (the bank's rule, `outside-bank-plan.md`).
        latest.current.lookahead?.attach(engine);
      } else {
        forget();
        failToDirect();
      }
    };
    const run = async () => {
      try {
        await go();
      } finally {
        waiter.dispose();
      }
    };
    void run();

    return () => {
      cancelled = true;
      waiter.dispose();
      // With no source attached yet (the session still asked for) a paused element says nothing about the viewer.
      if (engine || video.getAttribute('src')) holdPlayState();
      latest.current.lookahead?.detach(engine);
      engine?.destroy();
      if (session) {
        sessionsApi.remove(session.sessionId, { keepalive: true }).catch(() => {});
        sessionRef.current = null;
      }
    };
  }, [editionId, quality, generation, videoRef]);

  // The network changed (offline or online): what was measured on the old one says nothing about the new, so the
  // samples and a reused speed go, and the indicator and the slow card stop reading them.
  useEffect(() => {
    const forgetMeasurements = () => {
      samplesRef.current = { list: [], network: networkGeneration(), at: 0 };
      setSamples([]);
      setReusedKbps(null);
    };
    window.addEventListener('offline', forgetMeasurements);
    window.addEventListener('online', forgetMeasurements);
    return () => {
      window.removeEventListener('offline', forgetMeasurements);
      window.removeEventListener('online', forgetMeasurements);
    };
  }, []);

  // Closing the tab: tell the server so it stops encoding now rather than after the idle timeout.
  useEffect(() => {
    const onPageHide = () => {
      const session = sessionRef.current;
      if (session) sessionsApi.remove(session.sessionId, { keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, []);

  /** Whether to play now that the source has metadata; reads once and goes back to "play". */
  const takePlayAfterLoad = useCallback(() => {
    const { play } = resumeRef.current;
    resumeRef.current = { play: true, held: false };
    return play;
  }, []);

  // Stryker disable next-line ArrayDeclaration: a dependency array of constant content never changes between renders, exactly as `[]` does
  const restart = useCallback(() => setGeneration((g) => g + 1), []);

  // The server picks the audio when it makes the session: a new one is needed only when the session asked for is for
  // another track. Whatever the mode: a quality asked for from direct play leaves it `direct` until the session comes.
  const changeAudio = (id) => {
    const asked = askedAudioRef.current;
    if (asked !== undefined && asked !== (id ?? null)) restart();
  };

  // Play again after a stop: a new session from `atMs`, as a fresh start that plays. Leaves 'stopped' at once.
  const resume = useCallback(
    (atMs) => {
      pendingSeekRef.current = atMs > 0 ? atMs : null;
      stoppedAtRef.current = null;
      // Stryker disable next-line ArrayDeclaration: the only read filters by `now - at < RECOVERY_WINDOW_MS` first, and a non-number gives NaN, which fails it, so a stand-in entry is dropped before anything counts it
      recoveriesRef.current = [];
      resumeRef.current = { play: true, held: true };
      memoryKeyRef.current = null; // Play again starts the gear's memory afresh
      setStream({ mode: 'loading', rung: null, renditions: [] });
      setGeneration((g) => g + 1);
    },
    // Stryker disable next-line ArrayDeclaration: pendingSeekRef is a stable ref object, so an array holding it never changes between renders, exactly as `[]` does
    [pendingSeekRef],
  );

  return {
    mode: stream.mode,
    rung: stream.rung,
    rungQuality: stream.quality,
    renditions: stream.renditions,
    reconnecting,
    kbps: median(samples) ?? reusedKbps,
    pendingSeekRef,
    stoppedAtRef,
    takePlayAfterLoad,
    restart,
    changeAudio,
    resume,
  };
}
