package gregochr.cinefilm.credits;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;

class CreditsRulesTest {

    private static final CreditsRules RULES = CreditsRules.DEFAULTS;

    @Test
    void theFrameClassifierDefaultsAreVersionTwosValues() {
        assertThat(RULES.peakPercentile()).isEqualTo(0.995);
        assertThat(RULES.peakFloor()).isEqualTo(60);
        assertThat(RULES.darkFraction()).isEqualTo(0.15);
        assertThat(RULES.darkMinLuma()).isEqualTo(20);
        assertThat(RULES.brightFraction()).isEqualTo(0.65);
        assertThat(RULES.sharpEdgeFraction()).isEqualTo(0.5);
        assertThat(RULES.thinRunWidthFraction()).isEqualTo(0.06);
        assertThat(RULES.thinRunMinPx()).isEqualTo(4);
        assertThat(RULES.minRunsPerTextRow()).isEqualTo(3);
        assertThat(RULES.centralMarginFraction()).isEqualTo(0.15);
        assertThat(RULES.textLikeShare()).isEqualTo(0.3);
        assertThat(RULES.textLimitPercentile()).isEqualTo(0.999);
        assertThat(RULES.subtitleBandStart()).isEqualTo(0.7);
        assertThat(RULES.subtitleMinShare()).isEqualTo(0.8);
        assertThat(RULES.blackDarkShare()).isEqualTo(0.98);
        assertThat(RULES.textDarkShare()).isEqualTo(0.70);
        assertThat(RULES.textBrightMin()).isEqualTo(0.002);
        assertThat(RULES.textBrightMax()).isEqualTo(0.20);
    }

    @Test
    void theMotionAndFinderDefaultsAreVersionTwosValues() {
        assertThat(RULES.motionMinFrames()).isEqualTo(8);
        assertThat(RULES.motionMinNonPictureShare()).isEqualTo(0.8);
        assertThat(RULES.motionMinTextShare()).isEqualTo(0.3);
        assertThat(RULES.crawlMaxShiftShare()).isEqualTo(1.0 / 6);
        assertThat(RULES.crawlMatchMaxError()).isEqualTo(0.25);
        assertThat(RULES.crawlBetterThanStill()).isEqualTo(0.5);
        assertThat(RULES.crawlMinMovingShare()).isEqualTo(0.7);
        assertThat(RULES.crawlSteadyShare()).isEqualTo(0.8);
        assertThat(RULES.cardChangeDiffFraction()).isEqualTo(0.4);
        assertThat(RULES.cardChangeMinShare()).isEqualTo(0.001);
        assertThat(RULES.cardStillMaxShare()).isEqualTo(0.0005);
        assertThat(RULES.cardChangeTextShare()).isEqualTo(0.5);
        assertThat(RULES.cardMinChanges()).isEqualTo(2);
        assertThat(RULES.cardMinStillShare()).isEqualTo(0.5);
        assertThat(RULES.maxPictureGapMs()).isEqualTo(120_000L);
        assertThat(RULES.minRunMs()).isEqualTo(60_000L);
        assertThat(RULES.minTextMs()).isEqualTo(30_000L);
    }

    @Test
    void theVersionThreeShapesDefaultToVersionTwosBehaviour() {
        assertThat(RULES.crawlSteadyTolerancePx()).isEqualTo(1);
        assertThat(RULES.crawlAliasGuard()).isEqualTo(0.0);
        assertThat(RULES.motionFrameTextLimit()).isEqualTo(0);
        assertThat(RULES.cardFadePairs()).isEqualTo(1);
    }

