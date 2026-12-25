package gregochr.cinefilm.auth;

/** What a signed-in user may do. */
public enum Role {
    /** Everything. */
    OWNER,
    /** The catalogue and their own playback only ({@link SecurityConfig}'s allowlist). */
    VIEWER;

    /** The Spring Security authority that stands for this role. */
    String authority() {
        return "ROLE_" + name();
    }
}
