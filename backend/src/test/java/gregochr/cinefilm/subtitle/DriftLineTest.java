package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.subtitle.SubtitleDtos.DriftDto;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The Admin's drift line: when it shows, which way and how far, and why a flag is not corrected. */
class DriftLineTest {

    private static final double SLOW = 23.976 / 25;
    private static final double FAST = 25 / 23.976;

    /** A forced download stated for 25 fps on a 25 fps film (k 1), flagged {@code factor}, cues not rewritten. */
    private static SubtitleSidecar flagged(double factor) {
        SubtitleSidecar row = new SubtitleSidecar();
        row.setOrigin(SubtitleSidecar.Origin.OPENSUBTITLES);
        row.setKind(SubtitleKind.FORCED);
        row.setTimedFps(25.0);
        row.setRetime(RetimeChoice.AUTO);
        row.setDriftPlayedK(1.0);
        row.setDriftK(factor);
        return row;
    }

    private static DriftDto line(SubtitleSidecar row, DriftMode mode) {
        return DriftLine.of(row, 25.0, mode);
    }

    @Test
    void aRowWithNoFlagHasNoLine() {
        SubtitleSidecar row = flagged(SLOW);
        row.setDriftK(null);

        assertThat(line(row, DriftMode.AUTO)).isNull();
    }

    @Test
    void anOwnersFileAndAFullDownloadHaveNoLine() {
        SubtitleSidecar file = flagged(SLOW);
        file.setOrigin(SubtitleSidecar.Origin.FILE);
        SubtitleSidecar full = flagged(SLOW);
        full.setKind(SubtitleKind.FULL);

        assertThat(line(file, DriftMode.AUTO)).isNull();
        assertThat(line(full, DriftMode.AUTO)).isNull();
    }

    @Test
    void aFileThatPlaysSlowIsSaidToPlaySlowAndAFastOneFast() {
        assertThat(line(flagged(SLOW), DriftMode.AUTO).direction()).isEqualTo("SLOW");
        assertThat(line(flagged(FAST), DriftMode.AUTO).direction()).isEqualTo("FAST");
    }

    @Test
    void theRealFactorsAreFourPercentEitherWay() {
        assertThat(line(flagged(SLOW), DriftMode.AUTO).percent()).isEqualTo(4);
        assertThat(line(flagged(FAST), DriftMode.AUTO).percent()).isEqualTo(4);
    }

    @ParameterizedTest
    @CsvSource({"0.9549, 5", "0.955, 5", "0.9551, 4", "1.044, 4", "1.045, 5", "1.0451, 5", "0.9, 10", "1.1, 10"})
    void thePercentIsRoundedToAWholeNumberWithHalvesUp(double factor, int percent) {
        assertThat(line(flagged(factor), DriftMode.AUTO).percent()).isEqualTo(percent);
    }

    @Test
    void aRowWhoseCuesAreTheFixIsCorrectedWithNoReason() {
        SubtitleSidecar row = flagged(SLOW);
        row.setRetimedBy(SLOW);

        DriftDto dto = line(row, DriftMode.AUTO);

        assertThat(dto).isEqualTo(new DriftDto("SLOW", 4, true, null));
    }

    @Test
    void aCorrectedRowTheOwnerUndidIsUndoneNotCorrected() {
        SubtitleSidecar row = flagged(SLOW);
        row.setRetimedBy(SLOW);
        row.setDrift(DriftChoice.OFF);

        assertThat(line(row, DriftMode.AUTO)).isEqualTo(new DriftDto("SLOW", 4, false, "UNDONE"));
    }

    @Test
    void whenTheSwitchIsNotAutoTheReasonIsReportOnly() {
        assertThat(line(flagged(SLOW), DriftMode.REPORT)).isEqualTo(new DriftDto("SLOW", 4, false, "REPORT_ONLY"));
        assertThat(line(flagged(SLOW), DriftMode.OFF).reason()).isEqualTo("REPORT_ONLY");
        assertThat(line(flagged(SLOW), null).reason()).isEqualTo("REPORT_ONLY");
    }

    @Test
    void anOwnerTimedRowIsNotCorrectedBecauseOfTheirTiming() {
        SubtitleSidecar nudged = flagged(SLOW);
        nudged.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        SubtitleSidecar verified = flagged(SLOW);
        verified.setOwnerVerifiedAt(Instant.parse("2026-12-01T00:00:00Z"));
        SubtitleSidecar decidedOff = flagged(SLOW);
        decidedOff.setOwnerVerifiedAt(Instant.parse("2026-12-01T00:00:00Z"));
        decidedOff.setRetime(RetimeChoice.OFF);

        assertThat(line(nudged, DriftMode.AUTO).reason()).isEqualTo("YOUR_TIMING");
        assertThat(line(verified, DriftMode.AUTO).reason()).isEqualTo("YOUR_TIMING");
        assertThat(line(decidedOff, DriftMode.AUTO).reason()).isEqualTo("YOUR_TIMING");
    }

