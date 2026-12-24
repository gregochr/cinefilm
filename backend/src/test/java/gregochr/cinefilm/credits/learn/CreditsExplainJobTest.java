package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.credits.CreditsFrameReader;
import gregochr.cinefilm.credits.CreditsFrameReader.Job;
import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.CreditsRules;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import gregochr.cinefilm.credits.SyntheticFrames;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The explain job with a faked frame reader: the files it writes, the error line, the fresh directory. */
class CreditsExplainJobTest {

    private static final String RUN = "explain-20240331T233000Z";
    private static final long CREDITS_AT = 450_000;
    private static final long FILM_LENGTH = 600_000;
    private static final JsonMapper JSON = JsonMapper.builder().build();

    @TempDir
    Path temp;

    private final CreditsFrameReader reader = mock(CreditsFrameReader.class);
    private final Job job = mock(Job.class);
    private final ByteArrayOutputStream outBytes = new ByteArrayOutputStream();
    private CreditsExplainJob explainJob;
    private Path media;
    private Path out;
    private Path export;

    @BeforeEach
    void setUp() throws IOException {
        explainJob = new CreditsExplainJob(TestData.CLOCK, reader);
        media = Files.createDirectories(temp.resolve("media"));
        out = temp.resolve("out");
        export = temp.resolve("export.jsonl");
        Files.writeString(media.resolve("a.mkv"), "x");
        Files.writeString(media.resolve("b.mkv"), "x");
    }

    private static String line(long id, String path, long duration) {
        return "{\"media_file_id\":%d,\"path\":\"%s\",\"duration_ms\":%d,\"film_title\":\"ignored\"}"
            .formatted(id, path, duration);
    }

    private void export(String... lines) throws IOException {
        Files.writeString(export, String.join("\n", lines) + "\n");
    }

    private CreditsExplainOptions options(Long... only) {
        return options(CreditsRules.DEFAULTS, only);
    }

    private CreditsExplainOptions options(CreditsRules rules, Long... only) {
        return new CreditsExplainOptions(export, out, media, List.of(only), rules);
    }

    private PrintStream print() {
        return new PrintStream(outBytes, true, StandardCharsets.UTF_8);
    }

    private String printed() {
        return outBytes.toString(StandardCharsets.UTF_8);
    }

