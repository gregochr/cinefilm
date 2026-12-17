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

class CreditsBankMainTest {

    private static final String RUN = "bank-20240331T233000Z";

    @TempDir
    Path temp;

    private final ByteArrayOutputStream outBytes = new ByteArrayOutputStream();
    private final ByteArrayOutputStream errBytes = new ByteArrayOutputStream();
    private CreditsBankJob job;
    private Path export;
    private Path out;

    @BeforeEach
    void setUp() throws IOException {
        job = new CreditsBankJob(TestData.CLOCK, mock(CreditsFrameReader.class));
        Files.createDirectories(temp.resolve("media"));
        export = Files.writeString(temp.resolve("e.jsonl"),
            "{\"media_file_id\":7,\"path\":\"gone.mkv\",\"duration_ms\":600000}\n");
        out = temp.resolve("out");
    }

    private int run(String... given) {
        return CreditsBankMain.run(given, new PrintStream(outBytes, true, StandardCharsets.UTF_8),
            new PrintStream(errBytes, true, StandardCharsets.UTF_8), job);
    }

    private String err() {
        return errBytes.toString(StandardCharsets.UTF_8);
    }

    @Test
    void aRunExitsZeroAndPrintsItsProgress() {
        int code = run("--export", export.toString(), "--only", "7", "--out", out.toString(), "--media",
            temp.resolve("media").toString());

        assertThat(code).isZero();
        assertThat(outBytes.toString(StandardCharsets.UTF_8)).isEqualTo("writing " + out.resolve(RUN)
            + "\n[1/1] 7 ERROR 0.0 s\ndone, 0 banked, 1 failed\n");
        assertThat(err()).isEmpty();
    }

    @Test
    void aBadFlagExitsOneWithTheMessageAndTheUsage() {
        int code = run("--export", export.toString(), "--out", out.toString());

        assertThat(code).isEqualTo(1);
        assertThat(err()).isEqualTo("bank: IllegalArgumentException: missing required flag --only\n"
            + CreditsBankOptions.USAGE + "\n");
        assertThat(out).doesNotExist();
    }

    @Test
    void theWorkDirectoryIsMadeForTheJobAndDeletedAfterwards() {
        List<Path> given = new ArrayList<>();

        int code = CreditsBankMain.runInWorkDir(new String[] {"--only", "7"},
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
        int code = CreditsBankMain.runInWorkDir(new String[0], new PrintStream(outBytes),
            new PrintStream(errBytes, true, StandardCharsets.UTF_8), temp.resolve("absent"), work -> job);

        assertThat(code).isEqualTo(1);
        assertThat(err()).isEqualTo("bank: NoSuchFileException: could not make a work directory\n");
    }

    @Test
    void mainReturnsNormallyOnSuccessAndWritesTheErrorOfAFileThatIsNotThere() throws IOException {
        CreditsBankMain.main(new String[] {"--export", export.toString(), "--only", "7", "--out", out.toString(),
            "--media", temp.resolve("media").toString()});

        try (var runs = Files.list(out)) {
            Path runDir = runs.findFirst().orElseThrow();
            assertThat(runDir.getFileName().toString()).matches("bank-\\d{8}T\\d{6}Z");
            assertThat(Files.readString(runDir.resolve("7.error.json")))
                .contains("\"error\":\"NoSuchFileException: no such file under the media root\"");
        }
    }
}
