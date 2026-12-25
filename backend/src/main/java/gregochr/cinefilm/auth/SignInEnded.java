package gregochr.cinefilm.auth;

import jakarta.servlet.http.HttpSession;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;

/**
 * A viewer's sign-ins below a version are over, so what was made under them can be ended too. Published synchronously
 * and never for the owner. Whoever listens is not known here.
 *
 * <p>Two sign-ins made at the same instant share a version, so the first's event, arriving late, may end a stream just
 * made under the second; the same goes for a sign-out, a sign-in over the session, or a request refused, at that
 * instant. The player then makes a new one.
 *
 * @param userId       the viewer
 * @param belowVersion what was made under a sign-in version lower than this is over
 */
public record SignInEnded(long userId, long belowVersion) {

    private static final Logger LOG = LoggerFactory.getLogger(SignInEnded.class);

    /**
     * Ends a session and announces the end of the sign-in it holds. Who that is comes from the session's own stored
     * security context, not from the request, which may be somebody else's or have had its sign-in refused for now.
     * A session that holds none, or that had already ended (whatever ended it announces it, if it is to be announced),
     * announces nothing; two calls at the same moment may both announce ({@link SignInRegistry#end}).
     */
    static void endSession(HttpSession session, ApplicationEventPublisher events) {
        Optional<SignedInUser> held = heldBy(session);
        if (SignInRegistry.end(session)) {
            held.ifPresent(signIn -> publish(events, signIn));
        }
    }

    private static Optional<SignedInUser> heldBy(HttpSession session) {
        try {
            Object stored = session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY);
            return stored instanceof SecurityContext context
                ? SignedInUser.from(context.getAuthentication()) : Optional.empty();
        } catch (IllegalStateException alreadyEnded) {
            return Optional.empty();
        }
    }

    /**
     * Announces that this sign-in, and any of the same or an older version, has ended; nothing for the owner's. A
     * listener that fails is logged: it never fails the sign-in, sign-out or request that brought it about. Call it
     * holding no lock.
     */
    static void publish(ApplicationEventPublisher events, SignedInUser signIn) {
        if (signIn.role() != Role.VIEWER) {
            return;
        }
        try {
            events.publishEvent(new SignInEnded(signIn.userId(), signIn.signInVersion() + 1));
        } catch (RuntimeException e) {
            LOG.warn("Could not clean up after a sign-in that ended: {}", e.getClass().getSimpleName());
        }
    }
}
