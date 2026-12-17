package gregochr.cinefilm.subtitle;

import java.util.List;

/**
 * The one test for "song lyrics, not forced subtitles" (owner 2026-12-17): some OpenSubtitles "forced" files are
 * the words of a song, line by line (Shrek's is "All Star"). A lyric cue is one where every non-blank text line starts
 * or ends with a music note; a lyrics file is one where at least half the cues are lyric cues. Pure.
 */
final class LyricsFile {

    private static final char EIGHTH_NOTE = '♪';
    private static final char BEAMED_NOTES = '♫';

    private LyricsFile() {
    }

    /** True when every non-blank line of the cue text starts or ends with a music note (and there is such a line). */
    static boolean isLyricCue(String text) {
        boolean any = false;
        for (String raw : text.split("\n")) {
            String line = raw.strip();
            if (line.isEmpty()) {
                continue;
            }
            if (!isNote(line.charAt(0)) && !isNote(line.charAt(line.length() - 1))) {
                return false;
            }
            any = true;
        }
        return any;
    }

    /** True when at least half of the cues are lyric cues (an empty file is not). */
    static boolean isLyrics(List<SubtitleCue> cues) {
        long lyric = cues.stream().filter(c -> isLyricCue(c.text())).count();
        return !cues.isEmpty() && 2 * lyric >= cues.size();
    }

    /** As {@link #isLyrics(List)}, for normalised SRT text. */
    static boolean isLyrics(String normalisedSrt) {
        return isLyrics(SrtParser.cues(normalisedSrt));
    }

    private static boolean isNote(char c) {
        return c == EIGHTH_NOTE || c == BEAMED_NOTES;
    }
}
