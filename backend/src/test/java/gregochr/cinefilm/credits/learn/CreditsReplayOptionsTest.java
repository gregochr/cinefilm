package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

class CreditsReplayOptionsTest {

    @Test
    void everyFlagIsRead() {
        CreditsReplayOptions options = CreditsReplayOptions.parse(new String[] {"--bank", "b", "--truth", "t.csv",
            "--out", "o", "--only", "5, 7", "--explain", "--cues", "c.jsonl", "--cards"});

        assertThat(options.bank()).isEqualTo(Path.of("b"));
        assertThat(options.truth()).isEqualTo(Path.of("t.csv"));
        assertThat(options.out()).isEqualTo(Path.of("o"));
        assertThat(options.only()).containsExactly(5L, 7L);
        assertThat(options.explain()).isTrue();
        assertThat(options.cues()).isEqualTo(Path.of("c.jsonl"));
        assertThat(options.cards()).isTrue();
    }

    @Test
    void onlyAndExplainAreOptional() {
        CreditsReplayOptions options = CreditsReplayOptions.parse(new String[] {"--bank", "b", "--truth", "t",
            "--out", "o"});

        assertThat(options.only()).isEmpty();
        assertThat(options.explain()).isFalse();
        assertThat(options.cues()).isNull();
        assertThat(options.cards()).isFalse();
    }

    private static void assertRefused(String message, String... args) {
        assertThatThrownBy(() -> CreditsReplayOptions.parse(args)).isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining(message);
    }

    @Test
    void aMissingRequiredFlagIsRefused() {
        assertRefused("missing required flag --bank", "--truth", "t", "--out", "o");
        assertRefused("missing required flag --truth", "--bank", "b", "--out", "o");
        assertRefused("missing required flag --out", "--bank", "b", "--truth", "t");
    }

    @Test
    void aBadFlagOrIdIsRefused() {
        assertRefused("unknown argument --media", "--media", "m");
        assertRefused("flag --bank needs a value", "--truth", "t", "--out", "o", "--bank");
        assertRefused("flag --explain given twice", "--bank", "b", "--truth", "t", "--out", "o", "--explain",
            "--explain");
        assertRefused("--only needs media file ids", "--bank", "b", "--truth", "t", "--out", "o", "--only", "x");
    }

    /** The command in the runbook parses: the arguments after the launcher are the tool's own. */
    @Test
    void theDocumentedCommandParsesAndNamesTheToolsClass() throws IOException, ClassNotFoundException {
        String text = Files.readString(Path.of("..", "docs", "engineering", "operations.md")).replace("\\\n", " ");
        String section = text.substring(text.indexOf("### Credits replay"), text.indexOf("### Credits frame bank"));
        Matcher matcher = Pattern.compile("(?m)^java .*$").matcher(section);

        assertThat(matcher.find()).isTrue();
        String command = matcher.group();
        assertThat(command).contains("-Dloader.main=gregochr.cinefilm.credits.learn.CreditsReplayMain")
            .contains("-cp backend/target/cinefilm-0.1.0-SNAPSHOT.jar org.springframework.boot.loader.launch"
                + ".PropertiesLauncher ");
        String[] tail = command.substring(command.indexOf("PropertiesLauncher") + "PropertiesLauncher".length())
            .trim().split("\\s+");
        CreditsReplayOptions options = CreditsReplayOptions.parse(tail);
        assertThat(options.bank()).isEqualTo(Path.of("~/credits-bank/bank-<UTC>"));
        assertThat(options.truth()).isEqualTo(Path.of("~/credits-bank/truth.csv"));
        assertThat(options.out()).isEqualTo(Path.of("~/credits-bank/out"));
        assertThat(options.cues()).isEqualTo(Path.of("~/credits-bank/cues.jsonl"));
        assertThat(section).contains("(cd backend && ./mvnw clean package -DskipTests)");
        assertThat(matcher.find()).isFalse();
        assertThat(Class.forName("gregochr.cinefilm.credits.learn.CreditsReplayMain")).isNotNull();
    }

    @Test
    void theUsageNamesEveryFlag() {
        assertThat(CreditsReplayOptions.USAGE).contains("--bank", "--truth", "--out", "--only", "--cues", "--cards",
            "--explain");
    }
}
