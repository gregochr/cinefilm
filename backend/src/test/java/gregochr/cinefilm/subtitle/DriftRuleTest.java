package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** The played k and the flag's target, as the drift check and the retime both read them. */
class DriftRuleTest {

    private static final double K = 23.976 / 25;
    private static final double SLOW = 23.976 / 25;

    private static SubtitleSidecar row(Double stated, RetimeChoice retime) {
        SubtitleSidecar row = new SubtitleSidecar();
        row.setTimedFps(stated);
        row.setRetime(retime);
        return row;
    }

    @Test
    void anAutoRowPlaysAtItsStatedK() {
        assertThat(DriftRule.playedK(row(23.976, RetimeChoice.AUTO), 25.0)).isEqualTo(K);
    }

    @Test
    void anOffOrOffFitsRowPlaysAtOneWhateverItsRates() {
        assertThat(DriftRule.playedK(row(23.976, RetimeChoice.OFF), 25.0)).isEqualTo(1.0);
        assertThat(DriftRule.playedK(row(23.976, RetimeChoice.OFF_FITS), 25.0)).isEqualTo(1.0);
    }

    @Test
    void anUnknownStatedOrFilmRatePlaysAtOne() {
        assertThat(DriftRule.playedK(row(null, RetimeChoice.AUTO), 25.0)).isEqualTo(1.0);
        assertThat(DriftRule.playedK(row(23.976, RetimeChoice.AUTO), null)).isEqualTo(1.0);
        assertThat(DriftRule.playedK(row(null, null), 25.0)).isEqualTo(1.0);
    }

    @Test
    void anUndecidedRowPlaysAtOneOnlyWhenItsStatedKIsOne() {
        assertThat(DriftRule.playedK(row(25.0, null), 25.0)).isEqualTo(1.0);
        assertThat(DriftRule.playedK(row(23.976, null), 25.0)).isNull();
    }

    @Test
    void theTargetIsThePlayedKTimesTheFactorAndNullWithoutAFlag() {
        SubtitleSidecar flagged = row(null, null);
        assertThat(DriftRule.target(flagged)).isNull();

        flagged.setDriftK(SLOW);
        assertThat(DriftRule.target(flagged)).isNull();

        flagged.setDriftPlayedK(K);
        assertThat(DriftRule.target(flagged)).isEqualTo(K * SLOW);
        flagged.setDriftK(null);
        assertThat(DriftRule.target(flagged)).isNull();
    }

    @Test
    void aFlagThatUndoesTheStatedKHasATargetOfExactlyOne() {
        SubtitleSidecar flagged = row(null, RetimeChoice.AUTO);
        flagged.setDriftPlayedK(K);
        flagged.setDriftK(25 / 23.976);
        assertThat(DriftRule.target(flagged)).isEqualTo(1.0);

        flagged.setDriftK(25 / 23.976 + 1e-6);
        assertThat(DriftRule.target(flagged)).isNotEqualTo(1.0);
    }

    @Test
    void aRowIsCorrectedOnlyWhenItsCuesWereScaledByExactlyTheTarget() {
        SubtitleSidecar flagged = row(null, RetimeChoice.AUTO);
        flagged.setDriftK(SLOW);
        flagged.setDriftPlayedK(1.0);
        assertThat(DriftRule.corrected(flagged)).isFalse();

        flagged.setRetimedBy(SLOW);
        assertThat(DriftRule.corrected(flagged)).isTrue();

        flagged.setRetimedBy(K);
        flagged.setDriftPlayedK(K);
        assertThat(DriftRule.corrected(flagged)).isFalse();
        flagged.setRetimedBy(K * SLOW);
        assertThat(DriftRule.corrected(flagged)).isTrue();

        flagged.setDriftK(null);
        assertThat(DriftRule.corrected(flagged)).isFalse();
    }

    @Test
    void aFlagWhoseTargetIsOneCountsAsCorrectedOnTheOriginalCuesAndNotOnCuesScaledByTheStatedK() {
        SubtitleSidecar flagged = row(23.976, RetimeChoice.AUTO);
        flagged.setDriftPlayedK(K);
        flagged.setDriftK(25 / 23.976);
        assertThat(DriftRule.corrected(flagged)).isTrue();

        flagged.setRetimedBy(K);
        assertThat(DriftRule.corrected(flagged)).isFalse();
    }

    @Test
    void aRowPlaysAtKWhenItsCuesWereScaledByItOrByNothingForOne() {
        SubtitleSidecar plain = row(null, null);
        assertThat(DriftRule.playsAt(plain, 1.0)).isTrue();
        assertThat(DriftRule.playsAt(plain, K)).isFalse();

        plain.setRetimedBy(K);
        assertThat(DriftRule.playsAt(plain, K)).isTrue();
        assertThat(DriftRule.playsAt(plain, 1.0)).isFalse();
    }
}
