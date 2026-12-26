package gregochr.cinefilm.integration;

import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.FilmRepository.BackdropRef;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Limit;
import org.springframework.transaction.annotation.Transactional;

/** V49's columns on PostgreSQL, the due query and the guarded update. */
@Transactional
class FilmTintIntegrationTest extends IntegrationTestBase {

    @Autowired
    private FilmRepository films;

    @Autowired
    private EntityManager entityManager;

    private Film saved(String title, String backdrop, String tint, String tintPath) {
        Film film = film(null, title, 2000, NOW);
        film.setBackdropPath(backdrop);
        film.setBackdropTint(tint);
        film.setBackdropTintPath(tintPath);
        return films.saveAndFlush(film);
    }

    @Test
    void theDueQueryPagesByIdThroughMissingAndOutOfDateTints() {
        Film never = saved("Never Tinted", "/never.jpg", null, null);
        saved("Current", "/current.jpg", "#181830", "/current.jpg");
        saved("No Backdrop", null, null, null);
        Film stale = saved("Stale", "/new.jpg", "#181830", "/old.jpg");

        assertThat(films.findDueForTint(never.getId() - 1, Limit.of(1)))
            .containsExactly(new BackdropRef(never.getId(), "/never.jpg"));
        assertThat(films.findDueForTint(never.getId(), Limit.of(5)))
            .containsExactly(new BackdropRef(stale.getId(), "/new.jpg"));
    }

    @Test
    void theTintIsStoredOnlyWhileTheBackdropIsTheOneItWasMadeFrom() {
        Film film = saved("Changed Meanwhile", "/now.jpg", null, null);

        int refused = films.saveTint(film.getId(), "/before.jpg", "#301818");
        entityManager.clear();
        assertThat(refused).isZero();
        assertThat(films.findById(film.getId()).orElseThrow().getBackdropTint()).isNull();

        assertThat(films.saveTint(film.getId(), "/now.jpg", "#181830")).isEqualTo(1);
        entityManager.clear();
        Film loaded = films.findById(film.getId()).orElseThrow();
        assertThat(loaded.getBackdropTint()).isEqualTo("#181830");
        assertThat(loaded.getBackdropTintPath()).isEqualTo("/now.jpg");
    }
}
