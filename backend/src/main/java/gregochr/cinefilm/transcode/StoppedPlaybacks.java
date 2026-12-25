package gregochr.cinefilm.transcode;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * The playbacks Admin has stopped, remembered in memory for {@link #REMEMBER_FOR} (a day, like the longest a quiet
 * session can be rebuilt): long enough for a paused player's next requests, whenever it resumes, to be answered 410
 * instead of being taken for an expired session. Both the session and the viewing
 * (playback id) are remembered, because the session is gone once it is ended and can no longer say which viewing it
 * served. Nothing is persisted: a restart forgets them, and the player then recovers as it does after any restart.
 * Time comes from the injected clock.
 */
@Component
public class StoppedPlaybacks {

    /** How long a stop is remembered. */
    static final Duration REMEMBER_FOR = Duration.ofHours(24);
    /** The most of each kind kept; the eldest is dropped beyond it (Admin is one person pressing Stop). */
    static final int MAX_KEPT = 64;

    private final Clock clock;
    private final Map<String, Stop> sessions = new LinkedHashMap<>();
    private final Map<String, Instant> playbacks = new LinkedHashMap<>();

    /** Creates the record over the application clock. */
    public StoppedPlaybacks(Clock clock) {
        this.clock = clock;
    }

    /**
     * Remembers a stop.
     *
     * @param sessionId the session that was ended
     * @param playbackId the viewing it served, or null when it named none
     * @param userId the session's user, or null when the session was already gone
     */
    public synchronized void record(String sessionId, String playbackId, Long userId) {
        Instant now = clock.instant();
        prune(now);
        keep(sessions, sessionId, new Stop(now, userId));
        if (playbackId != null) {
            keep(playbacks, playbackId, now);
        }
    }

    /**
     * Whether this session was stopped from Admin within the last {@link #REMEMBER_FOR}, as the user may learn it:
     * false for another user's, which answers as a session that does not exist. A stop of an id whose user was no
     * longer known answers true to whoever holds the id.
     */
    public synchronized boolean sessionStopped(String sessionId, long userId) {
        prune(clock.instant());
        Stop stop = sessions.get(sessionId);
        return stop != null && (stop.userId() == null || stop.userId() == userId);
    }

    /** Whether this viewing was stopped from Admin within the last {@link #REMEMBER_FOR}. */
    public synchronized boolean playbackStopped(String playbackId) {
        prune(clock.instant());
        return playbacks.containsKey(playbackId);
    }

    private static <T> void keep(Map<String, T> map, String id, T value) {
        map.remove(id);
        map.put(id, value);
        while (map.size() > MAX_KEPT) {
            map.remove(map.keySet().iterator().next());
        }
    }

    private void prune(Instant now) {
        sessions.values().removeIf(stop -> !stop.at().plus(REMEMBER_FOR).isAfter(now));
        playbacks.values().removeIf(at -> !at.plus(REMEMBER_FOR).isAfter(now));
    }

    private record Stop(Instant at, Long userId) {
    }
}
