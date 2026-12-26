import { useEffect, useRef, useState } from 'react';
import AdminErrorBanner from '../../components/AdminErrorBanner.jsx';
import Meta from '../../components/Meta.jsx';
import { SkeletonBlock } from '../../components/Skeleton.jsx';
import { journeyList as copy } from '../../state/journeysCopy.js';
import { journeyLines } from '../../state/journeysFormat.js';
import JourneyDelete from './JourneyDelete.jsx';
import JourneyTrain from './JourneyTrain.jsx';
import JourneyTrainRemove from './JourneyTrainRemove.jsx';

/** One stored journey: when it was logged, then its unit, class, rounds and viewings, its train, its file and laptop. */
function JourneyRow({ journey, all, deleting, training, removing }) {
  const { title, second, third, fourth } = journeyLines(journey, all);
  const { openId, busy, failure } = deleting;
  return (
    <li className="admin__row journey-row">
      <div className="admin__row-text">
        <p className="admin__row-title">{title}</p>
        <Meta as="p" className="admin__row-line admin__figures" parts={second} />
        <p className="admin__row-line">{third}</p>
        {fourth ? <Meta as="p" className="admin__row-line admin__figures" parts={fourth} /> : null}
      </div>
      {/* Before "Remove train…" and "Delete…": when one opens its confirmation, focus goes to "Keep" after this panel has closed. */}
      <JourneyTrain
        journey={journey}
        open={training.openId === journey.id}
        busy={training.busy}
        problem={training.failure?.id === journey.id ? training.failure.text : null}
        onOpen={() => training.onOpen(journey.id)}
        onClose={training.onClose}
        onGive={(request) => training.onGive(journey.id, request, journey.train !== null)}
        onEdit={training.onEdit}
      />
      {journey.train ? (
        <JourneyTrainRemove
          journey={journey}
          open={removing.openId === journey.id}
          busy={removing.busy}
          problem={removing.failure?.id === journey.id ? removing.failure.text : null}
          onOpen={() => removing.onOpen(journey.id)}
          onKeep={removing.onKeep}
          onConfirm={() => removing.onConfirm(journey.id)}
        />
      ) : null}
      <JourneyDelete
        journey={journey}
        open={openId === journey.id}
        busy={busy}
        problem={failure?.id === journey.id ? failure.text : null}
        onOpen={() => deleting.onOpen(journey.id)}
        onKeep={deleting.onKeep}
        onConfirm={() => deleting.onConfirm(journey.id)}
      />
    </li>
  );
}

/**
 * The stored journeys, in the server's order. `journeys` is null before the first answer (the skeleton). A read again
 * under way keeps the rows on show; one that failed shows the failure, with its retry, in place of them. `deleting` is
 * the page's delete: `{ openId, busy, failure, onOpen(id), onKeep(), onConfirm(id) }`, where `openId` is the journey
 * whose confirmation is open and `failure` the last refusal with the `id` of its journey. `training` is the page's train
 * file write: `{ openId, busy, failure, onOpen(id), onClose(), onGive(id, request, replaced), onEdit() }`, with the same
 * meanings for the journey whose panel is open. `removing` is the page's train removal, shaped as `deleting`, for the rows
 * that have a train.
 */
export default function JourneyList({
  journeys,
  loading,
  error,
  onRetry,
  deleting,
  training,
  removing,
}) {
  // A press of "Check again" is `pressed` until its read is seen under way (`running`). While it runs the banner stays,
  // busy, so the button keeps focus and the rows from before the failure are not shown as if current.
  const [phase, setPhase] = useState('idle');
  const [failures, setFailures] = useState(0);
  const heading = useRef(null);
  if (phase === 'pressed' && loading) setPhase('running');
  const retrying = phase === 'running' && loading;

  // A read again has failed and the banner has taken the place of rows that were on show: the focused control (a row's
  // button, a panel's input) went with them, so focus that fell to the page goes to the heading, "Check again" being the
  // next stop. A first read that fails had nothing on show, and focus the owner has put somewhere real stays.
  const rowsShown = useRef(false);
  useEffect(() => {
    if (error && rowsShown.current && document.activeElement === document.body) {
      heading.current.focus();
    }
    rowsShown.current = !error && !retrying && journeys !== null;
  }, [error, retrying, journeys]);

  // The retry has ended: a failure keeps the banner (announced again), an answer takes focus to the heading.
  useEffect(() => {
    if (phase !== 'running' || loading) return;
    setPhase('idle');
    if (error) setFailures((n) => n + 1);
    // Only when focus fell to the page (the banner went with it): focus the owner has put somewhere real stays.
    else if (document.activeElement === document.body) heading.current.focus();
  }, [phase, loading, error]);

  const retry = () => {
    setPhase('pressed');
    onRetry();
  };

  let body;
  if (error || retrying) {
    body = (
      <div className="admin__group-body admin__group-body--stretch">
        <AdminErrorBanner
          onRetry={retry}
          busy={retrying}
          announceKey={failures}
          retryLabel={copy.checkAgain}
        >
          {copy.loadError}
        </AdminErrorBanner>
      </div>
    );
  } else if (journeys === null) {
    body = (
      <div
        className="admin__group-body admin__group-body--stretch"
        role="status"
        aria-label={copy.loadingLabel}
      >
        <SkeletonBlock style={{ height: 60 }} />
      </div>
    );
  } else if (journeys.length === 0) {
    body = <p className="admin__text admin__group-body">{copy.empty}</p>;
  } else {
    body = (
      <ul className="admin__row-list" aria-label={copy.label}>
        {journeys.map((journey) => (
          <JourneyRow
            key={journey.id}
            journey={journey}
            all={journeys}
            deleting={deleting}
            training={training}
            removing={removing}
          />
        ))}
      </ul>
    );
  }
  return (
    <section className="admin__group" aria-labelledby="admin-journey-list-title">
      <div className="admin__group-head">
        <h2
          ref={heading}
          tabIndex={-1}
          id="admin-journey-list-title"
          className="admin__group-title"
        >
          {copy.title}
        </h2>
      </div>
      {body}
    </section>
  );
}
