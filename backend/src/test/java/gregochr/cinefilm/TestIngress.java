package gregochr.cinefilm;

import gregochr.cinefilm.auth.IngressPolicy;

/** The test secret behind {@link TrustedIngress}: an obviously fake value, 40 characters. */
public final class TestIngress {

    /** The header the proxy adds. */
    public static final String HEADER = IngressPolicy.HEADER;

    /** The fake secret the application is configured with in tests. */
    public static final String SECRET = "TestOnlyIngressSecretNotARealOne0123456789";

    private TestIngress() {
    }
}
