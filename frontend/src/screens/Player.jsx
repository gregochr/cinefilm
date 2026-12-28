import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { SESSION_EXPIRED_EVENT, SIGNED_IN_EVENT } from '../api/client.js';
import { editionsApi } from '../api/resources.js';
import BackButton from '../components/BackButton.jsx';
import BufferingIndicator from '../components/BufferingIndicator.jsx';
import { Button } from '../components/Button.jsx';
import {
  CaptionsIcon,
  FullscreenIcon,
  MutedIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  VolumeIcon,
} from '../components/icons.jsx';
import { AudioSubtitlesPanel, PlayerPanel, QualityMenu } from '../components/PlayerMenus.jsx';
import {
  EndOverlay,
  EnvironmentCard,
  QualityLine,
  ReconnectingNotice,
  SlowConnectionCard,
  StepDownMessage,
  Toast,
  StoppedCard,
  UnavailableCard,
} from '../components/PlayerOverlays.jsx';
import PlayerDesk from '../components/PlayerDesk.jsx';
import Scrubber from '../components/Scrubber.jsx';
import { withTimeout } from '../api/timeout.js';
import { ErrorState } from '../components/StateMessages.jsx';
import { useDeskFocus } from '../components/useDeskFocus.js';
import { useLate } from '../components/useLate.js';
import { usePosture } from '../components/usePosture.js';
import { bankedAhead } from '../player/buffered.js';
import { useAutoHide } from '../player/autohide.js';
import { END_FADE_MS, prefersReducedMotion } from '../player/endFade.js';
import { exitFullscreen, toggleFullscreen } from '../player/fullscreen.js';
import { QUESTION, isAway, questionText } from '../player/environment.js';
import { clampVolume, keyToAction, resolveEscape } from '../player/keymap.js';
import { indicatorModel } from '../player/indicator.js';
import {
  AUTO,
  ORIGINAL,
  loadingText,
  mergeStepDown,
  resolveQuality,
  rungName,
  stepDownText,
  topRung,
} from '../player/ladder.js';
import { hasReachedEnd, parseStartAt, seekLanded, startPosition } from '../player/resume.js';
import { STILL_FADE_MS, initialStill, stillReducer, stillRendered } from '../player/resumeStill.js';
import { useSlowCard } from '../player/slowCard.js';
import { useStream } from '../player/useStream.js';
import { formatResume } from '../player/time.js';
import {
  FORCED_KEY,
  FULL_KEY,
  SUBTITLE_OFF,
  activeSubtitleKey,
  effectiveSubtitleChoice,
  hasSubtitleTracks,
  nextSubtitle,
  resolveAudioChoice,
  resolveSubtitleChoice,
  streamKey,
  subtitleLabel,
  subtitleOptions,
} from '../player/tracks.js';
import { operatorName } from '../state/healthFormat.js';
import { useFilmToPlay } from '../state/useFilms.js';
import { usePageExitReport } from '../player/exitReport.js';
import { usePlayback } from '../state/usePlayback.js';
import { shownDownloadKind, shownFileKind } from '../state/subtitleFix.js';
import { subtitlesWrong } from '../state/subtitleFixCopy.js';
import { EARLIER, LATER, atLimit, inSync, trackVersion } from '../state/subtitleTiming.js';
import { NO_SWAPS, fileTrackKey, swapTracks, trackModes } from '../state/subtitleTrackSwap.js';
import { useSubtitleTiming } from '../state/useSubtitleTiming.js';
import { useSubtitleWrong } from '../state/useSubtitleWrong.js';
import { useHealthReport } from '../player/useHealthReport.js';
import { useIsOwner } from '../state/identity.js';
import { useNavHistory } from '../state/navContext.js';
import { filmIsBehind } from '../state/navHistory.js';
import { useEnvironment } from '../player/useEnvironment.js';
import { useLookahead } from '../player/useLookahead.js';

/** `HTMLTrackElement.readyState`: the cues are in, or the fetch failed. */
const TRACK_LOADED = 2;
const TRACK_ERROR = 3;

/** How long a pending subtitle track may take to load or fail before the old timing is kept. */
const SWAP_TIMEOUT_MS = 20_000;

/**
 * The tokens of a kind's mounted file tracks: the current one, then the one still loading, if any. A pending track is
 * mounted only while its kind shows: one that stays mounted (disabled) beside the current one is listed twice by the
 * system caption menus (iOS fullscreen, AirPlay, Safari). It is mounted again, and loads hidden, when its kind shows.
 */
function fileTokens({ current, pending }, kindShows) {
  return pending === null || !kindShows ? [current] : [current, pending];
}

function bufferedEnd(video) {
  const { buffered, currentTime } = video;
  for (let i = 0; i < buffered.length; i += 1) {
    if (buffered.start(i) <= currentTime + 0.5 && buffered.end(i) >= currentTime) {
      return buffered.end(i) * 1000;
    }
  }
  return currentTime * 1000;
}

/**
 * The way out before there is a player: while the film loads, or when it does not. An installed app has no browser
 * buttons. It leaves by the player's own rule; nothing is playing, so there is nothing to report first.
 */
function FilmExit({ filmId }) {
  const navigate = useNavigate();
  const history = useNavHistory()?.history;
  const left = useRef(false);
  const leave = () => {
    if (left.current) return; // going back is not immediate: a second press would go back again
    left.current = true;
    if (filmIsBehind(history, filmId)) navigate(-1);
    else navigate(`/films/${filmId}`, { replace: true });
  };
  return (
    <div className="player__top player__top--alone">
      <BackButton label="Details" onPress={leave} />
    </div>
  );
}

