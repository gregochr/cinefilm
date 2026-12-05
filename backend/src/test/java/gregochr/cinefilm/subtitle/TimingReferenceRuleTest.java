package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.opensubtitles.OpenSubtitlesReference;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReferenceRepository.ReferenceFacts;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesResult;
import gregochr.cinefilm.subtitle.ForcedSized.Facts;
import gregochr.cinefilm.subtitle.TimingReferenceRule.FileFacts;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** The rules of phase 3c-1, row by row: which editions qualify, which files may be a reference, when it is usable. */
class TimingReferenceRuleTest {

    private static final long RUNTIME = 100 * 60_000L;
    private static final FileFacts GOOD = new FileFacts(20, false, false);

    private static boolean qualifies(List<FileFacts> files, boolean playsEmbedded, long runtime, int parts) {
        return TimingReferenceRule.qualifies(files, playsEmbedded, runtime, parts, Facts.NONE);
    }

    @Test
    void anEditionWithOneFileOfTwentyLinesNoTrackAndARuntimeQualifies() {
        assertThat(qualifies(List.of(GOOD), false, RUNTIME, 1)).isTrue();
    }

    @Test
    void anEditionWithNoFileTheTimingCheckCoversDoesNotQualify() {
        assertThat(qualifies(List.of(), false, RUNTIME, 1)).isFalse();
    }

    @Test
    void theFileNeedsAtLeastEightCuesAndFewerThanThreeHundred() {
        assertThat(qualifies(List.of(new FileFacts(7, false, false)), false, RUNTIME, 1)).isFalse();
        assertThat(qualifies(List.of(new FileFacts(8, false, false)), false, RUNTIME, 1)).isTrue();
        assertThat(qualifies(List.of(new FileFacts(299, false, false)), false, RUNTIME, 1)).isTrue();
        assertThat(qualifies(List.of(new FileFacts(300, false, false)), false, RUNTIME, 1)).isFalse();
    }

    @Test
    void aFileTheOwnerVerifiedKeepsTheEditionOut() {
        assertThat(qualifies(List.of(GOOD, new FileFacts(20, true, false)), false, RUNTIME, 1)).isFalse();
        assertThat(qualifies(List.of(new FileFacts(20, true, false)), false, RUNTIME, 1)).isFalse();
    }

    @Test
    void anEditionThatPlaysItsEmbeddedForcedTrackDoesNotQualify() {
        assertThat(qualifies(List.of(GOOD), true, RUNTIME, 1)).isFalse();
    }

    @Test
    void anUnknownRuntimeKeepsTheEditionOutAndOneMillisecondQualifies() {
        assertThat(qualifies(List.of(GOOD), false, 0, 1)).isFalse();
        assertThat(qualifies(List.of(GOOD), false, 1, 1)).isTrue();
    }

    @Test
    void aSplitEditionQualifiesOnlyWhenEveryFileIsTimedForTheWholeEdition() {
        FileFacts whole = new FileFacts(20, false, true);

        assertThat(qualifies(List.of(whole), false, RUNTIME, 2)).isTrue();
        assertThat(qualifies(List.of(whole, new FileFacts(20, false, true)), false, RUNTIME, 3)).isTrue();
        assertThat(qualifies(List.of(GOOD), false, RUNTIME, 2)).isFalse();
        assertThat(qualifies(List.of(whole, GOOD), false, RUNTIME, 2)).isFalse();
    }

    private static OpenSubtitlesResult withFps(Double fps) {
        return new OpenSubtitlesResult(1, 2, "Release", fps, 10, false, false, null, null);
    }

