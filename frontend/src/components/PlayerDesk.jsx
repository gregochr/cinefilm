import { useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { qualityNote, readoutText, subtitleChoices, timingActions } from '../player/choices.js';
import { audioLabel, qualityDetail, qualityName, streamKey } from '../player/tracks.js';
import { formatResume } from '../player/time.js';
import { subtitleTiming, subtitlesWrong } from '../state/subtitleFixCopy.js';
import BackButton from './BackButton.jsx';
import { Button } from './Button.jsx';
import { PauseIcon, PlayIcon, SkipBackIcon, SkipForwardIcon } from './icons.jsx';
import { QualityLine } from './PlayerOverlays.jsx';
import Scrubber from './Scrubber.jsx';
import { useFocusWhenGone } from './useFocusWhenGone.js';

const PRESSED = '[aria-pressed="true"]';

// A row scrolls sideways, and a browser leaves a half-shown button where it is: bring all of it, ring included, in.
const showWhole = (element) => element?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });

/** A 44px button of a row. `locked` is `aria-disabled`: it keeps focus and a press does nothing. */
function Pill({ label, name = label, disabled, locked, className = '', onPress, ...rest }) {
  return (
    <button
      type="button"
      className={`desk__pill${className}`}
      aria-label={name === label ? undefined : name}
      aria-disabled={locked || undefined}
      disabled={disabled}
      // Not for a pointer: scrolling the button away before the release would lose the click.
      onFocus={(event) => {
        if (event.currentTarget.matches(':focus-visible')) showWhole(event.currentTarget);
      }}
      onClick={(event) => {
        if (locked) return;
        const button = event.currentTarget;
        onPress();
        // Focus stays on what was pressed: Safari does not give it on a tap, and the player may take it away.
        button.focus();
      }}
      {...rest}
    >
      {label}
    </button>
  );
}

