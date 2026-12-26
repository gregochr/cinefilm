import { useAdminContext } from '../state/adminContext.js';
import { playbackLog as copy } from '../state/adminCopy.js';
import { copyRawReport, logRow, reportDetails } from '../state/playbackLog.js';
import { Button } from './Button.jsx';
import Meta from './Meta.jsx';
import PlaybackPartDelete from './PlaybackPartDelete.jsx';

/** The columns' count: the seven of the table and the Details button's. */
export const LOG_COLUMNS = copy.columns.length + 1;

/** One part's Details: the four lines, "Copy raw report" and "Delete…". */
function PartDetails({ part, title, onCopy, remove }) {
  const cells = logRow(part);
  return (
    <section className="plog__part" aria-label={title?.group}>
      {title ? <Meta as="p" className="plog__part-title admin__text" parts={title.text} /> : null}
      <dl className="plog__kv">
        {reportDetails(part).map(({ key, label: term, value }) => (
          <div key={key} className="plog__kv-row">
            <dt>{term}</dt>
            <dd>
              <Meta parts={value} />
            </dd>
          </div>
        ))}
      </dl>
      <div className="plog__part-actions">
        <Button onClick={() => onCopy(part)}>{copy.copyReport}</Button>
        <PlaybackPartDelete
          playbackId={part.playbackId}
          film={cells.film}
          started={cells.started}
          open={remove.openId === part.playbackId}
          busy={remove.busy}
          deleting={remove.deleting}
          problem={remove.problemFor(part.playbackId)}
          onOpen={() => remove.onOpen(part.playbackId)}
          onKeep={remove.onKeep}
          onConfirm={() => remove.onConfirm(part.playbackId)}
        />
      </div>
    </section>
  );
}

/* eslint-disable jsx-a11y/no-interactive-element-to-noninteractive-role -- the rule takes a td for a grid's cell;
   these are a plain table's, their roles written out for the stacked layout (see PlaybackLogPanel). */
/**
 * One viewing of the log: its table row (the newest part's film, time and state, with "2 parts" under the film when
 * it has more than one) and, when `open`, a second row of Details in words (never the report's JSON) for each part,
 * oldest first, each with "Copy raw report" and "Delete…". On the phone the rows are stacked cards (CSS only; the
 * cells carry `data-label`). `remove` is the panel's delete state: `{ openId, busy, problemFor(id), onOpen(id),
 * onKeep(), onConfirm(id) }`.
 */
export default function PlaybackLogRow({ viewing, open, onToggle, remove }) {
  const { showToast } = useAdminContext();
  const { parts, newest } = viewing;
  const cells = logRow(newest);
  const detailsId = `plog-details-${viewing.id}`;
  const label = open ? copy.hideDetails : copy.details;
  const copyReport = async (part) =>
    showToast((await copyRawReport(part)) ? copy.copied : copy.copyFailed);
  return (
    <>
      <tr className="plog__row" role="row">
        <td role="cell" className="plog__started admin__figures" data-label={copy.columns[0]}>
          {cells.started}
        </td>
        <td role="cell" className="plog__film">
          {cells.film}
          {cells.browsing ? <span className="admin__tag plog__tag">{copy.browsing}</span> : null}
          {parts.length > 1 ? (
            <span className="plog__parts admin__text">{copy.parts(parts.length)}</span>
          ) : null}
        </td>
        <td role="cell" className="admin__figures" data-label={copy.columns[2]}>
          {cells.watched}
        </td>
        <td role="cell" data-label={copy.columns[3]}>
          <Meta as="span" parts={cells.where} />
        </td>
        <td role="cell" className="admin__figures" data-label={copy.columns[4]}>
          {cells.start}
        </td>
        <td
          role="cell"
          className={`admin__figures${cells.stalled ? ' plog__stalls--err' : ''}`}
          data-label={copy.columns[5]}
        >
          {cells.stalls}
        </td>
        <td role="cell" className="admin__figures" data-label={copy.columns[6]}>
          {cells.quality}
        </td>
        <td role="cell" className="plog__action">
          <Button
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={copy.buttonName(label, cells.film, cells.started)}
            onClick={onToggle}
          >
            {label}
          </Button>
        </td>
      </tr>
      {open ? (
        <tr id={detailsId} className="plog__details" role="row">
          <td role="cell" colSpan={LOG_COLUMNS} aria-colspan={LOG_COLUMNS}>
            {parts.map((part, index) => {
              const started = logRow(part).started;
              return (
                <PartDetails
                  key={part.playbackId}
                  part={part}
                  title={
                    parts.length > 1
                      ? {
                          text: copy.partTitle(index + 1, parts.length, started),
                          group: copy.partGroup(index + 1, parts.length, started),
                        }
                      : null
                  }
                  onCopy={copyReport}
                  remove={remove}
                />
              );
            })}
          </td>
        </tr>
      ) : null}
    </>
  );
}
