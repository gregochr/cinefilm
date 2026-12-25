package gregochr.cinefilm.film;

/**
 * What is remembered for a film, as one user sees it: the shared part and that user's own. Either is null when
 * nothing has been stored.
 */
public record FilmChoices(FilmPreference shared, UserFilmChoice own) {
}
