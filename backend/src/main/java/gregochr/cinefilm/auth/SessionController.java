package gregochr.cinefilm.auth;

import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.util.Optional;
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
    private final HttpSessionSecurityContextRepository contexts = new HttpSessionSecurityContextRepository();

    /** Creates the controller over the sign-in rule. */
    public SessionController(SignInService signIns) {
        this.signIns = signIns;
    }

    @GetMapping("/api/session")
    ResponseEntity<Status> status() {
        return current().map(user -> ResponseEntity.ok(Status.of(user))).orElseGet(SessionController::refused);
    }

    @PostMapping("/api/session")
    ResponseEntity<Status> signIn(@RequestBody Login body, HttpServletRequest request,
                                  HttpServletResponse response) {
        Optional<SignedInUser> user = signIns.signIn(body.name(), body.password(), IngressFilter.isTrusted(request));
        if (user.isEmpty()) {
            return refused();
        }
        // A new session: nothing the old one held, whoever's it was, carries over.
        HttpSession old = request.getSession(false);
        if (old != null) {
            old.invalidate();
        }
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(user.get().toAuthentication());
        SecurityContextHolder.setContext(context);
        contexts.saveContext(context, request, response);
        return ResponseEntity.ok(Status.of(user.get()));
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
            session.invalidate();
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
}
