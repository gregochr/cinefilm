package gregochr.cinefilm.subtitle.drift;

import gregochr.cinefilm.credits.PlaybackGuard;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.library.LibraryRoot;
import gregochr.cinefilm.subtitle.drift.SpeechMapCodec.BadMap;
import gregochr.cinefilm.subtitle.drift.SpeechMapCodec.Parsed;
import gregochr.cinefilm.subtitle.drift.SpeechMapRepository.DueFile;
import java.io.IOException;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Makes the speech maps ({@link SpeechMap}) of the media files that belong to an edition with a forced subtitle
 * downloaded from OpenSubtitles and have no current map, newest download first, one file at a time and one run at a
 * time. Each map is made by a child process (the map maker, {@code nice -n 19}, no shell) that reads the file it would
 * play and writes the map as JSON on standard output.
 *
 * <p>Playback comes first: {@link PlaybackGuard#check()} is called before each file and every {@value #POLL_SECONDS}
 * seconds while the child runs; on {@link PlaybackGuard.Busy} the child is stopped (killed after
 * {@value #KILL_GRACE_SECONDS} seconds if it will not), nothing of its output is kept, and the run ends: the film is
 * tried again on a later run. A child that runs for {@value #TIMEOUT_HOURS} hours is killed and its file is left alone
 * for {@value #BACKOFF_HOURS} hours (unless it changes), so one bad file cannot block the queue. A file that changed
 * size while it was mapped gets no map. A file that fails for any other reason (a database error on save, say) is
 * held back the same way, and the run goes on to the next. Nothing here throws to its caller.
 */
@Service
public class SpeechMapJob {

    private static final Logger LOG = LoggerFactory.getLogger(SpeechMapJob.class);

    /** How often playback is checked while a child runs, in seconds. */
    static final int POLL_SECONDS = 5;
    /** How long a child may run, in hours. */
    static final int TIMEOUT_HOURS = 3;
    /** How long a stopped child has to end before it is killed, in seconds. */
    static final int KILL_GRACE_SECONDS = 10;
    /** How long a file that failed is left alone, in hours. */
    static final int BACKOFF_HOURS = 6;

    private final SpeechMapRepository maps;
    private final MediaFileRepository files;
    private final LibraryRoot root;
    private final PlaybackGuard guard;
    private final SpeechMapLauncher launcher;
    private final Clock clock;
    private final String python;
    private final String script;
    private final String modelDir;
    private final Duration poll;
    private final Duration timeout;
    private final Duration killGrace;
    private final AtomicBoolean running = new AtomicBoolean();
    private final Map<Long, Failure> failedAt = new ConcurrentHashMap<>();

    /** A file that failed: at which size, and when. A changed file is not held back by it. */
    private record Failure(long sizeBytes, Instant at) {
    }

    /** A file could not be mapped. The message is logged. */
    private static final class Failed extends RuntimeException {
        private static final long serialVersionUID = 1L;

        Failed(String message) {
            super(message, null, false, false);
        }
    }

    /**
     * Creates the job.
     *
     * @param python the map maker's Python ({@code cinefilm.subtitles.speech-map.python})
     * @param script the map maker's script ({@code cinefilm.subtitles.speech-map.script})
     * @param modelDir the {@code tiny} model's directory ({@code cinefilm.subtitles.speech-map.model-dir})
     */
    @Autowired
    public SpeechMapJob(SpeechMapRepository maps, MediaFileRepository files, LibraryRoot root, PlaybackGuard guard,
                        SpeechMapLauncher launcher, Clock clock,
                        @Value("${cinefilm.subtitles.speech-map.python:/app/speechmap/venv/bin/python}") String python,
                        @Value("${cinefilm.subtitles.speech-map.script:/app/speechmap/speech_map.py}") String script,
                        @Value("${cinefilm.subtitles.speech-map.model-dir:/app/speechmap/models/tiny}")
                        String modelDir) {
        this(maps, files, root, guard, launcher, clock, python, script, modelDir, Duration.ofSeconds(POLL_SECONDS),
            Duration.ofHours(TIMEOUT_HOURS), Duration.ofSeconds(KILL_GRACE_SECONDS));
    }

    SpeechMapJob(SpeechMapRepository maps, MediaFileRepository files, LibraryRoot root, PlaybackGuard guard,
                 SpeechMapLauncher launcher, Clock clock, String python, String script, String modelDir,
                 Duration poll, Duration timeout, Duration killGrace) {
        this.maps = maps;
        this.files = files;
        this.root = root;
        this.guard = guard;
        this.launcher = launcher;
        this.clock = clock;
        this.python = python;
        this.script = script;
        this.modelDir = modelDir;
        this.poll = poll;
        this.timeout = timeout;
        this.killGrace = killGrace;
    }

    /** One pass over the files due for a map; does nothing when a pass is already going. */
    public void run() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        try {
            for (DueFile due : maps.findDue(SpeechMaps.MODEL)) {
                if (heldBack(due)) {
                    continue;
                }
                guard.check();
                try {
                    map(due);
                    failedAt.remove(due.id());
                } catch (PlaybackGuard.Busy e) {
                    throw e;
                } catch (RuntimeException e) {
                    failedAt.put(due.id(), new Failure(due.sizeBytes(), clock.instant()));
                    LOG.warn("Could not make the speech map of file {}: {}", due.id(),
                        e instanceof Failed ? e.getMessage() : describe(e));
                }
            }
        } catch (PlaybackGuard.Busy e) {
            LOG.info("Speech maps wait: {}", e.getMessage());
        } catch (RuntimeException e) {
            LOG.error("Speech map run failed", e);
        } finally {
            running.set(false);
        }
    }

    /** An unexpected exception as one log line: its class and its message, whitespace collapsed. */
    private static String describe(RuntimeException e) {
        return e.getClass().getSimpleName() + ": " + String.valueOf(e.getMessage()).replaceAll("\\s+", " ");
    }

    private boolean heldBack(DueFile due) {
        Failure failure = failedAt.get(due.id());
        return failure != null && failure.sizeBytes() == due.sizeBytes()
            && clock.instant().isBefore(failure.at().plus(Duration.ofHours(BACKOFF_HOURS)));
    }

    private void map(DueFile due) {
        Path file = root.resolveFile(due.path()).orElseThrow(() -> new Failed("the film file cannot be found"));
        Instant started = clock.instant();
        SpeechMapLauncher.Running child;
        try {
            child = launcher.start(List.of("nice", "-n", "19", python, script, "--media", file.toString(),
                "--model-dir", modelDir));
        } catch (IOException e) {
            throw new Failed("the map maker could not be started: " + e.getMessage());
        }
        try {
            String output = finish(child, started);
            Parsed parsed = parse(output);
            store(due, parsed, Duration.between(started, clock.instant()).toSeconds());
        } finally {
            // Whatever ended the run (a database error, a closed pool), no child is left running unowned.
            if (child.isAlive()) {
                child.destroyForcibly();
            }
            child.close();
        }
    }

    /** Waits for the child, stopping it when playback needs the machine or it runs too long; returns its output. */
    private String finish(SpeechMapLauncher.Running child, Instant started) {
        Instant deadline = started.plus(timeout);
        try {
            while (!child.waitFor(poll)) {
                if (!clock.instant().isBefore(deadline)) {
                    kill(child);
                    throw new Failed("the map maker ran longer than " + timeout.toHours() + " hours and was stopped");
                }
                try {
                    guard.check();
                } catch (PlaybackGuard.Busy e) {
                    kill(child);
                    throw e;
                }
            }
        } catch (InterruptedException e) {
            child.destroyForcibly();
            Thread.currentThread().interrupt();
            throw new PlaybackGuard.Busy("the run was interrupted");
        }
        try {
            if (child.exitValue() != 0) {
                throw new Failed("the map maker exited with " + child.exitValue() + ": " + child.stderrTail());
            }
            return child.stdout();
        } catch (IOException e) {
            throw new Failed("the map maker's output could not be read: " + e.getMessage());
        }
    }

    private void kill(SpeechMapLauncher.Running child) throws InterruptedException {
        child.destroy();
        if (!child.waitFor(killGrace)) {
            child.destroyForcibly();
        }
    }

    private static Parsed parse(String output) {
        try {
            return SpeechMapCodec.parse(output, SpeechMaps.MODEL);
        } catch (BadMap e) {
            throw new Failed(e.getMessage());
        }
    }

    private void store(DueFile due, Parsed parsed, long seconds) {
        MediaFile current = files.findById(due.id()).orElse(null);
        if (current == null || !due.sizeBytes().equals(current.getSizeBytes())) {
            LOG.info("Speech map of file {} not stored: the file changed or went while it was mapped", due.id());
            return;
        }
        SpeechMap row = maps.findByMediaFileIdAndModel(due.id(), SpeechMaps.MODEL).orElseGet(SpeechMap::new);
        row.setMediaFileId(due.id());
        row.setModel(SpeechMaps.MODEL);
        row.setSourceSize(due.sizeBytes());
        row.setStretches(parsed.stretches());
        row.setVersions(parsed.versions());
        row.setSettings(parsed.settings());
        row.setMadeAt(clock.instant());
        row.setCpuSeconds(parsed.cpuSeconds());
        row.setWallSeconds(parsed.wallSeconds());
        maps.save(row);
        LOG.info("Speech map of file {} made in {} s", due.id(), seconds);
    }
}
