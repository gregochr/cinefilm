package gregochr.cinefilm.health;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

/** Persistence for {@link PlaybackHealth}. */
public interface PlaybackHealthRepository
    extends JpaRepository<PlaybackHealth, Long>, JpaSpecificationExecutor<PlaybackHealth> {

    /** The record of one viewing, whoever's it is, if there is one. */
    Optional<PlaybackHealth> findByPlaybackId(String playbackId);

    /** The user's 20 records with the newest {@code updatedAt}, newest first (the higher id first on a tie). */
    List<PlaybackHealth> findTop20ByUserIdOrderByUpdatedAtDescIdDesc(long userId);

    /**
     * Replaces a viewing's report in one statement, only when the stored {@code seq} is lower than the new one, so an
     * older report that arrives late (two sends can overlap) never overwrites a newer one, and only when the record is
     * the user's. The user, the film, the start and the edition are never changed. Returns the rows changed: 0 when
     * the stored report is as new or newer. The persistence context is flushed first and cleared afterwards. The
     * figure columns are replaced with the report (see {@link HealthFigures}), so they never go stale.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update PlaybackHealth h set h.summary = :summary, h.seq = :seq, h.updatedAt = :updatedAt, "
        + "h.watchedMs = :watchedMs, h.stallCount = :stallCount, h.stallMs = :stallMs, h.startupMs = :startupMs, "
        + "h.hasProblem = :hasProblem, h.environment = :environment, h.source = :source "
        + "where h.playbackId = :playbackId and h.userId = :userId and h.seq < :seq")
    int replaceIfNewerWith(String playbackId, long userId, int seq, String summary, Instant updatedAt, long watchedMs,
                           long stallCount, long stallMs, Long startupMs, boolean hasProblem, String environment,
                           String source);

    /** {@link #replaceIfNewerWith} taking the figures as {@link HealthFigures}. */
    default int replaceIfNewer(String playbackId, long userId, int seq, String summary, Instant updatedAt,
                               HealthFigures figures) {
        return replaceIfNewerWith(playbackId, userId, seq, summary, updatedAt, figures.watchedMs(),
            figures.stallCount(), figures.stallMs(), figures.startupMs(), figures.hasProblem(),
            figures.environment(), figures.source());
    }

    /** How many records the user has. */
    long countByUserId(long userId);

    /** The ids of the user's records updated longest ago, oldest first (the lower id first on a tie). */
    @Query("select h.id from PlaybackHealth h where h.userId = :userId order by h.updatedAt asc, h.id asc")
    List<Long> oldestIds(long userId, Pageable page);

    /**
     * The ids of the records whose time ({@code startedAt} to {@code updatedAt}) overlaps {@code from} to
     * {@code to}, the ends included, and whose environment is not {@code home} (none counts as not home), lowest id
     * first, at most the page's size: the records a journey is linked to. Only the user's.
     */
    @Query("select h.id from PlaybackHealth h where h.userId = :userId and h.startedAt <= :to "
        + "and h.updatedAt >= :from and (h.environment is null or h.environment <> 'home') order by h.id asc")
    List<Long> idsOverlapping(long userId, Instant from, Instant to, Pageable page);

    /**
     * Everybody's records updated at or after {@code since}, newest update first (the higher id first on a tie),
     * at most the page's size.
     */
    @Query("select h from PlaybackHealth h where h.updatedAt >= :since order by h.updatedAt desc, h.id desc")
    List<PlaybackHealth> updatedSince(Instant since, Pageable page);

    /**
     * Deletes the user's record of one playback in one statement, only when it last reported before {@code cutoff},
     * and returns the rows deleted: 0 when the user has no such record or it reported at or after the cutoff, so a
     * report that lands meanwhile is never deleted. The links to journeys go with it: {@code journey_playback}
     * cascades on delete.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from PlaybackHealth h where h.playbackId = :playbackId and h.userId = :userId "
        + "and h.updatedAt < :cutoff")
    int deleteQuietByPlaybackId(String playbackId, long userId, Instant cutoff);

    /** Whether any journey is linked to the record with this row id. */
    @Query("select count(l) > 0 from JourneyPlayback l where l.playbackHealthId = :id")
    boolean linkedToJourney(Long id);

    /** Removes every row of one user, for a user being removed. */
    @Modifying(flushAutomatically = true)
    @Query("delete from PlaybackHealth h where h.userId = :userId")
    void deleteByUserId(long userId);
}
