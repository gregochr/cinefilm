import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import AdminErrorBanner from '../../components/AdminErrorBanner.jsx';
import Meta from '../../components/Meta.jsx';
import { useActivity } from '../../state/useActivity.js';
import { activityCopy as copy, howFar, momentText, peopleCopy } from '../../state/viewers.js';
import AdminTodoNotice from './AdminTodoNotice.jsx';
import RowPoster from './RowPoster.jsx';
import { useSignInRecovery } from './useSignInRecovery.js';

/** What one viewer has watched. `onGone` runs when the viewer turns out to have been removed. */
export default function ActivityList({ id, name, onGone }) {
  const signedIn = useSignInRecovery();
  const { films, total, error, retry } = useActivity(id, signedIn);
  const gone = error?.status === 404;
  // Told once, whatever the page passes on later renders.
  const tell = useRef(onGone);
  useEffect(() => {
    if (gone) tell.current?.();
  }, [gone]);

  if (gone) {
    return (
      <p className="admin__problem" role="alert">
        {peopleCopy.gone}
      </p>
    );
  }
  if (films === null) {
    return (
      <AdminTodoNotice
        label={`${copy.listName}: ${name}`}
        error={error ? copy.loadError : null}
        onRetry={retry}
      />
    );
  }
  return (
    <div className="people__log">
      {error ? <AdminErrorBanner onRetry={retry}>{copy.loadError}</AdminErrorBanner> : null}
      {films.length === 0 ? <p className="admin__text">{copy.empty}</p> : null}
      {total > films.length ? (
        <p className="admin__set-hint">{copy.most(films.length, total)}</p>
      ) : null}
      <ul className="people__events" aria-label={`${copy.open}: ${name}`}>
        {films.map((film, index) => {
          const title = (
            <Meta
              as="span"
              parts={[
                film.title,
                film.year ? <span className="admin__row-year">{film.year}</span> : null,
                film.editionName ? (
                  <span className="admin__row-year">{film.editionName}</span>
                ) : null,
              ]}
            />
          );
          return (
            // Rows are replaced whole and hold no state but their poster's, which follows its path.
            <li key={index} className="people__event people__film">
              <RowPoster path={film.posterPath} />
              <div className="admin__row-text">
                {film.browsable ? (
                  <Link to={`/films/${film.filmId}`} className="admin__row-title">
                    {title}
                  </Link>
                ) : (
                  <p className="admin__row-title">{title}</p>
                )}
                <Meta
                  as="p"
                  className="admin__row-line"
                  parts={[howFar(film), momentText(film.at)]}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