    @Test
    void theMotionFrameTextLimitIsZeroOrOneAndTheFadePairsAreAtLeastOne() {
        assertThat(RULES.with("MOTION_FRAME_TEXT_LIMIT", "1").motionFrameTextLimit()).isEqualTo(1);
        assertThat(RULES.with("CARD_FADE_PAIRS", "3").cardFadePairs()).isEqualTo(3);
        assertThat(RULES.with("CRAWL_ALIAS_GUARD", "0.1").crawlAliasGuard()).isEqualTo(0.1);
        assertThat(RULES.with("CRAWL_STEADY_TOLERANCE_PX", "2").crawlSteadyTolerancePx()).isEqualTo(2);
        assertThatThrownBy(() -> RULES.with("MOTION_FRAME_TEXT_LIMIT", "2"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Tuning value MOTION_FRAME_TEXT_LIMIT needs 0 or 1, not '2'");
        assertThatThrownBy(() -> RULES.with("CARD_FADE_PAIRS", "0"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Tuning value CARD_FADE_PAIRS needs 1 or more, not '0'");
    }

    @Test
    void withChangesExactlyOneNamedValueOfEachKind() {
        assertThat(RULES.with("CRAWL_MATCH_MAX_ERROR", "0.3"))
            .isEqualTo(new CreditsRules(0.995, 60, 0.15, 20, 0.65, 0.5, 0.06, 4, 3, 0.15, 0.3, 0.999, 0.7, 0.8, 0.98,
                0.70, 0.002, 0.20, 8, 0.8, 0.3, 1.0 / 6, 0.3, 0.5, 0.7, 0.8, 0.4, 0.001, 0.0005, 0.5, 2, 0.5,
                120_000, 60_000, 30_000, 1, 0, 0, 1));
        assertThat(RULES.with("CARD_MIN_CHANGES", "3").cardMinChanges()).isEqualTo(3);
        assertThat(RULES.with("MIN_RUN_MS", "90000").minRunMs()).isEqualTo(90_000L);
        assertThat(RULES.with("MIN_RUN_MS", "90000").changes()).containsExactly("MIN_RUN_MS=90000");
    }

    @Test
    void anUnknownNameIsRefusedWithItsName() {
        assertThatThrownBy(() -> RULES.with("NOPE", "1")).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Unknown tuning value NOPE");
        assertThatThrownBy(() -> RULES.with("crawlMatchMaxError", "1")).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Unknown tuning value crawlMatchMaxError");
    }

    @Test
    void aValueThatIsNotANumberOfTheFieldsTypeIsRefused() {
        assertThatThrownBy(() -> RULES.with("CRAWL_MATCH_MAX_ERROR", "high"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Tuning value CRAWL_MATCH_MAX_ERROR needs a number, not 'high'");
        assertThatThrownBy(() -> RULES.with("CRAWL_MATCH_MAX_ERROR", "NaN"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Tuning value CRAWL_MATCH_MAX_ERROR needs a number, not 'NaN'");
        assertThatThrownBy(() -> RULES.with("CARD_MIN_CHANGES", "2.5"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Tuning value CARD_MIN_CHANGES needs a whole number, not '2.5'");
        assertThatThrownBy(() -> RULES.with("MIN_TEXT_MS", ""))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Tuning value MIN_TEXT_MS needs a whole number, not ''");
    }

    @Test
    void onlyPlainNonNegativeDecimalsAreAccepted() {
        for (String bad : List.of("-1", "-0.5", " 5", "5 ", "0.5f", "0.5d", "0x10", "1e3", "+1", ".5", "5.", "")) {
            assertThatThrownBy(() -> RULES.with("CRAWL_MATCH_MAX_ERROR", bad))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Tuning value CRAWL_MATCH_MAX_ERROR needs a number, not '" + bad + "'");
        }
        for (String bad : List.of("-1", " 5", "5 ", "5L", "0x10", "1e3", "+1", "99999999999999999999")) {
            assertThatThrownBy(() -> RULES.with("MIN_RUN_MS", bad)).isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Tuning value MIN_RUN_MS needs a whole number, not '" + bad + "'");
        }
        assertThatThrownBy(() -> RULES.with("CARD_MIN_CHANGES", "3000000000"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("Tuning value CARD_MIN_CHANGES needs a whole number, not '3000000000'");
        assertThat(RULES.with("CRAWL_MATCH_MAX_ERROR", "0.25")).isEqualTo(RULES);
        assertThat(RULES.with("MIN_RUN_MS", "60000")).isEqualTo(RULES);
    }

    @Test
    void describeListsEveryValueOnceInTheFixedOrder() {
        List<String> lines = List.of(RULES.describe().split("\n"));

        assertThat(lines).hasSize(39).doesNotHaveDuplicates();
        assertThat(lines.subList(0, 4)).containsExactly("PEAK_PERCENTILE=0.995", "PEAK_FLOOR=60",
            "DARK_FRACTION=0.15", "DARK_MIN_LUMA=20");
        assertThat(lines.get(22)).isEqualTo("CRAWL_MATCH_MAX_ERROR=0.25");
        assertThat(lines.subList(31, 39)).containsExactly("CARD_MIN_STILL_SHARE=0.5", "MAX_PICTURE_GAP_MS=120000",
            "MIN_RUN_MS=60000", "MIN_TEXT_MS=30000", "CRAWL_STEADY_TOLERANCE_PX=1", "CRAWL_ALIAS_GUARD=0.0",
            "MOTION_FRAME_TEXT_LIMIT=0", "CARD_FADE_PAIRS=1");
        assertThat(RULES.describe()).endsWith("\n");
    }

    @Test
    void describeShowsAChangedValueAndChangesListsOnlyThose() {
        CreditsRules changed = RULES.with("PEAK_FLOOR", "50").with("MIN_TEXT_MS", "1");

        assertThat(changed.describe()).contains("PEAK_FLOOR=50\n").contains("MIN_TEXT_MS=1\n");
        assertThat(changed.changes()).containsExactly("PEAK_FLOOR=50", "MIN_TEXT_MS=1");
        assertThat(RULES.changes()).isEmpty();
    }
}
