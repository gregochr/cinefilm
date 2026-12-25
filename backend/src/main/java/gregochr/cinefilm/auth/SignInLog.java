package gregochr.cinefilm.auth;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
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
 */
@Service
public class SignInLog {

    static final int KEPT_DAYS = 90;
    static final int MAX_UNKNOWN = 1000;
    static final int MAX_PER_VIEWER = 200;

    /** How far back a burst of refused tries or a lockout is something for the owner to look at. */
    public static final Duration ALERT_WINDOW = Duration.ofHours(24);

    private static final Duration KEPT = Duration.ofDays(KEPT_DAYS);
    private static final Logger LOG = LoggerFactory.getLogger(SignInLog.class);

    private final SignInEventRepository events;
    private final TransactionOperations transactions;
    private final Clock clock;

    /** Creates the log. */
    public SignInLog(SignInEventRepository events, TransactionOperations transactions, Clock clock) {
        this.events = events;
        this.transactions = transactions;
        this.clock = clock;
    }

    /**
     * Writes one event and trims its share of the log. It never throws: a log that cannot be written must not change
     * what a sign-in answers.
     *
     * @param userId the viewer it was for, or null when it was no viewer's
     */
    void record(SignInOutcome outcome, Long userId, String address, String userAgent) {
        try {
            transactions.executeWithoutResult(status -> {
                events.save(new SignInEvent(userId, clock.instant(), outcome, address, userAgent));
                trim(outcome, userId);
            });
        } catch (RuntimeException e) {
            LOG.warn("A sign-in could not be logged: {}", e.getClass().getSimpleName());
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

    /** How many events of an outcome there have been in the last {@link #ALERT_WINDOW}. */
    public long recent(SignInOutcome outcome) {
        return events.countByOutcomeAndHappenedAtGreaterThanEqual(outcome, clock.instant().minus(ALERT_WINDOW));
    }

    /** Removes what is older than the log keeps; the lists leave it out already. */
    @Scheduled(cron = "0 40 3 * * *", zone = "${cinefilm.time-zone}")
    void prune() {
        transactions.executeWithoutResult(status -> events.deleteBefore(clock.instant().minus(KEPT)));
    }
}
