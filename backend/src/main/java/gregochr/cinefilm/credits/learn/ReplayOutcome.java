package gregochr.cinefilm.credits.learn;

/**
 * How one replayed film compares with the truth: where its credits really start, to the nearest 20 seconds, or that it
 * has none.
 */
enum ReplayOutcome {
    /** Nothing found, on a film that has credits. */
    MISSED,
    /** Nothing found, on a film with no credits. */
    NONE_OK,
    /** Found before the credits, or found on a film with no credits: it would cut into the story. */
    IN_STORY,
    /** Found at the credits' start, within the tolerances. */
    ON_TIME,
    /** Found after the credits started. */
    LATE,
    /** The analysis asked for dense frames the bank does not hold. */
    NOT_BANKED,
    /** The bank could not be read or the analysis failed. */
    ERROR;

    /** The truth is to the nearest 20 s, so a start up to this much before it is on time. */
    static final long EARLY_TOLERANCE_MS = 20_000;
    /** A start up to this much after the truth is on time. */
    static final long LATE_TOLERANCE_MS = 30_000;

    /**
     * Classifies a verdict against the truth.
     *
     * @param foundMs where the analysis put the start, or null when it did not find credits
     * @param truthMs where the credits really start, or null when the film has none
     * @return the outcome (never {@link #NOT_BANKED} or {@link #ERROR}, which the run decides)
     */
    static ReplayOutcome classify(Long foundMs, Long truthMs) {
        if (foundMs == null) {
            return truthMs == null ? NONE_OK : MISSED;
        }
        if (truthMs == null || foundMs < truthMs - EARLY_TOLERANCE_MS) {
            return IN_STORY;
        }
        return foundMs <= truthMs + LATE_TOLERANCE_MS ? ON_TIME : LATE;
    }
}
