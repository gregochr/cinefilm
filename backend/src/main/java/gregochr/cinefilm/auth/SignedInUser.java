package gregochr.cinefilm.auth;

import java.io.Serializable;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.AuthenticatedPrincipal;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

/**
 * The principal of a signed-in session.
 *
 * @param userId     the {@link AppUser} id
 * @param name       the user's name
 * @param role       what the user may do
 * @param signedInAt when this sign-in was made
 * @param signInVersion the account's {@link AppUser#getSignInVersion()} as read with the password that was checked
 */
public record SignedInUser(long userId, String name, Role role, Instant signedInAt, long signInVersion)
    implements AuthenticatedPrincipal, Serializable {

    /** A sign-in to an account that has never had its sign-ins ended (version 0), and the owner's. */
    public SignedInUser(long userId, String name, Role role, Instant signedInAt) {
        this(userId, name, role, signedInAt, 0);
    }

    @Override
    public String getName() {
        return name;
    }

    /** The authentication a session holds for this sign-in. */
    public Authentication toAuthentication() {
        return UsernamePasswordAuthenticationToken.authenticated(this, null,
            List.of(new SimpleGrantedAuthority(role.authority())));
    }

    /** The user an authentication stands for; empty when it is not a signed-in one of ours. */
    static Optional<SignedInUser> from(Authentication authentication) {
        if (authentication != null && authentication.isAuthenticated()
            && authentication.getPrincipal() instanceof SignedInUser user) {
            return Optional.of(user);
        }
        return Optional.empty();
    }
}
