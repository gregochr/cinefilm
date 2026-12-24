package gregochr.cinefilm.auth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Marks each request trusted or public ({@link IngressPolicy}). A public request carries no authentication: an
 * existing owner session (a replayed cookie, a kept browser profile) is dropped for that request, so every
 * {@code /api/**} route answers 401.
 */
public class IngressFilter extends OncePerRequestFilter {

    private static final String TRUSTED_ATTRIBUTE = IngressFilter.class.getName() + ".trusted";

    private final IngressPolicy policy;

    /** Creates the filter over the policy. */
    public IngressFilter(IngressPolicy policy) {
        this.policy = policy;
    }

    /** Whether the request was marked trusted. A request this filter never saw is public (fails closed). */
    public static boolean isTrusted(ServletRequest request) {
        return Boolean.TRUE.equals(request.getAttribute(TRUSTED_ATTRIBUTE));
    }

    /** Runs again on an async dispatch: the security context is rebuilt for it, so a public request stays public. */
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
        boolean trusted = policy.isTrusted(request);
        request.setAttribute(TRUSTED_ATTRIBUTE, trusted);
        if (!trusted) {
            SecurityContextHolder.clearContext();
        }
        chain.doFilter(request, response);
    }
}
