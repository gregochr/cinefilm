package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** The classification against the truth, at the exact edges of each tolerance. */
class ReplayOutcomeTest {

    private static final long TRUTH = 100_000;

    @Test
    void theTolerancesAreTwentySecondsEarlyAndThirtyLate() {
        assertThat(ReplayOutcome.EARLY_TOLERANCE_MS).isEqualTo(20_000);
        assertThat(ReplayOutcome.LATE_TOLERANCE_MS).isEqualTo(30_000);
    }

    @Test
    void aStartMoreThanTwentySecondsBeforeTheTruthIsInTheStory() {
        assertThat(ReplayOutcome.classify(79_999L, TRUTH)).isEqualTo(ReplayOutcome.IN_STORY);
        assertThat(ReplayOutcome.classify(0L, TRUTH)).isEqualTo(ReplayOutcome.IN_STORY);
    }

    @Test
    void aStartFromTwentySecondsBeforeToThirtySecondsAfterTheTruthIsOnTime() {
        assertThat(ReplayOutcome.classify(80_000L, TRUTH)).isEqualTo(ReplayOutcome.ON_TIME);
        assertThat(ReplayOutcome.classify(80_001L, TRUTH)).isEqualTo(ReplayOutcome.ON_TIME);
        assertThat(ReplayOutcome.classify(TRUTH, TRUTH)).isEqualTo(ReplayOutcome.ON_TIME);
        assertThat(ReplayOutcome.classify(129_999L, TRUTH)).isEqualTo(ReplayOutcome.ON_TIME);
        assertThat(ReplayOutcome.classify(130_000L, TRUTH)).isEqualTo(ReplayOutcome.ON_TIME);
    }

    @Test
    void aStartMoreThanThirtySecondsAfterTheTruthIsLate() {
        assertThat(ReplayOutcome.classify(130_001L, TRUTH)).isEqualTo(ReplayOutcome.LATE);
    }

    @Test
    void nothingFoundIsMissedOnAFilmWithCreditsAndFineOnOneWithout() {
        assertThat(ReplayOutcome.classify(null, TRUTH)).isEqualTo(ReplayOutcome.MISSED);
        assertThat(ReplayOutcome.classify(null, 0L)).isEqualTo(ReplayOutcome.MISSED);
        assertThat(ReplayOutcome.classify(null, null)).isEqualTo(ReplayOutcome.NONE_OK);
    }

    @Test
    void anythingFoundOnAFilmWithNoCreditsIsInTheStory() {
        assertThat(ReplayOutcome.classify(0L, null)).isEqualTo(ReplayOutcome.IN_STORY);
        assertThat(ReplayOutcome.classify(5_000_000L, null)).isEqualTo(ReplayOutcome.IN_STORY);
    }

    @Test
    void aTruthAtTheStartOfTheFileHasNoRoomBeforeIt() {
        assertThat(ReplayOutcome.classify(0L, 0L)).isEqualTo(ReplayOutcome.ON_TIME);
        assertThat(ReplayOutcome.classify(29_999L, 0L)).isEqualTo(ReplayOutcome.ON_TIME);
        assertThat(ReplayOutcome.classify(30_000L, 0L)).isEqualTo(ReplayOutcome.ON_TIME);
        assertThat(ReplayOutcome.classify(30_001L, 0L)).isEqualTo(ReplayOutcome.LATE);
    }
}