export default function Player() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { data: film, error, loading, reload } = useFilmToPlay(id);
  // When this viewing's route opened: the start-up time of the playback-health record counts from here. The
  // same Player stays mounted when the address changes to another film or edition, so it is taken again then.
  // Setting state while rendering makes React run this function again before it renders PlayerView, so the
  // new viewing never mounts with the old time (PlayerHealth.test.jsx, "the clock of a viewing").
  const routeKey = `${id}|${params.get('edition') ?? ''}`;
  const [opened, setOpened] = useState(() => ({ key: routeKey, at: performance.now() }));
  if (opened.key !== routeKey) setOpened({ key: routeKey, at: performance.now() });
  if (loading && !film) {
    return (
      <div className="player player--loading">
        <FilmExit filmId={id} />
        <div role="status" aria-label="Loading" />
      </div>
    );
  }
  if (error && !film) {
    return (
      <div className="player player--loading">
        <FilmExit filmId={id} />
        <ErrorState onRetry={reload} />
      </div>
    );
  }
  if (!film) return null;
  const wanted = Number(params.get('edition'));
  const edition =
    film.editions.find((e) => e.id === wanted) ||
    film.editions.find((e) => e.id === film.preferences?.editionId) ||
    film.editions[0];
  return (
    <PlayerView
      key={edition.id}
      film={film}
      edition={edition}
      startAtZero={params.get('start') === '0'}
      startAtMs={parseStartAt(params.get('at'))}
      openedAt={opened.at}
    />
  );
}

/** Gives up waiting for the final progress report after this long, so a dead network never traps the viewer. */
export const LEAVE_REPORT_CAP_MS = 1500;

