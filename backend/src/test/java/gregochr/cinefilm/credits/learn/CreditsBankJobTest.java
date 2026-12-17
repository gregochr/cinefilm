package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.credits.CreditsFrameReader;
import gregochr.cinefilm.credits.CreditsFrameReader.Job;
import gregochr.cinefilm.credits.DenseFrame;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The bank job with a faked frame reader: the files it writes, the chunks it asks for, the error file. */
class CreditsBankJobTest {

    private static final String RUN = "bank-20240331T233000Z";
    /** A 1,000 s film: the window is 400 s from 600 s, and the dense run starts 10 s before it. */
    private static final long FILM = 1_000_000;
    private static final long FROM = 590_000;
    private static final JsonMapper JSON = JsonMapper.builder().build();

    @TempDir
    Path temp;

    private final CreditsFrameReader reader = mock(CreditsFrameReader.class);
    private final Job job = mock(Job.class);
    private final ByteArrayOutputStream outBytes = new ByteArrayOutputStream();
    private CreditsBankJob bankJob;
    private Path media;
    private Path out;
    private Path export;

    @BeforeEach
    void setUp() throws IOException {
        bankJob = new CreditsBankJob(TestData.CLOCK, reader);
        media = Files.createDirectories(temp.resolve("media"));
        out = temp.resolve("out");
        export = temp.resolve("export.jsonl");
        Files.writeString(media.resolve("a.mkv"), "x");
        Files.writeString(media.resolve("b.mkv"), "x");
    }

    private static String line(long id, String path, long duration, String more) {
        return "{\"media_file_id\":%d,\"path\":\"%s\",\"duration_ms\":%d%s,\"film_title\":\"ignored\"}"
            .formatted(id, path, duration, more);
    }

    private void export(String... lines) throws IOException {
        Files.writeString(export, String.join("\n", lines) + "\n");
    }

    private CreditsBankOptions options(Long... only) {
        return new CreditsBankOptions(export, out, media, List.of(only));
    }

    private PrintStream print() {
        return new PrintStream(outBytes, true, StandardCharsets.UTF_8);
    }

    private String printed() {
        return outBytes.toString(StandardCharsets.UTF_8);
    }

    private Job open(String name) {
        return reader.open(eq(media.resolve(name).toAbsolutePath().normalize()), eq(FILM), any(Runnable.class));
    }

    /** The reader's answers for a film: the same frames the fixtures use, chunk by chunk. */
    private void jobReads() {
        when(job.activeAreaFrames()).thenReturn(BankFixtures.active());
        when(job.coarseFrames()).thenReturn(BankFixtures.coarse(600_000, FILM));
        when(job.denseRangeFrames(590_000, 300_000)).thenReturn(BankFixtures.dense(590_000, 890_000));
        when(job.denseRangeFrames(890_000, 110_000)).thenReturn(BankFixtures.dense(890_000, FILM));
        when(job.denseRangeFrames(800_000, 200_000)).thenReturn(BankFixtures.dense(800_000, FILM));
    }

    private JsonNode errorOf(long id) throws IOException {
        return JSON.readTree(Files.readString(out.resolve(RUN).resolve(id + ".error.json")));
    }

    @Test
    void aFileIsBankedAsConsecutiveFiveMinuteRangesFromTenSecondsBeforeTheWindow() throws IOException {
        jobReads();
        when(open("a.mkv")).thenReturn(job);
        export(line(7, "a.mkv", FILM, ""));

        Path runDir = bankJob.run(options(7L), print());

        assertThat(runDir).isEqualTo(out.resolve(RUN));
        CreditsBank bank = CreditsBank.open(runDir.resolve("7.bank.gz"));
        assertThat(bank.durationMs()).isEqualTo(FILM);
        assertThat(bank.denseFromMs()).isEqualTo(FROM);
        assertThat(bank.activeAreaFrames()).hasSize(5);
        assertThat(bank.coarseFrames()).hasSize(80);
        // Every candidate of the window has its whole range, with the frames of the chunk it falls in.
        assertThat(bank.denseFrames(600_000)).hasSize(600);
        assertThat(bank.denseFrames(600_000).getFirst().frame().toBytes())
            .isEqualTo(BankFixtures.frame(590_000).toBytes());
        assertThat(bank.denseFrames(995_000).getLast().offsetMs()).isEqualTo(999_500);
        assertThat(bank.denseFrames(900_000).get(20).frame().toBytes())
            .isEqualTo(BankFixtures.frame(900_000).toBytes());
        assertThat(runDir.resolve("7.bank.gz.part")).doesNotExist();
    }

