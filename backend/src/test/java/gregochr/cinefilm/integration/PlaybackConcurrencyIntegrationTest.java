package gregochr.cinefilm.integration;

import gregochr.cinefilm.PlaybackRaces;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.playback.PlaybackService;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.playback.PreferencesService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Simultaneous writes on PostgreSQL: {@code ON CONFLICT DO NOTHING} and the row locks as production runs them.
 */
class PlaybackConcurrencyIntegrationTest extends IntegrationTestBase {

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

    @Test
    void simultaneousWritesNeitherFailNorLoseAField() throws Exception {
        PlaybackRaces races = new PlaybackRaces(films, preferences, choices, states, playback, choosing,
            new TransactionTemplate(transactions));

        races.twoFirstWritesOfAState(AppUser.OWNER_ID);
        races.twoUpdatesOfAState(AppUser.OWNER_ID);
        races.twoFirstChoices(AppUser.OWNER_ID);
        races.twoUpdatesOfAChoice(AppUser.OWNER_ID);
        races.twoFirstDefaults(AppUser.OWNER_ID);
        races.aChoiceDuringALibraryChange(AppUser.OWNER_ID);
        races.aDeleteUnderAProgressReport(AppUser.OWNER_ID);
        races.aDeleteUnderAChoice(AppUser.OWNER_ID);
        races.aDeleteUnderTheFirstDefault(AppUser.OWNER_ID);
    }
}
