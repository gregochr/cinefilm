package gregochr.cinefilm.auth;

import jakarta.servlet.http.HttpSession;
import jakarta.servlet.http.HttpSessionEvent;
import jakarta.servlet.http.HttpSessionIdListener;
import jakarta.servlet.http.HttpSessionListener;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * The live signed-in sessions, by user. A viewer has one at a time: a new sign-in ends the older one (and is never
 * refused). The one exception is a sign-in that was overtaken while it was being made (made with a password or
 * account state that has been replaced since): it is ended itself and leaves the newer one alone. The owner may have
 * any number. The container keeps it current as sessions end or change their id.
 *
 * <p>Sessions are always ended outside this object's lock: the container holds a session's own lock while it tells the
 * listeners it is going, so ending one while holding this lock could deadlock. {@link SignInEnded} is published outside
 * it too.
 */
@Component
public class SignInRegistry implements HttpSessionListener, HttpSessionIdListener {

    private record Live(long userId, Instant signedInAt, long version, HttpSession session) {
    }

    private final Map<String, Live> sessions = new HashMap<>();

    private final ApplicationEventPublisher events;

    /** Creates the registry; a viewer's new sign-in is announced through {@code events}. */
    public SignInRegistry(ApplicationEventPublisher events) {
        this.events = events;
    }

    /**
     * Records a new sign-in; a viewer's older sessions end, and {@link SignInEnded} is published for what was made
     * under them. A sign-in that was itself overtaken is ended, and announces nothing.
     */
    void register(SignedInUser user, HttpSession session) {
        List<HttpSession> ended;
        boolean overtaken;
        synchronized (this) {
            overtaken = sessions.values().stream()
                .anyMatch(live -> live.userId() == user.userId() && live.version() > user.signInVersion());
            if (overtaken) {
                ended = List.of(session);
            } else {
                ended = user.role() == Role.VIEWER ? take(user.userId(), Long.MAX_VALUE) : List.of();
                sessions.put(session.getId(),
                    new Live(user.userId(), user.signedInAt(), user.signInVersion(), session));
            }
        }
        ended.forEach(SignInRegistry::end);
        if (!overtaken) {
            SignInEnded.publish(events, user);
        }
    }

    /**
     * Ends the sessions of a user made before their sign-in version reached {@code version}. One made since, by a
     * sign-in that the change asking for this did not revoke, is left alone.
     */
    public void endOlder(long userId, long version) {
        List<HttpSession> theirs;
        synchronized (this) {
            theirs = take(userId, version);
        }
        theirs.forEach(SignInRegistry::end);
    }

    /** Whether a viewer has a session that would still pass the per-request check at {@code now}. */
    public synchronized boolean isSignedIn(AppUser user, Instant now) {
        return user.mayUseAt(now) && sessions.values().stream()
            .anyMatch(live -> live.userId() == user.getId() && live.version() == user.getSignInVersion()
                && now.isBefore(live.signedInAt().plus(ViewerCheck.LIFETIME)));
    }

    /** How many live sessions a user has. */
    synchronized long liveSessions(long userId) {
        return sessions.values().stream().filter(live -> live.userId() == userId).count();
    }

    // Removes a user's entries below a version and hands back their sessions. The caller holds the lock.
    private List<HttpSession> take(long userId, long below) {
        Predicate<Live> theirs = live -> live.userId() == userId && live.version() < below;
        List<HttpSession> taken = sessions.values().stream().filter(theirs).map(Live::session).toList();
        sessions.values().removeIf(theirs);
        return taken;
    }

    /**
     * Ends a session; one that has already ended is left as it is.
     *
     * @return false when the session had already ended; two calls at the same moment may both get true (Tomcat's
     *     {@code invalidate()} throws only once the session is fully invalid)
     */
    static boolean end(HttpSession session) {
        try {
            session.invalidate();
            return true;
        } catch (IllegalStateException alreadyEnded) {
            // Another request, or the idle timeout, got there first.
            return false;
        }
    }

    @Override
    public synchronized void sessionDestroyed(HttpSessionEvent event) {
        sessions.remove(event.getSession().getId());
    }

    @Override
    public synchronized void sessionIdChanged(HttpSessionEvent event, String oldSessionId) {
        Live live = sessions.remove(oldSessionId);
        if (live != null) {
            sessions.put(event.getSession().getId(), live);
        }
    }
}