    private static List<GreyFrame> activeFrames() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            frames.add(SyntheticFrames.picture());
        }
        return frames;
    }

    /** Picture until the credits, then a crawl, as the real reader would give it for a ten minute film. */
    private void jobReads(boolean withCredits) {
        List<TimedFrame> coarse = new ArrayList<>();
        for (long at = 360_000; at < FILM_LENGTH; at += 5_000) {
            coarse.add(new TimedFrame(at, withCredits && at >= CREDITS_AT
                ? SyntheticFrames.crawl((int) ((at - CREDITS_AT) / 500), 3) : SyntheticFrames.picture()));
        }
        List<DenseFrame> dense = new ArrayList<>();
        for (long at = 360_000; at < 540_000; at += 500) {
            dense.add(new DenseFrame(at, at < CREDITS_AT ? SyntheticFrames.picture()
                : SyntheticFrames.crawl((int) ((at - CREDITS_AT) / 500), 3)));
        }
        when(job.activeAreaFrames()).thenReturn(activeFrames());
        when(job.coarseFrames()).thenReturn(coarse);
        when(job.denseFrames(CREDITS_AT)).thenReturn(dense);
    }

    private Job open(String name) {
        return reader.open(eq(media.resolve(name).toAbsolutePath().normalize()), eq(FILM_LENGTH),
            any(Runnable.class));
    }

    private JsonNode written(String name) throws IOException {
        return JSON.readTree(Files.readString(out.resolve(RUN).resolve(name)));
    }

    @Test
    void aFileWithCreditsIsWrittenWithEveryMeasure() throws IOException {
        jobReads(true);
        when(open("a.mkv"))
            .thenReturn(job);
        export(line(7, "a.mkv", FILM_LENGTH));

        Path runDir = explainJob.run(options(7L), print());

        assertThat(runDir).isEqualTo(out.resolve(RUN));
        JsonNode doc = written("7.json");
        assertThat(doc.get("media_file_id").asLong()).isEqualTo(7);
        assertThat(doc.get("verdict").asString()).isEqualTo("FOUND");
        assertThat(doc.get("offset_ms").asLong()).isEqualTo(CREDITS_AT);
        assertThat(doc.get("reasons").get(0).asString()).contains("moves up steadily");
        assertThat(doc.get("active_area").get("width").asInt()).isEqualTo(160);
        assertThat(doc.get("peak").asInt()).isPositive();
        assertThat(doc.get("samples")).hasSize(48);
        JsonNode sample = doc.get("samples").get(47);
        assertThat(sample.get("offset_ms").asLong()).isEqualTo(595_000);
        assertThat(sample.get("class").asString()).isEqualTo("TEXT_ON_DARK");
        assertThat(sample.get("text_like").asBoolean()).isTrue();
        assertThat(sample.get("dark_share").asDouble()).isGreaterThan(0.7);
        assertThat(sample.get("bright_share").asDouble()).isPositive();
        assertThat(sample.get("measures").get("text_rows").asInt()).isPositive();
        assertThat(doc.get("candidate").get("outcome").get("start_ms").asLong()).isEqualTo(CREDITS_AT);
        assertThat(doc.get("candidate").get("span_ms").asLong()).isEqualTo(150_000);
        JsonNode refine = doc.get("refine");
        assertThat(refine.get("frames")).hasSize(360);
        assertThat(refine.get("text_at").asInt()).isEqualTo(180);
        assertThat(refine.get("windows")).hasSize(1);
        assertThat(refine.get("windows").get(0).get("explained").get("motion").get("kind").asString())
            .isEqualTo("CRAWL");
        assertThat(refine.get("start_ms").asLong()).isEqualTo(CREDITS_AT);
    }

    @Test
    void aChangedTuningValueChangesWhatTheExplainToolSaw() throws IOException {
        jobReads(true);
        when(open("a.mkv"))
            .thenReturn(job);
        export(line(7, "a.mkv", FILM_LENGTH));

        explainJob.run(options(CreditsRules.DEFAULTS.with("MIN_RUN_MS", "3600000"), 7L), print());

        JsonNode doc = written("7.json");
        assertThat(doc.get("verdict").asString()).isEqualTo("NOT_FOUND");
        assertThat(doc.get("refine").isNull()).isTrue();
    }

    @Test
    void aFilmWithNoCreditsIsWrittenWithTheRejectionAndNoRefinement() throws IOException {
        jobReads(false);
        when(open("a.mkv"))
            .thenReturn(job);
        export(line(7, "a.mkv", FILM_LENGTH));

        explainJob.run(options(7L), print());

        JsonNode doc = written("7.json");
        assertThat(doc.get("verdict").asString()).isEqualTo("NOT_FOUND");
        assertThat(doc.get("refine").isNull()).isTrue();
        assertThat(doc.get("candidate").get("outcome").get("result").get("verdict").asString())
            .isEqualTo("NOT_FOUND");
    }

    @Test
    void oneLinePerFileThenTheTotals() throws IOException {
        jobReads(true);
        when(open("a.mkv"))
            .thenReturn(job);
        export(line(7, "a.mkv", FILM_LENGTH), "", line(8, "gone.mkv", FILM_LENGTH));

        explainJob.run(options(7L, 8L), print());

        assertThat(printed()).isEqualTo("writing " + out.resolve(RUN) + "\n[1/2] 7 FOUND 0.0 s\n"
            + "[2/2] 8 ERROR 0.0 s\ndone, 1 explained, 1 failed\n");
    }

    @Test
    void aMissingFileIsWrittenAsAnErrorThatNamesNoPath() throws IOException {
        export(line(8, "gone.mkv", FILM_LENGTH));

        explainJob.run(options(8L), print());

        JsonNode doc = written("8.json");
        assertThat(doc.get("media_file_id").asLong()).isEqualTo(8);
        assertThat(doc.get("error").asString())
            .isEqualTo("NoSuchFileException: no such file under the media root");
        assertThat(doc.size()).isEqualTo(2);
    }

    @Test
    void aPathThatLeavesTheMediaRootIsAnError() throws IOException {
        Files.writeString(temp.resolve("secret.mkv"), "x");
        export(line(8, "../secret.mkv", FILM_LENGTH));

        explainJob.run(options(8L), print());

        assertThat(written("8.json").get("error").asString())
            .isEqualTo("IllegalArgumentException: path leaves the media root");
    }

    @Test
    void aReaderFailureIsAnErrorAndTheRunGoesOn() throws IOException {
        jobReads(true);
        when(open("a.mkv"))
            .thenThrow(new CreditsFrameReader.ReadException("ffmpeg failed on " + media.resolve("a.mkv")));
        when(open("b.mkv"))
            .thenReturn(job);
        export(line(7, "a.mkv", FILM_LENGTH), line(8, "b.mkv", FILM_LENGTH));

        explainJob.run(options(7L, 8L), print());

        assertThat(written("7.json").get("error").asString())
            .isEqualTo("ReadException: ffmpeg failed on <media>/a.mkv");
        assertThat(written("8.json").get("verdict").asString()).isEqualTo("FOUND");
        assertThat(printed()).endsWith("done, 1 explained, 1 failed\n");
    }

    @Test
    void anIdTheExportLacksIsRefusedBeforeAnythingIsWritten() throws IOException {
        export(line(7, "a.mkv", FILM_LENGTH));

        assertThatThrownBy(() -> explainJob.run(options(7L, 99L), print()))
            .isInstanceOf(IllegalArgumentException.class).hasMessage("media file id 99 is not in the export");
        assertThat(out).doesNotExist();
    }

    @Test
    void anExportLineWithoutAFieldIsRefused() throws IOException {
        for (String bad : List.of("{\"media_file_id\":7,\"path\":\"a.mkv\"}", "{\"media_file_id\":7,\"duration_ms\":1}",
            "{\"path\":\"a.mkv\",\"duration_ms\":1}")) {
            export(bad);

            assertThatThrownBy(() -> explainJob.run(options(7L), print()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("export line 1 needs media_file_id, path and duration_ms");
        }
    }

    @Test
    void theCheckpointTheReaderIsGivenDoesNothing() throws IOException {
        jobReads(false);
        when(open("a.mkv")).thenAnswer(call -> {
            ((Runnable) call.getArgument(2)).run();
            return job;
        });
        export(line(7, "a.mkv", FILM_LENGTH));

        explainJob.run(options(7L), print());

        assertThat(written("7.json").get("verdict").asString()).isEqualTo("NOT_FOUND");
    }

    @Test
    void aRunNeverReusesADirectory() throws IOException {
        jobReads(true);
        when(open("a.mkv"))
            .thenReturn(job);
        export(line(7, "a.mkv", FILM_LENGTH));
        explainJob.run(options(7L), print());
        long before = Files.size(out.resolve(RUN).resolve("7.json"));

        assertThatThrownBy(() -> explainJob.run(options(7L), print())).isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("this run's directory already exists");
        assertThat(Files.size(out.resolve(RUN).resolve("7.json"))).isEqualTo(before);
    }
}
