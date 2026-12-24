package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.TestData;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class CreditsReplayMainTest {

    @TempDir
    Path temp;

    private final ByteArrayOutputStream outBytes = new ByteArrayOutputStream();
    private final ByteArrayOutputStream errBytes = new ByteArrayOutputStream();
    private Path bank;
    private Path truth;
    private Path out;

    @BeforeEach
    void setUp() throws IOException {
        bank = Files.createDirectories(temp.resolve("bank"));
        truth = Files.writeString(temp.resolve("truth.csv"), "media_file_id,first_credit_ms\n7,450000\n");
        out = temp.resolve("out");
    }

    private int run(String... given) {
        return CreditsReplayMain.run(given, new PrintStream(outBytes, true, StandardCharsets.UTF_8),
            new PrintStream(errBytes, true, StandardCharsets.UTF_8), new CreditsReplayJob(TestData.CLOCK));
    }

    @Test
    void aRunExitsZeroAndPrintsItsSummary() throws IOException {
        ReplayFixtures.write(bank.resolve("7.bank.gz"), true);

        int code = run("--bank", bank.toString(), "--truth", truth.toString(), "--out", out.toString());

        assertThat(code).isZero();
        assertThat(outBytes.toString(StandardCharsets.UTF_8)).contains("[1/1] 7 ON_TIME\n")
            .endsWith("in story: none\n");
        assertThat(errBytes.toString(StandardCharsets.UTF_8)).isEmpty();
    }

    @Test
    void aBadFlagExitsOneWithTheMessageAndTheUsage() {
        int code = run("--bank", bank.toString(), "--out", out.toString());

        assertThat(code).isEqualTo(1);
        assertThat(errBytes.toString(StandardCharsets.UTF_8))
            .isEqualTo("replay: IllegalArgumentException: missing required flag --truth\n"
                + CreditsReplayOptions.USAGE + "\n");
        assertThat(out).doesNotExist();
    }

    @Test
    void anUnknownSetExitsOneWithTheMessageAndTheUsage() {
        int code = run("--bank", bank.toString(), "--truth", truth.toString(), "--out", out.toString(), "--set",
            "NOPE=1");

        assertThat(code).isEqualTo(1);
        assertThat(errBytes.toString(StandardCharsets.UTF_8))
            .isEqualTo("replay: IllegalArgumentException: Unknown tuning value NOPE\n"
                + CreditsReplayOptions.USAGE + "\n");
        assertThat(out).doesNotExist();
    }

    @Test
    void anUnreadableTruthFileOrBankDirectoryExitsOne() {
        assertThat(run("--bank", bank.toString(), "--truth", temp.resolve("none.csv").toString(), "--out",
            out.toString())).isEqualTo(1);
        assertThat(errBytes.toString(StandardCharsets.UTF_8)).startsWith("replay: NoSuchFileException: ");

        errBytes.reset();
        assertThat(run("--bank", temp.resolve("none").toString(), "--truth", truth.toString(), "--out",
            out.toString())).isEqualTo(1);
        assertThat(errBytes.toString(StandardCharsets.UTF_8)).startsWith("replay: NoSuchFileException: ");
    }

    @Test
    void aMalformedTruthFileExitsOne() throws IOException {
        Files.writeString(truth, "a,b\n");

        assertThat(run("--bank", bank.toString(), "--truth", truth.toString(), "--out", out.toString()))
            .isEqualTo(1);
        assertThat(errBytes.toString(StandardCharsets.UTF_8)).contains("the truth file's header must be");
    }

    @Test
    void mainReturnsNormallyWhenItRan() throws IOException {
        CreditsReplayMain.main(new String[] {"--bank", bank.toString(), "--truth", truth.toString(), "--out",
            out.toString()});

        try (var runs = Files.list(out)) {
            Path runDir = runs.findFirst().orElseThrow();
            assertThat(runDir.getFileName().toString()).matches("replay-\\d{8}T\\d{6}Z");
            assertThat(Files.readString(runDir.resolve("replay.csv"))).startsWith("media_file_id,verdict,");
        }
    }
}
