package gregochr.cinefilm.subtitle.drift;

/** The one-step slip between a 25 fps and a 23.976 fps release, either way (the kit's {@code KS}). */
public enum DriftDirection {

    /** A file timed for 23.976 fps played on a 25 fps cut (kit name {@code slow->fast}): k = 23.976 / 25. */
    SLOW_TO_FAST(23.976 / 25),
    /** A file timed for 25 fps played on a 23.976 fps cut (kit name {@code fast->slow}): k = 25 / 23.976. */
    FAST_TO_SLOW(25 / 23.976);

    private final double k;

    DriftDirection(double k) {
        this.k = k;
    }

    /**
     * Returns the factor cue times are multiplied by.
     *
     * @return k
     */
    public double k() {
        return k;
    }
}