/** One labelled row. The pressed button is brought into view when the row appears and when `current` changes. */
function Row({ label, current, describedBy, listRef, children }) {
  const id = useId();
  useLayoutEffect(() => {
    showWhole(listRef.current?.querySelector(PRESSED));
  }, [current, listRef]);
  return (
    <div className="desk__row">
      <span id={id} className="desk__label">
        {label}
      </span>
      <div
        role="group"
        className="desk__list"
        aria-labelledby={id}
        aria-describedby={describedBy}
        ref={listRef}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The player's controls for a screen folded like a laptop: they fill the lower half, in place of the two bars, with
 * every choice one tap away. It takes the same values and handlers as the bars and the panel, and decides nothing
 * about playback itself. It stops no key: the player's own handler gets them all.
 *
 * `focusRow` is a request, `{ column: 'quality' | 'audio' | 'subtitles' }`, a new object each time.
 */
export default function PlayerDesk({
  title,
  year,
  indicator,
  status = null,
  positionMs,
  durationMs,
  bufferedMs,
  playing,
  onBack,
  onSeek,
  onSkip,
  onTogglePlay,
  qualities,
  quality,
  width,
  activeRung,
  stopped = false,
  onQuality,
  audioStreams,
  audioValue,
  onAudio,
  subtitleStreams,
  hasForcedSubtitle = false,
  hasFullSubtitle = false,
  subtitleValue,
  onSubtitle,
  wrong = null,
  timing = null,
  focusRow = null,
  covered = false,
  muted = false,
  onUnmute,
}) {
  const playRef = useRef(null);
  const qualityRef = useRef(null);
  const audioRef = useRef(null);
  const subtitlesRef = useRef(null);
  const ids = useId();

  useEffect(() => {
    if (!focusRow) return;
    const list = { quality: qualityRef, audio: audioRef, subtitles: subtitlesRef }[focusRow.column]
      .current;
    const target =
      list.querySelector(`${PRESSED}:not(:disabled)`) ??
      list.querySelector('[aria-pressed]:not(:disabled)') ??
      playRef.current;
    target.focus();
    // Focus given after a tap is not :focus-visible, so the button's own scroll does not run.
    showWhole(target);
  }, [focusRow]);

  const landOnSubtitle = useCallback(() => {
    const list = subtitlesRef.current;
    const target =
      list.querySelector(PRESSED) ?? list.querySelector('[aria-pressed]') ?? playRef.current;
    target.focus();
    showWhole(target);
  }, []);
  const landOnPlay = useCallback(() => playRef.current.focus(), []);
  useFocusWhenGone(muted, landOnPlay);
  useFocusWhenGone(wrong?.available, landOnSubtitle);
  useFocusWhenGone(timing?.available, landOnSubtitle);

  const note = qualityNote(qualities, stopped);
  const { options, empty } = subtitleChoices({
    streams: subtitleStreams,
    hasForced: hasForcedSubtitle,
    hasFull: hasFullSubtitle,
    timing,
    wrong,
  });
  const offersTiming = Boolean(timing?.available);
  const wrongProblem = wrong?.available ? wrong.problem : null;
  const timingProblem = offersTiming ? timing.problem : null;
  const noteId = `${ids}note`;
  const described =
    [
      offersTiming && `${ids}readout`,
      wrongProblem && `${ids}wrong`,
      timingProblem && `${ids}timing`,
    ]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <div className="desk">
      <div className="desk__top">
        <BackButton label="Details" onPress={onBack} />
        <div className="desk__title">
          <div className="player__heading">
            <span className="player__name">{title}</span>
            {year ? <span className="player__year">{year}</span> : null}
            <span className="desk__status" role="status">
              {status}
            </span>
          </div>
          <QualityLine parts={indicator.parts} limited={indicator.limited} />
        </div>
        {/* The bars' mute button is not here: a muted film still needs its way back. */}
        {muted ? (
          <Button className="desk__unmute" onClick={onUnmute}>
            Unmute
          </Button>
        ) : null}
        <span className="desk__clock" data-testid="player-clock">
          <span className="player__now">{formatResume(positionMs)}</span>{' '}
          <span className="player__length">of {formatResume(durationMs)}</span>
        </span>
      </div>

      <Scrubber
        positionMs={positionMs}
        durationMs={durationMs}
        bufferedMs={bufferedMs}
        onSeek={onSeek}
      />

      <div className="desk__lower">
        <div className="desk__transport">
          <Button
            variant="bare"
            className="desk__big"
            aria-label="Back 10 seconds"
            onClick={() => onSkip(-10)}
          >
            <SkipBackIcon size={28} />
          </Button>
          <Button
            variant="primary"
            className="desk__big"
            ref={playRef}
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
          >
            {playing ? <PauseIcon size={28} /> : <PlayIcon size={28} />}
          </Button>
          <Button
            variant="bare"
            className="desk__big"
            aria-label="Forward 10 seconds"
            onClick={() => onSkip(10)}
          >
            <SkipForwardIcon size={28} />
          </Button>
        </div>

        {/* Under a card: out of reach, while the buttons and the scrubber stay live. */}
        <div className="desk__choices" data-testid="desk-choices" inert={covered}>
          <Row
            label="Quality"
            current={quality}
            describedBy={note ? noteId : undefined}
            listRef={qualityRef}
          >
            {qualities.map((q) => {
              // Auto's one detail, the rung playing, is in its words; the others' is added to the name.
              const auto = q.id === 'auto';
              const label = auto
                ? `${qualityName(q.id)} (${qualityName(activeRung)})`
                : qualityName(q.id);
              const parts = auto ? [] : qualityDetail(q, { width, activeRung });
              return (
                <Pill
                  key={q.id}
                  label={label}
                  name={[label, ...parts].join(', ')}
                  aria-pressed={quality === q.id}
                  disabled={!q.available}
                  locked={stopped}
                  onPress={() => onQuality(q.id)}
                />
              );
            })}
          </Row>

          <Row label="Audio" current={audioValue} listRef={audioRef}>
            {audioStreams.map((s) => {
              const { name, detail } = audioLabel(s);
              return (
                <Pill
                  key={streamKey(s)}
                  label={name}
                  name={[name, detail].filter(Boolean).join(', ')}
                  aria-pressed={String(streamKey(s)) === String(audioValue)}
                  onPress={() => onAudio(streamKey(s))}
                />
              );
            })}
          </Row>

          <Row
            label="Subtitles"
            current={subtitleValue}
            describedBy={described}
            listRef={subtitlesRef}
          >
            {empty ? <span className="desk__empty">None for this film</span> : null}
            {options.map((o) => (
              <Pill
                key={String(o.value)}
                label={o.label}
                name={[o.label, o.note].filter(Boolean).join(', ')}
                aria-pressed={String(o.value) === String(subtitleValue)}
                onPress={() => onSubtitle(o.value)}
              />
            ))}
            {offersTiming ? (
              <div className="desk__timing" role="group" aria-label={subtitleTiming.group}>
                {timingActions(timing).map(({ label, spoken, blocked, onPress }) => (
                  <Pill
                    key={label}
                    className=" desk__pill--action"
                    label={label}
                    name={spoken}
                    locked={blocked}
                    onPress={onPress}
                  />
                ))}
              </div>
            ) : null}
            {wrong?.available ? (
              <Pill
                className=" desk__pill--action"
                label={wrong.busy ? subtitlesWrong.busy : subtitlesWrong.label}
                locked={wrong.busy}
                onPress={wrong.onWrong}
              />
            ) : null}
          </Row>

          {note || offersTiming || wrongProblem ? (
            <div className="desk__notes">
              {offersTiming ? (
                <span id={`${ids}readout`} className="desk__readout" role="status">
                  {readoutText(timing)}
                </span>
              ) : null}
              {wrongProblem ? (
                <span id={`${ids}wrong`} className="desk__problem" role="alert">
                  {wrongProblem}
                </span>
              ) : null}
              {timingProblem ? (
                <span id={`${ids}timing`} className="desk__problem" role="alert">
                  {timingProblem}
                </span>
              ) : null}
              {note ? <span id={noteId}>{note}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
