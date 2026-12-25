package gregochr.cinefilm.auth;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;

/**
 * A viewer's sign-ins below a version are over, so what was made under them can be ended too. Published synchronously
 * and never for the owner. Whoever listens is not known here.
 *
 * @param userId       the viewer
 * @param belowVersion what was made under a sign-in version lower than this is over
 */
public record SignInEnded(long userId, long belowVersion) {

    private static final Logger LOG = LoggerFactory.getLogger(SignInEnded.class);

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
