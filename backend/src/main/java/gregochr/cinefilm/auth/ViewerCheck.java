package gregochr.cinefilm.auth;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * Whether a session's sign-in still stands. The owner's always does (the session's own idle timeout is its only end).
 * A viewer's ends seven days after it was made, however much it is used, or sooner: when the user is gone, disabled,
 * past {@code access_until}, no longer has the role, or has had its sign-ins ended since (a new password, a disabling:
 * {@link AppUser#getSignInVersion()}, which also beats a sign-in that was still being made at that moment). The user is
 * read every time, so nothing is late.
 */
@Component
public class ViewerCheck {

    /** How long a viewer's sign-in lasts. */
    static final Duration LIFETIME = Duration.ofDays(7);

    private final AppUserRepository users;
    private final Clock clock;

    /** Creates the check. */
    public ViewerCheck(AppUserRepository users, Clock clock) {
        this.users = users;
        this.clock = clock;
    }

    /** Whether this sign-in is still good. A failure to read the user is thrown, for the caller to refuse. */
    public boolean stillStands(SignedInUser signIn) {
        if (signIn.role() == Role.OWNER) {
            return true;
        }
        Instant now = clock.instant();
        return now.isBefore(signIn.signedInAt().plus(LIFETIME))
            && users.findById(signIn.userId())
                .filter(user -> user.getRole() == signIn.role() && user.mayUseAt(now)
                    && user.getSignInVersion() == signIn.signInVersion())
                .isPresent();
    }
}
