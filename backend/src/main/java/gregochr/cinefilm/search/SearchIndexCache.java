package gregochr.cinefilm.search;

import gregochr.cinefilm.library.ScanFinished;
import gregochr.cinefilm.plex.PlexImportFinished;
import gregochr.cinefilm.web.JsonEtag;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionalEventListener;
import tools.jackson.databind.json.JsonMapper;

/**
 * Memoises each user's serialised search index and its weak ETag ({@code W/"…"}, the first 16 hex characters of the
 * SHA-256 of the bytes; weak because Tomcat does not compress a response that carries a strong one). An index holds
 * its user's progress, so it is kept by user and never served to another. Invalidating marks every user's memo stale;
 * each is rebuilt at its owner's next request. At most {@value #MAX_HELD} are kept, the least recently asked for
 * dropped first. The ETag is a hash of the content, so a missed invalidation can only cost freshness, never
 * correctness.
 */
@Component
public class SearchIndexCache {

    /** How many users' indexes are kept: more than there are people to sign in, and a bound on the memory. */
    static final int MAX_HELD = 8;

    /** The serialised index and the weak ETag that goes with it. */
    public record Snapshot(byte[] body, String etag) {

        @Override
        public boolean equals(Object other) {
            return other instanceof Snapshot that && Arrays.equals(body, that.body) && Objects.equals(etag, that.etag);
        }

        @Override
        public int hashCode() {
            return 31 * Arrays.hashCode(body) + Objects.hashCode(etag);
        }

        @Override
        public String toString() {
            return "Snapshot[body=" + body.length + " bytes, etag=" + etag + "]";
        }
    }

    /** A snapshot and the generation that was current when its build began. */
    private record Held(Snapshot snapshot, long generation) {
    }

    private final SearchIndexService service;
    private final JsonMapper mapper;
    private final Object lock = new Object();
    private final AtomicLong generation = new AtomicLong();
    private final Map<Long, Held> memos = Collections.synchronizedMap(new LinkedHashMap<>(16, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<Long, Held> eldest) {
            return size() > MAX_HELD;
        }
    });

    /** Creates the cache over the index builder and the application's JSON mapper. */
    public SearchIndexCache(SearchIndexService service, JsonMapper mapper) {
        this.service = service;
        this.mapper = mapper;
    }

    /** The user's current index, built now if there is none or an invalidation has made it stale. */
    public Snapshot get(long userId) {
        Held held = memos.get(userId);
        return held != null && isCurrent(held) ? held.snapshot() : rebuild(userId);
    }

    /** Builds under the lock; a caller that waited behind another build takes its result if theirs and current. */
    private Snapshot rebuild(long userId) {
        synchronized (lock) {
            return Optional.ofNullable(memos.get(userId))
                .filter(this::isCurrent)
                .map(Held::snapshot)
                .orElseGet(() -> build(userId));
        }
    }

    /** Whether no invalidation has happened since this memo's build began. */
    private boolean isCurrent(Held held) {
        return Long.valueOf(held.generation()).equals(generation.get());
    }

    private Snapshot build(long userId) {
        // The generation is read before building and stored with the result, unconditionally: an invalidation that
        // lands at any point from here on leaves the stored generation behind, so the next get() rebuilds.
        long before = generation.get();
        byte[] body = mapper.writeValueAsBytes(service.build(userId));
        Snapshot built = new Snapshot(body, JsonEtag.etag(body));
        memos.put(userId, new Held(built, before));
        return built;
    }

    /** Marks every user's memo stale; the next request of each rebuilds it. */
    public void invalidate() {
        generation.incrementAndGet();
    }

    /** A scan finished. */
    @EventListener
    void onScanFinished(ScanFinished event) {
        invalidate();
    }

    /** A Plex import finished. */
    @EventListener
    void onPlexImportFinished(PlexImportFinished event) {
        invalidate();
    }

    /** A playback write or a manual regrouping committed (or, outside a transaction, happened). */
    @TransactionalEventListener(fallbackExecution = true)
    void onLibraryChanged(LibraryChanged event) {
        invalidate();
    }
}
