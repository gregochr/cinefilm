package gregochr.cinefilm.credits.learn;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The command line of the explain tool.
 *
 * @param export the JSON lines file of files ({@code media_file_id}, {@code path}, {@code duration_ms})
 * @param out the output directory; each run makes a directory of its own inside it
 * @param media the media root the export's paths are relative to
 * @param only the media file ids to explain, in the order given
 */
record CreditsExplainOptions(Path export, Path out, Path media, List<Long> only) {

    /** The media root inside the container. */
    static final String DEFAULT_MEDIA = "/media";
    /** What the tool prints after a bad command line. */
    static final String USAGE = "usage: CreditsExplainMain --export <jsonl> --only <id,id,...> --out <dir>"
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
    static CreditsExplainOptions parse(String[] args) {
        Map<String, String> flags = new HashMap<>();
        for (int i = 0; i < args.length; i++) {
            String name = args[i];
            String flag = name.startsWith("--") ? name.substring(2) : name;
            if (flag.equals(name) || !FLAGS.contains(flag)) {
                throw new IllegalArgumentException("unknown argument " + name);
            }
            if (i + 1 >= args.length) {
                throw new IllegalArgumentException("flag " + name + " needs a value");
            }
            if (flags.put(flag, args[++i]) != null) {
                throw new IllegalArgumentException("flag " + name + " given twice");
            }
        }
        for (String name : REQUIRED) {
            if (!flags.containsKey(name)) {
                throw new IllegalArgumentException("missing required flag --" + name);
            }
        }
        return new CreditsExplainOptions(Path.of(flags.get("export")), Path.of(flags.get("out")),
            Path.of(flags.getOrDefault("media", DEFAULT_MEDIA)), ids(flags.get("only")));
    }

    private static List<Long> ids(String text) {
        List<Long> ids = new ArrayList<>();
        for (String part : text.split(",", -1)) {
            try {
                ids.add(Long.parseLong(part.trim()));
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException("--only needs media file ids separated by commas", e);
            }
        }
        return ids;
    }
}
