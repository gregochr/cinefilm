import { useEffect, useRef } from 'react';
import { Button } from '../../components/Button.jsx';
import { useSignIns } from '../../state/useSignIns.js';
import { describeDevice } from '../../state/userAgent.js';
import { momentText, peopleCopy, signInCopy as copy } from '../../state/viewers.js';
import AdminTodoNotice from './AdminTodoNotice.jsx';
import { useSignInRecovery } from './useSignInRecovery.js';
import Meta from '../../components/Meta.jsx';

/**
 * One log of sign-ins: a viewer's (`id`) or, with no `id`, the tries that are no viewer's; `name` says whose for a
 * screen reader. The address and user agent come from strangers: they are drawn as plain text, each in its own `bdi`
 * so that neither can reorder what is around it. `onGone` runs when the viewer turns out to have been removed.
 * `onNewest` is told, once the log has been read, the newest shown entry's `at` as sent, or null when it is empty.
 */
export default function SignInList({ id, name, onGone, onNewest }) {
  const signedIn = useSignInRecovery();
  const { rows, busy, error, note, hasMore, more, refresh } = useSignIns(id, signedIn);
  const gone = error?.status === 404;
  // Told once, whatever the page passes on later renders.
  const tell = useRef(onGone);
  useEffect(() => {
    if (gone) tell.current?.();
  }, [gone]);
  // Nothing is said while the log is unread: that is not an empty one.
  const newest = rows === null ? undefined : (rows[0]?.at ?? null);
  useEffect(() => {
    if (newest !== undefined) onNewest?.(newest);
  }, [newest, onNewest]);
  // The last "Show more" takes its button with it: the focus it had goes to "Show the newest".
  const pressed = useRef(false);
  const newestRef = useRef(null);
  useEffect(() => {
    if (busy || !pressed.current) return;
    pressed.current = false;
    if (!hasMore && document.activeElement === document.body) newestRef.current?.focus();
  }, [busy, hasMore]);
  const showMore = () => {
    pressed.current = true;
    more();
  };

  if (gone) {
    return (
      <p className="admin__problem" role="alert">
        {peopleCopy.gone}
      </p>
    );
  }
  if (rows === null) {
    return (
      <AdminTodoNotice
        label={`${copy.listName}: ${name}`}
        error={error ? copy.loadError : null}
        onRetry={refresh}
      />
    );
  }
  return (
    <div className="people__log">
      <p className="admin__set-hint">{copy.kept}</p>
      {note ? (
        <p className="admin__notice" role="status">
          {copy[note]}
        </p>
      ) : null}
      {rows.length === 0 ? <p className="admin__text">{copy.empty}</p> : null}
      <ul className="people__events" aria-label={`${copy.open}: ${name}`}>
        {rows.map((row, index) => (
          // Rows carry no id, are only added at the end or replaced whole, and hold no state.
          <li key={index} className="people__event">
            <Meta
              as="p"
              className="people__event-head"
              parts={[copy.outcomes[row.outcome] ?? row.outcome, momentText(row.at)]}
            />
            <Meta
              as="p"
              className="admin__row-line"
              parts={[
                describeDevice(row.userAgent),
                <bdi key="address">{row.address ?? copy.noAddress}</bdi>,
              ]}
            />
            {row.userAgent ? (
              <p className="admin__row-line people__agent">
                <bdi>{row.userAgent.slice(0, 300)}</bdi>
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? (
        <p className="admin__problem" role="alert">
          {copy.loadError}
        </p>
      ) : null}
      <div className="admin__actions admin__actions--wrap">
        {hasMore ? (
          <Button
            aria-label={`${busy ? copy.loading : copy.more}: ${name}`}
            aria-disabled={busy || undefined}
            onClick={busy ? undefined : showMore}
          >
            {busy ? copy.loading : copy.more}
          </Button>
        ) : null}
        <Button
          ref={newestRef}
          aria-label={`${copy.refresh}: ${name}`}
          aria-disabled={busy || undefined}
          onClick={busy ? undefined : refresh}
        >
          {copy.refresh}
        </Button>
      </div>
    </div>
  );
}
