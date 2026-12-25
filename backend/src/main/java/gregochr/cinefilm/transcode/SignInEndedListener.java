package gregochr.cinefilm.transcode;

import gregochr.cinefilm.auth.SignInEnded;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/** Ends a viewer's streaming sessions, live and remembered, when the sign-in they were made under ends. */
@Component
public class SignInEndedListener {

    private final SessionManager sessions;

    /** Creates the listener over the sessions. */
    public SignInEndedListener(SessionManager sessions) {
        this.sessions = sessions;
    }

    /** Ends what was made under a sign-in version below the event's; a newer version's sessions stay. */
    @EventListener
    public void signInEnded(SignInEnded ended) {
        sessions.endUser(ended.userId(), ended.belowVersion());
    }
}
