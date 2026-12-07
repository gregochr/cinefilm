package gregochr.cinefilm.subtitle.drift;

/**
 * What {@link DriftMeasure} found for one file.
 *
 * @param measured false when the file has fewer than {@link DriftMeasure#MIN_CUES} cues; every other field is then
 *     zero, null or false
 * @param fOne f(1), the share of the cues' time over foreign speech at k = 1
 * @param fSlowToFast f(23.976/25)
 * @param fFastToSlow f(25/23.976)
 * @param khat the k other than 1 with the larger f (the slow-to-fast one on a tie), null when not measured
 * @param flagged whether f(k-hat) is at least {@link DriftMeasure#F_MIN} and exceeds f(1) by at least
 *     {@link DriftMeasure#GAIN_MIN}
 */
public record DriftResult(boolean measured, double fOne, double fSlowToFast, double fFastToSlow, DriftDirection khat,
        boolean flagged) {

    /** The result for a file with too few cues. */
    public static final DriftResult NOT_MEASURED = new DriftResult(false, 0.0, 0.0, 0.0, null, false);

    /**
     * Returns f at k-hat.
     *
     * @return f(k-hat), or 0 when not measured
     */
    public double fKhat() {
        if (khat == null) {
            return 0.0;
        }
        return khat == DriftDirection.SLOW_TO_FAST ? fSlowToFast : fFastToSlow;
    }
}
