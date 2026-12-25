package gregochr.cinefilm.auth;

import java.time.Duration;

/** What came of a try at signing in. */
sealed interface SignInResult {

    /**
     * Signed in.
     *
     * @param user         who
     * @param sessionLimit how long the session may last at most; null for the owner, whose sessions keep the default
     */
    record SignedIn(SignedInUser user, Duration sessionLimit) implements SignInResult {
    }

    /** Refused. Every refusal looks the same to the caller. */
    record Refused() implements SignInResult {
    }

    /**
     * Not looked at: too many tries.
     *
     * @param retryAfter how long to wait
     */
    record Delayed(Duration retryAfter) implements SignInResult {
    }
}
