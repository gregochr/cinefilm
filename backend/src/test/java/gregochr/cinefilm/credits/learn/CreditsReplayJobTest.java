package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.credits.CreditsApply;
import gregochr.cinefilm.credits.CreditsRules;
import gregochr.cinefilm.credits.CreditsVerdict;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The replay job on tiny synthetic banks written by the bank writer. */
class CreditsReplayJobTest {

    private static final String RUN = "replay-20240331T233000Z";
    private static final long CREDITS_AT = ReplayFixtures.CREDITS_AT;

    @TempDir
    Path temp;

    private final ByteArrayOutputStream outBytes = new ByteArrayOutputStream();
    private CreditsReplayJob job;
    private Path bank;
    private Path out;

    @BeforeEach
    void setUp() throws IOException {
        job = new CreditsReplayJob(TestData.CLOCK);
        bank = Files.createDirectories(temp.resolve("bank"));
        out = temp.resolve("out");
    }

    private void truth(String... rows) throws IOException {
        Files.writeString(temp.resolve("truth.csv"),
            "media_file_id,first_credit_ms\n" + String.join("\n", rows) + "\n");
    }

    private String run(boolean explain, Long... only) throws IOException {
        return run(explain, null, false, only);
    }

    private String run(boolean explain, Path cues, boolean cards, Long... only) throws IOException {
        return run(explain, cues, cards, CreditsRules.DEFAULTS, only);
    }

    private String run(boolean explain, Path cues, boolean cards, CreditsRules rules, Long... only)
        throws IOException {
        outBytes.reset();
        job.run(new CreditsReplayOptions(bank, temp.resolve("truth.csv"), out, List.of(only), explain, cues, cards,
                rules),
            new PrintStream(outBytes, true, StandardCharsets.UTF_8));
        return outBytes.toString(StandardCharsets.UTF_8);
    }

    private List<List<String>> csv() throws IOException {
        return CsvReader.parse(Files.readString(out.resolve(RUN).resolve("replay.csv")));
    }

    private Map<String, String> row(long id) throws IOException {
        List<List<String>> rows = csv();
        for (List<String> row : rows.subList(1, rows.size())) {
            if (row.get(0).equals(Long.toString(id))) {
                return Map.of("verdict", row.get(1), "offset", row.get(2), "truth", row.get(3), "outcome", row.get(4),
                    "delta", row.get(5), "kind", row.get(6), "reason", row.get(7));
            }
        }
        throw new AssertionError("no row for " + id);
    }

    @Test
    void aFilmFoundWhereItsCreditsStartIsOnTimeWithNoDelta() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7," + CREDITS_AT);

        String printed = run(false);

