package gregochr.cinefilm.auth;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.Semaphore;
import org.springframework.stereotype.Component;

/**
 * Slows down password guessing, in memory (a restart clears it). Each admitted try is counted as a failure when it is
 * admitted and struck off again if it succeeds, so tries sent together cannot all pass before one of them is counted.
 *
 * <p>A public try is counted twice: for its name and address, which waits after 5 failures, and for its name whatever
 * the address, which waits after 20. A trusted try is counted for its name alone (after 5), apart from the public
 * ones, so nothing sent from outside slows the owner. The throttle is never told whether a name has an account, so
 * one that has and one that has not are treated alike. At most {@value #HASH_PERMITS} hash checks run at once.
 * Failures are forgotten after an hour.
 *
 * <p>At most {@value #MAX_ENTRIES} counts are kept. When another is needed, the one with the fewest failures goes
 * (expired ones have none; of equals, the one whose latest failure is oldest), never one the current try has just
 * written. So pushing out a count of N takes filling the map with counts of N or more.
 */
@Component
public class LoginThrottle {

    static final int MAX_ENTRIES = 1000;
    static final int ADDRESS_FREE_FAILURES = 5;
    static final int NAME_FREE_FAILURES = 20;
    static final int HASH_PERMITS = 4;
    static final int MAX_ADDRESS_LENGTH = 64;
    static final Duration WINDOW = Duration.ofHours(1);
    static final Duration MAX_WAIT = Duration.ofMinutes(1);
    /** What a try is told when every hash check is busy. */
    static final Duration BUSY_WAIT = Duration.ofSeconds(1);

    // After this many failures past the free ones the wait has reached MAX_WAIT (64 s), so no more need keeping.
    private static final int DOUBLINGS = 6;

    /**
     * One try at signing in.
     *
     * @param name    the name's key
     * @param address the client's address, counted on a public try only
     * @param trusted whether the try came through the owner's proxy
     * @param hashes  whether checking it costs a password hash
     */
    record Attempt(String name, String address, boolean trusted, boolean hashes) {
    }

    /** What the throttle answers a try; release it when the password has been checked. */
    interface Turn {

        /** How long to wait, when the try is refused; empty when it may go ahead. */
        Optional<Duration> retryAfter();

        /** The password was right: forget the failures behind this try, itself included. */
        void succeeded();

        /** Gives back what the try held. */
        void release();
    }

    private record Key(boolean trusted, String name, String address) {
    }

    private record Count(Key key, int freeFailures) {
    }

    // The first to go when the map is full: fewest failures, then the oldest latest failure.
    private static final Comparator<Map.Entry<Key, Deque<Instant>>> WEAKEST =
        Comparator.<Map.Entry<Key, Deque<Instant>>>comparingInt(entry -> entry.getValue().size())
            .thenComparing(entry -> entry.getValue().peekLast(), Comparator.nullsFirst(Comparator.naturalOrder()));

    private final Clock clock;
    private final Semaphore hashing = new Semaphore(HASH_PERMITS);
    private final Map<Key, Deque<Instant>> failures = new LinkedHashMap<>();

    /** Creates an empty throttle. */
    public LoginThrottle(Clock clock) {
        this.clock = clock;
    }

    /** Refuses the try, or counts it and lets it go ahead. A refused try is not counted. */
    synchronized Turn admit(Attempt attempt) {
        Instant now = clock.instant();
        List<Count> counts = countsFor(attempt);
        Duration wait = Duration.ZERO;
        for (Count count : counts) {
            wait = longer(wait, waitFor(count, now));
        }
        if (!wait.isZero()) {
            return refused(wait);
        }
        if (attempt.hashes() && !hashing.tryAcquire()) {
            return refused(BUSY_WAIT);
        }
        for (Count count : counts) {
            Deque<Instant> times = failures.computeIfAbsent(count.key(), key -> new ArrayDeque<>());
            times.addLast(now);
            if (times.size() > count.freeFailures() + DOUBLINGS) {
                times.removeFirst();
            }
        }
        makeRoom(counts, now);
        return admitted(counts, attempt.hashes());
    }

    /** How many names and addresses are being counted. */
    synchronized int counted() {
        return failures.size();
    }

    // One pass over at most MAX_ENTRIES + 2 counts for each new one over the limit (at most two a try): a few thousand
    // cheap steps, far less than the hash check that follows.
    private void makeRoom(List<Count> written, Instant now) {
        List<Key> keep = written.stream().map(Count::key).toList();
        while (failures.size() > MAX_ENTRIES) {
            failures.values().forEach(times -> expire(times, now));
            failures.remove(failures.entrySet().stream()
                .filter(entry -> !keep.contains(entry.getKey()))
                .min(WEAKEST)
                .orElseThrow()
                .getKey());
        }
    }

    private synchronized void forget(List<Count> counts) {
        counts.forEach(count -> failures.remove(count.key()));
    }

    private static List<Count> countsFor(Attempt attempt) {
        List<Count> counts = new ArrayList<>();
        if (attempt.trusted()) {
            counts.add(new Count(new Key(true, attempt.name(), null), ADDRESS_FREE_FAILURES));
        } else {
            // Forwarding headers can put anything in the address, so what is kept of it is bounded.
            String address = String.valueOf(attempt.address());
            String kept = address.substring(0, Math.min(address.length(), MAX_ADDRESS_LENGTH));
            counts.add(new Count(new Key(false, attempt.name(), kept), ADDRESS_FREE_FAILURES));
            counts.add(new Count(new Key(false, attempt.name(), null), NAME_FREE_FAILURES));
        }
        return counts;
    }

    // 1 s after the last free failure, doubling with each one after it, up to a minute.
    private Duration waitFor(Count count, Instant now) {
        Deque<Instant> times = failures.get(count.key());
        if (times == null) {
            return Duration.ZERO;
        }
        expire(times, now);
        int past = times.size() - count.freeFailures();
        if (past < 0) {
            return Duration.ZERO;
        }
        Duration wait = Duration.ofSeconds(1L << past);
        Instant open = times.getLast().plus(wait.compareTo(MAX_WAIT) > 0 ? MAX_WAIT : wait);
        return now.isBefore(open) ? Duration.between(now, open) : Duration.ZERO;
    }

    private static void expire(Deque<Instant> times, Instant now) {
        Instant oldest = now.minus(WINDOW);
        while (!times.isEmpty() && !times.getFirst().isAfter(oldest)) {
            times.removeFirst();
        }
    }

    private static Duration longer(Duration one, Duration other) {
        return one.compareTo(other) >= 0 ? one : other;
    }

    private static Turn refused(Duration wait) {
        return new Turn() {
            @Override
            public Optional<Duration> retryAfter() {
                return Optional.of(wait);
            }

            @Override
            public void succeeded() {
                throw new IllegalStateException("A refused try checks no password");
            }

            @Override
            public void release() {
                // Nothing was taken.
            }
        };
    }

    private Turn admitted(List<Count> counts, boolean holdsPermit) {
        return new Turn() {
            private boolean held = holdsPermit;

            @Override
            public Optional<Duration> retryAfter() {
                return Optional.empty();
            }

            @Override
            public void succeeded() {
                forget(counts);
            }

            @Override
            public void release() {
                if (held) {
                    held = false;
                    hashing.release();
                }
            }
        };
    }
}