    @Test
    void oneLinePerFileThenTheTotals() throws IOException {
        jobReads();
        when(open("a.mkv")).thenReturn(job);
        export(line(7, "a.mkv", FILM, ""), "", line(8, "gone.mkv", FILM, ""));

        bankJob.run(options(7L, 8L), print());

        // 5 active + 80 coarse + 820 dense frames, in a file that rounds to 0.0 MB.
        assertThat(printed()).isEqualTo("writing " + out.resolve(RUN) + "\n[1/2] 7 905 0.0 0.0 s\n"
            + "[2/2] 8 ERROR 0.0 s\ndone, 1 banked, 1 failed\n");
    }

    @Test
    void aLaterStartBanksOnlyTheRangesFromIt() throws IOException {
        jobReads();
        when(open("a.mkv")).thenReturn(job);
        export(line(7, "a.mkv", FILM, ",\"bank_from_ms\":800300"));

        Path runDir = bankJob.run(options(7L), print());

        assertThat(CreditsBank.open(runDir.resolve("7.bank.gz")).denseFromMs()).isEqualTo(800_000);
        verify(job).denseRangeFrames(800_000, 200_000);
    }

    @Test
    void aLastChunkWithNoPictureEndsTheDenseRunAndTheBankStillAnswersATailCandidate() throws IOException {
        jobReads();
        when(open("a.mkv")).thenReturn(job);
        when(job.denseRangeFrames(670_000, 300_000)).thenReturn(BankFixtures.dense(670_000, 970_000));
        when(job.denseRangeFrames(970_000, 30_000)).thenReturn(List.of());
        export(line(7, "a.mkv", FILM, ",\"bank_from_ms\":670000"));

        Path runDir = bankJob.run(options(7L), print());

        assertThat(printed()).endsWith("done, 1 banked, 0 failed\n");
        assertThat(CreditsBank.open(runDir.resolve("7.bank.gz")).denseFrames(900_000))
            .extracting(DenseFrame::offsetMs).first().isEqualTo(890_000L);
    }

    @Test
    void theDenseRunStartsAtTheWindowStartPlusAWholeNumberOfDenseFrames() {
        long window = 600_000;

        assertThat(CreditsBankJob.denseFrom(null, window)).isEqualTo(590_000);
        assertThat(CreditsBankJob.denseFrom(595_000L, window)).isEqualTo(595_000);
        assertThat(CreditsBankJob.denseFrom(595_499L, window)).isEqualTo(595_000);
        assertThat(CreditsBankJob.denseFrom(595_500L, window)).isEqualTo(595_500);
        assertThat(CreditsBankJob.denseFrom(700_499L, window)).isEqualTo(700_000);
        assertThat(CreditsBankJob.denseFrom(0L, window)).isZero();
    }

    @Test
    void theDenseRunNeverStartsBeforeTheFileAndKeepsTheWindowsOffsetWhenItHasOne() {
        // A window that starts 4 s in: the default would be 6 s before the file, so the first frame on the
        // window's grid (4 s plus a multiple of 500 ms) at or after 0 is at 0.
        assertThat(CreditsBankJob.denseFrom(null, 4_000)).isZero();
        // A window starting 250 ms past a dense frame: the grid is 250, 750, ... so 0 is not on it.
        assertThat(CreditsBankJob.denseFrom(0L, 600_250)).isEqualTo(250);
        assertThat(CreditsBankJob.denseFrom(-5L, 600_250)).isEqualTo(250);
        assertThat(CreditsBankJob.denseFrom(null, 5_250)).isEqualTo(250);
        assertThat(CreditsBankJob.denseFrom(249L, 600_250)).isEqualTo(250);
        assertThat(CreditsBankJob.denseFrom(750L, 600_250)).isEqualTo(750);
    }

