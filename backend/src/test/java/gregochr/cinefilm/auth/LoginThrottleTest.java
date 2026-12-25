package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.TestData;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/** How long each source's next try waits, what is counted, and how many hash checks run at once. */
class LoginThrottleTest {

    private static final String HERE = "203.0.113.9";
    private static final String THERE = "198.51.100.7";

    private final MovingClock clock = new MovingClock(TestData.NOW);

    private final LoginThrottle throttle = new LoginThrottle(clock);

    private void advance(Duration duration) {
        clock.advance(duration);
    }

    /** A try with a wrong password: the wait it was told, or empty when it was let through. */
    private Optional<Duration> fail(String address, boolean trusted) {
        LoginThrottle.Turn turn = throttle.admit(address, trusted, true);
        turn.release();
        return turn.retryAfter();
    }

    private Optional<Duration> fail(String address) {
        return fail(address, false);
    }

    /** Fails {@code times} times, sitting out each wait. */
    private void failPatiently(String address, int times) {
        for (int i = 0; i < times; i++) {
            fail(address).ifPresent(wait -> {
                advance(wait);
                assertThat(fail(address)).isEmpty();
            });
        }
    }

    private static Duration seconds(int seconds) {
        return Duration.ofSeconds(seconds);
    }

    @Test
    void afterFiveFailuresEachWaitDoublesUpToAMinute() {
        for (int i = 0; i < 5; i++) {
            assertThat(fail(HERE)).isEmpty();
        }
        for (int wait : new int[] {1, 2, 4, 8, 16, 32, 60, 60, 60}) {
            assertThat(fail(HERE)).contains(seconds(wait));
            advance(seconds(wait).minusMillis(1));
            assertThat(fail(HERE)).contains(Duration.ofMillis(1));
            advance(Duration.ofMillis(1));
            assertThat(fail(HERE)).isEmpty();
        }
    }

    /** A try with the right password, which must be let through. */
    private void succeed(String address, boolean trusted) {
        LoginThrottle.Turn turn = throttle.admit(address, trusted, true);
        assertThat(turn.retryAfter()).isEmpty();
        turn.succeeded();
        turn.release();
    }

    @Test
    void aSuccessTakesBackOnlyItsOwnTry() {
        for (int i = 0; i < 4; i++) {
            fail(HERE);
        }

        succeed(HERE, false);

        assertThat(fail(HERE)).isEmpty();
        assertThat(fail(HERE)).contains(seconds(1));
    }

    @Test
    void aSuccessLeavesTheLatestFailureWhenItWas() {
        failPatiently(HERE, 4);
        advance(Duration.ofMinutes(59));

        succeed(HERE, false);
        assertThat(throttle.counted()).isEqualTo(1);
        advance(Duration.ofMinutes(1));

        // An hour after the fourth failure, not after the success.
        for (int i = 0; i < 5; i++) {
            assertThat(fail(HERE)).isEmpty();
        }
    }

    @Test
    void aSourceThatOnlyEverSucceedsIsNotCounted() {
        succeed(HERE, false);

        assertThat(throttle.counted()).isZero();
    }

    @Test
    void someoneWhoMistypesFiveTimesGetsInAfterTheWaitAndIsHeldNoLongerNextTime() {
        failPatiently(HERE, 5);
        assertThat(fail(HERE)).contains(seconds(1));
        advance(seconds(1));

        succeed(HERE, false);

        assertThat(fail(HERE)).isEmpty();
        assertThat(fail(HERE)).contains(seconds(2));
    }

    @ParameterizedTest
    @CsvSource({"true", "false"})
    void ofTwoTriesInFlightOneRightAndOneWrongExactlyOneFailureIsLeft(boolean rightWasFirst) {
        // Trusted owner tries cost no hash, so two of one source's can be in flight.
        LoginThrottle.Turn first = throttle.admit(HERE, true, false);
        advance(Duration.ofMillis(1));
        LoginThrottle.Turn second = throttle.admit(HERE, true, false);

        (rightWasFirst ? first : second).succeeded();

        for (int i = 0; i < 4; i++) {
            assertThat(fail(HERE, true)).isEmpty();
        }
        assertThat(fail(HERE, true)).contains(seconds(1));
    }

