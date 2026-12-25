package gregochr.cinefilm.auth;

import com.fasterxml.jackson.annotation.JsonInclude;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.health.BoundedText;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Optional;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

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

    /**
     * The longest sign-in body read, in characters. The longest one that could sign anybody in (100 of name and 200 of
     * password, every character escaped) is under 2,000.
     */
    static final int MAX_BODY_CHARS = 4_096;

    private final SignInService signIns;
    private final SignInRegistry registry;
    private final JsonMapper mapper;
    private final ApplicationEventPublisher events;
    private final HttpSessionSecurityContextRepository contexts = new HttpSessionSecurityContextRepository();

    /** Creates the controller over the sign-in rule, the live sessions, the JSON mapper and the events. */
    public SessionController(SignInService signIns, SignInRegistry registry, JsonMapper mapper,
                             ApplicationEventPublisher events) {
        this.signIns = signIns;
        this.registry = registry;
        this.mapper = mapper;
        this.events = events;
    }

    @GetMapping("/api/session")
    ResponseEntity<Status> status() {
        return current().map(user -> ResponseEntity.ok(Status.of(user))).orElseGet(SessionController::refused);
    }

    /**
     * Signs in. Anyone may call this, so the body is read here with a hard stop at {@link #MAX_BODY_CHARS} characters,
     * before it is parsed: {@code @RequestBody} would build the whole of its strings, however long, before any length
     * check or the throttle. One over the limit is answered like any other malformed body, and tries no password.
     */
    @PostMapping(value = "/api/session", consumes = {"application/json", "application/*+json"})
    ResponseEntity<Status> signIn(HttpServletRequest request, HttpServletResponse response) throws IOException {
        Login body = login(request);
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
            // Announced before the new sign-in is answered, so it cannot end what is made under that one.
            SignInEnded.endSession(old, events);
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
            SignInEnded.endSession(session, events);
        }
        SecurityContextHolder.clearContext();
        return ResponseEntity.ok(Status.signedOut());
    }

    private Login login(HttpServletRequest request) throws IOException {
        String text = BoundedText.read(new InputStreamReader(request.getInputStream(), StandardCharsets.UTF_8),
            MAX_BODY_CHARS);
        if (text != null) {
            try {
                Login body = mapper.readValue(text, Login.class);
                if (body != null) {
                    return body;
                }
            } catch (JacksonException e) {
                // Answered below; the cause would quote the body, password included.
            }
        }
        throw new BadRequestException("Invalid request");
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
