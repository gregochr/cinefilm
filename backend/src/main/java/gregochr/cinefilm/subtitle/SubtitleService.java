package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.config.ServiceUnavailableException;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.SubtitleStream;
import gregochr.cinefilm.library.CommandRunner;
import gregochr.cinefilm.library.LibraryRoot;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Extracts an embedded text subtitle stream to WebVTT with {@code ffmpeg} on first request and caches it. Only a
 * media file and stream index that exist in the database are accepted, and the source path always comes from the
 * database resolved under the library root (SECURITY.md rules 3 and 4). At most {@link #MAX_CONCURRENT} extractions
 * run at once, and requests for the same file while one is running share it.
 */
@Service
public class SubtitleService {

    private static final Logger LOG = LoggerFactory.getLogger(SubtitleService.class);

    /** How long ffmpeg may run before it is killed. */
    public static final Duration TIMEOUT = Duration.ofSeconds(60);

    /** How many extractions may run at once. */
    public static final int MAX_CONCURRENT = 2;

    /**
     * How long a request waits for an extraction slot: longer than one extraction may run, as the player does not ask
     * again after a 503.
     */
    public static final Duration ACQUIRE_TIMEOUT = Duration.ofSeconds(70);

    // How long a request waits for another's extraction of the same file: its wait for a slot, its run, and a margin.
    private static final Duration SHARED_TIMEOUT = ACQUIRE_TIMEOUT.plus(TIMEOUT).plusSeconds(15);

    private static final String BUSY = "Subtitles are not available right now";
    private static final String FAILED = "Subtitles could not be extracted";

    private final MediaFileRepository files;
    private final LibraryRoot root;
    private final CommandRunner runner;
    private final TransactionTemplate transactions;
    private final String ffmpeg;
    private final Path cacheDir;
    private final Semaphore slots;
    private final Duration acquireTimeout;
    private final Duration sharedTimeout;
    // One entry per cache file being extracted; removed when it is done, however it ends.
    private final ConcurrentMap<Path, CompletableFuture<Path>> running = new ConcurrentHashMap<>();

    /** Creates the service; the cache folder is {@code cinefilm.cache.dir}, ffmpeg is {@code cinefilm.tools.ffmpeg}. */
    @Autowired
    public SubtitleService(MediaFileRepository files, LibraryRoot root, CommandRunner runner,
                           TransactionTemplate transactions, @Value("${cinefilm.tools.ffmpeg:ffmpeg}") String ffmpeg,
                           @Value("${cinefilm.cache.dir}") String cacheDir) {
        this(files, root, runner, transactions, ffmpeg, cacheDir, ACQUIRE_TIMEOUT, SHARED_TIMEOUT);
    }

    SubtitleService(MediaFileRepository files, LibraryRoot root, CommandRunner runner,
                    TransactionTemplate transactions, String ffmpeg, String cacheDir, Duration acquireTimeout,
                    Duration sharedTimeout) {
        this.files = files;
        this.root = root;
        this.runner = runner;
        this.transactions = transactions;
        this.ffmpeg = ffmpeg;
        this.cacheDir = Path.of(cacheDir).toAbsolutePath().normalize().resolve("subtitles");
        this.slots = new Semaphore(MAX_CONCURRENT, true);
        this.acquireTimeout = acquireTimeout;
        this.sharedTimeout = sharedTimeout;
    }

    /** What the extraction needs from the database. */
    private record Source(String path, long size, long modified) {
    }

    /**
     * The exact ffmpeg command: the source and output are separate elements, the stream number is an integer.
     *
     * @param binary the ffmpeg executable
     * @param source the media file
     * @param streamIndex the stream index in the file
     * @param output the WebVTT file to write
     * @return the argument list
     */
    static List<String> command(String binary, Path source, int streamIndex, Path output) {
        return List.of(binary, "-v", "error", "-nostdin", "-y", "-i", source.toString(), "-map", "0:" + streamIndex,
            "-f", "webvtt", output.toString());
    }

    /**
     * The WebVTT file for a subtitle stream, extracting it first if it is not cached.
     *
     * @param mediaFileId the media file id
     * @param streamIndex the stream index (as stored, the ffprobe index)
     * @return the cached file
     * @throws NotFoundException when the file or stream is unknown, the file is gone, or extraction fails
     * @throws ServiceUnavailableException when no extraction slot comes free in time, or the wait is interrupted
     */
    public Path vtt(Long mediaFileId, int streamIndex) {
        Source source = transactions.execute(status -> lookup(mediaFileId, streamIndex));
        Path cached = cacheDir.resolve(mediaFileId + "-" + streamIndex + "-" + source.size() + "-"
            + source.modified() + ".vtt");
        if (isCached(cached)) {
            return cached;
        }
        CompletableFuture<Path> mine = new CompletableFuture<>();
        CompletableFuture<Path> theirs = running.putIfAbsent(cached, mine);
        if (theirs != null) {
            return await(theirs);
        }
        try {
            // One that was running a moment ago may have written it since the first look.
            Path result = isCached(cached) ? cached : extractInTurn(mediaFileId, streamIndex, source, cached);
            mine.complete(result);
            return result;
        } catch (RuntimeException e) {
            mine.completeExceptionally(e);
            throw e;
        } finally {
            // Does nothing when already completed; after an Error it lets the waiting requests go.
            mine.completeExceptionally(new NotFoundException(FAILED));
            running.remove(cached, mine);
        }
    }

    /** Whether the cache file is there; a seam so a test can have it appear between the two looks. */
    boolean isCached(Path cached) {
        return Files.isRegularFile(cached);
    }

    /**
     * Waits for another request's extraction and takes its file or its failure. Interrupting or timing out this wait
     * leaves the extraction and the other waiters alone.
     */
    Path await(CompletableFuture<Path> extraction) {
        try {
            return extraction.get(sharedTimeout().toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ServiceUnavailableException(BUSY, e);
        } catch (TimeoutException e) {
            throw new ServiceUnavailableException(BUSY, e);
        } catch (ExecutionException e) {
            // Only ever completed with a RuntimeException.
            throw (RuntimeException) e.getCause();
        }
    }

    /** How long to wait for a slot. */
    Duration acquireTimeout() {
        return acquireTimeout;
    }

    /** How long to wait for another's extraction; a seam so a test can have one waiter give up before another. */
    Duration sharedTimeout() {
        return sharedTimeout;
    }

    /** Whether the slots go to the longest waiting first. */
    boolean firstComeFirstServed() {
        return slots.isFair();
    }

    /** How many requests are queued for an extraction slot. */
    int waitingForSlot() {
        return slots.getQueueLength();
    }

    private Path extractInTurn(Long mediaFileId, int streamIndex, Source source, Path cached) {
        Path input = root.resolveFile(source.path())
            .orElseThrow(() -> new NotFoundException("Media file is not available"));
        boolean acquired;
        try {
            acquired = slots.tryAcquire(acquireTimeout().toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ServiceUnavailableException(BUSY, e);
        }
        if (!acquired) {
            throw new ServiceUnavailableException(BUSY);
        }
        try {
            return extract(mediaFileId, streamIndex, input, cached);
        } finally {
            slots.release();
        }
    }

    private Path extract(Long mediaFileId, int streamIndex, Path input, Path cached) {
        Path temporary = cacheDir.resolve(UUID.randomUUID() + ".tmp");
        try {
            Files.createDirectories(cacheDir);
            CommandRunner.Result result = runner.run(command(ffmpeg, input, streamIndex, temporary), TIMEOUT);
            if (!result.succeeded() || !Files.isRegularFile(temporary)) {
                LOG.warn("ffmpeg could not extract subtitles for media file {} stream {} (exit {}, timed out {})",
                    mediaFileId, streamIndex, result.exitCode(), result.timedOut());
                throw new NotFoundException(FAILED);
            }
            Files.move(temporary, cached, StandardCopyOption.REPLACE_EXISTING);
            return cached;
        } catch (IOException e) {
            LOG.warn("Subtitle extraction failed for media file {} stream {}: {}", mediaFileId, streamIndex,
                e.getMessage());
            throw new NotFoundException(FAILED);
        } finally {
            try {
                Files.deleteIfExists(temporary);
            } catch (IOException e) {
                LOG.debug("Could not remove temporary file {}", temporary);
            }
        }
    }

    private Source lookup(Long mediaFileId, int streamIndex) {
        MediaFile file = files.findById(mediaFileId).orElseThrow(() -> new NotFoundException("No such media file"));
        Optional<SubtitleStream> stream = file.getSubtitleStreams().stream()
            .filter(s -> s.getIndex() == streamIndex).findFirst();
        if (stream.isEmpty()) {
            throw new NotFoundException("No such subtitle stream");
        }
        return new Source(file.getPath(), file.getSizeBytes() == null ? 0 : file.getSizeBytes(),
            file.getModifiedAt() == null ? 0 : file.getModifiedAt().toEpochMilli());
    }
}
