package gregochr.cinefilm.auth;

/** What came of a try that is logged. */
public enum SignInOutcome {

    /** A viewer signed in. */
    SIGNED_IN,

    /** A password was checked and refused. */
    REFUSED,

    /** A source was made to wait: logged once for the lockout, not for every try refused during it. */
    LOCKED_OUT
}