    @Test
    void aFileOfAnUnknownOrAboutTwentyThreeNineSevenSixFrameRateMayBeUsed() {
        assertThat(TimingReferenceRule.plausibleFps(withFps(null))).isTrue();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.976))).isTrue();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.98))).isTrue();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.967))).isTrue();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.966))).isTrue();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.986))).isTrue();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.985))).isTrue();
    }

    @Test
    void aFileOfAnyOtherKnownFrameRateIsLeftOut() {
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.96))).isFalse();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.965))).isFalse();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.987))).isFalse();
        assertThat(TimingReferenceRule.plausibleFps(withFps(23.99))).isFalse();
        assertThat(TimingReferenceRule.plausibleFps(withFps(24.0))).isFalse();
        assertThat(TimingReferenceRule.plausibleFps(withFps(25.0))).isFalse();
        assertThat(TimingReferenceRule.plausibleFps(withFps(29.97))).isFalse();
    }

    @Test
    void aReferenceNeedsThreeHundredLines() {
        assertThat(TimingReferenceRule.usable(299, RUNTIME, RUNTIME, null, Facts.NONE)).isFalse();
        assertThat(TimingReferenceRule.usable(300, RUNTIME, RUNTIME, null, Facts.NONE)).isTrue();
        assertThat(TimingReferenceRule.usable(301, RUNTIME, RUNTIME, null, Facts.NONE)).isTrue();
    }

    @Test
    void theLastCueMustEndBeforeTheRuntimePlusSixtySeconds() {
        assertThat(TimingReferenceRule.usable(300, RUNTIME + 59_999, RUNTIME, null, Facts.NONE)).isTrue();
        assertThat(TimingReferenceRule.usable(300, RUNTIME + 60_000, RUNTIME, null, Facts.NONE)).isFalse();
        assertThat(TimingReferenceRule.usable(300, RUNTIME + 60_001, RUNTIME, null, Facts.NONE)).isFalse();
    }

    @Test
    void whenCreditsWereFoundTheLastCueMustEndAfterTheCreditsStartLessTenMinutes() {
        long credits = 95 * 60_000L;
        long limit = credits - 10 * 60_000L;

        assertThat(TimingReferenceRule.usable(300, limit - 1, RUNTIME, credits, Facts.NONE)).isFalse();
        assertThat(TimingReferenceRule.usable(300, limit, RUNTIME, credits, Facts.NONE)).isFalse();
        assertThat(TimingReferenceRule.usable(300, limit + 1, RUNTIME, credits, Facts.NONE)).isTrue();
    }

    @Test
    void whenCreditsWereNotFoundAShortEndingIsNotJudged() {
        assertThat(TimingReferenceRule.usable(300, 1_000, RUNTIME, null, Facts.NONE)).isTrue();
    }

    private static TimingFit.Result fit(int matched, int served, int offsetMs) {
        return new TimingFit.Result(TimingFit.Verdict.CHECK, offsetMs, 0, matched, served, 0, List.of());
    }

    @Test
    void aReferenceMatchingThirtyPercentOfTheLinesStopsTheWalkAndTwoOfTenDoesNot() {
        assertThat(TimingReferenceRule.matches(fit(3, 10, 0))).isTrue();
        assertThat(TimingReferenceRule.matches(fit(2, 10, 0))).isFalse();
        assertThat(TimingReferenceRule.matches(fit(30, 100, 0))).isTrue();
        assertThat(TimingReferenceRule.matches(fit(29, 100, 0))).isFalse();
    }

    @Test
    void aFileTooShortToFitNeverMatches() {
        assertThat(TimingReferenceRule.matches(fit(0, 0, 0))).isFalse();
        assertThat(TimingReferenceRule.matches(fit(7, 7, 0))).isFalse();
        assertThat(TimingReferenceRule.matches(fit(8, 8, 0))).isTrue();
        assertThat(TimingReferenceRule.matches(new TimingFit.Result(TimingFit.Verdict.TOO_FEW, 0, 1, 10, 10, 0,
            List.of()))).isFalse();
    }

    @Test
    void aBestOffsetFurtherThanThirtySecondsEitherWayIsAnotherCutAndDoesNotStopTheWalk() {
        assertThat(TimingReferenceRule.matches(fit(10, 10, 30_000))).isTrue();
        assertThat(TimingReferenceRule.matches(fit(10, 10, -30_000))).isTrue();
        assertThat(TimingReferenceRule.matches(fit(10, 10, 30_001))).isFalse();
        assertThat(TimingReferenceRule.matches(fit(10, 10, -30_001))).isFalse();
    }

    private static OpenSubtitlesResult result(long fileId, boolean impaired) {
        return new OpenSubtitlesResult(fileId - 1000, fileId, "Film.Extended." + fileId, 23.976, 10, false, impaired,
            null, null);
    }

    @Test
    void theCandidatesAreSingleFilesOfAPlausibleRateWithAHearingImpairedFileStrictlyLast() {
        String json = OpenSubtitlesResult.listToJson(List.of(result(1001, true), result(1002, false),
            new OpenSubtitlesResult(3, 1003, "Fast", 25.0, 10, false, false, null, null),
            new OpenSubtitlesResult(4, 1004, "Discs", 23.976, 10, false, false, null, null, 2)));

        assertThat(TimingReferenceRule.candidates(json, "Extended Edition")).extracting(OpenSubtitlesResult::fileId)
            .containsExactly(1002L, 1001L);
    }

    private static ReferenceFacts facts(long fileId, int cues, Long lastCueEndMs) {
        return new ReferenceFacts(fileId, 1L, "tt1", fileId, "Release " + fileId, cues, lastCueEndMs, null);
    }

    @Test
    void theUsableReferencesAreTheStoredUsableOnesInCandidateOrderAndOneWithNoLastCueEndIsNever() {
        List<OpenSubtitlesResult> candidates = List.of(result(1001, false), result(1002, false), result(1003, false),
            result(1004, false), result(1005, false));
        Map<Long, ReferenceFacts> stored = Map.of(1001L, facts(1001, 299, 90_000L), 1003L, facts(1003, 300, 90_000L),
            1004L, facts(1004, 400, 90_000L), 1005L, facts(1005, 400, null));

        assertThat(TimingReferenceRule.usableReferences(candidates, stored, 90_000L, null, Facts.NONE))
            .extracting(ReferenceFacts::osFileId).containsExactly(1003L, 1004L);
        assertThat(TimingReferenceRule.usableReferences(candidates, stored, 20_000L, null, Facts.NONE)).isEmpty();
    }

    @Test
    void referencesAreTheStoredCandidatesInCandidateOrderThenOtherStoredFullFilesByFileId() {
        List<OpenSubtitlesResult> candidates = List.of(result(1003, false), result(1001, false), result(1002, false));
        Map<Long, ReferenceFacts> stored = Map.of(1001L, facts(1001, 10, 90_000L), 1003L, facts(1003, 300, null),
            1009L, facts(1009, 300, 90_000L), 1007L, facts(1007, 500, 90_000L), 1008L, facts(1008, 299, 90_000L));

        assertThat(TimingReferenceRule.references(candidates, stored, ReferenceFacts::cueCount, Facts.NONE))
            .extracting(ReferenceFacts::osFileId).containsExactly(1003L, 1001L, 1007L, 1009L);
    }

    @Test
    void withNoCandidatesTheReferencesAreTheStoredFilesOfThreeHundredLinesOrMore() {
        Map<Long, ReferenceFacts> stored = Map.of(1001L, facts(1001, 299, 90_000L), 1002L, facts(1002, 300, 90_000L));

        assertThat(TimingReferenceRule.references(List.of(), stored, ReferenceFacts::cueCount, Facts.NONE))
            .extracting(ReferenceFacts::osFileId).containsExactly(1002L);
        assertThat(TimingReferenceRule.usableReferences(List.of(), stored, 90_000L, null, Facts.NONE))
            .extracting(ReferenceFacts::osFileId).containsExactly(1002L);
    }

    @Test
    void aForcedSizedFileOfThreeHundredLinesOrMoreQualifiesAnEditionOnlyWhenTheFilmsFactsSayForced() {
        List<FileFacts> long312 = List.of(new FileFacts(312, false, false));
        List<FileFacts> long348 = List.of(new FileFacts(348, false, false));

        assertThat(TimingReferenceRule.qualifies(long312, false, RUNTIME, 1, GODFATHER)).isTrue();
        assertThat(TimingReferenceRule.qualifies(long312, false, RUNTIME, 1, Facts.NONE)).isFalse();
        assertThat(TimingReferenceRule.qualifies(long348, false, RUNTIME, 1, EQUALIZER)).isTrue();
        assertThat(TimingReferenceRule.qualifies(long348, false, RUNTIME, 1, Facts.NONE)).isFalse();
        assertThat(TimingReferenceRule.qualifies(List.of(new FileFacts(7, false, false)), false, RUNTIME, 1,
            GODFATHER)).isFalse();
    }

    /** The Godfather Part II: English, with Italian spoken, 195 minutes. */
    private static final Facts GODFATHER = new Facts(195 * 60_000L, "en", List.of("en", "it"));
    /** The Equalizer 3: English, with Italian and Portuguese spoken, 109 minutes. */
    private static final Facts EQUALIZER = new Facts(109 * 60_000L, "en", List.of("en", "it", "pt"));

    @Test
    void twoForcedSizedSiblingsOfAGodfatherLikeFilmAreNotFullReferencesButAreWithNoFacts() {
        long end = 195 * 60_000L;
        List<OpenSubtitlesResult> candidates = List.of(result(1001, false), result(1002, false));
        Map<Long, ReferenceFacts> stored = Map.of(1001L, facts(1001, 308, end), 1002L, facts(1002, 312, end),
            1003L, facts(1003, 316, end));

        assertThat(TimingReferenceRule.usableReferences(candidates, stored, end, null, GODFATHER)).isEmpty();
        assertThat(TimingReferenceRule.references(candidates, stored, ReferenceFacts::cueCount, GODFATHER))
            .extracting(ReferenceFacts::osFileId).containsExactly(1001L, 1002L);
        assertThat(TimingReferenceRule.usableReferences(candidates, stored, end, null, Facts.NONE))
            .extracting(ReferenceFacts::osFileId).containsExactly(1001L, 1002L, 1003L);
        assertThat(TimingReferenceRule.references(candidates, stored, ReferenceFacts::cueCount, Facts.NONE))
            .extracting(ReferenceFacts::osFileId).containsExactly(1001L, 1002L, 1003L);
    }

    @Test
    void anEqualizerLikeFileOfThreeHundredFortyEightLinesIsNotAFullReferenceUnlessNothingIsKnown() {
        long end = 109 * 60_000L;
        Map<Long, ReferenceFacts> stored = Map.of(1001L, facts(1001, 348, end), 1002L, facts(1002, 900, end));

        assertThat(TimingReferenceRule.references(List.of(), stored, ReferenceFacts::cueCount, EQUALIZER))
            .extracting(ReferenceFacts::osFileId).containsExactly(1002L);
        assertThat(TimingReferenceRule.references(List.of(), stored, ReferenceFacts::cueCount, Facts.NONE))
            .extracting(ReferenceFacts::osFileId).containsExactly(1001L, 1002L);
        assertThat(TimingReferenceRule.usable(348, end, end, null, EQUALIZER)).isFalse();
        assertThat(TimingReferenceRule.usable(348, end, end, null, Facts.NONE)).isTrue();
        assertThat(TimingReferenceRule.usable(reference(348, end), end, null, EQUALIZER)).isFalse();
        assertThat(TimingReferenceRule.usable(reference(348, end), end, null, Facts.NONE)).isTrue();
    }

    private static OpenSubtitlesReference reference(int cues, Long lastCueEndMs) {
        OpenSubtitlesReference reference = new OpenSubtitlesReference();
        reference.setCueCount(cues);
        reference.setLastCueEndMs(lastCueEndMs);
        reference.setCuesText(SrtParser.format(List.of(new SubtitleCue(1_000, 2_000, "a"),
            new SubtitleCue(9_000, 90_500, "b"), new SubtitleCue(5_000, 6_000, "c"))));
        return reference;
    }

    @Test
    void aStoredReferencesLastCueEndIsTheKeptFigureOrElseWorkedOutFromItsText() {
        assertThat(TimingReferenceRule.lastCueEnd(reference(300, 123_456L))).isEqualTo(123_456L);
        assertThat(TimingReferenceRule.lastCueEnd(reference(300, null))).isEqualTo(90_500L);
    }

    @Test
    void aStoredReferenceIsJudgedOnItsKeptFigureAndAnOlderRowOnItsText() {
        assertThat(TimingReferenceRule.usable(reference(300, 90_500L), 90_000L, null, Facts.NONE)).isTrue();
        assertThat(TimingReferenceRule.usable(reference(300, null), 90_000L, null, Facts.NONE)).isTrue();
        assertThat(TimingReferenceRule.usable(reference(300, null), 30_000L, null, Facts.NONE)).isFalse();
        assertThat(TimingReferenceRule.usable(reference(0, 90_500L), 90_000L, null, Facts.NONE)).isFalse();
    }
}