        assertThat(csv().getFirst()).containsExactly("media_file_id", "verdict", "offset_ms", "truth_ms", "outcome",
            "delta_ms", "kind", "reason");
        Map<String, String> row = row(7);
        assertThat(row).containsEntry("verdict", "FOUND").containsEntry("offset", "450000")
            .containsEntry("truth", "450000").containsEntry("outcome", "ON_TIME").containsEntry("delta", "0")
            .containsEntry("kind", "CRAWL");
        assertThat(row.get("reason")).contains("moves up steadily");
        assertThat(printed).startsWith("writing " + out.resolve(RUN) + "\n[1/1] 7 ON_TIME\nreplayed 1 films\n");
        assertThat(out.resolve(RUN).resolve("7.json")).doesNotExist();
    }

    @Test
    void aFilmFoundAfterItsCreditsStartedIsLateAndOneFoundBeforeIsInTheStory() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        ReplayFixtures.write(bank.resolve("8.bank.gz"), true);
        truth("7,400000", "8,500000");

        run(false);

        assertThat(row(7)).containsEntry("outcome", "LATE").containsEntry("delta", "50000");
        assertThat(row(8)).containsEntry("outcome", "IN_STORY").containsEntry("delta", "-50000");
    }

    @Test
    void aFilmWithNoCreditsIsFineWhenNothingIsFoundAndMissedWhenItHasThem() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), false);
        ReplayFixtures.write(bank.resolve("8.bank.gz"), false);
        truth("7,", "8,450000");

        run(false);

        assertThat(row(7)).containsEntry("verdict", "NOT_FOUND").containsEntry("offset", "")
            .containsEntry("truth", "").containsEntry("outcome", "NONE_OK").containsEntry("delta", "");
        assertThat(row(8)).containsEntry("outcome", "MISSED").containsEntry("truth", "450000")
            .containsEntry("delta", "");
    }

    @Test
    void creditsFoundOnAFilmThatHasNoneAreInTheStory() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7,");

        run(false);

        assertThat(row(7)).containsEntry("verdict", "FOUND").containsEntry("outcome", "IN_STORY")
            .containsEntry("delta", "");
    }

    @Test
    void aCandidateWhoseRangeTheBankDoesNotHoldIsNotBanked() throws IOException {
        // The dense run starts at 470 s; the candidate at 450 s needs 440 s onwards.
        ReplayFixtures.write(bank.resolve("7.bank.gz"), ReplayFixtures.Ending.CRAWL, 470_000);
        truth("7," + CREDITS_AT);

        run(false);

        assertThat(row(7)).containsEntry("outcome", "NOT_BANKED").containsEntry("verdict", "")
            .containsEntry("offset", "");
        assertThat(row(7).get("reason")).contains("is not on the bank's dense run");
    }

    @Test
    void aBankThatCannotBeReadIsAnErrorOutcomeAndTheRunGoesOn() throws IOException {
        Files.writeString(bank.resolve("7.bank.gz"), "not a bank");
        ReplayFixtures.write(bank.resolve("8.bank.gz"), true);
        truth("7,1000", "8," + CREDITS_AT);

        String printed = run(false);

        assertThat(row(7)).containsEntry("outcome", "ERROR");
        assertThat(row(7).get("reason")).startsWith("ZipException: ");
        assertThat(row(8)).containsEntry("outcome", "ON_TIME");
        assertThat(printed).contains("ERROR 1\n").contains("ON_TIME 1\n");
    }

    @Test
    void onlyTheChosenFilmsAreReplayedInTheOrderGiven() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        ReplayFixtures.write(bank.resolve("8.bank.gz"), true);
        truth("7," + CREDITS_AT, "8," + CREDITS_AT);

        String printed = run(false, 8L);

        assertThat(csv()).hasSize(2);
        assertThat(row(8)).containsEntry("outcome", "ON_TIME");
        assertThat(printed).contains("[1/1] 8 ON_TIME\n").doesNotContain("truth rows with no bank");
    }

    @Test
    void filmsAreReplayedInIdOrderAndOnlyThoseWithBothABankAndATruthRow() throws IOException {
        ReplayFixtures.write(bank.resolve("30.bank.gz"), true);
        ReplayFixtures.write(bank.resolve("4.bank.gz"), true);
        ReplayFixtures.write(bank.resolve("9.bank.gz"), true);
        Files.writeString(bank.resolve("5.error.json"), "{}");
        Files.writeString(bank.resolve("readme.txt"), "x");
        truth("30," + CREDITS_AT, "4," + CREDITS_AT, "6," + CREDITS_AT, "7,");

        String printed = run(false);

        assertThat(printed).contains("[1/2] 4 ON_TIME\n[2/2] 30 ON_TIME\n")
            .contains("replayed 2 films\n").contains("truth rows with no bank: 2\n");
        assertThat(csv().stream().skip(1).map(row -> row.get(0))).containsExactly("4", "30");
    }

    @Test
    void theSummaryCountsEveryOutcomeAndListsTheFilmsFoundInTheStory() {
        List<CreditsReplayJob.Row> rows = List.of(
            new CreditsReplayJob.Row(3, CreditsVerdict.FOUND, 10L, 500L, ReplayOutcome.IN_STORY, "r", null),
            new CreditsReplayJob.Row(5, CreditsVerdict.FOUND, 9L, null, ReplayOutcome.IN_STORY, "r", null),
            new CreditsReplayJob.Row(6, CreditsVerdict.NOT_FOUND, null, 500L, ReplayOutcome.MISSED, "r", null),
            new CreditsReplayJob.Row(8, CreditsVerdict.FOUND, 500L, 500L, ReplayOutcome.ON_TIME, "r", null));

        assertThat(CreditsReplayJob.summary(rows, 0, "gate: crawl only")).isEqualTo("""
            replayed 4 films
            MISSED 1
            NONE_OK 0
            IN_STORY 2
            ON_TIME 1
            LATE 0
            NOT_BANKED 0
            ERROR 0
            gate: crawl only
            in story: 3, 5
            """);
        assertThat(CreditsReplayJob.summary(List.of(), 2, "gate: crawl only")).isEqualTo("""
            replayed 0 films
            MISSED 0
            NONE_OK 0
            IN_STORY 0
            ON_TIME 0
            LATE 0
            NOT_BANKED 0
            ERROR 0
            gate: crawl only
            truth rows with no bank: 2
            in story: none
            """);
    }

    @Test
    void textThatNeverMovesIsUnsureAndScoresAsNotFound() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), ReplayFixtures.Ending.STILL);
        ReplayFixtures.write(bank.resolve("8.bank.gz"), ReplayFixtures.Ending.STILL);
        truth("7," + CREDITS_AT, "8,");

        run(false);

        assertThat(row(7)).containsEntry("verdict", "UNSURE").containsEntry("offset", "450000")
            .containsEntry("outcome", "MISSED").containsEntry("delta", "").containsEntry("kind", "");
        assertThat(row(8)).containsEntry("verdict", "UNSURE").containsEntry("outcome", "NONE_OK")
            .containsEntry("delta", "");
    }

    @Test
    void aCrawlTheEditionGuardRefusesScoresAsNotFoundWithAGatedReason() throws IOException {
        long early = 300_000;
        ReplayFixtures.write(bank.resolve("7.bank.gz"), ReplayFixtures.Ending.CRAWL, early - 10_000, early, early);
        truth("7," + early);

        run(false);

        assertThat(row(7)).containsEntry("verdict", "FOUND").containsEntry("kind", "CRAWL")
            .containsEntry("outcome", "MISSED").containsEntry("delta", "");
        assertThat(row(7).get("reason")).startsWith("gated: ");
    }

    @Test
    void theSummaryWarnsOnlyWhenTheAnalysisVersionIsNotTheAutoVersion() {
        assertThat(CreditsApply.analysisVersion()).isEqualTo(CreditsApply.AUTO_ANALYSIS_VERSION);
        assertThat(CreditsReplayJob.versionNote(2, 2)).isEmpty();
        assertThat(CreditsReplayJob.versionNote(3, 2)).isEqualTo("\nwarning: the analysis is at version 3 but"
            + " automatic markers come from version 2, so the product would apply none until the AUTO version is"
            + " raised to match; scored as if it were");
    }

    @Test
    void aFoundResultTheProductWouldNotApplyScoresAsNotFoundAndSaysSo() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), ReplayFixtures.Ending.CARDS);
        truth("7," + CREDITS_AT);

        String without = run(false);
        Map<String, String> gated = row(7);
        out = temp.resolve("out2");
        String with = run(false, null, true);

        assertThat(gated).containsEntry("verdict", "FOUND").containsEntry("kind", "CARD")
            .containsEntry("outcome", "MISSED").containsEntry("delta", "");
        assertThat(gated.get("reason")).startsWith("gated: Cards of text");
        assertThat(without).contains("gate: crawl only\n");
        assertThat(row(7)).containsEntry("outcome", "ON_TIME").containsEntry("kind", "CARD");
        assertThat(with).contains("gate: crawl and cards\n");
    }

    @Test
    void cueStartsFromTheFileAreHandedToTheAnalysisAndTheSummarySaysHowMany() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        ReplayFixtures.write(bank.resolve("8.bank.gz"), true);
        truth("7," + CREDITS_AT, "8," + CREDITS_AT);
        // Cue starts every 10 s to 500 s: dialogue 50 s after the start the crawl would give.
        String gaps = "10000" + ",10000".repeat(49);
        Path cues = Files.writeString(temp.resolve("cues.jsonl"),
            "{\"media_file_id\":7,\"starts_text\":\"" + gaps + "\"}\n\n{\"media_file_id\":9,\"starts_text\":\"\"}\n");

        String printed = run(false, cues, false);

        assertThat(row(7)).containsEntry("verdict", "UNSURE").containsEntry("outcome", "MISSED");
        assertThat(row(7).get("reason")).contains("still talking");
        assertThat(row(8)).containsEntry("verdict", "FOUND").containsEntry("outcome", "ON_TIME");
        assertThat(printed).contains("cue starts: 1 of 2 films\n");
    }

    @Test
    void aChangedTuningValueGivesADifferentOutcomeAndIsWrittenAndSaid() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7," + CREDITS_AT);

        String defaults = run(false);
        Map<String, String> found = row(7);
        String defaultsTuning = Files.readString(out.resolve(RUN).resolve("tuning.txt"));
        out = temp.resolve("out2");
        String changed = run(false, null, false, CreditsRules.DEFAULTS.with("MIN_RUN_MS", "3600000"), 7L);

        assertThat(found).containsEntry("verdict", "FOUND").containsEntry("outcome", "ON_TIME");
        assertThat(row(7)).containsEntry("verdict", "NOT_FOUND").containsEntry("outcome", "MISSED");
        assertThat(defaults).contains("tuning: defaults\n");
        assertThat(defaultsTuning).isEqualTo(CreditsRules.DEFAULTS.describe());
        assertThat(changed).contains("tuning: MIN_RUN_MS=3600000\n");
        assertThat(Files.readString(out.resolve(RUN).resolve("tuning.txt")))
            .isEqualTo(CreditsRules.DEFAULTS.with("MIN_RUN_MS", "3600000").describe());
    }

    @Test
    void withNoCueFileTheSummarySaysTheDialogueCheckIsOff() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7," + CREDITS_AT);

        assertThat(run(false)).contains("cue starts: none given, so the dialogue check is off\n");
    }

    @Test
    void aCueLineWithoutAFieldIsRefused() throws IOException {
        for (String bad : List.of("{\"media_file_id\":7}", "{\"starts_text\":\"\"}")) {
            Path cues = Files.writeString(temp.resolve("cues.jsonl"), bad + "\n");

            assertThatThrownBy(() -> CreditsReplayJob.readCues(cues)).isInstanceOf(IllegalArgumentException.class)
                .hasMessage("cues line 1 needs media_file_id and starts_text");
        }
    }

    @Test
    void anIdGivenTwiceInOnlyIsRefused() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7," + CREDITS_AT);

        assertThatThrownBy(() -> run(false, 7L, 7L)).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("media file id 7 is given twice in --only");
        assertThat(out).doesNotExist();
    }

    @Test
    void explainWritesTheExplainToolsJsonForEachFilm() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7," + CREDITS_AT);

        run(true);

        JsonNode doc = JsonMapper.builder().build().readTree(Files.readString(out.resolve(RUN).resolve("7.json")));
        assertThat(doc.get("media_file_id").asLong()).isEqualTo(7);
        assertThat(doc.get("verdict").asString()).isEqualTo("FOUND");
        assertThat(doc.get("offset_ms").asLong()).isEqualTo(CREDITS_AT);
        assertThat(doc.get("refine").get("start_ms").asLong()).isEqualTo(CREDITS_AT);
    }

    @Test
    void aChosenIdWithNoTruthRowOrNoBankIsRefusedBeforeAnythingIsWritten() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7," + CREDITS_AT, "8," + CREDITS_AT);

        assertThatThrownBy(() -> run(false, 9L)).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("media file id 9 has no row in the truth file");
        assertThatThrownBy(() -> run(false, 8L)).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("media file id 8 has no bank in the bank directory");
        assertThat(out).doesNotExist();
    }

    @Test
    void aRunNeverReusesADirectory() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);
        truth("7," + CREDITS_AT);
        run(false);
        long before = Files.size(out.resolve(RUN).resolve("replay.csv"));

        assertThatThrownBy(() -> run(false)).isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("this run's directory already exists");
        assertThat(Files.size(out.resolve(RUN).resolve("replay.csv"))).isEqualTo(before);
    }

    // ---- The truth file ---------------------------------------------------------------------------------------

    private void assertTruthRefused(String text, String message) throws IOException {
        Path file = Files.writeString(temp.resolve("bad.csv"), text);

        assertThatThrownBy(() -> CreditsReplayJob.readTruth(file)).isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining(message);
    }

    @Test
    void theTruthFileIsReadInOrderWithAnEmptyFieldMeaningNoCredits() throws IOException {
        Path file = Files.writeString(temp.resolve("t.csv"),
            "media_file_id,first_credit_ms\r\n5, 1000\r\n3,\r\n0,0\r\n");

        Map<Long, Long> truth = CreditsReplayJob.readTruth(file);

        assertThat(truth.keySet()).containsExactly(5L, 3L, 0L);
        assertThat(truth.get(5L)).isEqualTo(1000);
        assertThat(truth).containsEntry(3L, null).containsEntry(0L, 0L);
    }

    @Test
    void aTruthFileWithTheWrongHeaderOrNoHeaderIsRefused() throws IOException {
        assertTruthRefused("id,ms\n1,2\n", "header must be media_file_id,first_credit_ms");
        assertTruthRefused("", "header must be media_file_id,first_credit_ms");
        assertTruthRefused("1,2\n", "header must be");
    }

    @Test
    void aMalformedRowIsRefusedWithItsNumber() throws IOException {
        String header = "media_file_id,first_credit_ms\n";

        assertTruthRefused(header + "1,2\nx,3\n", "truth row 2 needs");
        assertTruthRefused(header + "1,two\n", "truth row 1 needs");
        assertTruthRefused(header + "1\n", "truth row 1 needs");
        assertTruthRefused(header + "1,2,3\n", "truth row 1 needs");
        assertTruthRefused(header + "1,-1\n", "truth row 1 needs");
        assertTruthRefused(header + "1,2\n1,3\n", "truth row 2 needs");
    }
}
