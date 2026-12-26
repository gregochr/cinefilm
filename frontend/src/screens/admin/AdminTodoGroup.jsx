import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { POSTER_SIZE_THUMB } from '../../api/images.js';
import { ActionWithHint } from '../../components/ActionWithHint.jsx';
import Art from '../../components/Art.jsx';
import { Button } from '../../components/Button.jsx';
import {
  buttons,
  footerDesktop,
  footerPhone,
  todoFooter,
  todoGroups,
  todoRow,
} from '../../state/adminCopy.js';
import { forcedRowLine, pickerAction, pickerButton } from '../../state/adminSubtitles.js';
import {
  bestGuess,
  filesLine,
  footerFor,
  matchLine,
  TODO_ROW_CAP,
  visibleRows,
} from '../../state/adminTodo.js';
import RowText from './AdminRowText.jsx';
import SubtitleNeedRow from './SubtitleNeedRow.jsx';

// The group keys of `adminTodo.js` (they follow the summary's `todo` figures) and their entries in `todoGroups`.
const COPY_KEY = {
  pickFilm: 'pickFilm',
  severalFiles: 'severalFiles',
  fullMissing: 'englishSubtitlesMissing',
  forcedQuestion: 'forcedNotFound',
};

/** The confident guess's poster; a blank block while the film is not known. Decorative: the title names the row. */
function MatchPoster({ path }) {
  return (
    <div className="admin__row-poster" data-testid="row-poster">
      {path ? <Art path={path} size={POSTER_SIZE_THUMB} /> : null}
    </div>
  );
}

/**
 * A film the scanner could not match: "Yes, it's …" when the server is confident, and always "Find the film…" and the
 * quiet "Leave unmatched".
 */
function MatchRow({ item, busy, problem, onConfirm, onFindFilm, onLeave }) {
  const guess = item.confident ? bestGuess(item) : null;
  // While this row's post runs both buttons are aria-disabled (still focusable); a click on either does nothing.
  const find = (event) => {
    if (!busy) onFindFilm(item, event.currentTarget);
  };
  const busyProps = { 'aria-disabled': busy || undefined };
  const leave = (event) => {
    if (!busy) onLeave(item, event.currentTarget);
  };
  // The row's title describes its buttons, so each names its film while the visible label stays the start of its name.
  const titleId = useId();
  return (
    <li className="admin__row">
      <MatchPoster path={guess?.posterPath} />
      <RowText row={item} line={matchLine(item)} titleId={titleId} />
      <div className="admin__actions admin__row-actions">
        {guess ? (
          <>
            {/* aria-disabled, not disabled: the button keeps focus while its request runs; the hook ignores clicks. */}
            <ActionWithHint
              hint={buttons.confirmGuess.hint}
              describedBy={titleId}
              {...busyProps}
              onClick={(event) => onConfirm(item, event.currentTarget)}
            >
              {buttons.confirmGuess.label(guess.title, guess.year)}
            </ActionWithHint>
            <Button
              className="admin__btn-quiet"
              aria-describedby={titleId}
              {...busyProps}
              onClick={find}
            >
              {buttons.findFilm.label}
            </Button>
          </>
        ) : (
          <ActionWithHint
            hint={buttons.findFilm.hint}
            describedBy={titleId}
            {...busyProps}
            onClick={find}
          >
            {buttons.findFilm.label}
          </ActionWithHint>
        )}
        <ActionWithHint
          hint={buttons.leaveUnmatched.hint}
          buttonClassName="admin__btn-quiet"
          describedBy={titleId}
          {...busyProps}
          onClick={leave}
        >
          {buttons.leaveUnmatched.label}
        </ActionWithHint>
      </div>
      {problem ? (
        <p className="admin__problem" role="alert">
          {problem}
        </p>
      ) : null}
    </li>
  );
}

/** A film with several files: "Sort out editions…" with the scanner's suggestion as the line. */
function FilesRow({ item, onSortOut }) {
  const titleId = useId();
  return (
    <li className="admin__row">
      <RowText row={item} line={filesLine(item)} titleId={titleId} />
      <div className="admin__actions admin__row-actions">
        <ActionWithHint
          hint={buttons.sortEditions.hint}
          describedBy={titleId}
          onClick={(event) => onSortOut(item, event.currentTarget)}
        >
          {buttons.sortEditions.label}
        </ActionWithHint>
      </div>
    </li>
  );
}

/**
 * A forced-subtitles row: the group's footer leads to Subtitles, where the other fixing happens, but the search button
 * is here too (the same one the Subtitles tab shows) and opens the OpenSubtitles picker for the row's film. A row with
 * no `editionId` has nothing to search for and no button. (A full-subtitles row is a {@link SubtitleNeedRow}, with
 * every action the Subtitles tab offers.)
 */
