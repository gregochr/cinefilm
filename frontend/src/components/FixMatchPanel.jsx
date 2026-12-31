import { useId, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { imageUrl } from '../api/images.js';
import { useFixMatch } from '../state/useFixMatch.js';
import {
  JOIN_NOTE,
  applyLabel,
  fileLine,
  joins,
  resultNotes,
  resultPeople,
  resultRuntime,
  resultTitle,
} from '../state/fixMatch.js';
import { Button } from './Button.jsx';
import { SkeletonBlock } from './Skeleton.jsx';
import { useDialog } from './useDialog.js';
import Meta from './Meta.jsx';

function Problem({ children }) {
  return (
    <div role="alert" className="ee__banner">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v6M12 16.5v.5" />
      </svg>
      <span>{children}</span>
    </div>
  );
}

function Results({ search, picked, onPick }) {
  if (search.status === 'loading') {
    return (
      <div role="status" aria-label="Searching TMDB">
        <SkeletonBlock style={{ height: 96 }} />
      </div>
    );
  }
  if (search.status === 'error') {
    return <Problem>{search.problem}</Problem>;
  }
  if (search.results.length === 0) {
    return <p className="admin__text">TMDB has nothing for that. Try another title or year.</p>;
  }
  return (
    <fieldset className="fixmatch__results">
      <legend className="admin__text">Pick the right film</legend>
      {search.results.map((result) => {
        const poster = imageUrl(result.posterPath);
        const runtime = resultRuntime(result);
        const notes = resultNotes(result, search);
        const title = resultTitle(result);
        const people = resultPeople(result);
        return (
          <label
            key={result.tmdbId}
            className={`fixmatch__result${picked === result.tmdbId ? ' fixmatch__result--on' : ''}`}
          >
            <input
              type="radio"
              name="match"
              aria-label={[title, ...people, ...notes, runtime].filter(Boolean).join(', ')}
              disabled={result.tmdbId === search.currentTmdbId}
              checked={picked === result.tmdbId}
              onChange={() => onPick(result.tmdbId)}
            />
            {poster ? (
              <img className="fixmatch__poster" src={poster} alt="" loading="lazy" />
            ) : (
              <span className="fixmatch__poster" aria-hidden="true" />
            )}
            <span className="fixmatch__text">
              <span className="fixmatch__name">{title}</span>
              <Meta as="span" className="admin__text" parts={people} />
              {notes.length > 0 ? (
                <Meta as="span" className="admin__text fixmatch__note" parts={notes} />
              ) : null}
            </span>
            {runtime ? <span className="admin__figures fixmatch__runtime">{runtime}</span> : null}
          </label>
        );
      })}
    </fieldset>
  );
}

/**
 * The Fix match dialog (a full-screen sheet on phones): search TMDB for any film and pick the right match. The
 * current match cannot be picked, and picking a film the library already has says the two will be joined. Focus
 * opens in the search box and goes back to `opener` on close. `onApplied(result, stale)` reports a saved
 * match at once, whatever the dialog is doing (even after it was dismissed or unmounted, then `stale` is true), so
 * the lists are always read again; `onClose` closes the dialog once the fade has run: on Cancel, the close button or
 * Esc (also while an apply is running), and after an apply unless a close has already begun or the dialog has gone.
 * `onDismiss` says the person closed it, before the fade.
 */
export default function FixMatchPanel({ item, opener, onApplied, onDismiss, onClose }) {
  const base = useId();
  const titleId = `${base}-title`;
  const subId = `${base}-sub`;
  // A film opened from somewhere that does not know its files (the Christmas search) has no file line.
  const hasFiles = Array.isArray(item.files) && item.files.length > 0;
  const searchRef = useRef(null);
  // `useDialog.close` runs only its first `after`, so Cancel, ×, Esc and a successful apply close once, and the
  // buttons are disabled while `closing`. The report does not wait for the fade (which an unmount cancels).
  const dismiss = () => {
    onDismiss?.();
    dialog.close(onClose);
  };
  const dialog = useDialog({ onEscape: dismiss, opener });
  const { dialogRef, closing, close } = dialog;
  const fix = useFixMatch(item.filmId, item.title, (result, stale) => {
    onApplied(result, stale);
    // A stale result means the dialog is gone: there is nothing of its own to close.
    if (!stale) close(onClose);
  });
  const { search } = fix;
  const files = hasFiles ? fileLine(item.files, search.fileRuntimeMs) : [];
  const joining = joins(search.results, fix.picked);
  // Several files are one description, so it needs commas the row on screen does not have.
  const several = files.length > 1;

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  return createPortal(
    <div className={`ee${closing ? ' ee--closing' : ''}`}>
      <div className="ee__backdrop" aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hasFiles ? subId : undefined}
        className="ee__dialog fixmatch"
      >
        <header className="ee__header">
          <div className="ee__heading">
            {hasFiles ? (
              <Meta
                as="span"
                id={several ? undefined : subId}
                className="ee__eyebrow admin__figures"
                aria-hidden={several || undefined}
                parts={files}
              />
            ) : null}
            {several ? (
              <span id={subId} className="sr-only">
                {files.join(', ')}
              </span>
            ) : null}
            <h2 id={titleId} className="ee__title">
              Fix match
            </h2>
          </div>
          <button type="button" className="ee__close" aria-label="Close" onClick={dismiss}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>
        <div className="ee__body">
          <div className="ee__stack">
            <form
              className="fixmatch__form"
              onSubmit={(event) => {
                event.preventDefault();
                fix.submit();
              }}
            >
              <label className="fixmatch__field fixmatch__field--query">
                Search TMDB
                <input
                  ref={searchRef}
                  type="search"
                  className="fixmatch__input"
                  value={fix.query}
                  onChange={(event) => fix.setQuery(event.target.value)}
                />
              </label>
              <label className="fixmatch__field fixmatch__field--year">
                Year (optional)
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  className="fixmatch__input"
                  value={fix.year}
                  onChange={(event) => fix.setYear(event.target.value)}
                />
              </label>
              <Button type="submit" disabled={search.status === 'loading' || closing}>
                Search
              </Button>
            </form>
            <Results search={search} picked={fix.picked} onPick={fix.setPicked} />
            {fix.applyProblem ? <Problem>{fix.applyProblem}</Problem> : null}
          </div>
        </div>
        <footer className="ee__footer">
          {/* Always there, so that what it comes to say is announced. */}
          <p className="ee__foot-note" role="status">
            {joining ? JOIN_NOTE : ''}
          </p>
          <div className="ee__foot-buttons">
            <Button className="ee__cancel" onClick={dismiss}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={fix.picked == null || fix.applying || closing}
              onClick={fix.apply}
            >
              {applyLabel(fix.applying, joining)}
            </Button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
