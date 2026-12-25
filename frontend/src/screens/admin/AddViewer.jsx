import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button.jsx';
import { endOfDay, peopleCopy as copy } from '../../state/viewers.js';

/**
 * The "Add a viewer" form. `onAdd(name, accessUntil)` resolves true when the viewer was made, which clears the form,
 * else the field the refusal is about (`name` or `until`), which gets the focus. `failure` is a refusal or a lost
 * answer, shown at its `field`. A date half typed is refused here: the input reads as empty, which would mean no end.
 * While `busy` a press does nothing.
 */
export default function AddViewer({ busy, adding, failure, onAdd, onEdit }) {
  const [name, setName] = useState('');
  const [until, setUntil] = useState('');
  const [half, setHalf] = useState(false);
  const nameRef = useRef(null);
  const untilRef = useRef(null);
  const nameId = useId();
  const untilId = useId();
  const hintId = useId();
  const errorId = useId();
  const onDate = failure?.field === 'until';
  const dateProblem = half ? copy.halfDate : onDate ? failure.message : null;
  const nameProblem = !half && !onDate && failure ? failure.message : null;

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    if (untilRef.current.validity.badInput) {
      setHalf(true);
      untilRef.current.focus();
      return;
    }
    setHalf(false);
    const result = await onAdd(name, endOfDay(until));
    if (result === true) {
      setName('');
      setUntil('');
    } else {
      (result === 'until' ? untilRef : nameRef).current?.focus();
    }
  };
  const error = (message) => (
    <p id={errorId} className="admin__todo-problem" role="alert">
      {message}
    </p>
  );

  return (
    <form className="admin__card people__add" onSubmit={submit} noValidate>
      <h2 className="admin__title">{copy.addTitle}</h2>
      <div className="people__field">
        <label htmlFor={nameId}>{copy.name}</label>
        <input
          id={nameId}
          ref={nameRef}
          className="signin__input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={name}
          aria-invalid={nameProblem ? 'true' : undefined}
          aria-describedby={nameProblem ? errorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
            onEdit();
          }}
        />
        {nameProblem ? error(nameProblem) : null}
      </div>
      <div className="people__field">
        <label htmlFor={untilId}>{copy.until}</label>
        <input
          id={untilId}
          ref={untilRef}
          className="signin__input"
          type="date"
          max="9999-12-31"
          value={until}
          aria-invalid={dateProblem ? 'true' : undefined}
          aria-describedby={dateProblem ? `${hintId} ${errorId}` : hintId}
          onChange={(event) => {
            setHalf(false);
            setUntil(event.target.value);
            onEdit();
          }}
        />
        <p id={hintId} className="admin__set-hint">
          {copy.untilHint}
        </p>
        {dateProblem ? error(dateProblem) : null}
      </div>
      <Button
        id="admin-viewer-add"
        variant="primary"
        type="submit"
        aria-disabled={busy || undefined}
      >
        {adding ? copy.adding : copy.add}
      </Button>
    </form>
  );
}
