package gregochr.cinefilm.auth;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Optional;
import java.util.function.Function;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

/**
 * Decides who a name and password sign in, if anyone. A missing name (or {@code owner}) is the owner, who is let in
 * only on a trusted request and whose password is checked by {@link PasswordChecker}. Any other name is a viewer,
 * checked against the stored bcrypt hash.
 *
 * <p>So that the time taken tells nothing about which names exist, an unknown name, a viewer who may not sign in and
 * the owner's name on a public request each cost one bcrypt check too, against a hash of bytes nobody knows, made
 * anew at each start. {@link LoginThrottle} is asked before any password is checked.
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
    private final String dummyHash;

    /** Creates the service. */
    public SignInService(PasswordChecker ownerPassword, AppUserRepository users, PasswordEncoder encoder,
                         LoginThrottle throttle, Clock clock) {
        this.ownerPassword = ownerPassword;
        this.users = users;
        this.encoder = encoder;
        this.throttle = throttle;
        this.clock = clock;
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
     */
    SignInResult signIn(String name, String password, boolean trusted, String address) {
        // Refused on the input alone, whatever the accounts and the counts hold: no password is tried, so no check is
        // owed and nothing is counted.
        if (password == null || password.isBlank() || password.length() > MAX_PASSWORD_LENGTH
            || name != null && (name.length() > MAX_NAME_LENGTH || hasControlCharacter(name.strip()))) {
            return new SignInResult.Refused();
        }
        if (name == null || name.isBlank() || AppUser.OWNER_NAME.equals(AppUser.keyOf(name))) {
            return owner(password, trusted, address);
        }
        return viewer(AppUser.keyOf(name), password, trusted, address);
    }

    // No account's name holds one, and PostgreSQL refuses a NUL in a query (a 500).
    private static boolean hasControlCharacter(String name) {
        return name.chars().anyMatch(Character::isISOControl);
    }

    private SignInResult owner(String password, boolean trusted, String address) {
        var attempt = new LoginThrottle.Attempt(AppUser.OWNER_NAME, address, trusted, true, !trusted);
        return throttled(attempt, turn -> {
            if (!trusted) {
                encoder.matches(password, dummyHash);
                return new SignInResult.Refused();
            }
            if (!ownerPassword.matches(password)) {
                return new SignInResult.Refused();
            }
            turn.succeeded();
            return new SignInResult.SignedIn(
                new SignedInUser(AppUser.OWNER_ID, AppUser.OWNER_NAME, Role.OWNER, clock.instant()), null);
        });
    }

    private SignInResult viewer(String nameKey, String password, boolean trusted, String address) {
        Instant now = clock.instant();
        Optional<AppUser> named = users.findByNameKey(nameKey);
        var attempt = new LoginThrottle.Attempt(nameKey, address, trusted, named.isPresent(), true);
        return throttled(attempt, turn -> {
            Optional<AppUser> allowed = named.filter(user -> maySignIn(user, now));
            boolean matches = encoder.matches(password, allowed.map(AppUser::getPasswordHash).orElse(dummyHash));
            if (allowed.isEmpty() || !matches) {
                return new SignInResult.Refused();
            }
            turn.succeeded();
            AppUser user = allowed.get();
            return new SignInResult.SignedIn(new SignedInUser(user.getId(), user.getName(), user.getRole(), now),
                sessionLimit(user.getAccessUntil(), now));
        });
    }

    // Asks the throttle first: a try that must wait has no password looked at.
    private SignInResult throttled(LoginThrottle.Attempt attempt,
                                   Function<LoginThrottle.Turn, SignInResult> check) {
        LoginThrottle.Turn turn = throttle.admit(attempt);
        try {
            Optional<Duration> wait = turn.retryAfter();
            return wait.isPresent() ? new SignInResult.Delayed(wait.get()) : check.apply(turn);
        } finally {
            turn.release();
        }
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