function PlayerView({ film, edition, startAtZero, startAtMs, openedAt }) {
  const navigate = useNavigate();
  const [, setParams] = useSearchParams();
  // Read when a leave finally goes, after its report.
  const history = useNavHistory()?.history;
  const historyRef = useRef(history);
  useEffect(() => {
    historyRef.current = history;
  });
  // The browser's mark on the player's own entry, noted only when the router's entry changes. The router moves the
  // browser at once but renders the move in a transition, so the player can still be mounted, and finish a leave, after
  // the browser has gone elsewhere. A router that keeps its history in memory never changes the mark.
  const { key: entryKey } = useLocation();
  const entryMarkRef = useRef();
  useEffect(() => {
    entryMarkRef.current = window.history.state?.key;
  }, [entryKey]);
  // Computed once: the clock, remaining time and scrubber show the start point from the first render. A time in
  // the address (`at`, "Play from here" in Film detail's Fix… panel) beats the resume point.
  const [initialSeekMs] = useState(() =>
    startPosition({
      at: startAtMs,
      startAtZero,
      savedMs: edition.positionMs,
      runtimeMs: edition.runtimeMs,
    }),
  );
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const positionRef = useRef(initialSeekMs);
  const positionKnownRef = useRef(false);
  const wasPlayingBeforeExpiry = useRef(false);
  const lastPoke = useRef(0);
  const trackRefs = useRef(new Map());
  const prefs = film.preferences || {};

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [positionMs, setPositionMs] = useState(initialSeekMs);
  const [started, setStarted] = useState(false);
  const [durationMs, setDurationMs] = useState(edition.runtimeMs);
  const [bufferedMs, setBufferedMs] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  // The panel, or null. An object for each request to open it, so that Q or A on an open panel moves focus again.
  const [menu, setMenu] = useState(null);
  // Folded like a laptop: the film above the fold, PlayerDesk below it in place of the bars, and never a panel.
  const laptop = usePosture() === 'laptop';
  const controlsRef = useRef(null);
  const panel = laptop ? null : menu;
  const [fullscreen, setFullscreen] = useState(false);
  const [endDismissed, setEndDismissed] = useState(false);
  // The film ended after the viewer chose to keep watching the credits (the button and Esc are the same choice):
  // the picture fades to the film's page.
  const [fadingOut, setFadingOut] = useState(false);
  // One leave for the film's page at a time, however it was asked for (Details, "Mark as watched", the fade): the leave
  // under way, or null. It is released when that leave does not happen, and by "Play again" and "Back to library". A
  // leave still only waiting for "watched" to be recorded gives way to any other.
  const leavingRef = useRef(null);
  const leaveAfterFadeRef = useRef(() => {});
  // False once the player has gone: a leave still waiting for its report must not then open the film's page over
  // wherever the viewer went (browser Back, a link).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [toast, setToast] = useState(null);
  // The rungs of the step-down message, or null. Any other change drops it: a toast here, the rest below.
  const [stepDown, setStepDown] = useState(null);
  const dropStepDown = useCallback(() => setStepDown(null), []);
  const showToast = useCallback((text) => {
    setStepDown(null);
    setToast(text);
  }, []);
  const showStepDown = useCallback((change) => {
    setToast(null);
    setStepDown((shown) => mergeStepDown(shown, change));
  }, []);
  const [quality, setQuality] = useState(() => resolveQuality(prefs.quality, edition.qualities));
  const [audio, setAudio] = useState(() => {
    const preferredKey = resolveAudioChoice(film.editions, edition, prefs.audioStreamId);
    const preferred = edition.audioStreams.find((s) => streamKey(s) === preferredKey);
    const fallback = edition.audioStreams.find((s) => s.isDefault) || edition.audioStreams[0];
    const chosen = preferred || fallback;
    return chosen ? streamKey(chosen) : null;
  });
  // What the viewer chose, or null when nothing was ever chosen (decision 68): `subtitle` below is the choice in
  // effect, which turns the full subtitle on by itself for a film whose audio is not English.
  const [chosenSubtitle, setChosenSubtitle] = useState(() =>
    resolveSubtitleChoice(film.editions, edition, prefs.subtitle),
  );

  // Downloads the viewer reported with "Subtitles are wrong" in this viewing. The server has deleted and blocked them;
  // the film is not read again under a playing viewing, so they are left out here instead.
  const [removed, setRemoved] = useState({ FORCED: false, FULL: false });
  // A changed timing (the Earlier / Later buttons) mounts a second <track> of that kind beside the showing one, hidden,
  // with a new address. It takes over once it has loaded; until then (or if it fails) the old one keeps showing.
  // Only <track> elements are involved: nothing about the video.
  const [swaps, dispatchSwaps] = useReducer(swapTracks, NO_SWAPS);
  const forcedSubtitle = removed.FORCED ? null : edition.forcedSubtitle;
  const fullSubtitle = removed.FULL ? null : edition.fullSubtitle;

  const selectedAudio = edition.audioStreams.find((s) => String(streamKey(s)) === String(audio));
  const audioStreamId = selectedAudio?.id;
  const subtitle = effectiveSubtitleChoice({
    choice: chosenSubtitle,
    fullNeed: film.fullNeed,
    fullSubtitle,
    audioLanguage: selectedAudio?.language,
  });
  // Resuming (a start position above 0) also gets a still of the resume frame behind Preparing.
  const [still, dispatchStill] = useReducer(stillReducer, initialSeekMs, initialStill);
  const health = useHealthReport({ editionId: edition.id, quality, openedAt });
  // Decided once for each viewing, when its player mounts (the film has just loaded, so the server is evidently
  // reachable). Another film or edition in the same Player is a new viewing and is measured again.
  const environment = useEnvironment();
  // The train look-ahead runs only away from home (decision 1 of its plan) and hands each engine its input.
  const lookahead = useLookahead({ active: isAway(environment) });
  const stream = useStream({
    videoRef,
    edition,
    quality,
    audioStreamId,
    getPositionMs: () => positionRef.current,
    initialSeekMs,
    onToast: showToast,
    onStepDown: showStepDown,
    health,
    lookahead,
    onTrain: environment.environment === 'train',
  });
  const { pendingSeekRef, stoppedAtRef } = stream;
  const activeRung = stream.rung ?? (quality === AUTO ? ORIGINAL : quality);
  const indicator = indicatorModel({
    quality,
    rung: activeRung,
    top: topRung(stream.renditions),
    kbps: stream.kbps,
  });
  // Stopped and unavailable have their own cards; a stall is told after 400 ms, so that a short one never flashes.
  const hasCard = stream.mode === 'stopped' || stream.mode === 'unavailable';
  const late = useLate(buffering && !hasCard && !stream.reconnecting, 400);
  // The slow-connection card waits while the network question is due (decision 18).
  const questionDue = environment.question !== null;
  const slowCard = useSlowCard(
    stream.mode === 'hls' && quality === AUTO && indicator.measuredSlow && !questionDue,
  );

  const hasSubtitles = hasSubtitleTracks({
    subtitleStreams: edition.subtitleStreams,
    forcedSubtitle,
    fullSubtitle,
  });
  const atEnd = hasReachedEnd(positionMs, durationMs, edition.creditsMarkerMs);
  // Stopped from Admin: the stopped card is the only card (the slow-connection card and the end card would cover it).
  const stoppedByAdmin = stream.mode === 'stopped';
  const endOverlay = atEnd && !endDismissed && !stoppedByAdmin;
  // A menu open when Admin stops the playback goes: the stopped card takes focus, and Escape and focus must not be
  // left to a menu behind it. (Opening one afterwards is the viewer's own act.)
  useEffect(() => {
    if (stoppedByAdmin) setMenu(null);
  }, [stoppedByAdmin]);
  // "From the beginning" puts start=0 in the address. Once the film has actually played, the entry is replaced
  // without it (same entry, no remount: the start point was taken once), so a reload resumes from the saved position.
  useEffect(() => {
    if (!started || !startAtZero) return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('start');
        return next;
      },
      { replace: true },
    );
  }, [started, startAtZero, setParams]);
  // Admin stopping the playback during the fade ends it: the stopped card is the only card, and Escape is its own.
  useEffect(() => {
    if (!stoppedByAdmin) return;
    if (leavingRef.current?.fade) leavingRef.current = null;
    setFadingOut(false);
  }, [stoppedByAdmin]);
  // The fade runs its second, then the film's page opens; leaving the player first cancels it.
  useEffect(() => {
    if (!fadingOut) return undefined;
    if (prefersReducedMotion()) {
      leaveAfterFadeRef.current();
      return undefined;
    }
    const id = setTimeout(() => leaveAfterFadeRef.current(), END_FADE_MS);
    return () => clearTimeout(id);
  }, [fadingOut]);
  const { visible, poke } = useAutoHide({
    playing,
    menuOpen: panel !== null,
    ended: endOverlay,
    pinned: laptop,
  });
  // One card at a time: the question waits for the slow-connection card, the end card and the unavailable card,
  // and hides while a menu is open (on a phone it would lie over it).
  const questionShowing =
    questionDue &&
    panel === null &&
    !slowCard.open &&
    !endOverlay &&
    stream.mode !== 'unavailable' &&
    stream.mode !== 'stopped';
  const questionName = questionDue ? operatorName(environment.question.operator) : null;
  // The step-down message gives way: to the panel, to either card while it is on screen, to anything that ends or interrupts
  // the film. It is dropped, not put off.
  const stepDownBlocked =
    panel !== null ||
    slowCard.open ||
    slowCard.due ||
    questionShowing ||
    endOverlay ||
    fadingOut ||
    stream.reconnecting ||
    stream.mode !== 'hls';
  const shownStepDown = stepDownBlocked ? null : stepDown;
  // A card over the desk: its rows are not to be had until it goes.
  const covered = laptop && (questionShowing || endOverlay || slowCard.open || hasCard);
  const { focusRow, openColumn, remember } = useDeskFocus({
    laptop,
    controlsRef,
    playerRef: containerRef,
    menu,
    setMenu,
    covered,
  });
  useEffect(() => {
    if (stepDownBlocked) setStepDown(null);
  }, [stepDownBlocked, stepDown]);

  // Before the source has loaded, positionRef is only the display value (the resume point, 10 s before the
  // saved position): reporting it would move the saved position back.
  const getReportPositionMs = () => (positionKnownRef.current ? positionRef.current : 0);
  const playback = usePlayback({
    filmId: film.id,
    editionId: edition.id,
    playing,
    getPositionMs: getReportPositionMs,
  });

  // The still goes when the player has nothing to show behind it, and is removed once its fade has run.
  useEffect(() => {
    if (stream.mode === 'unavailable' || stream.mode === 'stopped') dispatchStill('unavailable');
  }, [stream.mode]);
  useEffect(() => {
    if (endOverlay) dispatchStill('ended');
  }, [endOverlay]);
  useEffect(() => {
    if (still !== 'hiding') return undefined;
    const id = setTimeout(() => dispatchStill('faded'), STILL_FADE_MS);
    return () => clearTimeout(id);
  }, [still]);

  // What is known about where the film is watched goes to the recorder as it becomes known; a new PlayerView
  // (another edition) hands it over again.
  const { environment: where, operator, latencyMs } = environment;
  useEffect(() => {
    health.environment({ environment: where, operator, latencyMs });
  }, [health, where, operator, latencyMs]);

  usePageExitReport({ editionId: edition.id, getPositionMs: getReportPositionMs });

  useEffect(() => {
    containerRef.current?.focus();
  }, []);

  // Show the chosen subtitle track, or the forced one when Subtitles is Off. Tracks that are not showing stay
  // disabled, so the browser only fetches (and the server only extracts) a track when it is wanted.
  const applySubtitleModes = useCallback(() => {
    const showing = activeSubtitleKey(
      edition.subtitleStreams,
      subtitle,
      forcedSubtitle,
      fullSubtitle,
      edition.forcedNotNeeded,
    );
    const shownKind = showing === FORCED_KEY ? 'FORCED' : showing === FULL_KEY ? 'FULL' : null;
    const modes = trackModes([...trackRefs.current.keys()], { showing, shownKind, swaps });
    trackRefs.current.forEach((element, key) => {
      if (element.track) element.track.mode = modes.get(key);
    });
  }, [
    edition.subtitleStreams,
    edition.forcedNotNeeded,
    forcedSubtitle,
    fullSubtitle,
    subtitle,
    swaps,
  ]);
  // Again when a changed timing mounted a new <track> (its mode starts out disabled) or swapped one in. A layout effect,
  // so the swap never shows a frame without lines.
  useLayoutEffect(applySubtitleModes, [applySubtitleModes]);

  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    if (laptop && document.fullscreenElement === containerRef.current) exitFullscreen();
  }, [laptop, fullscreen]);

  // A 401 while watching: pause behind the sign-in card, resume afterwards. Position is untouched. Several 401s can
  // come before the sign-in, and all but the first find the video already paused: none of them forgets it was playing.
  useEffect(() => {
    const onExpired = () => {
      const video = videoRef.current;
      if (!video) return;
      wasPlayingBeforeExpiry.current ||= !video.paused;
      video.pause();
    };
    const onSignedIn = () => {
      if (wasPlayingBeforeExpiry.current) videoRef.current?.play().catch(() => {});
      wasPlayingBeforeExpiry.current = false;
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    window.addEventListener(SIGNED_IN_EVENT, onSignedIn);
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
      window.removeEventListener(SIGNED_IN_EVENT, onSignedIn);
    };
  }, []);

  const seekTo = useCallback(
    (ms) => {
      const video = videoRef.current;
      if (!video || stoppedAtRef.current !== null) return; // stopped from Admin: the position stays where it was
      const clamped = Math.min(Math.max(0, ms), durationMs);
      positionKnownRef.current = true;
      pendingSeekRef.current = null; // the viewer chose a position: nothing is left to restore
      dispatchStill('seek'); // the resume frame would be the wrong picture now
      video.currentTime = clamped / 1000;
      positionRef.current = clamped;
      setPositionMs(clamped);
      health.seek();
    },
    [durationMs, pendingSeekRef, health, stoppedAtRef],
  );

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || stoppedAtRef.current !== null) return; // Admin stopped this playback: only "Play again" plays
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }, [stoppedAtRef]);

  const changeVolume = useCallback((next) => {
    const video = videoRef.current;
    const v = clampVolume(next);
    setVolume(v);
    setMuted(false);
    if (video) {
      video.volume = v;
      video.muted = false;
    }
  }, []);

  const toggleMute = () => {
    const video = videoRef.current;
    const next = !muted;
    setMuted(next);
    if (video) video.muted = next;
  };

  const chooseSubtitle = useCallback(
    (value) => {
      setChosenSubtitle(value);
      const label = subtitleOptions(edition.subtitleStreams, fullSubtitle).find(
        (o) => String(o.value) === String(value),
      )?.label;
      showToast(`Subtitles: ${label ?? 'Off'}`);
      playback.savePreferences({ subtitle: value });
    },
    [edition.subtitleStreams, fullSubtitle, playback, showToast],
  );

  // The download on screen, if any: only a downloaded subtitle is offered "Subtitles are wrong", never the owner's file.
  const downloadKind = shownDownloadKind({
    choice: subtitle,
    streams: edition.subtitleStreams,
    forcedSubtitle,
    fullSubtitle,
  });
  const wrongSubtitles = useSubtitleWrong({ kind: downloadKind });
  // "Subtitles are wrong" and Earlier / Later change the file through Admin: only the owner is offered them.
  const owner = useIsOwner();
  // The subtitle file on screen, owner's or downloaded: it is the one the timing buttons change. Its rows are the ids
  // the film showed for it (one per part).
  const fileKind = shownFileKind({
    choice: subtitle,
    streams: edition.subtitleStreams,
    forcedSubtitle,
    fullSubtitle,
  });
  const shownFile =
    fileKind === 'FULL' ? fullSubtitle : fileKind === 'FORCED' ? forcedSubtitle : null;
  // What the timing buttons describe is the timing on screen: the offsets of the track that shows (the film's own until
  // a swap), "Saving…" while the new one loads. The next press still works from the server's offsets.
  const swapsOfFile = fileKind ? swaps[fileKind] : null;
  const shownOffsets = swapsOfFile?.currentOffsets ?? shownFile?.offsetsMs ?? null;
  const timing = useSubtitleTiming({
    kind: fileKind,
    ids: shownFile?.sidecarIds,
    offsets: shownFile?.offsetsMs,
    onScreen: shownOffsets,
    onApplied: (kind, token, offsets) => dispatchSwaps({ type: 'begin', kind, token, offsets }),
    onReplaced: (kind) => dispatchSwaps({ type: 'cancel', kind }),
  });
  // The new timing's track loaded: it takes over. It failed, or neither loaded nor failed within SWAP_TIMEOUT_MS: it is
  // dropped, the old one stays and the viewer is told. Only the kind that shows is watched (and timed: the 20 s start
  // when it shows with a pending track). A kind that is not showing has no pending track mounted (the saved timing waits
  // in `swaps`): it is mounted again, loads hidden and is timed afresh once the kind shows again. Depends on this
  // kind's pending token only, so a change for the other kind does not restart the timer.
  const { swapFailed } = timing;
  const pending = swaps[fileKind]?.pending ?? null;
  useEffect(() => {
    const stops = [];
    const element = pending ? trackRefs.current.get(fileTrackKey(fileKind, pending)) : null;
    if (element) {
      const loaded = () => dispatchSwaps({ type: 'commit', kind: fileKind, token: pending });
      const failed = () => {
        dispatchSwaps({ type: 'fail', kind: fileKind, token: pending });
        swapFailed(fileKind);
      };
      if (element.readyState === TRACK_LOADED) loaded();
      else if (element.readyState === TRACK_ERROR) failed();
      element.addEventListener('load', loaded);
      element.addEventListener('error', failed);
      const timer = setTimeout(failed, SWAP_TIMEOUT_MS);
      stops.push(() => {
        element.removeEventListener('load', loaded);
        element.removeEventListener('error', failed);
        clearTimeout(timer);
      });
    }
    return () => stops.forEach((stop) => stop());
  }, [pending, fileKind, swapFailed]);
  // Deletes and blocks the download, then stops showing it: a full one falls back to Off (the forced lines still show
  // when there are any), a forced one to what the player would otherwise show. Playback itself is not touched.
  const reportWrong = async () => {
    const kind = downloadKind;
    // The files the film loaded with: only these are deleted, even if another download plays by now.
    const ids = (kind === 'FULL' ? fullSubtitle : forcedSubtitle)?.sidecarIds;
    if (kind && (await wrongSubtitles.report(kind, ids))) {
      setRemoved((r) => ({ ...r, [kind]: true }));
      // Only the choice that showed the download falls back to Off: a pick made while the request ran stays.
      if (kind === 'FULL')
        setChosenSubtitle((c) => (c === null || c === FULL_KEY ? SUBTITLE_OFF : c));
      showToast(subtitlesWrong.done);
    }
  };

  const chooseAudio = (key) => {
    dropStepDown();
    setAudio(key);
    playback.savePreferences({ audioStreamId: key });
    // A new session starts at the current position, and only for a track the current one was not made for.
    stream.changeAudio(edition.audioStreams.find((s) => String(streamKey(s)) === String(key))?.id);
  };

  const chooseQuality = (qualityId) => {
    // Stopped from Admin: a new quality would start a new session behind the card.
    if (stoppedAtRef.current !== null) return;
    dropStepDown();
    setQuality(qualityId);
    setMenu(null);
    playback.savePreferences({ quality: qualityId });
    containerRef.current?.focus();
  };

  const closeMenu = () => {
    setMenu(null);
    containerRef.current?.focus();
  };

  // Folded, the desk is what fullscreen would hide: the container never enters it, and leaves it on folding. iPhone's
  // own video fullscreen is Safari's to manage.
  const flipFullscreen = () =>
    toggleFullscreen(containerRef.current, videoRef.current, { container: !laptop });

  const dismissQuestion = () => {
    environment.dismiss();
    containerRef.current?.focus();
  };

  const answerQuestion = (value) => {
    // Read before the answer closes the question.
    const shown = environment.question;
    const stored = environment.answer(value);
    if (stored) showToast(`Remembered for ${operatorName(shown.operator) ?? shown.operator}`);
    containerRef.current?.focus();
  };

  const onKeyDown = (event) => {
    poke();
    const target = event.target;
    const inMenu = target.closest?.('[role="menu"]');
    const onRange = target.tagName === 'INPUT' && target.type === 'range';
    const onButton = target.tagName === 'BUTTON';
    const action = keyToAction(event, { hasSubtitles });
    if (!action) return;
    if (fadingOut) {
      // Esc during the fade goes at once; nothing else acts on a film that has ended.
      if (action.type === 'escape') leaveAfterFadeRef.current();
      event.preventDefault();
      return;
    }
    // Inside the panel only Escape and the two keys that move between its lists act; the rest belong to the menu.
    const switchesList = action.type === 'openAudio' || action.type === 'openQuality';
    if (action.type !== 'escape' && !(inMenu && switchesList) && (inMenu || onRange)) return;
    if (action.type === 'togglePlay' && onButton) return; // Space activates the focused button.
    event.preventDefault();
    switch (action.type) {
      case 'togglePlay':
        togglePlay();
        break;
      case 'seek':
        seekTo(positionRef.current + action.seconds * 1000);
        break;
      case 'volume':
        changeVolume(volume + action.delta);
        break;
      case 'fullscreen':
        flipFullscreen();
        break;
      case 'cycleCaptions':
        chooseSubtitle(nextSubtitle(edition.subtitleStreams, subtitle, fullSubtitle));
        break;
      case 'openAudio':
        if (!covered) openColumn('audio');
        break;
      case 'openQuality':
        if (!covered) openColumn('quality');
        break;
      case 'escape': {
        const step = resolveEscape({
          menuOpen: panel !== null,
          question: questionShowing,
          fullscreen,
          endOverlay,
        });
        if (step === 'closeMenu') closeMenu();
        else if (step === 'dismissQuestion') dismissQuestion();
        else if (step === 'exitFullscreen') exitFullscreen();
        else if (step === 'dismissEnd') {
          setEndDismissed(true);
          containerRef.current?.focus();
        }
        break;
      }
      default:
        break;
    }
  };

  const onPointerActivity = () => {
    const now = Date.now();
    if (now - lastPoke.current > 100) {
      lastPoke.current = now;
      poke();
    }
  };

  // Runs for every source load, including a new session or a reload: a fresh source may reset the text
  // tracks, and it starts at 0 until the seek to the pending position lands.
  const onLoadedMetadata = () => {
    const video = videoRef.current;
    if (Number.isFinite(video.duration) && video.duration > 0) setDurationMs(video.duration * 1000);
    const pending = pendingSeekRef.current;
    if (pending !== null) {
      video.currentTime = pending / 1000;
      positionRef.current = pending;
      setPositionMs(pending);
    }
    applySubtitleModes();
    // A restart (audio, quality, reconnect, expired session) keeps a paused film paused.
    if (stream.takePlayAfterLoad()) {
      video.play().catch((error) => {
        if (error?.name === 'NotAllowedError') health.playRefused();
      });
    }
  };

  // canplay and seeked clear the indicator, except while the film is still starting: it then stays Preparing
  // until the first frame plays (or the viewer paused, when no frame is coming).
  const settle = () => {
    if (started || videoRef.current?.paused) setBuffering(false);
  };

  const onTimeUpdate = () => {
    const video = videoRef.current;
    // The element reads 0 once a stop has detached its source: keep the position the stop caught.
    if (stoppedAtRef.current !== null) return;
    // Until the seek lands the element reads 0: do not let that overwrite the position or the progress report.
    const pending = pendingSeekRef.current;
    if (pending !== null) {
      if (!seekLanded(video.currentTime * 1000, pending)) return;
      pendingSeekRef.current = null;
    }
    positionKnownRef.current = true;
    positionRef.current = video.currentTime * 1000;
    setPositionMs(positionRef.current);
    setBufferedMs(bufferedEnd(video));
    health.beat(video.currentTime * 1000, bankedAhead(video));
  };

  const takeLeave = (fade = false) => {
    if (leavingRef.current && !leavingRef.current.awaitingWatched) return null;
    const leave = { fade };
    leavingRef.current = leave;
    dropStepDown();
    return leave;
  };

  // The one way to the film's page: back to it when it is the entry before the player, else in the player's place,
  // so that neither the browser's Back nor the back button can reopen a film just left.
  const goToFilm = (leave) => {
    if (!mountedRef.current || leavingRef.current !== leave) return;
    // Already gone elsewhere (the browser's Back), with the player not yet taken down: nothing to leave.
    if (window.history.state?.key !== entryMarkRef.current) {
      leavingRef.current = null;
      return;
    }
    if (filmIsBehind(historyRef.current, film.id)) navigate(-1);
    else navigate(`/films/${film.id}`, { replace: true });
  };

  // Leave for the detail page only after the final progress report has landed (or the cap passes), so the
  // page does not fetch a stale position.
  const leaveAfterReport = async (leave) => {
    await Promise.race([
      playback.report(),
      new Promise((resolve) => setTimeout(resolve, LEAVE_REPORT_CAP_MS)),
    ]);
    goToFilm(leave);
  };

  const leaveToDetail = () => {
    const leave = takeLeave();
    if (leave) void leaveAfterReport(leave);
  };

  leaveAfterFadeRef.current = () => {
    const leave = takeLeave(true);
    if (leave) void leaveAfterReport(leave);
  };

  const markWatchedAndLeave = async () => {
    if (leavingRef.current) return; // a second press while the first is being recorded
    const leave = takeLeave();
    leave.awaitingWatched = true;
    try {
      await withTimeout(() => playback.setWatched(true));
    } catch {
      // Not recorded, or no answer: stay, so the choice can be made again.
      if (leavingRef.current === leave) leavingRef.current = null;
      return;
    }
    // Answered: this leave is now on its way, and gives way to no other.
    leave.awaitingWatched = false;
    goToFilm(leave);
  };

  const leaveToLibrary = () => {
    leavingRef.current = null;
    dropStepDown();
    navigate('/library');
  };

  const director = film.directors?.[0]?.name || film.director;
  const year = edition.year ?? film.year;
  // "Play again" after Admin stopped the playback: nothing is remounted. The same player, video and hooks go on; the
  // health record starts a new viewing (a new playback id, the clock at zero) and the stream starts again from where
  // the stop caught it (0 is a position too). It reads Preparing like a fresh start, and focus goes back to the player (the
  // card that held it is gone). Progress writes stay in the one queue, in order.
  const playAgain = () => {
    if (stoppedAtRef.current === null) return; // already starting again (a double click)
    leavingRef.current = null;
    const start = Math.max(0, Math.round(stoppedAtRef.current));
    positionRef.current = start;
    setPositionMs(start);
    setBuffering(true);
    setStarted(false);
    health.newViewing();
    stream.resume(start);
    containerRef.current?.focus();
  };

  // Just after a new quality is chosen, the rung is still the old session's: it is not named.
  const playingRung = stream.rungQuality === quality ? stream.rung : null;
  const stallWords = started ? loadingText(playingRung) : 'Preparing';
  // The desk says in words beside the title what the flat player lays over the picture.
  const status = stream.reconnecting ? 'Reconnecting…' : late ? stallWords : null;
  const keptQuality = edition.qualities.find((q) => q.id === shownStepDown?.from);
  const subtitleTimingProps = {
    available: owner && timing.available,
    offsets: shownOffsets,
    atZero: inSync(shownOffsets) && inSync(timing.offsets),
    atEarliest: atLimit(shownOffsets, EARLIER.delta) && atLimit(timing.offsets, EARLIER.delta),
    atLatest: atLimit(shownOffsets, LATER.delta) && atLimit(timing.offsets, LATER.delta),
    busy: timing.busy,
    loading: swapsOfFile?.pending != null,
    frozen: timing.frozen,
    problem: timing.problem,
    onEarlier: timing.earlier,
    onLater: timing.later,
    onReset: timing.reset,
  };
  const wrongProps = {
    available: owner && downloadKind !== null,
    busy: wrongSubtitles.busy,
    problem: wrongSubtitles.problem,
    onWrong: reportWrong,
  };
  const hidden = !visible && !endOverlay;
  const progressPct = durationMs ? Math.min(100, (positionMs / durationMs) * 100) : 0;

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={containerRef}
      className={`player${hidden ? ' player--hidden' : ''}`}
      role="region"
      aria-label="Video player"
      tabIndex={-1}
      onFocus={remember}
      onKeyDown={onKeyDown}
      onMouseMove={onPointerActivity}
      onPointerMove={onPointerActivity} // a finger dragging the scrubber sends no mouse moves
      onPointerDown={onPointerActivity}
    >
      {/* The subtitle <track>s are children (kind="subtitles"); the lint rule only recognises captions. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video
        ref={videoRef}
        data-testid="player-video"
        className="player__video"
        playsInline
        preload="metadata"
        onLoadedMetadata={onLoadedMetadata}
        onTimeUpdate={onTimeUpdate}
        onProgress={() => videoRef.current && setBufferedMs(bufferedEnd(videoRef.current))}
        onPlay={() => {
          setPlaying(true);
          health.play();
        }}
        onPause={() => {
          setPlaying(false);
          health.paused();
        }}
        onPlaying={() => {
          setBuffering(false);
          setStarted(true);
          dispatchStill('playing');
          health.playing();
        }}
        onCanPlay={(event) => {
          settle();
          health.canPlay(event.currentTarget.paused);
        }}
        onWaiting={() => {
          setBuffering(true);
          health.waiting();
        }}
        onSeeking={() => {
          // The player's own seek back to the resume point (still pending) is not the viewer's.
          if (pendingSeekRef.current === null) health.seeking();
        }}
        onSeeked={() => {
          settle();
          health.seeked();
        }}
        // The source taken away by a stop is not a reload.
        onEmptied={() => {
          // A new source (a restarted session, a reload): what the message said is no longer the news.
          dropStepDown();
          if (stoppedAtRef.current === null) health.sourceChanged();
        }}
        onEnded={() => {
          setPlaying(false);
          setPositionMs(durationMs);
          health.ended();
          dropStepDown();
          if (endDismissed && !stoppedByAdmin) setFadingOut(true);
        }}
      >
        {edition.subtitleStreams.map((stream) => (
          <track
            key={streamKey(stream)}
            ref={(element) => {
              if (element) trackRefs.current.set(streamKey(stream), element);
              else trackRefs.current.delete(streamKey(stream));
            }}
            kind="subtitles"
            data-testid="subtitle-track"
            label={subtitleLabel(stream)}
            src={editionsApi.subtitleUrl(edition.id, stream.index)}
          />
        ))}
        {forcedSubtitle
          ? fileTokens(swaps.FORCED, fileKind === 'FORCED').map((token) => (
              <track
                key={fileTrackKey('FORCED', token)}
                ref={(element) => {
                  const key = fileTrackKey('FORCED', token);
                  if (element) trackRefs.current.set(key, element);
                  else trackRefs.current.delete(key);
                }}
                kind="subtitles"
                srcLang="en"
                data-testid={`forced-subtitle-track${token === swaps.FORCED.current ? '' : '-pending'}`}
                label="English (forced)"
                src={editionsApi.forcedSubtitleUrl(
                  edition.id,
                  trackVersion(forcedSubtitle.version, token),
                )}
              />
            ))
          : null}
        {fullSubtitle
          ? fileTokens(swaps.FULL, fileKind === 'FULL').map((token) => (
              <track
                key={fileTrackKey('FULL', token)}
                ref={(element) => {
                  const key = fileTrackKey('FULL', token);
                  if (element) trackRefs.current.set(key, element);
                  else trackRefs.current.delete(key);
                }}
                kind="subtitles"
                srcLang="en"
                data-testid={`full-subtitle-track${token === swaps.FULL.current ? '' : '-pending'}`}
                label="English (full)"
                src={editionsApi.fullSubtitleUrl(
                  edition.id,
                  trackVersion(fullSubtitle.version, token),
                )}
              />
            ))
          : null}
      </video>
      {stillRendered(still) ? (
        <img
          className={`player__still${still === 'shown' ? ' player__still--shown' : ''}`}
          data-testid="player-still"
          src={editionsApi.stillUrl(edition.id, initialSeekMs)}
          alt=""
          aria-hidden="true"
          decoding="async"
          fetchPriority="high"
          onLoad={() => dispatchStill('loaded')}
          onError={() => dispatchStill('errored')}
        />
      ) : null}
      <button
        type="button"
        className="player__surface"
        tabIndex={-1}
        aria-label={playing ? 'Pause' : 'Play'}
        onClick={() => (panel ? closeMenu() : togglePlay())}
        onDoubleClick={flipFullscreen}
      />

      {stream.mode === 'stopped' ? (
        <StoppedCard onPlayAgain={playAgain} />
      ) : stream.mode === 'unavailable' ? (
        <UnavailableCard onRetry={stream.restart} />
      ) : laptop ? null : stream.reconnecting ? (
        <ReconnectingNotice />
      ) : buffering ? (
        // Already told as words on the desk: opening the screen does not start the wait again.
        <BufferingIndicator label={stallWords} delay={late ? 0 : 400} />
      ) : null}
      {toast ? <Toast>{toast}</Toast> : null}
      {shownStepDown ? (
        <StepDownMessage
          from={shownStepDown.from}
          to={shownStepDown.to}
          onKeep={keptQuality?.available ? () => chooseQuality(shownStepDown.from) : null}
          onExpire={dropStepDown}
          onFocusLost={() => containerRef.current?.focus()}
        />
      ) : null}
      {questionShowing ? (
        <EnvironmentCard
          operator={questionName}
          onTrain={() => answerQuestion('train')}
          onAway={() => answerQuestion('away')}
          onNotNow={dismissQuestion}
        />
      ) : null}
      {/* Mounted for the whole life of the player: a live region inserted already filled is often not spoken, and
          neither the card nor the step-down message takes focus to be read from. */}
      <div
        className="sr-only"
        aria-live="polite"
        aria-atomic="true"
        data-testid="player-announcement"
      >
        {questionShowing
          ? `${QUESTION} ${questionText(questionName)}`
          : shownStepDown
            ? stepDownText(shownStepDown.to)
            : ''}
      </div>

      {laptop ? (
        // The end card is opaque: Tab must not reach what it hides.
        <div
          key="desk"
          ref={controlsRef}
          className="player__desk"
          data-testid="player-desk"
          inert={endOverlay}
        >
          <PlayerDesk
            title={film.title}
            year={year}
            indicator={indicator}
            status={status}
            positionMs={positionMs}
            durationMs={durationMs}
            bufferedMs={bufferedMs}
            playing={playing}
            onBack={leaveToDetail}
            onSeek={seekTo}
            onSkip={(seconds) => seekTo(positionRef.current + seconds * 1000)}
            onTogglePlay={togglePlay}
            qualities={edition.qualities}
            quality={quality}
            width={edition.file?.width}
            activeRung={activeRung}
            stopped={stoppedByAdmin}
            onQuality={chooseQuality}
            audioStreams={edition.audioStreams}
            audioValue={audio}
            onAudio={chooseAudio}
            subtitleStreams={edition.subtitleStreams}
            hasForcedSubtitle={Boolean(forcedSubtitle)}
            hasFullSubtitle={Boolean(fullSubtitle)}
            subtitleValue={subtitle}
            onSubtitle={chooseSubtitle}
            timing={subtitleTimingProps}
            wrong={wrongProps}
            focusRow={focusRow}
            covered={covered}
            muted={muted || volume === 0}
            onUnmute={() => changeVolume(volume || 1)}
          />
        </div>
      ) : (
        <div key="bars" ref={controlsRef} className="player__chrome">
          <div className="player__top">
            <BackButton label="Details" onPress={leaveToDetail} />
            <div className="player__title">
              <div className="player__heading">
                <span className="player__name">{film.title}</span>
                {year ? <span className="player__year">{year}</span> : null}
              </div>
              <QualityLine parts={indicator.parts} limited={indicator.limited} />
            </div>
          </div>

          <div className="player__bottom">
            {panel ? (
              <PlayerPanel open={panel}>
                <QualityMenu
                  qualities={edition.qualities}
                  value={quality}
                  width={edition.file?.width}
                  activeRung={activeRung}
                  stopped={stoppedByAdmin}
                  onSelect={chooseQuality}
                />
                <AudioSubtitlesPanel
                  audioStreams={edition.audioStreams}
                  audioValue={audio}
                  subtitleStreams={edition.subtitleStreams}
                  hasForcedSubtitle={Boolean(forcedSubtitle)}
                  hasFullSubtitle={Boolean(fullSubtitle)}
                  subtitleValue={subtitle}
                  onAudio={chooseAudio}
                  onSubtitle={chooseSubtitle}
                  timing={subtitleTimingProps}
                  wrong={wrongProps}
                />
              </PlayerPanel>
            ) : null}

            <Scrubber
              positionMs={positionMs}
              durationMs={durationMs}
              bufferedMs={bufferedMs}
              onSeek={seekTo}
            />

            <div className="player__row">
              <Button
                variant="bare"
                className="pbtn"
                aria-label={playing ? 'Pause' : 'Play'}
                onClick={togglePlay}
              >
                {playing ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
              </Button>
              <Button
                variant="bare"
                className="pbtn"
                aria-label="Back 10 seconds"
                onClick={() => seekTo(positionRef.current - 10000)}
              >
                <SkipBackIcon size={26} />
              </Button>
              <Button
                variant="bare"
                className="pbtn"
                aria-label="Forward 10 seconds"
                onClick={() => seekTo(positionRef.current + 10000)}
              >
                <SkipForwardIcon size={26} />
              </Button>
              <Button
                variant="bare"
                className="pbtn"
                aria-label={muted ? 'Unmute' : 'Mute'}
                onClick={toggleMute}
              >
                {muted || volume === 0 ? <MutedIcon size={22} /> : <VolumeIcon size={22} />}
              </Button>
              <input
                type="range"
                className="player__volume"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => changeVolume(Number(e.target.value))}
              />
              <span className="player__clock" data-testid="player-clock">
                <span className="player__now">{formatResume(positionMs)}</span>{' '}
                <span className="player__length">of {formatResume(durationMs)}</span>
              </span>
              <div className="player__spacer" />
              <Button
                variant="bare"
                className="pbtn pbtn--text"
                aria-label="Audio and subtitles"
                aria-haspopup="menu"
                aria-expanded={panel !== null}
                onClick={() => setMenu(panel ? null : { column: 'audio' })}
              >
                <CaptionsIcon size={20} />
                <span className="pbtn__label">Audio and subtitles</span>
              </Button>
              <Button
                variant="bare"
                className="pbtn"
                aria-label="Fullscreen"
                onClick={flipFullscreen}
              >
                <FullscreenIcon size={20} />
              </Button>
            </div>
            <div className="player__hints" aria-hidden="true">
              <span>Space play/pause</span>
              <span>&larr; &rarr; 10 s</span>
              <span>&uarr; &darr; volume</span>
              <span>F fullscreen</span>
              <span>C captions</span>
              <span>Q quality</span>
              <span>Controls hide after 3 s</span>
            </div>
          </div>
        </div>
      )}

      <div className="player__hairline" aria-hidden="true">
        <div className="player__hairline-fill" style={{ width: `${progressPct}%` }} />
      </div>

      {slowCard.open && !endOverlay && !stoppedByAdmin ? (
        <SlowConnectionCard
          rung={rungName(activeRung)}
          onOk={() => {
            slowCard.close();
            containerRef.current?.focus();
          }}
          onChoose={() => {
            slowCard.close();
            openColumn('quality');
          }}
        />
      ) : null}

      {fadingOut && !prefersReducedMotion() ? (
        <div className="player__fadeout" data-testid="player-fadeout" aria-hidden="true" />
      ) : null}

      {endOverlay ? (
        <EndOverlay
          title={film.title}
          year={year}
          director={director}
          onWatched={markWatchedAndLeave}
          onLibrary={leaveToLibrary}
          onKeepWatching={() => {
            setEndDismissed(true);
            containerRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}
