package gregochr.cinefilm.auth;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Enumeration;
import java.util.Locale;
import java.util.Set;

/**
 * Decides whether a request came through the owner's own proxy (trusted) or from anywhere else (public).
 *
 * <p>The tailnet Caddy site (and the loopback recovery site) add {@code X-CineFilm-Trusted: <secret>}, replacing any
 * copy the client sent. A request is trusted only when that header equals the configured secret, compared in
 * constant time. A missing, wrong or unconfigured secret means public, so a mistake (the app published straight to the
 * internet) exposes only what a public request may reach.
 *
 * <p>In the dev profile only, a request from the loopback interface with no forwarding headers also counts as trusted
 * (the Vite dev server and curl send no secret). That exception is switched off whenever {@code prod} is active.
 */
public final class IngressPolicy {

    /** The header the proxy adds; every Caddy site's access log deletes it. */
    public static final String HEADER = "X-CineFilm-Trusted";

    /** Shortest secret the prod profile starts with. */
    public static final int MIN_SECRET_LENGTH = 32;

    private static final Set<String> LOOPBACK = Set.of("127.0.0.1", "::1", "0:0:0:0:0:0:0:1");

    private final byte[] secret;
    private final boolean trustLoopback;

    /**
     * Creates the policy.
     *
     * @param secret        the configured secret (blank when none)
     * @param trustLoopback whether a loopback request without the header counts as trusted (dev only)
     * @param prod          whether the {@code prod} profile is active: the secret is then required and the
     *                      loopback exception is ignored
     * @throws IllegalStateException in prod when the secret is missing or shorter than {@link #MIN_SECRET_LENGTH}
     */
    public IngressPolicy(String secret, boolean trustLoopback, boolean prod) {
        String value = secret == null ? "" : secret;
        if (prod && value.length() < MIN_SECRET_LENGTH) {
            throw new IllegalStateException("CINEFILM_INGRESS_SECRET must be set to at least "
                + MIN_SECRET_LENGTH + " characters when the prod profile is active");
        }
        this.secret = value.getBytes(StandardCharsets.UTF_8);
        this.trustLoopback = trustLoopback && !prod;
    }

    /** Whether this request is trusted: the right secret, or (dev only) a bare loopback request. */
    public boolean isTrusted(HttpServletRequest request) {
        String presented = request.getHeader(HEADER);
        if (secret.length > 0 && presented != null
            && MessageDigest.isEqual(secret, presented.getBytes(StandardCharsets.UTF_8))) {
            return true;
        }
        return trustLoopback && isBareLoopback(request);
    }

    // Under server.forward-headers-strategy=native Tomcat rewrites getRemoteAddr() from X-Forwarded-For when the
    // peer is internal (loopback included) and then deletes that header, so by the time this runs neither says what
    // the socket saw. SocketPeerValve works it out first and leaves the answer; without the valve (MockMvc has no
    // socket) the request as it stands is all there is.
    private static boolean isBareLoopback(HttpServletRequest request) {
        Object recorded = request.getAttribute(SocketPeerValve.ATTRIBUTE);
        if (recorded instanceof Boolean bare) {
            return bare;
        }
        return isBareLoopback(request.getRemoteAddr(), request.getHeaderNames());
    }

    /**
     * Whether a request is a plain local one: the socket peer is loopback and no header says a proxy handled it
     * ({@code X-Forwarded-*}, {@code Forwarded}, {@code X-Real-IP}, {@code Tailscale-*}).
     *
     * @param peer        the address of the socket peer
     * @param headerNames the names of the request's headers
     */
    static boolean isBareLoopback(String peer, Enumeration<String> headerNames) {
        if (!LOOPBACK.contains(peer)) {
            return false;
        }
        for (String name : Collections.list(headerNames)) {
            String lower = name.toLowerCase(Locale.ROOT);
            if (lower.startsWith("x-forwarded-") || lower.equals("forwarded") || lower.startsWith("tailscale-")
                || lower.equals("x-real-ip")) {
                return false;
            }
        }
        return true;
    }
}
