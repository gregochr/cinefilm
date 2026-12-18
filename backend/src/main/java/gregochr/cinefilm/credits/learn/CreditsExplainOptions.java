package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsRules;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * The command line of the explain tool.
 *
 * @param export the JSON lines file of files ({@code media_file_id}, {@code path}, {@code duration_ms})
 * @param out the output directory; each run makes a directory of its own inside it
 * @param media the media root the export's paths are relative to
 * @param only the media file ids to explain, in the order given
 * @param rules the tuning values in force: the defaults with every {@code --set} applied
 */
record CreditsExplainOptions(Path export, Path out, Path media, List<Long> only, CreditsRules rules) {

    /** The media root inside the container. */
    static final String DEFAULT_MEDIA = "/media";
    /** What the tool prints after a bad command line. */
    static final String USAGE = "usage: CreditsExplainMain --export <jsonl> --only <id,id,...> --out <dir>"
        + " [--media <dir>]"
        + " [--set NAME=VALUE ...]";

    private static final List<String> FLAGS = List.of("export", "out", "media", "only");
    private static final List<String> REQUIRED = List.of("export", "out", "only");

    /**
     * Parses {@code --flag value} pairs.
     *
     * @param args the arguments
     * @return the options
     * @throws IllegalArgumentException with a one-line message when a flag is missing, repeated, unknown or has no
     *     value, or an id is not a number
     */
    static CreditsExplainOptions parse(String[] args) {
        Map<String, String> flags = Flags.parse(Flags.withoutSets(args), FLAGS, List.of(), REQUIRED);
        return new CreditsExplainOptions(Path.of(flags.get("export")), Path.of(flags.get("out")),
            Path.of(flags.getOrDefault("media", DEFAULT_MEDIA)), Flags.ids(flags.get("only")),
            Flags.rules(args));
    }
}
