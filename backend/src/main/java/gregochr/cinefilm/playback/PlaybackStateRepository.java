package gregochr.cinefilm.playback;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

/** Persistence for {@link PlaybackState}. */
public interface PlaybackStateRepository extends JpaRepository<PlaybackState, PlaybackState.Key> {

    /** Every state of one user. */
    List<PlaybackState> findByUserId(Long userId);

    /** Every user's state of the given editions, in one query. */
    List<PlaybackState> findByEditionIdIn(Collection<Long> editionIds);

    /**
     * Makes the user's row for the edition, unplayed and unwatched, unless there is one. A second request that does
     * the same waits for the first to commit and then does nothing, so two first writes never collide on the key
     * ({@code ON CONFLICT DO NOTHING}: PostgreSQL, and H2 in its PostgreSQL mode). Follow it with
     * {@link #findForUpdate}. Call inside a transaction.
     */
    @Modifying(flushAutomatically = true)
    @Query(value = "insert into user_playback_state (user_id, edition_id, position_ms, watched, "
        + "hidden_from_continue_watching) values (:userId, :editionId, 0, false, false) on conflict do nothing",
        nativeQuery = true)
    void insertIfAbsent(long userId, long editionId);

    /**
     * The user's state of the edition with its row locked until the transaction ends, so two writes take turns and
     * the second reads what the first left.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select s from PlaybackState s where s.userId = :userId and s.editionId = :editionId")
    Optional<PlaybackState> findForUpdate(long userId, long editionId);

    /**
     * The editions in progress that have not been removed from Continue watching: a position past 0 and not hidden.
     * Any user's counts: credits detection reads the films somebody is part way through first.
     */
    @Query("select s.editionId from PlaybackState s where s.positionMs > 0 and s.hiddenFromContinueWatching = false")
    List<Long> findInProgressEditionIds();

    /**
     * When playback progress was last reported for any edition, or null when none ever was. A progress report sets
     * {@code lastPlayedAt} every time, so this is the last time anything was playing. Any user's counts: whoever is
     * watching needs the machine.
     */
    @Query("select max(s.lastPlayedAt) from PlaybackState s")
    Instant findLatestLastPlayedAt();

    /**
     * Deletes every user's state of the given editions in one statement, before the editions themselves are
     * deleted. The persistence context is flushed first and cleared afterwards.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from PlaybackState s where s.editionId in :ids")
    int deleteByEditionIds(Collection<Long> ids);

    /**
     * Deletes the rows of the pre-V44 table {@code playback_state} for the given editions: nothing reads them, but
     * that table's foreign key has no cascade, so it must run before the editions are deleted. It goes when the table
     * does. The persistence context is flushed first and cleared afterwards.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = "delete from playback_state where edition_id in (:ids)", nativeQuery = true)
    int deleteLegacyByEditionIds(Collection<Long> ids);

    /**
     * How many of the given editions have a state in progress (a position past 0, not removed from Continue watching)
     * whose saved position is at or past the edition's credits marker. Any user's counts, and an edition is counted
     * once however many users are past it.
     */
    @Query("select count(distinct s.editionId) from PlaybackState s join Edition e on e.id = s.editionId "
        + "where e.id in :editionIds and e.creditsMarkerMs is not null and s.positionMs > 0 "
        + "and s.hiddenFromContinueWatching = false and s.positionMs >= e.creditsMarkerMs")
    long countInProgressAtOrPastMarker(Collection<Long> editionIds);

    /** Removes every row of one user, for a user being removed. */
    @Modifying(flushAutomatically = true)
    @Query("delete from PlaybackState s where s.userId = :userId")
    void deleteByUserId(long userId);
}
