package gregochr.cinefilm.subtitle;

/**
 * The rules the drift check and the retime share (docs/engineering/subtitle-drift-check-plan.md, "What it runs on" and
 * "What a flag does"). Pure.
 */
final class DriftRule {

    private static final double SNAP = 1e-9;

    private DriftRule() {
    }

    /**
     * The k a download plays at without any drift fix: 1 on an OFF or OFF_FITS row, on a row whose retime is not
     * decided yet and whose stated k is 1, and when the stated or the film's rate is unknown; otherwise the stated k.
     *
     * @param row the download
     * @param film the film's rate, or null when unknown
     * @return the played k, or null when the row's retime is not decided and its stated k is not 1 (its k is about to
     *     change, so there is nothing to measure yet)
     */
    static Double playedK(SubtitleSidecar row, Double film) {
        RetimeChoice choice = row.getRetime();
        if (choice == RetimeChoice.OFF || choice == RetimeChoice.OFF_FITS) {
            return 1.0;
        }
        double k = FrameRateRetime.factor(row.getTimedFps(), film);
        return choice == null && k != 1.0 ? null : k;
    }

    /**
     * The k a flag asks for: the played k it was measured at times its factor.
     *
     * @param row the download
     * @return the target k, or null when the row has no flag; exactly 1.0 when the product is 1 to rounding (a flag
     *     that undoes the stated k: the file then plays as it was made)
     */
    static Double target(SubtitleSidecar row) {
        if (row.getDriftK() == null || row.getDriftPlayedK() == null) {
            return null;
        }
        double target = row.getDriftPlayedK() * row.getDriftK();
        return Math.abs(target - 1.0) < SNAP ? 1.0 : target;
    }

    /**
     * Whether the cues the row holds now are the flag's fix: they were scaled by exactly {@link #target}, or, when the
     * target is exactly 1 (the flag undoes the stated k), they are the original cues, which a restore leaves with no
     * {@code retimed_by}.
     */
    static boolean corrected(SubtitleSidecar row) {
        Double target = target(row);
        if (target == null) {
            return false;
        }
        return row.getRetimedBy() == null ? target == 1.0 : Double.compare(row.getRetimedBy(), target) == 0;
    }

    /** Whether the row plays at {@code k} now: its stored cues were scaled by it (or by nothing, for k = 1). */
    static boolean playsAt(SubtitleSidecar row, double k) {
        return Double.compare(row.getRetimedBy() == null ? 1.0 : row.getRetimedBy(), k) == 0;
    }
}
