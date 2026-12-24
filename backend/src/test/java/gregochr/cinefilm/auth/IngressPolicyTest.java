package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletRequest;

/** Who is trusted: the right secret always, a bare loopback request in dev only, nothing else. */
class IngressPolicyTest {

    private static final String SECRET = "TestOnlyIngressSecretNotARealOne0123456789";

    private static MockHttpServletRequest request(String remoteAddr, String header, String value) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(remoteAddr);
        if (header != null) {
            request.addHeader(header, value);
        }
        return request;
    }

    @Test
    void theRightSecretIsTrustedFromAnyAddress() {
        IngressPolicy policy = new IngressPolicy(SECRET, false, true);

        assertThat(policy.isTrusted(request("203.0.113.9", IngressPolicy.HEADER, SECRET))).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"wrong", "", " ", SECRET + "x", "x" + SECRET, "TESTONLYINGRESSSECRETNOTAREALONE0123456789",
        "TestOnlyIngressSecretNotARealOne012345678"})
    void anyOtherValueIsPublic(String value) {
        IngressPolicy policy = new IngressPolicy(SECRET, false, true);

        assertThat(policy.isTrusted(request("127.0.0.1", IngressPolicy.HEADER, value))).isFalse();
    }

    @Test
    void aBlankOrNullConfiguredSecretNeverMatchesEvenAnEmptyHeader() {
        for (String blank : new String[] {"", null}) {
            IngressPolicy policy = new IngressPolicy(blank, false, false);

            assertThat(policy.isTrusted(request("127.0.0.1", IngressPolicy.HEADER, ""))).isFalse();
            assertThat(policy.isTrusted(request("127.0.0.1", null, null))).isFalse();
        }
    }

    @Test
    void withTheLoopbackExceptionOffABareLoopbackRequestIsPublic() {
        IngressPolicy policy = new IngressPolicy(SECRET, false, false);

        assertThat(policy.isTrusted(request("127.0.0.1", null, null))).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"127.0.0.1", "::1", "0:0:0:0:0:0:0:1"})
    void inDevABareLoopbackRequestIsTrusted(String address) {
        IngressPolicy policy = new IngressPolicy("", true, false);

        assertThat(policy.isTrusted(request(address, null, null))).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"192.168.1.20", "100.64.0.7", "203.0.113.9", "fd7a:115c:a1e0::1"})
    void inDevARequestFromAnyOtherAddressIsPublic(String address) {
        IngressPolicy policy = new IngressPolicy("", true, false);

        assertThat(policy.isTrusted(request(address, null, null))).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"X-Forwarded-For", "x-forwarded-proto", "X-Forwarded-Host", "Forwarded", "X-Real-IP",
        "Tailscale-Funnel-Request", "tailscale-user-login"})
    void inDevALoopbackRequestWithAForwardingHeaderIsPublic(String header) {
        IngressPolicy policy = new IngressPolicy("", true, false);

        assertThat(policy.isTrusted(request("127.0.0.1", header, "127.0.0.1"))).isFalse();
    }

    @Test
    void inDevALoopbackRequestWithUnrelatedHeadersIsStillTrusted() {
        IngressPolicy policy = new IngressPolicy("", true, false);
        MockHttpServletRequest request = request("127.0.0.1", "X-CineFilm", "1");
        request.addHeader("Accept", "application/json");

        assertThat(policy.isTrusted(request)).isTrue();
    }

    @Test
    void inDevTheValvesAnswerBeatsWhatTheRequestLooksLikeAfterTomcatRewroteIt() {
        IngressPolicy policy = new IngressPolicy("", true, false);
        MockHttpServletRequest forwarded = request("127.0.0.1", null, null);
        forwarded.setAttribute(SocketPeerValve.ATTRIBUTE, false);
        MockHttpServletRequest bare = request("203.0.113.9", "X-Forwarded-For", "8.8.8.8");
        bare.setAttribute(SocketPeerValve.ATTRIBUTE, true);

        assertThat(policy.isTrusted(forwarded)).isFalse();
        assertThat(policy.isTrusted(bare)).isTrue();
    }

    @Test
    void underProdTheLoopbackExceptionAndTheValvesAnswerAreIgnoredWhateverTheSwitchSays() {
        IngressPolicy policy = new IngressPolicy(SECRET, true, true);
        MockHttpServletRequest valved = request("127.0.0.1", null, null);
        valved.setAttribute(SocketPeerValve.ATTRIBUTE, true);

        assertThat(policy.isTrusted(request("127.0.0.1", null, null))).isFalse();
        assertThat(policy.isTrusted(request("::1", null, null))).isFalse();
        assertThat(policy.isTrusted(valved)).isFalse();
        assertThat(policy.isTrusted(request("127.0.0.1", IngressPolicy.HEADER, SECRET))).isTrue();
    }

    @Test
    void prodRefusesToStartWithoutASecret() {
        assertThatThrownBy(() -> new IngressPolicy("", false, true))
            .isInstanceOf(IllegalStateException.class)
            .hasMessageContaining("CINEFILM_INGRESS_SECRET")
            .hasMessageContaining("32");
        assertThatThrownBy(() -> new IngressPolicy(null, false, true)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void prodRefusesAShortSecretAndAcceptsExactlyThirtyTwoCharacters() {
        String thirtyOne = "a".repeat(31);

        assertThatThrownBy(() -> new IngressPolicy(thirtyOne, false, true))
            .isInstanceOf(IllegalStateException.class)
            .hasMessageNotContaining(thirtyOne);
        assertThat(new IngressPolicy("a".repeat(32), false, true)
            .isTrusted(request("203.0.113.9", IngressPolicy.HEADER, "a".repeat(32)))).isTrue();
    }
}
