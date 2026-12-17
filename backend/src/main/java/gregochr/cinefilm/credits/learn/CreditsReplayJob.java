package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsAnalysis;
import gregochr.cinefilm.credits.CreditsResult;
import gregochr.cinefilm.credits.CreditsVerdict;
import gregochr.cinefilm.credits.learn.CreditsBank.NotBanked;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * One run of the replay tool: for each banked film that has a truth row it runs the detector's own steps
 * ({@link CreditsAnalysis#run}, the path the server takes, with no cue starts) on the film's bank instead of the film,
 * classifies the result against the truth ({@link ReplayOutcome}) and writes {@code replay.csv} (and, with
 * {@code --explain}, the explain tool's JSON per film) to a directory of its own,
 * {@code <out>/replay-<yyyyMMdd'T'HHmmss'Z'>/}. It reads only the bank and the truth file: no database, no network,
 * no ffmpeg, never a Spring bean.
 */
final class CreditsReplayJob {

    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("'replay-'yyyyMMdd'T'HHmmss'Z'")
        .withZone(ZoneOffset.UTC);
    private static final Pattern BANK_FILE = Pattern.compile("(\\d+)\\.bank\\.gz");
    private static final List<String> TRUTH_HEADER = List.of("media_file_id", "first_credit_ms");
    private static final List<String> CSV_HEADER = List.of("media_file_id", "verdict", "offset_ms", "truth_ms",
        "outcome", "delta_ms", "reason");

    /**
     * One film's line of {@code replay.csv}.
     *
     * @param id the media file id
     * @param verdict the analysis's verdict, or null when it did not finish
     * @param offsetMs where it put the credits, or null
     * @param truthMs where they really start, or null when the film has none
     * @param outcome the comparison
     * @param reason the first reason the analysis gave, or why it did not finish
     */
    record Row(long id, CreditsVerdict verdict, Long offsetMs, Long truthMs, ReplayOutcome outcome, String reason) {

        /** How far the start is from the truth, when both are known and the analysis found credits. */
        Long deltaMs() {
            return verdict == CreditsVerdict.FOUND && truthMs != null ? offsetMs - truthMs : null;
        }
    }

    private final Clock clock;

    CreditsReplayJob(Clock clock) {
        this.clock = clock;
    }

    /**
     * Runs the tool.
     *
     * @param options the command line
     * @param out where the progress lines and the summary go
     * @return the run's directory
     * @throws IOException when the truth file or the bank directory cannot be read or a result cannot be written
     * @throws IllegalArgumentException when the truth file is malformed, a chosen id has no truth row or no bank, or
     *     the run's directory exists
     */
    Path run(CreditsReplayOptions options, PrintStream out) throws IOException {
        Map<Long, Long> truth = readTruth(options.truth());
        Map<Long, Path> banks = banks(options.bank());
        List<Long> ids = options.only().isEmpty() ? banks.keySet().stream().filter(truth::containsKey).toList()
            : chosen(options.only(), truth, banks);
        Path runDir = runDirectory(options.out());
        out.println("writing " + runDir);
        List<Row> rows = new ArrayList<>();
        for (int i = 0; i < ids.size(); i++) {
            long id = ids.get(i);
            Row row = replay(id, banks.get(id), truth.get(id), options.explain() ? runDir : null);
            rows.add(row);
            out.println("[" + (i + 1) + "/" + ids.size() + "] " + id + " " + row.outcome());
        }
        writeCsv(runDir.resolve("replay.csv"), rows);
        int noBank = options.only().isEmpty() ? (int) truth.keySet().stream().filter(id -> !banks.containsKey(id))
            .count() : 0;
        out.print(summary(rows, noBank));
        return runDir;
    }

    private static List<Long> chosen(List<Long> only, Map<Long, Long> truth, Map<Long, Path> banks) {
        for (Long id : only) {
            if (!truth.containsKey(id)) {
                throw new IllegalArgumentException("media file id " + id + " has no row in the truth file");
            }
            if (!banks.containsKey(id)) {
                throw new IllegalArgumentException("media file id " + id + " has no bank in the bank directory");
            }
        }
        return only;
    }

    /** The analysis of one bank, classified; {@code explainDir} is where to write the explain JSON, or null. */
    private Row replay(long id, Path file, Long truthMs, Path explainDir) throws IOException {
        try {
            CreditsBank bank = CreditsBank.open(file);
            CreditsAnalysis.Seen seen = CreditsAnalysis.run(bank, bank.durationMs(), null);
            CreditsResult result = seen.result();
            if (explainDir != null) {
                Files.write(explainDir.resolve(id + ".json"),
                    FilmExport.MAPPER.writeValueAsBytes(CreditsExplainJob.document(id, seen)));
            }
            Long found = result.verdict() == CreditsVerdict.FOUND ? result.offsetMs() : null;
            return new Row(id, result.verdict(), result.offsetMs(), truthMs, ReplayOutcome.classify(found, truthMs),
                String.join("; ", result.reasons()));
        } catch (NotBanked e) {
            return new Row(id, null, null, truthMs, ReplayOutcome.NOT_BANKED, e.getMessage());
        } catch (IOException | RuntimeException e) {
            return new Row(id, null, null, truthMs, ReplayOutcome.ERROR,
                e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    /**
     * The truth file: a header {@code media_file_id,first_credit_ms}, then one row per film.
     *
     * @param truth the CSV
     * @return where each film's credits start, or null for a film with none, in file order
     * @throws IOException when the file cannot be read
     * @throws IllegalArgumentException when the header is wrong or a row is malformed, negative or repeated
     */
    static Map<Long, Long> readTruth(Path truth) throws IOException {
        List<List<String>> rows = CsvReader.parse(Files.readString(truth));
        if (rows.isEmpty() || !rows.get(0).equals(TRUTH_HEADER)) {
            throw new IllegalArgumentException("the truth file's header must be " + String.join(",", TRUTH_HEADER));
        }
        Map<Long, Long> byId = new LinkedHashMap<>();
        for (int i = 1; i < rows.size(); i++) {
            List<String> row = rows.get(i);
            try {
                if (row.size() != 2) {
                    throw new NumberFormatException();
                }
                long id = Long.parseLong(row.get(0).trim());
                Long first = row.get(1).isBlank() ? null : Long.valueOf(row.get(1).trim());
                if (first != null && first < 0 || byId.containsKey(id)) {
                    throw new NumberFormatException();
                }
                byId.put(id, first);
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException("truth row " + i + " needs a new media file id and an empty or"
                    + " non-negative first_credit_ms", e);
            }
        }
        return byId;
    }

    /** The bank files of a directory by media file id, in id order. */
    private static Map<Long, Path> banks(Path dir) throws IOException {
        Map<Long, Path> banks = new TreeMap<>();
        try (Stream<Path> files = Files.list(dir)) {
            for (Path file : files.toList()) {
                Matcher name = BANK_FILE.matcher(file.getFileName().toString());
                if (name.matches()) {
                    banks.put(Long.parseLong(name.group(1)), file);
                }
            }
        }
        return banks;
    }

    private static void writeCsv(Path file, List<Row> rows) throws IOException {
        StringBuilder csv = new StringBuilder(CsvWriter.row(CSV_HEADER));
        for (Row row : rows) {
            csv.append(CsvWriter.row(Arrays.asList(Long.toString(row.id()),
                row.verdict() == null ? null : row.verdict().name(), text(row.offsetMs()), text(row.truthMs()),
                row.outcome().name(), text(row.deltaMs()), row.reason())));
        }
        Files.writeString(file, csv);
    }

    private static String text(Long value) {
        return value == null ? null : value.toString();
    }

    /**
     * The summary printed at the end of a run: the films replayed, the count of each outcome, and the films found in
     * the story.
     *
     * @param rows every film's row
     * @param noBank how many truth rows had no bank, which are not replayed
     * @return the lines, each ending in a line feed
     */
    static String summary(List<Row> rows, int noBank) {
        Map<ReplayOutcome, Integer> counts = new EnumMap<>(ReplayOutcome.class);
        for (ReplayOutcome outcome : ReplayOutcome.values()) {
            counts.put(outcome, 0);
        }
        for (Row row : rows) {
            counts.merge(row.outcome(), 1, Integer::sum);
        }
        StringBuilder text = new StringBuilder("replayed " + rows.size() + " films\n");
        counts.forEach((outcome, count) -> text.append(outcome).append(' ').append(count).append('\n'));
        if (noBank > 0) {
            text.append("truth rows with no bank: ").append(noBank).append('\n');
        }
        String inStory = rows.stream().filter(row -> row.outcome() == ReplayOutcome.IN_STORY)
            .map(row -> Long.toString(row.id())).collect(Collectors.joining(", "));
        return text.append("in story: ").append(inStory.isEmpty() ? "none" : inStory).append('\n').toString();
    }

    private Path runDirectory(Path out) throws IOException {
        Files.createDirectories(out);
        Path runDir = out.resolve(STAMP.format(clock.instant()));
        try {
            Files.createDirectory(runDir);
        } catch (FileAlreadyExistsException e) {
            throw new IllegalArgumentException("this run's directory already exists: " + runDir, e);
        }
        return runDir;
    }
}
