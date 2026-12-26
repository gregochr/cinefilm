package gregochr.cinefilm.tint;

import gregochr.cinefilm.film.FilmMatchFixed;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.FilmRepository.BackdropRef;
import gregochr.cinefilm.library.ScanFinished;
import gregochr.cinefilm.plex.ArtworkResizer;
import gregochr.cinefilm.plex.ArtworkStore;
import gregochr.cinefilm.plex.PlexImportFinished;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;

/**
 * Works out the tint of every film whose backdrop has none yet, in the background and one run at a time: at start-up,
 * after a scan, after a Plex import and after a Fix match. The films are paged by id through the whole list on each
 * run, so none can block those after it. A backdrop there will never be a colour for (gone, not a TMDB file name, not
 * decodable or over the limits) is stored as {@link BackdropTint#NEUTRAL}, so it is not tried again. A stored file
 * that is missing or unreadable stores nothing and is looked for on the next run: the artwork mount may be away, or a
 * later import may restore it. An image host outage ends the run and stores nothing for that film. The image is
 * fetched and read outside any transaction, and saved only while the film still has that backdrop. Nothing here throws
 * to its caller, and logs hold no more than the film id.
 */
@Service
public class TintService {

    static final int PAGE_SIZE = 50;

    private static final Logger LOG = LoggerFactory.getLogger(TintService.class);

    private final FilmRepository films;
    private final BackdropFetcher fetcher;
    private final ArtworkStore artwork;
    private final ArtworkResizer decoder;
    private final Executor executor;
    private final boolean enabled;
    private final AtomicBoolean running = new AtomicBoolean();
    private final AtomicBoolean pending = new AtomicBoolean();

    /** Creates the service; the executor is {@code tintExecutor}. */
    public TintService(FilmRepository films, BackdropFetcher fetcher, ArtworkStore artwork, ArtworkResizer decoder,
                       @Qualifier("tintExecutor") Executor executor,
                       @Value("${cinefilm.tint.enabled}") boolean enabled) {
        this.films = films;
        this.fetcher = fetcher;
        this.artwork = artwork;
        this.decoder = decoder;
        this.executor = executor;
        this.enabled = enabled;
    }

    /** True while a run is going. */
    public boolean isRunning() {
        return running.get();
    }

    /** Catches up at start-up. */
    @EventListener(ApplicationReadyEvent.class)
    public void onStartup() {
        startDue();
    }

    /** Catches up after a library scan. */
    @EventListener
    public void onScanFinished(ScanFinished event) {
        startDue();
    }

    /** Catches up after a Plex import. */
    @EventListener
    public void onPlexImportFinished(PlexImportFinished event) {
        startDue();
    }

    /** Catches up after a Fix match, which may have changed a backdrop. */
    @EventListener
    public void onFilmMatchFixed(FilmMatchFixed event) {
        startDue();
    }

    /**
     * Asks for a run in the background. When one is already going the request is not lost: that one goes round again
     * before it finishes, once however many requests arrived.
     *
     * @return true when this call started a run; false when tints are off or a run was already going
     */
    public boolean startDue() {
        if (!enabled) {
            return false;
        }
        // Set before trying to take the run: a run that is just finishing re-checks it after giving the run up.
        pending.set(true);
        return launch();
    }

    private boolean launch() {
        if (!running.compareAndSet(false, true)) {
            return false;
        }
        try {
            executor.execute(this::worker);
        } catch (RuntimeException e) {
            running.set(false);
            throw e;
        }
        return true;
    }

    private void worker() {
        try {
            while (pending.getAndSet(false)) {
                run();
            }
        } finally {
            running.set(false);
        }
        // A request that arrived after the last check but before the run was given up would otherwise be lost.
        if (pending.get()) {
            launch();
        }
    }

    /** One pass over the films without a current tint. */
    void run() {
        int saved = 0;
        int changed = 0;
        int failed = 0;
        try {
            long after = 0;
            boolean available = true;
            List<BackdropRef> page = films.findDueForTint(after, Limit.of(PAGE_SIZE));
            while (available && !page.isEmpty()) {
                for (BackdropRef ref : page) {
                    after = ref.id();
                    try {
                        if (films.saveTint(ref.id(), ref.backdropPath(), tintOf(ref.backdropPath())) > 0) {
                            saved++;
                        } else {
                            changed++;
                        }
                    } catch (BackdropUnavailableException e) {
                        LOG.warn("Film tint stopped at film {}", ref.id());
                        available = false;
                        break;
                    } catch (RuntimeException e) {
                        failed++;
                        LOG.warn("Could not work out the tint of film {}", ref.id());
                    }
                }
                if (available) {
                    page = films.findDueForTint(after, Limit.of(PAGE_SIZE));
                }
            }
            LOG.info("Film tint finished: {} saved, {} changed meanwhile, {} failed", saved, changed, failed);
        } catch (RuntimeException e) {
            LOG.error("Film tint failed: {}", e.getClass().getSimpleName());
        }
    }

    private String tintOf(String path) {
        return bytes(path).flatMap(bytes -> decoder.decode(bytes, path)).map(BackdropTint::of)
            .orElse(BackdropTint.NEUTRAL);
    }

    /** The backdrop's bytes, stored or fetched; empty when there will never be any. */
    private Optional<byte[]> bytes(String path) {
        if (!ArtworkStore.isStored(path)) {
            return fetcher.fetch(path);
        }
        Optional<Path> file = artwork.file(path.substring(ArtworkStore.URL_PREFIX.length()));
        if (file.isEmpty()) {
            // Unsettled: the mount may be away for a moment, and an import can put the same name back.
            throw new IllegalStateException("Stored artwork is missing");
        }
        try {
            return Optional.of(Files.readAllBytes(file.get()));
        } catch (IOException e) {
            // A read error is not a bad image: the film stays unsettled.
            throw new UncheckedIOException(e);
        }
    }
}
