package gregochr.cinefilm.health;

import static gregochr.cinefilm.health.HealthSamples.client;
import static gregochr.cinefilm.health.HealthSamples.example;
import static gregochr.cinefilm.health.HealthSamples.fullMinute;
import static gregochr.cinefilm.health.HealthSamples.minutes;
import static gregochr.cinefilm.health.HealthSamples.report;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.health.HealthDtos.HealthReport;
import gregochr.cinefilm.health.HealthDtos.LookaheadStretch;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

class HealthRulesTest {

    private static final long MAX = 2_000_000_000L;

    private static final String[] REQUIRED_TOP_LEVEL = {"seq", "editionId", "elapsedMs", "environment", "quality",
        "autoplayRefused", "watchedMs", "stallCount", "stallMs", "longestStallMs", "seekCount", "seekWaitMs",
        "reloadCount", "reloadMs", "reconnectCount", "reconnectMs", "recoveries", "fellBack", "stepsDown", "stepsUp",
        "netErrors", "timeouts", "kbpsSamples", "rungMs", "minutes", "client"};

    private static final String[] NULLABLE_TOP_LEVEL = {"operator", "latencyMs", "engine", "startupMs", "kbpsLow",
        "kbpsMedian", "kbpsHigh", "startPositionMs", "endPositionMs", "rebanksStarted", "rebanksDone",
        "rebanksUndone", "marksForgotten", "lookaheadMinutes", "lookaheadStretches", "bankRungChanges",
        "bankBypassRequests",
        "safetyDrops", "forcedSafety", "heldUpgradePasses", "heldUpgradedMs",
        "shortBufferMs", "releaseAheadMinS", "depthReducedByHls"};

    /** Every figure at the top level except seq and editionId (those start at 1), nullable or not. */
    private static final String[] FIGURES = {"elapsedMs", "latencyMs", "startupMs", "watchedMs", "stallCount",
        "stallMs", "longestStallMs", "seekCount", "seekWaitMs", "reloadCount", "reloadMs", "reconnectCount",
        "reconnectMs", "recoveries", "stepsDown", "stepsUp", "netErrors", "timeouts", "kbpsLow", "kbpsMedian",
        "kbpsHigh", "kbpsSamples", "startPositionMs", "endPositionMs", "rebanksStarted", "rebanksDone",
        "rebanksUndone", "marksForgotten", "lookaheadMinutes", "bankRungChanges", "bankBypassRequests",
        "safetyDrops", "forcedSafety", "heldUpgradePasses", "heldUpgradedMs",
        "shortBufferMs", "releaseAheadMinS", "depthReducedByHls"};

    private static void assertValid(ObjectNode node) {
        assertThatCode(() -> HealthRules.validate(report(node))).doesNotThrowAnyException();
    }

