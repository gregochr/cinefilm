package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.subtitle.SubtitleDtos.DriftDto;
import java.math.BigDecimal;
import java.math.RoundingMode;

/**
 * The Admin's drift line for one forced download (docs/engineering/subtitle-drift-check-plan.md, "The Admin"), worked
 * out from the same rules the retime applies: {@link DriftRule} says whether the cues are the fix and the reasons it is
 * not follow the order the retime tests them in. Pure.
 */
final class DriftLine {

    private DriftLine() {
    }

    /**
     * The line of one row.
     *
     * @param row any subtitle row
     * @param film the film's rate for the row's edition, or null when unknown
     * @param mode the setting {@code cinefilm.subtitles.drift} (null counts as not {@code auto})
     * @return null for a row that is not a flagged forced download, or whose flag no longer applies (the file does not
     *     play at the k it was measured at) and which the owner has not undone
     */
    static DriftDto of(SubtitleSidecar row, Double film, DriftMode mode) {
        if (!row.isDownload() || row.getKind() != SubtitleKind.FORCED || DriftRule.target(row) == null) {
            return null;
        }
        boolean undone = row.getDrift() == DriftChoice.OFF;
        // A row shows as corrected only while its flag still applies: DriftRule.corrected alone is true for a target of
        // exactly 1 whenever retimed_by is null, whatever the owner has done since.
        if (!undone && !applies(row, film)) {
            return null;
        }
        boolean corrected = !undone && DriftRule.corrected(row);
        double k = row.getDriftK();
        String reason = corrected ? null : reason(row, undone, mode);
        return new DriftDto(k < 1.0 ? "SLOW" : "FAST", percent(k), corrected, reason);
    }

    /** Whether the flag still counts: the row plays at the k it was measured at. */
    private static boolean applies(SubtitleSidecar row, Double film) {
        Double played = DriftRule.playedK(row, film);
        return played != null && Double.compare(played, row.getDriftPlayedK()) == 0;
    }

    private static String reason(SubtitleSidecar row, boolean undone, DriftMode mode) {
        if (undone) {
            return "UNDONE";
        }
        if (mode != DriftMode.AUTO) {
            return "REPORT_ONLY";
        }
        if (SubtitleRetimeService.timingSetByHand(row)) {
            return "YOUR_TIMING";
        }
        if (row.getRetime() == RetimeChoice.OFF) {
            return "RETIME_OFF";
        }
        return row.getRetime() == RetimeChoice.OFF_FITS ? "FITS_AS_IS" : "PENDING";
    }

    /** How far k is from 1, as a whole percent, halves rounded up, worked in decimal so 0.955 is 5 and not 4. */
    private static int percent(double k) {
        return BigDecimal.valueOf(k).subtract(BigDecimal.ONE).abs().movePointRight(2)
            .setScale(0, RoundingMode.HALF_UP).intValueExact();
    }
}
