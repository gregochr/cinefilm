package gregochr.cinefilm.auth;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Optional;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

/**
 * Decides who a name and password sign in, if anyone. A missing name (or {@code owner}) is the owner, who is let in
 * only on a trusted request and whose password is checked by {@link PasswordChecker}. Any other name is a viewer,
 * checked against the stored bcrypt hash.
 *
 * <p>So that the time taken tells nothing about which names exist, an unknown name, a viewer who may not sign in and
 * the owner's name on a public request each cost one bcrypt check too, against a hash of bytes nobody knows, made
 * anew at each start. {@link LoginThrottle} is asked before any account is looked up or any password checked.
 *
 * <p>What came of a try is handed to the log ({@link SignInLog}, which writes it later, so that no answer waits)
 * after the password check, and after its turn at the throttle is given back: a viewer's sign-in, a refused password,
 * and the start of a lockout. The owner's sign-ins, a try refused on its input alone and one refused while the checks
 * were busy are not.
 */
@Service
public class SignInService {

    /** The longest name that is looked at. */
    static final int MAX_NAME_LENGTH = 100;

    /** The longest password that is looked at. */
    static final int MAX_PASSWORD_LENGTH = 200;

    private static final int DUMMY_PASSWORD_BYTES = 32;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final PasswordChecker ownerPassword;
    private final AppUserRepository users;
    private final PasswordEncoder encoder;
    private final LoginThrottle throttle;
    private final Clock clock;
    private final SignInLog log;
    private final String dummyHash;

    // What came of a try, and the viewer whose name it was, if it was a viewer's.
    private record Attempt(SignInResult result, Long viewerId) {
    }

    /** Creates the service. */
    public SignInService(PasswordChecker ownerPassword, AppUserRepository users, PasswordEncoder encoder,
                         LoginThrottle throttle, Clock clock, SignInLog log) {
        this.ownerPassword = ownerPassword;
        this.users = users;
        this.encoder = encoder;
        this.throttle = throttle;
        this.clock = clock;
        this.log = log;
        byte[] unknown = new byte[DUMMY_PASSWORD_BYTES];
        RANDOM.nextBytes(unknown);
        this.dummyHash = encoder.encode(Base64.getEncoder().encodeToString(unknown));
    }

    /**
     * Who these sign in.
     *
     * @param name     the name as sent; null or blank means the owner
     * @param password the password as sent; may be null
     * @param trusted  whether the request came through the owner's proxy
     * @param address  the client's address
     * @param userAgent what the client says it is, for the log; may be null
     */
    SignInResult signIn(String name, String password, boolean trusted, String address, String userAgent) {
        // Refused on the input alone, whatever the accounts and the counts hold: no password is tried, so no check is
        // owed and nothing is counted.
        if (password == null || password.isBlank() || password.length() > MAX_PASSWORD_LENGTH
            || name != null && (name.length() > MAX_NAME_LENGTH || hasControlCharacter(name.strip()))) {
            return new SignInResult.Refused();
        }
        String nameKey = name == null || name.isBlank() ? AppUser.OWNER_NAME : AppUser.keyOf(name);
        boolean owner = trusted && AppUser.OWNER_NAME.equals(nameKey);
        // Asked before anything is looked up, for every name alike: a try that must wait costs nothing more.
        LoginThrottle.Turn turn = throttle.admit(address, trusted, !owner);
        Attempt attempt;
        try {
            Optional<Duration> wait = turn.retryAfter();
            if (wait.isPresent()) {
                if (turn.startsLockout()) {
                    log.record(SignInOutcome.LOCKED_OUT, null, address, userAgent);
                }
                return new SignInResult.Delayed(wait.get());
            }
            attempt = owner ? owner(password) : viewer(nameKey, password);
            if (attempt.result() instanceof SignInResult.SignedIn) {
                turn.succeeded();
            }
        } finally {
            turn.release();
        }
        if (attempt.result() instanceof SignInResult.Refused) {
            log.record(SignInOutcome.REFUSED, attempt.viewerId(), address, userAgent);
        } else if (attempt.viewerId() != null) {
            log.record(SignInOutcome.SIGNED_IN, attempt.viewerId(), address, userAgent);
        }
        return attempt.result();
    }

    // No account's name holds one, and PostgreSQL refuses a NUL in a query (a 500).
    private static boolean hasControlCharacter(String name) {
        return name.chars().anyMatch(Character::isISOControl);
    }

    private Attempt owner(String password) {
        if (!ownerPassword.matches(password)) {
            return new Attempt(new SignInResult.Refused(), null);
        }
        return new Attempt(new SignInResult.SignedIn(
            // The owner's row is id 1 (the V43 migration); the owner's password is not stored in it.
            new SignedInUser(AppUser.OWNER_ID, AppUser.OWNER_NAME, Role.OWNER, clock.instant()), null), null);
    }

    // Every other try, the owner's name on a public request included: its row is no viewer's, so it is refused.
    private Attempt viewer(String nameKey, String password) {
        Instant now = clock.instant();
        Optional<AppUser> named = users.findByNameKey(nameKey);
        Long viewerId = named.filter(user -> user.getRole() == Role.VIEWER).map(AppUser::getId).orElse(null);
        Optional<AppUser> allowed = named.filter(user -> maySignIn(user, now));
        boolean matches = encoder.matches(ViewerPasswords.canonical(password),
            allowed.map(AppUser::getPasswordHash).orElse(dummyHash));
        if (allowed.isEmpty() || !matches) {
            return new Attempt(new SignInResult.Refused(), viewerId);
        }
        AppUser user = allowed.get();
        return new Attempt(new SignInResult.SignedIn(new SignedInUser(user.getId(), user.getName(), user.getRole(), now,
            user.getSignInVersion()), sessionLimit(user.getAccessUntil(), now)), viewerId);
    }

    private static Duration sessionLimit(Instant accessUntil, Instant now) {
        if (accessUntil == null || !accessUntil.isBefore(now.plus(ViewerCheck.LIFETIME))) {
            return ViewerCheck.LIFETIME;
        }
        return Duration.between(now, accessUntil);
    }

    // Only a viewer signs in by a stored hash: the owner's password is never one.
    private static boolean maySignIn(AppUser user, Instant now) {
        return user.getRole() == Role.VIEWER && user.getPasswordHash() != null && user.mayUseAt(now);
    }
}
