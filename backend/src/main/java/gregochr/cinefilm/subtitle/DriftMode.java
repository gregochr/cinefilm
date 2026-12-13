package gregochr.cinefilm.subtitle;

import java.util.Locale;

/**
 * The setting {@code cinefilm.subtitles.drift} (docs/engineering/subtitle-drift-check-plan.md, "The switch").
 */
public enum DriftMode {
    /** Nothing is measured and no flag is applied. Also what an unknown value means. */
    OFF,
    /** Files are measured and the results stored; nothing is rewritten. The default. */
    REPORT,
    /** As {@link #REPORT}, and the retime also applies each flag. */
    AUTO;

    /**
     * Reads the setting.
     *
     * @param setting {@code off}, {@code report} or {@code auto} in any case; anything else, including null, is off
     * @return the mode
     */
    public static DriftMode parse(String setting) {
        if (setting == null) {
            return OFF;
        }
        return switch (setting.trim().toLowerCase(Locale.ROOT)) {
            case "report" -> REPORT;
            case "auto" -> AUTO;
            default -> OFF;
        };
    }
}
