package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.TestData;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The waits, the counts they come from, what clears them and what bounds them, on a clock the test moves. */
class LoginThrottleTest {

    private static final String HERE = "203.0.113.1";
    private static final String THERE = "198.51.100.2";

    private final MovingClock clock = new MovingClock(TestData.NOW);

    private final LoginThrottle throttle = new LoginThrottle(clock);

    private void advance(Duration duration) {
        clock.advance(duration);
    }

    private static LoginThrottle.Attempt visitor(String name, String address) {
        return new LoginThrottle.Attempt(name, address, false, true);
    }

    private static LoginThrottle.Attempt owner(boolean trusted) {
        return new LoginThrottle.Attempt("owner", HERE, trusted, !trusted);
    }

    /** One try with a wrong password: empty when it was checked, else the wait it was given. */
    private Optional<Duration> fail(LoginThrottle.Attempt attempt) {
        LoginThrottle.Turn turn = throttle.admit(attempt);
        turn.release();
        return turn.retryAfter();
    }

    /** Fails {@code times} times, waiting out whatever is asked first. */
    private void failPatiently(LoginThrottle.Attempt attempt, int times) {
        for (int i = 0; i < times; i++) {
            Optional<Duration> wait = fail(attempt);
            if (wait.isPresent()) {
                advance(wait.get());
                assertThat(fail(attempt)).isEmpty();
            }
        }
    }

