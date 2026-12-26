package gregochr.cinefilm.auth;

import java.time.Instant;
import java.util.List;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

/** Persistence for {@link SignInEvent}. */
public interface SignInEventRepository extends JpaRepository<SignInEvent, Long> {

    /** A viewer's events from {@code since} on. */
    Page<SignInEvent> findByUserIdAndHappenedAtGreaterThanEqual(long userId, Instant since, Pageable page);

    /** The events that are no viewer's, from {@code since} on. */
    Page<SignInEvent> findByUserIdIsNullAndHappenedAtGreaterThanEqual(Instant since, Pageable page);

    /** How many events of an outcome that are some viewer's there are from {@code from} to {@code to}, both in. */
    long countByOutcomeAndUserIdIsNotNullAndHappenedAtBetween(SignInOutcome outcome, Instant from, Instant to);

    /** How many events are no viewer's. */
    long countByUserIdIsNull();

    /** How many events of an outcome one viewer has. */
    long countByUserIdAndOutcome(long userId, SignInOutcome outcome);

    /** The ids of the events that are no viewer's, first written first: a clock set back changes nothing. */
    @Query("select e.id from SignInEvent e where e.userId is null order by e.id asc")
    List<Long> oldestUnknownIds(Pageable page);

    /** The ids of one viewer's events of an outcome, first written first. */
    @Query("select e.id from SignInEvent e where e.userId = :userId and e.outcome = :outcome "
        + "order by e.id asc")
    List<Long> oldestIds(long userId, SignInOutcome outcome, Pageable page);

    /** Removes the events that are no viewer's up to and at {@code through}. */
    @Modifying
    @Query("delete from SignInEvent e where e.userId is null and e.happenedAt <= :through")
    void deleteUnknownThrough(Instant through);

    /** Removes what happened before {@code cutoff}. */
    @Modifying
    @Query("delete from SignInEvent e where e.happenedAt < :cutoff")
    void deleteBefore(Instant cutoff);
}
