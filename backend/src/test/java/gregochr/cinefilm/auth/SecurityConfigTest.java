package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.crypto.password.PasswordEncoder;

/** The beans of {@link SecurityConfig}: the ingress policy, as the profile decides it, and the password encoder. */
class SecurityConfigTest {

    private static final String SECRET = "TestOnlyIngressSecretNotARealOne0123456789";

    private final SecurityConfig config = new SecurityConfig();

    private static MockEnvironment environment(String... profiles) {
        MockEnvironment env = new MockEnvironment();
        env.setActiveProfiles(profiles);
        return env;
    }

    private static MockHttpServletRequest bareLoopback() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr("127.0.0.1");
        return request;
    }

    @Test
    void storedPasswordsAreBcryptHashesNamingTheirAlgorithm() {
        PasswordEncoder encoder = config.passwordEncoder();

        String hash = encoder.encode("five words would go here");

        assertThat(hash).startsWith("{bcrypt}$2a$10$");
        assertThat(encoder.matches("five words would go here", hash)).isTrue();
        assertThat(encoder.matches("five words would go there", hash)).isFalse();
    }

    @Test
    void underProdAMissingSecretStopsTheApplicationStarting() {
        assertThatThrownBy(() -> config.ingressPolicy(environment("prod"), "", false))
            .isInstanceOf(IllegalStateException.class)
            .hasMessageContaining("CINEFILM_INGRESS_SECRET");
    }

    @Test
    void underProdAShortSecretStopsTheApplicationStarting() {
        assertThatThrownBy(() -> config.ingressPolicy(environment("prod"), "a".repeat(31), false))
            .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void underProdTheLoopbackSwitchIsIgnored() {
        IngressPolicy policy = config.ingressPolicy(environment("prod"), SECRET, true);

        assertThat(policy.isTrusted(bareLoopback())).isFalse();
    }

    @Test
    void inDevTheSwitchTrustsALoopbackRequestWithNoSecretConfigured() {
        IngressPolicy policy = config.ingressPolicy(environment("dev"), "", true);

        assertThat(policy.isTrusted(bareLoopback())).isTrue();
    }
}
