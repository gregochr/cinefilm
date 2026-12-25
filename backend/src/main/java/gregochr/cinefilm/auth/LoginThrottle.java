package gregochr.cinefilm.auth;

import java.net.InetAddress;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * Slows one source's password guessing, in memory (a restart clears it). A source is a client address and whether the
 * try came through the owner's proxy. Names are never counted, so nothing a stranger sends can hold up a name: it is
 * the generated password that defeats guessing from many addresses.
 *
 * <p>Each try is counted as a failure when it is admitted, and a success takes back only that try: otherwise anyone
 * with a password of their own could guess at another's and sign in now and then to start again. After
 * {@value #FREE_FAILURES} failures a source waits 1 s, 2 s, 4 s … up to a minute after its latest one, and its count
 * is forgotten an hour after that one. At most {@value #HASH_PERMITS} hash checks run at once, one to a source, and
 * public tries may hold {@value #PUBLIC_HASH_PERMITS}.
 *
 * <p>At most {@value #MAX_SOURCES} sources are counted. When another is needed, the one with the fewest failures goes
 * (of equals, the one whose latest failure is oldest), never the one just written.
 */
@Component
public class LoginThrottle {

    static final int MAX_SOURCES = 1000;
    static final int FREE_FAILURES = 5;
    static final int HASH_PERMITS = 4;
    static final int PUBLIC_HASH_PERMITS = 3;
    static final Duration WINDOW = Duration.ofHours(1);
    static final Duration MAX_WAIT = Duration.ofMinutes(1);
    /** What a try is told when no hash check is free for it. */
    static final Duration BUSY_WAIT = Duration.ofSeconds(1);

    // Past this many doublings the wait is the longest one anyway, and a longer shift would overflow.
    private static final int DOUBLINGS = 6;
    private static final int IPV6_NETWORK_BYTES = 8;

    /** What the throttle answers a try; release it when the password has been checked. */
    interface Turn {

        /** How long to wait, when the try is refused; empty when it may go ahead. */
        Optional<Duration> retryAfter();

        /** True for the first try refused since this source began to be made to wait, and for no other. */
        boolean startsLockout();

        /** The password was right: this try was not a failure. */
        void succeeded();

        /** Gives back what the try held. */
        void release();
    }

    private record Source(boolean trusted, String address) {
    }

    /** {@code lockedOut} records that a refusal for waiting has been told as the start of a lockout. */
    private record Count(int failures, Instant latest, boolean lockedOut) {
    }

    // The first to go when the map is full.
    private static final Comparator<Map.Entry<Source, Count>> WEAKEST =
        Comparator.<Map.Entry<Source, Count>>comparingInt(entry -> entry.getValue().failures())
            .thenComparing(entry -> entry.getValue().latest());

    private final Clock clock;
    private final Map<Source, Count> counts = new HashMap<>();
    /** The sources with a hash check running. */
    private final Set<Source> inFlight = new HashSet<>();

    /** Creates an empty throttle. */
    public LoginThrottle(Clock clock) {
        this.clock = clock;
    }

    /**
     * Refuses the try, or counts it and lets it go ahead. A refused try is not counted.
     *
     * @param address the client's address
     * @param trusted whether the try came through the owner's proxy
     * @param hashes  whether checking it costs a password hash
     */
    synchronized Turn admit(String address, boolean trusted, boolean hashes) {
        Instant now = clock.instant();
        // A clock set back must not leave a source waiting until it catches up.
        counts.replaceAll((source, count) ->
            count.latest().isAfter(now) ? new Count(count.failures(), now, count.lockedOut()) : count);
        counts.values().removeIf(count -> !count.latest().isAfter(now.minus(WINDOW)));
        Source source = new Source(trusted, sourceOf(address, trusted));
        Duration wait = waitFor(counts.get(source), now);
        if (wait.isPositive()) {
            Count held = counts.get(source);
            counts.put(source, new Count(held.failures(), held.latest(), true));
            return refused(wait, !held.lockedOut());
        }
        if (hashes) {
            if (inFlight.size() == HASH_PERMITS || inFlight.contains(source)
                || !trusted && inFlight.stream().filter(held -> !held.trusted()).count() == PUBLIC_HASH_PERMITS) {
                return refused(BUSY_WAIT, false);
            }
            inFlight.add(source);
        }
        Count before = counts.get(source);
        counts.merge(source, new Count(1, now, false),
            (old, first) -> new Count(old.failures() + 1, now, old.lockedOut()));
        if (counts.size() > MAX_SOURCES) {
            counts.entrySet().stream()
                .filter(entry -> !entry.getKey().equals(source))
                .min(WEAKEST)
                .ifPresent(entry -> counts.remove(entry.getKey()));
        }
        return admitted(source, before, now, hashes);
    }

    /** How many sources are being counted. */
    synchronized int counted() {
        return counts.size();
    }

    // The try admitted at that time, over the count as it was before it, turned out to be no failure. The latest
    // failure goes back to what it was unless another has been counted since.
    private synchronized void takeBack(Source source, Count before, Instant admitted) {
        counts.computeIfPresent(source, (key, count) -> {
            if (count.failures() == 1) {
                return null;
            }
            boolean latestIsOwn = before != null && count.latest().equals(admitted);
            return new Count(count.failures() - 1, latestIsOwn ? before.latest() : count.latest(),
                count.lockedOut());
        });
    }

    private synchronized void free(Source source) {
        inFlight.remove(source);
    }

    // A literal only, never a name to look up. A public IPv6 client counts by its /64, which is the least one is given;
    // the owner's devices count one by one, as tailnet addresses share a /64. An IPv4-mapped address is read as IPv4.
    private static String sourceOf(String address, boolean trusted) {
        try {
            byte[] bytes = InetAddress.ofLiteral(String.valueOf(address)).getAddress();
            return HexFormat.of().formatHex(bytes, 0, trusted ? bytes.length : Math.min(bytes.length,
                IPV6_NETWORK_BYTES));
        } catch (IllegalArgumentException notAnAddress) {
            return "";
        }
    }

    private static Duration waitFor(Count count, Instant now) {
        if (count == null || count.failures() < FREE_FAILURES) {
            return Duration.ZERO;
        }
        Duration wait = Duration.ofSeconds(1L << Math.min(count.failures() - FREE_FAILURES, DOUBLINGS));
        return Duration.between(now, count.latest().plus(wait.compareTo(MAX_WAIT) > 0 ? MAX_WAIT : wait));
    }

    private static Turn refused(Duration wait, boolean startsLockout) {
        return new Turn() {
            @Override
            public Optional<Duration> retryAfter() {
                return Optional.of(wait);
            }

            @Override
            public boolean startsLockout() {
                return startsLockout;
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

    private Turn admitted(Source source, Count before, Instant at, boolean holdsPermit) {
        return new Turn() {
            private boolean held = holdsPermit;

            @Override
            public Optional<Duration> retryAfter() {
                return Optional.empty();
            }

            @Override
            public boolean startsLockout() {
                return false;
            }

            @Override
            public void succeeded() {
                takeBack(source, before, at);
            }

            @Override
            public void release() {
                if (held) {
                    held = false;
                    free(source);
                }
            }
        };
    }
}
