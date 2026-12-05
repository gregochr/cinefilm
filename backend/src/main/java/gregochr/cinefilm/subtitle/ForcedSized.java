package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.SpokenLanguages;
import java.util.Collection;
import java.util.List;

/**
 * The one test for "forced-sized": whether a stored OpenSubtitles file is forced subtitles or full ones. Pure.
 *
 * <p>A file of under {@value SubtitleComparison#FULL_LINES} lines is forced-sized. One of that many lines or more is
 * forced-sized only when all of these hold: the film's original language is English (so a foreign-language film's
 * sparse full subtitles are never mistaken for forced ones), TMDB lists a spoken language other than English, and the
 * file has at most {@value #MAX_LINES_PER_MINUTE} lines for each minute of the film's longest edition. Anything else
 * is full subtitles; missing facts (no runtime, no languages) mean full, as before this test existed.
 * See {@code docs/engineering/subtitle-find-fixes-plan.md}, rule 2.
 */
final class ForcedSized {

    /** The most lines a minute of runtime that a file of {@value SubtitleComparison#FULL_LINES} lines or more has. */
    static final double MAX_LINES_PER_MINUTE = 4.5;

    private static final String ENGLISH = "en";
    private static final double MS_PER_MINUTE = 60_000.0;

    private ForcedSized() {
    }

    /**
     * What is known about a film, built once per film by the caller.
     *
     * @param longestRuntimeMs the runtime of the film's longest edition, 0 when unknown
     * @param originalLanguage TMDB's original language code, or null when unknown
     * @param spokenLanguages TMDB's spoken language codes; empty when none are listed or they are unknown
     */
    record Facts(long longestRuntimeMs, String originalLanguage, List<String> spokenLanguages) {

        /** Nothing is known: a file of {@value SubtitleComparison#FULL_LINES} lines or more is full subtitles. */
        static final Facts NONE = new Facts(0, null, List.of());

        /**
         * The facts of a film from its stored columns and all its editions.
         *
         * @param original the film's stored original language, or null
         * @param spoken the film's stored spoken languages (comma-separated), or null
         * @param editions every edition of the film
         * @return the facts
         */
        static Facts of(String original, String spoken, Collection<Edition> editions) {
            long longest = editions.stream().mapToLong(Edition::getRuntimeMs).max().orElse(0);
            return new Facts(longest, SpokenLanguages.code(original), SpokenLanguages.parse(spoken));
        }
    }

    /**
     * Whether a file of this many lines is forced-sized for the film.
     *
     * @param lines the file's cue count
     * @param facts the film's facts ({@link Facts#NONE} when unknown)
     * @return true when the file is forced-sized
     */
    static boolean isForcedSized(int lines, Facts facts) {
        if (lines < SubtitleComparison.FULL_LINES) {
            return true;
        }
        return ENGLISH.equals(facts.originalLanguage())
            && facts.spokenLanguages().stream().anyMatch(code -> !ENGLISH.equals(code))
            && facts.longestRuntimeMs() > 0
            && lines <= MAX_LINES_PER_MINUTE * facts.longestRuntimeMs() / MS_PER_MINUTE;
    }
}