    @Test
    void aStartAtOrPastTheEndOfTheFileIsAnError() throws IOException {
        jobReads();
        when(open("a.mkv")).thenReturn(job);
        export(line(7, "a.mkv", FILM, ",\"bank_from_ms\":1000000"));

        bankJob.run(options(7L), print());

        assertThat(errorOf(7).get("error").asString())
            .isEqualTo("IllegalArgumentException: bank_from_ms is not before the end of the file");
        assertThat(out.resolve(RUN).resolve("7.bank.gz")).doesNotExist();
    }

    @Test
    void aMissingFileIsWrittenAsAnErrorThatNamesNoPath() throws IOException {
        export(line(8, "gone.mkv", FILM, ""));

        bankJob.run(options(8L), print());

        JsonNode doc = errorOf(8);
        assertThat(doc.get("media_file_id").asLong()).isEqualTo(8);
        assertThat(doc.get("error").asString()).isEqualTo("NoSuchFileException: no such file under the media root");
        assertThat(doc.size()).isEqualTo(2);
    }

    @Test
    void aPathThatLeavesTheMediaRootIsAnError() throws IOException {
        Files.writeString(temp.resolve("secret.mkv"), "x");
        export(line(8, "../secret.mkv", FILM, ""));

        bankJob.run(options(8L), print());

        assertThat(errorOf(8).get("error").asString())
            .isEqualTo("IllegalArgumentException: path leaves the media root");
    }

    @Test
    void aReaderFailureLeavesNoFileAndTheRunGoesOn() throws IOException {
        jobReads();
        when(open("a.mkv")).thenReturn(job);
        when(open("b.mkv")).thenReturn(job);
        when(job.denseRangeFrames(890_000, 110_000)).thenThrow(
            new CreditsFrameReader.ReadException("ffmpeg failed on " + media.resolve("a.mkv")))
            .thenReturn(BankFixtures.dense(890_000, FILM));
        export(line(7, "a.mkv", FILM, ""), line(8, "b.mkv", FILM, ""));

        bankJob.run(options(7L, 8L), print());

        assertThat(errorOf(7).get("error").asString()).isEqualTo("ReadException: ffmpeg failed on <media>/a.mkv");
        try (Stream<Path> files = Files.list(out.resolve(RUN))) {
            assertThat(files.map(p -> p.getFileName().toString()).sorted())
                .containsExactly("7.error.json", "8.bank.gz");
        }
        assertThat(printed()).endsWith("done, 1 banked, 1 failed\n");
    }

    @Test
    void anIdTheExportLacksIsRefusedBeforeAnythingIsWritten() throws IOException {
        export(line(7, "a.mkv", FILM, ""));

        assertThatThrownBy(() -> bankJob.run(options(7L, 99L), print()))
            .isInstanceOf(IllegalArgumentException.class).hasMessage("media file id 99 is not in the export");
        assertThat(out).doesNotExist();
    }

    @Test
    void theCheckpointTheReaderIsGivenDoesNothing() throws IOException {
        jobReads();
        when(open("a.mkv")).thenAnswer(call -> {
            ((Runnable) call.getArgument(2)).run();
            return job;
        });
        export(line(7, "a.mkv", FILM, ""));

        bankJob.run(options(7L), print());

        assertThat(out.resolve(RUN).resolve("7.bank.gz")).exists();
    }

    @Test
    void aRunNeverReusesADirectory() throws IOException {
        jobReads();
        when(open("a.mkv")).thenReturn(job);
        export(line(7, "a.mkv", FILM, ""));
        bankJob.run(options(7L), print());
        long before = Files.size(out.resolve(RUN).resolve("7.bank.gz"));

        assertThatThrownBy(() -> bankJob.run(options(7L), print())).isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("this run's directory already exists");
        assertThat(Files.size(out.resolve(RUN).resolve("7.bank.gz"))).isEqualTo(before);
    }
}
