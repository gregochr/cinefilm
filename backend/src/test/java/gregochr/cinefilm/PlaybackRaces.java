package gregochr.cinefilm;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.playback.PlaybackDtos.PreferencesRequest;
import gregochr.cinefilm.playback.PlaybackService;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.playback.PreferencesService;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Two writes of one user at once, run with real transactions on two threads: the first is held open after it has
 * written, the second must wait for it, and neither may lose a field or fail. Shared by the H2 test and the
 * PostgreSQL one. Each call makes its own film and removes it.
 */
public record PlaybackRaces(FilmRepository films, FilmPreferenceRepository preferences,
                            UserFilmChoiceRepository choices, PlaybackStateRepository states,
                            PlaybackService playback, PreferencesService choosing, TransactionTemplate transaction) {

    private record Ids(long film, long edition, long otherEdition) {
    }

    private interface Race {
        void run(Ids ids) throws Exception;
    }

    private void withFilm(Race race) throws Exception {
        Film film = film(null, "Raced", 2000, NOW);
        edition(film, null, "Theatrical", 100 * MIN, null);
        edition(film, null, "Extended", 100 * MIN, null);
        Film saved = films.saveAndFlush(film);
        try {
            race.run(new Ids(saved.getId(), saved.getEditions().get(0).getId(), saved.getEditions().get(1).getId()));
        } finally {
            preferences.findById(saved.getId()).ifPresent(preferences::delete);
            films.deleteById(saved.getId());
        }
    }

    // Runs "first" in a transaction that stays open until "second" has been seen to be waiting on it.
    private void overlap(Runnable first, Runnable second) throws Exception {
        overlap(first, second, () -> { });
    }

    // The same, where the first transaction writes "then" once the second is waiting.
    private void overlap(Runnable first, Runnable second, Runnable then) throws Exception {
        CountDownLatch written = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            Future<?> one = threads.submit(() -> transaction.executeWithoutResult(status -> {
                first.run();
                written.countDown();
                await(commit);
                then.run();
            }));
            try {
                assertThat(written.await(10, TimeUnit.SECONDS)).isTrue();
                Future<?> two = threads.submit(second);
                assertThatThrownBy(() -> two.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                commit.countDown();
                one.get(10, TimeUnit.SECONDS);
                two.get(10, TimeUnit.SECONDS);
            } finally {
                commit.countDown();
            }
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(10, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }

    private PlaybackState stateOf(long user, long edition) {
        return states.findById(new PlaybackState.Key(user, edition)).orElseThrow();
    }

    private UserFilmChoice choiceOf(long user, long film) {
        return choices.findById(new UserFilmChoice.Key(user, film)).orElseThrow();
    }

    /**
     * The film is deleted, and the deletion committed, after a write has looked it up and before the write makes the
     * user's row: the database refuses the row, and the answer is that there is no such edition or film.
     */
    public void aDeleteUnderAProgressReport(long user) throws Exception {
        withFilm(ids -> {
            gone(ids, () -> lookedUp(ids), () -> playback.reportProgress(user, ids.edition(), 5 * MIN),
                "No such edition");

            assertThat(states.findById(new PlaybackState.Key(user, ids.edition()))).isEmpty();
            assertThat(choices.findById(new UserFilmChoice.Key(user, ids.film()))).isEmpty();
        });
    }

    /** The same for a change of one person's choices. */
    public void aDeleteUnderAChoice(long user) throws Exception {
        withFilm(ids -> {
            gone(ids, () -> lookedUp(ids), () -> choosing.update(user, ids.film(),
                new PreferencesRequest(null, "480p", null, null)), "No such film");

            assertThat(choices.findById(new UserFilmChoice.Key(user, ids.film()))).isEmpty();
        });
    }

    /** The same for the owner's choice of an edition, which makes the shared row first. */
    public void aDeleteUnderTheFirstDefault(long owner) throws Exception {
        withFilm(ids -> {
            gone(ids, () -> lookedUp(ids), () -> choosing.update(owner, ids.film(),
                new PreferencesRequest(ids.edition(), null, null, null)), "No such film");

            assertThat(preferences.findById(ids.film())).isEmpty();
            assertThat(choices.findById(new UserFilmChoice.Key(owner, ids.film()))).isEmpty();
        });
    }

    // Holds what "lookUp" read in the writer's transaction while another one deletes the film and commits.
    private void gone(Ids ids, Runnable lookUp, Runnable write, String message) throws Exception {
        try (ExecutorService other = Executors.newSingleThreadExecutor()) {
            assertThatThrownBy(() -> transaction.executeWithoutResult(status -> {
                lookUp.run();
                try {
                    other.submit(() -> films.deleteById(ids.film())).get(10, TimeUnit.SECONDS);
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
                write.run();
            })).isInstanceOf(NotFoundException.class).hasMessage(message);
        }
        assertThat(films.existsById(ids.film())).isFalse();
    }

    private void lookedUp(Ids ids) {
        assertThat(films.findById(ids.film()).orElseThrow().getEditions()).hasSize(2);
    }

    /** Two first writes of an edition's state: a progress report, then Mark as watched. */
    public void twoFirstWritesOfAState(long user) throws Exception {
        withFilm(ids -> {
            overlap(() -> playback.reportProgress(user, ids.edition(), 5 * MIN),
                () -> playback.setWatched(user, ids.edition(), true));

            PlaybackState state = stateOf(user, ids.edition());
            assertThat(state.getLastPlayedAt()).isEqualTo(NOW);
            assertThat(state.isWatched()).isTrue();
        });
    }

    /** A progress report and a Remove of an edition already played: the position and the flag both stay. */
    public void twoUpdatesOfAState(long user) throws Exception {
        withFilm(ids -> {
            playback.reportProgress(user, ids.edition(), 5 * MIN);

            overlap(() -> playback.reportProgress(user, ids.edition(), 9 * MIN),
                () -> playback.setHiddenFromContinueWatching(user, ids.edition(), true));

            PlaybackState state = stateOf(user, ids.edition());
            assertThat(state.getPositionMs()).isEqualTo(9 * MIN);
            assertThat(state.isHiddenFromContinueWatching()).isTrue();
        });
    }

    /** Two first choices for a film, of different fields. */
    public void twoFirstChoices(long user) throws Exception {
        withFilm(ids -> {
            overlap(() -> choosing.update(user, ids.film(), new PreferencesRequest(null, "480p", null, null)),
                () -> choosing.update(user, ids.film(), new PreferencesRequest(null, null, null, "off")));

            assertThat(choiceOf(user, ids.film()).getQuality()).isEqualTo("480p");
            assertThat(choiceOf(user, ids.film()).getSubtitle()).isEqualTo("off");
        });
    }

    /** A change of quality and the edition just played, on choices already made. */
    public void twoUpdatesOfAChoice(long user) throws Exception {
        withFilm(ids -> {
            choosing.update(user, ids.film(), new PreferencesRequest(null, null, null, "off"));

            overlap(() -> choosing.update(user, ids.film(), new PreferencesRequest(null, "480p", null, null)),
                () -> choosing.rememberLastEdition(user, ids.film(), ids.otherEdition()));

            UserFilmChoice choice = choiceOf(user, ids.film());
            assertThat(choice.getQuality()).isEqualTo("480p");
            assertThat(choice.getLastEditionId()).isEqualTo(ids.otherEdition());
            assertThat(choice.getSubtitle()).isEqualTo("off");
        });
    }

    /**
     * The owner choosing an edition while a library change, which writes the shared row and then the choices, is
     * half done: neither may deadlock.
     */
    public void aChoiceDuringALibraryChange(long owner) throws Exception {
        withFilm(ids -> {
            choosing.update(owner, ids.film(), new PreferencesRequest(ids.edition(), null, null, null));

            overlap(() -> {
                FilmPreference shared = preferences.findById(ids.film()).orElseThrow();
                shared.setDefaultEditionId(ids.otherEdition());
                preferences.saveAndFlush(shared);
            }, () -> choosing.update(owner, ids.film(), new PreferencesRequest(ids.edition(), "480p", null, null)),
                () -> {
                    UserFilmChoice choice = choiceOf(owner, ids.film());
                    choice.setSubtitle("off");
                    choices.saveAndFlush(choice);
                });

            UserFilmChoice choice = choiceOf(owner, ids.film());
            assertThat(choice.getQuality()).isEqualTo("480p");
            assertThat(choice.getSubtitle()).isEqualTo("off");
            assertThat(preferences.findById(ids.film()).orElseThrow().getDefaultEditionId())
                .isEqualTo(ids.otherEdition());
        });
    }

    /** The owner choosing two editions at once of a film with no default: the first is the default, neither fails. */
    public void twoFirstDefaults(long owner) throws Exception {
        withFilm(ids -> {
            overlap(() -> choosing.update(owner, ids.film(), new PreferencesRequest(ids.edition(), null, null, null)),
                () -> choosing.update(owner, ids.film(),
                    new PreferencesRequest(ids.otherEdition(), null, null, null)));

            assertThat(preferences.findById(ids.film()).orElseThrow().getDefaultEditionId()).isEqualTo(ids.edition());
        });
    }
}
