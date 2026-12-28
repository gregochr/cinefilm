import { tintOf } from '../state/tint.js';
import Art from './Art.jsx';

/**
 * A film's full-bleed backdrop behind a hero's words: the film's tint while there is no picture to show, the
 * picture, and the gradient that keeps the words readable (`.hero__scrim`). Its parent sets the height.
 */
export default function HeroBackdrop({ film }) {
  return (
    <div
      className="hero__backdrop"
      data-testid="hero-backdrop"
      style={{ '--film-tint': tintOf(film.tint) }}
    >
      <Art
        kind="backdrop"
        path={film.backdropPath}
        id={film.id}
        title={film.title}
        className="hero__art"
        showTitle={false}
        plain
      />
      <div className="hero__scrim" aria-hidden="true" data-testid="hero-scrim" />
    </div>
  );
}
