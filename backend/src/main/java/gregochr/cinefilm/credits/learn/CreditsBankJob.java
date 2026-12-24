package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsFrameReader;
import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Clock;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * One run of the frame bank tool: for each chosen file it decodes the frames the credits analysis can ask for, once,
 * into {@code <media_file_id>.bank.gz} in a directory of its own, {@code <out>/bank-<yyyyMMdd'T'HHmmss'Z'>/} (made
 * with {@code createDirectory}, so a run never overwrites an earlier one). The frames are the five active-area
 * frames and the coarse frames the production reader takes, and the dense frames at two a second from
 * {@code bank_from_ms} (10 seconds before the coarse window unless the export line says otherwise) to the end of
 * the file, read as consecutive 5 minute decodes through the reader's own dense code path ({@code CreditsBank}
 * describes the file). It reads only the export file and the media files and writes only that directory: no
 * database, no network, never a Spring bean. A file that cannot be read is written as an error (it names no media
 * file) and the run goes on.
 */
final class CreditsBankJob {

    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("'bank-'yyyyMMdd'T'HHmmss'Z'")
        .withZone(ZoneOffset.UTC);
    private static final double MEGABYTE = 1024.0 * 1024.0;

    private final Clock clock;
    private final CreditsFrameReader reader;

    CreditsBankJob(Clock clock, CreditsFrameReader reader) {
        this.clock = clock;
        this.reader = reader;
    }

    /**
     * Runs the tool.
     *
     * @param options the command line
     * @param out where the progress lines go
     * @return the run's directory
     * @throws IOException when the export cannot be read or an error cannot be written
     * @throws IllegalArgumentException when the export has a bad line, lacks a chosen id, or the run's directory
     *     exists
     */
    Path run(CreditsBankOptions options, PrintStream out) throws IOException {
        Map<Long, FilmExport.Line> export = FilmExport.read(options.export());
        for (Long id : options.only()) {
            if (!export.containsKey(id)) {
                throw new IllegalArgumentException("media file id " + id + " is not in the export");
            }
        }
        Path runDir = runDirectory(options.out());
        out.println("writing " + runDir);
        int banked = 0;
        int failed = 0;
        for (int i = 0; i < options.only().size(); i++) {
            long id = options.only().get(i);
            long started = clock.millis();
            String what = "ERROR";
            Path file = runDir.resolve(id + ".bank.gz");
            Path part = runDir.resolve(id + ".bank.gz.part");
            try {
                int frames = bank(export.get(id), options.media(), part);
                Files.move(part, file, StandardCopyOption.ATOMIC_MOVE);
                what = frames + " " + String.format(Locale.ROOT, "%.1f", Files.size(file) / MEGABYTE);
                banked++;
            } catch (IOException | RuntimeException e) {
                failed++;
                Files.deleteIfExists(part);
                Files.write(runDir.resolve(id + ".error.json"), FilmExport.MAPPER.writeValueAsBytes(
                    Map.of("media_file_id", id, "error", FilmExport.hideMedia(e, options.media()))));
            }
            out.println("[" + (i + 1) + "/" + options.only().size() + "] " + id + " " + what + " "
                + String.format(Locale.ROOT, "%.1f", (clock.millis() - started) / 1000.0) + " s");
        }
        out.println("done, " + banked + " banked, " + failed + " failed");
        return runDir;
    }

    /**
     * Where the dense run starts: the requested offset, or by default one dense lead (10 s) before the coarse window,
     * so that even a candidate at the window's first sample has its whole range banked; moved back to the nearest
     * offset that is the window's start plus a multiple of one dense frame (every candidate's range starts a whole
     * number of coarse steps after the window's start, so the run lines up with all of them), and not before 0.
     *
     * @param requestedMs the export line's {@code bank_from_ms}, or null for the default
     * @param windowStartMs where the coarse window starts
     * @return the first dense frame's offset
     */
    static long denseFrom(Long requestedMs, long windowStartMs) {
        long step = CreditsFrameReader.DENSE_FRAME_MS;
        long requested = requestedMs == null ? windowStartMs - CreditsFrameReader.DENSE_LEAD_MS : requestedMs;
        long from = windowStartMs + Math.floorDiv(Math.max(0, requested) - windowStartMs, step) * step;
        return from < 0 ? from + step : from;
    }

    /** Banks one file into {@code part}; returns how many frames it holds. */
    private int bank(FilmExport.Line line, Path media, Path part) throws IOException {
        Path file = FilmExport.resolve(media, line);
        long durationMs = line.durationMs();
        long from = denseFrom(line.bankFromMs(), durationMs - CreditsFrameReader.windowMs(durationMs));
        if (from >= durationMs) {
            throw new IllegalArgumentException("bank_from_ms is not before the end of the file");
        }
        try (CreditsFrameReader.Job job = reader.open(file, durationMs, () -> { })) {
            List<GreyFrame> active = job.activeAreaFrames();
            List<TimedFrame> coarse = job.coarseFrames();
            try (CreditsBankWriter writer = CreditsBankWriter.create(part, durationMs, from, active, coarse)) {
                for (long at = from; at < durationMs; at += CreditsFrameReader.DENSE_SPAN_MS) {
                    long length = Math.min(CreditsFrameReader.DENSE_SPAN_MS, durationMs - at);
                    for (DenseFrame frame : job.denseRangeFrames(at, length)) {
                        writer.addDense(frame);
                    }
                }
                return writer.frames();
            }
        }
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
