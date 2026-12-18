package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.credits.CreditsRules;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class FlagsTest {

    private static final List<String> FLAGS = List.of("a", "b");
    private static final List<String> SWITCHES = List.of("s");

    private static Map<String, String> parse(String... args) {
        return Flags.parse(args, FLAGS, SWITCHES, List.of("a"));
    }

    private static void assertRefused(String message, String... args) {
        assertThatThrownBy(() -> parse(args)).isInstanceOf(IllegalArgumentException.class).hasMessage(message);
    }

    @Test
    void flagsTakeTheirValueAndSwitchesStandAlone() {
        assertThat(parse("--a", "1", "--s", "--b", "2"))
            .containsOnly(Map.entry("a", "1"), Map.entry("s", "true"), Map.entry("b", "2"));
    }

    @Test
    void aSwitchAsTheLastWordIsFine() {
        assertThat(parse("--a", "1", "--s")).containsOnly(Map.entry("a", "1"), Map.entry("s", "true"));
    }

    @Test
    void aValueThatLooksLikeASwitchIsAValue() {
        assertThat(parse("--a", "--s")).containsOnly(Map.entry("a", "--s"));
    }

    @Test
    void refusalsAreOneLineEach() {
        assertRefused("unknown argument --z", "--a", "1", "--z", "2");
        assertRefused("unknown argument a", "a", "1");
        assertRefused("flag --a needs a value", "--a");
        assertRefused("flag --a given twice", "--a", "1", "--a", "2");
        assertRefused("flag --s given twice", "--a", "1", "--s", "--s");
        assertRefused("missing required flag --a", "--b", "2");
    }

    @Test
    void setPairsAreTakenOutOfTheLineAndAppliedToTheDefaults() {
        String[] args = {"--a", "1", "--set", "MIN_RUN_MS=70000", "--s", "--set", "CARD_MIN_CHANGES=3"};

        assertThat(Flags.withoutSets(args)).containsExactly("--a", "1", "--s");
        assertThat(Flags.rules(args)).isEqualTo(CreditsRules.DEFAULTS.with("MIN_RUN_MS", "70000")
            .with("CARD_MIN_CHANGES", "3"));
        assertThat(Flags.rules(new String[] {"--a", "1"})).isEqualTo(CreditsRules.DEFAULTS);
    }

    @Test
    void aSetWithoutAValueOrAnEqualsSignOrRepeatedIsRefused() {
        assertThatThrownBy(() -> Flags.rules(new String[] {"--set"})).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("flag --set needs a value");
        assertThatThrownBy(() -> Flags.rules(new String[] {"--set", "=1"}))
            .isInstanceOf(IllegalArgumentException.class).hasMessage("--set needs NAME=VALUE, not '=1'");
        assertThatThrownBy(() -> Flags.rules(new String[] {"--set", "MIN_RUN_MS=1", "--set", "MIN_RUN_MS=1"}))
            .isInstanceOf(IllegalArgumentException.class).hasMessage("--set MIN_RUN_MS given twice");
    }

    @Test
    void idsAreSeparatedByCommasAndTrimmed() {
        assertThat(Flags.ids("5, 7,9")).containsExactly(5L, 7L, 9L);
        assertThatThrownBy(() -> Flags.ids("1,x")).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("--only needs media file ids separated by commas");
        assertThatThrownBy(() -> Flags.ids("")).isInstanceOf(IllegalArgumentException.class);
    }
}
