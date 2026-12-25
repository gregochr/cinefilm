package gregochr.cinefilm;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.SignInLog;
import gregochr.cinefilm.auth.SignInRegistry;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.health.PlaybackHealthRepository;
import gregochr.cinefilm.people.PeopleService;
import gregochr.cinefilm.playback.PlaybackDtos.PreferencesRequest;
import gregochr.cinefilm.playback.PlaybackService;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.playback.PreferencesService;
import gregochr.cinefilm.transcode.SessionManager;
import java.time.Clock;
import java.util.Set;
import java.util.concurrent.BrokenBarrierException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A viewer removed while a write of theirs is half done, with real transactions on two threads: the write holds their
 * progress row and goes on to make their first choice for another film, which needs their account to be there still.
 * The removal waits, neither fails and nothing of theirs is left. Shared by the H2 test and the PostgreSQL one.
 */
public record RemovalRace(PeopleService people, AppUserRepository users, FilmRepository films,
                          PlaybackStateRepository states, UserFilmChoiceRepository choices, PlaybackService playback,
                          PreferencesService choosing, TransactionTemplate transaction, BeanFactory beans) {

    private Film saved(String title) {
        Film film = film(null, title, 2000, NOW);
        edition(film, null, "Theatrical", 100 * MIN, null);
        return films.saveAndFlush(film);
    }

    /** Runs the race, over films and a viewer of its own, which it removes. */
    public void run() throws Exception {
        Film first = saved("Half watched");
        Film second = saved("Just chosen");
        long viewer = people.create("Removed mid-write", null).person().id();
        long edition = first.getEditions().get(0).getId();
        playback.reportProgress(viewer, edition, 5 * MIN);
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch goOn = new CountDownLatch(1);
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            Future<?> writing = threads.submit(() -> transaction.executeWithoutResult(status -> {
                assertThat(states.findForUpdate(viewer, edition)).isPresent();
                locked.countDown();
                await(goOn);
                choosing.update(viewer, second.getId(), new PreferencesRequest(null, "480p", null, null));
            }));
            try {
                assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
                Future<?> removing = threads.submit(() -> people.delete(viewer));
                assertThatThrownBy(() -> removing.get(300, TimeUnit.MILLISECONDS))
                    .isInstanceOf(TimeoutException.class);
                goOn.countDown();
                writing.get(10, TimeUnit.SECONDS);
                removing.get(10, TimeUnit.SECONDS);
            } finally {
                goOn.countDown();
            }
        }
        try {
            assertThat(users.existsById(viewer)).isFalse();
            assertThat(states.findById(new PlaybackState.Key(viewer, edition))).isEmpty();
            assertThat(choices.findById(new UserFilmChoice.Key(viewer, second.getId()))).isEmpty();
        } finally {
            films.deleteById(first.getId());
            films.deleteById(second.getId());
        }
    }

    /**
     * The one order that can deadlock: the viewer has a choice about a film and no progress in it, and their first
     * report inserts the progress row, which locks their account, as the removal takes the choice. Whichever the
     * database stops, the viewer is gone, and only the report may fail. For PostgreSQL only: H2 takes no lock on the
     * account when a row referring to it is inserted.
     */
    public void runAgainstAFirstReport() throws Exception {
        Film film = saved("Only chosen");
        long edition = film.getEditions().get(0).getId();
        long viewer = people.create("Removed mid-report", null).person().id();
        choosing.update(viewer, film.getId(), new PreferencesRequest(null, "480p", null, null));
        CountDownLatch inserted = new CountDownLatch(1);
        CountDownLatch goOn = new CountDownLatch(1);
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            AtomicReference<Future<?>> writing = new AtomicReference<>();
            // Run once the viewer is disabled and before their rows are removed.
            PeopleService removal = withEnding(() -> {
                writing.set(threads.submit(() -> transaction.executeWithoutResult(status -> {
                    states.insertIfAbsent(viewer, edition);
                    inserted.countDown();
                    await(goOn);
                    playback.reportProgress(viewer, edition, 6 * MIN);
                })));
                await(inserted);
            });
            try {
                Future<?> removing = threads.submit(() -> removal.delete(viewer));
                assertThatThrownBy(() -> removing.get(300, TimeUnit.MILLISECONDS))
                    .isInstanceOf(TimeoutException.class);
                goOn.countDown();
                removing.get(20, TimeUnit.SECONDS);
                try {
                    writing.get().get(20, TimeUnit.SECONDS);
                } catch (ExecutionException e) {
                    assertThat(e).hasCauseInstanceOf(PessimisticLockingFailureException.class);
                }
            } finally {
                goOn.countDown();
            }
        }
        try {
            assertThat(users.existsById(viewer)).isFalse();
            assertThat(states.findById(new PlaybackState.Key(viewer, edition))).isEmpty();
            assertThat(choices.findById(new UserFilmChoice.Key(viewer, film.getId()))).isEmpty();
        } finally {
            films.deleteById(film.getId());
        }
    }

    /** Two removals of one viewer that have both disabled them before either removes a row: neither fails. */
    public void runTwoRemovals() throws Exception {
        CyclicBarrier both = new CyclicBarrier(2);
        PeopleService meeting = withEnding(() -> {
            try {
                both.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException | BrokenBarrierException | TimeoutException e) {
                throw new IllegalStateException(e);
            }
        });
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            for (int pair = 0; pair < 20; pair++) {
                long viewer = people.create("Removed twice " + pair, null).person().id();
                Future<?> first = threads.submit(() -> meeting.delete(viewer));
                Future<?> second = threads.submit(() -> meeting.delete(viewer));
                first.get(20, TimeUnit.SECONDS);
                second.get(20, TimeUnit.SECONDS);
                assertThat(users.existsById(viewer)).isFalse();
            }
        }
    }

    /** A new password while a disabling is not yet committed waits for it, and keeps it. */
    public void runTwoChanges() throws Exception {
        long viewer = people.create("Changed twice", null).person().id();
        CountDownLatch disabled = new CountDownLatch(1);
        CountDownLatch goOn = new CountDownLatch(1);
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            Future<?> disabling = threads.submit(() -> transaction.executeWithoutResult(status -> {
                people.disable(viewer);
                disabled.countDown();
                await(goOn);
            }));
            try {
                await(disabled);
                Future<?> resetting = threads.submit(() -> people.resetPassword(viewer));
                assertThatThrownBy(() -> resetting.get(500, TimeUnit.MILLISECONDS))
                    .isInstanceOf(TimeoutException.class);
                goOn.countDown();
                disabling.get(10, TimeUnit.SECONDS);
                resetting.get(10, TimeUnit.SECONDS);
            } finally {
                goOn.countDown();
            }
        }
        try {
            AppUser after = users.findById(viewer).orElseThrow();
            assertThat(after.isDisabled()).isTrue();
            assertThat(after.getSignInVersion()).isEqualTo(2);
        } finally {
            users.deleteById(viewer);
        }
    }

    // The service as built, but running ending where it would end the viewer's streaming sessions.
    private PeopleService withEnding(Runnable ending) {
        SessionManager sessions = mock(SessionManager.class);
        // A removal ends them before its rows and after: ending is run at the first only.
        Set<String> seen = ConcurrentHashMap.newKeySet();
        doAnswer(call -> {
            if (seen.add(Thread.currentThread().threadId() + ":" + call.getArgument(0))) {
                ending.run();
            }
            return null;
        }).when(sessions).endUser(anyLong(), anyLong());
        return new PeopleService(users, beans.getBean(PasswordEncoder.class), beans.getBean(SignInRegistry.class),
            sessions, states, choices, beans.getBean(PlaybackHealthRepository.class), transaction,
            beans.getBean(Clock.class), beans.getBean(SignInLog.class));
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(10, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }
}
