package gregochr.cinefilm.subtitle.drift;

/**
 * The time of one cue as the server plays it (any retime already applied), in ms. The measure needs no text.
 *
 * @param startMs the cue start
 * @param endMs the cue end
 */
public record CueSpan(long startMs, long endMs) {
}
