package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsRules;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * The command line of the replay tool.
 *
 * @param bank the directory of {@code <media_file_id>.bank.gz} files (a run directory of the bank tool, copied)
 * @param truth the CSV of {@code media_file_id,first_credit_ms}; an empty {@code first_credit_ms} means no credits
 * @param out the output directory; each run makes a directory of its own inside it
 * @param only the media file ids to replay, or empty for every banked film with a truth row
 * @param explain whether to also write the explain tool's JSON for each film
 * @param cues the JSON lines file of cue starts ({@code media_file_id}, {@code starts_text}), or null for none
 * @param cards whether a card result counts as applied, as the product's switch does (a crawl always does)
 * @param rules the tuning values in force: the defaults with every {@code --set} applied
 */
record CreditsReplayOptions(Path bank, Path truth, Path out, List<Long> only, boolean explain, Path cues,
                            boolean cards, CreditsRules rules) {

    /** What the tool prints after a bad command line. */
    static final String USAGE = "usage: CreditsReplayMain --bank <dir> --truth <csv> --out <dir> [--only <id,id,...>]"
        + " [--cues <jsonl>] [--cards] [--explain]"
        + " [--set NAME=VALUE ...]";

    private static final List<String> FLAGS = List.of("bank", "truth", "out", "only", "cues");
    private static final List<String> SWITCHES = List.of("explain", "cards");
    private static final List<String> REQUIRED = List.of("bank", "truth", "out");

    /**
     * Parses {@code --flag value} pairs and the {@code --explain} and {@code --cards} switches.
     *
     * @param args the arguments
     * @return the options
     * @throws IllegalArgumentException with a one-line message when a flag is missing, repeated, unknown or has no
     *     value, or an id is not a number
     */
    static CreditsReplayOptions parse(String[] args) {
        Map<String, String> flags = Flags.parse(Flags.withoutSets(args), FLAGS, SWITCHES, REQUIRED);
        return new CreditsReplayOptions(Path.of(flags.get("bank")), Path.of(flags.get("truth")),
            Path.of(flags.get("out")), flags.containsKey("only") ? Flags.ids(flags.get("only")) : List.of(),
            flags.containsKey("explain"), flags.containsKey("cues") ? Path.of(flags.get("cues")) : null,
            flags.containsKey("cards"), Flags.rules(args));
    }
}
