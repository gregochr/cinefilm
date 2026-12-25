package gregochr.cinefilm.auth;

import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.time.Duration;
import java.util.Optional;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** Sign in, sign out and auth status. */
@RestController
public class SessionController {

    /** Body of {@code POST /api/session}; a missing or blank name means the owner. */
    public record Login(String name, String password) {

        /** Shows neither value: Spring logs request bodies at debug level. */
        @Override
        public String toString() {
            return "Login[name=***, password=***]";
        }
    }

    /** Auth status; signed out, {@code name} and {@code role} are left out. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Status(boolean authenticated, String name, Role role) {

        static Status signedOut() {
            return new Status(false, null, null);
        }

        static Status of(SignedInUser user) {
            return new Status(true, user.name(), user.role());
        }
    }

    private final SignInService signIns;
    private final SignInRegistry registry;
    private final HttpSessionSecurityContextRepository contexts = new HttpSessionSecurityContextRepository();

    /** Creates the controller over the sign-in rule and the live sessions. */
    public SessionController(SignInService signIns, SignInRegistry registry) {
        this.signIns = signIns;
        this.registry = registry;
    }

    @GetMapping("/api/session")
    ResponseEntity<Status> status() {
        return current().map(user -> ResponseEntity.ok(Status.of(user))).orElseGet(SessionController::refused);
    }

    @PostMapping("/api/session")
    ResponseEntity<Status> signIn(@RequestBody Login body, HttpServletRequest request,
                                  HttpServletResponse response) {
        SignInResult result = signIns.signIn(body.name(), body.password(), IngressFilter.isTrusted(request),
            request.getRemoteAddr(), request.getHeader(HttpHeaders.USER_AGENT));
        if (result instanceof SignInResult.Delayed delayed) {
            return tooMany(delayed.retryAfter());
        }
        if (!(result instanceof SignInResult.SignedIn signedIn)) {
            return refused();
        }
        // A new session: nothing the old one held, whoever's it was, carries over.
        HttpSession old = request.getSession(false);
        if (old != null) {
            SignInRegistry.end(old);
        }
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(signedIn.user().toAuthentication());
        SecurityContextHolder.setContext(context);
        contexts.saveContext(context, request, response);
        HttpSession session = request.getSession(false);
        if (signedIn.sessionLimit() != null) {
            session.setMaxInactiveInterval((int) wholeSeconds(signedIn.sessionLimit()));
        }
        // Last: from here another sign-in of the same viewer may end this session at any moment.
        registry.register(signedIn.user(), session);
        return ResponseEntity.ok(Status.of(signedIn.user()));
    }

    @DeleteMapping("/api/session")
    ResponseEntity<Status> signOut(HttpServletRequest request) {
        // A public request must not be able to end the owner's session (a replayed cookie, a forged request); a
        // viewer may sign out from anywhere. IngressFilter has already dropped an owner's sign-in from such a request.
        if (!IngressFilter.isTrusted(request) && current().isEmpty()) {
            return refused();
        }
        HttpSession session = request.getSession(false);
        if (session != null) {
            SignInRegistry.end(session);
        }
        SecurityContextHolder.clearContext();
        return ResponseEntity.ok(Status.signedOut());
    }

    private static Optional<SignedInUser> current() {
        return SignedInUser.from(SecurityContextHolder.getContext().getAuthentication());
    }

    private static ResponseEntity<Status> refused() {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Status.signedOut());
    }

    private static ResponseEntity<Status> tooMany(Duration wait) {
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
            .header(HttpHeaders.RETRY_AFTER, Long.toString(wholeSeconds(wait)))
            .body(Status.signedOut());
    }

    // Rounded up, so a wait is never told as shorter than it is (and never as 0).
    private static long wholeSeconds(Duration duration) {
        return duration.plusNanos(999_999_999).toSeconds();
    }
}