    private static void assertRefused(ObjectNode node) {
        HealthReport parsed = report(node);
        assertThatThrownBy(() -> HealthRules.validate(parsed))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    static Stream<String> requiredTopLevel() {
        return Stream.of(REQUIRED_TOP_LEVEL);
    }

    static Stream<String> nullableTopLevel() {
        return Stream.of(NULLABLE_TOP_LEVEL);
    }

    static Stream<String> figures() {
        return Stream.of(FIGURES);
    }

    @Test
    void thePlansExampleReportPasses() {
        assertValid(example());
    }

    @Test
    void noReportAtAllIsRefused() {
        assertThatThrownBy(() -> HealthRules.validate(null))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    // required fields

    @ParameterizedTest
    @MethodSource("requiredTopLevel")
    void aRequiredFieldThatIsNullIsRefused(String field) {
        ObjectNode node = example();
        node.putNull(field);
        assertRefused(node);
    }

    @ParameterizedTest
    @MethodSource("requiredTopLevel")
    void aRequiredFieldThatIsMissingIsRefused(String field) {
        ObjectNode node = example();
        node.remove(field);
        assertRefused(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"userAgent", "screen"})
    void aRequiredClientFieldThatIsNullIsRefused(String field) {
        ObjectNode node = example();
        client(node).putNull(field);
        assertRefused(node);
    }

    @ParameterizedTest
    @MethodSource("nullableTopLevel")
    void aNullableFieldThatIsNullPasses(String field) {
        ObjectNode node = example();
        node.putNull(field);
        assertValid(node);
    }

    @ParameterizedTest
    @MethodSource("nullableTopLevel")
    void aNullableFieldThatIsMissingPasses(String field) {
        ObjectNode node = example();
        node.remove(field);
        assertValid(node);
    }

    @Test
    void theCoresOfTheClientMayBeNullOrMissing() {
        ObjectNode nullCores = example();
        client(nullCores).putNull("cores");
        assertValid(nullCores);

        ObjectNode noCores = example();
        client(noCores).remove("cores");
        assertValid(noCores);
    }

    // seq and editionId

    @ParameterizedTest
    @ValueSource(strings = {"seq", "editionId"})
    void seqAndEditionIdStartAtOne(String field) {
        ObjectNode zero = example();
        zero.put(field, 0);
        assertRefused(zero);

        ObjectNode one = example();
        one.put(field, 1);
        assertValid(one);

        ObjectNode negative = example();
        negative.put(field, -1);
        assertRefused(negative);
    }

    @ParameterizedTest
    @ValueSource(strings = {"seq", "editionId"})
    void seqAndEditionIdStopAtTwoThousandMillion(String field) {
        ObjectNode top = example();
        top.put(field, MAX);
        assertValid(top);

        ObjectNode over = example();
        over.put(field, MAX + 1);
        assertRefused(over);
    }

    // figures

    @ParameterizedTest
    @MethodSource("figures")
    void aFigureBelowZeroIsRefusedAndZeroPasses(String field) {
        ObjectNode below = example();
        below.put(field, -1);
        assertRefused(below);

        ObjectNode zero = example();
        zero.put(field, 0);
        assertValid(zero);
    }

    @ParameterizedTest
    @MethodSource("figures")
    void aFigureAtTwoThousandMillionPassesAndOneMoreIsRefused(String field) {
        ObjectNode top = example();
        top.put(field, MAX);
        assertValid(top);

        ObjectNode over = example();
        over.put(field, MAX + 1);
        assertRefused(over);
    }

    @Test
    void theCoresOfTheClientFollowTheSameBounds() {
        for (long ok : new long[] {0, MAX}) {
            ObjectNode node = example();
            client(node).put("cores", ok);
            assertValid(node);
        }
        for (long bad : new long[] {-1, MAX + 1}) {
            ObjectNode node = example();
            client(node).put("cores", bad);
            assertRefused(node);
        }
    }

    // enum-like fields

    @ParameterizedTest
    @ValueSource(strings = {"home", "train", "away", "unknown"})
    void everyEnvironmentInTheListPasses(String environment) {
        ObjectNode node = example();
        node.put("environment", environment);
        assertValid(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "Home", "plane", "HOME", "home "})
    void anEnvironmentOutsideTheListIsRefused(String environment) {
        ObjectNode node = example();
        node.put("environment", environment);
        assertRefused(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"hlsjs", "native", "direct"})
    void everyEngineInTheListPasses(String engine) {
        ObjectNode node = example();
        node.put("engine", engine);
        assertValid(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "HLSJS", "mse", "hls.js"})
    void anEngineOutsideTheListIsRefused(String engine) {
        ObjectNode node = example();
        node.put("engine", engine);
        assertRefused(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"auto", "original", "1080p", "720p", "480p", "360p", "352p", "240p"})
    void everyQualityInTheLadderPasses(String quality) {
        ObjectNode node = example();
        node.put("quality", quality);
        assertValid(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "2160p", "AUTO", "high"})
    void aQualityOutsideTheLadderIsRefused(String quality) {
        ObjectNode node = example();
        node.put("quality", quality);
        assertRefused(node);
    }

    // strings

    @Test
    void anOperatorOfOneHundredCharactersPassesAndOneHundredAndOneIsRefused() {
        ObjectNode ok = example();
        ok.put("operator", "x".repeat(100));
        assertValid(ok);

        ObjectNode over = example();
        over.put("operator", "x".repeat(101));
        assertRefused(over);
    }

    @Test
    void aUserAgentOfThreeHundredCharactersPassesAndThreeHundredAndOneIsRefused() {
        ObjectNode ok = example();
        client(ok).put("userAgent", "x".repeat(300));
        assertValid(ok);

        ObjectNode over = example();
        client(over).put("userAgent", "x".repeat(301));
        assertRefused(over);
    }

    @ParameterizedTest
    @ValueSource(strings = {"1512x982", "1x1", "12345x12345"})
    void aScreenOfTwoNumbersJoinedByXPasses(String screen) {
        ObjectNode node = example();
        client(node).put("screen", screen);
        assertValid(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"1512", "x", "123456x1", "1x123456", "1512x", "x982", "1512X982", "1512x982\n",
        " 1512x982", "15a2x982", "-1x5", ""})
    void aScreenThatIsNotTwoNumbersJoinedByXIsRefused(String screen) {
        ObjectNode node = example();
        client(node).put("screen", screen);
        assertRefused(node);
    }

    // rungMs

    @ParameterizedTest
    @ValueSource(strings = {"original", "1080p", "720p", "480p", "360p", "352p", "240p"})
    void everyRungIdIsAKeyThatPasses(String rung) {
        ObjectNode node = example();
        ((ObjectNode) node.get("rungMs")).put(rung, 5);
        assertValid(node);
    }

    @ParameterizedTest
    @ValueSource(strings = {"auto", "2160p", "", "480P"})
    void aKeyThatIsNotARungIsRefused(String key) {
        ObjectNode node = example();
        ((ObjectNode) node.get("rungMs")).put(key, 5);
        assertRefused(node);
    }

    @Test
    void aNullValueInRungMsIsRefused() {
        ObjectNode node = example();
        ((ObjectNode) node.get("rungMs")).putNull("480p");
        assertRefused(node);
    }

    @Test
    void aRungValueIsBoundedLikeEveryFigure() {
        ObjectNode below = example();
        ((ObjectNode) below.get("rungMs")).put("480p", -1);
        assertRefused(below);

        ObjectNode top = example();
        ((ObjectNode) top.get("rungMs")).put("480p", MAX);
        assertValid(top);

        ObjectNode over = example();
        ((ObjectNode) over.get("rungMs")).put("480p", MAX + 1);
        assertRefused(over);
    }

    @Test
    void anEmptyRungMsPasses() {
        ObjectNode node = example();
        ((ObjectNode) node.get("rungMs")).removeAll();
        assertValid(node);
    }

    // minutes

    private static void fillMinutesTo(ObjectNode node, int size) {
        ArrayNode minutes = minutes(node);
        minutes.removeAll();
        for (int i = 0; i < size; i++) {
            minutes.add(fullMinute());
        }
    }

    @Test
    void threeHundredAndSixtyMinutesPassAndThreeHundredAndSixtyOneAreRefused() {
        ObjectNode ok = example();
        fillMinutesTo(ok, 360);
        assertValid(ok);

        ObjectNode over = example();
        fillMinutesTo(over, 361);
        assertRefused(over);
    }

    @Test
    void noMinutesAtAllPasses() {
        ObjectNode node = example();
        fillMinutesTo(node, 0);
        assertValid(node);
    }

    @Test
    void aMinuteOfFourSixNineOrElevenNumbersIsRefusedFiveSevenEightAndTenArePassed() {
        ObjectNode four = example();
        ((ArrayNode) minutes(four).get(0)).remove(4);
        assertRefused(four);

        ObjectNode five = example();
        assertValid(five);

        ObjectNode six = example();
        ((ArrayNode) minutes(six).get(0)).add(0);
        assertRefused(six);

        ObjectNode seven = example();
        ((ArrayNode) minutes(seven).get(0)).add(0).add(0);
        assertValid(seven);

        ObjectNode eight = example();
        ((ArrayNode) minutes(eight).get(0)).add(0).add(0).add(0);
        assertValid(eight);

        ObjectNode nine = example();
        ((ArrayNode) minutes(nine).get(0)).add(0).add(0).add(0).add(0);
        assertRefused(nine);

        ObjectNode ten = example();
        ((ArrayNode) minutes(ten).get(0)).add(0).add(0).add(0).add(0).add(0);
        assertValid(ten);

        ObjectNode eleven = example();
        ((ArrayNode) minutes(eleven).get(0)).add(0).add(0).add(0).add(0).add(0).add(0);
        assertRefused(eleven);
    }

    private static ObjectNode withTen(long rate, long ceiling, long bank) {
        ObjectNode node = example();
        ((ArrayNode) minutes(node).get(0)).add(0).add(3).add(rate).add(ceiling).add(bank);
        return node;
    }

    @Test
    void theCeilingAndBankStateOfATenFigureRowPassAtTheirLimitsAndAreRefusedAbove() {
        assertValid(withTen(0, 0, 0));
        assertValid(withTen(2_000_000_000L, 7, 3));
        assertRefused(withTen(0, 8, 0));
        assertRefused(withTen(0, 0, 4));
        assertRefused(withTen(0, -1, 0));
        assertRefused(withTen(0, 0, -1));
        assertRefused(withTen(2_000_000_001L, 0, 0));
    }

    @Test
    void theLargestReportAPlayerCanSendFitsTheBodyLimit() {
        ObjectNode node = example();
        ArrayNode rows = minutes(node);
        rows.removeAll();
        for (int minute = 0; minute < 360; minute++) {
            // The largest a minute can be in practice: 60 s moved, 60 s stalled, kbit/s and r* of five digits.
            rows.addArray().add(minute).add(99_999).add(7).add(60_000).add(60_000).add(999).add(7)
                .add(99_999).add(7).add(3);
        }
        ArrayNode stretches = node.putArray("lookaheadStretches");
        for (int i = 0; i < HealthRules.MAX_STRETCHES; i++) {
            stretches.addObject().put("needS", 2_000_000_000L).put("aheadS", 2_000_000_000L).put("rung", "352p");
        }
        node.put("operator", "o".repeat(100));
        ((ObjectNode) node.get("client")).put("userAgent", "u".repeat(300));

        assertValid(node);
        assertThat(node.toString().length()).isLessThanOrEqualTo(PlaybackHealthService.MAX_BODY_LENGTH);
    }

    @Test
    void theFetchedRungCodeOfATenFigureRowIsStillBounded() {
        ObjectNode node = example();
        ((ArrayNode) minutes(node).get(0)).add(0).add(8).add(0).add(0).add(0);
        assertRefused(node);
    }

    @Test
    void theEighthFigureOfAMinutePassesAtZeroAndAtTheLimitAndIsRefusedBelowAboveOrNull() {
        for (long ok : new long[] {0, 2_000_000_000L}) {
            ObjectNode node = example();
            ((ArrayNode) minutes(node).get(0)).add(0).add(0).add(ok);
            assertValid(node);
        }
        for (Long bad : new Long[] {-1L, 2_000_000_001L, null}) {
            ObjectNode node = example();
            ArrayNode row = (ArrayNode) minutes(node).get(0);
            row.add(0).add(0);
            if (bad == null) {
                row.addNull();
            } else {
                row.add(bad);
            }
            assertRefused(node);
        }
    }

    @Test
    void theFetchedRungCodeOfAnEightFigureRowPassesAtSevenAndIsRefusedAtEight() {
        ObjectNode seven = example();
        ((ArrayNode) minutes(seven).get(0)).add(0).add(7).add(900);
        assertValid(seven);

        ObjectNode eight = example();
        ((ArrayNode) minutes(eight).get(0)).add(0).add(8).add(900);
        assertRefused(eight);
    }

    @Test
    void rowsOfFiveSevenEightAndTenFiguresMayMixInOneReport() {
        ObjectNode node = example();
        ArrayNode rows = minutes(node);
        rows.removeAll();
        rows.add(fullMinute());
        ((ArrayNode) rows.add(fullMinute()).get(1)).add(0).add(3);
        ((ArrayNode) rows.add(fullMinute()).get(2)).add(0).add(3).add(900);
        ((ArrayNode) rows.add(fullMinute()).get(3)).add(0).add(3).add(0).add(7).add(2);
        assertValid(node);
    }

    @Test
    void aNullInsideAMinuteIsRefusedAtEveryPosition() {
        for (int position = 0; position < 5; position++) {
            ObjectNode node = example();
            ((ArrayNode) minutes(node).get(1)).set(position, node.nullNode());
            assertRefused(node);
        }
    }

    @Test
    void aNullMinuteIsRefused() {
        ObjectNode node = example();
        minutes(node).addNull();
        assertRefused(node);
    }

    @Test
    void aRungCodeOfSevenPassesAndEightIsRefused() {
        ObjectNode six = example();
        ((ArrayNode) minutes(six).get(0)).set(2, six.numberNode(6));
        assertValid(six);

        ObjectNode seven = example();
        ((ArrayNode) minutes(seven).get(0)).set(2, seven.numberNode(7));
        assertValid(seven);

        ObjectNode eight = example();
        ((ArrayNode) minutes(eight).get(0)).set(2, eight.numberNode(8));
        assertRefused(eight);
    }

    @Test
    void aRungCodeOfZeroPassesAndBelowZeroIsRefused() {
        ObjectNode zero = example();
        ((ArrayNode) minutes(zero).get(0)).set(2, zero.numberNode(0));
        assertValid(zero);

        ObjectNode below = example();
        ((ArrayNode) minutes(below).get(0)).set(2, below.numberNode(-1));
        assertRefused(below);
    }

    @Test
    void aFetchedRungCodeOfSevenPassesAndEightIsRefused() {
        ObjectNode six = example();
        ((ArrayNode) minutes(six).get(3)).set(6, six.numberNode(6));
        assertValid(six);

        ObjectNode zero = example();
        ((ArrayNode) minutes(zero).get(3)).set(6, zero.numberNode(0));
        assertValid(zero);

        ObjectNode seven = example();
        ((ArrayNode) minutes(seven).get(3)).set(6, seven.numberNode(7));
        assertValid(seven);

        ObjectNode eight = example();
        ((ArrayNode) minutes(eight).get(3)).set(6, eight.numberNode(8));
        assertRefused(eight);
    }

    @Test
    void aSixthFigureOfTheMaximumPassesAndAboveItOrBelowZeroIsRefused() {
        ObjectNode top = example();
        ((ArrayNode) minutes(top).get(3)).set(5, top.numberNode(MAX));
        assertValid(top);

        ObjectNode over = example();
        ((ArrayNode) minutes(over).get(3)).set(5, over.numberNode(MAX + 1));
        assertRefused(over);

        ObjectNode below = example();
        ((ArrayNode) minutes(below).get(3)).set(5, below.numberNode(-1));
        assertRefused(below);
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 2, 3, 4, 5, 6})
    void aNullInsideASevenNumberMinuteIsRefusedAtEveryPosition(int position) {
        ObjectNode node = example();
        ((ArrayNode) minutes(node).get(3)).set(position, node.nullNode());
        assertRefused(node);
    }

    @Test
    void aSeventhFigureBelowZeroIsRefused() {
        ObjectNode node = example();
        ((ArrayNode) minutes(node).get(3)).set(6, node.numberNode(-1));
        assertRefused(node);
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 2, 3, 4})
    void aMinuteValueBelowZeroIsRefusedAtEveryPosition(int position) {
        ObjectNode node = example();
        ((ArrayNode) minutes(node).get(2)).set(position, node.numberNode(-1));
        assertRefused(node);
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 3, 4})
    void aMinuteValueIsBoundedAtTwoThousandMillion(int position) {
        ObjectNode top = example();
        ((ArrayNode) minutes(top).get(2)).set(position, top.numberNode(MAX));
        assertValid(top);

        ObjectNode over = example();
        ((ArrayNode) minutes(over).get(2)).set(position, over.numberNode(MAX + 1));
        assertRefused(over);
    }

    // lookaheadStretches

    private static ObjectNode withStretches(ObjectNode... entries) {
        ObjectNode node = example();
        ArrayNode list = node.putArray("lookaheadStretches");
        for (ObjectNode entry : entries) {
            list.add(entry);
        }
        return node;
    }

    private static ObjectNode stretch(long needS, long aheadS, String rung) {
        ObjectNode entry = HealthSamples.JSON.createObjectNode();
        entry.put("needS", needS).put("aheadS", aheadS);
        if (rung == null) {
            entry.putNull("rung");
        } else {
            entry.put("rung", rung);
        }
        return entry;
    }

    @Test
    void aStretchEntryWithEveryRungAndOneWithNoRungPasses() {
        for (String rung : new String[] {"original", "1080p", "720p", "480p", "360p", "352p", "240p"}) {
            assertValid(withStretches(stretch(900, 120, rung)));
        }
        assertValid(withStretches(stretch(0, 0, null)));
        assertValid(withStretches());
    }

    @Test
    void theListOfStretchesIsCappedAtFifty() {
        ObjectNode fifty = example();
        ArrayNode list = fifty.putArray("lookaheadStretches");
        for (int i = 0; i < 50; i++) {
            list.add(stretch(900, 120, "480p"));
        }
        assertValid(fifty);
        list.add(stretch(900, 120, "480p"));
        assertRefused(fifty);
    }

    @ParameterizedTest
    @ValueSource(strings = {"auto", "2160p", "", "480P"})
    void aStretchWithABadRungNameIsRefused(String rung) {
        assertRefused(withStretches(stretch(900, 120, rung)));
    }

    @ParameterizedTest
    @ValueSource(strings = {"needS", "aheadS"})
    void aStretchFigureIsRequiredAndBoundedLikeEveryFigure(String field) {
        assertValid(withStretches((ObjectNode) stretch(1, 1, "480p").put(field, MAX)));
        assertRefused(withStretches((ObjectNode) stretch(1, 1, "480p").put(field, -1)));
        assertRefused(withStretches((ObjectNode) stretch(1, 1, "480p").put(field, MAX + 1)));
        assertRefused(withStretches((ObjectNode) stretch(1, 1, "480p").putNull(field)));
        ObjectNode missing = stretch(1, 1, "480p");
        missing.remove(field);
        assertRefused(withStretches(missing));
    }

    @Test
    void aNullEntryInTheListIsRefused() {
        ObjectNode node = example();
        node.putArray("lookaheadStretches").addNull();
        assertRefused(node);
    }

    @Test
    void aFieldThatIsNotAStretchFieldIsNotKept() {
        ObjectNode entry = stretch(900, 120, "480p");
        entry.put("lat", 1.5).put("from", 10);
        HealthReport parsed = report(withStretches(entry));

        assertThat(parsed.lookaheadStretches()).containsExactly(new LookaheadStretch(900L, 120L, "480p"));
    }

    // nothing but a refusal

    @Test
    void aClientThatIsMissingIsRefusedNotFailed() {
        ObjectNode node = example();
        node.remove("client");
        assertRefused(node);
    }
}