function SubtitleRow({ row, line, kind, onFindSubtitles }) {
  const action = pickerAction(row, kind);
  const button = action ? pickerButton(action, row) : null;
  const titleId = useId();
  return (
    <li className="admin__row">
      <RowText row={row} line={line} titleId={titleId} />
      {button ? (
        <div className="admin__actions admin__row-actions">
          <ActionWithHint
            hint={button.hint}
            describedBy={titleId}
            aria-haspopup="dialog"
            onClick={(event) => onFindSubtitles(row, kind, event.currentTarget)}
          >
            {button.label}
          </ActionWithHint>
        </div>
      ) : null}
    </li>
  );
}

function renderRow(group, row, props) {
  switch (group.key) {
    case 'pickFilm':
      return (
        <MatchRow
          key={`${row.kind}-${row.filmId}-${row.files.join('|')}`}
          item={row}
          busy={props.confirming.includes(row.filmId)}
          problem={props.problems[row.filmId]}
          onConfirm={props.onConfirm}
          onFindFilm={props.onFindFilm}
          onLeave={props.onLeave}
        />
      );
    case 'severalFiles':
      return (
        <FilesRow
          key={`${row.kind}-${row.filmId}-${row.files.join('|')}`}
          item={row}
          onSortOut={props.onSortOut}
        />
      );
    case 'fullMissing':
      return (
        <SubtitleNeedRow
          key={row.filmId}
          row={row}
          kind="foreign"
          saving={Boolean(props.fullSaving[row.filmId])}
          problem={props.fullProblems[row.filmId]}
          onChoose={props.onChooseFull}
          onAttached={props.onAttachedFull}
          onFind={(found, opener) => props.onFindSubtitles(found, 'full', opener)}
        />
      );
    default:
      return (
        <SubtitleRow
          key={row.filmId}
          row={row}
          line={forcedRowLine(row)}
          kind="forced"
          onFindSubtitles={props.onFindSubtitles}
        />
      );
  }
}

/**
 * One To do group: a card with its heading and why-line, up to five rows and a footer. The two film groups expand in
 * place ("Show all {n}", then "Show fewer", on the same button so focus stays put); the two subtitle groups link to
 * Subtitles. `group` is `{ key, rows, total }` from `buildTodoGroups`. `onFindSubtitles(row, kind, opener)` opens the
 * OpenSubtitles picker from a subtitle row (`kind` is `full` or `forced`). The full-subtitles rows take the full list's
 * save state: `fullSaving` and `fullProblems` by film id, `onChooseFull(row, choice)` saves an owner choice and
 * `onAttachedFull(row)` runs after "Add my own file…" attached one.
 */
export default function AdminTodoGroup({
  group,
  confirming,
  problems,
  onConfirm,
  onFindFilm,
  onLeave,
  onSortOut,
  onFindSubtitles,
  fullSaving,
  fullProblems,
  onChooseFull,
  onAttachedFull,
}) {
  const [open, setOpen] = useState(false);
  // A group that has shrunk to the cap or below has nothing to fold: the next time it grows it starts folded.
  const expanded = open && group.total > TODO_ROW_CAP;
  if (open && !expanded) setOpen(false);
  const copy = todoGroups[COPY_KEY[group.key]];
  const headingId = `admin-todo-${group.key}`;
  const listId = `admin-todo-rows-${group.key}`;
  const footer = footerFor(group, expanded);
  return (
    <section className="admin__group" aria-labelledby={headingId}>
      <div className="admin__group-head">
        <h2 id={headingId} className="admin__group-title">
          {copy.heading}
        </h2>
        <p className="admin__group-count">
          {(group.key === 'pickFilm' ? todoRow.groupCount.pickFilm : todoRow.groupCount.other)(
            group.total,
          )}
        </p>
        <p className="admin__group-why">{copy.why}</p>
      </div>
      <ul id={listId} className="admin__row-list">
        {visibleRows(group, expanded).map((row) =>
          renderRow(group, row, {
            confirming,
            problems,
            onConfirm,
            onFindFilm,
            onLeave,
            onSortOut,
            onFindSubtitles,
            fullSaving,
            fullProblems,
            onChooseFull,
            onAttachedFull,
          }),
        )}
      </ul>
      {footer ? (
        <div className="admin__group-foot">
          <span className="admin__foot-count admin__foot-count--wide">
            {footerDesktop(footer.shown, footer.total)}
          </span>
          <span className="admin__foot-count admin__foot-count--phone">
            {footerPhone(footer.shown, footer.total)}
          </span>
          {footer.control === 'subtitles' ? (
            <Link
              to={group.key === 'forcedQuestion' ? '/admin/subtitles#forced' : '/admin/subtitles'}
              className="admin__group-more"
            >
              {todoFooter.allInSubtitles}
            </Link>
          ) : (
            <button
              type="button"
              className="admin__group-more"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setOpen(!expanded)}
            >
              {expanded ? (
                todoFooter.showFewer
              ) : (
                <>
                  {todoFooter.showAll} <span className="admin__wide-only">{footer.total}</span>
                </>
              )}
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
