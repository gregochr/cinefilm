package gregochr.cinefilm.auth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Re-checks the signed-in user on every request ({@link ViewerCheck}). A sign-in that no longer stands has its session
 * ended, {@link SignInEnded} is published for a viewer's, and the request goes on signed out. When the check itself
 * fails (the database is away) the request goes on signed out too, but the session is kept for when it can be checked
 * again.
 */
public class SessionCheckFilter extends OncePerRequestFilter {

    private static final Logger LOG = LoggerFactory.getLogger(SessionCheckFilter.class);

    private final ViewerCheck check;

    private final ApplicationEventPublisher events;

    /** Creates the filter over the check, announcing refused sign-ins through {@code events}. */
    public SessionCheckFilter(ViewerCheck check, ApplicationEventPublisher events) {
        this.check = check;
        this.events = events;
    }

    /** Runs again on an async dispatch: the security context is rebuilt for it. */
    @Override
    protected boolean shouldNotFilterAsyncDispatch() {
        return false;
    }

    /** Runs again on an error dispatch, for the same reason. */
    @Override
    protected boolean shouldNotFilterErrorDispatch() {
        return false;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        Optional<SignedInUser> user = SignedInUser.from(SecurityContextHolder.getContext().getAuthentication());
        if (user.isPresent()) {
            try {
                if (!check.stillStands(user.get())) {
                    HttpSession session = request.getSession(false);
                    if (session != null) {
                        SignInRegistry.end(session);
                    }
                    SecurityContextHolder.clearContext();
                    SignInEnded.publish(events, user.get());
                }
            } catch (RuntimeException e) {
                LOG.warn("Could not check a sign-in, so the request is refused: {}", e.getClass().getSimpleName());
                SecurityContextHolder.clearContext();
            }
        }
        chain.doFilter(request, response);
    }
}
