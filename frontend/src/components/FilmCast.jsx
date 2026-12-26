import { useId } from 'react';
import { Link } from 'react-router-dom';
import { PROFILE_SIZE, imageUrl } from '../api/images.js';

/** The first letters of a name's first and last words, for a person with no photograph. */
function initials(name) {
  const words = name.trim().split(/\s+/);
  const last = words.length > 1 ? words.at(-1) : '';
  return `${[...words[0]][0] ?? ''}${[...last][0] ?? ''}`.toUpperCase();
}

function Person({ person, character }) {
  const characterId = useId();
  const photo = imageUrl(person.profilePath, PROFILE_SIZE);
  return (
    <li className="cast__person">
      {/* The initials stay under the photograph, so a photograph that fails or is late leaves them showing. */}
      <span className="cast__face" aria-hidden="true">
        {initials(person.name)}
        {photo ? <img src={photo} alt="" loading="lazy" decoding="async" /> : null}
      </span>
      <span className="cast__words">
        <Link
          to={`/people/${person.id}`}
          className="cast__name"
          aria-describedby={character ? characterId : undefined}
        >
          {person.name}
        </Link>
        {character ? (
          <span id={characterId} className="cast__character">
            {character}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** The cast of a film, each linking to the person; nothing when there is none. */
export default function FilmCast({ cast }) {
  if (!cast?.length) return null;
  return (
    <section className="film__section">
      <h2 className="film__heading">Cast</h2>
      <ul className="cast">
        {cast.map((entry) => (
          <Person key={entry.person.id} person={entry.person} character={entry.character} />
        ))}
      </ul>
    </section>
  );
}
