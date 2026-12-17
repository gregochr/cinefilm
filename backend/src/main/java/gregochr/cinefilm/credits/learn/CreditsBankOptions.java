package gregochr.cinefilm.credits.learn;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * The command line of the frame bank tool.
 *
 * @param export the JSON lines file of files ({@code media_file_id}, {@code path}, {@code duration_ms} and, when the
 *     dense run should start later than the coarse window, {@code bank_from_ms})
 * @param out the output directory; each run makes a directory of its own inside it
 * @param media the media root the export's paths are relative to
 * @param only the media file ids to bank, in the order given
 */
record CreditsBankOptions(Path export, Path out, Path media, List<Long> only) {

    /** What the tool prints after a bad command line. */
    static final String USAGE = "usage: CreditsBankMain --export <jsonl> --only <id,id,...> --out <dir>"
        + " [--media <dir>]";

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
    static CreditsBankOptions parse(String[] args) {
        Map<String, String> flags = Flags.parse(args, FLAGS, List.of(), REQUIRED);
        return new CreditsBankOptions(Path.of(flags.get("export")), Path.of(flags.get("out")),
            Path.of(flags.getOrDefault("media", CreditsExplainOptions.DEFAULT_MEDIA)), Flags.ids(flags.get("only")));
    }
}
