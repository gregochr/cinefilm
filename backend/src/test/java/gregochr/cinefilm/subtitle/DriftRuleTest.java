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

    private static Double targetOf(double product) {
        SubtitleSidecar flagged = row(null, RetimeChoice.AUTO);
        flagged.setDriftPlayedK(1.0);
        flagged.setDriftK(product);
        return DriftRule.target(flagged);
    }

    @Test
    void aProductWithinOneNanoOfOneSnapsToExactlyOneAndOneBeyondItDoesNot() {
        // The snap is "the distance from 1 is under 1e-9", compared as doubles.
        assertThat(targetOf(1 + 0.9e-9)).isEqualTo(1.0);
        assertThat(targetOf(1 - 0.9e-9)).isEqualTo(1.0);
        assertThat(targetOf(1 + 1.1e-9)).isEqualTo(1 + 1.1e-9);
        assertThat(targetOf(1 - 1.1e-9)).isEqualTo(1 - 1.1e-9);
    }

    @Test
    void aProductOfOnePlusOrMinusOneNanoSitsOnTheEdgeAsTheDoublesFallAndTheSnapIsStrict() {
        // 1 + 1e-9 is held as 1.000000001, 1.00000008e-9 from 1: just over, so it stays. 1 - 1e-9 is held as
        // 0.999999999, 9.9999997e-10 from 1: just under, so it snaps.
        assertThat(targetOf(1 + 1e-9)).isEqualTo(1 + 1e-9);
        assertThat(targetOf(1 - 1e-9)).isEqualTo(1.0);
        assertThat(targetOf(Math.nextUp(1.0))).isEqualTo(1.0);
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
