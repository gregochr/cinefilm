import { useCallback, useEffect, useId, useRef } from 'react';
import { qualityNote, readoutText, subtitleChoices, timingActions } from '../player/choices.js';
import { audioLabel, qualityDetail, qualityName, streamKey } from '../player/tracks.js';
import { subtitleTiming, subtitlesWrong } from '../state/subtitleFixCopy.js';
import { CheckIcon } from './icons.jsx';
import Meta from './Meta.jsx';
import { useFocusWhenGone } from './useFocusWhenGone.js';

/**
 * Moves focus between enabled menu items with the arrow keys. The position comes from every item, so the focused one
 * counts even when it is disabled for now (`aria-disabled`, e.g. while saving): the arrows go on from where it is.
 */
function onMenuKeyDown(event) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const all = [
    ...event.currentTarget.querySelectorAll('[role="menuitemradio"], [role="menuitem"]'),
  ];
  const usable = (item) => !item.disabled && item.getAttribute('aria-disabled') !== 'true';
  if (!all.some(usable)) return;
  event.preventDefault();
  const step = event.key === 'ArrowDown' ? 1 : -1;
  const at = all.indexOf(document.activeElement);
  // From outside the items, ArrowDown starts at the first and ArrowUp at the last.
  let index = at === -1 ? (step === 1 ? -1 : all.length) : at;
  do {
    index = (index + step + all.length) % all.length;
  } while (!usable(all[index]));
  all[index].focus();
}

const CHECKED = '[role="menuitemradio"][aria-checked="true"]:not(:disabled)';
const ENABLED = '[role="menuitemradio"]:not(:disabled)';

/**
 * The one panel: quality, audio and subtitles side by side (stacked on a narrow screen). `open` is the request that
 * opened it, `{ column }`: each new request, the Q or A key included, moves focus to the checked row of that column
 * (the first enabled one when none is checked, then anything in the panel, when the column is empty).
 */
export function PlayerPanel({ open, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const root = ref.current;
    const column = root.querySelector(`[data-column="${open.column}"]`);
    // Long lists scroll: bring each column's current row into view first, so that focusing has the last word.
    root.querySelectorAll(CHECKED).forEach((row) => row.scrollIntoView?.({ block: 'nearest' }));
    const target =
      column?.querySelector(CHECKED) ||
      column?.querySelector(ENABLED) ||
      root.querySelector(CHECKED) ||
      root.querySelector(ENABLED);
    target?.focus();
  }, [open]);
  return (
    <div className="menu" role="group" aria-label="Quality, audio and subtitles" ref={ref}>
      {children}
    </div>
  );
}

function Item({ checked, disabled, locked = false, onSelect, children, detail }) {
  // `children` is the row's name; `detail` is one string, or separate parts.
  const parts = [].concat(detail ?? []);
  return (
    <button
      type="button"
      role="menuitemradio"
      // From its content the name and detail would run together: as one name they need commas.
      aria-label={[children, ...parts].filter(Boolean).join(', ')}
      aria-checked={checked}
      disabled={disabled}
      aria-disabled={locked || undefined}
      className={`menu__item${checked ? ' menu__item--on' : ''}`}
      onClick={() => {
        if (!locked) onSelect();
      }}
    >
      <span className="menu__tick" aria-hidden="true">
        {checked ? <CheckIcon size={14} /> : null}
      </span>
      <span className="menu__name">{children}</span>
      {detail?.length ? <Meta as="span" className="menu__detail" parts={parts} /> : null}
    </button>
  );
}

/**
 * The quality choices. `stopped` (Admin stopped the playback): a new quality would start a session behind the card, so the
 * items are `aria-disabled` (still focusable, pressing does nothing) and the footer says why.
 */
export function QualityMenu({ qualities, value, width, activeRung, stopped = false, onSelect }) {
  const footerId = useId();
  const note = qualityNote(qualities, stopped);
  return (
    <div className="menu__col" data-column="quality">
      <div className="menu__heading" aria-hidden="true">
        Quality
      </div>
      <div
        className="menu__list"
        role="menu"
        tabIndex={-1}
        aria-label="Quality"
        aria-describedby={note ? footerId : undefined}
        onKeyDown={onMenuKeyDown}
      >
        {qualities.map((q) => (
          <Item
            key={q.id}
            checked={value === q.id}
            disabled={!q.available}
            locked={stopped}
            onSelect={() => onSelect(q.id)}
            detail={qualityDetail(q, { width, activeRung })}
          >
            {qualityName(q.id)}
          </Item>
        ))}
      </div>
      {note ? (
        <div className="menu__footer" id={footerId}>
          {note}
        </div>
      ) : null}
    </div>
  );
}

/**
 * "Subtitles are wrong": offered only while a downloaded subtitle shows (`wrong.available`). It never
 * leaves the menu: the player decides what happens once the download is gone. `aria-disabled`, not `disabled`, while
 * the request runs, so the button keeps focus.
 */
