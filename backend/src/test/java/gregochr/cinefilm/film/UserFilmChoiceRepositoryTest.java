package gregochr.cinefilm.film;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.auth.AppUser;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** The per-user table on H2: whose choices each query reads, beside the shared part. */
class UserFilmChoiceRepositoryTest extends ApiTestBase {

    @Autowired
    private EntityManager em;

    @Autowired
    private EntityManagerFactory factory;

    private Long filmId;
    private Long viewer;

    @BeforeEach
    void data() {
        Film film = film(null, "Heat", 1995, NOW);
        edition(film, null, "Theatrical", 100 * MIN, 90 * MIN);
        filmId = films.saveAndFlush(film).getId();
        viewer = createViewer();
    }

    private void chosen(Long userId, String quality) {
        UserFilmChoice choice = new UserFilmChoice(userId, filmId);
        choice.setQuality(quality);
        choices.save(choice);
    }

    private void sharedDefault(Long editionId) {
        FilmPreference shared = new FilmPreference(filmId);
        shared.setDefaultEditionId(editionId);
        preferences.save(shared);
    }

    @Test
    void theSharedPartAndTheAskingUsersOwnComeTogetherInOneStatement() {
        sharedDefault(7L);
        chosen(AppUser.OWNER_ID, "720p");
        chosen(viewer, "480p");
        Long other = films.saveAndFlush(film(null, "Ran", 1985, NOW)).getId();
        FilmPreference elsewhere = new FilmPreference(other);
        elsewhere.setDefaultEditionId(8L);
        preferences.save(elsewhere);
        UserFilmChoice theirs = new UserFilmChoice(viewer, other);
        theirs.setQuality("360p");
        choices.save(theirs);
        em.flush();
        em.clear();
        Statistics statistics = factory.unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        statistics.clear();

        FilmChoices found = choices.findChoices(viewer, filmId).orElseThrow();

        assertThat(statistics.getPrepareStatementCount()).isOne();
        statistics.setStatisticsEnabled(false);
        assertThat(found.shared().getDefaultEditionId()).isEqualTo(7L);
        assertThat(found.own().getQuality()).isEqualTo("480p");
    }

    @Test
    void eitherPartMayBeAbsent() {
        assertThat(choices.findChoices(AppUser.OWNER_ID, filmId)).hasValueSatisfying(found -> {
            assertThat(found.shared()).isNull();
            assertThat(found.own()).isNull();
        });

        chosen(AppUser.OWNER_ID, "720p");

        assertThat(choices.findChoices(AppUser.OWNER_ID, filmId)).hasValueSatisfying(found -> {
            assertThat(found.shared()).isNull();
            assertThat(found.own().getQuality()).isEqualTo("720p");
        });

        sharedDefault(7L);

        assertThat(choices.findChoices(viewer, filmId)).hasValueSatisfying(found -> {
            assertThat(found.shared().getDefaultEditionId()).isEqualTo(7L);
            assertThat(found.own()).isNull();
        });
    }

    @Test
    void anUnknownFilmHasNeither() {
        assertThat(choices.findChoices(AppUser.OWNER_ID, 888_888L)).isEmpty();
    }
}
