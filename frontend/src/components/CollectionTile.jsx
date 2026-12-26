import { Link } from 'react-router-dom';
import { displayName } from '../state/collections.js';
import CollectionFan from './CollectionFan.jsx';
import Meta from './Meta.jsx';

/**
 * A collection folded into the Films grid: poster-sized, with the poster fan, a count badge, the
 * name over a scrim and "Collection" and "4 films" underneath. `films` are the folded films (earliest first).
 */
export default function CollectionTile({ collection, films }) {
  const name = displayName(collection.name);
  const count = films.length;
  const noun = count === 1 ? 'film' : 'films';
  return (
    <Link
      to={`/collections/${collection.id}`}
      className="poster collection-tile"
      aria-label={`${name}, collection of ${count} ${noun}`}
    >
      <div className="art art--poster collection-tile__art">
        <CollectionFan
          posters={films.map((f) => f.posterPath)}
          seed={collection.id}
          name={collection.name}
        />
        <span
          className="collection-tile__badge"
          aria-hidden="true"
          data-testid="collection-tile-badge"
        >
          {count}
        </span>
        <span className="collection-tile__scrim" aria-hidden="true">
          <span className="collection-tile__name" data-testid="collection-tile-name">
            {name}
          </span>
        </span>
      </div>
      <Meta as="span" className="poster__caption" parts={['Collection', `${count} ${noun}`]} />
    </Link>
  );
}