    @Test
    void aRowTheOwnerSetNotToRetimeIsNotCorrectedBecauseRetimeIsOff() {
        SubtitleSidecar row = flagged(SLOW);
        row.setRetime(RetimeChoice.OFF);

        assertThat(DriftLine.of(row, 25.0, DriftMode.AUTO)).isEqualTo(new DriftDto("SLOW", 4, false, "RETIME_OFF"));
    }

    @Test
    void aRowThatFitsAsItIsIsNotCorrectedBecauseItFits() {
        SubtitleSidecar row = flagged(SLOW);
        row.setRetime(RetimeChoice.OFF_FITS);

        assertThat(line(row, DriftMode.AUTO).reason()).isEqualTo("FITS_AS_IS");
    }

    @Test
    void anUndoneRowKeepsItsLineAndSaysSoWhateverElseHoldsOfIt() {
        SubtitleSidecar row = flagged(SLOW);
        row.setDrift(DriftChoice.OFF);
        row.setRetime(RetimeChoice.OFF);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);

        assertThat(line(row, DriftMode.REPORT)).isEqualTo(new DriftDto("SLOW", 4, false, "UNDONE"));
        assertThat(line(row, DriftMode.AUTO).reason()).isEqualTo("UNDONE");
    }

    @Test
    void aFlagMeasuredOnARetimedRowHasNoLineEvenWhenTheOwnerUndidIt() {
        SubtitleSidecar row = flagged(SLOW);
        row.setTimedFps(23.976);
        row.setDriftPlayedK(SLOW);
        assertThat(line(row, DriftMode.AUTO)).isNull();

        row.setDrift(DriftChoice.OFF);
        assertThat(line(row, DriftMode.AUTO)).isNull();
        assertThat(line(row, DriftMode.REPORT)).isNull();
    }

    @Test
    void anUndoneRowKeepsItsLineWhileItsFlagWasMeasuredAtOneEvenIfItNowPlaysAtAnotherK() {
        SubtitleSidecar row = flagged(SLOW);
        row.setDrift(DriftChoice.OFF);
        row.setTimedFps(23.976);

        assertThat(line(row, DriftMode.AUTO)).isEqualTo(new DriftDto("SLOW", 4, false, "UNDONE"));
    }

    @Test
    void anUndoneRowWhoseRetimeIsUndecidedAndPlayedKIsUnknownKeepsItsLine() {
        SubtitleSidecar row = flagged(SLOW);
        row.setDrift(DriftChoice.OFF);
        row.setRetime(null);
        row.setTimedFps(23.976);

        assertThat(line(row, DriftMode.AUTO)).isEqualTo(new DriftDto("SLOW", 4, false, "UNDONE"));
    }

    @Test
    void patriotsDayFlaggedAsPlayedAtTheFrameRateStepHasNoLine() {
        SubtitleSidecar row = flagged(SLOW);
        row.setTimedFps(23.976);
        row.setDriftPlayedK(SLOW);
        row.setRetimedBy(SLOW);

        assertThat(line(row, DriftMode.AUTO)).isNull();
        assertThat(line(row, DriftMode.REPORT)).isNull();
    }

    @Test
    void aFlagThatIsWaitingForTheRetimeIsPending() {
        assertThat(line(flagged(SLOW), DriftMode.AUTO)).isEqualTo(new DriftDto("SLOW", 4, false, "PENDING"));
    }

    @Test
    void aRowWhoseRetimeIsNotDecidedYetIsPendingWhileItsPlayedKStillMatches() {
        SubtitleSidecar row = flagged(SLOW);
        row.setRetime(null);

        assertThat(line(row, DriftMode.AUTO).reason()).isEqualTo("PENDING");
    }

    @Test
    void aFlagMeasuredAtOneOnARowThatNowPlaysAtAnotherKHasNoLine() {
        SubtitleSidecar row = flagged(SLOW);
        row.setTimedFps(23.976);

        assertThat(line(row, DriftMode.AUTO)).isNull();
    }

    @Test
    void aFlagOnARowWhoseRetimeIsUndecidedAndStatedKIsNotOneHasNoLine() {
        SubtitleSidecar row = flagged(SLOW);
        row.setRetime(null);
        row.setTimedFps(23.976);

        assertThat(line(row, DriftMode.AUTO)).isNull();
    }
}