    @Test
    void aSuccessAfterTheCountHasGoneTakesBackNothing() {
        LoginThrottle.Turn slow = throttle.admit(HERE, false, true);
        advance(Duration.ofHours(1));
        fail(THERE);

        slow.succeeded();

        assertThat(throttle.counted()).isEqualTo(1);
    }

    @Test
    void theWaitStaysAtAMinuteHoweverManyFailures() {
        failPatiently(HERE, 80);

        assertThat(fail(HERE)).contains(seconds(60));
    }

    @Test
    void theCountLastsUntilAnHourAfterTheLatestFailure() {
        failPatiently(HERE, 5);
        advance(Duration.ofHours(1).minusMillis(1));
        assertThat(fail(HERE)).isEmpty();
        assertThat(fail(HERE)).contains(seconds(2));

        advance(Duration.ofHours(1));

        for (int i = 0; i < 5; i++) {
            assertThat(fail(HERE)).isEmpty();
        }
    }

    @Test
    void oneSourcesFailuresDelayNoOtherSourceAndPublicOnesDelayNoTrustedTry() {
        failPatiently(HERE, 12);

        assertThat(fail(HERE)).isPresent();
        assertThat(fail(THERE)).isEmpty();
        assertThat(fail(HERE, true)).isEmpty();
        assertThat(fail(THERE, true)).isEmpty();
    }

