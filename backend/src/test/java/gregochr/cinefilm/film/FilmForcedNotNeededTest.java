package gregochr.cinefilm.film;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** Only the owner's own "Not needed" counts as the owner marking forced subtitles not needed. */
class FilmForcedNotNeededTest {

    @Test
    void isTrueOnlyForTheOwnersNotNeeded() {
        Film film = new Film();

        assertThat(film.ownerMarkedForcedNotNeeded()).isFalse();
        film.setForcedNeedOwner(ForcedNeedChoice.NEEDED);
        assertThat(film.ownerMarkedForcedNotNeeded()).isFalse();
        film.setForcedNeedOwner(ForcedNeedChoice.NOT_NEEDED);
        assertThat(film.ownerMarkedForcedNotNeeded()).isTrue();
    }
}
