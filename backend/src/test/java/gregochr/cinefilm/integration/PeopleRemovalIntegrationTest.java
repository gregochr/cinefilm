package gregochr.cinefilm.integration;

import gregochr.cinefilm.RemovalRace;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.people.PeopleService;
import gregochr.cinefilm.playback.PlaybackService;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.playback.PreferencesService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Removing a viewer on PostgreSQL, with its row locks and foreign-key locks as production takes them. */
class PeopleRemovalIntegrationTest extends IntegrationTestBase {

    @Autowired
    private PeopleService people;

    @Autowired
    private AppUserRepository users;

    @Autowired
    private FilmRepository films;

    @Autowired
    private PlaybackStateRepository states;

    @Autowired
    private UserFilmChoiceRepository choices;

    @Autowired
    private PlaybackService playback;

    @Autowired
    private PreferencesService choosing;

    @Autowired
    private PlatformTransactionManager transactions;

    @Autowired
    private BeanFactory beans;

    private RemovalRace race() {
        return new RemovalRace(people, users, films, states, choices, playback, choosing,
            new TransactionTemplate(transactions), beans);
    }

    @Test
    void aViewerRemovedWhileAWriteOfTheirsIsHalfDoneLeavesNothingAndNeitherFails() throws Exception {
        race().run();
    }

    @Test
    void aRemovalThatDeadlocksWithAFirstReportStillRemovesTheViewer() throws Exception {
        race().runAgainstAFirstReport();
    }

    @Test
    void twoRemovalsAtOnceBothSucceed() throws Exception {
        race().runTwoRemovals();
    }

    @Test
    void twoChangesOfOneAccountTakeTurnsSoThatNeitherIsLost() throws Exception {
        race().runTwoChanges();
    }
}
