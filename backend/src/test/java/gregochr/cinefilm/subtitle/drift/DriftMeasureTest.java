package gregochr.cinefilm.subtitle.drift;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.function.BiFunction;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * The frozen drift measure on hand-built speech maps. Cue i sits (as the server plays it) so that at k it lands at
 * (i + 1) * 300 s with the stated length, far enough apart that a cue never finds another cue's speech inside the
 * +-2 s search. Expected values were also computed with the kit's {@code drift.py} on the same inputs.
 */
class DriftMeasureTest {

    private static final long SPACING = 300_000;
    private static final double SLOW = DriftDirection.SLOW_TO_FAST.k();
    private static final double FAST = DriftDirection.FAST_TO_SLOW.k();

    private static SpeechStretch foreign(long start, long end) {
        return new SpeechStretch(start, end, 0.9, 0.05, 0.1);
    }

    private static SpeechStretch english(long start, long end) {
        return new SpeechStretch(start, end, 0.9, 0.95, 0.1);
    }

    private static long landing(int index) {
        return SPACING * (index + 1);
    }

    /** Cues that land at their {@link #landing} time and length once multiplied by k. */
    private static List<CueSpan> cues(int count, double k, long length) {
        List<CueSpan> cues = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            cues.add(new CueSpan(Math.round(landing(i) / k), Math.round((landing(i) + length) / k)));
        }
        return cues;
    }

    private static List<SpeechStretch> map(int count, BiFunction<Integer, Long, List<SpeechStretch>> perCue) {
        List<SpeechStretch> stretches = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            stretches.addAll(perCue.apply(i, landing(i)));
        }
        return stretches;
    }

    /** Foreign speech of 1000 ms starting {@code from} ms after each cue's landing time, which is 1000 ms long. */
    private static DriftResult oneSecondCues(double k, long offset, long from) {
        return DriftMeasure.measure(cues(8, k, 1000), offset,
            map(8, (i, s) -> List.of(foreign(s + from, s + from + 1000))));
    }

    @Test
    void sevenCuesAreNotMeasuredAndSaySo() {
        DriftResult result = DriftMeasure.measure(cues(7, SLOW, 1000), 0,
            map(7, (i, s) -> List.of(foreign(s, s + 1000))));

        assertThat(result).isEqualTo(DriftResult.NOT_MEASURED);
        assertThat(result.measured()).isFalse();
        assertThat(result.khat()).isNull();
        assertThat(result.flagged()).isFalse();
        assertThat(result.fKhat()).isZero();
    }

    @Test
    void eightCuesAreMeasured() {
        DriftResult result = oneSecondCues(SLOW, 0, 0);

        assertThat(result.measured()).isTrue();
        assertThat(result.fSlowToFast()).isEqualTo(1.0);
        assertThat(result.khat()).isEqualTo(DriftDirection.SLOW_TO_FAST);
        assertThat(result.flagged()).isTrue();
    }

    @Test
    void theFrozenConstantsAndFactors() {
        assertThat(DriftMeasure.F_MIN).isEqualTo(0.20);
        assertThat(DriftMeasure.GAIN_MIN).isEqualTo(0.12);
        assertThat(DriftMeasure.MIN_CUES).isEqualTo(8);
        assertThat(SLOW).isEqualTo(23.976 / 25);
        assertThat(FAST).isEqualTo(25 / 23.976);
    }

    /** Two foreign seconds in each 10 s cue: 2000 of 10000 ms. */
    private static DriftResult twoSecondsOfTen(double k, long length) {
        return DriftMeasure.measure(cues(8, k, length), 0,
            map(8, (i, s) -> List.of(foreign(s + 3000, s + 4000), foreign(s + 6000, s + 7000))));
    }

    @Test
    void fAtExactlyTheMinimumFlagsSlowToFast() {
        DriftResult result = twoSecondsOfTen(SLOW, 10_000);

        assertThat(result.fOne()).isZero();
        assertThat(result.fSlowToFast()).isEqualTo(0.2);
        assertThat(result.fFastToSlow()).isZero();
        assertThat(result.khat()).isEqualTo(DriftDirection.SLOW_TO_FAST);
        assertThat(result.fKhat()).isEqualTo(0.2);
        assertThat(result.flagged()).isTrue();
    }

    @Test
    void fJustUnderTheMinimumIsNotFlagged() {
        DriftResult result = twoSecondsOfTen(SLOW, 10_050);

        assertThat(result.fSlowToFast()).isEqualTo(1600.0 / 8040);
        assertThat(result.fSlowToFast()).isLessThan(DriftMeasure.F_MIN);
        assertThat(result.fOne()).isZero();
        assertThat(result.khat()).isEqualTo(DriftDirection.SLOW_TO_FAST);
        assertThat(result.flagged()).isFalse();
    }

    @Test
    void fastToSlowIsFoundAndFlaggedTheOtherWay() {
        DriftResult result = twoSecondsOfTen(FAST, 10_000);

        assertThat(result.fOne()).isZero();
        assertThat(result.fSlowToFast()).isZero();
        assertThat(result.fFastToSlow()).isEqualTo(0.2);
        assertThat(result.khat()).isEqualTo(DriftDirection.FAST_TO_SLOW);
        assertThat(result.fKhat()).isEqualTo(0.2);
        assertThat(result.flagged()).isTrue();
    }

    @Test
    void fastToSlowJustUnderTheMinimumIsNotFlagged() {
        DriftResult result = twoSecondsOfTen(FAST, 10_050);

        assertThat(result.fFastToSlow()).isEqualTo(1600.0 / 8040);
        assertThat(result.khat()).isEqualTo(DriftDirection.FAST_TO_SLOW);
        assertThat(result.flagged()).isFalse();
    }

    @Test
    void withNoSpeechAtAllEveryFIsZeroAndSlowToFastWinsTheTie() {
        DriftResult result = DriftMeasure.measure(cues(8, 1.0, 1000), 0, List.of());

        assertThat(result.measured()).isTrue();
        assertThat(result.fOne()).isZero();
        assertThat(result.fSlowToFast()).isZero();
        assertThat(result.fFastToSlow()).isZero();
        assertThat(result.khat()).isEqualTo(DriftDirection.SLOW_TO_FAST);
        assertThat(result.flagged()).isFalse();
    }

    /**
     * Cue length 10 s landing at k; foreign speech of {@code atOne} ms inside the cue as it stands at k = 1 and
     * {@code atK} ms inside it as it stands at k, each starting 3 s into the cue.
     */
    private static DriftResult withGain(long atOne, long atK) {
        List<CueSpan> cues = new ArrayList<>();
        List<SpeechStretch> stretches = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            long start = Math.round(landing(i) / SLOW);
            cues.add(new CueSpan(start, Math.round((landing(i) + 10_000) / SLOW)));
            stretches.add(foreign(start + 3000, start + 3000 + atOne));
            stretches.add(foreign(landing(i) + 3000, landing(i) + 3000 + atK));
        }
        return DriftMeasure.measure(cues, 0, stretches);
    }

    @Test
    void aGainJustUnderTheMinimumIsNotFlagged() {
        DriftResult result = withGain(1000, 2160);

        assertThat(result.fOne()).isEqualTo(0.09673939103332534);
        assertThat(result.fSlowToFast()).isEqualTo(0.216);
        assertThat(result.fSlowToFast()).isGreaterThan(DriftMeasure.F_MIN);
        assertThat(result.fSlowToFast() - result.fOne()).isLessThan(DriftMeasure.GAIN_MIN);
        assertThat(result.flagged()).isFalse();
    }

    @Test
    void aGainJustOverTheMinimumIsFlagged() {
        DriftResult result = withGain(1000, 2170);

        assertThat(result.fOne()).isEqualTo(0.09673939103332534);
        assertThat(result.fSlowToFast()).isEqualTo(0.217);
        assertThat(result.fSlowToFast() - result.fOne()).isGreaterThanOrEqualTo(DriftMeasure.GAIN_MIN);
        assertThat(result.flagged()).isTrue();
    }

    @ParameterizedTest
    @CsvSource({
        "500, 2500, 1.0",
        "500, 2600, 0.9",
        "500, -1500, 1.0",
        "500, -1600, 0.9",
        "0, 2000, 1.0",
        "0, 2100, 0.9",
        "0, -2000, 1.0",
        "0, -2100, 0.9",
        "-700, 1300, 1.0",
        "-700, 1400, 0.9",
        "-700, -2700, 1.0",
        "-700, -2800, 0.9",
    })
    void theBestOffsetIsFoundAtBothEndsOfTheSearchAndNotOutsideIt(long offset, long from, double share) {
        assertThat(oneSecondCues(1.0, offset, from).fOne()).isEqualTo(share);
    }

    @ParameterizedTest
    @CsvSource({
        "25, 2020, 1.0",
        "25, 2030, 0.99",
        "-25, -2020, 1.0",
        "-25, -2030, 0.99",
        "35, 2040, 1.0",
        "35, 2050, 0.99",
    })
    void theOffsetIsRoundedToABinHalfToEven(long offset, long from, double share) {
        assertThat(oneSecondCues(1.0, offset, from).fOne()).isEqualTo(share);
    }

    @Test
    void aCueStartOnAHalfBinRoundsUpToTheNextBin() {
        List<CueSpan> cues = new ArrayList<>();
        List<SpeechStretch> stretches = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            cues.add(new CueSpan(landing(i) + 15, landing(i) + 1015));
            stretches.add(foreign(landing(i) + 20, landing(i) + 1020));
        }

        assertThat(DriftMeasure.measure(cues, 0, stretches).fOne()).isEqualTo(1.0);
    }

    @Test
    void aCueThatEndsWhereItStartsStillCountsOneBin() {
        List<CueSpan> cues = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            cues.add(new CueSpan(landing(i), landing(i)));
        }

        DriftResult result = DriftMeasure.measure(cues, 0, map(8, (i, s) -> List.of(foreign(s, s + 1000))));

        assertThat(result.fOne()).isEqualTo(1.0);
    }

    @ParameterizedTest
    @CsvSource({
        "1000, 0.9, 0.05, 0.1, 1.0",
        "999, 0.9, 0.05, 0.1, 0.0",
        "1001, 0.9, 0.05, 0.1, 1.0",
        "1000, 0.5, 0.05, 0.1, 1.0",
        "1000, 0.4999, 0.05, 0.1, 0.0",
        "1000, , 0.05, 0.1, 1.0",
        "1000, 0.9, 0.05, 0.6, 1.0",
        "1000, 0.9, 0.05, 0.6000001, 0.0",
        "1000, 0.9, 0.05, , 1.0",
        "1000, 0.9, , 0.1, 0.0",
        "1000, 0.9, 0.15, 0.1, 1.0",
        "1000, 0.9, 0.1500001, 0.1, 0.0",
        "1000, 0.9, 0.3, 0.1, 0.0",
        "1000, 0.9, 0.69, 0.1, 0.0",
        "1000, 0.9, 0.7, 0.1, 0.0",
        "1000, 0.9, 0.95, 0.1, 0.0",
    })
    void aStretchCountsAsForeignSpeechOnlyByTheKitsLabelRules(long length, Double vad, Double english, Double noSpeech,
            double share) {
        List<SpeechStretch> stretches =
            map(8, (i, s) -> List.of(new SpeechStretch(s, s + length, vad, english, noSpeech)));

        DriftResult result = DriftMeasure.measure(cues(8, SLOW, 1000), 0, stretches);

        assertThat(result.fSlowToFast()).isEqualTo(share);
    }

    @Test
    void englishSpeechCountsAgainstAnOffsetButNotAsForeign() {
        // an English stretch starts where the foreign one is cut in half: the later stretch overwrites the earlier
        List<SpeechStretch> stretches = map(8, (i, s) -> List.of(foreign(s, s + 1000), english(s + 500, s + 1500)));

        DriftResult result = DriftMeasure.measure(cues(8, SLOW, 1000), 0, stretches);

        assertThat(result.fSlowToFast()).isEqualTo(0.5);
    }

    @Test
    void aStretchWithNoLengthChangesNothing() {
        DriftResult result = DriftMeasure.measure(cues(8, 1.0, 1000), 0,
            map(8, (i, s) -> List.of(foreign(s, s), foreign(s + 5000, s + 6000))));

        assertThat(result.fOne()).isZero();
    }

    @Test
    void cuesBeforeTheMapStartAndAfterItsEndAreClamped() {
        List<CueSpan> cues = new ArrayList<>();
        List<SpeechStretch> stretches = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            cues.add(new CueSpan(i * 10_000L, i * 10_000L + 1000));
            stretches.add(foreign(i * 10_000L, i * 10_000L + 1000));
        }
        cues.add(new CueSpan(80_000, 81_000));

        DriftResult result = DriftMeasure.measure(cues, 0, stretches);

        assertThat(result.fOne()).isEqualTo(800.0 / 900);
    }

    /** f(1) when two groups of cues hear foreign speech at two offsets with equal foreign minus English. */
    private static double tie(long positionP, long positionQ) {
        // P: cues 0-3 hear foreign (pb 400, pf 400). Q: cues 4-8 foreign, cue 9 English (pb 400, pf 500).
        List<SpeechStretch> stretches = map(12, (i, s) -> {
            if (i < 4) {
                return List.of(foreign(s + positionP, s + positionP + 1000));
            }
            if (i < 9) {
                return List.of(foreign(s + positionQ, s + positionQ + 1000));
            }
            return i == 9 ? List.of(english(s + positionQ, s + positionQ + 1000)) : List.<SpeechStretch>of();
        });
        return DriftMeasure.measure(cues(12, 1.0, 1000), 0, stretches).fOne();
    }

    @Test
    void equalScoresAtEqualDistancesGoToTheEarlierOffset() {
        assertThat(tie(-1000, 1000)).isEqualTo(400.0 / 1200);
        assertThat(tie(1000, -1000)).isEqualTo(500.0 / 1200);
    }

    @Test
    void equalScoresGoToTheOffsetNearerZero() {
        assertThat(tie(-1500, 500)).isEqualTo(500.0 / 1200);
        assertThat(tie(500, -1500)).isEqualTo(400.0 / 1200);
    }

    @Test
    void theOffsetIsChosenOnForeignMinusEnglishNotOnForeignAlone() {
        // P at -1 s: 4 cues foreign (400). Q at +1 s: 6 cues foreign, 3 English (pb 300, pf 600): P wins on pb.
        List<SpeechStretch> stretches = map(13, (i, s) -> {
            if (i < 4) {
                return List.of(foreign(s - 1000, s));
            }
            return List.of(i < 10 ? foreign(s + 1000, s + 2000) : english(s + 1000, s + 2000));
        });

        assertThat(DriftMeasure.measure(cues(13, 1.0, 1000), 0, stretches).fOne()).isEqualTo(400.0 / 1300);
    }

    @ParameterizedTest
    @CsvSource({
        "0.7, 400",
        "0.6999, 600",
        "0.95, 400",
    })
    void aStretchIsEnglishAtExactlyTheHighBandAndDecidesTheOffsetThroughForeignMinusEnglish(double english,
            long chosenForeign) {
        // P at -1 s: 4 cues foreign (pb 400). Q at +1 s: 6 cues foreign and 3 cues with a stretch of this p(en).
        // English (>= 0.7) makes Q's pb 300, so P wins; neutral leaves Q's pb 600, so Q wins (pf 600).
        List<SpeechStretch> stretches = map(13, (i, s) -> {
            if (i < 4) {
                return List.of(foreign(s - 1000, s));
            }
            SpeechStretch q = new SpeechStretch(s + 1000, s + 2000, 0.9, english, 0.1);
            return List.of(i < 10 ? foreign(s + 1000, s + 2000) : q);
        });

        double share = DriftMeasure.measure(cues(13, 1.0, 1000), 0, stretches).fOne();

        assertThat(share).isEqualTo(chosenForeign / 1300.0);
    }

    @Test
    void aGainExactlyAtTheMinimumIsFlagged() {
        // f(1) = 1040 / 8000 = 0.13 and f(k-hat) = 1918 / 7672 = 0.25; in doubles 0.25 - 0.13 is exactly 0.12.
        List<CueSpan> cues = new ArrayList<>();
        List<SpeechStretch> stretches = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            long start = landing(i);
            cues.add(new CueSpan(start, start + 10_000));
            stretches.add(foreign(start + 3000, start + 4300));
            long bin = (long) Math.floor(Math.rint(start * SLOW) / 10 + 0.5);
            long length = i < 6 ? 2400 : 2390;
            stretches.add(foreign(10 * (bin + 300), 10 * (bin + 300) + length));
        }

        DriftResult result = DriftMeasure.measure(cues, 0, stretches);

        assertThat(result.fOne()).isEqualTo(0.13);
        assertThat(result.fSlowToFast()).isEqualTo(0.25);
        assertThat(result.fSlowToFast() - result.fOne()).isEqualTo(DriftMeasure.GAIN_MIN);
        assertThat(result.flagged()).isTrue();
    }

    @Test
    void aPlateauOfFourGridStepsGivesTheLowerMiddleOffset() {
        // e: foreign 1300 ms holds the 1 s cue for offsets 0, 100, 200, 300 ms (pb 100); c and d cancel in pb but c's
        // foreign grows 10 bins per step, so pf shows the offset taken: 100 ms (330 of 900), not 200 ms (360 of 900).
        List<SpeechStretch> stretches = map(9, (i, s) -> {
            if (i < 3) {
                return List.of(foreign(s, s + 1300));
            }
            return List.of(i < 6 ? foreign(s + 1000, s + 3000) : english(s + 1000, s + 3000));
        });

        assertThat(DriftMeasure.measure(cues(9, 1.0, 1000), 0, stretches).fOne()).isEqualTo(330.0 / 900);
    }

    @Test
    void aPlateauOfEqualScoresGivesItsMiddleOffset() {
        // e: constant foreign cover (pb 100) across the whole search; c and d cancel in pb but c's foreign grows with
        // the offset, so pf shows which offset of the plateau was taken: the middle, +1 s from c = 1 s.
        List<SpeechStretch> stretches = map(9, (i, s) -> {
            if (i < 3) {
                return List.of(foreign(s - 1500, s + 4500));
            }
            return List.of(i < 6 ? foreign(s + 1000, s + 3000) : english(s + 1000, s + 3000));
        });

        assertThat(DriftMeasure.measure(cues(9, 1.0, 1000), 1000, stretches).fOne()).isEqualTo(600.0 / 900);
    }
}
