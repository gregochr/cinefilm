package gregochr.cinefilm.credits;

/**
 * The thresholds of the credits analysis that a replay does not change: the frame reader's timings and windows, the
 * active-area values, the edition guard and the analysis version. The tunable ones are in {@link CreditsRules}.
 * Each is biased to "late or nothing": a missed credits start costs the fallback, an early one interrupts the film.
 */
final class CreditsTuning {

    // ---- Active area -----------------------------------------------------------------------------------------

    /** A bar pixel is at or below this luma. */
    static final int BAR_MAX_LUMA = 18;
    /** A row or column is still a bar when at most this share of its pixels are above the bar luma. */
    static final double BAR_STRAY_SHARE = 0.002;
    /** An active area smaller than this share of the frame in either dimension is implausible. */
    static final double MIN_ACTIVE_SHARE = 0.5;

    // ---- Finding the start -----------------------------------------------------------------------------------

    /**
     * The version of the analysis. Raise it when a change should analyse the whole library again: a file whose stored
     * result has a lower version is due.
     */
    static final int ANALYSIS_VERSION = 2;

    /** The spacing of the coarse samples. */
    static final long SAMPLE_MS = 5_000;
    /** Motion must show within this long of the first text. */
    static final long MOTION_WINDOW_MS = 30_000;
    /** Windows to look for motion in start this many dense frames (5 s) apart, from the first text. */
    static final int MOTION_WINDOW_STEP_FRAMES = 10;
    /** At most this much black before the first text counts as the start. */
    static final long MAX_LEADING_BLACK_MS = 10_000;
    /** Dialogue this long after the found start contradicts it. */
    static final long MAX_DIALOGUE_AFTER_START_MS = 30_000;
    /** A silence this long ends the dialogue that counts. */
    static final long DIALOGUE_GAP_MS = 120_000;

    // ---- Edition guard ---------------------------------------------------------------------------------------

    /** The marker must be at least this percent into the edition. */
    static final int MIN_EDITION_PERCENT = 60;
    /** The marker must be at least this long before the edition's end. */
    static final long MIN_BEFORE_END_MS = 60_000;

    private CreditsTuning() {
    }
}
