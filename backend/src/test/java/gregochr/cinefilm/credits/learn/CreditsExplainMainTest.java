package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.credits.CreditsFrameReader;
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

class CreditsExplainMainTest {

    private static final String RUN = "explain-20240331T233000Z";

    @TempDir
    Path temp;

    private final ByteArrayOutputStream outBytes = new ByteArrayOutputStream();
    private final ByteArrayOutputStream errBytes = new ByteArrayOutputStream();
    private CreditsExplainJob job;
    private Path export;
    private Path out;

    @BeforeEach
    void setUp() throws IOException {
        job = new CreditsExplainJob(TestData.CLOCK, mock(CreditsFrameReader.class));
        Files.createDirectories(temp.resolve("media"));
        export = Files.writeString(temp.resolve("e.jsonl"),
            "{\"media_file_id\":7,\"path\":\"gone.mkv\",\"duration_ms\":600000}\n");
        out = temp.resolve("out");
    }

    private int run(String... given) {
        return CreditsExplainMain.run(given, new PrintStream(outBytes, true, StandardCharsets.UTF_8),
            new PrintStream(errBytes, true, StandardCharsets.UTF_8), job);
    }

    private String out() {
        return outBytes.toString(StandardCharsets.UTF_8);
    }

    private String err() {
        return errBytes.toString(StandardCharsets.UTF_8);
    }

    @Test
    void aRunExitsZeroAndPrintsItsProgress() {
        int code = run("--export", export.toString(), "--only", "7", "--out", out.toString(), "--media",
            temp.resolve("media").toString());

        assertThat(code).isZero();
        assertThat(out()).isEqualTo("writing " + out.resolve(RUN) + "\n[1/1] 7 ERROR 0.0 s\n"
            + "done, 0 explained, 1 failed\n");
        assertThat(err()).isEmpty();
    }

    @Test
    void aBadFlagExitsOneWithTheMessageAndTheUsage() {
        int code = run("--export", export.toString(), "--out", out.toString());

        assertThat(code).isEqualTo(1);
        assertThat(err()).isEqualTo("explain: IllegalArgumentException: missing required flag --only\n"
            + CreditsExplainOptions.USAGE + "\n");
        assertThat(out()).isEmpty();
        assertThat(out).doesNotExist();
    }

    @Test
    void anUnknownSetExitsOneWithTheMessageAndTheUsage() {
        int code = run("--export", export.toString(), "--only", "7", "--out", out.toString(), "--set", "NOPE=1");

        assertThat(code).isEqualTo(1);
        assertThat(err()).isEqualTo("explain: IllegalArgumentException: Unknown tuning value NOPE\n"
            + CreditsExplainOptions.USAGE + "\n");
        assertThat(out()).isEmpty();
        assertThat(out).doesNotExist();
    }

    @Test
    void anUnreadableExportExitsOne() {
        int code = run("--export", temp.resolve("none.jsonl").toString(), "--only", "7", "--out", out.toString());

        assertThat(code).isEqualTo(1);
        assertThat(err()).startsWith("explain: NoSuchFileException: ");
    }

    @Test
    void aBadExportLineExitsOne() throws IOException {
        Files.writeString(export, "not json\n");

        int code = run("--export", export.toString(), "--only", "7", "--out", out.toString());

        assertThat(code).isEqualTo(1);
        assertThat(err()).startsWith("explain: ");
    }

    @Test
    void aRunDirectoryThatExistsExitsOne() throws IOException {
        Files.createDirectories(out.resolve(RUN));

        int code = run("--export", export.toString(), "--only", "7", "--out", out.toString());

        assertThat(code).isEqualTo(1);
        assertThat(err()).contains("this run's directory already exists");
    }

    @Test
    void theWorkDirectoryIsMadeForTheJobAndDeletedAfterwards() throws IOException {
        List<Path> given = new ArrayList<>();

        int code = CreditsExplainMain.runInWorkDir(new String[] {"--only", "7"},
            new PrintStream(outBytes, true, StandardCharsets.UTF_8),
            new PrintStream(errBytes, true, StandardCharsets.UTF_8), temp, work -> {
                given.add(work);
                assertThat(work).isDirectory().startsWith(temp);
                return job;
            });

        assertThat(code).isEqualTo(1);
        assertThat(given).hasSize(1);
        assertThat(given.getFirst()).doesNotExist();
    }

    @Test
    void aWorkDirectoryThatCannotBeMadeExitsOne() {
        int code = CreditsExplainMain.runInWorkDir(new String[0], new PrintStream(outBytes),
            new PrintStream(errBytes, true, StandardCharsets.UTF_8), temp.resolve("absent"), work -> job);

        assertThat(code).isEqualTo(1);
        assertThat(err()).isEqualTo("explain: NoSuchFileException: could not make a work directory\n");
    }

    @Test
    void mainReturnsNormallyOnSuccessAndWritesTheErrorOfAFileThatIsNotThere() throws IOException {
        CreditsExplainMain.main(new String[] {"--export", export.toString(), "--only", "7", "--out", out.toString(),
            "--media", temp.resolve("media").toString()});

        try (var runs = Files.list(out)) {
            Path runDir = runs.findFirst().orElseThrow();
            assertThat(runDir.getFileName().toString()).matches("explain-\\d{8}T\\d{6}Z");
            assertThat(Files.readString(runDir.resolve("7.json")))
                .contains("\"error\":\"NoSuchFileException: no such file under the media root\"");
        }
    }

    @Test
    void onlyANonZeroCodeExits() {
        List<Integer> exits = new ArrayList<>();

        CreditsExplainMain.exitOnFailure(0, exits::add);
        CreditsExplainMain.exitOnFailure(1, exits::add);

        assertThat(exits).containsExactly(1);
    }
}
