package gregochr.cinefilm.library;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.key;
import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.ForcedNeedChoice;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.tmdb.TmdbApi;
import jakarta.persistence.EntityManager;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/** The shared merge, called directly (the scan's own merge goes through it too). */
class LibraryIngestMergeTest extends ApiTestBase {

    @Autowired
    private LibraryIngest ingest;

    @Autowired
    private EditionRepository editions;

    @Autowired
    private EntityManager em;

    @MockitoBean
    private TmdbApi tmdb;

    private Film film(String title, String path) {
        Film film = TestData.film(null, title, 1995, NOW);
        TestData.file(TestData.edition(film, null, "Original", 100 * MIN, null), path);
        film.getGenres().add("Crime");
        return films.saveAndFlush(film);
    }

    @Test
    void editionsWithTheirWatchStateAndPreferencesMoveToTheSurvivorAndTheSourceGoes() {
        Film from = film("From", "From.m4v");
        Film to = film("To", "To.m4v");
        Edition moving = from.getEditions().get(0);
        saveState(TestData.state(moving, 12 * MIN, false, NOW, null));
        UserFilmChoice preference = ownerChoice(from.getId());
        preference.setLastEditionId(moving.getId());
        preference.setSubtitle("English");
        choices.save(preference);
        Long viewer = createViewer();
        UserFilmChoice theirs = new UserFilmChoice(viewer, from.getId());
        theirs.setSubtitle("off");
        choices.save(theirs);
        Long movingId = moving.getId();

        ingest.merge(from.getId(), to.getId());

        em.flush();
        em.clear();
        assertThat(films.findById(from.getId())).isEmpty();
        assertThat(films.findById(to.getId()).orElseThrow().getEditions()).hasSize(2);
        assertThat(editions.findById(movingId).orElseThrow().getFilm().getId()).isEqualTo(to.getId());
        assertThat(states.findById(key(movingId)).orElseThrow().getPositionMs()).isEqualTo(12 * MIN);
        UserFilmChoice moved = findOwnerChoice(to.getId()).orElseThrow();
        assertThat(moved.getSubtitle()).isEqualTo("English");
        assertThat(moved.getLastEditionId()).isEqualTo(movingId);
        assertThat(preferences.findById(from.getId())).isEmpty();
        assertThat(choices.findById(new UserFilmChoice.Key(viewer, to.getId())).orElseThrow().getSubtitle())
            .isEqualTo("off");
        assertThat(choices.findByFilmId(from.getId())).isEmpty();
    }

    @Test
    void eachUsersOwnChoicesOnTheSurvivorWinAndOnlyThoseMergedOnesAreDropped() {
        Film from = film("From", "From.m4v");
        Film to = film("To", "To.m4v");
        UserFilmChoice theirs = ownerChoice(to.getId());
        theirs.setSubtitle("French");
        choices.save(theirs);
        UserFilmChoice mine = ownerChoice(from.getId());
        mine.setSubtitle("English");
        choices.save(mine);
        Long viewer = createViewer();
        UserFilmChoice viewers = new UserFilmChoice(viewer, from.getId());
        viewers.setQuality("480p");
        choices.save(viewers);
        for (Film film : List.of(from, to)) {
            FilmPreference shared = new FilmPreference(film.getId());
            shared.setDefaultEditionId(film.getEditions().get(0).getId());
            preferences.save(shared);
        }
        Long survivorsDefault = to.getEditions().get(0).getId();

        ingest.merge(from.getId(), to.getId());

        em.flush();
        em.clear();
        assertThat(findOwnerChoice(to.getId()).orElseThrow().getSubtitle()).isEqualTo("French");
        assertThat(choices.findById(new UserFilmChoice.Key(viewer, to.getId())).orElseThrow().getQuality())
            .as("the viewer had none of their own there").isEqualTo("480p");
        assertThat(preferences.findById(to.getId()).orElseThrow().getDefaultEditionId()).isEqualTo(survivorsDefault);
        assertThat(preferences.findById(from.getId())).isEmpty();
        assertThat(choices.findByFilmId(from.getId())).isEmpty();
    }

    @Test
    void aSurvivorWithNoDefaultTakesTheMergedOneAndThatTheOwnerChoseIt() {
        Film from = film("From", "From.m4v");
        Film to = film("To", "To.m4v");
        preferences.save(new FilmPreference(to.getId()));
        FilmPreference chosen = new FilmPreference(from.getId());
        chosen.setDefaultEditionId(from.getEditions().get(0).getId());
        chosen.setDefaultEditionChosen(true);
        preferences.save(chosen);

        ingest.merge(from.getId(), to.getId());

        em.flush();
        em.clear();
        FilmPreference kept = preferences.findById(to.getId()).orElseThrow();
        assertThat(kept.getDefaultEditionId()).isEqualTo(chosen.getDefaultEditionId());
        assertThat(kept.isDefaultEditionChosen()).isTrue();
    }

    @Test
    void theOwnersForcedNeedChoiceMovesToTheSurvivorWhenItHasNone() {
        Film from = film("From", "From.m4v");
        from.setForcedNeedOwner(ForcedNeedChoice.NEEDED);
        films.saveAndFlush(from);
        Film to = film("To", "To.m4v");

        ingest.merge(from.getId(), to.getId());

        em.flush();
        em.clear();
        assertThat(films.findById(to.getId()).orElseThrow().getForcedNeedOwner()).isEqualTo(ForcedNeedChoice.NEEDED);
    }

    @Test
    void theSurvivorsOwnForcedNeedChoiceWinsWhenBothFilmsHaveOne() {
        Film from = film("From", "From.m4v");
        from.setForcedNeedOwner(ForcedNeedChoice.NEEDED);
        films.saveAndFlush(from);
        Film to = film("To", "To.m4v");
        to.setForcedNeedOwner(ForcedNeedChoice.NOT_NEEDED);
        films.saveAndFlush(to);

        ingest.merge(from.getId(), to.getId());

        em.flush();
        em.clear();
        assertThat(films.findById(to.getId()).orElseThrow().getForcedNeedOwner())
            .isEqualTo(ForcedNeedChoice.NOT_NEEDED);
    }

    @Test
    void aSurvivorKeepsItsChoiceAndANullSourceChoiceChangesNothing() {
        Film from = film("From", "From.m4v");
        Film to = film("To", "To.m4v");
        to.setForcedNeedOwner(ForcedNeedChoice.NEEDED);
        films.saveAndFlush(to);

        ingest.merge(from.getId(), to.getId());

        em.flush();
        em.clear();
        assertThat(films.findById(to.getId()).orElseThrow().getForcedNeedOwner()).isEqualTo(ForcedNeedChoice.NEEDED);
    }
}