    @ParameterizedTest
    @CsvSource({
        // The same source: a public /64, and an IPv4-mapped address as its IPv4 one.
        "2001:db8:1:2::1, 2001:db8:1:2:ffff:ffff:ffff:fffe, false, true",
        "::ffff:203.0.113.9, 203.0.113.9, false, true",
        // Anything that is not an address is one source.
        "unknown, host.example.com, false, true",
        // A different source.
        "2001:db8:1:2::1, 2001:db8:1:3::1, false, false",
        "203.0.113.9, 203.0.113.8, false, false",
        "unknown, 203.0.113.9, false, false",
        // The owner's devices count one by one, though tailnet addresses share a /64.
        "fd7a:115c:a1e0::1, fd7a:115c:a1e0::2, true, false",
        "fd7a:115c:a1e0::1, FD7A:115C:A1E0:0:0:0:0:1, true, true"})
    void addressesAreGroupedBySource(String first, String second, boolean trusted, boolean same) {
        for (int i = 0; i < 5; i++) {
            fail(first, trusted);
        }

        assertThat(fail(second, trusted).isPresent()).isEqualTo(same);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"fe80::1%no-such-interface", "[", "1.2.3.4.5"})
    void anOddAddressIsCountedWithTheOtherUnreadableOnes(String address) {
        failPatiently("unknown", 5);

        assertThat(fail(address)).contains(seconds(1));
    }

    /** {@code times} failures from each of {@code sources} addresses. */
    private void flood(String prefix, int sources, int times) {
        for (int i = 0; i < sources; i++) {
            failPatiently(prefix + i / 250 + "." + i % 250, times);
            assertThat(throttle.counted()).isLessThanOrEqualTo(1000);
        }
    }

    @Test
    void theMapHoldsAThousandSourcesAndDropsTheFewestFailuresOldestFirst() {
        failPatiently(HERE, 5);
        failPatiently(THERE, 2);
        advance(Duration.ofMillis(1));
        flood("10.0.", 998, 2);
        assertThat(throttle.counted()).isEqualTo(1000);

        // One more: of the counts of two, the one that failed longest ago goes, and the five stays.
        fail("10.9.9.9");

        assertThat(throttle.counted()).isEqualTo(1000);
        assertThat(fail(HERE)).isPresent();
        for (int i = 0; i < 5; i++) {
            assertThat(fail(THERE)).isEmpty();
        }
    }

    @Test
    void theSourceJustWrittenIsNeverTheOneDroppedSoItsCountStillBuilds() {
        flood("10.0.", 1000, 2);

        for (int i = 0; i < 5; i++) {
            assertThat(fail(HERE)).isEmpty();
        }

        assertThat(fail(HERE)).contains(seconds(1));
    }

    @Test
    void expiredSourcesGoBeforeAnyLiveOne() {
        flood("10.0.", 999, 5);
        advance(Duration.ofMinutes(59));
        fail(HERE);
        advance(Duration.ofMinutes(1));

        fail(THERE);

        assertThat(throttle.counted()).isEqualTo(2);
    }

    @Test
    void aClockSetBackNeverMakesAWaitLongerThanItWas() {
        failPatiently(HERE, 5);

        advance(Duration.ofDays(-2));

        assertThat(fail(HERE)).contains(seconds(1));
        advance(seconds(1));
        assertThat(fail(HERE)).isEmpty();
    }

    @Test
    void aClockSetForwardOnlyShortensTheWait() {
        failPatiently(HERE, 11);

        advance(Duration.ofMinutes(5));

        assertThat(fail(HERE)).isEmpty();
    }

    @Test
    void onePublicSourceHasOneHashCheckRunningAndTheBusyTryIsNotCounted() {
        LoginThrottle.Turn running = throttle.admit(HERE, false, true);
        for (int i = 0; i < 10; i++) {
            assertThat(throttle.admit(HERE, false, true).retryAfter()).contains(seconds(1));
        }

        running.release();

        for (int i = 0; i < 4; i++) {
            assertThat(fail(HERE)).isEmpty();
        }
        assertThat(fail(HERE)).contains(seconds(1));
    }

    @Test
    void publicTriesHoldThreeHashChecksAtMostAndLeaveTheFourthToATrustedOne() {
        List<LoginThrottle.Turn> running = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            running.add(throttle.admit("192.0.2." + i, false, true));
        }
        assertThat(running).allSatisfy(turn -> assertThat(turn.retryAfter()).isEmpty());
        assertThat(throttle.admit(HERE, false, true).retryAfter()).contains(seconds(1));

        LoginThrottle.Turn trusted = throttle.admit(HERE, true, true);
        assertThat(trusted.retryAfter()).isEmpty();
        assertThat(throttle.admit(THERE, true, true).retryAfter()).contains(seconds(1));
        // A check that costs no hash needs no permit.
        assertThat(throttle.admit(THERE, true, false).retryAfter()).isEmpty();

        trusted.release();
        assertThat(throttle.admit(HERE, false, true).retryAfter()).contains(seconds(1));
        running.get(0).release();
        running.get(0).release();
        assertThat(throttle.admit(HERE, false, true).retryAfter()).isEmpty();
        assertThat(throttle.admit(THERE, false, true).retryAfter()).contains(seconds(1));
    }

    @Test
    void oneTrustedSourceHasOneHashCheckRunningToo() {
        LoginThrottle.Turn running = throttle.admit(HERE, true, true);

        assertThat(throttle.admit(HERE, true, true).retryAfter()).contains(seconds(1));
        // The owner's own tries cost no hash, and another device has its own.
        assertThat(throttle.admit(HERE, true, false).retryAfter()).isEmpty();
        assertThat(throttle.admit(THERE, true, true).retryAfter()).isEmpty();

        running.release();
        assertThat(throttle.admit(HERE, true, true).retryAfter()).isEmpty();
    }

    @Test
    void aRefusedTryCannotSucceed() {
        failPatiently(HERE, 5);
        LoginThrottle.Turn refused = throttle.admit(HERE, false, true);
        refused.release();

        assertThatThrownBy(refused::succeeded).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void aLockoutIsSaidToStartOnceHoweverManyTriesItRefusesAndAgainAfterTheCountHasGone() {
        failPatiently(HERE, 5);

        assertThat(throttle.admit(HERE, false, true).startsLockout()).isTrue();
        assertThat(throttle.admit(HERE, false, true).startsLockout()).isFalse();
        advance(seconds(1));
        LoginThrottle.Turn next = throttle.admit(HERE, false, true);
        assertThat(next.startsLockout()).isFalse();
        next.release();
        assertThat(throttle.admit(HERE, false, true).startsLockout()).isFalse();

        advance(Duration.ofHours(1));
        failPatiently(HERE, 5);
        assertThat(throttle.admit(HERE, false, true).startsLockout()).isTrue();
    }

    @Test
    void aTryRefusedBecauseTheChecksAreBusyIsNoLockout() {
        LoginThrottle.Turn running = throttle.admit(HERE, false, true);

        assertThat(throttle.admit(HERE, false, true).startsLockout()).isFalse();

        running.release();
    }
}
