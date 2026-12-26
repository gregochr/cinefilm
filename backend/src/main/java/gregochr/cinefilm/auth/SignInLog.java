package gregochr.cinefilm.auth;

import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionOperations;

/**
 * The log of sign-ins and refused tries. It is bounded, so that a stranger cannot fill the database with it: rows are
 * kept {@value #KEPT_DAYS} days; the tries that are no viewer's share one cap, {@value #MAX_UNKNOWN}; and each
 * viewer's sign-ins and refused tries have a cap each, {@value #MAX_PER_VIEWER}. So a flood of refusals never pushes
 * out a sign-in, nor any viewer's history unless it is aimed at that viewer's own name, and then only the refusals.
 *
 * <p>No answer waits for it. An event is stamped and cut to size on the caller's thread and handed to one writer,
 * which writes them in the order given; so a sign-in takes as long for a name that exists as for one that does not,
 * and a database that has stopped holds nobody up. At most {@value #QUEUE} events wait: further ones are dropped, as
 * are those that cannot be written and those still unwritten when the application has waited for them to be, and a
 * warning that says nothing the client sent is logged, at most once a minute.
 */
@Service
public class SignInLog {

    static final int KEPT_DAYS = 90;
    static final int MAX_UNKNOWN = 1000;
    static final int MAX_PER_VIEWER = 200;
    static final int QUEUE = 100;

    /** How far back refused tries are something for the owner to look at. */
    public static final Duration ALERT_WINDOW = Duration.ofHours(24);

    private static final Duration KEPT = Duration.ofDays(KEPT_DAYS);
    private static final Duration SHUTDOWN_WAIT = Duration.ofSeconds(5);
    private static final Duration WARNING_GAP = Duration.ofMinutes(1);
    private static final Logger LOG = LoggerFactory.getLogger(SignInLog.class);

    private final SignInEventRepository events;
    private final TransactionOperations transactions;
    private final Clock clock;
    private final Duration shutdownWait;
    private final AtomicReference<Instant> warned = new AtomicReference<>(Instant.EPOCH);
    private final ThreadPoolExecutor writer = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS,
        new ArrayBlockingQueue<>(QUEUE), task -> {
            Thread thread = new Thread(task, "sign-in-log");
            thread.setDaemon(true);
            return thread;
        });

    /** Creates the log. */
    @Autowired
    public SignInLog(SignInEventRepository events, TransactionOperations transactions, Clock clock) {
        this(events, transactions, clock, SHUTDOWN_WAIT);
    }

    SignInLog(SignInEventRepository events, TransactionOperations transactions, Clock clock, Duration shutdownWait) {
        this.events = events;
        this.transactions = transactions;
        this.clock = clock;
        this.shutdownWait = shutdownWait;
    }

    /**
     * Hands one event to the writer and returns at once. It never throws.
     *
     * @param userId the viewer it was for, or null when it was no viewer's
     */
    void record(SignInOutcome outcome, Long userId, String address, String userAgent) {
        SignInEvent event = new SignInEvent(userId, clock.instant(), outcome, address, userAgent);
        try {
            writer.execute(() -> write(event));
        } catch (RejectedExecutionException e) {
            warn("the writer is behind or stopped");
        }
    }

    /** Writes one event and trims its share of the log, on the calling thread. It never throws. */
    void write(SignInEvent event) {
        try {
            transactions.executeWithoutResult(status -> {
                events.save(event);
                trim(event.getOutcome(), event.getUserId());
            });
        } catch (RuntimeException e) {
            // Among them a viewer removed since the event was handed over.
            warn(e.getClass().getSimpleName());
        }
    }

    private void warn(String why) {
        Instant now = clock.instant();
        Instant last = warned.get();
        // A clock set back warns again rather than staying quiet until it catches up.
        boolean due = now.isBefore(last) || Duration.between(last, now).compareTo(WARNING_GAP) >= 0;
        if (due && warned.compareAndSet(last, now)) {
            LOG.warn("Sign-ins are not being logged: {}", why);
        }
    }

    /** Returns when everything handed over before the call has been written or given up. For tests. */
    void awaitWrites() throws InterruptedException, ExecutionException, TimeoutException {
        writer.submit(() -> { }).get(10, TimeUnit.SECONDS);
    }

    /** Writes what is waiting, for as long as the application gives it. */
    @PreDestroy
    void close() {
        writer.shutdown();
        try {
            if (!writer.awaitTermination(shutdownWait.toMillis(), TimeUnit.MILLISECONDS)) {
                LOG.warn("{} sign-ins waiting to be logged were not written", writer.shutdownNow().size());
            }
        } catch (InterruptedException e) {
            writer.shutdownNow();
            Thread.currentThread().interrupt();
        }
    }

    private void trim(SignInOutcome outcome, Long userId) {
        long excess = userId == null ? events.countByUserIdIsNull() - MAX_UNKNOWN
            : events.countByUserIdAndOutcome(userId, outcome) - MAX_PER_VIEWER;
        if (excess <= 0) {
            return;
        }
        PageRequest oldest = PageRequest.of(0, (int) excess);
        events.deleteAllByIdInBatch(userId == null ? events.oldestUnknownIds(oldest)
            : events.oldestIds(userId, outcome, oldest));
    }

    /**
     * One page of a viewer's events, or with null those that are no viewer's, newest first.
     *
     * @param page counted from 0
     */
    public Page<SignInEvent> page(Long userId, int page, int size) {
        PageRequest newestFirst = PageRequest.of(page, size,
            Sort.by(Sort.Direction.DESC, "happenedAt").and(Sort.by(Sort.Direction.DESC, "id")));
        Instant since = clock.instant().minus(KEPT);
        return userId == null ? events.findByUserIdIsNullAndHappenedAtGreaterThanEqual(since, newestFirst)
            : events.findByUserIdAndHappenedAtGreaterThanEqual(userId, since, newestFirst);
    }

    /**
     * Removes the events that are no viewer's up to and at {@code through}; a later one stays, as do all of every
     * viewer's. The login throttle keeps its own count and is not touched.
     */
    public void clearUnknown(Instant through) {
        transactions.executeWithoutResult(status -> events.deleteUnknownThrough(through));
    }

    /**
     * How many refused tries aimed at a viewer's name there have been in the last {@link #ALERT_WINDOW}. One stamped
     * later than now, by a clock since set back, is not among them.
     */
    public long refusedViewerTries() {
        Instant now = clock.instant();
        return events.countByOutcomeAndUserIdIsNotNullAndHappenedAtBetween(SignInOutcome.REFUSED,
            now.minus(ALERT_WINDOW), now);
    }

    /** Removes what is older than the log keeps; the lists leave it out already. */
    @Scheduled(cron = "0 40 3 * * *", zone = "${cinefilm.time-zone}")
    void prune() {
        transactions.executeWithoutResult(status -> events.deleteBefore(clock.instant().minus(KEPT)));
    }
}
