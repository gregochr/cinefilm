package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import gregochr.cinefilm.TestData;
import jakarta.servlet.http.HttpSessionEvent;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.util.ReflectionTestUtils;

/** One session for a viewer, any number for the owner, kept current as sessions end and change their id. */
class SignInRegistryTest {

    private static final SignedInUser VIEWER = new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW);
    private static final SignedInUser OTHER = new SignedInUser(8, "other", Role.VIEWER, TestData.NOW);
    private static final SignedInUser OWNER = new SignedInUser(1, "owner", Role.OWNER, TestData.NOW);

    private final List<Object> published = new CopyOnWriteArrayList<>();
    private final ApplicationEventPublisher events = published::add;
    private final SignInRegistry registry = new SignInRegistry(events);

    private MockHttpSession register(SignedInUser user) {
        MockHttpSession session = new MockHttpSession();
        registry.register(user, session);
        return session;
    }

    @Test
    void aViewersNewSignInEndsTheirOlderOneAndNobodyElses() {
        MockHttpSession other = register(OTHER);
        MockHttpSession first = register(VIEWER);

        MockHttpSession second = register(VIEWER);

        assertThat(first.isInvalid()).isTrue();
        assertThat(second.isInvalid()).isFalse();
        assertThat(other.isInvalid()).isFalse();
        assertThat(registry.liveSessions(7)).isEqualTo(1);
        assertThat(registry.liveSessions(8)).isEqualTo(1);
    }

    @Test
    void theOwnerKeepsEverySession() {
        MockHttpSession first = register(OWNER);
        MockHttpSession second = register(OWNER);

        assertThat(first.isInvalid()).isFalse();
        assertThat(second.isInvalid()).isFalse();
        assertThat(registry.liveSessions(1)).isEqualTo(2);
    }

    @Test
    void endingEveryVersionEndsEverySessionOfThatUserAlone() {
        MockHttpSession first = register(OWNER);
        MockHttpSession second = register(OWNER);
        MockHttpSession viewer = register(VIEWER);

        registry.endOlder(1, Long.MAX_VALUE);

        assertThat(first.isInvalid()).isTrue();
        assertThat(second.isInvalid()).isTrue();
        assertThat(viewer.isInvalid()).isFalse();
        assertThat(registry.liveSessions(1)).isZero();
    }

    @Test
    void endingBelowAVersionLeavesTheSessionsMadeSince() {
        MockHttpSession older = register(new SignedInUser(1, "owner", Role.OWNER, TestData.NOW, 1));
        MockHttpSession atIt = register(new SignedInUser(1, "owner", Role.OWNER, TestData.NOW, 2));

        registry.endOlder(1, 2);

        assertThat(older.isInvalid()).isTrue();
        assertThat(atIt.isInvalid()).isFalse();
        assertThat(registry.liveSessions(1)).isEqualTo(1);
    }

    @Test
    void aSessionThatHasAlreadyEndedIsNoError() {
        MockHttpSession first = register(VIEWER);
        first.invalidate();

        assertThatCode(() -> register(VIEWER)).doesNotThrowAnyException();
        assertThat(registry.liveSessions(7)).isEqualTo(1);
    }

    @Test
    void aDestroyedSessionIsDropped() {
        MockHttpSession session = register(VIEWER);

        registry.sessionDestroyed(new HttpSessionEvent(session));

        assertThat(registry.liveSessions(7)).isZero();
    }

    @Test
    void aSessionThatChangesItsIdIsStillFoundByItsNewOne() {
        MockHttpSession session = register(VIEWER);
        String old = session.getId();
        session.changeSessionId();

        registry.sessionIdChanged(new HttpSessionEvent(session), old);
        registry.sessionDestroyed(new HttpSessionEvent(session));

        assertThat(registry.liveSessions(7)).isZero();
    }

    @Test
    void anIdChangeOfASessionThatNeverSignedInAddsNothing() {
        MockHttpSession session = new MockHttpSession();

        registry.sessionIdChanged(new HttpSessionEvent(session), "unheard-of");

        assertThat(registry.liveSessions(7)).isZero();
    }

    @Test
    void signInsAtTheSameInstantLeaveExactlyOneAlive() throws Exception {
        for (int round = 0; round < 200; round++) {
            List<MockHttpSession> sessions = List.of(new MockHttpSession(), new MockHttpSession());
            CountDownLatch together = new CountDownLatch(1);
            try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
                List<Future<?>> signIns = new ArrayList<>();
                for (MockHttpSession session : sessions) {
                    signIns.add(pool.submit(() -> {
                        together.await();
                        registry.register(VIEWER, session);
                        return null;
                    }));
                }
                together.countDown();
                for (Future<?> signIn : signIns) {
                    signIn.get(10, TimeUnit.SECONDS);
                }
            }

            assertThat(sessions).filteredOn(session -> !session.isInvalid()).hasSize(1);
            assertThat(registry.liveSessions(7)).isEqualTo(1);
        }
    }

    @Test
    void aViewersSignInAnnouncesThatEverythingUpToItsVersionIsOver() {
        register(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW, 3));

        assertThat(published).containsExactly(new SignInEnded(7, 4));
    }

    @Test
    void theOwnersSignInAnnouncesNothing() {
        register(OWNER);
        register(OWNER);

        assertThat(published).isEmpty();
    }

    @Test
    void aSignInThatWasItselfOvertakenAnnouncesNothing() {
        register(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW, 2));
        published.clear();

        register(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW, 1));

        assertThat(published).isEmpty();
    }

    @Test
    void theAnnouncementIsMadeOutsideTheLockAndAfterTheOlderSessionHasEnded() {
        MockHttpSession first = new MockHttpSession();
        SignInRegistry[] held = new SignInRegistry[1];
        List<Boolean> seen = new ArrayList<>();
        held[0] = new SignInRegistry(event -> {
            // Another thread can take the lock only if the publishing one does not hold it.
            try (ExecutorService other = Executors.newSingleThreadExecutor()) {
                assertThat(other.submit(() -> held[0].liveSessions(7))).succeedsWithin(Duration.ofSeconds(10));
            }
            seen.add(first.isInvalid());
        });
        held[0].register(VIEWER, first);

        held[0].register(VIEWER, new MockHttpSession());

        assertThat(seen).containsExactly(false, true);
    }

    @Test
    void aListenerThatFailsDoesNotFailTheSignIn() {
        SignInRegistry failing = new SignInRegistry(event -> {
            throw new IllegalStateException("listener");
        });

        assertThatCode(() -> failing.register(VIEWER, new MockHttpSession())).doesNotThrowAnyException();
        assertThat(failing.liveSessions(7)).isEqualTo(1);
    }

    private static AppUser stored(long version, boolean disabled) {
        AppUser user = new AppUser("viewer", Role.VIEWER, "{bcrypt}x", null, disabled, TestData.NOW);
        ReflectionTestUtils.setField(user, "id", 7L);
        ReflectionTestUtils.setField(user, "signInVersion", version);
        return user;
    }

    @Test
    void aSignInOvertakenWhileItWasBeingMadeIsEndedAndLeavesTheNewerOne() {
        MockHttpSession newer = register(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW, 2));

        MockHttpSession stale = register(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW, 1));

        assertThat(stale.isInvalid()).isTrue();
        assertThat(newer.isInvalid()).isFalse();
        assertThat(registry.liveSessions(7)).isEqualTo(1);
    }

    @Test
    void aViewerIsSignedInWhileASessionOfTheirPresentVersionIsUnderSevenDaysOld() {
        register(VIEWER);
        Instant week = TestData.NOW.plus(Duration.ofDays(7));

        assertThat(registry.isSignedIn(stored(0, false), week.minusMillis(1))).isTrue();
        assertThat(registry.isSignedIn(stored(0, false), week)).isFalse();
    }

    @Test
    void aViewerWithNoStandingSessionIsNotSignedIn() {
        assertThat(registry.isSignedIn(stored(0, false), TestData.NOW)).isFalse();
        register(VIEWER);

        assertThat(registry.isSignedIn(stored(1, false), TestData.NOW)).isFalse();
        assertThat(registry.isSignedIn(stored(0, true), TestData.NOW)).isFalse();
        register(OTHER);
        AppUser third = stored(0, false);
        ReflectionTestUtils.setField(third, "id", 9L);
        assertThat(registry.isSignedIn(third, TestData.NOW)).isFalse();
    }
}
