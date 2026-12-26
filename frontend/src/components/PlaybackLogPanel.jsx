import { useEffect, useRef, useState } from 'react';
import { useAdminContext } from '../state/adminContext.js';
import { playbackLog as copy } from '../state/adminCopy.js';
import { groupViewings } from '../state/playbackViewings.js';
import { usePlaybackDelete } from '../state/usePlaybackDelete.js';
import { usePlaybackLog } from '../state/usePlaybackLog.js';
import Meta from './Meta.jsx';
import PlaybackLogRow from './PlaybackLogRow.jsx';
import { SkeletonBlock } from './Skeleton.jsx';
import AdminErrorBanner from './AdminErrorBanner.jsx';

/* eslint-disable jsx-a11y/no-redundant-roles -- written out on purpose, see below */
/**
 * The roles are written out although they are the elements' own: when the rows stack, CSS makes the table's parts
 * blocks, and older Safari then drops their meaning.
 */
function Table({ viewings, open, onToggle, remove }) {
  return (
    <table className="plog__table" role="table" aria-label={copy.tableLabel}>
      <thead role="rowgroup">
        <tr role="row">
          {copy.columns.map((name) => (
            <th key={name} role="columnheader" scope="col">
              {name}
            </th>
          ))}
          <th role="columnheader" scope="col">
            <span className="plog__sr">{copy.actionsColumn}</span>
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {viewings.map((viewing) => (
          <PlaybackLogRow
            key={viewing.id}
            viewing={viewing}
            open={open.has(viewing.id)}
            onToggle={() => onToggle(viewing.id)}
            remove={remove}
          />
        ))}
      </tbody>
    </table>
  );
}

/* eslint-enable jsx-a11y/no-redundant-roles */

/**
 * Admin Playback: every viewing newest first (the playbacks the server says belong together are one row, "2 parts"),
 * 50 playbacks to a page, filtered by the server (All, Films only, With problems). Details open under a row, with each
 * part's own "Delete…"; which rows are open, and which part's confirmation, is this card's own state. One delete runs
 * at a time; the part goes from the list when the server says 204 or 404.
 */
export default function PlaybackLogPanel() {
  const log = usePlaybackLog();
  const { showToast } = useAdminContext();
  const writer = usePlaybackDelete();
  const [open, setOpen] = useState(() => new Set());
  // The one part whose "Delete…" confirmation is open, by its playbackId.
  const [confirming, setConfirming] = useState(null);
  const heading = useRef(null);
  const refocus = useRef(false);
  const toggle = (id) => {
    // Hiding a row keeps its open confirmation and any refusal (a delete may be in flight): both show when it is opened again.
    setOpen((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const viewings = log.rows === null ? [] : groupViewings(log.rows);

  // A deleted part's buttons are gone: if focus fell to the page, it goes to the card's title.
  useEffect(() => {
    if (refocus.current && document.activeElement === document.body) heading.current?.focus();
    refocus.current = false;
  }, [log.rows]);

  const confirmDelete = async (playbackId) => {
    const outcome = await writer.run(playbackId);
    if (outcome.ignored) return;
    const gone = outcome.ok || outcome.failure.kind === 'gone';
    if (gone) {
      refocus.current = true;
      setConfirming((current) => (current === playbackId ? null : current));
      log.remove(playbackId);
      showToast(outcome.ok ? copy.del.toast : copy.del.goneToast);
    }
  };
  const remove = {
    openId: confirming,
    // One write at a time on the card: a delete, or a page being added (its answer would overwrite the delete's count).
    busy: writer.busy || log.loadingMore,
    deleting: writer.busy,
    problemFor: (id) => {
      const failure = writer.failure;
      if (failure?.id !== id) return null;
      return failure.kind === 'stillPlaying'
        ? copy.del.stillPlaying
        : failure.kind === 'failed'
          ? copy.del.failed
          : null;
    },
    // A press while a delete is in flight opens nothing: the request is the page's one write.
    onOpen: (id) => {
      if (writer.busy || log.loadingMore) return;
      writer.clearFailure();
      setConfirming(id);
    },
    onKeep: () => {
      writer.clearFailure();
      setConfirming(null);
    },
    onConfirm: confirmDelete,
  };
  let body;
  if (log.loading) {
    body = (
      <div
        className="admin__group-body admin__group-body--stretch"
        role="status"
        aria-label={copy.loadingLabel}
      >
        <SkeletonBlock style={{ height: 160 }} />
      </div>
    );
  } else if (log.error) {
    body = (
      <div className="admin__group-body admin__group-body--stretch">
        <AdminErrorBanner onRetry={log.reload}>{copy.loadError}</AdminErrorBanner>
      </div>
    );
  } else if (log.rows.length === 0 && !log.hasMore) {
    body = <p className="admin__text admin__group-body">{copy.empty[log.filter]}</p>;
  } else {
    // With no rows but more pages (a page whose stored reports were all unreadable), the footer still offers them.
    body = (
      <>
        {log.rows.length > 0 ? (
          <div className="plog__wrap">
            <Table viewings={viewings} open={open} onToggle={toggle} remove={remove} />
          </div>
        ) : null}
        <div className="admin__group-foot">
          <span className="admin__foot-count">{copy.showing(log.rows.length, log.total)}</span>
          {log.moreError ? (
            <span className="admin__problem" role="alert">
              {copy.moreError}
            </span>
          ) : null}
          {log.hasMore ? (
            <button
              type="button"
              className="admin__group-more"
              aria-disabled={log.loadingMore || writer.busy || undefined}
              onClick={() => {
                if (!writer.busy) log.more();
              }}
            >
              {copy.showMore}
            </button>
          ) : null}
        </div>
      </>
    );
  }
  return (
    <section className="admin__group plog" aria-labelledby="admin-playback-log-title">
      <div className="admin__group-head plog__head">
        <h2
          id="admin-playback-log-title"
          ref={heading}
          tabIndex={-1}
          className="admin__group-title"
        >
          {copy.title}
        </h2>
        <Meta as="span" className="admin__text" parts={copy.why} />
        <div className="segmented plog__filters" role="group" aria-label={copy.filtersLabel}>
          {copy.filters.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className="segmented__btn"
              aria-pressed={log.filter === key}
              onClick={() => {
                setOpen(new Set());
                if (!writer.busy) {
                  setConfirming(null);
                  writer.clearFailure();
                }
                log.setFilter(key);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {body}
    </section>
  );
}
