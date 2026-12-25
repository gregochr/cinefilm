package gregochr.cinefilm.playback;

import gregochr.cinefilm.PlaybackRaces;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Simultaneous writes on H2. Not rolled back like the API tests: each write must really commit. It takes their
 * annotations, so it shares their application.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@TrustedIngress
class PlaybackConcurrencyTest {

    @Autowired
    private FilmRepository films;

    @Autowired
    private FilmPreferenceRepository preferences;

    @Autowired
    private UserFilmChoiceRepository choices;

    @Autowired
    private PlaybackStateRepository states;

    @Autowired
    private PlaybackService playback;

    @Autowired
    private PreferencesService choosing;

    @Autowired
    private PlatformTransactionManager transactions;

    private PlaybackRaces races;

    @BeforeEach
    void setUp() {
        races = new PlaybackRaces(films, preferences, choices, states, playback, choosing,
            new TransactionTemplate(transactions));
    }

    @Test
    void twoFirstWritesOfOneStateBothSucceed() throws Exception {
        races.twoFirstWritesOfAState(AppUser.OWNER_ID);
    }

    @Test
    void twoUpdatesOfOneStateKeepBothChanges() throws Exception {
        races.twoUpdatesOfAState(AppUser.OWNER_ID);
    }

    @Test
    void twoFirstChoicesForOneFilmKeepBothFields() throws Exception {
        races.twoFirstChoices(AppUser.OWNER_ID);
    }

    @Test
    void twoUpdatesOfOneChoiceKeepBothFields() throws Exception {
        races.twoUpdatesOfAChoice(AppUser.OWNER_ID);
    }

    @Test
    void aChoiceDuringALibraryChangeDoesNotDeadlock() throws Exception {
        races.aChoiceDuringALibraryChange(AppUser.OWNER_ID);
    }

    @Test
    void anEditionDeletedUnderAProgressReportIsNotFound() throws Exception {
        races.aDeleteUnderAProgressReport(AppUser.OWNER_ID);
    }

    @Test
    void aFilmDeletedUnderAChoiceIsNotFound() throws Exception {
        races.aDeleteUnderAChoice(AppUser.OWNER_ID);
    }

    @Test
    void aFilmDeletedUnderTheFirstDefaultIsNotFound() throws Exception {
        races.aDeleteUnderTheFirstDefault(AppUser.OWNER_ID);
    }

    @Test
    void twoFirstDefaultEditionsNeverCollide() throws Exception {
        races.twoFirstDefaults(AppUser.OWNER_ID);
    }
}
