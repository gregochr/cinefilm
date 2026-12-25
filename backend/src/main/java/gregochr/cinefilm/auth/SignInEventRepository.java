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

    /** How many events of an outcome there are from {@code since} on, anyone's. */
    long countByOutcomeAndHappenedAtGreaterThanEqual(SignInOutcome outcome, Instant since);

    /** How many events are no viewer's. */
    long countByUserIdIsNull();

    /** How many events of an outcome one viewer has. */
    long countByUserIdAndOutcome(long userId, SignInOutcome outcome);

    /** The ids of the events that are no viewer's, oldest first. */
    @Query("select e.id from SignInEvent e where e.userId is null order by e.happenedAt asc, e.id asc")
    List<Long> oldestUnknownIds(Pageable page);

    /** The ids of one viewer's events of an outcome, oldest first. */
    @Query("select e.id from SignInEvent e where e.userId = :userId and e.outcome = :outcome "
        + "order by e.happenedAt asc, e.id asc")
    List<Long> oldestIds(long userId, SignInOutcome outcome, Pageable page);

    /** Removes what happened before {@code cutoff}. */
    @Modifying
    @Query("delete from SignInEvent e where e.happenedAt < :cutoff")
    void deleteBefore(Instant cutoff);
}