function WrongSubtitles({ busy, onWrong }) {
  return (
    <button
      type="button"
      role="menuitem"
      className="menu__item menu__item--action"
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onWrong();
      }}
    >
      <span className="menu__tick" aria-hidden="true" />
      <span className="menu__name">{busy ? subtitlesWrong.busy : subtitlesWrong.label}</span>
    </button>
  );
}

/**
 * "Earlier", "Later" and "Reset timing" for the subtitle file that shows (`timing.available`). Three plain actions,
 * not choices (`menuitem`), under the choices, never a primary button. `aria-disabled`, not `disabled`, while a change
 * is saved or when there is nothing to reset or the offset is at the 10-minute limit that way, so the pressed button
 * keeps focus. The readout and any problem are not part of the menu (a menu holds only items): `SubtitleNotes` shows
 * them under it.
 */
function TimingControls({ timing }) {
  const saving = timing.busy || timing.loading;
  return (
    <div
      className={`menu__timing${saving ? ' menu__timing--busy' : ''}`}
      role="group"
      aria-label={subtitleTiming.group}
    >
      {timingActions(timing).map(({ label, spoken, detail, onPress, blocked }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          className="menu__item menu__item--quiet"
          aria-label={spoken}
          aria-disabled={blocked || undefined}
          onClick={() => {
            if (!blocked) onPress();
          }}
        >
          <span className="menu__tick" aria-hidden="true" />
          <span className="menu__name">{label}</span>
          {detail ? <span className="menu__detail">{detail}</span> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * What the Subtitles menu says about itself, kept outside the `role="menu"` so the menu holds only items: the timing
 * readout (a status region that stays mounted while timing is offered, so the first offset is announced) and the
 * problems of "Subtitles are wrong" and of a timing change (alerts).
 */
function SubtitleNotes({ id, wrong, timing }) {
  return (
    <div className="menu__notes" id={id}>
      {timing?.available ? (
        <div className="menu__readout" role="status">
          {readoutText(timing)}
        </div>
      ) : null}
      {wrong?.available && wrong.problem ? (
        <p className="menu__problem" role="alert">
          {wrong.problem}
        </p>
      ) : null}
      {timing?.available && timing.problem ? (
        <p className="menu__problem" role="alert">
          {timing.problem}
        </p>
      ) : null}
    </div>
  );
}

export function AudioSubtitlesPanel({
  audioStreams,
  audioValue,
  subtitleStreams,
  hasForcedSubtitle = false,
  hasFullSubtitle = false,
  subtitleValue,
  onAudio,
  onSubtitle,
  wrong = null,
  timing = null,
}) {
  const subtitlesRef = useRef(null);
  const notesId = useId();
  // Land on the checked subtitle if "Subtitles are wrong" left while it held focus.
  const landOnSubtitle = useCallback(() => {
    const root = subtitlesRef.current;
    (
      root?.querySelector('[role="menuitemradio"][aria-checked="true"]') ??
      root?.querySelector('[role="menuitemradio"]') ??
      root
    )?.focus();
  }, []);
  useFocusWhenGone(wrong?.available, landOnSubtitle);
  const { options, empty: noSubtitles } = subtitleChoices({
    streams: subtitleStreams,
    hasForced: hasForcedSubtitle,
    hasFull: hasFullSubtitle,
    timing,
    wrong,
  });
  // The readout and the problem lines sit under the menu; the menu is described by them so they are read with it.
  const hasNotes = Boolean(timing?.available || (wrong?.available && wrong.problem));
  return (
    <>
      <div className="menu__col" data-column="audio">
        <div className="menu__heading" aria-hidden="true">
          Audio
        </div>
        <div
          className="menu__list"
          role="menu"
          tabIndex={-1}
          aria-label="Audio"
          onKeyDown={onMenuKeyDown}
        >
          {audioStreams.map((s) => {
            const { name, detail } = audioLabel(s);
            return (
              <Item
                key={streamKey(s)}
                checked={String(streamKey(s)) === String(audioValue)}
                onSelect={() => onAudio(streamKey(s))}
                detail={detail}
              >
                {name}
              </Item>
            );
          })}
        </div>
      </div>
      <div className="menu__col" data-column="subtitles">
        <div className="menu__heading" aria-hidden={noSubtitles ? undefined : 'true'}>
          Subtitles
        </div>
        {noSubtitles ? (
          <div className="menu__empty">None for this film</div>
        ) : (
          <div
            className="menu__list"
            role="menu"
            tabIndex={-1}
            aria-label="Subtitles"
            aria-describedby={hasNotes ? notesId : undefined}
            ref={subtitlesRef}
            onKeyDown={onMenuKeyDown}
          >
            {options.map((o) => (
              <Item
                key={String(o.value)}
                checked={String(o.value) === String(subtitleValue)}
                onSelect={() => onSubtitle(o.value)}
                detail={o.note}
              >
                {o.label}
              </Item>
            ))}
            {wrong?.available ? <WrongSubtitles busy={wrong.busy} onWrong={wrong.onWrong} /> : null}
            {timing?.available ? <TimingControls timing={timing} /> : null}
          </div>
        )}
        {hasNotes ? <SubtitleNotes id={notesId} wrong={wrong} timing={timing} /> : null}
      </div>
    </>
  );
}
