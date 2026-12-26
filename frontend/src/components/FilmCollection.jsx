import { Link } from 'react-router-dom';
import { displayName } from '../state/collections.js';
import { useCollection } from '../state/usePeopleAndCollections.js';
import { Poster } from './Poster.jsx';
import { SkeletonBlock } from './Skeleton.jsx';

/** Places held for the posters while they are fetched, so that what is below does not jump. */
const PLACES = 3;

/**
 * The film's collection: its name, linking to its page, and the films of it that are in the library. The page does
 * not wait for them, and they are left out when the request fails or there are none. Give it a `key` of the
 * collection, so that one collection's answer is never shown for another.
 */
export default function FilmCollection({ collection }) {
  const { data, loading } = useCollection(collection.id);
  const owned = (data?.parts ?? []).filter((part) => part.owned);
  return (
    <section className="film-collection">
      <h2 className="film__heading">
        <Link to={`/collections/${collection.id}`} className="film-collection__link">
          {displayName(collection.name)} collection
        </Link>
      </h2>
      {owned.length ? (
        <ul className="film-collection__grid" aria-label="In your library">
          {owned.map(({ film }) => (
            <li key={film.id}>
              <Poster film={film} />
            </li>
          ))}
        </ul>
      ) : null}
      {!data && loading ? (
        <div className="film-collection__grid" aria-hidden="true">
          {Array.from({ length: PLACES }, (_, i) => (
            <SkeletonBlock key={i} className="skeleton--poster" />
          ))}
        </div>
      ) : null}
    </section>
  );
}
