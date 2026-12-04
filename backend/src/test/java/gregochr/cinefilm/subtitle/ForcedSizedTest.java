package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.subtitle.ForcedSized.Facts;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The forced-sized test, over the films of the 2026-11-26 production queries. The plan gives each film's line count and
 * lines a minute but not its runtime: each runtime here is the one that gives the plan's rate (to the plan's rounding).
 */
class ForcedSizedTest {

    private static final long MINUTE_MS = 60_000L;

    private static Facts facts(long minutes, String original, String... spoken) {
        return new Facts(minutes * MINUTE_MS, original, List.of(spoken));
    }

    private static Edition edition(long minutes) {
        Edition edition = new Edition();
        edition.setRuntimeMs(minutes * MINUTE_MS);
        return edition;
    }

    @Test
    void aFileOfUnderThreeHundredLinesIsForcedSizedWhateverIsKnownOfTheFilm() {
        assertThat(ForcedSized.isForcedSized(299, Facts.NONE)).isTrue();
        assertThat(ForcedSized.isForcedSized(0, Facts.NONE)).isTrue();
        assertThat(ForcedSized.isForcedSized(299, facts(100, "ko", "ko"))).isTrue();
    }

    @Test
    void threeHundredLinesIsTheEdgeWhereTheFactsStartToMatter() {
        Facts english = facts(100, "en", "en", "it");

        assertThat(ForcedSized.isForcedSized(299, Facts.NONE)).isTrue();
        assertThat(ForcedSized.isForcedSized(300, Facts.NONE)).isFalse();
        assertThat(ForcedSized.isForcedSized(300, english)).isTrue();
    }

    @Test
    void fourAndAHalfLinesAMinuteIsTheMostAndMoreIsFull() {
        Facts english = facts(100, "en", "en", "it");

        assertThat(ForcedSized.isForcedSized(450, english)).isTrue();
        assertThat(ForcedSized.isForcedSized(451, english)).isFalse();
        // 4.6 a minute over 100 minutes
        assertThat(ForcedSized.isForcedSized(460, english)).isFalse();
    }

    @Test
    void aFilmWhoseSpokenLanguagesAreEnglishOnlyHasNoLongForcedFiles() {
        assertThat(ForcedSized.isForcedSized(320, facts(100, "en", "en"))).isFalse();
    }

    @Test
    void aFilmWhoseOnlySpokenLanguageIsForeignButOriginalIsEnglishCounts() {
        assertThat(ForcedSized.isForcedSized(320, facts(100, "en", "it"))).isTrue();
    }

    @Test
    void aForeignOriginalFilmIsNeverForcedSizedAtThreeHundredLinesOrMore() {
        assertThat(ForcedSized.isForcedSized(320, facts(100, "ko", "ko", "en"))).isFalse();
    }

    @Test
    void aFilmWithNoRuntimeOrNoLanguagesIsNotForcedSizedAtThreeHundredLinesOrMore() {
        assertThat(ForcedSized.isForcedSized(320, facts(0, "en", "en", "it"))).isFalse();
        assertThat(ForcedSized.isForcedSized(320, new Facts(100 * MINUTE_MS, "en", List.of()))).isFalse();
        assertThat(ForcedSized.isForcedSized(320, new Facts(100 * MINUTE_MS, null, List.of("en", "it")))).isFalse();
    }

    @Test
    void theFactsTakeTheLongestEditionsRuntimeAndNormaliseTheLanguages() {
        Facts built = Facts.of("EN", "en, it,xx1,en", List.of(edition(100), edition(120), edition(0)));

        assertThat(built).isEqualTo(facts(120, "en", "en", "it"));
    }

    @Test
    void theFactsOfAFilmWithNoEditionsOrLanguagesAreEmpty() {
        assertThat(Facts.of(null, null, List.of())).isEqualTo(new Facts(0, null, List.of()));
    }

    @Test
    void theLongestEditionsRuntimeJudgesAFileTheSameForEveryEdition() {
        // 520 lines: 5.2 a minute over a 100-minute cut, but 4.33 over the 120-minute one the film is judged by.
        Facts built = Facts.of("en", "en,it", List.of(edition(100), edition(120)));

        assertThat(ForcedSized.isForcedSized(520, built)).isTrue();
    }

    @Test
    void theGodfatherPartIIIsForcedSizedAtEachOfItsThreeFiles() {
        Facts godfather = facts(195, "en", "en", "it", "la");

        assertThat(List.of(300, 308, 312)).allMatch(lines -> ForcedSized.isForcedSized(lines, godfather));
    }

    @Test
    void theFilmsWhoseLongForcedFilesAreAcceptedAre() {
        assertThat(ForcedSized.isForcedSized(340, facts(131, "en", "en", "so"))).isTrue();
        assertThat(ForcedSized.isForcedSized(433, facts(101, "en", "en", "zh", "cmn"))).isTrue();
        assertThat(ForcedSized.isForcedSized(348, facts(109, "en", "en", "it", "pt"))).isTrue();
    }

    @Test
    void theFilmsWhoseLongFilesAreFullSubtitlesAreTurnedDown() {
        // Moana: English only on TMDB.
        assertThat(ForcedSized.isForcedSized(323, facts(104, "en", "en"))).isFalse();
        // Dense files: Willy Wonka, The Holdovers, 28 Years Later, The Revenant (the plan gives no spoken lists for
        // them; a foreign spoken language is given to the Revenant, whose file is dense, to test the density alone).
        assertThat(ForcedSized.isForcedSized(1_579, facts(100, "en", "en"))).isFalse();
        assertThat(ForcedSized.isForcedSized(2_489, facts(133, "en", "en"))).isFalse();
        assertThat(ForcedSized.isForcedSized(1_108, facts(109, "en", "en"))).isFalse();
        assertThat(ForcedSized.isForcedSized(834, facts(157, "en", "en", "fr"))).isFalse();
    }

    @Test
    void theForeignLanguageFilmsStayFull() {
        assertThat(ForcedSized.isForcedSized(441, facts(105, "zh", "zh"))).isFalse();
        assertThat(ForcedSized.isForcedSized(515, facts(99, "fr", "fr", "en"))).isFalse();
        assertThat(ForcedSized.isForcedSized(490, facts(99, "zh", "zh", "en"))).isFalse();
    }
}
