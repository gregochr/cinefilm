package gregochr.cinefilm.auth;

import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

/**
 * Decides who a name and password sign in, if anyone. A missing name (or {@code owner}) is the owner, who is let in
 * only on a trusted request and whose password is checked by {@link PasswordChecker}. Any other name is a viewer,
 * checked against the stored bcrypt hash.
 *
 * <p>So that the time taken tells nothing about which names exist, an unknown name, a viewer who may not sign in and
 * the owner's name on a public request each cost one bcrypt check too, against {@link #DUMMY_HASH}.
 */
@Service
public class SignInService {

    /** The longest name that is looked at. */
    static final int MAX_NAME_LENGTH = 100;

    /** The longest password that is looked at. */
    static final int MAX_PASSWORD_LENGTH = 200;

    /** A real bcrypt hash that belongs to no account, at the cost the encoder uses for real ones. */
    static final String DUMMY_HASH = "{bcrypt}$2a$10$LDGzIYOeYN9EFGqcjFm/Ou43eIWLFiMxutFaIGYIdT2c.wHhP5EbC";

    private final PasswordChecker ownerPassword;
    private final AppUserRepository users;
    private final PasswordEncoder encoder;
    private final Clock clock;

    /** Creates the service. */
    public SignInService(PasswordChecker ownerPassword, AppUserRepository users, PasswordEncoder encoder,
                         Clock clock) {
        this.ownerPassword = ownerPassword;
        this.users = users;
        this.encoder = encoder;
        this.clock = clock;
    }

    /**
     * Who these sign in.
     *
     * @param name     the name as sent; null or blank means the owner
     * @param password the password as sent; may be null
     * @param trusted  whether the request came through the owner's proxy
     * @return the new sign-in, or empty when it is refused (every refusal looks the same to the caller)
     */
    Optional<SignedInUser> signIn(String name, String password, boolean trusted) {
        // Refused on the input alone, whatever the accounts hold, so no check is owed.
        if (password == null || password.isBlank() || password.length() > MAX_PASSWORD_LENGTH
            || name != null && (name.length() > MAX_NAME_LENGTH || hasControlCharacter(name.strip()))) {
            return Optional.empty();
        }
        if (name == null || name.isBlank() || AppUser.OWNER_NAME.equals(AppUser.keyOf(name))) {
            return owner(password, trusted);
        }
        return viewer(AppUser.keyOf(name), password);
    }

    // No account's name holds one, and PostgreSQL refuses a NUL in a query (a 500).
    private static boolean hasControlCharacter(String name) {
        return name.chars().anyMatch(Character::isISOControl);
    }

    private Optional<SignedInUser> owner(String password, boolean trusted) {
        if (!trusted) {
            encoder.matches(password, DUMMY_HASH);
            return Optional.empty();
        }
        if (!ownerPassword.matches(password)) {
            return Optional.empty();
        }
        return Optional.of(new SignedInUser(AppUser.OWNER_ID, AppUser.OWNER_NAME, Role.OWNER, clock.instant()));
    }

    private Optional<SignedInUser> viewer(String nameKey, String password) {
        Instant now = clock.instant();
        Optional<AppUser> allowed = users.findByNameKey(nameKey).filter(user -> maySignIn(user, now));
        boolean matches = encoder.matches(password, allowed.map(AppUser::getPasswordHash).orElse(DUMMY_HASH));
        return allowed.filter(user -> matches)
            .map(user -> new SignedInUser(user.getId(), user.getName(), user.getRole(), now));
    }

    // Only a viewer signs in by a stored hash: the owner's password is never one.
    private static boolean maySignIn(AppUser user, Instant now) {
        return user.getRole() == Role.VIEWER && user.getPasswordHash() != null && !user.isDisabled()
            && (user.getAccessUntil() == null || now.isBefore(user.getAccessUntil()));
    }
}
