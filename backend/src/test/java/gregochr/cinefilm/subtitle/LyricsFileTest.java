package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

/** The song-lyrics rule: a lyric cue, and a file where at least half the cues are lyric cues. */
class LyricsFileTest {

    private static final SubtitleCue LYRIC = new SubtitleCue(0, 1, "\u266A All star \u266A");
    private static final SubtitleCue PLAIN = new SubtitleCue(0, 1, "Hello");

    @Test
    void aCueWhoseEveryLineStartsOrEndsWithANoteIsALyricCue() {
        assertThat(LyricsFile.isLyricCue("\u266A Somebody once told me")).isTrue();
        assertThat(LyricsFile.isLyricCue("Somebody once told me \u266A")).isTrue();
        assertThat(LyricsFile.isLyricCue("\u266B the world is gonna roll me \u266B")).isTrue();
        assertThat(LyricsFile.isLyricCue("\u266A one\n two \u266B\n\n  ")).isTrue();
    }

    @Test
    void aCueWithAPlainLineOrNoTextOrANoteOnlyInTheMiddleIsNotALyricCue() {
        assertThat(LyricsFile.isLyricCue("\u266A one \u266A\nHello")).isFalse();
        assertThat(LyricsFile.isLyricCue("Hello")).isFalse();
        assertThat(LyricsFile.isLyricCue("la \u266A la")).isFalse();
        assertThat(LyricsFile.isLyricCue("")).isFalse();
        assertThat(LyricsFile.isLyricCue("  \n ")).isFalse();
    }

    @Test
    void aFileIsLyricsWhenAtLeastHalfTheCuesAreLyricCues() {
        assertThat(LyricsFile.isLyrics(List.of(LYRIC, LYRIC, LYRIC))).isTrue();
        assertThat(LyricsFile.isLyrics(List.of(LYRIC, PLAIN))).isTrue();
        assertThat(LyricsFile.isLyrics(List.of(LYRIC, PLAIN, PLAIN))).isFalse();
        assertThat(LyricsFile.isLyrics(List.of(LYRIC, LYRIC, PLAIN))).isTrue();
        assertThat(LyricsFile.isLyrics(List.of(PLAIN, PLAIN))).isFalse();
    }

    @Test
    void aFileWithNoCuesIsNotLyrics() {
        assertThat(LyricsFile.isLyrics(List.of())).isFalse();
        assertThat(LyricsFile.isLyrics("")).isFalse();
    }

    @Test
    void normalisedSrtIsReadCueByCue() {
        String srt = "1\n00:00:01,000 --> 00:00:02,000\n\u266A All star \u266A\n\n"
            + "2\n00:00:03,000 --> 00:00:04,000\nHello\n\n";

        assertThat(LyricsFile.isLyrics(srt)).isTrue();
    }
}
