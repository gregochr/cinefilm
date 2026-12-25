package gregochr.cinefilm.film;

import jakarta.persistence.LockModeType;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

/** Persistence for {@link FilmPreference}. */
public interface FilmPreferenceRepository extends JpaRepository<FilmPreference, Long> {

    /** Makes the film's row with no default unless there is one, without colliding with another doing the same. */
    @Modifying(flushAutomatically = true)
    @Query(value = "insert into film_preference (film_id, default_edition_chosen) values (:filmId, false) "
        + "on conflict do nothing", nativeQuery = true)
    void insertIfAbsent(long filmId);

    /** The film's shared part with its row locked until the transaction ends. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select p from FilmPreference p where p.filmId = :filmId")
    Optional<FilmPreference> findForUpdate(long filmId);
}
