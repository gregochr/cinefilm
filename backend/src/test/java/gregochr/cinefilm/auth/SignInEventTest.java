package gregochr.cinefilm.auth;

import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** What of the client's own text a logged try keeps. */
class SignInEventTest {

    private static SignInEvent event(String address, String agent) {
        return new SignInEvent(null, NOW, SignInOutcome.REFUSED, address, agent);
    }

    @Test
    void theAddressAndAgentAreCutToTheirColumnsAtTheBoundary() {
        SignInEvent whole = event("a".repeat(64), "b".repeat(300));
        SignInEvent cut = event("a".repeat(65), "b".repeat(301));

        assertThat(whole.getClientAddress()).hasSize(64);
        assertThat(whole.getUserAgent()).hasSize(300);
        assertThat(cut.getClientAddress()).isEqualTo("a".repeat(64));
        assertThat(cut.getUserAgent()).isEqualTo("b".repeat(300));
    }

    @Test
    void controlCharactersGoAndASurrogatePairIsNotSplit() {
        SignInEvent event = event("192.0.2.1\u0000", "b".repeat(299) + "\uD83C\uDFAC");

        assertThat(event.getClientAddress()).isEqualTo("192.0.2.1");
        assertThat(event.getUserAgent()).isEqualTo("b".repeat(299));
    }

    @Test
    void aMissingAgentStaysMissing() {
        assertThat(event(null, null).getUserAgent()).isNull();
    }
}
