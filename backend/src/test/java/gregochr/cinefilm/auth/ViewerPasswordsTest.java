package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** A viewer's generated password: its shape, its bits, and what of its typing does not matter. */
class ViewerPasswordsTest {

    @Test
    void thirtyTwoDifferentCharactersWithoutLookAlikesGiveEightyBitsInSixteen() {
        assertThat(ViewerPasswords.ALPHABET.chars().distinct().count()).isEqualTo(32);
        assertThat(ViewerPasswords.ALPHABET).doesNotContain("l", "o", "0", "1").isLowerCase();
        assertThat(ViewerPasswords.LENGTH).isEqualTo(16);
    }

    @Test
    void passwordsAreFourGroupsOfFourAndDoNotRepeat() {
        Set<String> made = new HashSet<>();
        for (int i = 0; i < 200; i++) {
            String password = ViewerPasswords.generate();
            assertThat(password).matches("([a-km-np-z2-9]{4}-){3}[a-km-np-z2-9]{4}");
            made.add(password);
        }

        assertThat(made).hasSize(200);
    }

    @ParameterizedTest
    @ValueSource(strings = {"abcd-efgh-ijkm-npqr", "abcdefghijkmnpqr", "ABCD-EFGH-IJKM-NPQR", "Abcd efgh ijkm npqr",
        "  abcd\u2013efgh\u2014ijkm\u00a0npqr\n"})
    void dashesSpacesAndCapitalsAreNotPartOfAPassword(String typed) {
        assertThat(ViewerPasswords.canonical(typed)).isEqualTo("abcdefghijkmnpqr");
    }

    @ParameterizedTest
    @ValueSource(strings = {"Amber Reel Quiet", "abcd-efgh-ijkm-npq", "abcd-efgh-ijkm-npqrs", "abcd-efgh-ijkm-npq0",
        "abcd_efgh_ijkm_npqr"})
    void anythingElseIsLeftAsTyped(String typed) {
        assertThat(ViewerPasswords.canonical(typed)).isEqualTo(typed);
    }
}
