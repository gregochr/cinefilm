package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsAnalysis;
import gregochr.cinefilm.credits.CreditsFinder;
import gregochr.cinefilm.credits.CreditsFrameReader;
import gregochr.cinefilm.credits.CreditsResult;
import gregochr.cinefilm.credits.CreditsRules;
import gregochr.cinefilm.credits.FrameFeatures;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import tools.jackson.databind.json.JsonMapper;

/**
 * One run of the explain tool: for each chosen file it runs the detector's own steps ({@link CreditsAnalysis}, the
 * path {@code CreditsDetectionService.detect} takes, with no cue starts) and writes every measure they made to
 * {@code <media_file_id>.json} in a directory of its own, {@code <out>/explain-<yyyyMMdd'T'HHmmss'Z'>/} (made with
 * {@code createDirectory}, so a run never overwrites an earlier one). It reads only the export file and the media
 * files and writes only that directory: no database, no network, never a Spring bean. A file that cannot be read is
 * written as an error (it names no media file) and the run goes on.
 */
final class CreditsExplainJob {

    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("'explain-'yyyyMMdd'T'HHmmss'Z'")
        .withZone(ZoneOffset.UTC);
    private static final JsonMapper MAPPER = FilmExport.MAPPER;

    private final Clock clock;
    private final CreditsFrameReader reader;

    CreditsExplainJob(Clock clock, CreditsFrameReader reader) {
        this.clock = clock;
        this.reader = reader;
    }

    /**
     * Runs the tool.
     *
     * @param options the command line
     * @param out where the progress lines go
     * @return the run's directory
     * @throws IOException when the export cannot be read or a result cannot be written
     * @throws IllegalArgumentException when the export has a bad line, lacks a chosen id, or the run's directory
     *     exists
     */
    Path run(CreditsExplainOptions options, PrintStream out) throws IOException {
        Map<Long, FilmExport.Line> export = FilmExport.read(options.export());
        for (Long id : options.only()) {
            if (!export.containsKey(id)) {
                throw new IllegalArgumentException("media file id " + id + " is not in the export");
            }
        }
        Path runDir = runDirectory(options.out());
        out.println("writing " + runDir);
        int explained = 0;
        int failed = 0;
        for (int i = 0; i < options.only().size(); i++) {
            long id = options.only().get(i);
            long started = clock.millis();
            String verdict = "ERROR";
            try {
                CreditsAnalysis.Seen seen = analyse(export.get(id), options.media(), options.rules());
                Files.write(runDir.resolve(id + ".json"),
                    MAPPER.writeValueAsBytes(document(id, seen, options.rules())));
                verdict = seen.result().verdict().name();
                explained++;
            } catch (IOException | RuntimeException e) {
                failed++;
                Files.write(runDir.resolve(id + ".json"), MAPPER.writeValueAsBytes(
                    Map.of("media_file_id", id, "error", FilmExport.hideMedia(e, options.media()))));
            }
            out.println("[" + (i + 1) + "/" + options.only().size() + "] " + id + " " + verdict + " "
                + String.format(Locale.ROOT, "%.1f", (clock.millis() - started) / 1000.0) + " s");
        }
        out.println("done, " + explained + " explained, " + failed + " failed");
        return runDir;
    }

    /** The detector's steps on one file, as the server runs them. */
    private CreditsAnalysis.Seen analyse(FilmExport.Line line, Path media, CreditsRules rules) throws IOException {
        Path file = FilmExport.resolve(media, line);
        try (CreditsFrameReader.Job job = reader.open(file, line.durationMs(), () -> { })) {
            return CreditsAnalysis.run(job, line.durationMs(), null, rules);
        }
    }

    static Map<String, Object> document(long id, CreditsAnalysis.Seen seen, CreditsRules rules) {
        Map<String, Object> doc = new LinkedHashMap<>();
        CreditsResult result = seen.result();
        doc.put("media_file_id", id);
        doc.put("verdict", result.verdict());
        doc.put("offset_ms", result.offsetMs());
        doc.put("reasons", result.reasons());
        doc.put("active_area", seen.area());
        doc.put("peak", seen.peak());
        List<Map<String, Object>> samples = new ArrayList<>();
        for (int i = 0; i < seen.samples().size(); i++) {
            samples.add(frame(seen.samples().get(i).offsetMs(), seen.sampleFeatures().get(i), rules));
        }
        doc.put("samples", samples);
        doc.put("candidate", candidate(seen.candidate()));
        doc.put("refine", seen.refine() == null ? null : refine(seen.refine(), rules));
        return doc;
    }

    private static Map<String, Object> frame(long offsetMs, FrameFeatures.Explained explained, CreditsRules rules) {
        Map<String, Object> frame = new LinkedHashMap<>();
        frame.put("offset_ms", offsetMs);
        frame.put("class", explained.frameClass(rules));
        frame.put("dark_share", explained.features().darkShare());
        frame.put("bright_share", explained.features().brightShare());
        frame.put("text_like", explained.features().textLike());
        frame.put("measures", explained);
        return frame;
    }

    private static Map<String, Object> candidate(CreditsFinder.CandidateSeen seen) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("sample_count", seen.sampleCount());
        map.put("last_credits_like", seen.lastCreditsLike());
        map.put("run_first", seen.runFirst());
        map.put("first_after_leading_cards", seen.first());
        map.put("span_ms", seen.spanMs());
        map.put("text_ms", seen.textMs());
        map.put("outcome", seen.outcome());
        return map;
    }

    private static Map<String, Object> refine(CreditsFinder.RefineSeen seen, CreditsRules rules) {
        Map<String, Object> map = new LinkedHashMap<>();
        List<Map<String, Object>> frames = new ArrayList<>();
        for (int i = 0; i < seen.offsetsMs().size(); i++) {
            frames.add(frame(seen.offsetsMs().get(i), seen.features().get(i), rules));
        }
        map.put("frames", frames);
        map.put("from", seen.from());
        map.put("text_at", seen.textAt());
        map.put("windows", seen.windows());
        map.put("motion_at", seen.motionAt());
        map.put("leading_black_at", seen.blackAt());
        map.put("start_ms", seen.startMs());
        map.put("last_dialogue_ms", seen.lastDialogueMs());
        return map;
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
