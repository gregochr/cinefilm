package gregochr.cinefilm.film;

import java.util.List;
import java.util.Optional;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

/** Persistence for {@link UserFilmChoice}. */
public interface UserFilmChoiceRepository extends JpaRepository<UserFilmChoice, UserFilmChoice.Key> {

    /** Every user's choices for a film: what a scan or an edit of the film's editions has to keep in step. */
    List<UserFilmChoice> findByFilmId(Long filmId);

    /**
     * Makes the user's row for the film, with nothing chosen, unless there is one; a second request that does the same
     * waits for the first and then does nothing. Follow it with {@link #findForUpdate}. Call inside a transaction.
     */
    @Modifying(flushAutomatically = true)
    @Query(value = "insert into user_film_choice (user_id, film_id) values (:userId, :filmId) on conflict do nothing",
        nativeQuery = true)
    void insertIfAbsent(long userId, long filmId);

    /** The user's choices for the film with the row locked until the transaction ends. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select c from UserFilmChoice c where c.userId = :userId and c.filmId = :filmId")
    Optional<UserFilmChoice> findForUpdate(long userId, long filmId);

    /** The shared part and one user's own, in one query; empty when there is no such film. */
    @Query("select new gregochr.cinefilm.film.FilmChoices(p, c) from Film f "
        + "left join FilmPreference p on p.filmId = f.id "
        + "left join UserFilmChoice c on c.filmId = f.id and c.userId = :userId where f.id = :filmId")
    Optional<FilmChoices> findChoices(Long userId, Long filmId);

    /** Removes every row of one user, for a user being removed. */
    @Modifying(flushAutomatically = true)
    @Query("delete from UserFilmChoice c where c.userId = :userId")
    void deleteByUserId(long userId);
}
