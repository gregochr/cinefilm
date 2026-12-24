package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.credits.CreditsRules;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

class CreditsExplainOptionsTest {

    @Test
    void everyFlagIsRead() {
        CreditsExplainOptions options = CreditsExplainOptions.parse(new String[] {"--export", "e.jsonl", "--only",
            "5, 7,9", "--out", "o", "--media", "/m"});

        assertThat(options.export()).isEqualTo(Path.of("e.jsonl"));
        assertThat(options.out()).isEqualTo(Path.of("o"));
        assertThat(options.media()).isEqualTo(Path.of("/m"));
        assertThat(options.only()).containsExactly(5L, 7L, 9L);
    }

    @Test
    void theMediaRootDefaultsToSlashMedia() {
        CreditsExplainOptions options = CreditsExplainOptions.parse(new String[] {"--export", "e", "--only", "1",
            "--out", "o"});

        assertThat(options.media()).isEqualTo(Path.of("/media"));
    }

    @Test
    void setValuesAreAppliedToTheDefaults() {
        CreditsExplainOptions options = CreditsExplainOptions.parse(new String[] {"--set", "MIN_TEXT_MS=40000",
            "--export", "e", "--only", "1", "--out", "o", "--set", "CARD_MIN_CHANGES=3"});

        assertThat(options.rules()).isEqualTo(CreditsRules.DEFAULTS.with("MIN_TEXT_MS", "40000")
            .with("CARD_MIN_CHANGES", "3"));
        assertThat(options.only()).containsExactly(1L);
    }

    @Test
    void aDuplicateOrUnknownOrBadSetIsRefused() {
        assertRefused("--set MIN_RUN_MS given twice", "--export", "e", "--only", "1", "--out", "o", "--set",
            "MIN_RUN_MS=1", "--set", "MIN_RUN_MS=2");
        assertRefused("Unknown tuning value NOPE", "--export", "e", "--only", "1", "--out", "o", "--set", "NOPE=1");
        assertRefused("needs a number, not 'x'", "--export", "e", "--only", "1", "--out", "o", "--set",
            "CRAWL_MATCH_MAX_ERROR=x");
    }

    private static void assertRefused(String message, String... args) {
        assertThatThrownBy(() -> CreditsExplainOptions.parse(args)).isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining(message);
    }

    @Test
    void aMissingOnlyIsRefused() {
        assertRefused("missing required flag --only", "--export", "e", "--out", "o");
    }

    @Test
    void aMissingExportOrOutIsRefused() {
        assertRefused("missing required flag --export", "--only", "1", "--out", "o");
        assertRefused("missing required flag --out", "--only", "1", "--export", "e");
    }

    @Test
    void anUnknownFlagOrAStrayWordIsRefused() {
        assertRefused("unknown argument --full", "--full", "1");
        assertRefused("unknown argument export", "export", "e");
    }

    @Test
    void aFlagWithNoValueOrGivenTwiceIsRefused() {
        assertRefused("flag --only needs a value", "--export", "e", "--only");
        assertRefused("flag --only given twice", "--only", "1", "--only", "2");
    }

    @Test
    void anIdThatIsNotANumberOrAnEmptyListIsRefused() {
        assertRefused("--only needs media file ids", "--export", "e", "--out", "o", "--only", "1,x");
        assertRefused("--only needs media file ids", "--export", "e", "--out", "o", "--only", "");
    }

    /** The command in the runbook parses: the arguments after the launcher are the tool's own. */
    @Test
    void theDocumentedCommandParsesAndNamesTheToolsClass() throws IOException, ClassNotFoundException {
        String text = Files.readString(Path.of("..", "docs", "engineering", "operations.md")).replace("\\\n", " ");
        String section = text.substring(text.indexOf("### Credits explain tool"),
            text.indexOf("### The sheet tool's command"));
        Matcher matcher = Pattern.compile("(?m)^docker run .*$").matcher(section);

        assertThat(matcher.find()).isTrue();
        String command = matcher.group();
        assertThat(command).contains("-Dloader.main=gregochr.cinefilm.credits.learn.CreditsExplainMain")
            .contains("--network none").contains("--entrypoint nice")
            .contains("-v /mnt/workhorse-films:/media:ro")
            .contains("-v ~/explain-files.jsonl:/in/explain-files.jsonl:ro")
            .contains("ghcr.io/gregochr/cinefilm:${CINEFILM_VERSION} -n 19 java ")
            .contains("-cp /app/app.jar org.springframework.boot.loader.launch.PropertiesLauncher ");
        String[] tail = command.substring(command.indexOf("PropertiesLauncher") + "PropertiesLauncher".length())
            .trim().split("\\s+");
        Matcher outMount = Pattern.compile("-v (~/\\S+):/out( |$)").matcher(command);
        assertThat(outMount.find()).isTrue();
        assertThat(section).contains("chown 1001:1001 " + outMount.group(1))
            .contains("mkdir -p " + outMount.group(1));
        CreditsExplainOptions options = CreditsExplainOptions.parse(tail);
        assertThat(options.export()).isEqualTo(Path.of("/in/explain-files.jsonl"));
        assertThat(options.out()).isEqualTo(Path.of("/out"));
        assertThat(options.only()).containsExactly(101L, 102L, 103L);
        assertThat(matcher.find()).isFalse();
        assertThat(Class.forName("gregochr.cinefilm.credits.learn.CreditsExplainMain")).isNotNull();
    }

    @Test
    void theUsageNamesEveryFlag() {
        assertThat(CreditsExplainOptions.USAGE).contains("--export", "--only", "--out", "--media");
    }
}
