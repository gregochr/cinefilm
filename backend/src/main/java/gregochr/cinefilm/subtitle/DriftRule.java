package gregochr.cinefilm.subtitle;

/**
 * The rules the drift check and the retime share (docs/engineering/subtitle-drift-check-plan.md, "What it runs on" and
 * "What a flag does"). Pure.
 */
final class DriftRule {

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

    /** Whether the row plays at {@code k} now: its stored cues were scaled by it (or by nothing, for k = 1). */
    static boolean playsAt(SubtitleSidecar row, double k) {
        return Double.compare(row.getRetimedBy() == null ? 1.0 : row.getRetimedBy(), k) == 0;
    }
}
