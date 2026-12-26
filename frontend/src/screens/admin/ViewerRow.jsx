import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button.jsx';
import {
  activityCopy,
  dateValue,
  endOfDay,
  peopleCopy as copy,
  signInCopy,
  viewerLine,
} from '../../state/viewers.js';
import ActivityList from './ActivityList.jsx';
import RowConfirm from './RowConfirm.jsx';
import SignInList from './SignInList.jsx';
import Meta from '../../components/Meta.jsx';

/** The id of a row's button, for the page to put focus back on it. */
export const viewerButtonId = (kind, id) => `admin-viewer-${kind}-${id}`;

/** "Access ends…" and the date it opens. Focus goes to the date on opening and back to the button on closing. */
function AccessEditor({ person, open, busy, problem, onOpen, onClose, onSave }) {
  const [value, setValue] = useState('');
  const [half, setHalf] = useState(false);
  const inputRef = useRef(null);
  const openRef = useRef(null);
  const inputId = useId();
  const hintId = useId();
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) inputRef.current.focus();
    else if (!open && wasOpen.current && document.activeElement === document.body) {
      openRef.current.focus();
    }
    wasOpen.current = open;
  }, [open]);

  if (!open) {
    return (
      <Button
        ref={openRef}
        aria-label={`${copy.untilOpen} ${person.name}`}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return;
          setValue(dateValue(person.accessUntil));
          setHalf(false);
          onOpen();
        }}
      >
        {copy.untilOpen}
      </Button>
    );
  }
  const save = (until) => {
    if (!busy) onSave(until);
  };
  return (
    // Escape is a shortcut for "Cancel", pressed inside the form, which is itself no control.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <form
      className="people__until"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // A date half typed reads as empty.
        if (inputRef.current.validity.badInput) {
          setHalf(true);
          inputRef.current.focus();
        } else if (value) save(endOfDay(value));
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) onClose();
      }}
    >
      <label htmlFor={inputId}>{copy.untilLabel}</label>
      <input
        id={inputId}
        ref={inputRef}
        className="signin__input"
        type="date"
        max="9999-12-31"
        aria-describedby={hintId}
        aria-invalid={half ? 'true' : undefined}
        value={value}
        onChange={(event) => {
          setHalf(false);
          setValue(event.target.value);
        }}
      />
      <p id={hintId} className="admin__set-hint">
        {copy.untilHint}
      </p>
      {half || problem ? (
        <p className="admin__problem" role="alert">
          {half ? copy.halfDate : problem}
        </p>
      ) : null}
      <div className="admin__actions admin__actions--wrap">
        <Button type="submit" aria-disabled={busy || !value || undefined}>
          {busy ? copy.saving : copy.untilSave}
        </Button>
        {person.accessUntil ? (
          <Button aria-disabled={busy || undefined} onClick={() => save(null)}>
            {copy.untilClear}
          </Button>
        ) : null}
        <Button aria-disabled={busy || undefined} onClick={busy ? undefined : onClose}>
          {copy.cancel}
        </Button>
      </div>
    </form>
  );
}

/**
 * One viewer and what can be done to them. The page owns which panel is open (`open`: `password`, `until`, `remove` or
 * null), the write in flight (`busy`, any viewer's; `action`, this viewer's) and a failure of this viewer's.
 */
export default function ViewerRow({
  person,
  now,
  open,
  busy,
  action,
  failure,
  onOpen,
  onClose,
  onPassword,
  onToggle,
  onUntil,
  onRemove,
  onGone,
}) {
  // Reading is no write: the list opens and closes whatever else is running.
  const [log, setLog] = useState(false);
  const logId = useId();
  const [activity, setActivity] = useState(false);
  const activityId = useId();
  const problemFor = (kind) => (failure?.action === kind ? failure.message : null);
  const toggling = action === 'disable' || action === 'enable';
  let toggleText = person.disabled ? copy.enable : copy.disable;
  if (toggling) toggleText = person.disabled ? copy.enabling : copy.disabling;
  const confirm = (kind, label, words, onConfirm) => (
    <RowConfirm
      opener={{
        id: viewerButtonId(kind, person.id),
        className: 'people__opener',
        label,
        name: `${label} ${person.name}`,
      }}
      confirmClassName="people__confirm"
      words={words}
      open={open === kind}
      busy={busy}
      problem={problemFor(kind)}
      onOpen={() => onOpen(kind)}
      onKeep={onClose}
      onConfirm={onConfirm}
    />
  );
  return (
    <li className="admin__row">
      <div className="admin__row-text">
        <h3 className="admin__row-title">{person.name}</h3>
        <Meta as="p" className="admin__row-line" parts={viewerLine(person, now)} />
        {person.disabled ? <p className="admin__row-line">{copy.disabledNote}</p> : null}
      </div>
      <div className="admin__row-actions people__actions">
        {confirm('password', copy.passwordOpen, copy.passwordWords(person.name), onPassword)}
        <Button
          aria-label={`${toggleText} ${person.name}`}
          aria-disabled={busy || undefined}
          onClick={busy ? undefined : onToggle}
        >
          {toggleText}
        </Button>
        <AccessEditor
          person={person}
          open={open === 'until'}
          busy={busy}
          problem={problemFor('until')}
          onOpen={() => onOpen('until')}
          onClose={onClose}
          onSave={onUntil}
        />
        {confirm('remove', copy.removeOpen, copy.removeWords(person.name), onRemove)}
        <Button
          aria-label={`${log ? signInCopy.close : signInCopy.open} ${person.name}`}
          aria-expanded={log}
          aria-controls={log ? logId : undefined}
          onClick={() => setLog((shown) => !shown)}
        >
          {log ? signInCopy.close : signInCopy.open}
        </Button>
        <Button
          aria-label={`${activity ? activityCopy.close : activityCopy.open} ${person.name}`}
          aria-expanded={activity}
          aria-controls={activity ? activityId : undefined}
          onClick={() => setActivity((shown) => !shown)}
        >
          {activity ? activityCopy.close : activityCopy.open}
        </Button>
      </div>
      {log ? (
        <div id={logId}>
          <SignInList id={person.id} name={person.name} onGone={onGone} />
        </div>
      ) : null}
      {activity ? (
        <div id={activityId}>
          <ActivityList id={person.id} name={person.name} onGone={onGone} />
        </div>
      ) : null}
      {problemFor('disable') || problemFor('enable') ? (
        <p className="admin__problem" role="alert">
          {failure.message}
        </p>
      ) : null}
    </li>
  );
}
