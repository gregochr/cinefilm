package gregochr.cinefilm.people;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.config.BadRequestException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/** What a viewer may be called. */
class NameRulesTest {

    private static final String CHARACTERS = "A name may use letters, numbers, spaces and . ' - _";

    @ParameterizedTest
    @ValueSource(strings = {"A viewer", "v", "7", "O'Viewer", "O\u2019Viewer", "Viewer-2.0_b", "R\u00e9n\u00e9",
        "Owners"})
    void anOrdinaryNameIsKept(String name) {
        assertThat(NameRules.clean(name)).isEqualTo(name);
    }

    @Test
    void aNameIsTrimmedAndComposed() {
        assertThat(NameRules.clean("  Re\u0301ne\u0301  ")).isEqualTo("R\u00e9n\u00e9");
    }

    @Test
    void fortyCharactersIsTheLongest() {
        assertThat(NameRules.clean("n".repeat(40))).hasSize(40);
        assertThatThrownBy(() -> NameRules.clean("n".repeat(41))).isInstanceOf(BadRequestException.class)
            .hasMessage("A name is at most 40 characters");
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    void aMissingNameIsRefused(String name) {
        assertThatThrownBy(() -> NameRules.clean(name)).isInstanceOf(BadRequestException.class)
            .hasMessage("A name is required");
    }

    @ParameterizedTest
    @ValueSource(strings = {"a\u0000b", "a\tb", "a\u200bb", "<viewer>", "viewer@example.com", "...", "-"})
    void otherCharactersAndANameWithoutALetterOrDigitAreRefused(String name) {
        assertThatThrownBy(() -> NameRules.clean(name)).isInstanceOf(BadRequestException.class)
            .hasMessage(CHARACTERS);
    }

    @ParameterizedTest
    @ValueSource(strings = {"owner", "OWNER", " Owner "})
    void theOwnersNameIsReservedInAnyCase(String name) {
        assertThatThrownBy(() -> NameRules.clean(name)).isInstanceOf(BadRequestException.class)
            .hasMessage("That name is reserved");
    }
}