    @Test
    void fiveFailuresAreFreeAndTheSixthTryWaitsOneSecond() {
        for (int i = 0; i < 5; i++) {
            assertThat(fail(visitor("viewer", HERE))).isEmpty();
        }

        assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofSeconds(1));
        advance(Duration.ofMillis(999));
        assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofMillis(1));
        advance(Duration.ofMillis(1));
        assertThat(fail(visitor("viewer", HERE))).isEmpty();
    }

    @Test
    void eachFailureAfterThatDoublesTheWaitUpToOneMinute() {
        for (int i = 0; i < 5; i++) {
            fail(visitor("viewer", HERE));
        }

        List<Long> waits = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            Duration wait = fail(visitor("viewer", HERE)).orElseThrow();
            waits.add(wait.toSeconds());
            advance(wait);
            assertThat(fail(visitor("viewer", HERE))).isEmpty();
        }

        assertThat(waits).containsExactly(1L, 2L, 4L, 8L, 16L, 32L, 60L, 60L);
    }

    @Test
    void tryingWhileWaitingDoesNotMakeTheWaitLonger() {
        failPatiently(visitor("viewer", HERE), 5);
        for (int i = 0; i < 50; i++) {
            assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofSeconds(1));
        }

        advance(Duration.ofSeconds(1));

        assertThat(fail(visitor("viewer", HERE))).isEmpty();
    }

    @Test
    void aRightPasswordAfterTheWaitClearsTheCount() {
        failPatiently(visitor("viewer", HERE), 6);
        advance(Duration.ofSeconds(2));
        LoginThrottle.Turn turn = throttle.admit(visitor("viewer", HERE));
        assertThat(turn.retryAfter()).isEmpty();
        turn.succeeded();
        turn.release();

        for (int i = 0; i < 5; i++) {
            assertThat(fail(visitor("viewer", HERE))).isEmpty();
        }
        assertThat(throttle.counted()).isEqualTo(2);
    }

    @Test
    void anotherAddressHasItsOwnCountUntilTheNameHasTwentyFailures() {
        for (int address = 0; address < 4; address++) {
            for (int i = 0; i < 5; i++) {
                assertThat(fail(visitor("viewer", "192.0.2." + address))).isEmpty();
            }
        }

        assertThat(fail(visitor("viewer", THERE))).contains(Duration.ofSeconds(1));
        advance(Duration.ofSeconds(1));
        assertThat(fail(visitor("viewer", THERE))).isEmpty();
        assertThat(fail(visitor("viewer", "192.0.2.200"))).contains(Duration.ofSeconds(2));
        assertThat(fail(visitor("another", THERE))).isEmpty();
    }

    @Test
    void theWaitForTheNameAlsoStopsAtOneMinute() {
        for (int i = 0; i < 30; i++) {
            advance(Duration.ofMinutes(1));
            assertThat(fail(visitor("viewer", "192.0.2." + i))).isEmpty();
        }

        assertThat(fail(visitor("viewer", THERE))).contains(Duration.ofMinutes(1));
    }

    @Test
    void failuresOlderThanAnHourAreForgotten() {
        for (int i = 0; i < 5; i++) {
            fail(visitor("viewer", HERE));
        }
        advance(Duration.ofHours(1).minusMillis(1));
        assertThat(fail(visitor("viewer", HERE))).isEmpty();

        // The five from an hour ago go now; the one just made stays.
        advance(Duration.ofMillis(1));
        for (int i = 0; i < 4; i++) {
            assertThat(fail(visitor("viewer", HERE))).isEmpty();
        }
        assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofSeconds(1));
    }

    @Test
    void publicFailuresNamingTheOwnerNeverSlowATrustedSignIn() {
        for (int i = 0; i < 100; i++) {
            advance(Duration.ofSeconds(61));
            fail(owner(false));
        }
        assertThat(fail(owner(false))).isPresent();

        for (int i = 0; i < 5; i++) {
            assertThat(fail(owner(true))).isEmpty();
        }
        assertThat(fail(owner(true))).contains(Duration.ofSeconds(1));
    }

    @Test
    void trustedFailuresAreCountedForTheNameWhateverTheAddressAndApartFromPublicOnes() {
        for (int i = 0; i < 5; i++) {
            fail(new LoginThrottle.Attempt("viewer", "100.64.0." + i, true, true));
        }

        assertThat(fail(new LoginThrottle.Attempt("viewer", THERE, true, true))).isPresent();
        assertThat(fail(visitor("viewer", THERE))).isEmpty();
    }

    /** Fails {@code times} times for each of {@code names} names from one address: two counts a name. */
    private void flood(String prefix, int names, int times) {
        for (int i = 0; i < names; i++) {
            failPatiently(visitor(prefix + i, THERE), times);
            assertThat(throttle.counted()).isLessThanOrEqualTo(1000);
        }
    }

    @Test
    void aFloodOfNamesWithFewerFailuresPushesOutNeitherTheViewersCountNorTheMapPastTheLimit() {
        failPatiently(visitor("viewer", HERE), 8);

        flood("made-up-", 20_000, 1);

        assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofSeconds(8));
        assertThat(throttle.counted()).isEqualTo(1000);
    }

    @ParameterizedTest
    @CsvSource({"499,true", "500,false"})
    void aCountOfFiveIsPushedOutOnlyOnceTheMapIsFullOfCountsAsHigh(int names, boolean kept) {
        failPatiently(visitor("viewer", HERE), 5);

        flood("junk-", names, 5);

        assertThat(fail(visitor("viewer", HERE)).isPresent()).isEqualTo(kept);
    }

    @Test
    void ofEqualCountsTheOneThatFailedLongestAgoGoesFirst() {
        failPatiently(visitor("older", HERE), 5);
        advance(Duration.ofMillis(1));
        failPatiently(visitor("newer", HERE), 5);
        advance(Duration.ofMillis(1));
        flood("junk-", 498, 5);

        // One name more than fits: its two counts take the older name's two places.
        fail(visitor("last", THERE));

        assertThat(fail(visitor("newer", HERE))).isPresent();
        assertThat(fail(visitor("older", HERE))).isEmpty();
    }

    @Test
    void theCountsATryHasJustWrittenAreNeverTheOnesPushedOut() {
        flood("junk-", 500, 6);

        for (int i = 0; i < 5; i++) {
            assertThat(fail(visitor("viewer", HERE))).isEmpty();
            // Its counts are the smallest in the map, and each try leaves them one higher.
            assertThat(throttle.counted()).isEqualTo(1000);
        }

        assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofSeconds(1));
    }

    @Test
    void expiredCountsGoBeforeAnyLiveOneHoweverHighTheyWere() {
        // Six failures a name costs one second of waiting each, so these are all made in the first nine minutes.
        flood("old-", 499, 6);
        advance(Duration.ofMinutes(50));
        fail(visitor("viewer", HERE));
        advance(Duration.ofMinutes(10));

        for (int i = 0; i < 499; i++) {
            fail(visitor("fresh-" + i, THERE));
        }
        // Exactly the room the 499 expired names held: one more would push out the viewer, the oldest of equals.
        for (int i = 0; i < 4; i++) {
            assertThat(fail(visitor("viewer", HERE))).isEmpty();
        }

        // The viewer's one failure outlived 499 names' expired counts of 6, so this is the sixth try.
        assertThat(fail(visitor("viewer", HERE))).isPresent();
    }

    @ParameterizedTest
    @CsvSource(value = {"64,true", "63,false"})
    void onlyTheStartOfAnOverLongAddressIsKept(int shared, boolean sameCount) {
        String start = "a".repeat(shared);
        for (int i = 0; i < 5; i++) {
            fail(visitor("viewer", start + "x".repeat(200)));
        }

        assertThat(fail(visitor("viewer", start + "y")).isPresent()).isEqualTo(sameCount);
    }

    @Test
    void aMissingAddressIsCountedToo() {
        for (int i = 0; i < 5; i++) {
            fail(visitor("viewer", null));
        }

        assertThat(fail(visitor("viewer", null))).isPresent();
    }

    @Test
    void onlyFourHashChecksRunAtOnceAndATryTurnedAwayIsNotCounted() {
        List<LoginThrottle.Turn> held = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            held.add(throttle.admit(visitor("viewer-" + i, HERE)));
        }

        for (int i = 0; i < 10; i++) {
            assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofSeconds(1));
        }
        // The owner's password through the proxy costs no hash, so it is never turned away.
        assertThat(fail(owner(true))).isEmpty();
        held.get(0).release();
        held.get(0).release();
        assertThat(throttle.admit(visitor("viewer", HERE)).retryAfter()).isEmpty();
        assertThat(fail(visitor("viewer", HERE))).contains(Duration.ofSeconds(1));
        for (int i = 0; i < 4; i++) {
            held.get(1).release();
        }
        assertThat(fail(visitor("viewer", HERE))).isEmpty();
    }

    @Test
    void triesSentAtOnceCannotAllPassBeforeOneIsCounted() throws Exception {
        failPatiently(visitor("viewer", HERE), 5);
        advance(Duration.ofSeconds(1));
        CountDownLatch together = new CountDownLatch(1);
        try (ExecutorService pool = Executors.newFixedThreadPool(4)) {
            List<Future<Boolean>> tries = new ArrayList<>();
            for (int i = 0; i < 4; i++) {
                tries.add(pool.submit(() -> {
                    together.await();
                    return fail(visitor("viewer", HERE)).isEmpty();
                }));
            }
            together.countDown();

            int checked = 0;
            for (Future<Boolean> attempt : tries) {
                checked += attempt.get(10, TimeUnit.SECONDS) ? 1 : 0;
            }
            assertThat(checked).isEqualTo(1);
        }
    }

    @Test
    void aRefusedTryCannotBeMarkedAsSucceeded() {
        failPatiently(visitor("viewer", HERE), 5);

        LoginThrottle.Turn refused = throttle.admit(visitor("viewer", HERE));

        assertThatThrownBy(refused::succeeded).isInstanceOf(IllegalStateException.class);
    }
}
